import { UserRole } from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import type { AuthenticatedUser } from "../../shared/types/auth.types";
import type {
	WorkoutRoutineInput,
	WorkoutScheduleInput,
	WorkoutSessionInput,
} from "../../shared/types/workout.types";
import { client } from "../../shared/utils/prisma";

const routineInclude = {
	items: { orderBy: { position: "asc" as const } },
	sourceTemplate: { select: { id: true, name: true } },
	assignedBy: {
		select: { id: true, username: true, staffProfile: { select: { fullName: true } } },
	},
};

const itemData = (items: WorkoutRoutineInput["items"]) =>
	items.map((item, position) => ({
		...item,
		position,
		repsMax: item.repsMax ?? null,
		restSeconds: item.restSeconds ?? null,
		notes: item.notes || null,
	}));

const sessionInclude = {
	items: { orderBy: { position: "asc" as const } },
};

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
			throw new AuthError(
				AuthErrorCode.FORBIDDEN,
				"This workout does not belong to your selected gym.",
			);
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
		if (!staff)
			throw new AuthError(AuthErrorCode.FORBIDDEN, "Active gym staff access is required.");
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
			select: { id: true, gymId: true, weight: true, age: true, dateOfBirth: true },
		});
		if (!member) throw new AuthError(AuthErrorCode.FORBIDDEN);
		return member;
	}

	async getMemberSchedule(user: AuthenticatedUser) {
		const member = await this.requireMember(user);
		return client.memberWorkoutSchedule.findMany({
			where: { memberId: member.id, gymId: member.gymId },
			include: {
				workout: {
					include: {
						...routineInclude,
						items: { orderBy: { position: "asc" } },
					},
				},
			},
			orderBy: { dayOfWeek: "asc" },
		});
	}

	async saveMemberSchedule(input: WorkoutScheduleInput, user: AuthenticatedUser) {
		const member = await this.requireMember(user);
		const workoutIds = [...new Set(input.days.map((day) => day.workoutId))];
		if (workoutIds.length) {
			const available = await client.memberWorkout.findMany({
				where: {
					id: { in: workoutIds },
					memberId: member.id,
					gymId: member.gymId,
					origin: { in: ["PERSONAL", "ASSIGNED"] },
				},
				select: { id: true },
			});
			if (available.length !== workoutIds.length) {
				throw new AuthError(
					AuthErrorCode.BAD_REQUEST,
					"Choose workouts from your own account or assignments.",
				);
			}
		}

		return client.$transaction(async (tx) => {
			await tx.memberWorkoutSchedule.deleteMany({
				where: { memberId: member.id, gymId: member.gymId },
			});
			if (input.days.length) {
				const now = new Date();
				await tx.memberWorkoutSchedule.createMany({
					data: input.days.map((day) => ({
						gymId: member.gymId,
						memberId: member.id,
						workoutId: day.workoutId,
						dayOfWeek: day.dayOfWeek,
						updatedAt: now,
					})),
				});
			}
			return tx.memberWorkoutSchedule.findMany({
				where: { memberId: member.id, gymId: member.gymId },
				include: {
					workout: {
						include: {
							...routineInclude,
							items: { orderBy: { position: "asc" } },
						},
					},
				},
				orderBy: { dayOfWeek: "asc" },
			});
		});
	}

	private ageAtSessionDate(
		member: { age: number | null; dateOfBirth: Date | null },
		sessionDate: string,
	) {
		if (!member.dateOfBirth) return member.age;
		const onDate = new Date(`${sessionDate}T00:00:00.000Z`);
		let age = onDate.getUTCFullYear() - member.dateOfBirth.getUTCFullYear();
		const birthdayNotReached =
			onDate.getUTCMonth() < member.dateOfBirth.getUTCMonth() ||
			(onDate.getUTCMonth() === member.dateOfBirth.getUTCMonth() &&
				onDate.getUTCDate() < member.dateOfBirth.getUTCDate());
		if (birthdayNotReached) age -= 1;
		return age;
	}

	async completeMemberWorkout(
		workoutId: string,
		input: WorkoutSessionInput,
		user: AuthenticatedUser,
	) {
		const member = await this.requireMember(user);
		const previous = await client.memberWorkoutSession.findUnique({
			where: {
				memberId_clientRequestId: {
					memberId: member.id,
					clientRequestId: input.clientRequestId,
				},
			},
			include: sessionInclude,
		});
		if (previous) {
			if (previous.workoutId !== workoutId) {
				throw new AuthError(
					AuthErrorCode.BAD_REQUEST,
					"This workout log request has already been used.",
				);
			}
			return previous;
		}

		const workout = await client.memberWorkout.findFirst({
			where: {
				id: workoutId,
				memberId: member.id,
				gymId: member.gymId,
				origin: { in: ["PERSONAL", "ASSIGNED"] },
			},
			include: { items: { orderBy: { position: "asc" } } },
		});
		if (!workout) {
			throw new AuthError(AuthErrorCode.NOT_FOUND, "This workout is no longer available.");
		}

		const logItems = new Map(input.items.map((item) => [item.position, item]));
		if (
			logItems.size !== workout.items.length ||
			workout.items.some((item) => {
				const logItem = logItems.get(item.position);
				return !logItem || logItem.exerciseId !== item.exerciseId || logItem.setsDone > item.sets;
			})
		) {
			throw new AuthError(
				AuthErrorCode.BAD_REQUEST,
				"The workout changed while you were logging it. Refresh and try again.",
			);
		}
		if (!input.items.some((item) => item.completed)) {
			throw new AuthError(
				AuthErrorCode.BAD_REQUEST,
				"Mark at least one exercise complete before saving this workout.",
			);
		}

		const age = this.ageAtSessionDate(member, input.sessionDate);
		const bodyWeightKg =
			member.weight !== null && member.weight >= 20 && member.weight <= 500 ? member.weight : null;
		const canEstimateCalories =
			input.durationMinutes !== undefined &&
			input.durationMinutes !== null &&
			bodyWeightKg !== null &&
			(age === null || age >= 19);
		const isOlderAdult = age !== null && age >= 60;
		const calorieMet = canEstimateCalories ? (isOlderAdult ? 4.3 : 3.5) : null;
		const oxygenBaselineMlKgMin = isOlderAdult ? 2.7 : 3.5;
		const estimatedCaloriesKcal =
			calorieMet === null || bodyWeightKg === null || input.durationMinutes == null
				? null
				: Math.round(
						(calorieMet * oxygenBaselineMlKgMin * 5 * bodyWeightKg * input.durationMinutes) / 1_000,
					);
		const calorieReference =
			calorieMet === null
				? null
				: isOlderAdult
					? "2024-older-adult-compendium-0205460"
					: "2024-adult-compendium-02054";

		return client.memberWorkoutSession.upsert({
			where: {
				memberId_clientRequestId: {
					memberId: member.id,
					clientRequestId: input.clientRequestId,
				},
			},
			update: {},
			create: {
				gymId: member.gymId,
				memberId: member.id,
				workoutId: workout.id,
				clientRequestId: input.clientRequestId,
				workoutName: workout.name,
				origin: workout.origin,
				sessionDate: input.sessionDate,
				timeZone: input.timeZone,
				durationMinutes: input.durationMinutes ?? null,
				bodyWeightKg: estimatedCaloriesKcal === null ? null : bodyWeightKg,
				calorieMet,
				estimatedCaloriesKcal,
				calorieReference,
				items: {
					create: workout.items.map((item) => {
						const loggedItem = logItems.get(item.position)!;
						return {
							exerciseId: item.exerciseId,
							exerciseName: item.exerciseName,
							position: item.position,
							completed: loggedItem.completed,
							plannedSets: item.sets,
							setsDone: loggedItem.setsDone,
							repsPerSet: loggedItem.repsPerSet ?? null,
							loadKg: loggedItem.loadKg ?? null,
						};
					}),
				},
			},
			include: sessionInclude,
		});
	}

	async listMemberWorkoutSessions(user: AuthenticatedUser, from: string, to: string) {
		const member = await this.requireMember(user);
		return client.memberWorkoutSession.findMany({
			where: {
				memberId: member.id,
				gymId: member.gymId,
				sessionDate: { gte: from, lte: to },
			},
			include: sessionInclude,
			orderBy: [{ sessionDate: "desc" }, { completedAt: "desc" }],
			take: 1000,
		});
	}

	async listMemberWorkoutRecords(user: AuthenticatedUser) {
		const member = await this.requireMember(user);
		const items = await client.memberWorkoutSessionItem.findMany({
			where: {
				completed: true,
				session: { memberId: member.id, gymId: member.gymId },
			},
			select: {
				exerciseId: true,
				exerciseName: true,
				setsDone: true,
				repsPerSet: true,
				loadKg: true,
				session: { select: { sessionDate: true } },
			},
		});
		const exercises = new Map<string, typeof items>();
		for (const item of items) {
			const key = item.exerciseId || item.exerciseName.toLowerCase();
			const existing = exercises.get(key) ?? [];
			existing.push(item);
			exercises.set(key, existing);
		}

		return [...exercises.values()]
			.flatMap((history) => {
				const weighted = history.filter((item) => item.loadKg !== null);
				const eligible =
					weighted.length > 0 ? weighted : history.filter((item) => item.repsPerSet !== null);
				if (eligible.length === 0) {
					return [];
				}
				const best = eligible.reduce((current, candidate) => {
					if (weighted.length > 0) {
						const loadDifference = (candidate.loadKg ?? 0) - (current.loadKg ?? 0);
						if (loadDifference !== 0) {
							return loadDifference > 0 ? candidate : current;
						}
					}
					const repsDifference = (candidate.repsPerSet ?? 0) - (current.repsPerSet ?? 0);
					if (repsDifference !== 0) {
						return repsDifference > 0 ? candidate : current;
					}
					if (candidate.setsDone !== current.setsDone) {
						return candidate.setsDone > current.setsDone ? candidate : current;
					}
					return candidate.session.sessionDate > current.session.sessionDate ? candidate : current;
				});
				return [
					{
						exerciseId: best.exerciseId,
						exerciseName: best.exerciseName,
						loadKg: weighted.length > 0 ? best.loadKg : null,
						repsPerSet: best.repsPerSet,
						setsDone: best.setsDone,
						sessionDate: best.session.sessionDate,
					},
				];
			})
			.sort((left, right) => left.exerciseName.localeCompare(right.exerciseName));
	}

	async listGymWorkoutProgress(gymId: string, user: AuthenticatedUser, from: string, to: string) {
		await this.assertGymAccess(gymId, user);
		return client.memberWorkoutSession.findMany({
			where: {
				gymId,
				origin: "ASSIGNED",
				sessionDate: { gte: from, lte: to },
			},
			select: {
				id: true,
				memberId: true,
				workoutId: true,
				workoutName: true,
				sessionDate: true,
				timeZone: true,
				durationMinutes: true,
				completedAt: true,
				items: {
					orderBy: { position: "asc" },
					select: {
						exerciseId: true,
						exerciseName: true,
						position: true,
						completed: true,
						plannedSets: true,
						setsDone: true,
					},
				},
				member: { select: { id: true, name: true, membershipCode: true } },
			},
			orderBy: [{ sessionDate: "desc" }, { completedAt: "desc" }],
			take: 1000,
		});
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

	async updateMemberWorkout(
		workoutId: string,
		input: WorkoutRoutineInput,
		user: AuthenticatedUser,
	) {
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
