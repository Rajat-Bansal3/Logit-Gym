import { randomBytes } from "node:crypto";
import type { Prisma } from "../../generated/client";
import { UserRole } from "../../generated/enums";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import type { AuthenticatedUser } from "../../shared/types/auth.types";
import {
	type CreateStaffInput,
	STAFF_FEATURES,
	type StaffFeature,
	type UpdateStaffInput,
} from "../../shared/types/staff.types";
import { client } from "../../shared/utils/prisma";
import { AuthService } from "./auth.service";

type PermissionInput = NonNullable<CreateStaffInput["permissions"]>;

const permissionObject = (rows: { feature: string; canRead: boolean; canWrite: boolean }[]) =>
	Object.fromEntries(
		STAFF_FEATURES.map((feature) => {
			const row = rows.find((permission) => permission.feature === feature);
			return [feature, { read: row?.canRead ?? false, write: row?.canWrite ?? false }];
		}),
	) as Record<StaffFeature, { read: boolean; write: boolean }>;

const staffInclude = {
	user: { select: { id: true, username: true, email: true, mustChangePassword: true } },
	permissions: true,
} as const;

export class StaffService {
	private readonly authService = new AuthService();

	private async assertGymOwner(gymId: string, user: AuthenticatedUser) {
		if (user.role !== UserRole.OWNER) {
			throw new AuthError(AuthErrorCode.FORBIDDEN);
		}
		const gym = await client.gym.findFirst({
			where: { id: gymId, ownerId: user.userId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "This gym does not belong to you.");
		}
	}

	private async applyPermissions(
		tx: Prisma.TransactionClient,
		staffId: string,
		permissions: PermissionInput | undefined,
		create = false,
	) {
		if (create) {
			await tx.staffPermission.createMany({
				data: STAFF_FEATURES.map((feature) => ({
					staffId,
					feature,
					canRead: permissions?.[feature]?.read ?? false,
					canWrite: permissions?.[feature]?.write ?? false,
				})),
			});
			return;
		}

		if (!permissions) {
			return;
		}
		for (const feature of STAFF_FEATURES) {
			const input = permissions[feature];
			if (!input) {
				continue;
			}
			await tx.staffPermission.update({
				where: { staffId_feature: { staffId, feature } },
				data: {
					...(input.read !== undefined && { canRead: input.read }),
					...(input.write !== undefined && { canWrite: input.write }),
				},
			});
		}
	}

	async list(gymId: string, user: AuthenticatedUser) {
		await this.assertGymOwner(gymId, user);
		const staff = await client.staffProfile.findMany({
			where: { gymId },
			include: staffInclude,
			orderBy: { createdAt: "desc" },
		});
		return staff.map((profile) => ({
			id: profile.id,
			userId: profile.user.id,
			username: profile.user.username,
			email: profile.user.email,
			phone: profile.phone,
			fullName: profile.fullName,
			designation: profile.designation,
			isActive: profile.isActive,
			salaryAmount: profile.salaryAmount,
			dateJoined: profile.dateJoined,
			mustChangePassword: profile.user.mustChangePassword,
			permissions: permissionObject(profile.permissions),
			createdAt: profile.createdAt,
			updatedAt: profile.updatedAt,
		}));
	}

	async create(gymId: string, input: CreateStaffInput, user: AuthenticatedUser) {
		await this.assertGymOwner(gymId, user);
		const existingUser = await client.user.findUnique({
			where: { username: input.username },
			select: { id: true },
		});
		if (existingUser) {
			throw new AuthError(AuthErrorCode.CONFLICT, "This username is already taken.");
		}

		const temporaryPassword = randomBytes(18).toString("base64url");
		const password = await this.authService.hashPassword(temporaryPassword);
		const profile = await client.$transaction(async (tx) => {
			const created = await tx.staffProfile.create({
				data: {
					gym: { connect: { id: gymId } },
					fullName: input.fullName,
					designation: input.designation,
					phone: input.phone,
					...(input.salaryAmount !== undefined && {
						salaryAmount: input.salaryAmount,
					}),
					...(input.dateJoined !== undefined && {
						dateJoined: new Date(`${input.dateJoined}T00:00:00.000Z`),
					}),
					user: {
						create: {
							username: input.username,
							...(input.email !== undefined && { email: input.email }),
							password,
							role: UserRole.STAFF,
							mustChangePassword: true,
						},
					},
				},
				include: staffInclude,
			});
			await this.applyPermissions(tx, created.id, input.permissions, true);
			return tx.staffProfile.findUniqueOrThrow({
				where: { id: created.id },
				include: staffInclude,
			});
		});

		return {
			id: profile.id,
			userId: profile.user.id,
			username: profile.user.username,
			email: profile.user.email,
			phone: profile.phone,
			fullName: profile.fullName,
			designation: profile.designation,
			isActive: profile.isActive,
			salaryAmount: profile.salaryAmount,
			dateJoined: profile.dateJoined,
			mustChangePassword: profile.user.mustChangePassword,
			permissions: permissionObject(profile.permissions),
			temporaryPassword,
			createdAt: profile.createdAt,
			updatedAt: profile.updatedAt,
		};
	}

	async resetCredentials(gymId: string, staffId: string, user: AuthenticatedUser) {
		await this.assertGymOwner(gymId, user);
		const temporaryPassword = randomBytes(18).toString("base64url");
		const password = await this.authService.hashPassword(temporaryPassword);
		const profile = await client.$transaction(async (tx) => {
			const existing = await tx.staffProfile.findFirst({
				where: { id: staffId, gymId, isActive: true },
				include: staffInclude,
			});
			if (!existing) {
				throw new AuthError(AuthErrorCode.NOT_FOUND, "Active staff profile not found.");
			}
			await tx.user.update({
				where: { id: existing.user.id },
				data: { password, mustChangePassword: true },
			});
			return existing;
		});

		return {
			id: profile.id,
			userId: profile.user.id,
			username: profile.user.username,
			email: profile.user.email,
			phone: profile.phone,
			fullName: profile.fullName,
			designation: profile.designation,
			isActive: profile.isActive,
			salaryAmount: profile.salaryAmount,
			dateJoined: profile.dateJoined,
			mustChangePassword: true,
			permissions: permissionObject(profile.permissions),
			temporaryPassword,
		};
	}

	async update(gymId: string, staffId: string, input: UpdateStaffInput, user: AuthenticatedUser) {
		await this.assertGymOwner(gymId, user);
		const existing = await client.staffProfile.findFirst({
			where: { id: staffId, gymId },
			select: { id: true, userId: true },
		});
		if (!existing) {
			throw new AuthError(AuthErrorCode.NOT_FOUND, "Staff profile not found.");
		}
		if (input.username) {
			const usernameOwner = await client.user.findUnique({
				where: { username: input.username },
				select: { id: true },
			});
			if (usernameOwner && usernameOwner.id !== existing.userId) {
				throw new AuthError(AuthErrorCode.CONFLICT, "This username is already taken.");
			}
		}

		const profile = await client.$transaction(async (tx) => {
			await tx.user.update({
				where: { id: existing.userId },
				data: {
					...(input.username !== undefined && { username: input.username }),
					...(input.email !== undefined && { email: input.email }),
				},
			});
			await tx.staffProfile.update({
				where: { id: staffId },
				data: {
					...(input.fullName !== undefined && { fullName: input.fullName }),
					...(input.designation !== undefined && { designation: input.designation }),
					...(input.phone !== undefined && { phone: input.phone }),
					...(input.salaryAmount !== undefined && {
						salaryAmount: input.salaryAmount,
					}),
					...(input.dateJoined !== undefined && {
						dateJoined:
							input.dateJoined === null ? null : new Date(`${input.dateJoined}T00:00:00.000Z`),
					}),
					...(input.isActive !== undefined && { isActive: input.isActive }),
				},
			});
			await this.applyPermissions(tx, staffId, input.permissions);
			return tx.staffProfile.findUniqueOrThrow({
				where: { id: staffId },
				include: staffInclude,
			});
		});
		return {
			id: profile.id,
			userId: profile.user.id,
			username: profile.user.username,
			email: profile.user.email,
			phone: profile.phone,
			fullName: profile.fullName,
			designation: profile.designation,
			isActive: profile.isActive,
			salaryAmount: profile.salaryAmount,
			dateJoined: profile.dateJoined,
			mustChangePassword: profile.user.mustChangePassword,
			permissions: permissionObject(profile.permissions),
			createdAt: profile.createdAt,
			updatedAt: profile.updatedAt,
		};
	}

	async deactivate(gymId: string, staffId: string, user: AuthenticatedUser) {
		await this.assertGymOwner(gymId, user);
		const result = await client.staffProfile.updateMany({
			where: { id: staffId, gymId, isActive: true },
			data: { isActive: false },
		});
		if (result.count === 0) {
			const profile = await client.staffProfile.findFirst({
				where: { id: staffId, gymId },
				select: { id: true },
			});
			if (!profile) {
				throw new AuthError(AuthErrorCode.NOT_FOUND, "Staff profile not found.");
			}
		}
		return { id: staffId, isActive: false };
	}
}
