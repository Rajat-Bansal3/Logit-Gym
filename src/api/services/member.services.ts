import { env } from "../../env";
import type {
	CheckInType,
	Gym,
	Membership,
	Package,
	Payment,
	Prisma,
	PrismaClient,
} from "../../generated/client";
import { GymError, GymErrorCode } from "../../shared/errors/gym-errors";
import { MemberError, MemberErrorCode } from "../../shared/errors/member-errors";
import type { AuthenticatedUser, ChangePasswordMember } from "../../shared/types/auth.types";
import type { bulkAddMembers, ValidMember } from "../../shared/types/gym.types";
import {
	type GymMarkAttendance,
	type ListMembersQuery,
	type MarkAttendance,
	type MemberToMachine,
	machineFetchedMembers,
	type OnboardMember,
	type ReportQuery,
	type UpdateMember,
} from "../../shared/types/member.types";
import type { CreateMemberMembershipInput } from "../../shared/types/payment.types";
import type { BaseResponse } from "../../shared/types/returns";
import { AppLogger } from "../../shared/utils/logger";
import { client } from "../../shared/utils/prisma";
import { BulkRepository } from "../repositories/bulk.repository";
import { GymRepository } from "../repositories/gym.repository";
import { InventoryRepository } from "../repositories/inventory.repository";
import { MachineRepository } from "../repositories/machine.repository";
import {
	type AttendanceReport,
	type GymOverviewReport,
	type MemberAttendanceOut,
	type MemberDashboardOut,
	type MemberIncludingUser,
	type MemberListResult,
	type MemberMetricsReport,
	MemberRepository,
	type MemberWithDetails,
} from "../repositories/member.repository";
import { AuthService } from "./auth.service";
import { MachineAddonService } from "./machine-addon.service";

export class MemberService {
	private readonly memberRepository: MemberRepository;
	private readonly gymRepository: GymRepository;
	private readonly machineRepository: MachineRepository;
	private readonly machineAddonService: MachineAddonService;
	private readonly inventoryRepository: InventoryRepository;
	private readonly bulkRepository: BulkRepository;
	private readonly authService: AuthService;
	private readonly logger: AppLogger;

	constructor({ prisma = client }: { prisma: PrismaClient }) {
		this.memberRepository = new MemberRepository(prisma);
		this.gymRepository = new GymRepository(prisma);
		this.bulkRepository = new BulkRepository(prisma);
		this.inventoryRepository = new InventoryRepository(prisma);
		this.logger = new AppLogger();
		this.authService = new AuthService();
		this.machineRepository = new MachineRepository(prisma);
		this.machineAddonService = new MachineAddonService(prisma);
	}

	private async prepareMachineEnrollment({
		gymId,
		memberName,
		biometricCode,
		serialNumbers,
		allowExistingMatch = true,
		knownMember,
	}: {
		gymId: string;
		memberName: string;
		biometricCode: number;
		serialNumbers: string[];
		allowExistingMatch?: boolean;
		knownMember?: MemberWithDetails;
	}): Promise<{ uploadSerialNumbers: string[] }> {
		const uniqueSerialNumbers = [...new Set(serialNumbers.map((sn) => sn.trim()).filter(Boolean))];
		const machines = await this.machineRepository.getMachines(gymId, uniqueSerialNumbers);
		if (machines.length !== uniqueSerialNumbers.length) {
			throw new MemberError(
				MemberErrorCode.NOT_FOUND,
				"One or more selected machines do not belong to this gym.",
			);
		}

		const uploadSerialNumbers: string[] = [];
		const expectedName = memberName.trim().toLocaleLowerCase();
		for (const serialNumber of uniqueSerialNumbers) {
			await this.machineAddonService.assertMachineActive(gymId, serialNumber);
			const response = await this.machineRepository.getMachineUsers(
				serialNumber,
				env.MACHINE_SERVER_API_KEY,
			);
			const users = Array.isArray(response)
				? response
				: Array.isArray(response?.records)
					? response.records
					: Array.isArray(response?.data)
						? response.data
						: Array.isArray(response?.Data)
							? response.Data
							: Array.isArray(response?.data?.records)
								? response.data.records
								: null;
			if (users === null) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					`Could not verify existing users on machine ${serialNumber}. No user was uploaded. Retry or check the device connection.`,
				);
			}

			const existing = users.find((user: Record<string, unknown>) => {
				const code = user.EmployeeCode ?? user.employeeCode ?? user.Code ?? user.code;
				return code !== undefined && Number(code) === biometricCode;
			});
			if (!existing) {
				uploadSerialNumbers.push(serialNumber);
				continue;
			}

			const existingName = String(
				existing.EmployeeName ?? existing.employeeName ?? existing.Name ?? existing.name ?? "",
			)
				.trim()
				.toLocaleLowerCase();
			const linkedToSameMember = knownMember?.memberMachines.some(
				(link) => link.machine.serialNumber === serialNumber,
			);
			const sameName = existingName.length > 0 && existingName === expectedName;
			if (
				!allowExistingMatch ||
				(!linkedToSameMember && !sameName) ||
				(existingName.length > 0 && existingName !== expectedName)
			) {
				throw new MemberError(
					MemberErrorCode.CONFLICT,
					`Member number ${biometricCode} is already assigned to another user on machine ${serialNumber}. The existing device user was not changed.`,
				);
			}
		}

		return { uploadSerialNumbers };
	}

	private async assignImportedMemberToMachine(
		gymId: string,
		memberId: string,
		serialNumber: string,
	): Promise<boolean> {
		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member || member.isDeleted) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Member not found");
		}

		const [machine] = await this.machineRepository.getMachines(gymId, [serialNumber]);
		if (!machine) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Machine is not registered to this gym");
		}

		const enrollment = await this.prepareMachineEnrollment({
			gymId,
			memberName: member.name,
			biometricCode: member.membershipCode,
			serialNumbers: [serialNumber],
			knownMember: member,
		});
		const didUploadUser = enrollment.uploadSerialNumbers.length > 0;
		if (didUploadUser) {
			await this.machineRepository.addUser({
				apiKey: env.MACHINE_SERVER_API_KEY,
				biometricCode: member.membershipCode,
				memberName: member.name,
				serialNumbers: [serialNumber],
				IsBioPasswordUpload: false,
				IsCardUpload: false,
				IsFaceUpload: false,
				IsFPUpload: false,
				cardNumber: undefined,
			});
		}

		const membership = member.currentMembership;
		const membershipIsCurrent =
			membership?.isActive === true &&
			!membership.isDeleted &&
			!membership.isPaused &&
			membership.endDate !== null &&
			membership.endDate > new Date();
		const expirationDate =
			membershipIsCurrent && membership?.endDate
				? membership.endDate
				: new Date(Date.now() - 86_400_000);

		try {
			const expirationWasSet = await this.machineRepository.setUserExpiration({
				apiKey: env.MACHINE_SERVER_API_KEY,
				biometricCode: member.membershipCode,
				expirationDate,
				serialNumbers: [serialNumber],
				throwOnFailure: true,
			});
			if (!expirationWasSet) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"Device did not accept the member's access expiry date.",
				);
			}

			await this.memberRepository.createMemberMachines([machine.id], member.id);
			return !membershipIsCurrent;
		} catch (error) {
			if (didUploadUser) {
				try {
					await this.machineRepository.removeUser({
						apiKey: env.MACHINE_SERVER_API_KEY,
						serialNumbers: [serialNumber],
						biometricCode: member.membershipCode,
					});
				} catch (cleanupError) {
					this.logger.error("Could not remove a partially uploaded member from a machine", {
						gymId,
						memberId,
						serialNumber,
						error: cleanupError,
					});
				}
			}
			throw error;
		}
	}

	async getNextMemberNumber(
		gymId: string,
		user: AuthenticatedUser,
	): Promise<BaseResponse<{ membershipCode: number }>> {
		if (user.gymId !== gymId) {
			throw new GymError(GymErrorCode.FORBIDDEN, "not your gym");
		}
		const membershipCode = await this.gymRepository.previewNextMemberNumber(gymId);
		return {
			message: "next member number preview",
			success: true,
			data: { membershipCode },
		};
	}

	async onboardMember(
		gymId: string,
		data: OnboardMember,
		user: AuthenticatedUser,
		image?: string,
	): Promise<BaseResponse<{ memberId: string; membershipCode: number }>> {
		if (user.gymId !== gymId) {
			throw new GymError(GymErrorCode.FORBIDDEN, "not your gym");
		}
		this.logger.debug("onboardMember: checking for conflicts", { gymId });
		const gym = await this.gymRepository.findById({ gymId, isDeleted: false });
		if (!gym) {
			throw new GymError(GymErrorCode.NOT_FOUND, "gym not found");
		}
		const existingPhone = await this.memberRepository.findByPhone(data.phone!, gym.id);
		if (existingPhone?.isDeleted) {
			// Re-adding a previously deleted member restores their record (and its
			// history) instead of creating a conflicting duplicate row.
			return this.reactivateDeletedMember(gym.id, existingPhone.id, data, user, image);
		}
		if (existingPhone) {
			throw new MemberError(
				MemberErrorCode.CONFLICT,
				"A member with this phone number already exists",
			);
		}
		// Reserve from the gym-wide sequence even when the owner chooses a
		// different free code, so default allocations never reuse a number.
		const nextMemberNumber = await this.gymRepository.allocateMemberNumber(gymId);
		const membershipCode = data.membershipCode ?? nextMemberNumber;
		if (!Number.isSafeInteger(membershipCode) || membershipCode < 1) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"Member number must be a positive whole number.",
			);
		}
		if (data.membershipCode !== undefined) {
			const codeOwner = await this.memberRepository.findByMembershipCode(gymId, membershipCode);
			if (codeOwner) {
				throw new MemberError(
					MemberErrorCode.CONFLICT,
					`Member number ${membershipCode} is already assigned in this gym. Choose another number.`,
				);
			}
		}
		if (!data.packageId || !data.membershipStartDate) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"A membership plan and start date are required to onboard a member.",
			);
		}
		const membershipPackage = await this.gymRepository.getMembershipPackage(gymId, data.packageId);
		if (!membershipPackage) {
			throw new MemberError(MemberErrorCode.BAD_REQUEST, "Plan with planId doesnt exists");
		}
		const serialNumbers = data.isMachine
			? [...new Set((data.serialNumbers ?? []).map((sn) => sn.trim()).filter(Boolean))]
			: [];
		const enrollment = serialNumbers.length
			? await this.prepareMachineEnrollment({
				gymId,
				memberName: data.name,
				biometricCode: membershipCode,
				serialNumbers,
				allowExistingMatch: false,
			})
			: { uploadSerialNumbers: [] };
		const member = await this.memberRepository.create(
			gymId,
			membershipCode,
			data,
			gym.owner.username,
			membershipPackage,
			user.userId,
			image,
		);

		if (data.isMachine && serialNumbers.length > 0) {
			const membershipEndDate = member.currentMembership?.endDate;
			if (!membershipEndDate) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"A machine serial number and membership end date are required for biometric expiry setup.",
				);
			}
			if (enrollment.uploadSerialNumbers.length > 0) {
				await this.machineRepository.addUser({
					memberName: member.name,
					biometricCode: member.membershipCode,
					apiKey: env.MACHINE_SERVER_API_KEY,
					serialNumbers: enrollment.uploadSerialNumbers,
					cardNumber: data.cardNumber,
					IsBioPasswordUpload: data.IsBioPasswordUpload ?? false,
					IsCardUpload: data.IsCardUpload ?? false,
					IsFaceUpload: data.IsFaceUpload ?? false,
					IsFPUpload: data.IsFPUpload ?? false,
				});
			}
			const expiryWasSet = await this.machineRepository.setUserExpiration({
				apiKey: env.MACHINE_SERVER_API_KEY,
				biometricCode: member.membershipCode,
				expirationDate: membershipEndDate,
				serialNumbers,
			});
			if (!expiryWasSet) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"The member was added to the biometric device, but its expiry date could not be set. Check the device connection and retry the member assignment.",
				);
			}
		}

		this.logger.debug("onboardMember: success", { memberId: member.id });
		return {
			message: "Member onboarded successfully",
			success: true,
			data: { memberId: member.id, membershipCode: member.membershipCode },
		};
	}

	private async reactivateDeletedMember(
		gymId: string,
		memberId: string,
		data: OnboardMember,
		user: AuthenticatedUser,
		image?: string,
	): Promise<BaseResponse<{ memberId: string; membershipCode: number }>> {
		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member?.isDeleted) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Member not found");
		}

		// Reuse a still-active membership when one exists so the machine expiry
		// matches it; otherwise a new plan is required to set a fresh expiry.
		let activeMembershipId: string | null = null;
		const current = member.currentMembership;
		if (current && !current.isDeleted && current.endDate && current.endDate > new Date()) {
			activeMembershipId = current.id;
		} else {
			const latest = await this.memberRepository.findLatestActiveMembership(memberId);
			if (latest?.endDate) {
				activeMembershipId = latest.id;
			}
		}

		let membershipPackage: Package | undefined;
		if (!activeMembershipId) {
			if (!data.packageId || !data.membershipStartDate) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"This member was previously deleted and has no active membership. Select a membership plan to set a new expiry date.",
				);
			}
			const selectedPackage = await this.gymRepository.getMembershipPackage(gymId, data.packageId);
			if (!selectedPackage) {
				throw new MemberError(MemberErrorCode.BAD_REQUEST, "Plan with planId doesnt exists");
			}
			membershipPackage = selectedPackage;
		}

		const restored = await this.memberRepository.restoreDeletedMember(
			memberId,
			gymId,
			data,
			activeMembershipId,
			membershipPackage,
			user.userId,
			image,
		);

		if (data.isMachine && data.serialNumbers?.length) {
			const expiryDate = restored.currentMembership?.endDate;
			if (!expiryDate) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"The membership end date could not be determined for biometric expiry setup.",
				);
			}
			const serialNumbers = [...new Set(data.serialNumbers.map((sn) => sn.trim()).filter(Boolean))];
			const enrollment = await this.prepareMachineEnrollment({
				gymId,
				memberName: restored.name,
				biometricCode: restored.membershipCode,
				serialNumbers,
				knownMember: member,
			});
			if (enrollment.uploadSerialNumbers.length > 0) {
				await this.machineRepository.addUser({
					memberName: restored.name,
					biometricCode: restored.membershipCode,
					apiKey: env.MACHINE_SERVER_API_KEY,
					serialNumbers: enrollment.uploadSerialNumbers,
					cardNumber: data.cardNumber,
					IsBioPasswordUpload: data.IsBioPasswordUpload ?? false,
					IsCardUpload: data.IsCardUpload ?? false,
					IsFaceUpload: data.IsFaceUpload ?? false,
					IsFPUpload: data.IsFPUpload ?? false,
				});
			}
			const expiryWasSet = await this.machineRepository.setUserExpiration({
				apiKey: env.MACHINE_SERVER_API_KEY,
				biometricCode: restored.membershipCode,
				expirationDate: expiryDate,
				serialNumbers,
			});
			if (!expiryWasSet) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"The member was restored and added to the biometric device, but its expiry date could not be set. Check the device connection and retry.",
				);
			}
		}

		this.logger.debug("reactivateDeletedMember: success", { memberId: restored.id });
		return {
			message: activeMembershipId
				? "Member restored with their existing active membership"
				: "Member restored with a new membership",
			success: true,
			data: { memberId: restored.id, membershipCode: restored.membershipCode },
		};
	}
	async pushToMachine(
		gymId: string,
		data: MemberToMachine,
		_user: AuthenticatedUser,
	): Promise<BaseResponse<null>> {
		const member = await this.memberRepository.findByIdAndGym(data.memberId, gymId);
		if (!member || member.isDeleted) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Member not found");
		}

		const membershipEndDate = member.currentMembership?.endDate;
		if (!membershipEndDate || membershipEndDate <= new Date()) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"This member needs an active membership before they can be added to a biometric device. Renew their membership first.",
			);
		}

		const serialNumbers = [...new Set(data.serialNumbers.map((sn) => sn.trim()).filter(Boolean))];
		const machines = await this.machineRepository.getMachines(gymId, serialNumbers);
		if (machines.length < serialNumbers.length) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "one or more serial number not found");
		}
		const enrollment = await this.prepareMachineEnrollment({
			gymId,
			memberName: member.name,
			biometricCode: member.membershipCode,
			serialNumbers,
			knownMember: member,
		});
		if (enrollment.uploadSerialNumbers.length > 0) {
			await this.machineRepository.addUser({
				apiKey: env.MACHINE_SERVER_API_KEY,
				biometricCode: member.membershipCode,
				memberName: member.name,
				serialNumbers: enrollment.uploadSerialNumbers,
				IsBioPasswordUpload: false,
				IsCardUpload: false,
				IsFaceUpload: false,
				IsFPUpload: false,
				cardNumber: undefined,
			});
		}
		await this.memberRepository.createMemberMachines(
			machines.map((machine) => machine.id),
			data.memberId,
		);
		const expiryWasSet = await this.machineRepository.setUserExpiration({
			apiKey: env.MACHINE_SERVER_API_KEY,
			biometricCode: member.membershipCode,
			expirationDate: membershipEndDate,
			serialNumbers,
		});
		if (!expiryWasSet) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"The member was added to the biometric device, but its expiry date could not be set. Check the device connection and retry the member assignment.",
			);
		}
		return {
			message: "Member assigned to machines successfully",
			success: true,
			data: null,
		};
	}

	async getMember(
		memberId: string,
		gymId: string,
		__user: AuthenticatedUser,
	): Promise<BaseResponse<MemberWithDetails>> {
		this.logger.debug("getMember: fetching member", { memberId, gymId });

		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member) {
			throw new MemberError(MemberErrorCode.NOT_FOUND);
		}

		return {
			message: "Member fetched successfully",
			success: true,
			data: member,
		};
	}

	async listMembers(
		gymId: string,
		query: ListMembersQuery,
		__user: AuthenticatedUser,
	): Promise<BaseResponse<MemberListResult>> {
		this.logger.debug("listMembers: fetching members", { gymId });
		if (query.isMachine && query.serialNumber) {
			await this.machineAddonService.assertMachineActive(gymId, query.serialNumber);
		}

		const result = await this.memberRepository.listByGym(gymId, query);

		return {
			message: "Members fetched successfully",
			success: true,
			data: result,
		};
	}
	async changePasswordMember(data: ChangePasswordMember) {
		const memberUser = await this.memberRepository.getMemberUser(data.username);
		if (!memberUser) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "member with username not found");
		}
		if (
			!(await this.authService.comparePassword(data.oldPassword, memberUser.password)) ||
			data.newPassword === data.oldPassword
		) {
			throw new MemberError(MemberErrorCode.FORBIDDEN, "Invalid credentials");
		}
		await this.memberRepository.changePassword({
			username: data.username,
			password: data.newPassword,
		});
		return;
	}

	async updateMember(
		memberId: string,
		gymId: string,
		data: UpdateMember,
		__user: AuthenticatedUser,
		image?: string,
	): Promise<BaseResponse<MemberWithDetails>> {
		this.logger.debug("updateMember: fetching member", {
			memberId,
			gymId,
		});

		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);

		if (!member) {
			throw new MemberError(MemberErrorCode.NOT_FOUND);
		}

		if (data.phone !== undefined && data.phone !== member.phone) {
			const existingPhone = await this.memberRepository.findByPhone(data.phone, gymId);

			if (existingPhone) {
				throw new MemberError(
					MemberErrorCode.CONFLICT,
					"A member with this phone number already exists",
				);
			}
		}

		// New uploaded image
		if (image !== undefined) {
			data.avatarUrl = image;
		}

		const updated = await this.memberRepository.update(memberId, data);

		this.logger.debug("updateMember: success", {
			memberId,
			hasNewImage: image !== undefined,
		});

		return {
			message: "Member updated successfully",
			success: true,
			data: updated,
		};
	}

	async deactivateMember(
		memberId: string,
		gymId: string,
		serialNumbers: string[],
		isMachine: boolean,
		__user: AuthenticatedUser,
	): Promise<BaseResponse<null>> {
		this.logger.debug("deactivateMember: fetching member", { memberId, gymId });

		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member) {
			throw new MemberError(MemberErrorCode.NOT_FOUND);
		}

		const newStatus = member.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";

		await this.memberRepository.updateStatus(memberId, newStatus);

		if (isMachine) {
			await this.machineRepository.toggleUserBlock({
				apiKey: env.MACHINE_SERVER_API_KEY,
				serialNumbers,
				biometricCode: member.membershipCode,
				block: newStatus === "INACTIVE",
			});
		}

		this.logger.debug("status changed success", {
			memberId,
			status: newStatus,
		});

		return {
			message: "Members status changed successfully",
			success: true,
			data: null,
		};
	}
	async deleteMember(
		memberId: string,
		gymId: string,
		serialNumbers: string[] | undefined,
		isMachine: boolean,
		__user: AuthenticatedUser,
	): Promise<BaseResponse<null>> {
		this.logger.debug("deactivateMember: fetching member", { memberId, gymId });

		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member) {
			throw new MemberError(MemberErrorCode.NOT_FOUND);
		}

		if (member.isDeleted) {
			throw new MemberError(MemberErrorCode.BAD_REQUEST, "Member is already deleted");
		}

		await this.memberRepository.delete(memberId);

		if (isMachine && serialNumbers) {
			await this.machineRepository.removeUser({
				apiKey: env.MACHINE_SERVER_API_KEY,
				serialNumbers,
				biometricCode: member.membershipCode,
			});
		}

		return {
			message: "Members deleted successfully",
			success: true,
			data: null,
		};
	}
	async markAttendance(
		data: MarkAttendance,
		user: AuthenticatedUser,
	): Promise<BaseResponse<{ type: CheckInType; timestamp: Date }>> {
		const member = await this.memberRepository.getMemberDashboard(user.memberId!);

		if (!member) {
			throw new MemberError(MemberErrorCode.BAD_REQUEST, "member not found");
		}
		if (member.isDeleted === true) {
			throw new MemberError(MemberErrorCode.FORBIDDEN, "This member account has been deleted.");
		}

		if (member.gym.hash !== data.gym_hash) {
			throw new MemberError(MemberErrorCode.UNAUTHORIZED, "member not from this gym");
		}
		const membership = member.currentMembership;
		if (
			!membership?.isActive ||
			membership.isDeleted ||
			membership.isPaused ||
			(membership.endDate !== null && membership.endDate <= new Date())
		) {
			throw new MemberError(
				MemberErrorCode.FORBIDDEN,
				"An active membership is required to check in.",
			);
		}
		const log = await this.memberRepository.markAttendance(member, data.day);

		return {
			message: `Checked in successfully`,
			success: true,
			data: { type: log.type, timestamp: log.timestamp },
		};
	}

	async markAttendanceForGymMember(
		memberId: string,
		gymId: string,
		data: GymMarkAttendance,
		actor: AuthenticatedUser,
	): Promise<BaseResponse<{ type: CheckInType; timestamp: Date }>> {
		const member = await this.memberRepository.getMemberDashboard(memberId);
		if (!member || member.gymId !== gymId) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Member not found in this gym.");
		}
		if (member.isDeleted) {
			throw new MemberError(MemberErrorCode.FORBIDDEN, "This member account has been deleted.");
		}
		const membership = member.currentMembership;
		if (
			!membership?.isActive ||
			membership.isDeleted ||
			membership.isPaused ||
			(membership.endDate !== null && membership.endDate <= new Date())
		) {
			throw new MemberError(
				MemberErrorCode.FORBIDDEN,
				"An active membership is required to check in.",
			);
		}
		const log = await this.memberRepository.markAttendance(
			member,
			data.day,
			actor.staffId ? { userId: actor.userId, staffId: actor.staffId } : undefined,
		);
		return {
			message: "Checked in successfully",
			success: true,
			data: { type: log.type, timestamp: log.timestamp },
		};
	}

	async getGymOverviewReport(
		gymId: string,
		query: ReportQuery,
		_user: AuthenticatedUser,
	): Promise<BaseResponse<GymOverviewReport>> {
		this.logger.debug("getGymOverviewReport: fetching", { gymId });

		const report = await this.memberRepository.getGymOverviewReport(gymId, query);

		return {
			message: "Gym overview report fetched successfully",
			success: true,
			data: report,
		};
	}

	async getAttendanceReport(
		gymId: string,
		query: ReportQuery,
		_user: AuthenticatedUser,
	): Promise<BaseResponse<AttendanceReport>> {
		this.logger.debug("getAttendanceReport: fetching", { gymId });

		const report = await this.memberRepository.getAttendanceReport(gymId, query);

		return {
			message: "Attendance report fetched successfully",
			success: true,
			data: report,
		};
	}

	async getMemberMetricsReport(
		gymId: string,
		query: ReportQuery,
		_user: AuthenticatedUser,
	): Promise<BaseResponse<MemberMetricsReport>> {
		this.logger.debug("getMemberMetricsReport: fetching", { gymId });

		const report = await this.memberRepository.getMemberMetricsReport(gymId, query);

		return {
			message: "Member metrics report fetched successfully",
			success: true,
			data: report,
		};
	}
	async getMemberAttendance(
		memberId: string,
		gymId?: string,
	): Promise<BaseResponse<MemberAttendanceOut>> {
		this.logger.debug("getMemberattendance completed", memberId);
		const attendance = await this.memberRepository.getMemberattendance(memberId, gymId);
		return {
			message: "attendances fetched successfully",
			success: true,
			data: attendance,
		};
	}
	async getGymAttendance(gymId: string, date: Date): Promise<BaseResponse<MemberAttendanceOut>> {
		this.logger.debug("getMemberGym request recieved");
		const gym = await this.memberRepository.getGymAttendance(gymId, date);
		if (!gym) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "gym not found");
		}
		return {
			message: "gym attendances fetched successfully",
			success: true,
			data: gym,
		};
	}
	async getMemberGym(memberId: string): Promise<BaseResponse<Gym>> {
		this.logger.debug("getMemberGym request recieved");
		const gym = await this.memberRepository.getMemberGym(memberId);
		if (!gym) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "member not found");
		}
		return {
			message: "gym fetched successfully",
			success: true,
			data: gym,
		};
	}
	async getMemberPayments(userId: string): Promise<BaseResponse<Payment[]>> {
		this.logger.debug("getMemberPayments request recieved");
		const payments = await this.memberRepository.getMemberPayments(userId);
		if (!payments) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "member not found");
		}
		return {
			message: "payments fetched successfully",
			success: true,
			data: payments,
		};
	}

	async getMemberPurchases(userId: string): Promise<BaseResponse<unknown>> {
		this.logger.debug("getMemberPurchases request received");
		const member = await this.memberRepository.getMemberByUserId(userId);
		if (!member) {
			return { message: "no purchases", success: true, data: [] };
		}
		const purchases = await this.inventoryRepository.listMemberSales(member.id);
		return { message: "purchases fetched", success: true, data: purchases };
	}
	async profile(memberId: string): Promise<BaseResponse<MemberIncludingUser>> {
		this.logger.debug("profile request recieved , memberId is :", memberId);
		const profile = await this.memberRepository.profile(memberId);
		if (!profile) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "member not found");
		}
		return {
			message: "profile fetched successfully",
			success: true,
			data: profile,
		};
	}
	async getMemberDashboard(memberId: string): Promise<BaseResponse<MemberDashboardOut>> {
		this.logger.debug("getMemberDashboard request recieved , memberId is : ", {
			id: memberId,
		});
		const dashboard = await this.memberRepository.getMemberDashboard(memberId);
		if (!dashboard?.currentMembership) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "no dashboard with member found");
		}
		const plan_name = dashboard.currentMembership.package.name;
		const res: MemberDashboardOut = {
			gymId: dashboard?.gymId,
			memberId: dashboard?.id,
			name: dashboard?.name,
			plan: plan_name,
			days_left: dashboard.currentMembership.endDate,
			activity_graph: dashboard.attendanceAggregate,
			due_amount: dashboard.currentMembership.package.amount,
			metrics: dashboard.memberMetrics,
		};
		return {
			message: "dashboard fetched successfully",
			success: true,
			data: res,
		};
	}
	async getGymOccupancy(memberId: string): Promise<BaseResponse<number>> {
		this.logger.debug("getGymOccupancy request recieved");
		const occupancy = await this.memberRepository.getGymOccupancy(memberId);

		return {
			message: "Occupancy fetched successfully",
			success: true,
			data: occupancy,
		};
	}
	async getMemberMembership(
		memberId: string,
		gymId: string,
	): Promise<
		BaseResponse<
			Prisma.MembershipGetPayload<{
				include: {
					payments: true;
				};
			}>[]
		>
	> {
		const membership = await this.memberRepository.getMemberMembership(memberId, gymId);
		return {
			message: "memberships fetched successfully",
			success: true,
			data: membership,
		};
	}
	async createMemberMembership(
		memberId: string,
		gymId: string,
		data: CreateMemberMembershipInput,
		user: AuthenticatedUser,
	): Promise<BaseResponse<null>> {
		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member || member.isDeleted) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Member not found");
		}

		const membershipPackage = await this.gymRepository.getMembershipPackage(gymId, data.packageId);
		if (!membershipPackage) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"The selected membership plan is no longer available.",
			);
		}

		let previousMembership: Membership | undefined;
		if (data.predecessor) {
			const requestedPredecessor = await this.memberRepository.getMembership(data.predecessor);
			if (!requestedPredecessor || requestedPredecessor.member.id !== memberId) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"The previous membership could not be found. Refresh the member and try again.",
				);
			}
			previousMembership = requestedPredecessor;
		} else if (member.currentMembership) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"An existing membership was found. Refresh the member and renew it again.",
			);
		}

		const membership = await this.memberRepository.createMemberMembership(
			memberId,
			gymId,
			data,
			membershipPackage,
			user.userId,
			previousMembership,
		);
		if (data.isMachine && data.serialNumber && membership.endDate) {
			const expiryWasSet = await this.machineRepository.setUserExpiration({
				apiKey: env.MACHINE_SERVER_API_KEY,
				biometricCode: membership.member.membershipCode,
				expirationDate: membership.endDate,
				serialNumbers: data.serialNumber,
			});
			if (!expiryWasSet) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"The membership was saved, but its expiry date could not be set on the biometric device. Check the device connection and retry the membership update.",
				);
			}
		}
		return {
			message: "memberships create successfully",
			success: true,
		};
	}
	async deleteMemberMembership(
		memberId: string,
		gymId: string,
		membershipId: string,
		user: AuthenticatedUser,
	): Promise<BaseResponse<null>> {
		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member || member.isDeleted) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Member not found");
		}

		const membership = await this.memberRepository.getMembership(membershipId);
		if (!membership || membership.isDeleted || membership.member.id !== memberId) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Membership not found for this member");
		}
		if (membership.successorId) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"This membership has a newer renewal linked to it. Delete the latest membership first.",
			);
		}

		// added: check if there are multiple memberships before allowing deletion
		const memberships = await this.memberRepository.getMemberMembership(memberId, gymId);
		if (memberships.length <= 1) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"Cannot delete the only membership for this member.",
			);
		}

		// Soft-deletes and restores the previous membership as current.
		const restoredEndDate = await this.memberRepository.deleteMemberMembership(
			memberId,
			membershipId,
			gymId,
			user.userId,
			member.name,
		);

		const serialNumbers = this.memberSerialNumbers(member);
		if (serialNumbers.length > 0) {
			// No membership left at all: block entry by expiring the device user.
			const machineExpiry = restoredEndDate ?? new Date(Date.now() - 24 * 60 * 60 * 1000);
			const expiryWasSet = await this.machineRepository.setUserExpiration({
				apiKey: env.MACHINE_SERVER_API_KEY,
				biometricCode: member.membershipCode,
				expirationDate: machineExpiry,
				serialNumbers,
			});
			if (!expiryWasSet) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"The membership was deleted, but the expiry date could not be updated on the biometric device. Check the device connection and retry.",
				);
			}
		}
		return {
			message: "Membership deleted successfully",
			success: true,
			data: null,
		};
	}

	async restrictMemberEntry(
		memberId: string,
		gymId: string,
		block: boolean,
		_user: AuthenticatedUser,
	): Promise<BaseResponse<null>> {
		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member || member.isDeleted) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Member not found");
		}

		const serialNumbers = this.memberSerialNumbers(member);
		if (serialNumbers.length === 0) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"This member is not assigned to any biometric device.",
			);
		}

		let expiry: Date;
		if (block) {
			// Past date blocks entry at the machine.
			expiry = new Date(Date.now() - 24 * 60 * 60 * 1000);
		} else {
			const membershipEndDate = member.currentMembership?.endDate;
			if (!membershipEndDate || membershipEndDate <= new Date()) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"This member has no active membership. Renew the membership before allowing entry.",
				);
			}
			expiry = membershipEndDate;
		}

		const expiryWasSet = await this.machineRepository.setUserExpiration({
			apiKey: env.MACHINE_SERVER_API_KEY,
			biometricCode: member.membershipCode,
			expirationDate: expiry,
			serialNumbers,
		});
		if (!expiryWasSet) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"The device expiry could not be updated. Check the device connection and try again.",
			);
		}

		await this.memberRepository.updateStatus(memberId, block ? "INACTIVE" : "ACTIVE");

		return {
			message: block ? "Member entry restricted" : "Member entry allowed",
			success: true,
			data: null,
		};
	}

	async pauseMembership(
		memberId: string,
		gymId: string,
		days: number,
		_user: AuthenticatedUser,
	): Promise<BaseResponse<null>> {
		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member || member.isDeleted) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Member not found");
		}

		const membership = member.currentMembership;
		if (!membership || membership.isDeleted || !membership.endDate) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"This member has no active membership to pause.",
			);
		}
		if (membership.isPaused) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"This membership is already paused. Resume it before pausing again.",
			);
		}
		if (membership.endDate <= new Date()) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"This membership has already expired. Renew it instead of pausing.",
			);
		}

		const newEndDate = new Date(membership.endDate);
		newEndDate.setDate(newEndDate.getDate() + days);

		await this.memberRepository.pauseMembership(membership.id, newEndDate, days);

		const serialNumbers = this.memberSerialNumbers(member);
		if (serialNumbers.length > 0) {
			const expiryWasSet = await this.machineRepository.setUserExpiration({
				apiKey: env.MACHINE_SERVER_API_KEY,
				biometricCode: member.membershipCode,
				expirationDate: newEndDate,
				serialNumbers,
			});
			if (!expiryWasSet) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"The membership was paused, but the new expiry date could not be set on the biometric device. Check the device connection and resume/pause again to retry.",
				);
			}
		}

		return {
			message: `Membership paused for ${days} day${days === 1 ? "" : "s"}`,
			success: true,
			data: null,
		};
	}

	async resumeMembership(
		memberId: string,
		gymId: string,
		_user: AuthenticatedUser,
	): Promise<BaseResponse<null>> {
		const member = await this.memberRepository.findByIdAndGym(memberId, gymId);
		if (!member || member.isDeleted) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, "Member not found");
		}

		const membership = member.currentMembership;
		if (!membership || membership.isDeleted || !membership.endDate) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"This member has no active membership to resume.",
			);
		}
		if (!membership.isPaused || !membership.pausedAt) {
			throw new MemberError(MemberErrorCode.BAD_REQUEST, "This membership is not paused.");
		}

		// Whole days elapsed since the pause started.
		const elapsedDays = Math.floor(
			(Date.now() - membership.pausedAt.getTime()) / (24 * 60 * 60 * 1000),
		);
		// Days that were added to the expiry but not actually used by the pause.
		const unusedDays = Math.min(
			membership.pausedDays,
			Math.max(0, membership.pausedDays - elapsedDays),
		);

		const newEndDate = new Date(membership.endDate);
		newEndDate.setDate(newEndDate.getDate() - unusedDays);

		// Guard: resuming must never push the expiry beyond pause-time state or
		// before the membership start date.
		if (newEndDate < membership.startDate) {
			throw new MemberError(
				MemberErrorCode.BAD_REQUEST,
				"The membership dates are inconsistent. Please renew the membership instead.",
			);
		}

		await this.memberRepository.resumeMembership(membership.id, newEndDate);

		const serialNumbers = this.memberSerialNumbers(member);
		if (serialNumbers.length > 0) {
			const expiryWasSet = await this.machineRepository.setUserExpiration({
				apiKey: env.MACHINE_SERVER_API_KEY,
				biometricCode: member.membershipCode,
				expirationDate: newEndDate,
				serialNumbers,
			});
			if (!expiryWasSet) {
				throw new MemberError(
					MemberErrorCode.BAD_REQUEST,
					"The membership was resumed, but the expiry date could not be updated on the biometric device. Check the device connection and try again.",
				);
			}
		}

		return {
			message: "Membership resumed",
			success: true,
			data: null,
		};
	}

	private memberSerialNumbers(member: MemberWithDetails): string[] {
		return member.memberMachines.map((mm) => mm.machine.serialNumber);
	}
	//   async bulkOnboardExcelMembers(
	//     gymId: string,
	//     members: bulkAddMembers,
	//     _user: AuthenticatedUser,
	//   ): Promise<
	//     BaseResponse<{
	//       count: number;
	//       failed: { row: number; reason: string }[];
	//     }>
	//   > {
	//     this.logger.debug("bulkOnboardMembers: starting", {
	//       gymId,
	//       count: members.length,
	//     });

	//     const gym = await this.gymRepository.findById({ gymId, isDeleted: false });
	//     if (!gym) {
	//       throw new GymError(GymErrorCode.NOT_FOUND, "gym not found");
	//     }

	//     const phones: string[] = members
	//       .filter((r): r is typeof r & { PhoneNumber: number } => !!r.PhoneNumber)
	//       .map((r) => r.PhoneNumber.toString());
	//     const emails: string[] = members
	//       .filter((r): r is typeof r & { Email: string } => !!r.Email)
	//       .map((r) => r.Email);

	//     const [existingPhones, existingEmails] = await Promise.all([
	//       this.memberRepository.findManyByPhones(phones, gym.id),
	//       this.memberRepository.findManyByEmails(emails, gym.id),
	//     ]);

	//     const existingPhoneSet = new Set<string>(
	//       existingPhones.map((m) => m.phone).filter((e): e is string => e !== null),
	//     );
	//     const existingEmailSet = new Set<string>(
	//       existingEmails.map((m) => m.email).filter((e): e is string => e !== null),
	//     );

	//     const failed: { row: number; reason: string }[] = [];
	//     const valid: ValidMember[] = [];

	//     for (let i = 0; i < members.length; i++) {
	//       const row = members[i];
	//       if (!row) {
	//         continue;
	//       }

	//       if (row.PhoneNumber && existingPhoneSet.has(row.PhoneNumber.toString())) {
	//         failed.push({
	//           row: i + 1,
	//           reason: `Phone ${row.PhoneNumber} already exists`,
	//         });
	//         continue;
	//       }

	//       if (row.Email && existingEmailSet.has(row.Email)) {
	//         failed.push({
	//           row: i + 1,
	//           reason: `Email ${row.Email} already exists`,
	//         });
	//         continue;
	//       }

	//       let membershipCode: number | undefined = row.EmployeeCode;

	//       if (
	//         gym.settings &&
	//         gym.startingMembershipCode !== null &&
	//         gym.settings.biometricPreference === "AUTO"
	//       ) {
	//         membershipCode =
	//           gym.startingMembershipCode + gym.biometricCounter + valid.length;
	//       }

	//       if (membershipCode === undefined || membershipCode === null) {
	//         failed.push({ row: i + 1, reason: "No membership code available" });
	//         continue;
	//       }

	//       valid.push({
	//         membershipCode,
	//         data: {
	//           name: row.EmployeeName,
	//           gender: row.Gender,
	//           phone: row.PhoneNumber.toString(),
	//           emergencyContact: row.EmergencyContact?.toString(),
	//           email: row.Email,
	//           dateOfBirth: row.DOB,
	//           weight: row.Weight,
	//           height: row.Height,
	//           planType: row.MembershipPlan,
	//           membershipAmount: row.MembershipAmount,
	//           membershipStartDate: row.StartDate,
	//           dueAmount: 0,
	//           isMachine: false,
	//         },
	//       });
	//     }

	//     await this.bulkRepository.BulkUploadMembersExcel(
	//       gymId,
	//       valid,
	//       gym.owner.username,
	//     );

	//     if (gym.settings?.biometricPreference === "AUTO" && valid.length > 0) {
	//       await this.gymRepository.update(
	//         gymId,
	//         { biometricCounter: valid.length },
	//         false,
	//       );
	//     }

	//     return {
	//       message: "Bulk upload completed",
	//       success: true,
	//       data: { count: valid.length, failed },
	//     };
	//   }

	async bulkOnboardExcelMembers(
		gymId: string,
		members: bulkAddMembers,
		user: AuthenticatedUser,
	): Promise<
		BaseResponse<{
			count: number;
			failed: { row: number; reason: string }[];
			machineAssigned: number;
			machineUnassigned: number;
			machineAccessPending: number;
			machineFailures: { row: number; machineId: string; reason: string }[];
			unmatchedMachineIds: { row: number; machineId: string }[];
		}>
	> {
		this.logger.debug("bulkOnboardMembers: starting", {
			gymId,
			count: members.length,
		});
		if (user.gymId !== gymId) {
			throw new GymError(GymErrorCode.FORBIDDEN, "not your gym");
		}

		const gym = await this.gymRepository.findById({ gymId, isDeleted: false });
		if (!gym) {
			throw new GymError(GymErrorCode.NOT_FOUND, "gym not found");
		}

		const phones: string[] = members
			.filter((r): r is typeof r & { PhoneNumber: number } => !!r.PhoneNumber)
			.map((r) => r.PhoneNumber.toString());

		const emails: string[] = members
			.filter((r): r is typeof r & { Email: string } => !!r.Email)
			.map((r) => r.Email);

		const [existingPhones, existingEmails] = await Promise.all([
			phones.length > 0
				? this.memberRepository.findManyByPhones(phones, gym.id)
				: Promise.resolve([]),
			emails.length > 0
				? this.memberRepository.findManyByEmails(emails, gym.id)
				: Promise.resolve([]),
		]);

		const existingPhoneSet = new Set<string>(
			existingPhones.map((m) => m.phone).filter((p): p is string => p !== null),
		);
		const existingEmailSet = new Set<string>(
			existingEmails.map((m) => m.email).filter((e): e is string => e !== null),
		);
		const existingCodes = await this.memberRepository.findManyByMembershipCodes(
			gym.id,
			members.map((member) => member.EmployeeCode),
		);
		const seenCodes = new Set(existingCodes.map((member) => member.membershipCode));

		const failed: { row: number; reason: string }[] = [];
		const valid: ValidMember[] = [];

		for (let i = 0; i < members.length; i++) {
			const row = members[i];
			if (!row) {
				continue;
			}

			if (seenCodes.has(row.EmployeeCode)) {
				failed.push({
					row: i + 2,
					reason: `EmployeeCode ${row.EmployeeCode} is already in use in this gym or duplicated in the sheet`,
				});
				continue;
			}

			if (row.PhoneNumber && existingPhoneSet.has(row.PhoneNumber.toString())) {
				failed.push({
					row: i + 2,
					reason: `Phone ${row.PhoneNumber} already exists`,
				});
				continue;
			}

			if (row.Email && existingEmailSet.has(row.Email)) {
				failed.push({
					row: i + 2,
					reason: `Email ${row.Email} already exists`,
				});
				continue;
			}

			seenCodes.add(row.EmployeeCode);
			valid.push({
				membershipCode: row.EmployeeCode,
				rowNumber: i + 2,
				data: {
					EmployeeCode: row.EmployeeCode,
					EmployeeName: row.EmployeeName,
					...(row.Gender && { Gender: row.Gender }),
					...(row.PhoneNumber && { PhoneNumber: row.PhoneNumber }),
					...(row.EmergencyContact && {
						EmergencyContact: row.EmergencyContact,
					}),
					...(row.Email && { Email: row.Email }),
					...(row.DOB && { DOB: row.DOB }),
					...(row.Weight && { Weight: row.Weight }),
					...(row.Height && { Height: row.Height }),
					...(row.MachineID && { MachineID: row.MachineID }),
				},
			});
		}

		const insertedMembers = await this.bulkRepository.BulkUploadMembersExcel(
			gymId,
			valid,
			gym.owner.username,
			user.userId,
		);

		const memberIdByCode = new Map(
			insertedMembers.map((member) => [member.membershipCode, member.id]),
		);
		const requestedSerialNumbers = [
			...new Set(
				valid.flatMap((member) =>
					(member.data.MachineID ?? "")
						.split(",")
						.map((serialNumber) => serialNumber.trim())
						.filter(Boolean),
				),
			),
		];
		let registeredSerialNumbers = new Set<string>();
		let machineLookupFailure: string | null = null;
		if (requestedSerialNumbers.length > 0) {
			try {
				const registeredMachines = await this.machineRepository.getMachines(
					gymId,
					requestedSerialNumbers,
				);
				registeredSerialNumbers = new Set(
					registeredMachines.map((machine) => machine.serialNumber),
				);
			} catch (error) {
				machineLookupFailure =
					error instanceof Error ? error.message : "Machine registration lookup failed.";
				this.logger.error("Could not match imported machine IDs to registered machines", {
					gymId,
					error,
				});
			}
		}
		const machineFailures: { row: number; machineId: string; reason: string }[] = [];
		const unmatchedMachineIds: { row: number; machineId: string }[] = [];
		const rowsWithAssignments = new Set<number>();
		let machineAssigned = 0;
		let machineAccessPending = 0;

		for (const member of valid) {
			const memberId = memberIdByCode.get(member.membershipCode);
			if (!memberId) {
				throw new Error(
					`Created member ${member.membershipCode} could not be matched to its database record.`,
				);
			}
			const serialNumbers = [
				...new Set(
					(member.data.MachineID ?? "")
						.split(",")
						.map((serialNumber) => serialNumber.trim())
						.filter(Boolean),
				),
			];

			for (const serialNumber of serialNumbers) {
				if (machineLookupFailure) {
					machineFailures.push({
						row: member.rowNumber,
						machineId: serialNumber,
						reason: machineLookupFailure,
					});
					continue;
				}
				if (!registeredSerialNumbers.has(serialNumber)) {
					unmatchedMachineIds.push({ row: member.rowNumber, machineId: serialNumber });
					continue;
				}

				try {
					const accessPending = await this.assignImportedMemberToMachine(
						gymId,
						memberId,
						serialNumber,
					);
					machineAssigned++;
					if (accessPending) {
						machineAccessPending++;
					}
					rowsWithAssignments.add(member.rowNumber);
				} catch (error) {
					this.logger.error("Bulk import machine assignment failed", {
						gymId,
						memberId,
						serialNumber,
						error,
					});
					machineFailures.push({
						row: member.rowNumber,
						machineId: serialNumber,
						reason: error instanceof Error ? error.message : "Machine upload failed.",
					});
				}
			}
		}

		console.log(
			`✅ bulkOnboardExcelMembers: inserted=${valid.length} failed=${failed.length} gymId=${gymId}`,
		);
		if (failed.length > 0) {
			console.log("⚠️ bulkOnboardExcelMembers: failed rows", failed);
		}

		return {
			message: "Bulk upload completed",
			success: true,
			data: {
				count: valid.length,
				failed,
				machineAssigned,
				machineUnassigned: valid.length - rowsWithAssignments.size,
				machineAccessPending,
				machineFailures,
				unmatchedMachineIds,
			},
		};
	}

	async bulkOnboardMachineMembers(
		gymId: string,
		serialNumber: string,
		user: AuthenticatedUser,
	): Promise<BaseResponse<null>> {
		if (user.gymId !== gymId) {
			throw new GymError(GymErrorCode.FORBIDDEN, "not your gym");
		}
		await this.machineAddonService.assertMachineActive(gymId, serialNumber);
		const payload = await this.machineRepository.getMachineUsers(
			serialNumber,
			env.MACHINE_SERVER_API_KEY,
		);

		const membershipCodes = payload.map((member: { EmployeeCode: any }) =>
			Number(member.EmployeeCode),
		);

		const members = machineFetchedMembers.parse(membershipCodes);
		await this.bulkRepository.BulkUploadMembersMachine(gymId, members, serialNumber);
		return {
			message: "successfully added members",
			success: true,
			data: null,
		};
	}
}
