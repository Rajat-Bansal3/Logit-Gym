import { Prisma } from "../../generated/client";
import { WhatsAppTemplateCategory } from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import { appLogger } from "../../shared/utils/logger";
import { client } from "../../shared/utils/prisma";
import { freeUtilityMessagesRemaining, WhatsAppService } from "./whatsapp.service";

const BIRTHDAY_TEMPLATE_PATTERN = /^birthday_template_\d+$/i;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const TIME_ZONE = "Asia/Kolkata";

function localDateParts(date: Date) {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: TIME_ZONE,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(date);
	const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
	return {
		year: values.year,
		month: values.month,
		day: values.day,
		time: `${values.hour}:${values.minute}`,
	};
}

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
		const local = localDateParts(new Date());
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
			throw new AppError("Choose a valid send time.", 400);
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
					name: { startsWith: "birthday_template_" },
				},
				select: { id: true, name: true },
			});
			if (!template || !BIRTHDAY_TEMPLATE_PATTERN.test(template.name)) {
				throw new AppError("Choose a visible, approved birthday_template_N message template.", 400);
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
		const local = localDateParts(now);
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
				local.time < schedule.sendTime
			) {
				continue;
			}

			const eligibleMembers = await this.eligibleMembers(
				gym.id,
				template.category,
				Number(local.month),
				Number(local.day),
			);
			if (eligibleMembers.length === 0) {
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
			const paidMessages = Math.max(0, eligibleMembers.length - freeMessagesRemaining);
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

			for (const member of eligibleMembers) {
				try {
					const result = await this.whatsAppService.sendMessage(
						gym.id,
						gym.ownerId,
						member.id,
						template.id,
						`birthday:${local.year}-${local.month}-${local.day}:${member.id}`,
					);
					if (!["SENT", "QUEUED", "DELIVERED", "READ"].includes(result.status)) {
						appLogger.warn("Automatic birthday WhatsApp message was not sent", {
							gymId: gym.id,
							memberId: member.id,
							status: result.status,
							failureMessage: result.failureMessage,
						});
						break;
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
