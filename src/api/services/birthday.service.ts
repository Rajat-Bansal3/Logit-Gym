import { Prisma } from "../../generated/client";
import { WhatsAppTemplateCategory } from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import { indiaDateParts, normalizeHalfHourScheduleTime } from "../../shared/utils/india-time";
import { appLogger } from "../../shared/utils/logger";
import { client } from "../../shared/utils/prisma";
import { freeUtilityMessagesRemaining, WhatsAppService } from "./whatsapp.service";

const BIRTHDAY_TEMPLATE_PATTERN = /^birthday/i;
const TIME_PATTERN = /^([01]\d|2[0-3]):(?:00|30)$/;

export class BirthdayService {
	private readonly whatsAppService = new WhatsAppService();

	private async assertOwnerGym(gymId: string, ownerId: string) {
		const gym = await client.gym.findFirst({
			where: { id: gymId, ownerId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("This gym is not available for your account.", 404);
		}
		return gym;
	}

	private eligibleMembers(
		gymId: string,
		category: WhatsAppTemplateCategory,
		month: number,
		day: number,
	) {
		return client.$queryRaw<{ id: string }[]>`
      SELECT member."id"
      FROM "members" AS member
      INNER JOIN "whatsapp_consents" AS consent
        ON consent."memberId" = member."id"
      WHERE member."gymId" = ${gymId}
        AND member."isDeleted" = FALSE
        AND member."dateOfBirth" IS NOT NULL
        AND EXTRACT(MONTH FROM member."dateOfBirth") = ${month}
        AND EXTRACT(DAY FROM member."dateOfBirth") = ${day}
        AND ${
					category === WhatsAppTemplateCategory.UTILITY
						? Prisma.sql`consent."utilityOptIn" = TRUE AND consent."utilityOptedOutAt" IS NULL`
						: Prisma.sql`consent."marketingOptIn" = TRUE AND consent."marketingOptedOutAt" IS NULL`
				}
      ORDER BY member."id"
    `;
	}

	async listMonth(gymId: string, ownerId: string, month: number) {
		await this.assertOwnerGym(gymId, ownerId);
		return client.$queryRaw<
			{
				id: string;
				name: string;
				membershipCode: number;
				avatarUrl: string | null;
				dateOfBirth: Date;
			}[]
		>`
      SELECT "id", "name", "membershipCode", "avatarUrl", "dateOfBirth"
      FROM "members"
      WHERE "gymId" = ${gymId}
        AND "isDeleted" = FALSE
        AND "dateOfBirth" IS NOT NULL
        AND EXTRACT(MONTH FROM "dateOfBirth") = ${month}
      ORDER BY EXTRACT(DAY FROM "dateOfBirth"), "name", "id"
    `;
	}

	async getAutomation(gymId: string, ownerId: string) {
		await this.assertOwnerGym(gymId, ownerId);
		const [automation, wallet, settings] = await Promise.all([
			client.birthdayAutomation.findUnique({ where: { gymId } }),
			client.whatsAppWallet.findUnique({ where: { gymId } }),
			client.whatsAppGlobalSettings.findUnique({ where: { id: "global" } }),
		]);
		const template = automation?.templateId
			? await client.whatsAppTemplate.findUnique({
					where: { id: automation.templateId },
					select: { category: true },
				})
			: null;
		const price =
			template?.category === WhatsAppTemplateCategory.UTILITY
				? (settings?.utilityPricePerMessagePaise ?? 25)
				: (settings?.marketingPricePerMessagePaise ?? 100);
		const local = indiaDateParts(new Date());
		const todaysBirthdayCount =
			automation?.enabled === true && template
				? (
						await this.eligibleMembers(
							gymId,
							template.category,
							Number(local.month),
							Number(local.day),
						)
					).length
				: 0;
		const freeMessagesRemaining =
			template?.category === WhatsAppTemplateCategory.UTILITY && wallet
				? freeUtilityMessagesRemaining(wallet)
				: 0;
		const requiredBalance = price * Math.max(0, todaysBirthdayCount - freeMessagesRemaining);
		return {
			enabled: automation?.enabled ?? false,
			sendTime: automation?.sendTime ?? "09:00",
			templateId: automation?.templateId ?? null,
			pausedForLowBalance:
				automation?.enabled === true && (wallet?.balancePaise ?? 0) < requiredBalance,
			whatsAppEnabled: wallet?.enabled ?? false,
			providerConfigured: this.whatsAppService.providerConfigured,
		};
	}

	async saveAutomation(
		gymId: string,
		ownerId: string,
		input: { enabled: boolean; sendTime: string; templateId: string | null },
	) {
		await this.assertOwnerGym(gymId, ownerId);
		if (!TIME_PATTERN.test(input.sendTime)) {
			throw new AppError("Choose a send time on a 30-minute slot, such as 09:00 or 09:30.", 400);
		}
		if (input.enabled && !input.templateId) {
			throw new AppError("Choose an approved birthday template to enable automation.", 400);
		}
		if (input.templateId) {
			const template = await client.whatsAppTemplate.findFirst({
				where: {
					id: input.templateId,
					isVisible: true,
					providerApproved: true,
					name: { startsWith: "birthday" },
				},
				select: { id: true, name: true },
			});
			if (!template || !BIRTHDAY_TEMPLATE_PATTERN.test(template.name)) {
				throw new AppError(
					"Choose a visible, approved template whose name starts with birthday.",
					400,
				);
			}
		}
		await client.birthdayAutomation.upsert({
			where: { gymId },
			create: {
				gymId,
				enabled: input.enabled,
				sendTime: input.sendTime,
				templateId: input.templateId,
			},
			update: {
				enabled: input.enabled,
				sendTime: input.sendTime,
				templateId: input.templateId,
			},
		});
		return this.getAutomation(gymId, ownerId);
	}

	async sendDueBirthdays(now = new Date()): Promise<void> {
		if (!this.whatsAppService.providerConfigured) {
			return;
		}
		const local = indiaDateParts(now);
		const schedules = await client.birthdayAutomation.findMany({
			where: { enabled: true },
			include: {
				gym: {
					select: {
						id: true,
						ownerId: true,
						isDeleted: true,
						whatsappWallet: true,
					},
				},
				template: true,
			},
		});
		const settings = await client.whatsAppGlobalSettings.findUnique({
			where: { id: "global" },
		});

		for (const schedule of schedules) {
			const { gym, template } = schedule;
			if (
				gym.isDeleted ||
				!gym.whatsappWallet?.enabled ||
				!template ||
				!template.providerApproved ||
				!template.isVisible ||
				!BIRTHDAY_TEMPLATE_PATTERN.test(template.name) ||
				local.time < normalizeHalfHourScheduleTime(schedule.sendTime)
			) {
				continue;
			}

			const eligibleMembers = await this.eligibleMembers(
				gym.id,
				template.category,
				Number(local.month),
				Number(local.day),
			);
			const idempotencyKey = (memberId: string) =>
				`birthday:${local.year}-${local.month}-${local.day}:${memberId}`;
			const existingMessages = await client.whatsAppMessage.findMany({
				where: {
					gymId: gym.id,
					idempotencyKey: {
						in: eligibleMembers.map((member) => idempotencyKey(member.id)),
					},
				},
				select: { idempotencyKey: true },
			});
			const completedKeys = new Set(existingMessages.map((message) => message.idempotencyKey));
			const pendingMembers = eligibleMembers.filter(
				(member) => !completedKeys.has(idempotencyKey(member.id)),
			);
			if (pendingMembers.length === 0) {
				continue;
			}

			const messagePrice =
				template.category === WhatsAppTemplateCategory.UTILITY
					? (settings?.utilityPricePerMessagePaise ?? 25)
					: (settings?.marketingPricePerMessagePaise ?? 100);
			const freeMessagesRemaining =
				template.category === WhatsAppTemplateCategory.UTILITY
					? freeUtilityMessagesRemaining(gym.whatsappWallet)
					: 0;
			const paidMessages = Math.max(0, pendingMembers.length - freeMessagesRemaining);
			const requiredBalance = messagePrice * paidMessages;
			if (gym.whatsappWallet.balancePaise < requiredBalance) {
				try {
					await this.whatsAppService.notifyLowBalance(
						gym.id,
						gym.ownerId,
						gym.whatsappWallet.id,
						gym.whatsappWallet.balancePaise,
					);
				} catch (error) {
					appLogger.error("Birthday WhatsApp low-balance notification failed", {
						gymId: gym.id,
						error,
					});
				}
				continue;
			}

			for (const member of pendingMembers) {
				try {
					const result = await this.whatsAppService.sendMessage(
						gym.id,
						gym.ownerId,
						member.id,
						template.id,
						idempotencyKey(member.id),
					);
					if (!["SENT", "QUEUED", "DELIVERED", "READ"].includes(result.status)) {
						appLogger.warn("Automatic birthday WhatsApp message was not sent", {
							gymId: gym.id,
							memberId: member.id,
							status: result.status,
							failureMessage: result.failureMessage,
						});
						if (result.status === "UNKNOWN" || result.failureCode === "OMNI_RATE_LIMITED") {
							break;
						}
					}
				} catch (error) {
					appLogger.error("Automatic birthday WhatsApp message failed", {
						gymId: gym.id,
						memberId: member.id,
						error,
					});
					break;
				}
			}
		}
	}
}
