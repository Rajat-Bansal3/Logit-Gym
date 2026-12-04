import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import axios, { type AxiosError, type AxiosInstance } from "axios";
import { Webhook } from "standardwebhooks";
import { env } from "../../env";
import { AppError } from "../../shared/errors/app-errors";
import { appLogger } from "../../shared/utils/logger";
import { client } from "../../shared/utils/prisma";

const OMNI_API_URL = "https://omni-api.webenor.net/v1";
const DEFAULT_WEBHOOK_URL = "https://api.gosynapse.in/api/v1/webhooks/omni";
const WEBHOOK_EVENTS = [
	"message.sent",
	"message.delivered",
	"message.read",
	"message.failed",
	"message.unknown",
	"message.cancelled",
	"template.status_updated",
];
const MAX_SEND_ATTEMPTS = 3;

export type OmniTemplateSend = {
	to: string;
	templateKey: string;
	language: string;
	parameters: string[];
	idempotencyKey: string;
	internalMessageId: string;
};

export type OmniWebhookEvent = {
	id: string;
	type: string;
	timestamp: string;
	data: unknown;
};

export type OmniWhatsAppTemplate = {
	id: string;
	configId: string;
	name: string;
	language: string;
	category: "UTILITY" | "MARKETING" | "AUTHENTICATION";
	status: "APPROVED" | "PENDING" | "REJECTED" | string;
	components: Array<Record<string, unknown>>;
	rejectionReason?: string;
};

export type OmniTemplateCreateRequest = {
	name: string;
	language: string;
	category: "UTILITY" | "MARKETING" | "AUTHENTICATION";
	components: Array<Record<string, unknown>>;
};

type OmniNumber = {
	id: string;
	displayPhone: string;
	isDefault?: boolean;
	status?: string;
};

function phoneDigits(value: string): string {
	return value.replace(/\D/g, "");
}

function encryptionKey(): Buffer {
	return createHash("sha256").update(env.JWT_ACCESS_SECRET).digest();
}

function encryptSecret(secret: string): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
	const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
	return [
		iv.toString("base64"),
		cipher.getAuthTag().toString("base64"),
		encrypted.toString("base64"),
	].join(".");
}

function decryptSecret(value: string): string {
	const [iv, tag, encrypted] = value.split(".");
	if (!iv || !tag || !encrypted) {
		throw new Error("Stored Omni webhook secret is malformed.");
	}
	const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64"));
	decipher.setAuthTag(Buffer.from(tag, "base64"));
	return Buffer.concat([
		decipher.update(Buffer.from(encrypted, "base64")),
		decipher.final(),
	]).toString("utf8");
}

function retryAfterMs(value: unknown, fallbackMs: number): number {
	if (typeof value !== "string" || value.trim() === "") {
		return fallbackMs;
	}
	const seconds = Number(value);
	if (Number.isFinite(seconds)) {
		return Math.max(0, seconds * 1000);
	}
	const timestamp = Date.parse(value);
	return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : fallbackMs;
}

function isAxiosError(error: unknown): error is AxiosError<{
	error?: string;
	code?: string;
	request_id?: string;
}> {
	return axios.isAxiosError(error);
}

export class OmniWhatsAppService {
	readonly name = "WEBENOR_OMNI";
	private cachedSender: { id: string; expiresAt: number } | null = null;
	private cachedWebhookSecret: string | null = null;
	private readonly webhookUrl = env.OMNI_WEBHOOK_URL ?? DEFAULT_WEBHOOK_URL;

	get configured(): boolean {
		return Boolean(env.OMNI_API_KEY);
	}

	private api(): AxiosInstance {
		if (!env.OMNI_API_KEY) {
			throw new AppError("Omni WhatsApp is not configured on the server.", 503, {
				code: "OMNI_NOT_CONFIGURED",
			});
		}
		return axios.create({
			baseURL: OMNI_API_URL,
			timeout: 15_000,
			headers: { Authorization: `Bearer ${env.OMNI_API_KEY}` },
		});
	}

	private async getSenderId(): Promise<string> {
		if (this.cachedSender && this.cachedSender.expiresAt > Date.now()) {
			return this.cachedSender.id;
		}
		try {
			const response = await this.api().get<{
				defaultConfigId?: string;
				numbers?: OmniNumber[];
			} | null>("/whatsapp/config");
			const numbers = response.data?.numbers ?? [];
			const expectedPhone = phoneDigits(env.OMNI_WHATSAPP_PHONE);
			const selected = numbers.find((number) => phoneDigits(number.displayPhone) === expectedPhone);
			const status = selected?.status?.toLowerCase();
			if (!selected || (status && !["active", "connected"].includes(status))) {
				throw new AppError(
					`The configured Omni WhatsApp sender ${env.OMNI_WHATSAPP_PHONE} is not connected and active.`,
					503,
					{ code: "WHATSAPP_SENDER_NOT_READY" },
				);
			}
			this.cachedSender = { id: selected.id, expiresAt: Date.now() + 5 * 60_000 };
			return selected.id;
		} catch (error) {
			if (error instanceof AppError) {
				throw error;
			}
			const providerError = this.asProviderError(error);
			throw new AppError(providerError.message, 503, {
				cause: error,
				code: "OMNI_CONFIG_UNAVAILABLE",
				...(providerError.requestId && { requestId: providerError.requestId }),
			});
		}
	}

	async listTemplates(): Promise<OmniWhatsAppTemplate[]> {
		const configId = await this.getSenderId();
		try {
			const response = await this.api().get<OmniWhatsAppTemplate[]>("/whatsapp/templates", {
				params: { configId, limit: 500 },
			});
			if (!Array.isArray(response.data)) {
				throw new AppError("Omni returned an invalid WhatsApp template list.", 502, {
					code: "OMNI_INVALID_TEMPLATE_RESPONSE",
				});
			}
			return response.data;
		} catch (error) {
			if (error instanceof AppError) {
				throw error;
			}
			throw this.asProviderError(error);
		}
	}

	async syncTemplates(): Promise<{
		synced: number;
		total: number;
		configId: string;
		templates: OmniWhatsAppTemplate[];
	}> {
		const configId = await this.getSenderId();
		try {
			await this.api().post("/whatsapp/templates/sync", {}, { params: { configId } });
			const templates = await this.listTemplates();
			return { synced: templates.length, total: templates.length, configId, templates };
		} catch (error) {
			if (error instanceof AppError) {
				throw error;
			}
			throw this.asProviderError(error);
		}
	}

	async createTemplate(
		input: OmniTemplateCreateRequest,
		idempotencyKey: string = randomUUID(),
	): Promise<{ id: string; templateId?: string; status?: string; configId: string }> {
		const configId = await this.getSenderId();
		try {
			const response = await this.api().post<{
				id?: string;
				templateId?: string;
				status?: string;
			}>("/whatsapp/templates/create", input, {
				params: { configId },
				headers: { "Idempotency-Key": idempotencyKey },
			});
			if (!response.data.id) {
				throw new AppError("Omni did not return the created template id.", 502, {
					code: "OMNI_INVALID_TEMPLATE_RESPONSE",
				});
			}
			return {
				id: response.data.id,
				configId,
				...(response.data.templateId && { templateId: response.data.templateId }),
				...(response.data.status && { status: response.data.status }),
			};
		} catch (error) {
			if (error instanceof AppError) {
				throw error;
			}
			throw this.asProviderError(error);
		}
	}

	async updateTemplate(
		templateId: string,
		input: Partial<Pick<OmniTemplateCreateRequest, "category" | "components">>,
	): Promise<void> {
		try {
			await this.api().patch(`/whatsapp/templates/${encodeURIComponent(templateId)}`, input, {
				params: { configId: await this.getSenderId() },
			});
		} catch (error) {
			throw this.asProviderError(error);
		}
	}

	async deleteTemplate(templateId: string): Promise<void> {
		try {
			await this.api().delete(`/whatsapp/templates/${encodeURIComponent(templateId)}`, {
				params: { configId: await this.getSenderId() },
			});
		} catch (error) {
			throw this.asProviderError(error);
		}
	}

	async sendTemplate(input: OmniTemplateSend): Promise<{ messageId: string }> {
		await this.getSenderId();
		const from = `+${phoneDigits(env.OMNI_WHATSAPP_PHONE)}`;
		const body = {
			channel: "whatsapp",
			type: "template",
			to: input.to,
			from,
			template: {
				name: input.templateKey,
				language: input.language,
				...(input.parameters.length > 0 && {
					components: [
						{
							type: "body",
							parameters: input.parameters.map((text) => ({ type: "text", text })),
						},
					],
				}),
			},
			metadata: { synapse_message_id: input.internalMessageId },
		};
		if (env.OMNI_LOG_REQUEST_BODY) {
			appLogger.warn("Temporary Omni WhatsApp request-body logging is enabled", {
				endpoint: `${OMNI_API_URL}/messages`,
				parameters: input.parameters.map((text, index) => ({
					position: index + 1,
					text,
				})),
				body,
			});
		}
		let idempotencyKey = input.idempotencyKey;

		for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
			try {
				const response = await this.api().post<{ id?: string; messageId?: string }>(
					"/messages",
					body,
					{ headers: { "Idempotency-Key": idempotencyKey } },
				);
				const messageId = response.data.id ?? response.data.messageId;
				if (response.status !== 202 || !messageId) {
					throw new AppError(
						"Omni accepted an unexpected response. Delivery is uncertain; this message will not be resent automatically.",
						503,
						{ code: "OMNI_OUTCOME_UNKNOWN" },
					);
				}
				return { messageId };
			} catch (error) {
				if (error instanceof AppError) {
					throw error;
				}
				const providerError = this.asProviderError(error);
				const axiosError = isAxiosError(error) ? error : null;
				const status = axiosError?.response?.status;
				const providerCode = axiosError?.response?.data?.code;
				const retryDelay = retryAfterMs(
					axiosError?.response?.headers["retry-after"],
					500 * 2 ** (attempt - 1),
				);

				if (status === 429 && attempt < MAX_SEND_ATTEMPTS) {
					await new Promise((resolve) => setTimeout(resolve, retryDelay));
					idempotencyKey = `${input.idempotencyKey}:rate-limit-${attempt}`;
					continue;
				}
				if (
					(status === 409 && providerCode === "IDEMPOTENCY_IN_FLIGHT") ||
					(status !== undefined && status >= 500) ||
					!axiosError?.response
				) {
					if (attempt < MAX_SEND_ATTEMPTS) {
						await new Promise((resolve) =>
							setTimeout(resolve, status === 409 ? retryDelay : Math.min(retryDelay, 5_000)),
						);
						continue;
					}
					throw new AppError(
						"Omni did not confirm the message outcome. It remains charged and will not be resent automatically; check its status before taking action.",
						503,
						{
							cause: error,
							code: "OMNI_OUTCOME_UNKNOWN",
							...(providerError.requestId && { requestId: providerError.requestId }),
						},
					);
				}
				throw providerError;
			}
		}
		throw new AppError("Omni message request could not be completed.", 503, {
			code: "OMNI_OUTCOME_UNKNOWN",
		});
	}

	async ensureWebhook(): Promise<void> {
		if (!this.configured) {
			return;
		}
		const stored = await client.whatsAppProviderWebhookConfig.findUnique({
			where: { id: "omni" },
		});
		if (stored) {
			this.cachedWebhookSecret = decryptSecret(stored.encryptedSecret);
			return;
		}

		const response = await this.api().post<{
			id: string;
			secret: string;
		}>("/webhooks", {
			url: this.webhookUrl,
			description: "Synapse WhatsApp delivery status",
			events: WEBHOOK_EVENTS,
			channels: ["whatsapp"],
		});
		if (!response.data.id || !response.data.secret) {
			throw new Error("Omni did not return the webhook id and signing secret.");
		}
		const encryptedSecret = encryptSecret(response.data.secret);
		try {
			await client.whatsAppProviderWebhookConfig.create({
				data: {
					id: "omni",
					endpointId: response.data.id,
					encryptedSecret,
				},
			});
			this.cachedWebhookSecret = response.data.secret;
		} catch (error) {
			const raced = await client.whatsAppProviderWebhookConfig.findUnique({
				where: { id: "omni" },
			});
			if (!raced) {
				throw error;
			}
			this.cachedWebhookSecret = decryptSecret(raced.encryptedSecret);
		}
		appLogger.info("Omni WhatsApp delivery webhook is configured", {
			endpointId: response.data.id,
			url: this.webhookUrl,
		});
	}

	verifyWebhook(payload: Buffer, headers: Record<string, string>): OmniWebhookEvent {
		if (!this.cachedWebhookSecret) {
			throw new AppError("Omni webhook verification is not ready.", 503, {
				code: "OMNI_WEBHOOK_NOT_READY",
			});
		}
		const verified = new Webhook(this.cachedWebhookSecret).verify(payload, headers);
		if (!verified || typeof verified !== "object") {
			throw new AppError("Invalid Omni webhook payload.", 400, {
				code: "INVALID_OMNI_WEBHOOK",
			});
		}
		return verified as OmniWebhookEvent;
	}

	private asProviderError(error: unknown): AppError {
		if (!isAxiosError(error)) {
			return new AppError("Omni request failed before the outcome could be confirmed.", 503, {
				cause: error,
				code: "OMNI_OUTCOME_UNKNOWN",
			});
		}
		const response = error.response;
		const message = response?.data?.error ?? "Omni could not queue this WhatsApp message.";
		const code =
			response?.status === 429
				? "OMNI_RATE_LIMITED"
				: (response?.data?.code ?? "OMNI_REQUEST_FAILED");
		const requestId = response?.data?.request_id ?? response?.headers["x-request-id"]?.toString();
		if (requestId) {
			appLogger.warn("Omni WhatsApp request refused", {
				code,
				requestId,
				status: response?.status,
			});
		}
		return new AppError(
			requestId ? `${message} (Omni request ${requestId})` : message,
			response?.status && response.status >= 400 && response.status < 600 ? response.status : 503,
			{ cause: error, code, ...(requestId && { requestId }) },
		);
	}
}

export const omniWhatsAppService = new OmniWhatsAppService();
