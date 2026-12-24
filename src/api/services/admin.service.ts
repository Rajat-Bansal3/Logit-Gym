import { randomBytes } from "node:crypto";
import { z } from "zod";
import { env } from "../../env";
import { OwnerReferralStatus, WhatsAppWalletTransactionKind } from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import { client } from "../../shared/utils/prisma";
import { createRZPPlan, razorpay } from "../../shared/utils/rzp";
import { MachineRepository } from "../repositories/machine.repository";
import { AuthService } from "./auth.service";
import { MACHINE_ADDON_AMOUNT_MINOR } from "./machine-addon.service";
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
	search: z.string().trim().min(1).max(80).optional(),
	page: z.coerce.number().int().min(1).max(100_000).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const adminMemberCodeUpdateSchema = z.object({
	membershipCode: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
export const adminGymListSchema = z.object({
	search: z.string().trim().max(120).optional(),
	page: z.coerce.number().int().min(1).max(100_000).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const adminGymSearchSchema = z.object({
	search: z.string().trim().min(2).max(80),
});
const adminGymProfileUpdateSchema = z.object({
	bio: z.string().trim().max(1000).nullable().optional(),
	timing: z.string().trim().min(1).max(200).optional(),
	openDays: z.array(z.string().trim().min(1).max(20)).max(14).optional(),
	genderAllowed: z.string().trim().min(1).max(80).optional(),
	instagram: z.string().trim().max(200).nullable().optional(),
	ownerName: z.string().trim().min(1).max(120).optional(),
	ownerContact: z.string().trim().min(1).max(40).optional(),
	fitnessProfession: z.string().trim().max(120).nullable().optional(),
	amenities: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
	images: z.array(z.string().trim().min(1).max(2048)).max(30).optional(),
	referralOffer: z.string().trim().max(500).nullable().optional(),
});
export const adminGymUpdateSchema = z
	.object({
		name: z.string().trim().min(1).max(120).optional(),
		address: z.string().trim().min(1).max(500).optional(),
		startingMembershipCode: z
			.number()
			.int()
			.min(1)
			.max(Number.MAX_SAFE_INTEGER)
			.nullable()
			.optional(),
		biometricPreference: z.enum(["AUTO", "MANUAL"]).optional(),
		profile: adminGymProfileUpdateSchema.optional(),
	})
	.refine((value) => Object.keys(value).length > 0, "Provide at least one gym field to update.");
export const adminMachineAddonGrantSchema = z
	.object({
		quantity: z.number().int().min(1).max(50),
		paymentConfirmed: z.literal(true),
		paymentReference: z.string().trim().max(120).optional(),
		renewMachineSerialNumber: z.string().trim().min(1).max(100).optional(),
	})
	.refine(
		(value) => !value.renewMachineSerialNumber || value.quantity === 1,
		"Renewing a device must grant exactly one add-on.",
	);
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
	private getOwnerGymPortfolios = async (ownerIds: string[]) => {
		if (ownerIds.length === 0) {
			return new Map();
		}
		const gyms = await client.gym.findMany({
			where: { ownerId: { in: ownerIds }, isDeleted: false },
			orderBy: [{ createdAt: "asc" }, { id: "asc" }],
			select: {
				ownerId: true,
				id: true,
				name: true,
				subscriptionStatus: true,
				currentSubscription: {
					select: {
						status: true,
						currentPeriodEnd: true,
						plan: { select: { name: true } },
					},
				},
			},
		});
		const grouped = new Map<string, typeof gyms>();
		for (const gym of gyms) {
			const portfolio = grouped.get(gym.ownerId) ?? [];
			portfolio.push(gym);
			grouped.set(gym.ownerId, portfolio);
		}
		return new Map(
			[...grouped.entries()].map(([ownerId, portfolio]) => [
				ownerId,
				portfolio.map(({ ownerId: _ownerId, ...gym }) => gym),
			]),
		);
	};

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
					owner: { select: { id: true, username: true, email: true } },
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
		const ownerGyms = await this.getOwnerGymPortfolios([
			...new Set(gyms.map((gym) => gym.owner.id)),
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
				owner: {
					...gym.owner,
					gyms: ownerGyms.get(gym.owner.id) ?? [],
				},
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

	getGymsPage = async (search: string | undefined, page: number, limit: number) => {
		const normalizedSearch = search?.trim();
		const where = normalizedSearch
			? {
					OR: [
						{ id: { contains: normalizedSearch, mode: "insensitive" as const } },
						{ name: { contains: normalizedSearch, mode: "insensitive" as const } },
						{ owner: { username: { contains: normalizedSearch, mode: "insensitive" as const } } },
						{ owner: { email: { contains: normalizedSearch, mode: "insensitive" as const } } },
					],
				}
			: {};
		const [gyms, total] = await Promise.all([
			client.gym.findMany({
				where,
				orderBy: [{ createdAt: "desc" }, { id: "asc" }],
				skip: (page - 1) * limit,
				take: limit,
				select: {
					id: true,
					name: true,
					createdAt: true,
					isDeleted: true,
					isSuspended: true,
					subscriptionStatus: true,
					owner: { select: { id: true, username: true, email: true } },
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
			client.gym.count({ where }),
		]);
		const ownerGyms = await this.getOwnerGymPortfolios([
			...new Set(gyms.map((gym) => gym.owner.id)),
		]);
		const gymIds = gyms.map((gym) => gym.id);
		const subscriptions = gymIds.length
			? await client.subscription.findMany({
					where: { gymId: { in: gymIds } },
					select: { id: true, gymId: true },
				})
			: [];
		const [subscriptionTotals, collectionTotals] = await Promise.all([
			subscriptions.length
				? client.subscriptionInvoice.groupBy({
						by: ["subscriptionId"],
						where: {
							status: "PAID",
							subscriptionId: { in: subscriptions.map((sub) => sub.id) },
						},
						_sum: { amount: true },
					})
				: Promise.resolve([]),
			gymIds.length
				? client.payment.groupBy({
						by: ["gymId"],
						where: { gymId: { in: gymIds }, status: { in: ["PAID", "SUCCESS"] } },
						_sum: { amount: true },
					})
				: Promise.resolve([]),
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

		return {
			gyms: gyms.map((gym) => {
				const wallet = gym.whatsappWallet;
				const freeUsage = {
					utilityFreeUsed: wallet?.utilityFreeUsed ?? 0,
					utilityFreeReserved: wallet?.utilityFreeReserved ?? 0,
					utilityFreeGranted: wallet?.utilityFreeGranted ?? 0,
				};
				return {
					id: gym.id,
					name: gym.name,
					createdAt: gym.createdAt,
					isDeleted: gym.isDeleted,
					isSuspended: gym.isSuspended,
					subscriptionStatus: gym.subscriptionStatus,
					owner: {
						...gym.owner,
						gyms: ownerGyms.get(gym.owner.id) ?? [],
					},
					currentSubscription: gym.currentSubscription,
					memberCount: gym._count.members,
					subscriptionRevenue: revenueByGym.get(gym.id) ?? 0,
					gymCollections: collectionsByGym.get(gym.id) ?? 0,
					freeUtilityMessagesUsed: freeUsage.utilityFreeUsed,
					freeUtilityMessagesAllowance:
						INCLUDED_FREE_UTILITY_MESSAGES + freeUsage.utilityFreeGranted,
					freeUtilityMessagesRemaining: freeUtilityMessagesRemaining(freeUsage),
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

	searchGyms = async (search: string) => {
		const results = await client.gym.findMany({
			where: {
				isDeleted: false,
				OR: [
					{ name: { contains: search, mode: "insensitive" } },
					{ owner: { username: { contains: search, mode: "insensitive" } } },
					{ owner: { email: { contains: search, mode: "insensitive" } } },
				],
			},
			orderBy: [{ name: "asc" }, { createdAt: "desc" }],
			take: 51,
			select: {
				id: true,
				name: true,
				address: true,
				createdAt: true,
				subscriptionStatus: true,
				isSuspended: true,
				owner: { select: { username: true, email: true } },
				_count: { select: { members: { where: { isDeleted: false } } } },
			},
		});
		return {
			gyms: results.slice(0, 50).map((gym) => ({
				id: gym.id,
				name: gym.name,
				address: gym.address,
				createdAt: gym.createdAt,
				subscriptionStatus: gym.subscriptionStatus,
				isSuspended: gym.isSuspended,
				owner: gym.owner,
				memberCount: gym._count.members,
			})),
			hasMore: results.length > 50,
		};
	};

	getGymDetails = async (gymId: string) => {
		const gym = await client.gym.findFirst({
			where: { id: gymId },
			select: {
				id: true,
				name: true,
				address: true,
				createdAt: true,
				updatedAt: true,
				isDeleted: true,
				isSuspended: true,
				biometricCounter: true,
				startingMembershipCode: true,
				subscriptionStatus: true,
				currentSubscription: {
					select: {
						status: true,
						currentPeriodStart: true,
						currentPeriodEnd: true,
						trialEndsAt: true,
						cancelAtPeriodEnd: true,
						plan: { select: { name: true, price: true, billingCycle: true } },
					},
				},
				owner: {
					select: {
						id: true,
						username: true,
						email: true,
						createdAt: true,
						gym: {
							where: { isDeleted: false },
							orderBy: [{ createdAt: "asc" }, { id: "asc" }],
							select: {
								id: true,
								name: true,
								subscriptionStatus: true,
								currentSubscription: {
									select: {
										status: true,
										currentPeriodEnd: true,
										plan: { select: { name: true } },
									},
								},
							},
						},
					},
				},
				gymProfile: true,
				settings: { select: { biometricPreference: true } },
				machines: {
					select: {
						id: true,
						name: true,
						serialNumber: true,
						isLegacyAddon: true,
						machineAddonPurchase: {
							select: { status: true, expiresAt: true },
						},
					},
					orderBy: { name: "asc" },
				},
				machineAddonPurchases: {
					select: {
						id: true,
						status: true,
						amount: true,
						expiresAt: true,
						createdAt: true,
						machine: {
							select: { name: true, serialNumber: true },
						},
					},
					orderBy: { createdAt: "desc" },
				},
				whatsappWallet: {
					select: {
						enabled: true,
						balancePaise: true,
						utilityFreeUsed: true,
						utilityFreeReserved: true,
						utilityFreeGranted: true,
						updatedAt: true,
					},
				},
				_count: {
					select: {
						members: { where: { isDeleted: false } },
						packages: true,
						machines: true,
					},
				},
			},
		});
		if (!gym) {
			throw new AppError("Gym not found", 404);
		}
		const { gym: ownerGyms, ...owner } = gym.owner;
		const now = new Date();
		const activeMachineAddons = gym.machineAddonPurchases.filter(
			(addon) => addon.status === "ACTIVE" && addon.expiresAt && addon.expiresAt > now,
		);
		return {
			...gym,
			owner: { ...owner, gyms: ownerGyms },
			machineAddonPrice: MACHINE_ADDON_AMOUNT_MINOR / 100,
			paidMachineCount: activeMachineAddons.length,
			availableAddonCount: activeMachineAddons.filter((addon) => !addon.machine).length,
			memberCount: gym._count.members,
			packageCount: gym._count.packages,
			machineCount: gym._count.machines,
			_count: undefined,
		};
	};

	grantMachineAddons = async (
		gymId: string,
		input: z.infer<typeof adminMachineAddonGrantSchema>,
	) => {
		const gym = await client.gym.findFirst({
			where: { id: gymId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("Gym not found", 404);
		}

		await client.$transaction(async (tx) => {
			const now = new Date();
			let renewedMachine: {
				id: string;
				machineAddonPurchaseId: string | null;
				machineAddonPurchase: { expiresAt: Date | null } | null;
			} | null = null;
			if (input.renewMachineSerialNumber) {
				renewedMachine = await tx.machines.findFirst({
					where: {
						gymId,
						serialNumber: input.renewMachineSerialNumber,
					},
					select: {
						id: true,
						machineAddonPurchaseId: true,
						machineAddonPurchase: { select: { expiresAt: true } },
					},
				});
				if (!renewedMachine?.machineAddonPurchaseId) {
					throw new AppError("This device has no paid add-on to renew.", 400);
				}
			}

			let startsAt = now;
			if (
				renewedMachine?.machineAddonPurchase?.expiresAt &&
				renewedMachine.machineAddonPurchase.expiresAt > startsAt
			) {
				startsAt = renewedMachine.machineAddonPurchase.expiresAt;
			}
			const expiresAt = new Date(startsAt);
			expiresAt.setUTCFullYear(expiresAt.getUTCFullYear() + 1);

			for (let index = 0; index < input.quantity; index += 1) {
				const purchase = await tx.machineAddonPurchase.create({
					data: {
						gymId,
						status: "ACTIVE",
						amount: MACHINE_ADDON_AMOUNT_MINOR,
						currency: "INR",
						expiresAt,
					},
				});
				if (renewedMachine && index === 0) {
					await tx.machineAddonPurchase.updateMany({
						where: {
							id: renewedMachine.machineAddonPurchaseId!,
							status: "ACTIVE",
						},
						data: { status: "REPLACED" },
					});
					await tx.machines.update({
						where: { id: renewedMachine.id },
						data: { machineAddonPurchaseId: purchase.id },
					});
				}
				await tx.payment.create({
					data: {
						gymId,
						machineAddonPurchaseId: purchase.id,
						amount: MACHINE_ADDON_AMOUNT_MINOR / 100,
						paidDate: now,
						description: input.paymentReference
							? `Biometric machine add-on (1 year, admin-confirmed; reference ${input.paymentReference})`
							: "Biometric machine add-on (1 year, admin-confirmed)",
						category: "Machine Add-on",
						type: "CREDIT",
						status: "SUCCESS",
					},
				});
			}
			await tx.gymMetrics.update({
				where: { gymId },
				data: {
					totalRevenue: {
						increment:
							(input.quantity * MACHINE_ADDON_AMOUNT_MINOR) / 100,
					},
				},
			});
		});

		return this.getGymDetails(gymId);
	};

	updateGymDetails = async (gymId: string, input: z.infer<typeof adminGymUpdateSchema>) => {
		const gym = await client.gym.findFirst({
			where: { id: gymId, isDeleted: false },
			select: { id: true, settingsId: true, gymProfile: true },
		});
		if (!gym) {
			throw new AppError("Gym not found", 404);
		}
		const profile = input.profile;
		if (
			profile &&
			!gym.gymProfile &&
			(!profile.timing ||
				!profile.openDays ||
				!profile.genderAllowed ||
				!profile.ownerName ||
				!profile.ownerContact)
		) {
			throw new AppError(
				"Timing, open days, gender access, owner name, and owner contact are required to create the gym profile.",
				400,
			);
		}
		const profileUpdate = profile
			? {
					...(profile.bio !== undefined ? { bio: profile.bio } : {}),
					...(profile.timing !== undefined ? { timing: profile.timing } : {}),
					...(profile.openDays !== undefined ? { openDays: profile.openDays } : {}),
					...(profile.genderAllowed !== undefined ? { genderAllowed: profile.genderAllowed } : {}),
					...(profile.instagram !== undefined ? { instagram: profile.instagram } : {}),
					...(profile.ownerName !== undefined ? { ownerName: profile.ownerName } : {}),
					...(profile.ownerContact !== undefined ? { ownerContact: profile.ownerContact } : {}),
					...(profile.fitnessProfession !== undefined
						? { fitnessProfession: profile.fitnessProfession }
						: {}),
					...(profile.amenities !== undefined ? { amenities: profile.amenities } : {}),
					...(profile.images !== undefined ? { images: profile.images } : {}),
					...(profile.referralOffer !== undefined ? { referralOffer: profile.referralOffer } : {}),
				}
			: null;

		await client.$transaction(async (tx) => {
			if (
				input.name !== undefined ||
				input.address !== undefined ||
				input.startingMembershipCode !== undefined
			) {
				await tx.gym.update({
					where: { id: gymId },
					data: {
						...(input.name !== undefined ? { name: input.name } : {}),
						...(input.address !== undefined ? { address: input.address } : {}),
						...(input.startingMembershipCode !== undefined
							? { startingMembershipCode: input.startingMembershipCode }
							: {}),
					},
				});
			}
			if (input.biometricPreference !== undefined) {
				await tx.settings.update({
					where: { id: gym.settingsId },
					data: { biometricPreference: input.biometricPreference },
				});
			}
			if (profile && profileUpdate) {
				await tx.gymProfile.upsert({
					where: { gymId },
					update: profileUpdate,
					create: {
						gymId,
						timing: profile.timing ?? "",
						openDays: profile.openDays ?? [],
						genderAllowed: profile.genderAllowed ?? "",
						ownerName: profile.ownerName ?? "",
						ownerContact: profile.ownerContact ?? "",
						...profileUpdate,
					},
				});
			}
		});
		return this.getGymDetails(gymId);
	};

	searchMemberDeletionMembers = async (
		gymId: string,
		search: string | undefined,
		page: number,
		limit: number,
	) => {
		const gym = await client.gym.findFirst({
			where: { id: gymId },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("Gym not found", 404);
		}

		const normalizedSearch = search?.trim();
		const parsedCode = Number(normalizedSearch);
		const numericCode =
			normalizedSearch && /^\d+$/.test(normalizedSearch) && Number.isSafeInteger(parsedCode)
				? parsedCode
				: undefined;
		const where = {
			gymId,
			isDeleted: false,
			...(normalizedSearch
				? {
						OR: [
							{ name: { contains: normalizedSearch, mode: "insensitive" as const } },
							...(numericCode !== undefined ? [{ membershipCode: numericCode }] : []),
						],
					}
				: {}),
		};
		const [members, total] = await Promise.all([
			client.member.findMany({
				where,
				orderBy: [{ name: "asc" }, { membershipCode: "asc" }],
				skip: (page - 1) * limit,
				take: limit,
				select: {
					id: true,
					name: true,
					membershipCode: true,
					status: true,
					createdAt: true,
					phone: true,
					email: true,
				},
			}),
			client.member.count({ where }),
		]);
		return {
			members,
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
			hasMore: page * limit < total,
		};
	};

	updateMemberCode = async (gymId: string, memberId: string, membershipCode: number) => {
		const member = await client.member.findFirst({
			where: { id: memberId, gymId, isDeleted: false },
			select: {
				id: true,
				name: true,
				membershipCode: true,
				memberMachines: {
					select: { machine: { select: { serialNumber: true } } },
				},
				currentMembership: {
					select: { isActive: true, isDeleted: true, isPaused: true, endDate: true },
				},
			},
		});
		if (!member) {
			throw new AppError("Member not found in this gym", 404);
		}
		if (member.membershipCode === membershipCode) {
			return {
				membershipCode,
				machineRemovalFailures: [],
				requiresBiometricReenrollment: false,
			};
		}

		const codeOwner = await client.member.findFirst({
			where: { gymId, membershipCode, id: { not: memberId } },
			select: { id: true },
		});
		if (codeOwner) {
			throw new AppError(`Employee code ${membershipCode} is already reserved in this gym.`, 409);
		}

		const serialNumbers = member.memberMachines.map((link) => link.machine.serialNumber);
		const machineRepository = new MachineRepository(client);
		const stagedSerialNumbers: string[] = [];
		const now = new Date();
		const currentMembership = member.currentMembership;
		const hasCurrentMembership =
			currentMembership?.isActive === true &&
			!currentMembership.isDeleted &&
			!currentMembership.isPaused &&
			currentMembership.endDate !== null &&
			currentMembership.endDate > now;
		const expirationDate =
			hasCurrentMembership && currentMembership?.endDate
				? currentMembership.endDate
				: new Date(now.getTime() - 86_400_000);

		try {
			for (const serialNumber of serialNumbers) {
				const response = await machineRepository.getMachineUsers(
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
				if (!users) {
					throw new AppError(
						`Could not verify existing users on machine ${serialNumber}; the employee code was not changed.`,
						502,
					);
				}
				const codeAlreadyOnMachine = users.some((deviceUser: Record<string, unknown>) => {
					const deviceCode =
						deviceUser.EmployeeCode ??
						deviceUser.employeeCode ??
						deviceUser.Code ??
						deviceUser.code;
					return deviceCode !== undefined && String(deviceCode).trim() === String(membershipCode);
				});
				if (codeAlreadyOnMachine) {
					throw new AppError(
						`Employee code ${membershipCode} already exists on machine ${serialNumber}. Resolve that device record before changing this member's code.`,
						409,
					);
				}

				stagedSerialNumbers.push(serialNumber);
				await machineRepository.addUser({
					apiKey: env.MACHINE_SERVER_API_KEY,
					biometricCode: membershipCode,
					memberName: member.name,
					serialNumbers: [serialNumber],
					IsBioPasswordUpload: false,
					IsCardUpload: false,
					IsFaceUpload: false,
					IsFPUpload: false,
					cardNumber: undefined,
				});
				await machineRepository.setUserExpiration({
					apiKey: env.MACHINE_SERVER_API_KEY,
					biometricCode: membershipCode,
					expirationDate,
					serialNumbers: [serialNumber],
					throwOnFailure: true,
				});
			}

			await client.member.update({
				where: { id: memberId },
				data: { membershipCode },
			});
		} catch (error) {
			const cleanup = await Promise.allSettled(
				stagedSerialNumbers.map((serialNumber) =>
					machineRepository.removeUser({
						apiKey: env.MACHINE_SERVER_API_KEY,
						serialNumbers: [serialNumber],
						biometricCode: membershipCode,
					}),
				),
			);
			const cleanupFailures: string[] = [];
			cleanup.forEach((result, index) => {
				if (result.status === "rejected") {
					const serialNumber = stagedSerialNumbers[index];
					if (serialNumber) {
						cleanupFailures.push(serialNumber);
					}
					console.error("Could not roll back a staged employee code on the biometric machine", {
						gymId,
						memberId,
						serialNumber,
						error: result.reason instanceof Error ? result.reason.message : "Unknown machine error",
					});
				}
			});
			if (cleanupFailures.length > 0) {
				const message = error instanceof Error ? error.message : "The employee code update failed.";
				throw new AppError(
					`${message} The new code may still be present on device(s) ${cleanupFailures.join(", ")}; remove it from those devices before retrying.`,
					502,
				);
			}
			throw error;
		}

		const machineRemovalFailures: { serialNumber: string; reason: string }[] = [];
		const oldCodeRemovals = await Promise.allSettled(
			serialNumbers.map((serialNumber) =>
				machineRepository.removeUser({
					apiKey: env.MACHINE_SERVER_API_KEY,
					serialNumbers: [serialNumber],
					biometricCode: member.membershipCode,
				}),
			),
		);
		for (let index = 0; index < oldCodeRemovals.length; index++) {
			const result = oldCodeRemovals[index];
			const serialNumber = serialNumbers[index];
			if (result?.status !== "rejected" || !serialNumber) {
				continue;
			}
			let reason =
				result.reason instanceof Error
					? result.reason.message
					: "Machine did not confirm removal of the previous employee code.";
			try {
				await machineRepository.setUserExpiration({
					apiKey: env.MACHINE_SERVER_API_KEY,
					biometricCode: member.membershipCode,
					expirationDate: new Date(Date.now() - 86_400_000),
					serialNumbers: [serialNumber],
					throwOnFailure: true,
				});
				reason += " The previous code was expired on this device.";
			} catch (expiryError) {
				reason += ` Could not expire the previous code: ${
					expiryError instanceof Error ? expiryError.message : "unknown device error"
				}`;
			}
			machineRemovalFailures.push({ serialNumber, reason });
			console.error("Could not remove the previous employee code from a biometric machine", {
				gymId,
				memberId,
				serialNumber,
				error: reason,
			});
		}

		return {
			membershipCode,
			machineRemovalFailures,
			requiresBiometricReenrollment: serialNumbers.length > 0,
		};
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
