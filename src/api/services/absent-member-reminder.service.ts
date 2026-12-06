import { createHash } from "node:crypto";
import { WhatsAppTemplateCategory } from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import { indiaDateParts, normalizeHalfHourScheduleTime } from "../../shared/utils/india-time";
import { appLogger } from "../../shared/utils/logger";
import { client } from "../../shared/utils/prisma";
import { WhatsAppService } from "./whatsapp.service";

const TIME_PATTERN = /^([01]\d|2[0-3]):(?:00|30)$/;
const ABSENCE_DAYS = 5;
const PAGE_SIZE = 100;

type AbsentMemberRow = {
	id: string;
	name: string;
	phone: string | null;
	membershipCode: number;
	membershipId: string;
	membershipStartDate: Date;
	lastAttendanceAt: Date | null;
	inactivityStartedAt: Date;
	inactiveDays: number;
	utilityOptIn: boolean;
	marketingOptIn: boolean;
	utilityOptedOutAt: Date | null;
	marketingOptedOutAt: Date | null;
};

function isValidIndianPhone(phone: string | null): boolean {
	const digits = (phone ?? "").replace(/\D/g, "");
	return (
		digits.length === 10 ||
		(digits.length === 12 && digits.startsWith("91")) ||
		(digits.length === 11 && digits.startsWith("0"))
	);
}

function inactivityIdempotencyKey(member: AbsentMemberRow): string {
	const spell = [
		member.id,
		member.membershipId,
		member.lastAttendanceAt?.toISOString() ?? "no-attendance",
	].join(":");
	return `absent-member:${createHash("sha256").update(spell).digest("hex")}`;
}

export class AbsentMemberReminderService {
	private readonly whatsAppService = new WhatsAppService();

	private async assertOwnerGym(gymId: string, ownerId: string): Promise<void> {
		const gym = await client.gym.findFirst({
			where: { id: gymId, ownerId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("This gym is not available for your account.", 404);
		}
	}

	private async queryMembers(gymId: string, now: Date, page: number, limit: number) {
		const inactivityCutoff = new Date(now.getTime() - ABSENCE_DAYS * 24 * 60 * 60 * 1000);
		const rows = await client.$queryRaw<AbsentMemberRow[]>`
			SELECT
				member."id",
				member."name",
				member."phone",
				member."membershipCode",
				membership."id" AS "membershipId",
				membership."startDate" AS "membershipStartDate",
				latest."lastAttendanceAt",
				GREATEST(membership."startDate", COALESCE(latest."lastAttendanceAt", membership."startDate")) AS "inactivityStartedAt",
				FLOOR(EXTRACT(EPOCH FROM (${now}::timestamptz - GREATEST(membership."startDate", COALESCE(latest."lastAttendanceAt", membership."startDate")))) / 86400)::int AS "inactiveDays",
				COALESCE(consent."utilityOptIn", FALSE) AS "utilityOptIn",
				COALESCE(consent."marketingOptIn", FALSE) AS "marketingOptIn",
				consent."utilityOptedOutAt",
				consent."marketingOptedOutAt"
			FROM "members" AS member
			INNER JOIN "memberships" AS membership
				ON membership."id" = member."currentMembershipId"
			LEFT JOIN LATERAL (
				SELECT MAX(attendance."timestamp") AS "lastAttendanceAt"
				FROM "attendance_logs" AS attendance
				WHERE attendance."memberId" = member."id"
					AND attendance."gymId" = member."gymId"
			) AS latest ON TRUE
			LEFT JOIN "whatsapp_consents" AS consent
				ON consent."memberId" = member."id"
			WHERE member."gymId" = ${gymId}
				AND member."isDeleted" = FALSE
				AND membership."isActive" = TRUE
				AND membership."isDeleted" = FALSE
				AND membership."isPaused" = FALSE
				AND membership."startDate" <= ${now}
				AND (membership."endDate" IS NULL OR membership."endDate" >= date_trunc('day', ${now}::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
				AND GREATEST(membership."startDate", COALESCE(latest."lastAttendanceAt", membership."startDate")) <= ${inactivityCutoff}
			ORDER BY "inactivityStartedAt" ASC, member."name" ASC, member."id" ASC
			LIMIT ${limit}
			OFFSET ${(page - 1) * limit}
		`;
		const [count] = await client.$queryRaw<{ total: bigint }[]>`
			SELECT COUNT(*)::bigint AS "total"
			FROM "members" AS member
			INNER JOIN "memberships" AS membership
				ON membership."id" = member."currentMembershipId"
			LEFT JOIN LATERAL (
				SELECT MAX(attendance."timestamp") AS "lastAttendanceAt"
				FROM "attendance_logs" AS attendance
				WHERE attendance."memberId" = member."id"
					AND attendance."gymId" = member."gymId"
			) AS latest ON TRUE
			WHERE member."gymId" = ${gymId}
				AND member."isDeleted" = FALSE
				AND membership."isActive" = TRUE
				AND membership."isDeleted" = FALSE
				AND membership."isPaused" = FALSE
				AND membership."startDate" <= ${now}
				AND (membership."endDate" IS NULL OR membership."endDate" >= date_trunc('day', ${now}::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
				AND GREATEST(membership."startDate", COALESCE(latest."lastAttendanceAt", membership."startDate")) <= ${inactivityCutoff}
		`;
		return { rows, total: Number(count?.total ?? 0n) };
	}

	async listMembers(gymId: string, ownerId: string, page: number, limit: number) {
		await this.assertOwnerGym(gymId, ownerId);
		const { rows, total } = await this.queryMembers(gymId, new Date(), page, limit);
		return {
			members: rows.map((member) => ({
				id: member.id,
				name: member.name,
				phone: member.phone,
				membershipCode: member.membershipCode,
				membershipId: member.membershipId,
				membershipStartDate: member.membershipStartDate,
				lastAttendanceAt: member.lastAttendanceAt,
				inactivityStartedAt: member.inactivityStartedAt,
				inactiveDays: member.inactiveDays,
				utilityOptIn: member.utilityOptIn,
				marketingOptIn: member.marketingOptIn,
				utilityOptedOut: member.utilityOptedOutAt != null,
				marketingOptedOut: member.marketingOptedOutAt != null,
				phoneValid: isValidIndianPhone(member.phone),
			})),
			page,
			limit,
			total,
			hasMore: page * limit < total,
		};
	}

	async getAutomation(gymId: string, ownerId: string) {
		await this.assertOwnerGym(gymId, ownerId);
		const automation = await client.absentMemberReminderAutomation.findUnique({
			where: { gymId },
			include: { template: { select: { id: true, name: true, category: true } } },
		});
		const validTemplate =
			automation?.template?.category === WhatsAppTemplateCategory.MARKETING &&
			automation.template.name.toLowerCase().startsWith("member_reminder");
		return {
			enabled: Boolean(automation?.enabled && validTemplate),
			sendTime: automation?.sendTime ?? "09:00",
			templateId: validTemplate ? (automation?.template?.id ?? null) : null,
			templateName: validTemplate ? (automation?.template?.name ?? null) : null,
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
			throw new AppError(
				"Choose an approved member_reminder template before enabling automation.",
				400,
			);
		}
		if (input.templateId) {
			const template = await client.whatsAppTemplate.findFirst({
				where: {
					id: input.templateId,
					isVisible: true,
					providerApproved: true,
					category: WhatsAppTemplateCategory.MARKETING,
				},
				select: { name: true },
			});
			if (!template?.name.toLowerCase().startsWith("member_reminder")) {
				throw new AppError(
					"Choose a visible, WhatsApp-approved marketing member_reminder template.",
					409,
				);
			}
		}

		await client.absentMemberReminderAutomation.upsert({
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

	async sendDueReminders(now = new Date()): Promise<void> {
		if (!this.whatsAppService.providerConfigured) {
			return;
		}
		const local = indiaDateParts(now);
		const [automations, settings] = await Promise.all([
			client.absentMemberReminderAutomation.findMany({
				where: { enabled: true, sendTime: { lte: local.time }, templateId: { not: null } },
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
			}),
			client.whatsAppGlobalSettings.findUnique({ where: { id: "global" } }),
		]);

		for (const automation of automations) {
			const template = automation.template;
			if (
				local.time < normalizeHalfHourScheduleTime(automation.sendTime) ||
				automation.gym.isDeleted ||
				!automation.gym.whatsappWallet?.enabled ||
				!template ||
				!template.isVisible ||
				!template.providerApproved ||
				!template.name.toLowerCase().startsWith("member_reminder") ||
				template.category !== WhatsAppTemplateCategory.MARKETING
			) {
				continue;
			}

			for (let page = 1; ; page += 1) {
				const { rows, total } = await this.queryMembers(automation.gym.id, now, page, PAGE_SIZE);
				const eligible = rows.filter(
					(member) =>
						isValidIndianPhone(member.phone) &&
						member.marketingOptIn &&
						member.marketingOptedOutAt == null,
				);
				const keysByMember = eligible.map((member) => ({
					member,
					key: inactivityIdempotencyKey(member),
				}));
				const existing = keysByMember.length
					? await client.whatsAppMessage.findMany({
							where: {
								gymId: automation.gym.id,
								idempotencyKey: {
									in: keysByMember.map(({ member, key }) => `${key}:${member.id}`),
								},
							},
							select: { idempotencyKey: true },
						})
					: [];
				const existingKeys = new Set(existing.map((message) => message.idempotencyKey));
				const pending = keysByMember.filter(
					({ member, key }) => !existingKeys.has(`${key}:${member.id}`),
				);
				if (pending.length === 0) {
					if (page * PAGE_SIZE >= total) {
						break;
					}
					continue;
				}
				const wallet = await client.whatsAppWallet.findUnique({
					where: { gymId: automation.gym.id },
					select: { id: true, enabled: true, balancePaise: true },
				});
				if (!wallet?.enabled) {
					break;
				}
				const messagePrice = settings?.marketingPricePerMessagePaise ?? 100;
				const requiredBalance = messagePrice * pending.length;
				if (wallet.balancePaise < requiredBalance) {
					try {
						await this.whatsAppService.notifyLowBalance(
							automation.gym.id,
							automation.gym.ownerId,
							wallet.id,
							wallet.balancePaise,
						);
					} catch (error) {
						appLogger.error("Absent-member reminder low-balance notification failed", {
							gymId: automation.gym.id,
							error,
						});
					}
					break;
				}

				for (const { member, key } of pending) {
					try {
						await this.whatsAppService.sendMessage(
							automation.gym.id,
							automation.gym.ownerId,
							member.id,
							template.id,
							key,
						);
					} catch (error) {
						appLogger.error("Absent-member reminder batch could not be sent", {
							gymId: automation.gym.id,
							templateId: template.id,
							error: error instanceof Error ? error.message : String(error),
						});
					}
				}
				if (page * PAGE_SIZE >= total) {
					break;
				}
			}
		}
	}
}
