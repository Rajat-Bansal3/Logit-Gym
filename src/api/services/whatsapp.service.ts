import { createHash, randomUUID } from "node:crypto";
import { env } from "../../env";
import type { Prisma } from "../../generated/client";
import {
	WhatsAppMessageStatus,
	WhatsAppTemplateCategory,
	WhatsAppWalletTransactionKind,
} from "../../generated/enums";
import { AppError } from "../../shared/errors/app-errors";
import { fcmService } from "../../shared/services/fcm.service";
import { appLogger } from "../../shared/utils/logger";
import { client } from "../../shared/utils/prisma";
import {
	type OmniTemplateCreateRequest,
	type OmniWebhookEvent,
	type OmniWhatsAppTemplate,
	omniWhatsAppService,
} from "./omni-whatsapp.service";

const DEFAULT_LOW_BALANCE_THRESHOLD_PAISE = 2000;
const DEFAULT_UTILITY_PRICE_PAISE = 25;
const DEFAULT_MARKETING_PRICE_PAISE = 100;
export const INCLUDED_FREE_UTILITY_MESSAGES = 100;
const WHATSAPP_MEMBER_PAGE_SIZE = 100;
const WHATSAPP_BULK_SEND_LIMIT = 100;

export type WhatsAppProviderRequest = {
	to: string;
	templateKey: string;
	language: string;
	parameters: string[];
	idempotencyKey: string;
	internalMessageId: string;
};

const provider = omniWhatsAppService;

const messageInclude = {
	template: { select: { name: true } },
} satisfies Prisma.WhatsAppMessageInclude;

const memberSelect = {
	id: true,
	name: true,
	membershipCode: true,
	phone: true,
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
} satisfies Prisma.MemberSelect;

type WhatsAppMemberRecord = Prisma.MemberGetPayload<{ select: typeof memberSelect }>;

function serializeMember(member: WhatsAppMemberRecord) {
	return {
		id: member.id,
		name: member.name,
		membershipCode: member.membershipCode,
		phone: member.phone,
		status: member.status,
		membershipEndDate: member.currentMembership?.endDate,
		membershipPaused: member.currentMembership?.isPaused ?? false,
		utilityOptIn: member.whatsappConsent?.utilityOptIn ?? false,
		marketingOptIn: member.whatsappConsent?.marketingOptIn ?? false,
		utilityOptedOut: member.whatsappConsent?.utilityOptedOutAt != null,
		marketingOptedOut: member.whatsappConsent?.marketingOptedOutAt != null,
	};
}

function normalizeMemberIds(memberIds: string[]): string[] {
	return [...new Set(memberIds.map((id) => id.trim()).filter(Boolean))];
}

function templateBodyText(components: Array<Record<string, unknown>>): string {
	const body = components.find((component) => String(component.type).toUpperCase() === "BODY");
	return typeof body?.text === "string" ? body.text : "";
}

function templateBodyPlaceholderIndexes(components: Array<Record<string, unknown>>): number[] {
	return [...templateBodyText(components).matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((match) =>
		Number(match[1]),
	);
}

function defaultTemplateVariableNames(templateName: string, count: number): string[] {
	if (templateName.toLowerCase() === "fee_reminder" && count <= 3) {
		return ["member_name", "gym_name", "expiry_date"].slice(0, count);
	}
	if (templateName.trim().toLowerCase().startsWith("enquiry_") && count <= 3) {
		return ["enquiry_name", "gym_name", "enquiry_remarks"].slice(0, count);
	}
	return birthdayTemplateVariableNames(templateName, count) ?? [];
}

function birthdayTemplateVariableNames(templateName: string, count: number): string[] | null {
	return templateName.trim().toLowerCase().startsWith("birthday") && count === 2
		? ["member_name", "gym_name"]
		: null;
}

const SUPPORTED_TEMPLATE_VARIABLE_NAMES = new Set([
	"name",
	"member_name",
	"gym_name",
	"expiry_date",
	"membership_code",
	"member_code",
	"birthday_date",
	"birth_date",
	"enquiry_name",
	"lead_name",
	"enquiry_remarks",
	"remarks",
	"whatsapp_number",
]);

function resolveTemplateVariableNames(
	templateName: string,
	components: Array<Record<string, unknown>>,
	configuredNames: string[],
): string[] {
	const indexes = templateBodyPlaceholderIndexes(components);
	const uniqueIndexes = [...new Set(indexes)];
	const placeholderCount = uniqueIndexes.length;
	if (
		uniqueIndexes.some((index) => !Number.isInteger(index) || index < 1) ||
		uniqueIndexes.some((index) => index > placeholderCount)
	) {
		throw new AppError(
			"WhatsApp template placeholders must be numbered consecutively from {{1}}.",
			409,
			{
				code: "WHATSAPP_TEMPLATE_PLACEHOLDERS_INVALID",
			},
		);
	}
	let resolvedNames = configuredNames;
	const birthdayDefaults = birthdayTemplateVariableNames(templateName, placeholderCount);
	if (birthdayDefaults) {
		resolvedNames = birthdayDefaults;
	} else if (configuredNames.length !== placeholderCount) {
		const inferredNames = defaultTemplateVariableNames(templateName, placeholderCount);
		if (inferredNames.length === placeholderCount) {
			resolvedNames = inferredNames;
		} else {
			throw new AppError(
				`Template "${templateName}" has ${placeholderCount} body placeholder(s), but ${configuredNames.length} variable mapping(s). Set the mapping in the admin WhatsApp templates table before sending.`,
				409,
				{ code: "WHATSAPP_TEMPLATE_VARIABLE_MAPPING_INVALID" },
			);
		}
	}
	const unknownNames = resolvedNames.filter((name) => !SUPPORTED_TEMPLATE_VARIABLE_NAMES.has(name));
	if (unknownNames.length > 0) {
		throw new AppError(
			`Template "${templateName}" has unsupported variable mapping(s): ${unknownNames.join(", ")}.`,
			409,
			{ code: "WHATSAPP_TEMPLATE_VARIABLE_MAPPING_INVALID" },
		);
	}
	return resolvedNames;
}

function isJsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function storedTemplateComponents(value: Prisma.JsonValue): Array<Record<string, unknown>> {
	return Array.isArray(value)
		? value.filter(isJsonObject).map((component) => ({ ...component }))
		: [];
}

function providerTemplateCategory(category: string): WhatsAppTemplateCategory {
	if (
		category === WhatsAppTemplateCategory.UTILITY ||
		category === WhatsAppTemplateCategory.MARKETING ||
		category === WhatsAppTemplateCategory.AUTHENTICATION
	) {
		return category;
	}
	throw new AppError(`Omni returned an unsupported WhatsApp template category: ${category}`, 502);
}

function omniIdempotencyKey(gymId: string, idempotencyKey: string): string {
	const digest = createHash("sha256").update(`${gymId}:${idempotencyKey}`).digest("hex");
	return `synapse-${digest}`;
}

export function freeUtilityMessagesRemaining(wallet: {
	utilityFreeUsed: number;
	utilityFreeReserved: number;
	utilityFreeGranted: number;
}): number {
	return Math.max(
		0,
		INCLUDED_FREE_UTILITY_MESSAGES +
			wallet.utilityFreeGranted -
			wallet.utilityFreeUsed -
			wallet.utilityFreeReserved,
	);
}

async function settleFreeUtilityReservation(
	tx: Prisma.TransactionClient,
	messageId: string,
	walletId: string,
	accepted: boolean,
): Promise<void> {
	const message = await tx.whatsAppMessage.updateMany({
		where: { id: messageId, isFree: true, freeQuotaFinalized: false },
		data: {
			freeQuotaFinalized: true,
			...(!accepted && { isFree: false }),
		},
	});
	if (message.count === 0) {
		return;
	}

	const wallet = await tx.whatsAppWallet.updateMany({
		where: { id: walletId, utilityFreeReserved: { gt: 0 } },
		data: {
			utilityFreeReserved: { decrement: 1 },
			...(accepted && { utilityFreeUsed: { increment: 1 } }),
		},
	});
	if (wallet.count !== 1) {
		throw new AppError("The free WhatsApp message reservation could not be finalized.", 500);
	}
}

async function refundFreeUtilityMessage(
	tx: Prisma.TransactionClient,
	messageId: string,
	walletId: string,
): Promise<void> {
	const message = await tx.whatsAppMessage.updateMany({
		where: { id: messageId, isFree: true, freeQuotaFinalized: true },
		data: { isFree: false },
	});
	if (message.count === 0) {
		return;
	}

	const wallet = await tx.whatsAppWallet.updateMany({
		where: { id: walletId, utilityFreeUsed: { gt: 0 } },
		data: { utilityFreeUsed: { decrement: 1 } },
	});
	if (wallet.count !== 1) {
		throw new AppError("The failed free WhatsApp message could not be returned to quota.", 500);
	}
}

function normalizeIndianPhone(phone: string | null): string {
	const digits = (phone ?? "").replace(/\D/g, "");
	if (digits.length === 10) {
		return `91${digits}`;
	}
	if (digits.length === 12 && digits.startsWith("91")) {
		return digits;
	}
	if (digits.length === 11 && digits.startsWith("0")) {
		return `91${digits.slice(1)}`;
	}
	throw new AppError(
		"This member needs a valid Indian mobile number before you can message them.",
		400,
	);
}

function friendlyProviderFailure(error: unknown): { message: string; code: string } {
	if (error instanceof AppError) {
		return { message: error.message, code: error.errorCode ?? "PROVIDER_SEND_FAILED" };
	}
	return {
		message: "We couldn't send this WhatsApp message. Please check the number and try again later.",
		code: "PROVIDER_SEND_FAILED",
	};
}

function serializeMessage<
	T extends {
		id: string;
		recipientName: string;
		recipientPhone: string;
		category: WhatsAppTemplateCategory;
		status: WhatsAppMessageStatus;
		createdAt: Date;
		sentAt: Date | null;
		deliveredAt: Date | null;
		chargePaise: number;
		isFree: boolean;
		balanceBefore: number;
		balanceAfter: number;
		refundedPaise: number;
		failureReason: string | null;
		failureCode: string | null;
		template?: { name: string } | null;
	},
>(message: T) {
	return {
		id: message.id,
		recipientName: message.recipientName,
		recipientPhone: message.recipientPhone,
		templateName: message.template?.name ?? "Template",
		category: message.category,
		status: message.status,
		createdAt: message.createdAt,
		sentAt: message.sentAt,
		deliveredAt: message.deliveredAt,
		chargePaise: message.chargePaise,
		freeUtilityApplied: message.isFree,
		balanceBeforePaise: message.balanceBefore,
		balanceAfterPaise: message.balanceAfter,
		refundedPaise: message.refundedPaise,
		failureMessage: message.failureReason,
		failureCode: message.failureCode,
	};
}

export class WhatsAppService {
	get providerConfigured(): boolean {
		return provider.configured;
	}

	async syncOmniTemplates() {
		const sync = await provider.syncTemplates();
		const { templates: providerTemplates, ...syncResult } = sync;
		for (const item of providerTemplates) {
			await this.saveProviderTemplate(item);
		}
		await client.whatsAppTemplate.updateMany({
			where: {
				providerConfigId: sync.configId,
				providerTemplateId:
					providerTemplates.length > 0
						? { notIn: providerTemplates.map((template) => template.id) }
						: { not: null },
			},
			data: {
				providerApproved: false,
				providerStatus: "DELETED",
				providerRejectionReason: null,
				isVisible: false,
			},
		});
		return { ...syncResult, synced: providerTemplates.length };
	}

	async listOmniTemplates() {
		return provider.listTemplates();
	}

	private async saveProviderTemplate(item: OmniWhatsAppTemplate) {
		const category = providerTemplateCategory(item.category);
		const status = item.status.toUpperCase();
		const approved = status === "APPROVED";
		const canShowToOwners = approved && category !== WhatsAppTemplateCategory.AUTHENTICATION;
		const existing = await client.whatsAppTemplate.findUnique({
			where: {
				externalTemplateKey_language: {
					externalTemplateKey: item.name,
					language: item.language,
				},
			},
		});
		const components = item.components ?? [];
		const bodyText = templateBodyText(components);
		const configuredNames =
			existing && Array.isArray(existing.variableNames) ? existing.variableNames.map(String) : [];
		const placeholderCount = new Set(templateBodyPlaceholderIndexes(components)).size;
		const birthdayDefaults = birthdayTemplateVariableNames(item.name, placeholderCount);
		const inferredNames = defaultTemplateVariableNames(item.name, placeholderCount);
		const variableNames =
			birthdayDefaults ??
			(configuredNames.length === placeholderCount ? configuredNames : inferredNames);
		return client.whatsAppTemplate.upsert({
			where: {
				externalTemplateKey_language: {
					externalTemplateKey: item.name,
					language: item.language,
				},
			},
			create: {
				category,
				externalTemplateKey: item.name,
				name: item.name,
				language: item.language,
				previewText: bodyText || item.name,
				variableNames,
				providerApproved: approved,
				providerTemplateId: item.id,
				providerConfigId: item.configId,
				providerStatus: status,
				providerRejectionReason: item.rejectionReason ?? null,
				providerComponents: components as Prisma.InputJsonValue,
				isVisible: false,
			},
			update: {
				category,
				providerApproved: approved,
				providerTemplateId: item.id,
				providerConfigId: item.configId,
				providerStatus: status,
				providerRejectionReason: item.rejectionReason ?? null,
				providerComponents: components as Prisma.InputJsonValue,
				...(bodyText && { previewText: bodyText }),
				...(birthdayDefaults && { variableNames: birthdayDefaults }),
				...(!canShowToOwners && { isVisible: false }),
			},
		});
	}

	async createOmniTemplate(input: {
		name: string;
		language: string;
		category: WhatsAppTemplateCategory;
		components: Array<Record<string, unknown>>;
		previewText?: string;
		variableNames: string[];
		idempotencyKey: string;
	}) {
		const providerInput: OmniTemplateCreateRequest = {
			name: input.name,
			language: input.language,
			category: input.category,
			components: input.components,
		};
		const created = await provider.createTemplate(providerInput, input.idempotencyKey);
		const status = (created.status ?? "PENDING").toUpperCase();
		const bodyText = templateBodyText(input.components);
		const placeholderCount = new Set(templateBodyPlaceholderIndexes(input.components)).size;
		const birthdayDefaults = birthdayTemplateVariableNames(input.name, placeholderCount);
		const variableNames =
			birthdayDefaults ??
			(input.variableNames.length > 0
				? input.variableNames
				: defaultTemplateVariableNames(input.name, placeholderCount));
		return client.whatsAppTemplate.upsert({
			where: {
				externalTemplateKey_language: {
					externalTemplateKey: input.name,
					language: input.language,
				},
			},
			create: {
				category: input.category,
				externalTemplateKey: input.name,
				name: input.name,
				language: input.language,
				previewText: input.previewText || bodyText || input.name,
				variableNames,
				providerApproved: status === "APPROVED",
				providerTemplateId: created.id,
				providerConfigId: created.configId,
				providerStatus: status,
				providerComponents: input.components as Prisma.InputJsonValue,
				isVisible: false,
			},
			update: {
				category: input.category,
				previewText: input.previewText || bodyText || input.name,
				variableNames,
				providerApproved: status === "APPROVED",
				providerTemplateId: created.id,
				providerConfigId: created.configId,
				providerStatus: status,
				providerRejectionReason: null,
				providerComponents: input.components as Prisma.InputJsonValue,
				isVisible: false,
			},
		});
	}

	async updateAdminTemplate(
		id: string,
		input: {
			isVisible?: boolean;
			variableNames?: string[];
			category?: WhatsAppTemplateCategory;
			components?: Array<Record<string, unknown>>;
			previewText?: string;
		},
	) {
		const template = await client.whatsAppTemplate.findUnique({ where: { id } });
		if (!template) {
			throw new AppError("Template not found.", 404);
		}
		if (
			input.isVisible === true &&
			(!template.providerApproved || template.category === WhatsAppTemplateCategory.AUTHENTICATION)
		) {
			throw new AppError(
				"Only approved Utility or Marketing templates can be shown to owners.",
				409,
			);
		}
		const components = input.components;
		const category = input.category;
		const providerChanged = Boolean(template.providerTemplateId && (category || components));
		if (template.providerTemplateId && (category || components)) {
			await provider.updateTemplate(template.providerTemplateId, {
				...(category && { category }),
				...(components && { components }),
			});
		}
		const bodyText = components ? templateBodyText(components) : "";
		const mappingComponents = components ?? storedTemplateComponents(template.providerComponents);
		const mappingPlaceholderCount = new Set(templateBodyPlaceholderIndexes(mappingComponents)).size;
		const birthdayDefaults = birthdayTemplateVariableNames(
			template.externalTemplateKey,
			mappingPlaceholderCount,
		);
		return client.whatsAppTemplate.update({
			where: { id },
			data: {
				...(category && { category }),
				...(birthdayDefaults && { variableNames: birthdayDefaults }),
				...(!birthdayDefaults && input.variableNames && { variableNames: input.variableNames }),
				...(input.previewText && { previewText: input.previewText }),
				...(components && {
					providerComponents: components as Prisma.InputJsonValue,
					...(bodyText && { previewText: bodyText }),
				}),
				...(input.isVisible !== undefined && { isVisible: input.isVisible }),
				...(providerChanged && {
					providerApproved: false,
					providerStatus: "PENDING",
					providerRejectionReason: null,
					isVisible: false,
				}),
			},
		});
	}

	async deleteAdminTemplate(id: string) {
		const template = await client.whatsAppTemplate.findUnique({ where: { id } });
		if (!template) {
			throw new AppError("Template not found.", 404);
		}
		if (template.providerTemplateId) {
			await provider.deleteTemplate(template.providerTemplateId);
		}
		return client.whatsAppTemplate.update({
			where: { id },
			data: {
				providerApproved: false,
				providerStatus: "DELETED",
				providerRejectionReason: null,
				isVisible: false,
			},
		});
	}

	async ensureOmniWebhook(): Promise<void> {
		await provider.ensureWebhook();
	}

	async pruneOldOmniWebhookEvents(): Promise<void> {
		const retentionDate = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
		await client.whatsAppProviderWebhookEvent.deleteMany({
			where: { processedAt: { lt: retentionDate } },
		});
	}

	verifyOmniWebhook(payload: Buffer, headers: Record<string, string>): OmniWebhookEvent {
		return provider.verifyWebhook(payload, headers);
	}

	async handleOmniWebhook(event: OmniWebhookEvent): Promise<void> {
		if (!event.id || !event.timestamp || Number.isNaN(Date.parse(event.timestamp))) {
			throw new AppError("Omni webhook event is missing its id or timestamp.", 400, {
				code: "INVALID_OMNI_WEBHOOK",
			});
		}
		if (event.type === "template.status_updated") {
			const data =
				event.data && typeof event.data === "object" ? (event.data as Record<string, unknown>) : {};
			const template =
				data.template && typeof data.template === "object"
					? (data.template as Record<string, unknown>)
					: {};
			const status = typeof template.status === "string" ? template.status.toUpperCase() : "";
			if (!["APPROVED", "PENDING", "REJECTED", "PAUSED", "DISABLED"].includes(status)) {
				return;
			}
			const providerTemplateId = typeof template.id === "string" ? template.id : undefined;
			const name = typeof template.name === "string" ? template.name : undefined;
			const language = typeof template.language === "string" ? template.language : undefined;
			await client.$transaction(async (tx) => {
				if (
					await tx.whatsAppProviderWebhookEvent.findUnique({
						where: { eventId: event.id },
						select: { id: true },
					})
				) {
					return;
				}
				await tx.whatsAppProviderWebhookEvent.create({
					data: {
						eventId: event.id,
						eventType: event.type,
						occurredAt: new Date(event.timestamp),
					},
				});
				if (!providerTemplateId && (!name || !language)) {
					return;
				}
				const where = providerTemplateId
					? { providerTemplateId }
					: {
							externalTemplateKey_language: {
								externalTemplateKey: name as string,
								language: language as string,
							},
						};
				const approved = status === "APPROVED";
				await tx.whatsAppTemplate.updateMany({
					where,
					data: {
						providerStatus: status,
						providerApproved: approved,
						...(status === "REJECTED" && {
							providerRejectionReason:
								typeof template.rejectionReason === "string"
									? template.rejectionReason
									: typeof template.rejection_reason === "string"
										? template.rejection_reason
										: "Template was rejected by WhatsApp.",
						}),
						...(!approved && { isVisible: false }),
					},
				});
			});
			return;
		}
		const statusByEvent = {
			"message.sent": WhatsAppMessageStatus.SENT,
			"message.delivered": WhatsAppMessageStatus.DELIVERED,
			"message.read": WhatsAppMessageStatus.READ,
			"message.failed": WhatsAppMessageStatus.FAILED,
			"message.unknown": WhatsAppMessageStatus.UNKNOWN,
			"message.cancelled": WhatsAppMessageStatus.CANCELLED,
		} as const;
		const nextStatus = statusByEvent[event.type as keyof typeof statusByEvent];
		if (!nextStatus) {
			return;
		}

		const data =
			event.data && typeof event.data === "object" ? (event.data as Record<string, unknown>) : {};
		const message =
			data.message && typeof data.message === "object"
				? (data.message as Record<string, unknown>)
				: {};
		const providerMessageId = typeof message.id === "string" ? message.id : undefined;
		const metadata =
			message.metadata && typeof message.metadata === "object"
				? (message.metadata as Record<string, unknown>)
				: {};
		const internalMessageId =
			typeof metadata.synapse_message_id === "string" ? metadata.synapse_message_id : undefined;
		if (!providerMessageId && !internalMessageId) {
			throw new AppError("Omni webhook message is missing its message id.", 400, {
				code: "INVALID_OMNI_WEBHOOK",
			});
		}

		const occurredAt = new Date(event.timestamp);
		try {
			await client.$transaction(async (tx) => {
				const existingEvent = await tx.whatsAppProviderWebhookEvent.findUnique({
					where: { eventId: event.id },
					select: { id: true },
				});
				if (existingEvent) {
					return;
				}

				const localMessage = await tx.whatsAppMessage.findFirst({
					where: {
						OR: [
							...(providerMessageId ? [{ providerMessageId }] : []),
							...(internalMessageId ? [{ id: internalMessageId }] : []),
						],
					},
				});
				if (!localMessage) {
					throw new AppError(
						"Omni webhook arrived before its local message could be matched.",
						503,
						{ code: "OMNI_MESSAGE_NOT_FOUND" },
					);
				}

				await tx.whatsAppProviderWebhookEvent.create({
					data: {
						eventId: event.id,
						eventType: event.type,
						occurredAt,
					},
				});
				if (
					localMessage.providerStatusAt &&
					localMessage.providerStatusAt.getTime() >= occurredAt.getTime()
				) {
					return;
				}
				const messageFailed =
					nextStatus === WhatsAppMessageStatus.FAILED ||
					nextStatus === WhatsAppMessageStatus.CANCELLED;
				if (messageFailed) {
					await settleFreeUtilityReservation(tx, localMessage.id, localMessage.walletId, false);
					await refundFreeUtilityMessage(tx, localMessage.id, localMessage.walletId);
				} else {
					await settleFreeUtilityReservation(tx, localMessage.id, localMessage.walletId, true);
				}

				const failure =
					message.failure && typeof message.failure === "object"
						? (message.failure as Record<string, unknown>)
						: {};
				const failureCode =
					typeof failure.code === "string"
						? failure.code
						: typeof failure.reason === "string"
							? failure.reason
							: event.type === "message.cancelled"
								? "CANCELLED"
								: event.type === "message.unknown"
									? "DELIVERY_UNKNOWN"
									: null;
				const failureReason =
					typeof failure.message === "string"
						? failure.message
						: typeof failure.reason === "string"
							? failure.reason
							: event.type === "message.unknown"
								? "Delivery could not be confirmed. This message remains charged and will not be resent automatically."
								: event.type === "message.cancelled"
									? "Message cancelled before delivery."
									: typeof failureCode === "string"
										? failureCode
										: null;
				const refundPaise =
					(nextStatus === WhatsAppMessageStatus.FAILED ||
						nextStatus === WhatsAppMessageStatus.CANCELLED) &&
					localMessage.chargePaise > localMessage.refundedPaise
						? localMessage.chargePaise - localMessage.refundedPaise
						: 0;
				const shouldRefund = refundPaise > 0;
				let balanceAfter = localMessage.balanceAfter;

				if (shouldRefund) {
					const rows = await tx.$queryRaw<{ balancePaise: number }[]>`
						SELECT "balancePaise" FROM "whatsapp_wallets"
						WHERE "id" = ${localMessage.walletId}
						FOR UPDATE
					`;
					const wallet = rows[0];
					if (!wallet) {
						throw new AppError("WhatsApp wallet could not be found.", 404);
					}
					const balanceBefore = wallet.balancePaise;
					balanceAfter = balanceBefore + refundPaise;
					await tx.whatsAppWallet.update({
						where: { id: localMessage.walletId },
						data: { balancePaise: { increment: refundPaise } },
					});
					await tx.whatsAppWalletLedger.create({
						data: {
							walletId: localMessage.walletId,
							kind: WhatsAppWalletTransactionKind.MESSAGE_REFUND,
							amountPaise: refundPaise,
							balanceBefore,
							balanceAfter,
							reference: localMessage.id,
							note: `Omni reported ${event.type}; message charge returned`,
						},
					});
				}

				await tx.whatsAppMessage.update({
					where: { id: localMessage.id },
					data: {
						status: nextStatus,
						providerMessageId: providerMessageId ?? localMessage.providerMessageId,
						providerStatusAt: occurredAt,
						...((nextStatus === WhatsAppMessageStatus.SENT ||
							nextStatus === WhatsAppMessageStatus.DELIVERED ||
							nextStatus === WhatsAppMessageStatus.READ) && {
							failureReason: null,
							failureCode: null,
						}),
						...(nextStatus === WhatsAppMessageStatus.SENT && { sentAt: occurredAt }),
						...((nextStatus === WhatsAppMessageStatus.DELIVERED ||
							nextStatus === WhatsAppMessageStatus.READ) && {
							deliveredAt: occurredAt,
							sentAt: localMessage.sentAt ?? occurredAt,
						}),
						...((nextStatus === WhatsAppMessageStatus.FAILED ||
							nextStatus === WhatsAppMessageStatus.CANCELLED ||
							nextStatus === WhatsAppMessageStatus.UNKNOWN) && {
							failureReason,
							failureCode,
						}),
						...(shouldRefund && {
							refundedPaise: { increment: refundPaise },
							balanceAfter,
						}),
					},
				});
			});
		} catch (error) {
			if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
				return;
			}
			throw error;
		}
	}

	async getAdminData() {
		const settings = await client.whatsAppGlobalSettings.upsert({
			where: { id: "global" },
			create: { id: "global" },
			update: {},
		});
		const [templates, gyms] = await Promise.all([
			client.whatsAppTemplate.findMany({ orderBy: { createdAt: "desc" } }),
			client.gym.findMany({
				where: { isDeleted: false },
				orderBy: { updatedAt: "desc" },
				select: {
					id: true,
					name: true,
					owner: { select: { username: true } },
					whatsappWallet: {
						select: {
							id: true,
							enabled: true,
							balancePaise: true,
							utilityFreeUsed: true,
							utilityFreeReserved: true,
							utilityFreeGranted: true,
						},
					},
				},
			}),
		]);
		const wallets = gyms.map((gym) => ({
			gym: { id: gym.id, name: gym.name, owner: gym.owner },
			gymId: gym.id,
			enabled: gym.whatsappWallet?.enabled ?? false,
			balancePaise: gym.whatsappWallet?.balancePaise ?? 0,
			utilityFreeUsed: gym.whatsappWallet?.utilityFreeUsed ?? 0,
			utilityFreeReserved: gym.whatsappWallet?.utilityFreeReserved ?? 0,
			utilityFreeGranted: gym.whatsappWallet?.utilityFreeGranted ?? 0,
			utilityFreeAllowance:
				INCLUDED_FREE_UTILITY_MESSAGES + (gym.whatsappWallet?.utilityFreeGranted ?? 0),
			utilityFreeRemaining: freeUtilityMessagesRemaining({
				utilityFreeUsed: gym.whatsappWallet?.utilityFreeUsed ?? 0,
				utilityFreeReserved: gym.whatsappWallet?.utilityFreeReserved ?? 0,
				utilityFreeGranted: gym.whatsappWallet?.utilityFreeGranted ?? 0,
			}),
		}));
		return {
			settings,
			templates,
			wallets,
			providerConfigured: provider.configured,
			providerSenderPhone: provider.configured ? env.OMNI_WHATSAPP_PHONE : null,
		};
	}

	async setAdminSettings(
		utilityPricePerMessagePaise: number,
		marketingPricePerMessagePaise: number,
		lowBalanceThresholdPaise: number,
	) {
		return client.whatsAppGlobalSettings.upsert({
			where: { id: "global" },
			create: {
				id: "global",
				utilityPricePerMessagePaise,
				marketingPricePerMessagePaise,
				lowBalanceThresholdPaise,
				pricePerMessagePaise: marketingPricePerMessagePaise,
			},
			update: {
				utilityPricePerMessagePaise,
				marketingPricePerMessagePaise,
				lowBalanceThresholdPaise,
				pricePerMessagePaise: marketingPricePerMessagePaise,
			},
		});
	}

	async creditWallet(gymId: string, amountPaise: number, note: string) {
		const gym = await client.gym.findFirst({
			where: { id: gymId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("Gym not found.", 404);
		}
		const wallet = await this.ensureWallet(gymId);
		const settings = await client.whatsAppGlobalSettings.findUnique({ where: { id: "global" } });
		return client.$transaction(async (tx) => {
			const rows = await tx.$queryRaw<{ balancePaise: number }[]>`
				SELECT "balancePaise" FROM "whatsapp_wallets" WHERE "id" = ${wallet.id} FOR UPDATE
			`;
			if (!rows[0]) {
				throw new AppError("Wallet could not be found.", 404);
			}
			const current = rows[0];
			const nextBalance = current.balancePaise + amountPaise;
			const updated = await tx.whatsAppWallet.update({
				where: { id: wallet.id },
				data: {
					balancePaise: { increment: amountPaise },
					...(nextBalance >
						(settings?.lowBalanceThresholdPaise ?? DEFAULT_LOW_BALANCE_THRESHOLD_PAISE) && {
						lowBalanceAlertSent: false,
					}),
				},
			});
			await tx.whatsAppWalletLedger.create({
				data: {
					walletId: wallet.id,
					kind: WhatsAppWalletTransactionKind.TOP_UP,
					amountPaise,
					balanceBefore: current.balancePaise,
					balanceAfter: nextBalance,
					note,
				},
			});
			return { gymId, balancePaise: updated.balancePaise };
		});
	}

	async grantFreeUtilityMessages(gymId: string, amount: number) {
		const gym = await client.gym.findFirst({
			where: { id: gymId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("Gym not found.", 404);
		}
		const wallet = await this.ensureWallet(gymId);
		const updated = await client.whatsAppWallet.update({
			where: { id: wallet.id },
			data: { utilityFreeGranted: { increment: amount } },
		});
		return {
			gymId,
			utilityFreeGranted: updated.utilityFreeGranted,
			utilityFreeAllowance: INCLUDED_FREE_UTILITY_MESSAGES + updated.utilityFreeGranted,
			utilityFreeMessagesUsed: updated.utilityFreeUsed,
			utilityFreeRemaining: freeUtilityMessagesRemaining(updated),
		};
	}

	private assertOwnerGym = async (gymId: string, ownerId: string) => {
		const gym = await client.gym.findFirst({
			where: { id: gymId, ownerId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("This gym is not available for your account.", 404);
		}
		return gym;
	};

	private ensureWallet = async (gymId: string) =>
		client.whatsAppWallet.upsert({
			where: { gymId },
			create: { gymId },
			update: {},
		});

	async getOverview(gymId: string, ownerId: string) {
		await this.assertOwnerGym(gymId, ownerId);
		const wallet = await this.ensureWallet(gymId);
		const settings = await client.whatsAppGlobalSettings.upsert({
			where: { id: "global" },
			create: { id: "global" },
			update: {},
		});
		const [templates, members, history] = await Promise.all([
			client.whatsAppTemplate.findMany({
				where: {
					isVisible: true,
					providerApproved: true,
					category: {
						in: [WhatsAppTemplateCategory.UTILITY, WhatsAppTemplateCategory.MARKETING],
					},
				},
				orderBy: [{ category: "asc" }, { name: "asc" }],
				select: {
					id: true,
					name: true,
					category: true,
					language: true,
					previewText: true,
					variableNames: true,
				},
			}),
			client.member.findMany({
				where: {
					gymId,
					isDeleted: false,
				},
				orderBy: [{ name: "asc" }, { id: "asc" }],
				take: WHATSAPP_MEMBER_PAGE_SIZE + 1,
				select: memberSelect,
			}),
			client.whatsAppMessage.findMany({
				where: { gymId },
				orderBy: { createdAt: "desc" },
				take: 20,
				include: messageInclude,
			}),
		]);

		return {
			enabled: wallet.enabled,
			balancePaise: wallet.balancePaise,
			freeUtilityMessagesUsed: wallet.utilityFreeUsed,
			freeUtilityMessagesRemaining: freeUtilityMessagesRemaining(wallet),
			pricePerMessagePaise: settings.marketingPricePerMessagePaise,
			utilityPricePerMessagePaise: settings.utilityPricePerMessagePaise,
			marketingPricePerMessagePaise: settings.marketingPricePerMessagePaise,
			lowBalanceThresholdPaise: settings.lowBalanceThresholdPaise,
			providerConfigured: provider.configured,
			templates: templates.map((template) => ({
				...template,
				variables: Array.isArray(template.variableNames) ? template.variableNames : [],
				variableNames: undefined,
			})),
			members: members.slice(0, WHATSAPP_MEMBER_PAGE_SIZE).map(serializeMember),
			hasMoreMembers: members.length > WHATSAPP_MEMBER_PAGE_SIZE,
			history: history.map(serializeMessage),
		};
	}

	async listMembers(gymId: string, ownerId: string, page: number, limit: number) {
		await this.assertOwnerGym(gymId, ownerId);
		const members = await client.member.findMany({
			where: { gymId, isDeleted: false },
			orderBy: [{ name: "asc" }, { id: "asc" }],
			skip: (page - 1) * limit,
			take: limit + 1,
			select: memberSelect,
		});
		return {
			members: members.slice(0, limit).map(serializeMember),
			hasMore: members.length > limit,
		};
	}

	async setEnabled(gymId: string, ownerId: string, enabled: boolean) {
		await this.assertOwnerGym(gymId, ownerId);
		await client.whatsAppWallet.upsert({
			where: { gymId },
			create: { gymId, enabled },
			update: { enabled },
		});
		return { enabled };
	}

	async setConsent(
		gymId: string,
		ownerId: string,
		memberId: string,
		input: { utilityOptIn: boolean; marketingOptIn: boolean },
	) {
		await this.assertOwnerGym(gymId, ownerId);
		const member = await client.member.findFirst({
			where: { id: memberId, gymId, isDeleted: false },
			select: { id: true },
		});
		if (!member) {
			throw new AppError("Member not found in this gym.", 404);
		}
		const current = await client.whatsAppConsent.findUnique({ where: { memberId } });
		const now = new Date();
		await client.whatsAppConsent.upsert({
			where: { memberId },
			create: {
				memberId,
				recordedBy: ownerId,
				...input,
				utilityOptedInAt: input.utilityOptIn ? now : null,
				marketingOptedInAt: input.marketingOptIn ? now : null,
				utilityOptedOutAt: input.utilityOptIn ? null : now,
				marketingOptedOutAt: input.marketingOptIn ? null : now,
			},
			update: {
				recordedBy: ownerId,
				...input,
				utilityOptedInAt: input.utilityOptIn
					? current?.utilityOptIn
						? current.utilityOptedInAt
						: now
					: null,
				utilityOptedOutAt: input.utilityOptIn ? null : now,
				marketingOptedInAt: input.marketingOptIn
					? current?.marketingOptIn
						? current.marketingOptedInAt
						: now
					: null,
				marketingOptedOutAt: input.marketingOptIn ? null : now,
			},
		});
		return { memberId, ...input };
	}

	async listHistory(gymId: string, ownerId: string, page: number, limit: number) {
		await this.assertOwnerGym(gymId, ownerId);
		const rows = await client.whatsAppMessage.findMany({
			where: { gymId },
			orderBy: { createdAt: "desc" },
			skip: (page - 1) * limit,
			take: limit,
			include: messageInclude,
		});
		return rows.map(serializeMessage);
	}

	async listWalletHistory(gymId: string, ownerId: string, page: number, limit: number) {
		await this.assertOwnerGym(gymId, ownerId);
		const wallet = await this.ensureWallet(gymId);
		const where = { walletId: wallet.id };
		const [transactions, total] = await Promise.all([
			client.whatsAppWalletLedger.findMany({
				where,
				orderBy: [{ createdAt: "desc" }, { id: "desc" }],
				skip: (page - 1) * limit,
				take: limit,
				select: {
					id: true,
					kind: true,
					amountPaise: true,
					balanceBefore: true,
					balanceAfter: true,
					note: true,
					createdAt: true,
				},
			}),
			client.whatsAppWalletLedger.count({ where }),
		]);
		return { transactions, page, limit, total, hasMore: page * limit < total };
	}

	async quoteBulk(gymId: string, ownerId: string, memberIds: string[], templateId: string) {
		await this.assertOwnerGym(gymId, ownerId);
		memberIds = normalizeMemberIds(memberIds);
		if (memberIds.length === 0 || memberIds.length > WHATSAPP_BULK_SEND_LIMIT) {
			throw new AppError("Select between 1 and 100 members per send.", 400);
		}
		const [wallet, template, settings, members] = await Promise.all([
			this.ensureWallet(gymId),
			client.whatsAppTemplate.findFirst({
				where: { id: templateId, isVisible: true, providerApproved: true },
			}),
			client.whatsAppGlobalSettings.findUnique({ where: { id: "global" } }),
			client.member.findMany({
				where: { id: { in: memberIds }, gymId, isDeleted: false },
				select: {
					id: true,
					phone: true,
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
		]);
		if (!wallet.enabled) {
			throw new AppError("Turn on WhatsApp messaging for this gym first.", 409);
		}
		if (!template) {
			throw new AppError("This message template is no longer available.", 409);
		}
		if (template.category === WhatsAppTemplateCategory.AUTHENTICATION) {
			throw new AppError("Authentication templates cannot be used for member messaging.", 409);
		}
		resolveTemplateVariableNames(
			template.externalTemplateKey,
			storedTemplateComponents(template.providerComponents),
			Array.isArray(template.variableNames) ? template.variableNames.map(String) : [],
		);
		if (members.length !== memberIds.length) {
			throw new AppError("One or more selected members are no longer available.", 404);
		}
		const isUtility = template.category === WhatsAppTemplateCategory.UTILITY;
		const optedOutMemberIds = members
			.filter((member) =>
				isUtility
					? member.whatsappConsent?.utilityOptedOutAt != null
					: member.whatsappConsent?.marketingOptedOutAt != null,
			)
			.map((member) => member.id);
		const consentRequiredMemberIds = members
			.filter((member) =>
				isUtility
					? !member.whatsappConsent?.utilityOptIn &&
						member.whatsappConsent?.utilityOptedOutAt == null
					: !member.whatsappConsent?.marketingOptIn &&
						member.whatsappConsent?.marketingOptedOutAt == null,
			)
			.map((member) => member.id);
		const invalidPhoneMemberIds = members
			.filter((member) => {
				try {
					normalizeIndianPhone(member.phone);
					return false;
				} catch (error) {
					if (error instanceof AppError) {
						return true;
					}
					throw error;
				}
			})
			.map((member) => member.id);
		const freeMessages = isUtility
			? Math.min(memberIds.length, freeUtilityMessagesRemaining(wallet))
			: 0;
		const paidMessages = memberIds.length - freeMessages;
		const pricePerMessagePaise = isUtility
			? (settings?.utilityPricePerMessagePaise ?? DEFAULT_UTILITY_PRICE_PAISE)
			: (settings?.marketingPricePerMessagePaise ?? DEFAULT_MARKETING_PRICE_PAISE);
		const estimatedCostPaise = paidMessages * pricePerMessagePaise;
		const maximumAffordableRecipients =
			freeMessages + Math.min(paidMessages, Math.floor(wallet.balancePaise / pricePerMessagePaise));
		const overBudgetRecipients = Math.max(0, memberIds.length - maximumAffordableRecipients);
		if (overBudgetRecipients > 0) {
			try {
				await this.notifyLowBalance(gymId, ownerId, wallet.id, wallet.balancePaise);
			} catch (error) {
				appLogger.error("WhatsApp low-balance notification failed", {
					gymId,
					error,
				});
			}
		}
		return {
			templateName: template.name,
			category: template.category,
			recipientCount: memberIds.length,
			freeMessages,
			paidMessages,
			pricePerMessagePaise,
			estimatedCostPaise,
			walletBalancePaise: wallet.balancePaise,
			maximumAffordableRecipients,
			overBudgetRecipients,
			consentRequiredMemberIds,
			optedOutMemberIds,
			invalidPhoneMemberIds,
			providerConfigured: provider.configured,
		};
	}

	async sendBulk(
		gymId: string,
		ownerId: string,
		memberIds: string[],
		templateId: string,
		idempotencyKey: string,
		attestConsent: boolean,
	) {
		memberIds = normalizeMemberIds(memberIds);
		const quote = await this.quoteBulk(gymId, ownerId, memberIds, templateId);
		if (!quote.providerConfigured) {
			throw new AppError(
				"WhatsApp sending is not set up yet. No message or charge was made. Please contact Synapse support.",
				503,
			);
		}
		if (quote.optedOutMemberIds.length > 0) {
			throw new AppError(
				`${quote.optedOutMemberIds.length} selected member(s) have opted out. Remove them to continue.`,
				409,
			);
		}
		if (quote.invalidPhoneMemberIds.length > 0) {
			throw new AppError(
				`${quote.invalidPhoneMemberIds.length} selected member(s) need a valid Indian mobile number.`,
				400,
			);
		}
		if (quote.estimatedCostPaise === null) {
			throw new AppError("Paid WhatsApp messaging is not priced yet. Please contact Synapse.", 409);
		}
		if (quote.estimatedCostPaise > quote.walletBalancePaise) {
			throw new AppError(
				`This selection costs ₹${(quote.estimatedCostPaise / 100).toFixed(2)}, but your balance is ₹${(quote.walletBalancePaise / 100).toFixed(2)}. Remove ${quote.overBudgetRecipients} member(s) or top up.`,
				402,
			);
		}
		if (quote.consentRequiredMemberIds.length > 0 && !attestConsent) {
			throw new AppError(
				"Confirm that the selected members agreed to receive this type of WhatsApp message before sending.",
				409,
			);
		}
		if (attestConsent && quote.consentRequiredMemberIds.length > 0) {
			const now = new Date();
			await client.$transaction(async (tx) => {
				for (const memberId of quote.consentRequiredMemberIds) {
					const current = await tx.whatsAppConsent.findUnique({ where: { memberId } });
					const isUtility = quote.category === WhatsAppTemplateCategory.UTILITY;
					await tx.whatsAppConsent.upsert({
						where: { memberId },
						create: {
							memberId,
							utilityOptIn: isUtility,
							marketingOptIn: !isUtility,
							utilityOptedInAt: isUtility ? now : null,
							marketingOptedInAt: isUtility ? null : now,
							recordedBy: ownerId,
						},
						update: {
							...(isUtility
								? {
										utilityOptIn: true,
										utilityOptedInAt: current?.utilityOptIn ? current.utilityOptedInAt : now,
									}
								: {
										marketingOptIn: true,
										marketingOptedInAt: current?.marketingOptIn ? current.marketingOptedInAt : now,
									}),
							recordedBy: ownerId,
						},
					});
				}
			});
		}
		const messages = [];
		let stoppedReason: string | null = null;
		for (const memberId of memberIds) {
			try {
				const message = await this.sendMessage(
					gymId,
					ownerId,
					memberId,
					templateId,
					`${idempotencyKey}:${memberId}`,
				);
				messages.push(message);
				if (
					message.failureCode === "OMNI_RATE_LIMITED" ||
					message.status === WhatsAppMessageStatus.UNKNOWN
				) {
					stoppedReason =
						message.failureMessage ??
						"Sending paused because the provider could not confirm the next message.";
					break;
				}
			} catch (error) {
				if (!(error instanceof AppError)) {
					throw error;
				}
				stoppedReason = error.message;
				break;
			}
		}
		return {
			messages,
			requestedCount: memberIds.length,
			attemptedCount: messages.length,
			failedCount: messages.filter(
				(message) =>
					message.status === WhatsAppMessageStatus.FAILED ||
					message.status === WhatsAppMessageStatus.CANCELLED,
			).length,
			notAttemptedCount: memberIds.length - messages.length,
			stoppedReason,
		};
	}

	async sendMessage(
		gymId: string,
		ownerId: string,
		recipientId: string,
		templateId: string,
		idempotencyKey: string,
		recipientType: "member" | "enquiry" = "member",
	) {
		await this.assertOwnerGym(gymId, ownerId);
		const previousAttempt = await client.whatsAppMessage.findUnique({
			where: { gymId_idempotencyKey: { gymId, idempotencyKey } },
			include: messageInclude,
		});
		if (previousAttempt) {
			return serializeMessage(previousAttempt);
		}
		const [wallet, member, enquiry, template, settings, gym] = await Promise.all([
			this.ensureWallet(gymId),
			recipientType === "member"
				? client.member.findFirst({
						where: { id: recipientId, gymId, isDeleted: false },
						select: {
							id: true,
							name: true,
							phone: true,
							membershipCode: true,
							dateOfBirth: true,
							currentMembership: { select: { endDate: true } },
							whatsappConsent: true,
						},
					})
				: Promise.resolve(null),
			recipientType === "enquiry"
				? client.gymEnquiry.findFirst({
						where: { id: recipientId, gymId },
						select: {
							id: true,
							name: true,
							whatsappNumber: true,
							remarks: true,
							whatsappOptIn: true,
						},
					})
				: Promise.resolve(null),
			client.whatsAppTemplate.findFirst({
				where: { id: templateId, isVisible: true, providerApproved: true },
			}),
			client.whatsAppGlobalSettings.findUnique({ where: { id: "global" } }),
			client.gym.findUnique({ where: { id: gymId }, select: { name: true } }),
		]);
		if (!wallet.enabled) {
			throw new AppError("Turn on WhatsApp messaging for this gym first.", 409);
		}
		if (!member) {
			if (!enquiry) {
				throw new AppError(
					recipientType === "member"
						? "Member not found in this gym."
						: "Enquiry not found in this gym.",
					404,
				);
			}
		}
		if (!template) {
			throw new AppError("This message template is no longer available.", 409);
		}
		if (recipientType === "enquiry" && !template.name.trim().toLowerCase().startsWith("enquiry_")) {
			throw new AppError("Choose an approved enquiry_* template for this message.", 409);
		}
		if (!gym) {
			throw new AppError("This gym is no longer available.", 404);
		}
		if (template.category === WhatsAppTemplateCategory.AUTHENTICATION) {
			throw new AppError("Authentication templates cannot be used for member messaging.", 409);
		}
		if (member) {
			const optedOut =
				template.category === WhatsAppTemplateCategory.UTILITY
					? member.whatsappConsent?.utilityOptedOutAt != null
					: member.whatsappConsent?.marketingOptedOutAt != null;
			if (optedOut) {
				throw new AppError("This member has opted out of this type of WhatsApp message.", 409);
			}
			const allowed =
				template.category === WhatsAppTemplateCategory.UTILITY
					? member.whatsappConsent?.utilityOptIn
					: member.whatsappConsent?.marketingOptIn;
			if (!allowed) {
				throw new AppError(
					template.category === WhatsAppTemplateCategory.UTILITY
						? "This member has not agreed to receive WhatsApp updates. Record their permission first."
						: "This member has not agreed to receive WhatsApp offers. Record their permission first.",
					409,
				);
			}
		} else if (!enquiry?.whatsappOptIn) {
			throw new AppError("Record the enquiry's WhatsApp follow-up consent before messaging.", 409);
		}
		const components = storedTemplateComponents(template.providerComponents);
		const configuredVariableNames = Array.isArray(template.variableNames)
			? template.variableNames.map(String)
			: [];
		const variableNames = resolveTemplateVariableNames(
			template.externalTemplateKey,
			components,
			configuredVariableNames,
		);
		const recipientName = member?.name ?? enquiry!.name;
		const recipientPhone = member?.phone ?? enquiry!.whatsappNumber;
		const enquiryRemarks = enquiry?.remarks ?? "";
		const values: Record<string, string> = {
			name: recipientName,
			member_name: recipientName,
			gym_name: gym.name,
			expiry_date:
				member?.currentMembership?.endDate?.toLocaleDateString("en-IN", {
					day: "2-digit",
					month: "short",
					year: "numeric",
					timeZone: "Asia/Kolkata",
				}) ?? "",
			membership_code: member ? String(member.membershipCode) : "",
			member_code: member ? String(member.membershipCode) : "",
			birthday_date:
				member?.dateOfBirth?.toLocaleDateString("en-IN", {
					day: "numeric",
					month: "long",
					timeZone: "Asia/Kolkata",
				}) ?? "",
			birth_date:
				member?.dateOfBirth?.toLocaleDateString("en-IN", {
					day: "numeric",
					month: "long",
					timeZone: "Asia/Kolkata",
				}) ?? "",
			enquiry_name: enquiry?.name ?? "",
			lead_name: enquiry?.name ?? "",
			enquiry_remarks: enquiryRemarks,
			remarks: enquiryRemarks,
			whatsapp_number: enquiry?.whatsappNumber ?? "",
		};
		const parameters: string[] = [];
		for (const name of variableNames) {
			const value = values[name];
			if (value === undefined) {
				throw new AppError(
					`Template "${template.name}" has an unsupported variable mapping: ${name}.`,
					409,
					{ code: "WHATSAPP_TEMPLATE_VARIABLE_MAPPING_INVALID" },
				);
			}
			parameters.push(value);
		}
		const phone = normalizeIndianPhone(recipientPhone);
		const price =
			template.category === WhatsAppTemplateCategory.UTILITY
				? (settings?.utilityPricePerMessagePaise ?? DEFAULT_UTILITY_PRICE_PAISE)
				: (settings?.marketingPricePerMessagePaise ?? DEFAULT_MARKETING_PRICE_PAISE);
		if (!provider.configured) {
			const failed = await client.whatsAppMessage.create({
				data: {
					gymId,
					walletId: wallet.id,
					memberId: member?.id ?? null,
					memberIdSnapshot: member?.id ?? `enquiry:${enquiry!.id}`,
					templateId,
					templateKeySnapshot: template.externalTemplateKey,
					idempotencyKey,
					recipientName,
					recipientPhone: `+${phone}`,
					category: template.category,
					provider: provider.name,
					status: WhatsAppMessageStatus.FAILED,
					failureReason:
						"WhatsApp sending is not set up yet. No message or charge was made. Please contact Synapse support.",
					failureCode: "PROVIDER_NOT_CONFIGURED",
					balanceBefore: wallet.balancePaise,
					balanceAfter: wallet.balancePaise,
				},
				include: messageInclude,
			});
			return serializeMessage(failed);
		}
		const messageId = randomUUID();
		let reservation: {
			before: number;
			after: number;
			chargePaise: number;
			isFree: boolean;
		};
		try {
			reservation = await client.$transaction(async (tx) => {
				const rows = await tx.$queryRaw<
					{
						balancePaise: number;
						utilityFreeUsed: number;
						utilityFreeReserved: number;
						utilityFreeGranted: number;
					}[]
				>`
						SELECT "balancePaise", "utilityFreeUsed", "utilityFreeReserved", "utilityFreeGranted"
						FROM "whatsapp_wallets"
						WHERE "id" = ${wallet.id}
						FOR UPDATE
					`;
				const current = rows[0];
				if (!current) {
					throw new AppError("Your WhatsApp wallet could not be found.", 404);
				}
				const isFree =
					template.category === WhatsAppTemplateCategory.UTILITY &&
					current.utilityFreeUsed + current.utilityFreeReserved <
						INCLUDED_FREE_UTILITY_MESSAGES + current.utilityFreeGranted;
				if (!isFree && price <= 0) {
					throw new AppError(
						"Paid WhatsApp messaging is not available yet. No message was sent.",
						409,
					);
				}
				if (!isFree && current.balancePaise < price) {
					throw new AppError(
						"Your WhatsApp balance is too low. Contact Synapse to top up and try again.",
						402,
					);
				}
				const before = current.balancePaise;
				const chargePaise = isFree ? 0 : price;
				const after = before - chargePaise;
				if (isFree) {
					await tx.whatsAppWallet.update({
						where: { id: wallet.id },
						data: { utilityFreeReserved: { increment: 1 } },
					});
				} else {
					await tx.whatsAppWallet.update({
						where: { id: wallet.id },
						data: { balancePaise: after },
					});
					await tx.whatsAppWalletLedger.create({
						data: {
							walletId: wallet.id,
							kind: WhatsAppWalletTransactionKind.MESSAGE_CHARGE,
							amountPaise: -price,
							balanceBefore: before,
							balanceAfter: after,
							reference: messageId,
							note: `WhatsApp ${template.category.toLowerCase()} message`,
						},
					});
				}
				await tx.whatsAppMessage.create({
					data: {
						id: messageId,
						gymId,
						walletId: wallet.id,
						memberId: member?.id ?? null,
						memberIdSnapshot: member?.id ?? `enquiry:${enquiry!.id}`,
						templateId,
						templateKeySnapshot: template.externalTemplateKey,
						idempotencyKey,
						recipientName,
						recipientPhone: `+${phone}`,
						category: template.category,
						provider: provider.name,
						status: WhatsAppMessageStatus.PENDING,
						isFree,
						freeQuotaFinalized: false,
						chargePaise,
						balanceBefore: before,
						balanceAfter: after,
					},
				});
				return { before, after, chargePaise, isFree };
			});
		} catch (error) {
			if (error instanceof AppError) {
				throw error;
			}
			if ((error as { code?: string }).code === "P2002") {
				const existing = await client.whatsAppMessage.findUnique({
					where: { gymId_idempotencyKey: { gymId, idempotencyKey } },
					include: messageInclude,
				});
				if (existing) {
					return serializeMessage(existing);
				}
			}
			throw error;
		}

		let providerResult: { messageId: string };
		try {
			providerResult = await provider.sendTemplate({
				to: `+${phone}`,
				templateKey: template.externalTemplateKey,
				language: template.language,
				parameters,
				idempotencyKey: omniIdempotencyKey(gymId, idempotencyKey),
				internalMessageId: messageId,
			});
		} catch (error) {
			const failure = friendlyProviderFailure(error);
			const outcomeUnknown =
				error instanceof AppError && error.errorCode === "OMNI_OUTCOME_UNKNOWN";
			if (outcomeUnknown) {
				appLogger.warn("Omni WhatsApp message outcome is unknown", {
					gymId,
					messageId,
					code: failure.code,
				});
				const unknown = await client.$transaction(async (tx) => {
					await settleFreeUtilityReservation(tx, messageId, wallet.id, true);
					return tx.whatsAppMessage.update({
						where: { id: messageId },
						data: {
							status: WhatsAppMessageStatus.UNKNOWN,
							failureReason: failure.message,
							failureCode: failure.code,
						},
						include: messageInclude,
					});
				});
				if (
					reservation.after <=
					(settings?.lowBalanceThresholdPaise ?? DEFAULT_LOW_BALANCE_THRESHOLD_PAISE)
				) {
					try {
						await this.notifyLowBalance(gymId, ownerId, wallet.id, reservation.after);
					} catch (notificationError) {
						appLogger.error("WhatsApp low-balance notification failed", {
							gymId,
							error: notificationError,
						});
					}
				}
				return serializeMessage(unknown);
			}
			let balanceAfterFailure = reservation.after;
			appLogger.error("WhatsApp message provider failed", {
				gymId,
				messageId,
				code: failure.code,
				requestId: error instanceof AppError ? error.requestId : undefined,
			});
			await client.$transaction(async (tx) => {
				if (reservation.isFree) {
					await settleFreeUtilityReservation(tx, messageId, wallet.id, false);
				}
				if (reservation.chargePaise > 0) {
					const rows = await tx.$queryRaw<{ balancePaise: number }[]>`
						SELECT "balancePaise" FROM "whatsapp_wallets"
						WHERE "id" = ${wallet.id}
						FOR UPDATE
					`;
					const current = rows[0];
					if (!current) {
						throw new AppError("Your WhatsApp wallet could not be found.", 404);
					}
					const beforeRefund = current.balancePaise;
					const afterRefund = beforeRefund + reservation.chargePaise;
					balanceAfterFailure = afterRefund;
					await tx.whatsAppWallet.update({
						where: { id: wallet.id },
						data: { balancePaise: { increment: reservation.chargePaise } },
					});
					await tx.whatsAppWalletLedger.create({
						data: {
							walletId: wallet.id,
							kind: WhatsAppWalletTransactionKind.MESSAGE_REFUND,
							amountPaise: reservation.chargePaise,
							balanceBefore: beforeRefund,
							balanceAfter: afterRefund,
							reference: messageId,
							note: "Message failed; charge returned",
						},
					});
				}
				await tx.whatsAppMessage.update({
					where: { id: messageId },
					data: {
						status: WhatsAppMessageStatus.FAILED,
						failureReason: failure.message,
						failureCode: failure.code,
						refundedPaise: reservation.chargePaise,
						balanceAfter: balanceAfterFailure,
					},
				});
			});
			return serializeMessage(
				await client.whatsAppMessage.findUniqueOrThrow({
					where: { id: messageId },
					include: messageInclude,
				}),
			);
		}
		const completed = await client.$transaction(async (tx) => {
			await settleFreeUtilityReservation(tx, messageId, wallet.id, true);
			const current = await tx.whatsAppMessage.findUniqueOrThrow({
				where: { id: messageId },
				select: { providerStatusAt: true },
			});
			return tx.whatsAppMessage.update({
				where: { id: messageId },
				data: {
					providerMessageId: providerResult.messageId,
					...(!current.providerStatusAt && {
						status: WhatsAppMessageStatus.QUEUED,
					}),
				},
				include: messageInclude,
			});
		});
		if (
			reservation.after <=
			(settings?.lowBalanceThresholdPaise ?? DEFAULT_LOW_BALANCE_THRESHOLD_PAISE)
		) {
			try {
				await this.notifyLowBalance(gymId, ownerId, wallet.id, reservation.after);
			} catch (notificationError) {
				appLogger.error("WhatsApp low-balance notification failed", {
					gymId,
					error: notificationError,
				});
			}
		}
		return serializeMessage(completed);
	}

	async notifyLowBalance(gymId: string, ownerId: string, walletId: string, balancePaise: number) {
		const claimed = await client.whatsAppWallet.updateMany({
			where: { id: walletId, lowBalanceAlertSent: false },
			data: { lowBalanceAlertSent: true },
		});
		if (claimed.count !== 1) {
			return;
		}
		const tokens = await client.deviceToken.findMany({
			where: { userId: ownerId },
			select: { token: true },
		});
		const result = await fcmService.sendToTokens({
			tokens: tokens.map(({ token }) => token),
			title: "WhatsApp balance is low",
			body: `Your gym WhatsApp balance is ₹${(balancePaise / 100).toFixed(2)}. Contact Synapse to top up.`,
			data: { type: "whatsapp_low_balance", gymId },
		});
		if (result.sent === 0) {
			await client.whatsAppWallet.update({
				where: { id: walletId },
				data: { lowBalanceAlertSent: false },
			});
		}
	}
}
