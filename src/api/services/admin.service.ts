import { randomBytes } from "node:crypto";
import { z } from "zod";
import { env } from "../../env";
import { OwnerReferralStatus, WhatsAppWalletTransactionKind } from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import { client } from "../../shared/utils/prisma";
import { createRZPPlan, razorpay } from "../../shared/utils/rzp";
import { MachineRepository } from "../repositories/machine.repository";
import { AuthService } from "./auth.service";
import { freeUtilityMessagesRemaining, INCLUDED_FREE_UTILITY_MESSAGES } from "./whatsapp.service";

const createPlanSchema = z.object({
	name: z.string().trim().min(1).max(80),
	price: z.number().positive(),
	billingCycle: z.enum(["MONTHLY", "QUARTERLY", "HALF_YEARLY", "YEARLY"]),
	interval: z.number().int().min(1).max(12),
});

export const adminPlanInputSchema = createPlanSchema;
export const extendTrialInputSchema = z.object({ days: z.number().int().min(1).max(365) });
export const gymStatusInputSchema = z.object({ suspended: z.boolean() });
export const refundInputSchema = z.object({
	invoiceId: z.string().min(1),
	reason: z.string().trim().min(3).max(500),
});
export const adminReferralQuerySchema = z.object({
	page: z.coerce.number().int().min(1).max(100_000).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const adminMemberGymSearchSchema = z.object({
	search: z.string().trim().min(2).max(80),
});
export const adminMemberSearchSchema = z.object({
	search: z.string().trim().min(1).max(80),
});
export const adminMemberDeletionSchema = z.discriminatedUnion("deleteAll", [
	z.object({
		deleteAll: z.literal(true),
		confirmGymName: z.string().trim().min(1).max(100),
	}),
	z.object({
		deleteAll: z.literal(false),
		memberIds: z.array(z.string().min(1)).min(1).max(100),
		confirmation: z.literal("DELETE"),
	}),
]);

export class AdminService {
	getOverview = async () => {
		const [
			gyms,
			deletedGyms,
			users,
			members,
			activeGyms,
			suspendedGyms,
			subscriptionRevenue,
			gymCollections,
			openInvoices,
			failedPayments,
			failedSubscriptionInvoices,
			subscriptionStates,
			processedRefunds,
		] = await Promise.all([
			client.gym.count(),
			client.gym.count({ where: { isDeleted: true } }),
			client.user.count(),
			client.member.count({ where: { isDeleted: false } }),
			client.gym.count({ where: { isDeleted: false, subscriptionStatus: "ACTIVE" } }),
			client.gym.count({ where: { isDeleted: false, isSuspended: true } }),
			client.subscriptionInvoice.aggregate({
				where: { status: "PAID" },
				_sum: { amount: true },
			}),
			client.payment.aggregate({
				where: { status: { in: ["PAID", "SUCCESS"] } },
				_sum: { amount: true },
			}),
			client.subscriptionInvoice.count({ where: { status: { in: ["PENDING", "OVERDUE"] } } }),
			client.payment.count({ where: { status: "FAILED" } }),
			client.subscriptionInvoice.count({ where: { status: "FAILED" } }),
			client.gym.groupBy({ by: ["subscriptionStatus"], where: { isDeleted: false }, _count: true }),
			client.adminRefundRequest.aggregate({
				where: { status: "PROCESSED" },
				_sum: { amount: true },
			}),
		]);

		const refunds = processedRefunds._sum.amount ?? 0;
		return {
			gyms,
			deletedGyms,
			users,
			members,
			activeGyms,
			suspendedGyms,
			trialGyms:
				subscriptionStates.find((item) => item.subscriptionStatus === "TRIALING")?._count ?? 0,
			pendingGyms:
				subscriptionStates.find((item) => item.subscriptionStatus === "PENDING")?._count ?? 0,
			expiredGyms:
				subscriptionStates.find((item) => item.subscriptionStatus === "EXPIRED")?._count ?? 0,
			synapseRevenue: Math.max(0, (subscriptionRevenue._sum.amount ?? 0) - refunds),
			gymCollections: gymCollections._sum.amount ?? 0,
			openInvoices,
			failedPayments: failedPayments + failedSubscriptionInvoices,
			processedRefunds: refunds,
		};
	};

	getGyms = async () => {
		const subscriptionTotals = await client.subscriptionInvoice.groupBy({
			by: ["subscriptionId"],
			where: { status: "PAID" },
			_sum: { amount: true },
		});
		const [gyms, subscriptions, collectionTotals] = await Promise.all([
			client.gym.findMany({
				orderBy: { createdAt: "desc" },
				select: {
					id: true,
					name: true,
					createdAt: true,
					isSuspended: true,
					subscriptionStatus: true,
					owner: { select: { username: true, email: true } },
					currentSubscription: {
						select: {
							status: true,
							trialEndsAt: true,
							currentPeriodEnd: true,
							plan: { select: { name: true } },
						},
					},
					whatsappWallet: {
						select: {
							utilityFreeUsed: true,
							utilityFreeReserved: true,
							utilityFreeGranted: true,
						},
					},
					_count: { select: { members: { where: { isDeleted: false } } } },
				},
			}),
			client.subscription.findMany({
				where: { id: { in: subscriptionTotals.map((total) => total.subscriptionId) } },
				select: { id: true, gymId: true },
			}),
			client.payment.groupBy({
				by: ["gymId"],
				where: { status: { in: ["PAID", "SUCCESS"] } },
				_sum: { amount: true },
			}),
		]);

		const gymBySubscription = new Map(subscriptions.map((sub) => [sub.id, sub.gymId]));
		const revenueByGym = new Map<string, number>();
		for (const total of subscriptionTotals) {
			const gymId = gymBySubscription.get(total.subscriptionId);
			if (gymId) {
				revenueByGym.set(gymId, (revenueByGym.get(gymId) ?? 0) + (total._sum.amount ?? 0));
			}
		}
		const collectionsByGym = new Map(
			collectionTotals.map((total) => [total.gymId, total._sum.amount ?? 0]),
		);

		return gyms.map((gym) => {
			const wallet = gym.whatsappWallet;
			const freeUsage = {
				utilityFreeUsed: wallet?.utilityFreeUsed ?? 0,
				utilityFreeReserved: wallet?.utilityFreeReserved ?? 0,
				utilityFreeGranted: wallet?.utilityFreeGranted ?? 0,
			};
			return {
				...gym,
				memberCount: gym._count.members,
				subscriptionRevenue: revenueByGym.get(gym.id) ?? 0,
				gymCollections: collectionsByGym.get(gym.id) ?? 0,
				freeUtilityMessagesUsed: freeUsage.utilityFreeUsed,
				freeUtilityMessagesAllowance: INCLUDED_FREE_UTILITY_MESSAGES + freeUsage.utilityFreeGranted,
				freeUtilityMessagesRemaining: freeUtilityMessagesRemaining(freeUsage),
				whatsappWallet: undefined,
				_count: undefined,
			};
		});
	};

	searchMemberDeletionGyms = async (search: string) => {
		const results = await client.gym.findMany({
			where: {
				isDeleted: false,
				name: { contains: search, mode: "insensitive" },
			},
			orderBy: { name: "asc" },
			take: 51,
			select: {
				id: true,
				name: true,
				owner: { select: { username: true } },
				_count: { select: { members: { where: { isDeleted: false } } } },
			},
		});
		return {
			gyms: results.slice(0, 50).map((gym) => ({
				id: gym.id,
				name: gym.name,
				ownerUsername: gym.owner.username,
				memberCount: gym._count.members,
			})),
			hasMore: results.length > 50,
		};
	};

	searchMemberDeletionMembers = async (gymId: string, search: string) => {
		const gym = await client.gym.findFirst({
			where: { id: gymId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("Gym not found", 404);
		}

		const parsedCode = Number(search);
		const numericCode =
			/^\d+$/.test(search) && Number.isSafeInteger(parsedCode) ? parsedCode : undefined;
		const members = await client.member.findMany({
			where: {
				gymId,
				isDeleted: false,
				OR: [
					{ name: { contains: search, mode: "insensitive" } },
					...(numericCode !== undefined ? [{ membershipCode: numericCode }] : []),
				],
			},
			orderBy: [{ name: "asc" }, { membershipCode: "asc" }],
			take: 101,
			select: {
				id: true,
				name: true,
				membershipCode: true,
				status: true,
				createdAt: true,
			},
		});
		return { members: members.slice(0, 100), hasMore: members.length > 100 };
	};

	deleteMembersForGym = async (gymId: string, input: z.infer<typeof adminMemberDeletionSchema>) => {
		const gym = await client.gym.findFirst({
			where: { id: gymId, isDeleted: false },
			select: { id: true, name: true },
		});
		if (!gym) {
			throw new AppError("Gym not found", 404);
		}
		if (input.deleteAll && input.confirmGymName !== gym.name) {
			throw new AppError("The gym name confirmation did not match.", 400);
		}

		const memberIds = input.deleteAll ? undefined : [...new Set(input.memberIds)];
		const members = await client.member.findMany({
			where: {
				gymId,
				isDeleted: false,
				...(memberIds ? { id: { in: memberIds } } : {}),
			},
			orderBy: { id: "asc" },
			select: {
				id: true,
				userId: true,
				membershipCode: true,
				memberMachines: {
					select: { machine: { select: { serialNumber: true } } },
				},
			},
		});
		if (memberIds && members.length !== memberIds.length) {
			throw new AppError("One or more selected members were not found in this gym.", 404);
		}

		const passwordHash = members.some((member) => member.userId)
			? await new AuthService().hashPassword(randomBytes(48).toString("base64url"))
			: null;

		for (let offset = 0; offset < members.length; offset += 50) {
			const batch = members.slice(offset, offset + 50);
			const batchMemberIds = batch.map((member) => member.id);
			await client.$transaction(
				async (tx) => {
					await tx.memberMachine.deleteMany({
						where: { memberId: { in: batchMemberIds } },
					});
					await tx.whatsAppConsent.deleteMany({
						where: { memberId: { in: batchMemberIds } },
					});
					await tx.whatsAppMessage.updateMany({
						where: { memberId: { in: batchMemberIds } },
						data: {
							recipientName: "Deleted member",
							recipientPhone: "REDACTED",
						},
					});

					for (const member of batch) {
						await tx.member.update({
							where: { id: member.id },
							data: {
								name: "Deleted member",
								username: `deleted_member_${member.id}@invalid.local`,
								dateOfBirth: null,
								address: null,
								phone: null,
								email: null,
								avatarUrl: null,
								gender: null,
								emergencyContact: null,
								weight: null,
								height: null,
								age: null,
								status: "INACTIVE",
								isDeleted: true,
							},
						});
						if (member.userId && passwordHash) {
							await tx.deviceToken.deleteMany({
								where: { userId: member.userId },
							});
							await tx.user.update({
								where: { id: member.userId },
								data: {
									username: `deleted_user_${member.userId}@invalid.local`,
									email: null,
									password: passwordHash,
									referralCode: null,
								},
							});
						}
					}
				},
				{ timeout: 30_000, maxWait: 10_000 },
			);
		}

		const machineRepository = new MachineRepository(client);
		const machineRemovalFailures: {
			memberId: string;
			machineIds: string[];
			reason: string;
		}[] = [];
		const machineAssignments = members
			.map((member) => ({
				memberId: member.id,
				membershipCode: member.membershipCode,
				serialNumbers: member.memberMachines.map((link) => link.machine.serialNumber),
			}))
			.filter((member) => member.serialNumbers.length > 0);

		for (let offset = 0; offset < machineAssignments.length; offset += 10) {
			const batch = machineAssignments.slice(offset, offset + 10);
			const results = await Promise.allSettled(
				batch.map((member) =>
					machineRepository.removeUser({
						apiKey: env.MACHINE_SERVER_API_KEY,
						serialNumbers: member.serialNumbers,
						biometricCode: member.membershipCode,
					}),
				),
			);
			for (let index = 0; index < results.length; index++) {
				const result = results[index];
				const member = batch[index];
				if (result?.status === "rejected" && member) {
					const reason =
						result.reason instanceof Error
							? result.reason.message
							: "Machine could not confirm member removal.";
					machineRemovalFailures.push({
						memberId: member.memberId,
						machineIds: member.serialNumbers,
						reason,
					});
					console.error("Could not remove deleted member from biometric machine", {
						gymId,
						memberId: member.memberId,
						serialNumbers: member.serialNumbers,
						error: result.reason,
					});
				}
			}
		}

		return {
			deletedCount: members.length,
			historyRetained: true,
			machineRemovalFailures,
		};
	};

	getPlans = async () => client.plan.findMany({ orderBy: { createdAt: "desc" } });

	createPlan = async (input: z.infer<typeof createPlanSchema>) => {
		const rzpPlanId = await createRZPPlan({
			name: input.name,
			amount: input.price,
			billingCycle: input.billingCycle,
			interval: input.interval,
		});
		return client.plan.create({
			data: {
				name: input.name,
				price: input.price,
				billingCycle: input.billingCycle,
				razorpayId: rzpPlanId,
			},
		});
	};

	setPlanActive = async (planId: string, isActive: boolean) =>
		client.plan.update({ where: { id: planId }, data: { isActive } });

	setGymSuspended = async (gymId: string, suspended: boolean) => {
		const gym = await client.gym.findFirst({
			where: { id: gymId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("Gym not found", 404);
		}
		return client.gym.update({ where: { id: gymId }, data: { isSuspended: suspended } });
	};

	extendTrial = async (gymId: string, days: number) => {
		const gym = await client.gym.findFirst({
			where: { id: gymId, isDeleted: false },
			select: { id: true, currentSubscriptionId: true, currentSubscription: true },
		});
		if (gym?.currentSubscription?.status !== "TRIALING") {
			throw new AppError("Gym does not have an active trial subscription", 409);
		}
		const currentSubscription = gym.currentSubscription;
		const currentEnd = currentSubscription.currentPeriodEnd;
		const trialEndsAt = new Date(Math.max(currentEnd.getTime(), Date.now()) + days * 86_400_000);
		return client.$transaction(async (tx) => {
			const subscription = await tx.subscription.update({
				where: { id: currentSubscription.id },
				data: { currentPeriodEnd: trialEndsAt, trialEndsAt },
			});
			await tx.gym.update({ where: { id: gymId }, data: { subscriptionStatus: "TRIALING" } });
			return subscription;
		});
	};

	getBilling = async () => {
		const [invoices, memberPayments, pendingSubscriptions, refunds] = await Promise.all([
			client.subscriptionInvoice.findMany({
				where: { status: { in: ["PAID", "PENDING", "OVERDUE", "FAILED"] } },
				orderBy: { createdAt: "desc" },
				take: 100,
				include: {
					subscription: { include: { plan: true, gym: { select: { id: true, name: true } } } },
					refundRequest: true,
				},
			}),
			client.payment.findMany({
				where: { status: { in: ["PENDING", "OVERDUE", "FAILED"] } },
				orderBy: { updatedAt: "desc" },
				take: 100,
				include: { gym: { select: { id: true, name: true } }, member: { select: { name: true } } },
			}),
			client.subscription.findMany({
				where: { OR: [{ status: "PENDING" }, { renue_status: "PENDING" }] },
				orderBy: { updatedAt: "desc" },
				take: 100,
				include: { plan: true, gym: { select: { id: true, name: true } } },
			}),
			client.adminRefundRequest.findMany({
				orderBy: { createdAt: "desc" },
				take: 100,
				include: {
					invoice: { include: { subscription: { include: { gym: { select: { name: true } } } } } },
				},
			}),
		]);
		return { invoices, memberPayments, pendingSubscriptions, refunds };
	};

	getReferrals = async (page: number, limit: number) => {
		await client.ownerReferral.updateMany({
			where: {
				status: OwnerReferralStatus.IN_PROGRESS,
				expiresAt: { lte: new Date() },
			},
			data: { status: OwnerReferralStatus.EXPIRED },
		});

		const skip = (page - 1) * limit;
		const [
			total,
			pending,
			rewarded,
			expired,
			rewardsPaid,
			referrals,
			referrerCounts,
			referrerRewards,
		] = await Promise.all([
			client.ownerReferral.count(),
			client.ownerReferral.count({ where: { status: OwnerReferralStatus.IN_PROGRESS } }),
			client.ownerReferral.count({ where: { status: OwnerReferralStatus.REWARDED } }),
			client.ownerReferral.count({ where: { status: OwnerReferralStatus.EXPIRED } }),
			client.whatsAppWalletLedger.aggregate({
				where: { kind: WhatsAppWalletTransactionKind.REFERRAL_REWARD },
				_sum: { amountPaise: true },
			}),
			client.ownerReferral.findMany({
				orderBy: { referredAt: "desc" },
				skip,
				take: limit,
				select: {
					id: true,
					code: true,
					status: true,
					rewardAmountPaise: true,
					referredAt: true,
					expiresAt: true,
					gymSetupAt: true,
					planPurchasedAt: true,
					completedAt: true,
					referrerRewardedAt: true,
					referredRewardedAt: true,
					referrer: {
						select: {
							id: true,
							username: true,
							email: true,
							gym: {
								where: { isDeleted: false },
								take: 1,
								select: { id: true, name: true },
							},
						},
					},
					referredUser: {
						select: {
							id: true,
							username: true,
							email: true,
							createdAt: true,
							gym: {
								where: { isDeleted: false },
								take: 1,
								select: { id: true, name: true },
							},
						},
					},
				},
			}),
			client.ownerReferral.groupBy({
				by: ["referrerUserId"],
				_count: { _all: true },
			}),
			client.ownerReferral.groupBy({
				by: ["referrerUserId"],
				where: { status: OwnerReferralStatus.REWARDED },
				_count: { _all: true },
				_sum: { rewardAmountPaise: true },
			}),
		]);

		const countByOwner = new Map(
			referrerCounts.map((entry) => [entry.referrerUserId, entry._count._all]),
		);
		const rewardsByOwner = new Map(
			referrerRewards.map((entry) => [
				entry.referrerUserId,
				{
					count: entry._count._all,
					amountPaise: entry._sum.rewardAmountPaise ?? 0,
				},
			]),
		);

		return {
			summary: {
				totalReferrals: total,
				inProgress: pending,
				rewarded,
				expired,
				rewardsPaidPaise: rewardsPaid._sum.amountPaise ?? 0,
			},
			referrals: referrals.map((referral) => {
				const referrerRewards = rewardsByOwner.get(referral.referrer.id);
				return {
					id: referral.id,
					code: referral.code,
					status: referral.status,
					rewardAmountPaise: referral.rewardAmountPaise,
					referredAt: referral.referredAt,
					expiresAt: referral.expiresAt,
					gymSetupAt: referral.gymSetupAt,
					planPurchasedAt: referral.planPurchasedAt,
					completedAt: referral.completedAt,
					referrerRewardedAt: referral.referrerRewardedAt,
					referredRewardedAt: referral.referredRewardedAt,
					referrer: {
						...referral.referrer,
						gymName: referral.referrer.gym[0]?.name ?? null,
						referralCount: countByOwner.get(referral.referrer.id) ?? 0,
						successfulReferralCount: referrerRewards?.count ?? 0,
						rewardsEarnedPaise: referrerRewards?.amountPaise ?? 0,
						gym: undefined,
					},
					referredOwner: {
						id: referral.referredUser.id,
						username: referral.referredUser.username,
						email: referral.referredUser.email,
						accountCreatedAt: referral.referredUser.createdAt,
						gymName: referral.referredUser.gym[0]?.name ?? null,
						gymSetupAt: referral.gymSetupAt,
					},
				};
			}),
			pagination: {
				page,
				limit,
				total,
				totalPages: Math.ceil(total / limit),
			},
		};
	};

	requestRefund = async (invoiceId: string, reason: string, requestedBy: string) => {
		const invoice = await client.subscriptionInvoice.findUnique({
			where: { id: invoiceId },
			include: { subscription: { include: { gym: { select: { name: true } } } } },
		});
		if (invoice?.status !== "PAID") {
			throw new AppError("Paid invoice not found", 404);
		}
		const paymentId = invoice.gatewayPaymentId ?? invoice.gatewayInvoiceId;
		if (!paymentId) {
			throw new AppError("No Razorpay payment ID is available for this invoice", 409);
		}

		const request = await client.adminRefundRequest.create({
			data: { invoiceId, amount: invoice.amount, reason, requestedBy, status: "PENDING" },
		});
		try {
			const refund = await razorpay.payments.refund(paymentId, {
				amount: Math.round(invoice.amount * 100),
				notes: { reason: reason.slice(0, 256), gym: invoice.subscription.gym.name },
			});
			return await client.adminRefundRequest.update({
				where: { id: request.id },
				data: { status: refund.status.toUpperCase(), gatewayRefundId: refund.id },
			});
		} catch (error) {
			await client.adminRefundRequest.update({
				where: { id: request.id },
				data: {
					status: "FAILED",
					errorMessage: error instanceof Error ? error.message.slice(0, 500) : "Refund failed",
				},
			});
			throw error;
		}
	};
}
