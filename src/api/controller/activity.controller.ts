import type { NextFunction, Request, Response } from "express";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import { activityQuerySchema } from "../../shared/types/staff.types";
import { ActivityService } from "../services/activity.service";

export class ActivityController {
	private readonly service = new ActivityService();

	list = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const gymId = req.params.gymId;
			if (!gymId || Array.isArray(gymId)) {
				throw new AuthError(AuthErrorCode.BAD_REQUEST, "gymId is required.");
			}
			const query = activityQuerySchema.parse(req.query);
			const data = await this.service.list(gymId, query);
			res.status(200).json({ success: true, data });
		} catch (error) {
			next(error);
		}
	};
}
