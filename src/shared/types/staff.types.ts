import { z } from "zod";

export const STAFF_FEATURES = [
	"members",
	"attendance",
	"finance",
	"inventory",
	"enquiries",
	"activity",
	"workouts",
] as const;
export type StaffFeature = (typeof STAFF_FEATURES)[number];

export const staffPermissionsSchema = z
	.object({
		members: z.object({ read: z.boolean(), write: z.boolean() }),
		attendance: z.object({ read: z.boolean(), write: z.boolean() }),
		finance: z.object({ read: z.boolean(), write: z.boolean() }),
		inventory: z.object({ read: z.boolean(), write: z.boolean() }),
		enquiries: z.object({ read: z.boolean(), write: z.boolean() }),
		activity: z.object({ read: z.boolean(), write: z.boolean() }),
		workouts: z.object({ read: z.boolean(), write: z.boolean() }),
	})
	.strict();

const permissionUpdateSchema = z.object({
	read: z.boolean().optional(),
	write: z.boolean().optional(),
});

export const staffPermissionsUpdateSchema = z
	.object({
		members: permissionUpdateSchema.optional(),
		attendance: permissionUpdateSchema.optional(),
		finance: permissionUpdateSchema.optional(),
		inventory: permissionUpdateSchema.optional(),
		enquiries: permissionUpdateSchema.optional(),
		activity: permissionUpdateSchema.optional(),
		workouts: permissionUpdateSchema.optional(),
	})
	.strict();

const staffPhoneSchema = z
	.string()
	.trim()
	.min(7)
	.max(24)
	.transform((value) => {
		const digits = value.replace(/\D/g, "");
		if (value.startsWith("+")) {
			return `+${digits}`;
		}
		if (digits.length === 10) {
			return `+91${digits}`;
		}
		if (digits.length === 12 && digits.startsWith("91")) {
			return `+${digits}`;
		}
		return value;
	})
	.refine((value) => /^\+[1-9]\d{7,14}$/.test(value), {
		message: "Enter a valid phone number in international format or a 10-digit Indian number.",
	});

export const createStaffSchema = z.object({
	username: z
		.string()
		.trim()
		.toLowerCase()
		.min(3)
		.max(64)
		.regex(/^[a-z0-9._-]+$/),
	email: z.email().trim().toLowerCase().optional(),
	phone: staffPhoneSchema,
	fullName: z.string().trim().min(1).max(120),
	designation: z.string().trim().min(1).max(80),
	salaryAmount: z.number().finite().min(0).max(99_999_999.99).optional(),
	dateJoined: z.iso.date().optional(),
	permissions: staffPermissionsUpdateSchema.optional(),
});
export type CreateStaffInput = z.infer<typeof createStaffSchema>;

export const updateStaffSchema = z
	.object({
		username: createStaffSchema.shape.username.optional(),
		email: z.union([z.email().trim().toLowerCase(), z.null()]).optional(),
		phone: z.union([staffPhoneSchema, z.null()]).optional(),
		fullName: z.string().trim().min(1).max(120).optional(),
		designation: z.string().trim().min(1).max(80).optional(),
		salaryAmount: z.union([z.number().finite().min(0).max(99_999_999.99), z.null()]).optional(),
		dateJoined: z.union([z.iso.date(), z.null()]).optional(),
		isActive: z.boolean().optional(),
		permissions: staffPermissionsUpdateSchema.optional(),
	})
	.refine((value) => Object.keys(value).length > 0, {
		message: "At least one field must be provided",
	});
export type UpdateStaffInput = z.infer<typeof updateStaffSchema>;

export const activityQuerySchema = z.object({
	date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
	timezone: z.string().min(1).max(100),
	page: z.coerce.number().int().min(1).default(1),
	limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

export const staffChangePasswordSchema = z.object({
	oldPassword: z.string().min(1),
	newPassword: z.string().min(8).max(255),
});
