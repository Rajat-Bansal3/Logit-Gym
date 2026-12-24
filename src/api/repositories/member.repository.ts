import {
	type AttendanceLog,
	CheckInType,
	type Machines,
	type Member,
	type MemberMachine,
	type MemberMetrics,
	type MemberStatus,
	type Membership,
	type Package,
	type Payment,
	type Prisma,
	type PrismaClient,
} from "../../generated/client";
import { MemberError, MemberErrorCode } from "../../shared/errors/member-errors";
import {
	days,
	type daysEnumType,
	type ListMembersQuery,
	type OnboardMember,
	type ReportQuery,
	type UpdateMember,
} from "../../shared/types/member.types";
import type { CreateMemberMembershipInput } from "../../shared/types/payment.types";
import {
	computeAge,
	computeMembershipEndDate,
	computeStreakUpdate,
	getWeekStart,
} from "../../shared/utils/util_functions";
import { AuthService } from "../services/auth.service";

export type MemberWithDetails = Member & {
	currentMembership: (Membership & { package: Package }) | null;
	memberMetrics: MemberMetrics | null;
	memberMachines: (MemberMachine & { machine: Machines })[];
};

export type MemberListResult = {
	members: MemberWithDetails[];
	total: number;
	page: number;
	limit: number;
};

const memberWithDetails = {
	currentMembership: {
		include: {
			package: true,
		},
	},
	memberMetrics: true,
	memberMachines: {
		include: {
			machine: true,
		},
	},
} satisfies Prisma.MemberInclude;

export type GymOverviewReport = {
	totalRevenue: number;
	activeMembers: number;
	expiring: {
		count: number;
	};
	expired: {
		count: number;
		dueAmount: number;
	};
	inactiveMembers: number;
	suspendedMembers: number;
	newMembersInRange: number;
};

export type AttendanceReport = {
	totalCheckIns: number;
	totalCheckOuts: number;
	uniqueMembers: number;
	hourlyTraffic: { hour: number; count: number }[];
	weeklyActivity: { day: string; total: number }[];
	dailyBreakdown: { date: string; checkIns: number; checkOuts: number }[];
};

export type MemberMetricsReport = {
	averageAttendancePercentage: number;
	averageStreak: number;
	topAttendees: {
		memberId: string;
		name: string;
		attendancePercentage: number;
		currentStreak: number;
	}[];
	paymentStatusBreakdown: {
		status: string;
		count: number;
	}[];
	churnRisk: {
		memberId: string;
		name: string;
		lastCheckIn: Date | null;
		daysSinceLastCheckIn: number | null;
	}[];
};

export type MemberIncludingUser = Prisma.MemberGetPayload<{
	include: {
		user: true;
	};
}>;

export type MemberDashboardData = Prisma.MemberGetPayload<{
	include: {
		gym: {
			include: {
				gymProfile: true;
			};
		};
		memberMetrics: true;
		currentMembership: {
			include: {
				package: true;
			};
		};
		user: true;
	};
}>;
export type MemberDashboardOut = {
	memberId: string;
	gymId: string;
	name: string;
	plan: string;
	days_left: Date | null;
	due_amount: number;
	activity_graph: number[];
	metrics: MemberMetrics | null;
};
export type MemberAttendanceOut = Prisma.AttendanceLogGetPayload<{
	include: {
		member: {
			select: {
				name: true;
			};
		};
	};
}>[];

export class MemberRepository {
	private authService: AuthService;
	constructor(private readonly prisma: PrismaClient) {
		this.authService = new AuthService();
	}

	async findByPhone(phone: string, gymId: string): Promise<Member | null> {
		return this.prisma.member.findUnique({
			where: {
				gymId_phone: {
					gymId,
					phone,
				},
			},
		});
	}
	async findByMembershipCode(gymId: string, membershipCode: number): Promise<Member | null> {
		// Includes soft-deleted members: their number remains permanently reserved.
		return this.prisma.member.findUnique({
			where: { gymId_membershipCode: { gymId, membershipCode } },
		});
	}
	async findManyByMembershipCodes(
		gymId: string,
		membershipCodes: number[],
	): Promise<{ membershipCode: number }[]> {
		if (membershipCodes.length === 0) {
			return [];
		}
		return this.prisma.member.findMany({
			where: { gymId, membershipCode: { in: membershipCodes } },
			select: { membershipCode: true },
		});
	}
	async findManyByPhones(phones: string[], gymId: string): Promise<{ phone: string | null }[]> {
		return this.prisma.member.findMany({
			where: {
				gymId,
				phone: { in: phones },
			},
			select: { phone: true },
		});
	}

	async findManyByEmails(emails: string[], gymId: string): Promise<{ email: string | null }[]> {
		return this.prisma.member.findMany({
			where: {
				gymId,
				email: { in: emails },
			},
			select: { email: true },
		});
	}

	async findByPhoneAndGym(phone: string, gymId: string): Promise<Member | null> {
		return this.prisma.member.findFirst({ where: { phone, gymId } });
	}

	async findByIdAndGym(memberId: string, gymId: string): Promise<MemberWithDetails | null> {
		return this.prisma.member.findFirst({
			where: { id: memberId, gymId },
			include: memberWithDetails,
		});
	}

	async listByGym(gymId: string, query: ListMembersQuery): Promise<MemberListResult> {
		const { status, search, page, limit, isMachine, serialNumber, category } = query;
		const skip = (page - 1) * limit;

		const now = new Date();
		const tenDaysFromNow = new Date();
		tenDaysFromNow.setDate(now.getDate() + 10);

		// Bulk/machine-synced members can exist with no membership record at all
		// (no package was ever assigned). They should still show up as "active"
		// instead of silently disappearing from every category filter.
		let membershipCondition: Prisma.MemberWhereInput | undefined;
		switch (category) {
			case "active":
				membershipCondition = {
					OR: [
						{ currentMembership: { endDate: { gt: tenDaysFromNow } } },
						{ currentMembershipId: null },
					],
				};
				break;

			case "expiring":
				membershipCondition = {
					currentMembership: {
						endDate: {
							gte: now,
							lte: tenDaysFromNow,
						},
					},
				};
				break;

			case "expired":
				membershipCondition = {
					currentMembership: {
						endDate: {
							lt: now,
						},
					},
				};
				break;

			default:
				break;
		}

		const andConditions: Prisma.MemberWhereInput[] = [];

		if (search !== undefined) {
			andConditions.push({
				OR: [
					{ name: { contains: search, mode: "insensitive" } },
					{ phone: { contains: search } },
					{ username: { contains: search, mode: "insensitive" } },
				],
			});
		}

		if (membershipCondition) {
			andConditions.push(membershipCondition);
		}

		const where: Prisma.MemberWhereInput = {
			gymId,
			...(status !== undefined && { status }),
			...(isMachine === true &&
				serialNumber !== undefined && {
				memberMachines: { some: { machine: { serialNumber } } },
			}),
			...(category === "no-machine" && { memberMachines: { none: {} } }),
			...(category === "deleted" ? { isDeleted: true } : { isDeleted: false }),
			...(andConditions.length > 0 && { AND: andConditions }),
		};

		console.log("📋 MemberRepository.listByGym: query", {
			gymId,
			category,
			status,
			search,
			isMachine,
			serialNumber,
			where: JSON.stringify(where),
		});

		const [members, total] = await Promise.all([
			this.prisma.member.findMany({
				where,
				skip,
				take: limit,
				orderBy: { createdAt: "desc" },
				include: memberWithDetails,
			}),
			this.prisma.member.count({ where }),
		]);

		console.log(
			`📋 MemberRepository.listByGym: found ${members.length}/${total} members for category="${category}"`,
		);

		return { members, total, page, limit };
	}

	async create(
		gymId: string,
		lastCode: number,
		input: OnboardMember,
		gym_username: string,
		membershipPackage: Package,
		createdById: string,
		image?: string,
	): Promise<MemberWithDetails> {
		const startDate = input.membershipStartDate;
		if (!startDate) {
			throw new MemberError(MemberErrorCode.BAD_REQUEST, "Membership start date is required");
		}
		const endDate = computeMembershipEndDate(startDate, membershipPackage.days ?? 730);

		return this.prisma.$transaction(
			async (tx) => {
				const actorGym = await tx.gym.findFirst({
					where: {
						id: gymId,
						OR: [
							{ ownerId: createdById },
							{ staffProfiles: { some: { userId: createdById, isActive: true } } },
						],
					},
					select: { id: true },
				});
				if (!actorGym) {
					throw new MemberError(MemberErrorCode.FORBIDDEN, "not your gym");
				}
				const username = `${gym_username}_${lastCode}`.trim().toLowerCase().replace(" ", "_");
				const password = `${lastCode}`.trim();

				const member = await tx.member.create({
					data: {
						gymId,
						createdById,
						name: input.name,
						username: username,
						...(input.address && { address: input.address }),
						membershipCode: lastCode,
						phone: input.phone,
						gender: input.gender,
						...(input.dateOfBirth !== undefined && {
							dateOfBirth: input.dateOfBirth,
							age: computeAge(input.dateOfBirth),
						}),
						...(input.email !== undefined && { email: input.email }),
						...(input.emergencyContact !== undefined && {
							emergencyContact: input.emergencyContact,
						}),
						...(input.weight !== undefined && { weight: input.weight }),
						...(input.height !== undefined && { height: input.height }),
						...(image !== undefined && { avatarUrl: image }),
					},
				});
				await tx.user.create({
					data: {
						...(input.email && { email: input.email }),
						username: username,
						password: await this.authService.hashPassword(password),
						role: "MEMBER",

						member: {
							connect: { username: username },
						},
					},
				});
				if (input.isMachine && input.serialNumbers && input.serialNumbers?.length > 0) {
					const machines = await tx.machines.findMany({
						where: {
							serialNumber: { in: input.serialNumbers },
							gymId,
						},
						select: { id: true },
					});

					await tx.memberMachine.createMany({
						data: machines.map((machine) => ({
							memberId: member.id,
							machineId: machine.id,
						})),
					});
				}
				const membership = await tx.membership.create({
					data: {
						memberId: member.id,
						startDate,
						endDate,
						isActive: true,
						packageId: membershipPackage.id,
					},
				});
				await tx.payment.create({
					data: {
						amount: membershipPackage.amount,
						gymId,
						memberId: member.id,
						membershipId: membership.id,
						createdById,
						category: "Membership",
						paidDate: new Date(),
						type: "CREDIT",
					},
				});
				await tx.gymMetrics.update({
					where: {
						gymId,
					},
					data: {
						totalRevenue: {
							increment: membershipPackage.amount,
						},
					},
				});
				await tx.memberMetrics.create({
					data: { memberId: member.id, paymentStatus: "PAID" },
				});
				const creator = await tx.user.findUniqueOrThrow({
					where: { id: createdById },
					select: {
						username: true,
						staffProfile: { select: { fullName: true } },
					},
				});
				await tx.activityLog.create({
					data: {
						gymId,
						actorUserId: createdById,
						actorName: creator.staffProfile?.fullName ?? creator.username,
						action: "member.created",
						summary: `Created member ${member.name}`,
						metadata: { memberId: member.id, memberName: member.name },
					},
				});
				await tx.activityLog.create({
					data: {
						gymId,
						actorUserId: createdById,
						actorName: creator.staffProfile?.fullName ?? creator.username,
						action: "finance.membership.created",
						summary: `Created a membership for ${member.name}`,
						metadata: {
							memberId: member.id,
							membershipId: membership.id,
							amount: membershipPackage.amount,
						},
					},
				});

				const updated = await tx.member.update({
					where: { id: member.id },
					data: { currentMembershipId: membership.id },
					include: memberWithDetails,
				});

				return updated;
			},
			{ timeout: 10000, maxWait: 10000 },
		);
	}

	async update(memberId: string, input: UpdateMember): Promise<MemberWithDetails> {
		return this.prisma.member.update({
			where: { id: memberId },
			data: {
				...(input.name !== undefined && { name: input.name }),
				...(input.address !== undefined && { address: input.address }),
				...(input.phone !== undefined && { phone: input.phone }),
				...(input.gender !== undefined && { gender: input.gender }),
				...(input.status !== undefined && { status: input.status }),
				...(input.email !== undefined && { email: input.email ?? null }),
				...(input.emergencyContact !== undefined && {
					emergencyContact: input.emergencyContact ?? null,
				}),
				...(input.weight !== undefined && { weight: input.weight ?? null }),
				...(input.height !== undefined && { height: input.height ?? null }),
				...(input.dateOfBirth !== undefined && {
					dateOfBirth: input.dateOfBirth,
					age: computeAge(input.dateOfBirth),
				}),
				...(input.avatarUrl !== undefined && {
					avatarUrl: input.avatarUrl,
				}),
			},
			include: memberWithDetails,
		});
	}
	async updateStatus(memberId: string, status: MemberStatus): Promise<Member> {
		return this.prisma.member.update({
			where: { id: memberId },
			data: { status },
		});
	}

	// async updateStatus(memberId: string, currStatus: MemberStatus): Promise<Member> {
	// 	switch (currStatus) {
	// 		case "ACTIVE":
	// 			return this.prisma.member.update({
	// 				where: { id: memberId },
	// 				data: { status: "INACTIVE" },
	// 			});
	// 		case "INACTIVE":
	// 			return this.prisma.member.update({
	// 				where: { id: memberId },
	// 				data: { status: "ACTIVE" },
	// 			});

	// 		default:
	// 			return this.prisma.member.update({
	// 				where: { id: memberId },
	// 				data: {},
	// 			});
	// 	}
	// }
	async delete(memberId: string) {
		await this.prisma.member.update({
			where: {
				id: memberId,
			},
			data: {
				isDeleted: true,
			},
		});
	}

	async markAttendance(
		member: Prisma.MemberGetPayload<{
			include: {
				user: true;
				currentMembership: true;
				gym: { include: { gymProfile: true } };
			};
		}>,
		day: daysEnumType,
		activityActor?: { userId: string; staffId?: string },
	): Promise<AttendanceLog> {
		return this.prisma.$transaction(async (tx) => {
			const log = await tx.attendanceLog.create({
				data: {
					gymId: member.gymId,
					memberId: member.id,
					type: "IN",
					membershipCode: member.membershipCode,
				},
			});

			const mem_metrics = await tx.memberMetrics.findUnique({
				where: { memberId: member.id },
			});

			const { newStreak, alreadyCheckedInToday } = computeStreakUpdate(
				mem_metrics?.currentStreak ?? 0,
				mem_metrics?.lastCheckIn ?? null,
				log.timestamp,
			);

			const totalCheckIns = (mem_metrics?.totalCheckIns ?? 0) + (alreadyCheckedInToday ? 0 : 1);
			const daysSinceJoin = Math.max(
				1,
				Math.ceil((log.timestamp.getTime() - member.joinDate.getTime()) / 86_400_000),
			);
			const attendancePercentage = Math.min(100, (totalCheckIns / daysSinceJoin) * 100);

			await tx.memberMetrics.upsert({
				where: { memberId: member.id },
				create: {
					memberId: member.id,
					lastCheckIn: log.timestamp,
					totalCheckIns: 1,
					currentStreak: newStreak,
					attendancePercentage,
					lastUpdated: new Date(),
				},
				update: {
					lastCheckIn: log.timestamp,
					...(alreadyCheckedInToday ? {} : { totalCheckIns: { increment: 1 } }),
					currentStreak: newStreak,
					attendancePercentage,
					lastUpdated: new Date(),
				},
			});

			if (!alreadyCheckedInToday) {
				const aggregate = [...member.attendanceAggregate];
				const dayIndex = days.indexOf(day);
				aggregate[dayIndex] = (aggregate[dayIndex] ?? 0) + 1;
				await tx.member.update({
					where: { id: member.id },
					data: { attendanceAggregate: aggregate },
				});

				const weekStart = getWeekStart(log.timestamp);
				const dayIncrement: Record<string, unknown> = {
					[day]: { increment: 1 },
				};
				const dayCreate: Record<string, unknown> = { [day]: 1 };

				await tx.weeklyActivity.upsert({
					where: { memberId_weekStart: { memberId: member.id, weekStart } },
					create: {
						memberId: member.id,
						gymId: member.gymId,
						weekStart,
						...dayCreate,
					} as Prisma.WeeklyActivityUncheckedCreateInput,
					update: dayIncrement as Prisma.WeeklyActivityUpdateInput,
				});
			}

			const dateOnly = new Date(
				Date.UTC(
					log.timestamp.getUTCFullYear(),
					log.timestamp.getUTCMonth(),
					log.timestamp.getUTCDate(),
				),
			);
			const hour = log.timestamp.getUTCHours();

			await tx.hourlyTraffic.upsert({
				where: {
					gymId_date_hour: { gymId: member.gymId, date: dateOnly, hour },
				},
				create: { gymId: member.gymId, date: dateOnly, hour, count: 1 },
				update: { count: { increment: 1 } },
			});

			if (activityActor?.staffId) {
				const staffProfile = await tx.staffProfile.findFirst({
					where: {
						id: activityActor.staffId,
						userId: activityActor.userId,
						gymId: member.gymId,
						isActive: true,
					},
					select: { fullName: true },
				});
				if (staffProfile) {
					await tx.activityLog.create({
						data: {
							gymId: member.gymId,
							actorUserId: activityActor.userId,
							actorName: staffProfile.fullName,
							action: "attendance.member.checked_in",
							summary: `Checked in ${member.name}`,
							metadata: { memberId: member.id, attendanceId: log.id },
						},
					});
				}
			}

			return log;
		});
	}

	async getGymOverviewReport(gymId: string, query: ReportQuery): Promise<GymOverviewReport> {
		const { from, to } = query;
		const hasDateFilter = from !== undefined || to !== undefined;
		const dateFilter = {
			...(from !== undefined && { gte: from }),
			...(to !== undefined && { lte: to }),
		};

		const [members, metrics, statusCounts, newMembers] = await Promise.all([
			this.prisma.member.findMany({
				where: {
					gymId: gymId,
				},
				select: {
					currentMembership: {
						select: {
							endDate: true,
							package: {
								select: {
									amount: true,
								},
							},
						},
					},
				},
			}),
			this.prisma.gymMetrics.findUnique({
				where: { gymId },
				select: {
					totalRevenue: true,
				},
			}),
			this.prisma.member.groupBy({
				by: ["status"],
				where: { gymId, isDeleted: false },
				orderBy: { status: "asc" },
				_count: true,
			}),
			this.prisma.member.count({
				where: {
					gymId,
					...(hasDateFilter && { createdAt: dateFilter }),
					isDeleted: false,
				},
			}),
		]);
		const memberMap = {
			expiring: {
				count: 0,
			},
			expired: {
				count: 0,
				dueAmount: 0,
			},
		};
		members.forEach((member) => {
			const currMemEndDate = member.currentMembership?.endDate;
			if (!currMemEndDate) {
				return;
			}
			const currDate = new Date();
			const fiveDaysBeforeEnd = new Date(currMemEndDate.getTime() - 5 * 24 * 60 * 60 * 1000);
			const amount = member.currentMembership?.package.amount || 0;
			if (currDate > currMemEndDate) {
				memberMap.expired.count++;
				memberMap.expired.dueAmount += amount;
			} else if (currDate >= fiveDaysBeforeEnd && currDate <= currMemEndDate) {
				memberMap.expiring.count++;
			}
		});

		const statusMap = {
			ACTIVE: 0,
			INACTIVE: 0,
			SUSPENDED: 0,
		};
		statusCounts.forEach((row) => {
			statusMap[row.status] = row._count as number;
		});

		return {
			totalRevenue: metrics?.totalRevenue ?? 0,
			activeMembers: statusMap.ACTIVE ?? 0,
			expiring: memberMap.expiring,
			expired: memberMap.expired,
			inactiveMembers: statusMap.INACTIVE ?? 0,
			suspendedMembers: statusMap.SUSPENDED ?? 0,
			newMembersInRange: newMembers,
		};
		// return {
		// 	totalRevenue: 0,
		// 	pendingDues: 0,
		// 	growthPercentage: 0,
		// 	activeMembers: 0,
		// 	inactiveMembers: 0,
		// 	suspendedMembers: 0,
		// 	newMembersInRange: 0,
		// };
	}

	async getAttendanceReport(gymId: string, query: ReportQuery): Promise<AttendanceReport> {
		const { from, to } = query;
		const hasDateFilter = from !== undefined || to !== undefined;
		const dateFilter = {
			...(from !== undefined && { gte: from }),
			...(to !== undefined && { lte: to }),
		};

		const [logs, hourlyRows, weeklyRows] = await Promise.all([
			this.prisma.attendanceLog.findMany({
				where: {
					gymId,
					...(hasDateFilter && { timestamp: dateFilter }),
				},
				orderBy: { timestamp: "asc" },
			}),
			this.prisma.hourlyTraffic.groupBy({
				by: ["hour"],
				where: {
					gymId,
					...(hasDateFilter && { date: dateFilter }),
				},
				_sum: { count: true },
				orderBy: { hour: "asc" },
			}),
			this.prisma.weeklyActivity.findMany({
				where: {
					gymId,
					...(hasDateFilter && { weekStart: dateFilter }),
				},
			}),
		]);

		const dailyMap = new Map<string, { checkIns: number; checkOuts: number }>();
		for (const log of logs) {
			const day = log.timestamp.toISOString().slice(0, 10);
			const existing = dailyMap.get(day) ?? { checkIns: 0, checkOuts: 0 };
			if (log.type === CheckInType.IN) {
				existing.checkIns++;
			} else {
				existing.checkOuts++;
			}
			dailyMap.set(day, existing);
		}

		return {
			totalCheckIns: logs.filter((l) => l.type === CheckInType.IN).length,
			totalCheckOuts: logs.filter((l) => l.type === CheckInType.OUT).length,
			uniqueMembers: new Set(logs.map((l) => l.memberId)).size,
			hourlyTraffic: hourlyRows.map((r) => ({
				hour: r.hour,
				count: r._sum?.count ?? 0,
			})),
			weeklyActivity: days.map((day) => ({
				day,
				total: weeklyRows.reduce((sum, row) => sum + row[day], 0),
			})),
			dailyBreakdown: Array.from(dailyMap.entries()).map(([date, v]) => ({
				date,
				...v,
			})),
		};
	}

	async getMemberMetricsReport(gymId: string, _query: ReportQuery): Promise<MemberMetricsReport> {
		const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000);

		const [averages, topAttendees, churnRisk, paymentStatusBreakdown] = await Promise.all([
			this.prisma.memberMetrics.aggregate({
				where: { member: { gymId, status: "ACTIVE", isDeleted: false } },
				_avg: {
					attendancePercentage: true,
					currentStreak: true,
				},
			}),

			this.prisma.memberMetrics.findMany({
				where: { member: { gymId, status: "ACTIVE", isDeleted: false } },
				orderBy: { attendancePercentage: "desc" },
				take: 10,
				include: {
					member: { select: { id: true, name: true } },
				},
			}),

			this.prisma.memberMetrics.findMany({
				where: {
					member: { gymId, status: "ACTIVE", isDeleted: false },
					OR: [{ lastCheckIn: { lt: sevenDaysAgo } }, { lastCheckIn: null }],
				},
				orderBy: { lastCheckIn: "asc" },
				take: 20,
				include: {
					member: { select: { id: true, name: true } },
				},
			}),

			this.prisma.memberMetrics.groupBy({
				by: ["paymentStatus"],
				where: { member: { gymId, isDeleted: false } },
				_count: { paymentStatus: true },
			}),
		]);

		return {
			averageAttendancePercentage: averages._avg.attendancePercentage ?? 0,
			averageStreak: averages._avg.currentStreak ?? 0,
			topAttendees: topAttendees.map((m) => ({
				memberId: m.member.id,
				name: m.member.name,
				attendancePercentage: m.attendancePercentage,
				currentStreak: m.currentStreak,
			})),
			churnRisk: churnRisk.map((m) => ({
				memberId: m.member.id,
				name: m.member.name,
				lastCheckIn: m.lastCheckIn,
				daysSinceLastCheckIn:
					m.lastCheckIn === null
						? null
						: Math.floor((Date.now() - m.lastCheckIn.getTime()) / 86_400_000),
			})),
			paymentStatusBreakdown: paymentStatusBreakdown.map((r) => ({
				status: r.paymentStatus,
				count: r._count.paymentStatus,
			})),
		};
	}
	async getMemberattendance(memberId: string, gymId?: string): Promise<MemberAttendanceOut> {
		return await this.prisma.attendanceLog.findMany({
			where: {
				memberId: memberId,
				...(gymId && { member: { gymId } }),
			},
			include: {
				member: {
					select: {
						name: true,
					},
				},
			},
		});
	}
	async getMemberGym(memberId: string): Promise<Prisma.GymGetPayload<{
		include: {
			gymProfile: true;
		};
	}> | null> {
		const member = await this.prisma.member.findUnique({
			where: {
				id: memberId,
			},
			include: {
				gym: {
					include: {
						gymProfile: true,
					},
				},
			},
		});
		if (!member) {
			return null;
		} else {
			return member.gym;
		}
	}
	async getMemberPayments(userId: string): Promise<Payment[]> {
		const memberId = await this.prisma.member.findUnique({
			where: {
				userId,
			},
			select: {
				id: true,
			},
		});
		if (!memberId) {
			return [];
		}
		return await this.prisma.payment.findMany({
			where: {
				memberId: memberId.id,
				// Inventory items have their own My Purchases screen; keep the
				// billing/receipts list focused on membership and regular payments.
				saleId: null,
			},
			include: {
				gym: true,
			},
		});
	}

	async getMemberByUserId(userId: string) {
		return this.prisma.member.findUnique({
			where: { userId },
			select: { id: true },
		});
	}
	async profile(memberId: string): Promise<MemberIncludingUser | null> {
		return await this.prisma.member.findUnique({
			where: {
				id: memberId,
			},
			include: {
				user: true,
				currentMembership: true,
			},
		});
	}
	async getMemberDashboard(memberId: string): Promise<MemberDashboardData | null> {
		return await this.prisma.member.findUnique({
			where: {
				id: memberId,
			},
			include: {
				user: true,
				currentMembership: {
					include: {
						package: true,
					},
				},
				gym: {
					include: {
						gymProfile: true,
					},
				},
				memberMetrics: true,
			},
		});
	}
	async getGymOccupancy(memberId: string): Promise<number> {
		const member = await this.prisma.member.findUnique({
			where: {
				id: memberId,
			},
			select: {
				gymId: true,
			},
		});
		if (!member) {
			throw new MemberError(MemberErrorCode.NOT_FOUND, " member not found");
		}
		// currentOccupancy is kept fresh by the decay-occupancy cron, not computed here.
		const metrics = await this.prisma.gymMetrics.findUnique({
			where: { gymId: member.gymId },
			select: { currentOccupancy: true },
		});
		return metrics?.currentOccupancy ?? 0;
	}
	async getGymAttendance(gymId: string, date: Date): Promise<MemberAttendanceOut> {
		const startOfDay = new Date(date);
		startOfDay.setUTCHours(0, 0, 0, 0);

		const endOfDay = new Date(date);
		endOfDay.setUTCHours(23, 59, 59, 999);
		return await this.prisma.attendanceLog.findMany({
			where: {
				gymId: gymId,
				createdAt: {
					gte: startOfDay,
					lte: endOfDay,
				},
			},
			include: {
				member: {
					select: {
						name: true,
					},
				},
			},
		});
	}
	async getMemberMembership(
		memberId: string,
		gymId: string,
	): Promise<
		Prisma.MembershipGetPayload<{
			include: {
				payments: true;
			};
		}>[]
	> {
		return await this.prisma.membership.findMany({
			where: {
				memberId: memberId,
				isDeleted: false,
				member: { gymId },
			},
			include: {
				payments: true,
			},
		});
	}
	async getMembership(membershipId: string) {
		return await this.prisma.membership.findUnique({
			where: {
				id: membershipId,
			},
			include: {
				member: {
					select: {
						id: true,
						membershipCode: true,
					},
				},
			},
		});
	}
	async createMemberMembership(
		memberId: string,
		gymId: string,
		data: CreateMemberMembershipInput,
		membershipPackage: Package,
		createdById: string,
		currentMembership?: Membership,
	) {
		const newMembership = await this.prisma.$transaction(
			async (tx) => {
				const [actor, actorGym] = await Promise.all([
					tx.user.findUnique({
						where: { id: createdById },
						select: {
							username: true,
							staffProfile: { select: { fullName: true } },
						},
					}),
					tx.gym.findFirst({
						where: {
							id: gymId,
							OR: [
								{ ownerId: createdById },
								{ staffProfiles: { some: { userId: createdById, isActive: true } } },
							],
						},
						select: { id: true },
					}),
				]);
				if (!actor || !actorGym) {
					throw new MemberError(MemberErrorCode.FORBIDDEN, "not your gym");
				}
				const newMembership = await tx.membership.create({
					data: {
						memberId: memberId,
						startDate: data.startDate,
						endDate: computeMembershipEndDate(data.startDate, membershipPackage.days ?? 730),
						packageId: data.packageId,
					},
					select: {
						id: true,
						endDate: true,
						member: {
							select: {
								gymId: true,
								membershipCode: true,
								name: true,
							},
						},
					},
				});
				if (currentMembership) {
					await tx.membership.update({
						where: {
							id: currentMembership.id,
						},
						data: {
							successorId: newMembership.id,
						},
					});
				}

				// Only promote the new membership to "current" if the existing one has
				// already ended (or there wasn't one). Otherwise the current membership
				// is still active and the new one is a scheduled/future membership.
				const currentIsStillActive =
					currentMembership?.endDate && currentMembership.endDate > new Date();
				if (!currentIsStillActive) {
					await tx.member.update({
						where: {
							id: memberId,
						},
						data: {
							currentMembershipId: newMembership.id,
						},
					});
				}

				await tx.payment.create({
					data: {
						amount: membershipPackage.amount,
						description: "membership payment",
						memberId: memberId,
						membershipId: newMembership.id,
						gymId: newMembership.member.gymId,
						createdById,
						type: "CREDIT",
						category: "Membership",
					},
				});
				await tx.activityLog.create({
					data: {
						gymId: newMembership.member.gymId,
						actorUserId: createdById,
						actorName: actor.staffProfile?.fullName ?? actor.username,
						action: "finance.membership.created",
						summary: `Created a membership for ${newMembership.member.name}`,
						metadata: {
							memberId,
							membershipId: newMembership.id,
							amount: membershipPackage.amount,
						},
					},
				});
				return newMembership;
			},
			{
				timeout: 25000,
			},
		);
		return newMembership;
	}
	async deleteMemberMembership(
		memberId: string,
		membershipId: string,
		gymId: string,
		deletedById: string,
		memberName: string,
	) {
		return this.prisma.$transaction(async (tx) => {
			const [actor, actorGym] = await Promise.all([
				tx.user.findUnique({
					where: { id: deletedById },
					select: { username: true, staffProfile: { select: { fullName: true } } },
				}),
				tx.gym.findFirst({
					where: {
						id: gymId,
						OR: [
							{ ownerId: deletedById },
							{ staffProfiles: { some: { userId: deletedById, isActive: true } } },
						],
					},
					select: { id: true },
				}),
			]);
			if (!actor || !actorGym) {
				throw new MemberError(MemberErrorCode.FORBIDDEN, "not your gym");
			}
			await tx.membership.update({
				where: {
					id: membershipId,
				},
				data: {
					isDeleted: true,
					isActive: false,
				},
			});

			const member = await tx.member.findUnique({
				where: { id: memberId },
				select: { currentMembershipId: true },
			});

			// Restore the latest remaining membership as "current" when the
			// deleted one was the current membership. This also drives the
			// expiry date that gets synced back to the machine.
			const latest = await tx.membership.findFirst({
				where: {
					memberId,
					isDeleted: false,
				},
				orderBy: {
					endDate: "desc",
				},
				select: {
					id: true,
					endDate: true,
				},
			});

			if (member?.currentMembershipId === membershipId) {
				await tx.member.update({
					where: { id: memberId },
					data: { currentMembershipId: latest?.id ?? null },
				});
			}
			await tx.activityLog.create({
				data: {
					gymId,
					actorUserId: deletedById,
					actorName: actor.staffProfile?.fullName ?? actor.username,
					action: "finance.membership.deleted",
					summary: `Deleted a membership for ${memberName}`,
					metadata: { memberId, membershipId },
				},
			});

			return latest?.endDate ?? null;
		});
	}

	async pauseMembership(membershipId: string, newEndDate: Date, days: number) {
		return this.prisma.membership.update({
			where: { id: membershipId },
			data: {
				isPaused: true,
				pausedAt: new Date(),
				pausedDays: days,
				endDate: newEndDate,
			},
		});
	}

	async findLatestActiveMembership(memberId: string): Promise<Membership | null> {
		return this.prisma.membership.findFirst({
			where: {
				memberId,
				isDeleted: false,
				endDate: { gt: new Date() },
			},
			orderBy: { endDate: "desc" },
		});
	}

	async restoreDeletedMember(
		memberId: string,
		gymId: string,
		input: OnboardMember,
		activeMembershipId: string | null,
		membershipPackage?: Package,
		createdById?: string,
		image?: string,
	): Promise<MemberWithDetails> {
		return this.prisma.$transaction(
			async (tx) => {
				if (createdById) {
					const actorGym = await tx.gym.findFirst({
						where: {
							id: gymId,
							OR: [
								{ ownerId: createdById },
								{ staffProfiles: { some: { userId: createdById, isActive: true } } },
							],
						},
						select: { id: true },
					});
					if (!actorGym) {
						throw new MemberError(MemberErrorCode.FORBIDDEN, "not your gym");
					}
				}
				await tx.member.update({
					where: { id: memberId },
					data: {
						name: input.name,
						phone: input.phone,
						gender: input.gender,
						...(input.address && { address: input.address }),
						...(input.dateOfBirth !== undefined && {
							dateOfBirth: input.dateOfBirth,
							age: computeAge(input.dateOfBirth),
						}),
						...(input.email !== undefined && { email: input.email }),
						...(input.emergencyContact !== undefined && {
							emergencyContact: input.emergencyContact,
						}),
						...(input.weight !== undefined && { weight: input.weight }),
						...(input.height !== undefined && { height: input.height }),
						...(image !== undefined && { avatarUrl: image }),
						isDeleted: false,
						status: "ACTIVE",
						...(createdById && { createdById }),
					},
				});

				// Re-link machine assignments without creating duplicate join rows.
				await tx.memberMachine.deleteMany({ where: { memberId } });
				if (input.isMachine && input.serialNumbers && input.serialNumbers.length > 0) {
					const machines = await tx.machines.findMany({
						where: {
							serialNumber: { in: input.serialNumbers },
							gymId,
						},
						select: { id: true },
					});
					await tx.memberMachine.createMany({
						data: machines.map((machine) => ({
							memberId,
							machineId: machine.id,
						})),
					});
				}

				if (membershipPackage) {
					const startDate = input.membershipStartDate;
					if (!startDate) {
						throw new MemberError(MemberErrorCode.BAD_REQUEST, "Membership start date is required");
					}
					const membership = await tx.membership.create({
						data: {
							memberId,
							startDate,
							endDate: computeMembershipEndDate(startDate, membershipPackage.days ?? 730),
							isActive: true,
							packageId: membershipPackage.id,
						},
					});
					await tx.payment.create({
						data: {
							amount: membershipPackage.amount,
							gymId,
							memberId,
							membershipId: membership.id,
							...(createdById && { createdById }),
							category: "Membership",
							paidDate: new Date(),
							type: "CREDIT",
						},
					});
					await tx.gymMetrics.update({
						where: { gymId },
						data: { totalRevenue: { increment: membershipPackage.amount } },
					});
					await tx.memberMetrics.upsert({
						where: { memberId },
						create: { memberId, paymentStatus: "PAID" },
						update: { paymentStatus: "PAID" },
					});
					await tx.member.update({
						where: { id: memberId },
						data: { currentMembershipId: membership.id },
					});
				} else if (activeMembershipId) {
					await tx.member.update({
						where: { id: memberId },
						data: { currentMembershipId: activeMembershipId },
					});
				}

				const restored = await tx.member.findUniqueOrThrow({
					where: { id: memberId },
					include: memberWithDetails,
				});
				if (createdById) {
					const creator = await tx.user.findUniqueOrThrow({
						where: { id: createdById },
						select: {
							username: true,
							staffProfile: { select: { fullName: true } },
						},
					});
					await tx.activityLog.create({
						data: {
							gymId,
							actorUserId: createdById,
							actorName: creator.staffProfile?.fullName ?? creator.username,
							action: "member.created",
							summary: `Restored member ${restored.name}`,
							metadata: { memberId: restored.id, memberName: restored.name, restored: true },
						},
					});
					if (membershipPackage) {
						await tx.activityLog.create({
							data: {
								gymId,
								actorUserId: createdById,
								actorName: creator.staffProfile?.fullName ?? creator.username,
								action: "finance.membership.created",
								summary: `Created a membership for ${restored.name}`,
								metadata: {
									memberId: restored.id,
									membershipId: restored.currentMembershipId,
									amount: membershipPackage.amount,
								},
							},
						});
					}
				}
				return restored;
			},
			{ timeout: 10000, maxWait: 10000 },
		);
	}

	async resumeMembership(membershipId: string, newEndDate: Date) {
		return this.prisma.membership.update({
			where: { id: membershipId },
			data: {
				isPaused: false,
				pausedAt: null,
				pausedDays: 0,
				endDate: newEndDate,
			},
		});
	}
	async createMemberMachines(machineId: string[], memberId: string) {
		if (machineId.length === 0) {
			return;
		}
		await this.prisma.memberMachine.createMany({
			data: machineId.map((id) => ({
				assignedAt: new Date(),
				machineId: id,
				memberId,
			})),
			skipDuplicates: true,
		});
	}
	async getMembers(memberCodes: number[], gymId: string) {
		return await this.prisma.member.findMany({
			where: {
				membershipCode: {
					in: memberCodes,
				},
				gymId,
			},
			select: {
				id: true,
				membershipCode: true,
			},
		});
	}
	async getMemberUser(username: string) {
		return await this.prisma.user.findUnique({
			where: {
				username,
			},
		});
	}
	async changePassword({ username, password }: { username: string; password: string }) {
		await this.prisma.user.update({
			where: {
				username,
			},
			data: {
				password: await this.authService.hashPassword(password),
			},
		});
		return;
	}
}
