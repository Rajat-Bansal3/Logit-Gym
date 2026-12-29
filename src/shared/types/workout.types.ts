import { z } from "zod";

const itemSchema = z
	.object({
		exerciseId: z.string().trim().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
		exerciseName: z.string().trim().min(1).max(160),
		sets: z.number().int().min(1).max(20),
		repsMin: z.number().int().min(1).max(100),
		repsMax: z.number().int().min(1).max(100).nullable().optional(),
		restSeconds: z.number().int().min(0).max(900).nullable().optional(),
		notes: z.string().trim().max(500).nullable().optional(),
	})
	.superRefine((item, context) => {
		if (item.repsMax != null && item.repsMax < item.repsMin) {
			context.addIssue({
				code: "custom",
				path: ["repsMax"],
				message: "Maximum reps must be at least minimum reps.",
			});
		}
	});

export const workoutRoutineSchema = z.object({
	name: z.string().trim().min(1).max(100),
	description: z.string().trim().max(600).nullable().optional(),
	items: z.array(itemSchema).min(1).max(50),
});

export const workoutAssignmentSchema = z.object({
	memberIds: z.array(z.string().trim().min(1).max(100)).min(1).max(50).refine(
		(ids) => new Set(ids).size === ids.length,
		"Each member can only be selected once.",
	),
});

const workoutDateKeySchema = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date.")
	.refine((value) => {
		const parsed = new Date(`${value}T00:00:00.000Z`);
		return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
	}, "Enter a valid calendar date.");

export const workoutScheduleSchema = z.object({
	days: z.array(z.object({
		dayOfWeek: z.number().int().min(1).max(7),
		workoutId: z.string().trim().min(1).max(100),
	})).max(7).refine(
		(days) => new Set(days.map((day) => day.dayOfWeek)).size === days.length,
		"Each weekday can only have one scheduled workout.",
	),
});

export const workoutSessionSchema = z.object({
	clientRequestId: z.string().uuid(),
	sessionDate: workoutDateKeySchema,
	timeZone: z.string().trim().min(1).max(64),
	durationMinutes: z.number().int().min(1).max(600).nullable().optional(),
	items: z.array(z.object({
		position: z.number().int().min(0).max(49),
		exerciseId: z.string().trim().min(1).max(120),
		completed: z.boolean(),
		setsDone: z.number().int().min(0).max(20),
		repsPerSet: z.number().int().min(1).max(100).nullable().optional(),
		loadKg: z.number().finite().min(0.1).max(1000).nullable().optional(),
	})).min(1).max(50).refine(
		(items) => new Set(items.map((item) => item.position)).size === items.length,
		"Each exercise position can only be logged once.",
	).superRefine((items, context) => {
		items.forEach((item, index) => {
			if (item.completed && item.setsDone === 0) {
				context.addIssue({
					code: "custom",
					path: [index, "setsDone"],
					message: "Completed exercises need at least one completed set.",
				});
			}
			if (!item.completed && item.setsDone !== 0) {
				context.addIssue({
					code: "custom",
					path: [index, "setsDone"],
					message: "Uncompleted exercises cannot have completed sets.",
				});
			}
		});
	}),
});

export const workoutDateRangeSchema = z.object({
	from: workoutDateKeySchema,
	to: workoutDateKeySchema,
}).superRefine(({ from, to }, context) => {
	const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
	if (days < 0) {
		context.addIssue({
			code: "custom",
			path: ["to"],
			message: "The end date must be on or after the start date.",
		});
	}
	if (days > 366) {
		context.addIssue({
			code: "custom",
			path: ["to"],
			message: "Workout history can be requested for at most 367 days at a time.",
		});
	}
});

export type WorkoutRoutineInput = z.infer<typeof workoutRoutineSchema>;
export type WorkoutAssignmentInput = z.infer<typeof workoutAssignmentSchema>;
export type WorkoutScheduleInput = z.infer<typeof workoutScheduleSchema>;
export type WorkoutSessionInput = z.infer<typeof workoutSessionSchema>;
