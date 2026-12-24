import type { Prisma } from "@/generated/client";
import { PaymentError, PaymentErrorCode } from "../../shared/errors/payment-errors";
import type {
	CreatePaymentInput,
	CreatePaymentOutput,
	GetPaymentsOutput,
} from "../../shared/types/payment.types";
import { client } from "../../shared/utils/prisma";

export class PaymentRepository {
	createPayment = async (
		gymId: string,
		data: CreatePaymentInput,
		createdById: string,
	): Promise<CreatePaymentOutput> => {
		console.log("💰 CREATE PAYMENT");
		console.log("amount:", data.amount);
		console.log("transactionType:", data.transactionType);
		console.log("transactionType type:", typeof data.transactionType);
		return client.$transaction(async (tx) => {
			const [actor, actorGym] = await Promise.all([
				tx.user.findUnique({
					where: { id: createdById },
					select: { username: true, staffProfile: { select: { fullName: true } } },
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
				throw new PaymentError(
					PaymentErrorCode.FORBIDDEN,
					"Finance actor must belong to this gym.",
				);
			}
			const payment = await tx.payment.create({
			data: {
				amount: data.amount,
				paidDate: data.paidDate,
				...(data.description ? { description: data.description } : null),
				status: "PAID",
					gymId,
					createdById,
				category: data.category,
				type: data.transactionType,
			},
		});
			await tx.gymMetrics.update({
				where: { gymId },
			data: {
				totalRevenue: {
					...(data.transactionType === "CREDIT"
							? { increment: data.amount }
							: { decrement: data.amount }),
					},
				},
			});
			await tx.activityLog.create({
				data: {
					gymId,
					actorUserId: createdById,
					actorName: actor.staffProfile?.fullName ?? actor.username,
					action: "finance.payment.created",
					summary: `Recorded a ${data.transactionType.toLowerCase()} payment of ${data.amount}`,
					metadata: {
						paymentId: payment.id,
						amount: data.amount,
						category: data.category,
						type: data.transactionType,
				},
			},
		});
		return { id: payment.id };
		});
	};
	getPayments = async (
		gymId: string,
		{
			page = 1,
			limit = 10,
			startDate,
			endDate,
			memberId,
		}: {
			page: number | undefined;
			limit: number | undefined;
			startDate: Date | undefined;
			endDate: Date | undefined;
			memberId: string | undefined;
		},
	): Promise<GetPaymentsOutput> => {
		const where: Prisma.PaymentScalarWhereInput = {
			gymId,
			...(memberId && { memberId }),
			...((startDate || endDate) && {
				createdAt: {
					...(startDate && { gte: startDate }),
					...(endDate && { lte: endDate }),
				},
			}),
		};
		const [total, payments, revenuePayments] = await Promise.all([
			client.payment.count({ where }),
			client.payment.findMany({
				where,
				skip: limit * (page - 1),
				take: limit,
				orderBy: {
					paidDate: "desc",
				},
				include: {
					member: {
						select: {
							id: true,
							name: true,
						},
					},
				},
			}),
			client.payment.findMany({
				where,
				orderBy: {
					paidDate: "desc",
				},
				include: {
					member: {
						select: {
							id: true,
							name: true,
						},
					},
				},
			}),
		]);
		const out = revenuePayments.reduce(
			(acc, curr) => ({
				acc,
				totalRevenue: acc.totalRevenue + (curr.type === "CREDIT" ? curr.amount : 0),
				totalExpense: acc.totalExpense + (curr.type === "DEBIT" ? curr.amount : 0),
			}),
			{
				totalExpense: 0,
				totalRevenue: 0,
			},
		);
		return {
			payments,
			netRevenue: out.totalRevenue - out.totalExpense,
			totalExpense: out.totalExpense,
			totalRevenue: out.totalRevenue,
			pagination: {
				total,
				current: page,
				limit,
			},
		};
	};
	deletePayment = async (
		paymentId: string,
		gymId: string,
		deletedById: string,
	): Promise<boolean> => {
		return client.$transaction(async (tx) => {
			const [payment, actor, actorGym] = await Promise.all([
				tx.payment.findFirst({
					where: { id: paymentId, gymId },
					select: { id: true, amount: true, category: true, type: true },
				}),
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
				throw new PaymentError(
					PaymentErrorCode.FORBIDDEN,
					"Finance actor must belong to this gym.",
				);
			}
			if (!payment) {
				return false;
			}
			await tx.payment.delete({ where: { id: payment.id } });
			await tx.activityLog.create({
				data: {
					gymId,
					actorUserId: deletedById,
					actorName: actor.staffProfile?.fullName ?? actor.username,
					action: "finance.payment.deleted",
					summary: `Deleted a ${payment.type.toLowerCase()} payment of ${payment.amount}`,
					metadata: {
						paymentId: payment.id,
						amount: payment.amount,
						category: payment.category,
						type: payment.type,
					},
			},
		});
		return true;
		});
	};
}
