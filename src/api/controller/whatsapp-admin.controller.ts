import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { WhatsAppTemplateCategory } from "../../generated/enums";
import { WhatsAppService } from "../services/whatsapp.service";

const service = new WhatsAppService();
const settingsSchema = z.object({
	utilityPricePerMessagePaise: z.number().int().positive(),
	marketingPricePerMessagePaise: z.number().int().positive(),
	lowBalanceThresholdPaise: z.number().int().nonnegative(),
});
const createTemplateSchema = z.object({
	category: z.nativeEnum(WhatsAppTemplateCategory),
	name: z
		.string()
		.trim()
		.regex(/^[a-z0-9_]+$/)
		.max(200),
	language: z.string().trim().min(2).max(20),
	components: z.array(z.record(z.string(), z.unknown())).min(1).max(10),
	previewText: z.string().trim().max(1000).optional(),
	variableNames: z.array(z.string().trim().min(1).max(50)).max(20),
});
const updateTemplateSchema = z
	.object({
		category: z.nativeEnum(WhatsAppTemplateCategory).optional(),
		components: z.array(z.record(z.string(), z.unknown())).min(1).max(10).optional(),
		previewText: z.string().trim().max(1000).optional(),
		variableNames: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
		isVisible: z.boolean().optional(),
	})
	.refine((value) => Object.keys(value).length > 0, "Provide at least one template update.");
const creditSchema = z.object({
	amountPaise: z.number().int().positive(),
	note: z.string().trim().min(2).max(300),
});
const freeMessageGrantSchema = z.object({
	amount: z.number().int().positive().max(10_000),
});

export class WhatsAppAdminController {
	getData = async (_req: Request, res: Response) => {
		res.json({ success: true, data: await service.getAdminData() });
	};

	setSettings = async (req: Request, res: Response) => {
		const input = settingsSchema.parse(req.body);
		res.json({
			success: true,
			data: await service.setAdminSettings(
				input.utilityPricePerMessagePaise,
				input.marketingPricePerMessagePaise,
				input.lowBalanceThresholdPaise,
			),
		});
	};

	listProviderTemplates = async (_req: Request, res: Response) => {
		res.json({ success: true, data: await service.listOmniTemplates() });
	};

	syncTemplates = async (_req: Request, res: Response) => {
		res.json({ success: true, data: await service.syncOmniTemplates() });
	};

	createTemplate = async (req: Request, res: Response) => {
		const input = createTemplateSchema.parse(req.body);
		const idempotencyKey = req.header("Idempotency-Key") || randomUUID();
		const { previewText, ...templateInput } = input;
		res.status(201).json({
			success: true,
			data: await service.createOmniTemplate({
				...templateInput,
				...(previewText !== undefined && { previewText }),
				idempotencyKey,
			}),
		});
	};

	updateTemplate = async (req: Request, res: Response) => {
		const input = updateTemplateSchema.parse(req.body);
		res.json({
			success: true,
			data: await service.updateAdminTemplate(String(req.params.templateId), {
				...(input.isVisible !== undefined && { isVisible: input.isVisible }),
				...(input.variableNames !== undefined && { variableNames: input.variableNames }),
				...(input.category !== undefined && { category: input.category }),
				...(input.components !== undefined && { components: input.components }),
				...(input.previewText !== undefined && { previewText: input.previewText }),
			}),
		});
	};

	deleteTemplate = async (req: Request, res: Response) => {
		await service.deleteAdminTemplate(String(req.params.templateId));
		res.status(204).end();
	};

	creditWallet = async (req: Request, res: Response) => {
		const gymId = String(req.params.gymId);
		const input = creditSchema.parse(req.body);
		res.status(201).json({
			success: true,
			data: await service.creditWallet(gymId, input.amountPaise, input.note),
		});
	};

	grantFreeMessages = async (req: Request, res: Response) => {
		const gymId = String(req.params.gymId);
		const input = freeMessageGrantSchema.parse(req.body);
		res.json({
			success: true,
			data: await service.grantFreeUtilityMessages(gymId, input.amount),
		});
	};
}

export const whatsAppAdminController = new WhatsAppAdminController();
