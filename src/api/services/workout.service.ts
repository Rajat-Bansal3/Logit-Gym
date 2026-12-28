import { UserRole } from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import type { AuthenticatedUser } from "../../shared/types/auth.types";
import type { WorkoutRoutineInput } from "../../shared/types/workout.types";
import { client } from "../../shared/utils/prisma";

const routineInclude = {
	items: { orderBy: { position: "asc" as const } },
	sourceTemplate: { select: { id: true, name: true } },
	assignedBy: { select: { id: true, username: true, staffProfile: { select: { fullName: true } } } },
};

const itemData = (items: WorkoutRoutineInput["items"]) =>
	items.map((item, position) => ({
		...item,
		position,
		repsMax: item.repsMax ?? null,
		restSeconds: item.restSeconds ?? null,
		notes: item.notes || null,
	}));

export class WorkoutService {
	private get catalogVersion() {
		return process.env.EXERCISE_CATALOG_VERSION?.trim() || "v2.0.2";
	}

	getCatalogConfig() {
		const assetsBaseUrl = process.env.EXERCISE_ASSETS_BASE_URL?.trim().replace(/\/+$/, "");
		if (!assetsBaseUrl) {
			throw new AppError("Exercise asset hosting is not configured.", 503, {
				code: "EXERCISE_ASSETS_UNAVAILABLE",
			});
		}
		try {
			const parsed = new URL(assetsBaseUrl);
			if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") {
				throw new Error("HTTPS is required for exercise assets.");
			}
		} catch {
			throw new AppError("Exercise asset hosting must be configured with a valid HTTPS URL.", 503, {
				code: "EXERCISE_ASSETS_UNAVAILABLE",
			});
		}
		const viewerUrl = process.env.EXERCISE_VIEWER_URL?.trim() || null;
		if (viewerUrl) {
			try {
				if (new URL(viewerUrl).protocol !== "https:") {
					throw new Error("HTTPS is required for the exercise viewer.");
				}
			} catch {
				throw new AppError("Exercise viewer must be configured with a valid HTTPS URL.", 503, {
					code: "EXERCISE_ASSETS_UNAVAILABLE",
				});
			}
		}
		return {
			catalogVersion: this.catalogVersion,
			assetsBaseUrl,
			viewerUrl,
		};
	}

	private async assertGymAccess(gymId: string, user: AuthenticatedUser) {
		if (!user.gymId || user.gymId !== gymId) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "This workout does not belong to your selected gym.");
		}
		if (user.role === UserRole.OWNER) {
			const gym = await client.gym.findFirst({
				where: { id: gymId, ownerId: user.userId, isDeleted: false },
				select: { id: true },
			});
			if (!gym) throw new AuthError(AuthErrorCode.FORBIDDEN);
			return;
		}
		if (user.role !== UserRole.STAFF || !user.staffId) {
			throw new AuthError(AuthErrorCode.FORBIDDEN);
		}
		const staff = await client.staffProfile.findFirst({
			where: { id: user.staffId, userId: user.userId, gymId, isActive: true },
			select: { id: true },
		});
		if (!staff) throw new AuthError(AuthErrorCode.FORBIDDEN, "Active gym staff access is required.");
	}

	async listTemplates(gymId: string, user: AuthenticatedUser) {
		await this.assertGymAccess(gymId, user);
		return client.workoutTemplate.findMany({
			where: { gymId, isActive: true },
			include: { items: { orderBy: { position: "asc" } } },
			orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
		});
	}

	async listAssignableMembers(gymId: string, user: AuthenticatedUser, search = "") {
		await this.assertGymAccess(gymId, user);
		const query = search.trim();
		const parsedCode = /^\d+$/.test(query) ? Number(query) : NaN;
		const membershipCode =
			Number.isSafeInteger(parsedCode) && parsedCode <= 2_147_483_647 ? parsedCode : null;
		return client.member.findMany({
			where: {
				gymId,
				isDeleted: false,
				status: "ACTIVE",
				...(query
					? {
							OR: [
								{ name: { contains: query, mode: "insensitive" as const } },
								...(membershipCode === null ? [] : [{ membershipCode }]),
							],
						}
					: {}),
			},
			select: { id: true, name: true, membershipCode: true },
			orderBy: [{ name: "asc" }, { id: "asc" }],
			take: 50,
		});
	}

	async createTemplate(gymId: string, input: WorkoutRoutineInput, user: AuthenticatedUser) {
		await this.assertGymAccess(gymId, user);
		return client.workoutTemplate.create({
			data: {
				gymId,
				createdByUserId: user.userId,
				name: input.name,
				description: input.description || null,
				catalogVersion: this.catalogVersion,
				items: { create: itemData(input.items) },
			},
			include: { items: { orderBy: { position: "asc" } } },
		});
	}

	async updateTemplate(
		gymId: string,
		templateId: string,
		input: WorkoutRoutineInput,
		user: AuthenticatedUser,
	) {
		await this.assertGymAccess(gymId, user);
		const existing = await client.workoutTemplate.findFirst({
			where: { id: templateId, gymId, isActive: true },
			select: { id: true },
		});
		if (!existing) throw new AuthError(AuthErrorCode.NOT_FOUND, "Workout template not found.");

		return client.$transaction(async (tx) => {
			await tx.workoutTemplateItem.deleteMany({ where: { templateId } });
			return tx.workoutTemplate.update({
				where: { id: templateId },
				data: {
					name: input.name,
					description: input.description || null,
					catalogVersion: this.catalogVersion,
					items: { create: itemData(input.items) },
				},
				include: { items: { orderBy: { position: "asc" } } },
			});
		});
	}

	async assignTemplate(
		gymId: string,
		templateId: string,
		memberIds: string[],
		user: AuthenticatedUser,
	) {
		await this.assertGymAccess(gymId, user);
		const [template, members, actor] = await Promise.all([
			client.workoutTemplate.findFirst({
				where: { id: templateId, gymId, isActive: true },
				include: { items: { orderBy: { position: "asc" } } },
			}),
			client.member.findMany({
				where: { id: { in: memberIds }, gymId, isDeleted: false, status: "ACTIVE" },
				select: { id: true, name: true },
			}),
			client.user.findUnique({ where: { id: user.userId }, select: { username: true } }),
		]);
		if (!template) throw new AuthError(AuthErrorCode.NOT_FOUND, "Workout template not found.");
		if (members.length !== memberIds.length) {
			throw new AuthError(
				AuthErrorCode.BAD_REQUEST,
				"Select active members from this gym. No workouts were assigned.",
			);
		}

		return client.$transaction(async (tx) => {
			const assignments = [];
			for (const member of members) {
				const assignment = await tx.memberWorkout.create({
					data: {
						gymId,
						memberId: member.id,
						sourceTemplateId: template.id,
						createdByUserId: user.userId,
						assignedByUserId: user.userId,
						origin: "ASSIGNED",
						name: template.name,
						description: template.description,
						catalogVersion: template.catalogVersion,
						items: {
							create: template.items.map(({ id: _id, templateId: _templateId, ...item }) => item),
						},
					},
					include: routineInclude,
				});
				await tx.activityLog.create({
					data: {
						gymId,
						actorUserId: user.userId,
						actorName: actor?.username || "Gym staff",
						action: "workout.assigned",
						summary: `Assigned "${template.name}" to ${member.name}.`,
						metadata: { templateId: template.id, memberId: member.id, workoutId: assignment.id },
					},
				});
				assignments.push(assignment);
			}
			return assignments;
		});
	}

	async listAssignments(gymId: string, user: AuthenticatedUser) {
		await this.assertGymAccess(gymId, user);
		return client.memberWorkout.findMany({
			where: { gymId, origin: "ASSIGNED" },
			include: {
				...routineInclude,
				member: { select: { id: true, name: true, membershipCode: true } },
			},
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
			take: 100,
		});
	}

	private async requireMember(user: AuthenticatedUser) {
		if (user.role !== UserRole.MEMBER || !user.memberId || !user.gymId) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "A gym member account is required.");
		}
		const member = await client.member.findFirst({
			where: { id: user.memberId, gymId: user.gymId, userId: user.userId, isDeleted: false },
			select: { id: true, gymId: true },
		});
		if (!member) throw new AuthError(AuthErrorCode.FORBIDDEN);
		return member;
	}

	async listMemberWorkouts(user: AuthenticatedUser) {
		const member = await this.requireMember(user);
		return client.memberWorkout.findMany({
			where: { memberId: member.id, gymId: member.gymId },
			include: routineInclude,
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
		});
	}

	async createMemberWorkout(input: WorkoutRoutineInput, user: AuthenticatedUser) {
		const member = await this.requireMember(user);
		return client.memberWorkout.create({
			data: {
				gymId: member.gymId,
				memberId: member.id,
				createdByUserId: user.userId,
				origin: "PERSONAL",
				name: input.name,
				description: input.description || null,
				catalogVersion: this.catalogVersion,
				items: { create: itemData(input.items) },
			},
			include: routineInclude,
		});
	}

	async updateMemberWorkout(workoutId: string, input: WorkoutRoutineInput, user: AuthenticatedUser) {
		const member = await this.requireMember(user);
		const existing = await client.memberWorkout.findFirst({
			where: { id: workoutId, memberId: member.id, gymId: member.gymId, origin: "PERSONAL" },
			select: { id: true },
		});
		if (!existing) {
			throw new AuthError(AuthErrorCode.NOT_FOUND, "Your personal workout was not found.");
		}
		return client.$transaction(async (tx) => {
			await tx.memberWorkoutItem.deleteMany({ where: { workoutId } });
			return tx.memberWorkout.update({
				where: { id: workoutId },
				data: {
					name: input.name,
					description: input.description || null,
					catalogVersion: this.catalogVersion,
					items: { create: itemData(input.items) },
				},
				include: routineInclude,
			});
		});
	}

	async deleteMemberWorkout(workoutId: string, user: AuthenticatedUser) {
		const member = await this.requireMember(user);
		const deleted = await client.memberWorkout.deleteMany({
			where: { id: workoutId, memberId: member.id, gymId: member.gymId, origin: "PERSONAL" },
		});
		if (deleted.count === 0) {
			throw new AuthError(AuthErrorCode.NOT_FOUND, "Your personal workout was not found.");
		}
	}
}
