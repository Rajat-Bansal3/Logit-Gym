import type { NextFunction, Request, Response } from "express";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import { createStaffSchema, updateStaffSchema } from "../../shared/types/staff.types";
import { StaffService } from "../services/staff.service";

export class StaffController {
	private readonly service = new StaffService();

	private params(req: Request) {
		const { gymId, staffId } = req.params;
		if (!gymId || Array.isArray(gymId)) {
			throw new AuthError(AuthErrorCode.BAD_REQUEST, "gymId is required.");
		}
		return { gymId, staffId: typeof staffId === "string" ? staffId : undefined };
	}

	list = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { gymId } = this.params(req);
			if (!req.user) {
				throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			}
			res.status(200).json({ success: true, data: await this.service.list(gymId, req.user) });
		} catch (error) {
			next(error);
		}
	};

	create = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { gymId } = this.params(req);
			if (!req.user) {
				throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			}
			const data = createStaffSchema.parse(req.body);
			res.status(201).json({
				success: true,
				data: await this.service.create(gymId, data, req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	resetCredentials = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { gymId, staffId } = this.params(req);
			if (!staffId || !req.user) {
				throw new AuthError(AuthErrorCode.BAD_REQUEST);
			}
			res.status(200).json({
				success: true,
				data: await this.service.resetCredentials(gymId, staffId, req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	update = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { gymId, staffId } = this.params(req);
			if (!staffId || !req.user) {
				throw new AuthError(AuthErrorCode.BAD_REQUEST);
			}
			const data = updateStaffSchema.parse(req.body);
			res.status(200).json({
				success: true,
				data: await this.service.update(gymId, staffId, data, req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	deactivate = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { gymId, staffId } = this.params(req);
			if (!staffId || !req.user) {
				throw new AuthError(AuthErrorCode.BAD_REQUEST);
			}
			const data = await this.service.deactivate(gymId, staffId, req.user);
			res.status(200).json({ success: true, data });
		} catch (error) {
			next(error);
		}
	};
}
