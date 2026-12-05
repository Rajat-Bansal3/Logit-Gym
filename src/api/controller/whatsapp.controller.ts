import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { WebhookVerificationError } from "standardwebhooks";
import { z } from "zod";
import { AppError } from "../../shared/errors/app-errors";
import { WhatsAppService } from "../services/whatsapp.service";

const service = new WhatsAppService();
const settingsSchema = z.object({ enabled: z.boolean() });
const consentSchema = z.object({
	utilityOptIn: z.boolean(),
	marketingOptIn: z.boolean(),
});
const sendSchema = z.object({
	memberId: z.string().min(1),
	templateId: z.string().min(1),
});
const bulkSendSchema = z.object({
	memberIds: z.array(z.string().min(1)).min(1).max(100),
	templateId: z.string().min(1),
	attestConsent: z.boolean().default(false),
});
const bulkQuoteSchema = bulkSendSchema.omit({ attestConsent: true });
const pageSchema = z.object({
	page: z.coerce.number().int().min(1).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(20),
});

function ownerContext(req: Request) {
	if (req.user?.role !== "OWNER") {
		throw new AppError("Owner authentication required", 401);
	}
	const gymId = String(req.params.gymId);
	return { gymId, ownerId: req.user.id };
}

export class WhatsAppController {
	handleOmniWebhook = async (req: Request, res: Response) => {
		if (!Buffer.isBuffer(req.body)) {
			throw new AppError("Omni webhook body must be raw JSON.", 400, {
				code: "INVALID_OMNI_WEBHOOK",
			});
		}
		const headers = {
			"webhook-id": req.header("webhook-id") ?? "",
			"webhook-timestamp": req.header("webhook-timestamp") ?? "",
			"webhook-signature": req.header("webhook-signature") ?? "",
		};
		let event: ReturnType<typeof service.verifyOmniWebhook>;
		try {
			event = service.verifyOmniWebhook(req.body, headers);
		} catch (error) {
			if (error instanceof WebhookVerificationError) {
				res.status(401).json({ status: "error", code: "INVALID_OMNI_SIGNATURE" });
				return;
			}
			throw error;
		}
		await service.handleOmniWebhook(event);
		res.status(204).end();
	};

	getOverview = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		res.json({ success: true, data: await service.getOverview(gymId, ownerId) });
	};

	getMembers = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const { page, limit } = pageSchema.parse(req.query);
		res.json({
			success: true,
			data: await service.listMembers(gymId, ownerId, page, limit),
		});
	};

	setEnabled = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const input = settingsSchema.parse(req.body);
		res.json({ success: true, data: await service.setEnabled(gymId, ownerId, input.enabled) });
	};

	setConsent = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const input = consentSchema.parse(req.body);
		res.json({
			success: true,
			data: await service.setConsent(gymId, ownerId, String(req.params.memberId), input),
		});
	};

	sendMessage = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const input = sendSchema.parse(req.body);
		const key =
			req.header("Idempotency-Key") || `${input.memberId}:${input.templateId}:${Date.now()}`;
		res.status(201).json({
			success: true,
			data: await service.sendMessage(gymId, ownerId, input.memberId, input.templateId, key),
		});
	};

	quoteBulk = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const input = bulkQuoteSchema.parse(req.body);
		res.json({
			success: true,
			data: await service.quoteBulk(gymId, ownerId, input.memberIds, input.templateId),
		});
	};

	sendBulk = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const input = bulkSendSchema.parse(req.body);
		const key = req.header("Idempotency-Key") || randomUUID();
		res.status(201).json({
			success: true,
			data: await service.sendBulk(
				gymId,
				ownerId,
				input.memberIds,
				input.templateId,
				key,
				input.attestConsent,
			),
		});
	};

	getHistory = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const { page, limit } = pageSchema.parse(req.query);
		res.json({
			success: true,
			data: await service.listHistory(gymId, ownerId, page, limit),
		});
	};

	getWalletHistory = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const { page, limit } = pageSchema.parse(req.query);
		res.json({
			success: true,
			data: await service.listWalletHistory(gymId, ownerId, page, limit),
		});
	};
}

export const whatsAppController = new WhatsAppController();
