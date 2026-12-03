import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../../shared/errors/app-errors";
import { BirthdayService } from "../services/birthday.service";

const service = new BirthdayService();
const monthSchema = z.object({
	month: z.coerce.number().int().min(1).max(12),
});
const automationSchema = z.object({
	enabled: z.boolean(),
	sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
	templateId: z.string().min(1).nullable(),
});

function ownerContext(req: Request) {
	if (req.user?.role !== "OWNER") {
		throw new AppError("Owner authentication required", 401);
	}
	return {
		gymId: String(req.params.gymId),
		ownerId: req.user.id,
	};
}

export class BirthdayController {
	getMonth = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const { month } = monthSchema.parse(req.query);
		res.json({
			success: true,
			data: { members: await service.listMonth(gymId, ownerId, month) },
		});
	};

	getAutomation = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		res.json({
			success: true,
			data: await service.getAutomation(gymId, ownerId),
		});
	};

	saveAutomation = async (req: Request, res: Response) => {
		const { gymId, ownerId } = ownerContext(req);
		const input = automationSchema.parse(req.body);
		res.json({
			success: true,
			data: await service.saveAutomation(gymId, ownerId, input),
		});
	};
}

export const birthdayController = new BirthdayController();
