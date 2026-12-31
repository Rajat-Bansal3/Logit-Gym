import type { NextFunction, Request, Response } from "express";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import {
	workoutAssignmentSchema,
	workoutDateRangeSchema,
	workoutRoutineSchema,
	workoutScheduleSchema,
	workoutSessionSchema,
} from "../../shared/types/workout.types";
import { WorkoutService } from "../services/workout.service";

export class WorkoutController {
	private readonly service = new WorkoutService();

	getCatalogConfig = (_req: Request, res: Response, next: NextFunction) => {
		try {
			res.status(200).json({ success: true, data: this.service.getCatalogConfig() });
		} catch (error) {
			next(error);
		}
	};

	private gymRequest(req: Request) {
		const user = req.user;
		const gymId = req.params.gymId;
		if (!user || !gymId || Array.isArray(gymId)) {
			throw new AuthError(AuthErrorCode.UNAUTHORIZED);
		}
		return { user, gymId };
	}

	listTemplates = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { user, gymId } = this.gymRequest(req);
			res.status(200).json({ success: true, data: await this.service.listTemplates(gymId, user) });
		} catch (error) {
			next(error);
		}
	};

	listAssignableMembers = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { user, gymId } = this.gymRequest(req);
			const search = req.query.search;
			if (Array.isArray(search) || (search !== undefined && typeof search !== "string")) {
				throw new AuthError(AuthErrorCode.BAD_REQUEST, "Invalid member search.");
			}
			if (typeof search === "string" && search.length > 100) {
				throw new AuthError(AuthErrorCode.BAD_REQUEST, "Member search is too long.");
			}
			res.status(200).json({
				success: true,
				data: await this.service.listAssignableMembers(gymId, user, search),
			});
		} catch (error) {
			next(error);
		}
	};

	createTemplate = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { user, gymId } = this.gymRequest(req);
			const input = workoutRoutineSchema.parse(req.body);
			res.status(201).json({
				success: true,
				data: await this.service.createTemplate(gymId, input, user),
			});
		} catch (error) {
			next(error);
		}
	};

	updateTemplate = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { user, gymId } = this.gymRequest(req);
			const templateId = req.params.templateId;
			if (!templateId || Array.isArray(templateId)) throw new AuthError(AuthErrorCode.BAD_REQUEST);
			const input = workoutRoutineSchema.parse(req.body);
			res.status(200).json({
				success: true,
				data: await this.service.updateTemplate(gymId, templateId, input, user),
			});
		} catch (error) {
			next(error);
		}
	};

	assignTemplate = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { user, gymId } = this.gymRequest(req);
			const templateId = req.params.templateId;
			if (!templateId || Array.isArray(templateId)) throw new AuthError(AuthErrorCode.BAD_REQUEST);
			const { memberIds } = workoutAssignmentSchema.parse(req.body);
			res.status(201).json({
				success: true,
				data: await this.service.assignTemplate(gymId, templateId, memberIds, user),
			});
		} catch (error) {
			next(error);
		}
	};

	listAssignments = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { user, gymId } = this.gymRequest(req);
			res.status(200).json({
				success: true,
				data: await this.service.listAssignments(gymId, user),
			});
		} catch (error) {
			next(error);
		}
	};

	listGymWorkoutProgress = async (req: Request, res: Response, next: NextFunction) => {
		try {
			const { user, gymId } = this.gymRequest(req);
			const { from, to } = workoutDateRangeSchema.parse({
				from: req.query.from,
				to: req.query.to,
			});
			res.status(200).json({
				success: true,
				data: await this.service.listGymWorkoutProgress(gymId, user, from, to),
			});
		} catch (error) {
			next(error);
		}
	};

	listMemberWorkouts = async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!req.user) throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			res.status(200).json({
				success: true,
				data: await this.service.listMemberWorkouts(req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	listMemberSchedule = async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!req.user) throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			res.status(200).json({
				success: true,
				data: await this.service.getMemberSchedule(req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	saveMemberSchedule = async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!req.user) throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			const input = workoutScheduleSchema.parse(req.body);
			res.status(200).json({
				success: true,
				data: await this.service.saveMemberSchedule(input, req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	listMemberWorkoutSessions = async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!req.user) throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			const { from, to } = workoutDateRangeSchema.parse({
				from: req.query.from,
				to: req.query.to,
			});
			res.status(200).json({
				success: true,
				data: await this.service.listMemberWorkoutSessions(req.user, from, to),
			});
		} catch (error) {
			next(error);
		}
	};

	listMemberWorkoutRecords = async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!req.user) {
				throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			}
			res.status(200).json({
				success: true,
				data: await this.service.listMemberWorkoutRecords(req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	completeMemberWorkout = async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!req.user) throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			const workoutId = req.params.workoutId;
			if (!workoutId || Array.isArray(workoutId)) throw new AuthError(AuthErrorCode.BAD_REQUEST);
			const input = workoutSessionSchema.parse(req.body);
			res.status(201).json({
				success: true,
				data: await this.service.completeMemberWorkout(workoutId, input, req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	createMemberWorkout = async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!req.user) throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			const input = workoutRoutineSchema.parse(req.body);
			res.status(201).json({
				success: true,
				data: await this.service.createMemberWorkout(input, req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	updateMemberWorkout = async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!req.user) throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			const workoutId = req.params.workoutId;
			if (!workoutId || Array.isArray(workoutId)) throw new AuthError(AuthErrorCode.BAD_REQUEST);
			const input = workoutRoutineSchema.parse(req.body);
			res.status(200).json({
				success: true,
				data: await this.service.updateMemberWorkout(workoutId, input, req.user),
			});
		} catch (error) {
			next(error);
		}
	};

	deleteMemberWorkout = async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!req.user) throw new AuthError(AuthErrorCode.UNAUTHORIZED);
			const workoutId = req.params.workoutId;
			if (!workoutId || Array.isArray(workoutId)) throw new AuthError(AuthErrorCode.BAD_REQUEST);
			await this.service.deleteMemberWorkout(workoutId, req.user);
			res.status(200).json({ success: true, data: { id: workoutId } });
		} catch (error) {
			next(error);
		}
	};
}
