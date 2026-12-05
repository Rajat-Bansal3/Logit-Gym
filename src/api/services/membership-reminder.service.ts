import { Prisma } from "../../generated/client";
import { WhatsAppTemplateCategory } from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import {
	addIndiaCalendarDays,
	indiaDateParts,
	indiaDayBounds,
	normalizeHalfHourScheduleTime,
} from "../../shared/utils/india-time";
import { appLogger } from "../../shared/utils/logger";
import { client } from "../../shared/utils/prisma";
import { WhatsAppService } from "./whatsapp.service";

const TIME_PATTERN = /^([01]\d|2[0-3]):(?:00|30)$/;
const MAX_REMINDER_STEPS = 10;
const MAX_REMINDER_OFFSET_DAYS = 365;
const SEND_BATCH_SIZE = 100;

type ReminderStepInput = {
	daysOffset: number;
	templateId: string;
};

function isValidIndianPhone(phone: string | null): boolean {
	const digits = (phone ?? "").replace(/\D/g, "");
	return (
		digits.length === 10 ||
		(digits.length === 12 && digits.startsWith("91")) ||
		(digits.length === 11 && digits.startsWith("0"))
	);
}

export class MembershipReminderService {
	private readonly whatsAppService = new WhatsAppService();

	private async assertOwnerGym(gymId: string, ownerId: string) {
		const gym = await client.gym.findFirst({
			where: { id: gymId, ownerId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("This gym is not available for your account.", 404);
		}
	}

	async getAutomation(gymId: string, ownerId: string) {
		await this.assertOwnerGym(gymId, ownerId);
		const automation = await client.membershipReminderAutomation.findUnique({
			where: { gymId },
			include: {
				steps: {
					orderBy: { daysOffset: "asc" },
					include: { template: { select: { id: true, name: true } } },
				},
			},
		});
		return {
			enabled: automation?.enabled ?? false,
			sendTime: automation?.sendTime ?? "09:00",
			steps:
				automation?.steps.map((step) => ({
					daysOffset: step.daysOffset,
					templateId: step.templateId,
					templateName: step.template?.name ?? null,
				})) ?? [],
		};
	}

	async saveAutomation(
		gymId: string,
		ownerId: string,
		input: { enabled: boolean; sendTime: string; steps: ReminderStepInput[] },
	) {
		await this.assertOwnerGym(gymId, ownerId);
		if (!TIME_PATTERN.test(input.sendTime)) {
			throw new AppError("Choose a send time on a 30-minute slot, such as 09:00 or 09:30.", 400);
		}
		if (input.steps.length > MAX_REMINDER_STEPS) {
			throw new AppError(`Configure no more than ${MAX_REMINDER_STEPS} reminders.`, 400);
		}
		if (input.enabled && input.steps.length === 0) {
			throw new AppError("Add at least one reminder before enabling the schedule.", 400);
		}
		const offsets = input.steps.map((step) => step.daysOffset);
		if (
			offsets.some(
				(offset) => !Number.isInteger(offset) || Math.abs(offset) > MAX_REMINDER_OFFSET_DAYS,
			) ||
			new Set(offsets).size !== offsets.length
		) {
			throw new AppError(
				"Choose a unique day for each reminder, from 365 days before to 365 days after expiry.",
				400,
			);
		}
		const templateIds = [...new Set(input.steps.map((step) => step.templateId))];
		if (input.enabled && templateIds.length > 0) {
			const templates = await client.whatsAppTemplate.findMany({
				where: {
					id: { in: templateIds },
					isVisible: true,
					providerApproved: true,
					category: {
						in: [WhatsAppTemplateCategory.UTILITY, WhatsAppTemplateCategory.MARKETING],
					},
				},
				select: { id: true },
			});
			if (templates.length !== templateIds.length) {
				throw new AppError(
					"Every reminder needs a visible, WhatsApp-approved Utility or Marketing template.",
					409,
				);
			}
		}

		await client.$transaction(async (tx) => {
			const automation = await tx.membershipReminderAutomation.upsert({
				where: { gymId },
				create: { gymId, enabled: input.enabled, sendTime: input.sendTime },
				update: { enabled: input.enabled, sendTime: input.sendTime },
				select: { id: true },
			});
			await tx.membershipReminderRule.deleteMany({
				where: { automationId: automation.id },
			});
			if (input.steps.length > 0) {
				await tx.membershipReminderRule.createMany({
					data: input.steps.map((step) => ({
						automationId: automation.id,
						daysOffset: step.daysOffset,
						templateId: step.templateId,
					})),
				});
			}
		});
		return this.getAutomation(gymId, ownerId);
	}

	async listMembers(
		gymId: string,
		ownerId: string,
		status: "ALL" | "EXPIRING" | "EXPIRED",
		page: number,
		limit: number,
	) {
		await this.assertOwnerGym(gymId, ownerId);
		const today = indiaDateParts(new Date());
		const todayStart = indiaDayBounds(today).start;
		const expiringCutoff = indiaDayBounds(addIndiaCalendarDays(today, 11)).start;
		const endDateFilter =
			status === "EXPIRED"
				? { lt: todayStart }
				: status === "EXPIRING"
					? { gte: todayStart, lt: expiringCutoff }
					: { lt: expiringCutoff };
		const where = {
			gymId,
			isDeleted: false,
			currentMembership: {
				is: {
					isDeleted: false,
					isPaused: false,
					endDate: endDateFilter,
				},
			},
		};
		const [members, total] = await Promise.all([
			client.member.findMany({
				where,
				orderBy: [{ currentMembership: { endDate: "asc" } }, { name: "asc" }],
				skip: (page - 1) * limit,
				take: limit,
				select: {
					id: true,
					name: true,
					phone: true,
					membershipCode: true,
					status: true,
					currentMembership: { select: { endDate: true, isPaused: true } },
					whatsappConsent: {
						select: {
							utilityOptIn: true,
							marketingOptIn: true,
							utilityOptedOutAt: true,
							marketingOptedOutAt: true,
						},
					},
				},
			}),
			client.member.count({ where }),
		]);
		return {
			members: members.map((member) => ({
				id: member.id,
				name: member.name,
				phone: member.phone,
				membershipCode: member.membershipCode,
				status: member.status,
				membershipEndDate: member.currentMembership?.endDate,
				membershipPaused: member.currentMembership?.isPaused ?? false,
				utilityOptIn: member.whatsappConsent?.utilityOptIn ?? false,
				marketingOptIn: member.whatsappConsent?.marketingOptIn ?? false,
				utilityOptedOut: member.whatsappConsent?.utilityOptedOutAt != null,
				marketingOptedOut: member.whatsappConsent?.marketingOptedOutAt != null,
			})),
			page,
			limit,
			total,
			hasMore: page * limit < total,
		};
	}

	async sendDueReminders(now = new Date()): Promise<void> {
		if (!this.whatsAppService.providerConfigured) {
			return;
		}
		const local = indiaDateParts(now);
		const schedules = await client.membershipReminderAutomation.findMany({
			where: {
				enabled: true,
				OR: [
					{ sendTime: { lte: local.time } },
					...(local.time === "23:30" ? [{ sendTime: { gt: local.time } }] : []),
				],
			},
			include: {
				gym: {
					select: {
						id: true,
						ownerId: true,
						isDeleted: true,
						whatsappWallet: { select: { enabled: true } },
					},
				},
				steps: {
					orderBy: { daysOffset: "asc" },
					include: { template: true },
				},
			},
		});

		for (const schedule of schedules) {
			if (
				local.time < normalizeHalfHourScheduleTime(schedule.sendTime) ||
				schedule.gym.isDeleted ||
				!schedule.gym.whatsappWallet?.enabled
			) {
				continue;
			}
			for (const step of schedule.steps) {
				const template = step.template;
				if (
					template?.providerApproved !== true ||
					!template.isVisible ||
					template.category === WhatsAppTemplateCategory.AUTHENTICATION
				) {
					continue;
				}
				const expiryDate = addIndiaCalendarDays(local, -step.daysOffset);
				const bounds = indiaDayBounds(expiryDate);
				const consentFilter =
					template.category === WhatsAppTemplateCategory.UTILITY
						? Prisma.sql`consent."utilityOptIn" = TRUE AND consent."utilityOptedOutAt" IS NULL`
						: Prisma.sql`consent."marketingOptIn" = TRUE AND consent."marketingOptedOutAt" IS NULL`;
				const members = await client.$queryRaw<{ id: string; phone: string | null }[]>`
					SELECT member."id", member."phone"
					FROM "members" AS member
					INNER JOIN "memberships" AS membership
						ON membership."id" = member."currentMembershipId"
					INNER JOIN "whatsapp_consents" AS consent
						ON consent."memberId" = member."id"
					WHERE member."gymId" = ${schedule.gym.id}
						AND member."isDeleted" = FALSE
						AND membership."isDeleted" = FALSE
						AND membership."isPaused" = FALSE
						AND membership."endDate" >= ${bounds.start}
						AND membership."endDate" < ${bounds.end}
						AND ${consentFilter}
					ORDER BY member."id"
				`;
				const memberIds = members
					.filter((member) => isValidIndianPhone(member.phone))
					.map((member) => member.id);
				const idempotencyKey = [
					"membership-reminder",
					schedule.gym.id,
					`${expiryDate.year}-${expiryDate.month}-${expiryDate.day}`,
					step.daysOffset,
				].join(":");

				for (let index = 0; index < memberIds.length; index += SEND_BATCH_SIZE) {
					const batch = memberIds.slice(index, index + SEND_BATCH_SIZE);
					const existing = await client.whatsAppMessage.findMany({
						where: {
							gymId: schedule.gym.id,
							idempotencyKey: {
								in: batch.map((memberId) => `${idempotencyKey}:${memberId}`),
							},
						},
						select: { idempotencyKey: true },
					});
					const completedKeys = new Set(existing.map((message) => message.idempotencyKey));
					const pending = batch.filter(
						(memberId) => !completedKeys.has(`${idempotencyKey}:${memberId}`),
					);
					if (pending.length === 0) {
						continue;
					}
					try {
						const result = await this.whatsAppService.sendBulk(
							schedule.gym.id,
							schedule.gym.ownerId,
							pending,
							template.id,
							idempotencyKey,
							false,
						);
						if (result.stoppedReason || result.notAttemptedCount > 0) {
							appLogger.warn("Membership reminder batch stopped before all members were sent", {
								gymId: schedule.gym.id,
								templateId: template.id,
								daysOffset: step.daysOffset,
								attemptedCount: result.attemptedCount,
								notAttemptedCount: result.notAttemptedCount,
								reason: result.stoppedReason,
							});
							break;
						}
					} catch (error) {
						appLogger.error("Membership reminder batch could not be sent", {
							gymId: schedule.gym.id,
							templateId: template.id,
							daysOffset: step.daysOffset,
							error: error instanceof Error ? error.message : String(error),
						});
						break;
					}
				}
			}
		}
	}
}
