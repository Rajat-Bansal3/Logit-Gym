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

export type WorkoutRoutineInput = z.infer<typeof workoutRoutineSchema>;
export type WorkoutAssignmentInput = z.infer<typeof workoutAssignmentSchema>;
