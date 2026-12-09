import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../../shared/errors/app-errors";
import { EnquiryService } from "../services/enquiry.service";
import { WhatsAppService } from "../services/whatsapp.service";

const enquiryService = new EnquiryService();
const whatsAppService = new WhatsAppService();
const createSchema = z.object({
	name: z.string().trim().min(1).max(120),
	whatsappNumber: z.string().trim().min(1).max(32),
	remarks: z.string().trim().max(1000).nullable().optional(),
	whatsappOptIn: z.boolean().default(false),
});
const sendSchema = z.object({ templateId: z.string().min(1) });
const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

function ownerContext(req: Request) {
	if (req.user?.role !== "OWNER") {
		throw new AppError("Owner authentication required", 401);
	}
	return { gymId: String(req.params.gymId), ownerId: req.user.id };
}

export class EnquiryController {
	getMonth = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const month = monthSchema.parse(
			typeof req.query.month === "string"
				? req.query.month
				: new Intl.DateTimeFormat("en-CA", {
						timeZone: "Asia/Kolkata",
						year: "numeric",
						month: "2-digit",
					}).format(new Date()),
		);
		res.json({
			success: true,
			data: { enquiries: await enquiryService.listMonth(gymId, ownerId, month), month },
		});
	};

	create = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const input = createSchema.parse(req.body);
		res.status(201).json({
			success: true,
			data: await enquiryService.create(gymId, ownerId, {
				...input,
				remarks: input.remarks ?? null,
			}),
		});
	};

	sendMessage = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const input = sendSchema.parse(req.body);
		const idempotencyKey =
			req.header("Idempotency-Key") || `${req.params.enquiryId}:${input.templateId}:${Date.now()}`;
		res.status(201).json({
			success: true,
			data: await whatsAppService.sendMessage(
				gymId,
				ownerId,
				String(req.params.enquiryId),
				input.templateId,
				idempotencyKey,
				"enquiry",
			),
		});
	};
}

export const enquiryController = new EnquiryController();
