import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../../shared/errors/app-errors";
import { AbsentMemberReminderService } from "../services/absent-member-reminder.service";

const service = new AbsentMemberReminderService();
const pageSchema = z.object({
	page: z.coerce.number().int().min(1).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(50),
});
const saveSchema = z.object({
	enabled: z.boolean(),
	sendTime: z.string().regex(/^([01]\d|2[0-3]):(?:00|30)$/),
	templateId: z.string().min(1).nullable(),
});

function ownerContext(req: Request) {
	if (req.user?.role !== "OWNER") {
		throw new AppError("Owner authentication required", 401);
	}
	return { gymId: String(req.params.gymId), ownerId: req.user.id };
}

export class AbsentMemberReminderController {
	getAutomation = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		res.json({ success: true, data: await service.getAutomation(gymId, ownerId) });
	};

	saveAutomation = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const input = saveSchema.parse(req.body);
		res.json({
			success: true,
			data: await service.saveAutomation(gymId, ownerId, input),
		});
	};

	getMembers = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const { page, limit } = pageSchema.parse(req.query);
		res.json({
			success: true,
			data: await service.listMembers(gymId, ownerId, page, limit),
		});
	};
}

export const absentMemberReminderController = new AbsentMemberReminderController();
