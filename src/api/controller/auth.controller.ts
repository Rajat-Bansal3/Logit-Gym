import type { NextFunction, Request, Response } from "express";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import {
	changePasswordSchema,
	deviceTokenSchema,
	loginSchema,
	registerSchema,
	selectOwnerGymSchema,
} from "../../shared/types/auth.types";
import { STAFF_FEATURES, staffChangePasswordSchema } from "../../shared/types/staff.types";
import { AppLogger } from "../../shared/utils/logger";
import { client } from "../../shared/utils/prisma";
import { AuthService } from "../services/auth.service";
import { GymService } from "../services/gym.service";
import { MemberService } from "../services/member.services";

export class AuthController {
	private authService: AuthService;
	private memberService: MemberService;
	private logger: AppLogger;
	private gymService: GymService;
	constructor() {
		this.authService = new AuthService();
		this.logger = new AppLogger();
		this.gymService = new GymService({ prisma: client });
		this.memberService = new MemberService({ prisma: client });
	}
	login = async (req: Request, res: Response, _next: NextFunction) => {
		this.logger.debug("login request");
		const data = loginSchema.parse(req.body);
		const result = await this.authService.login(data);

		res.status(200).json(result);
	};
	register = async (req: Request, res: Response, _next: NextFunction) => {
		const data = registerSchema.parse(req.body);
		const result = await this.authService.register(data);

		res.status(200).json(result);
	};
	selectOwnerGym = async (req: Request, res: Response) => {
		if (req.user?.role !== "OWNER" || !req.user.userId) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "Owner account required.");
		}
		const { gymId } = selectOwnerGymSchema.parse(req.body);
		const tokens = await this.authService.selectOwnerGym(req.user.userId, gymId);
		const user = await client.user.findUnique({
			where: { id: req.user.userId },
			select: { id: true, username: true, email: true, role: true },
		});
		if (!user) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "Owner account was not found.");
		}
		res.status(200).json({
			success: true,
			data: { user: { ...user, gymId }, tokens },
		});
	};
	me = async (req: Request, res: Response, _next: NextFunction) => {
		const user = req.user;
		if (!user || !req.user) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "user not found");
		}
		if (!user.gymId) {
			const gymId = await this.gymService.getGymUser(user);
			req.user.gymId = gymId;
			user.gymId = gymId;
		}
		if (user.role === "STAFF") {
			if (!user.staffId || !user.gymId) {
				throw new AuthError(AuthErrorCode.FORBIDDEN, "Staff profile not found.");
			}
			const staffId = user.staffId;
			const gymId = user.gymId;
			const staff = await client.staffProfile.findFirst({
				where: {
					id: staffId,
					userId: user.userId,
					gymId,
					isActive: true,
				},
				include: {
					user: {
						select: {
							username: true,
							email: true,
							mustChangePassword: true,
						},
					},
					permissions: true,
				},
			});
			if (!staff) {
				throw new AuthError(AuthErrorCode.FORBIDDEN, "Staff account is inactive.");
			}
			return res.status(200).json({
				...user,
				gymId: staff.gymId,
				staffId: staff.id,
				fullName: staff.fullName,
				designation: staff.designation,
				username: staff.user.username,
				email: staff.user.email,
				phone: staff.phone,
				salaryAmount: staff.salaryAmount,
				dateJoined: staff.dateJoined,
				mustChangePassword: staff.user.mustChangePassword,
				permissions: Object.fromEntries(
					STAFF_FEATURES.map((feature) => {
						const permission = staff.permissions.find((row) => row.feature === feature);
						return [
							feature,
							{
								read: permission?.canRead ?? false,
								write: permission?.canWrite ?? false,
							},
						];
					}),
				),
			});
		}
		return res.status(200).json(user);
	};
	changePassword = async (req: Request, res: Response, _next: NextFunction) => {
		const user = req.user;
		if (!user?.memberId) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "user not found");
		}
		const data = changePasswordSchema.parse(req.body);
		await this.memberService.changePasswordMember(data);
		return res.status(204).json({});
	};
	changeStaffPassword = async (req: Request, res: Response) => {
		const user = req.user;
		if (!user?.userId || user.role !== "STAFF") {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "Staff account required.");
		}
		const data = staffChangePasswordSchema.parse(req.body);
		await this.authService.changePassword(user.userId, data.oldPassword, data.newPassword);
		return res.status(204).json({});
	};

	// Save / refresh the device's FCM token for this user (idempotent).
	registerDeviceToken = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const user = req.user;
			if (!user?.userId) {
				throw new AuthError(AuthErrorCode.FORBIDDEN, "user not found");
			}
			const data = deviceTokenSchema.parse(req.body);
			await client.deviceToken.upsert({
				where: { token: data.token },
				create: {
					userId: user.userId,
					token: data.token,
					platform: data.platform,
				},
				update: {
					userId: user.userId,
					platform: data.platform,
				},
			});
			res.status(200).json({ success: true });
			return;
		} catch (error) {
			next(error);
		}
	};

	// Remove a token (e.g. on logout) so we stop pushing to this device.
	unregisterDeviceToken = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const token = req.body?.token;
			if (typeof token === "string" && token.length > 0) {
				await client.deviceToken.deleteMany({ where: { token } });
			}
			res.status(200).json({ success: true });
			return;
		} catch (error) {
			next(error);
		}
	};
	// refresh = async (req: Request, res: Response, _next: NextFunction) => {};
	// logout = async (req: Request, res: Response, _next: NextFunction) => {};
}
