import type { NextFunction, Request, Response } from "express";
import { UserRole } from "../../generated/enums";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import type { StaffFeature } from "../../shared/types/staff.types";
import { client } from "../../shared/utils/prisma";

export const featurePermissionMiddleware =
	(feature: StaffFeature, access: "read" | "write") =>
	async (req: Request, _res: Response, next: NextFunction) => {
		try {
			const user = req.user;
			if (!user) {
				throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			}

			const requestedGymId = req.params.gymId;
			const gymId = Array.isArray(requestedGymId) ? undefined : requestedGymId;
			if (!user.gymId || (gymId && user.gymId !== gymId)) {
				throw new AuthError(AuthErrorCode.FORBIDDEN, "This resource does not belong to your gym.");
			}

			if (user.role === UserRole.OWNER) {
				next();
				return;
			}
			if (user.role !== UserRole.STAFF || !user.staffId) {
				throw new AuthError(AuthErrorCode.FORBIDDEN);
			}

			const profile = await client.staffProfile.findFirst({
				where: {
					id: user.staffId,
					userId: user.userId,
					gymId: user.gymId,
					isActive: true,
				},
				select: {
					user: { select: { mustChangePassword: true } },
					permissions: {
						where: { feature },
						select: { canRead: true, canWrite: true },
					},
				},
			});
			if (!profile) {
				throw new AuthError(AuthErrorCode.FORBIDDEN, "Staff account is inactive.");
			}
			if (profile.user.mustChangePassword) {
				throw new AuthError(
					AuthErrorCode.FORBIDDEN,
					"Change your temporary password before accessing gym features.",
				);
			}

			const permission = profile.permissions[0];
			const allowed = access === "read" ? permission?.canRead : permission?.canWrite;
			if (!allowed) {
				throw new AuthError(
					AuthErrorCode.FORBIDDEN,
					`Staff access to ${feature} ${access} is not permitted.`,
				);
			}
			next();
		} catch (error) {
			next(error);
		}
	};

export const featurePermissionsMiddleware =
	(features: readonly StaffFeature[], access: "read" | "write") =>
	(req: Request, res: Response, next: NextFunction) => {
		const run = (index: number) => {
			const feature = features[index];
			if (!feature) {
				next();
				return;
			}
			featurePermissionMiddleware(feature, access)(req, res, (error) => {
				if (error) {
					next(error);
					return;
				}
				run(index + 1);
			});
		};
		run(0);
	};
