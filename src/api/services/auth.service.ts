import bcrypt from "bcryptjs";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { env } from "../../env";
import { UserRole } from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import type {
	AccessTokenPayload,
	AuthenticatedUser,
	LoginInput,
	RegisterInput,
	ValidateAccessTokenResult,
} from "../../shared/types/auth.types";
import type { BaseResponse, loginReturnType, registerReturnType } from "../../shared/types/returns";
import { STAFF_FEATURES } from "../../shared/types/staff.types";
import { client } from "../../shared/utils/prisma";
import { UserRepository } from "../repositories/user.repository";
import { ReferralService } from "./referral.service";

export class AuthService {
	private userRepository: UserRepository;
	private referralService: ReferralService;
	constructor() {
		this.userRepository = new UserRepository(client);
		this.referralService = new ReferralService({ prisma: client });
	}

	async login(data: LoginInput): Promise<BaseResponse<loginReturnType>> {
		const user = await this.userRepository.getUserByUsername(data.username);
		if (!user || user === null) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "Invalid username or password");
		}
		const isValid = await this.comparePassword(data.password, user.password);
		if (!isValid || (user.role === UserRole.STAFF && !user.staffProfile?.isActive)) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "Invalid username or password");
		}

		const tokens = await this.generateTokens(user.id, user.role, user.gym[0]?.id);
		return {
			message: "user loggen in successfully",
			success: true,
			data: {
				user: {
					id: user.id,
					username: user.username,
					role: user.role,
					...(user.role === "MEMBER" && { memberId: user.member?.id }),
					...(user.role === "OWNER" && user.gym && { gymId: user.gym[0]?.id }),
					...(user.role === "STAFF" &&
						user.staffProfile && {
							gymId: user.staffProfile.gymId,
							staffId: user.staffProfile.id,
							fullName: user.staffProfile.fullName,
							phone: user.staffProfile.phone,
							designation: user.staffProfile.designation,
							mustChangePassword: user.mustChangePassword,
							permissions: Object.fromEntries(
								STAFF_FEATURES.map((feature) => {
									const permission = user.staffProfile?.permissions.find(
										(row) => row.feature === feature,
									);
									return [
										feature,
										{
											read: permission?.canRead ?? false,
											write: permission?.canWrite ?? false,
										},
									];
								}),
							),
						}),
				},
				tokens: { ...tokens },
			},
		};
	}
	async register(data: RegisterInput): Promise<BaseResponse<registerReturnType>> {
		if (data.role === UserRole.STAFF) {
			throw new AuthError(
				AuthErrorCode.FORBIDDEN,
				"Staff accounts can only be created by a gym owner.",
			);
		}
		const user = await this.userRepository.getUserByUsername(data.username);
		if (user) {
			throw new AuthError(
				AuthErrorCode.CONFLICT,
				"This username is already taken. Please choose a different one.",
			);
		}
		if (data.referralCode && data.role !== UserRole.OWNER) {
			throw new AppError("Referral codes are only available when creating an owner account.", 400);
		}
		const pass = await this.hashPassword(data.password);
		const newUser = data.referralCode
			? await this.referralService.registerOwnerWithReferral(data, pass)
			: await this.userRepository.createUser({
					username: data.username,
					email: data.email,
					password: pass,
					role: data.role,
				});
		const tokens = await this.generateTokens(newUser.id, newUser.role);
		return {
			message: "user registered successfully",
			success: true,
			data: {
				user: {
					id: newUser.id,
					username: newUser.username,
					role: newUser.role,
				},
				tokens: { ...tokens },
			},
		};
	}

	private async generateTokens(userId: string, userRole: UserRole, selectedGymId?: string) {
		let gymId: string | undefined;
		let memberId: string | undefined;
		let staffId: string | undefined;
		let mustChangePassword: boolean | undefined;

		if (userRole === UserRole.OWNER) {
			const gym = await client.gym.findFirst({
				where: {
					ownerId: userId,
					isDeleted: false,
					...(selectedGymId && { id: selectedGymId }),
				},
				orderBy: [{ createdAt: "asc" }, { id: "asc" }],
				select: { id: true },
			});
			gymId = gym?.id;
		} else if (userRole === UserRole.STAFF) {
			const staff = await client.staffProfile.findFirst({
				where: { userId, isActive: true },
				select: { id: true, gymId: true, user: { select: { mustChangePassword: true } } },
			});
			if (!staff) {
				throw new AuthError(AuthErrorCode.FORBIDDEN, "Staff account is inactive.");
			}
			gymId = staff.gymId;
			staffId = staff.id;
			mustChangePassword = staff.user.mustChangePassword;
		} else {
			const member = await client.member.findUnique({
				where: { userId: userId },
				select: { id: true, gymId: true },
			});
			memberId = member?.id;
			gymId = member?.gymId;
		}

		const payload: JwtPayload = {
			sub: userId,
			role: userRole,
		};
		payload.userId = userId;
		if (gymId) {
			payload.gymId = gymId;
		}
		if (memberId) {
			payload.memberId = memberId;
		}
		if (staffId) {
			payload.staffId = staffId;
			payload.mustChangePassword = mustChangePassword;
		}

		const authToken = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
			expiresIn: "15d",
		});

		const refreshToken = jwt.sign({ sub: userId }, env.JWT_REFRESH_SECRET, {
			expiresIn: "30d",
		});

		return { authToken, refreshToken };
	}

	async selectOwnerGym(userId: string, gymId: string) {
		const gym = await client.gym.findFirst({
			where: { id: gymId, ownerId: userId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "This gym is not available to your account.");
		}

		const payload: JwtPayload = {
			sub: userId,
			role: UserRole.OWNER,
			userId,
			gymId: gym.id,
		};
		return {
			authToken: jwt.sign(payload, env.JWT_ACCESS_SECRET, { expiresIn: "15d" }),
			refreshToken: jwt.sign({ sub: userId }, env.JWT_REFRESH_SECRET, { expiresIn: "30d" }),
		};
	}
	async comparePassword(password: string, hash: string): Promise<boolean> {
		return bcrypt.compare(password, hash);
	}
	async hashPassword(password: string): Promise<string> {
		return bcrypt.hash(password, env.SALT);
	}

	async changePassword(userId: string, oldPassword: string, newPassword: string): Promise<void> {
		const user = await this.userRepository.getPasswordById(userId);
		if (!user || !(await this.comparePassword(oldPassword, user.password))) {
			throw new AuthError(AuthErrorCode.FORBIDDEN, "Current password is incorrect.");
		}
		await this.userRepository.updatePassword(userId, await this.hashPassword(newPassword));
	}
	async validateAccessToken(token: string): Promise<ValidateAccessTokenResult> {
		try {
			const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessTokenPayload;

			const user: AuthenticatedUser = {
				id: payload.sub,
				role: payload.role,
				userId: payload.userId,
			};

			if (!payload.gymId) {
				const gym = await client.gym.findFirst({
					where: { ownerId: payload.userId, isDeleted: false },
					orderBy: [{ createdAt: "asc" }, { id: "asc" }],
					select: { id: true },
				});
				payload.gymId = gym?.id;
			}

			if (payload.gymId) {
				user.gymId = payload.gymId;
			}
			if (payload.role === UserRole.OWNER && payload.gymId) {
				const ownedGym = await client.gym.findFirst({
					where: {
						id: payload.gymId,
						ownerId: payload.userId,
						isDeleted: false,
					},
					select: { id: true },
				});
				if (!ownedGym) {
					return { valid: false };
				}
			}
			if (payload.memberId) {
				user.memberId = payload.memberId;
			}
			if (payload.staffId) {
				const staff = await client.staffProfile.findFirst({
					where: { id: payload.staffId, userId: payload.userId, isActive: true },
					select: { id: true, gymId: true },
				});
				if (!staff || (payload.gymId && payload.gymId !== staff.gymId)) {
					return { valid: false };
				}
				user.staffId = staff.id;
				user.gymId = staff.gymId;
			}

			return {
				valid: true,
				user,
			};
		} catch {
			return { valid: false };
		}
	}
}
