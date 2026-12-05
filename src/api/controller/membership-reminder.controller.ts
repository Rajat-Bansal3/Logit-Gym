import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../../shared/errors/app-errors";
import { MembershipReminderService } from "../services/membership-reminder.service";

const service = new MembershipReminderService();
const pageSchema = z.object({
	page: z.coerce.number().int().min(1).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(50),
	status: z.enum(["ALL", "EXPIRING", "EXPIRED"]).default("ALL"),
});
const saveSchema = z.object({
	enabled: z.boolean(),
	sendTime: z.string().regex(/^([01]\d|2[0-3]):(?:00|30)$/),
	steps: z
		.array(
			z.object({
				daysOffset: z.number().int().min(-365).max(365),
				templateId: z.string().min(1),
			}),
		)
		.max(10),
});

function ownerContext(req: Request) {
	if (req.user?.role !== "OWNER") {
		throw new AppError("Owner authentication required", 401);
	}
	return { gymId: String(req.params.gymId), ownerId: req.user.id };
}

export class MembershipReminderController {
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
		const input = pageSchema.parse(req.query);
		res.json({
			success: true,
			data: await service.listMembers(gymId, ownerId, input.status, input.page, input.limit),
		});
	};
}

export const membershipReminderController = new MembershipReminderController();
