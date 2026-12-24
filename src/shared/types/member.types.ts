import { z } from "zod";
import { MemberStatus } from "../../generated/enums";

const multipartBoolean = z.preprocess((value) => {
	if (value === "true") {
		return true;
	}
	if (value === "false") {
		return false;
	}
	return value;
}, z.boolean());

const multipartStringArray = z.preprocess((value) => {
	if (typeof value !== "string") {
		return value;
	}

	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}, z.array(z.string()));

export const days = [
	"sunday",
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
] as const;
export const onboardMemberSchema = z
	.object({
	name: z.string().min(1),
	dateOfBirth: z.coerce.date().optional(),
	address: z.string().optional(),
	phone: z.string().min(1),
	email: z.string().optional(),
	gender: z.string().min(1),
	emergencyContact: z.string().optional(),

	membershipCode: z.coerce.number().optional(),

	weight: z.coerce.number().positive().optional(),
	height: z.coerce.number().positive().optional(),

	// Optional when re-adding a previously deleted member who still has an
	// active membership; required for fresh onboarding (enforced in the service).
	membershipStartDate: z.coerce.date().optional(),
	packageId: z.string().optional(),
	isMachine: multipartBoolean.default(false),
	serialNumbers: multipartStringArray.optional(),
	cardNumber: z.string().optional(),
	IsBioPasswordUpload: multipartBoolean.optional(),
	IsCardUpload: multipartBoolean.optional(),
	IsFaceUpload: multipartBoolean.optional(),
	IsFPUpload: multipartBoolean.optional(),
	})
	.superRefine((data, ctx) => {
	if (data.isMachine && !data.serialNumbers?.length) {
		ctx.addIssue({
			code: "custom",
			path: ["serialNumbers"],
			message: "At least one machine serial number is required when isMachine is true",
		});
	}
});
export const memberToMachineSchema = z.object({
	memberId: z.string(),
	membershipCode: z.number(),
	name: z.string(),
	serialNumbers: z.array(z.string()),
});

const daysEnum = z.enum([
	"sunday",
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
]);

export const updateMemberSchema = z.object({
	name: z.string().min(1).optional(),
	address: z.string().optional(),
	phone: z.string().min(1).optional(),
	email: z.string().email().nullable().optional(),
	gender: z.string().min(1).optional(),
	emergencyContact: z.string().nullable().optional(),
	avatarUrl: z.string().nullable().optional(),
	weight: z.coerce.number().positive().nullable().optional(),
	height: z.coerce.number().positive().nullable().optional(),
	status: z.enum(MemberStatus).optional(),
	dateOfBirth: z.coerce.date().optional(),
});
export const deleteMemberSchema = z.object({
	serialNumbers: z.array(z.string()).optional(),
	isMachine: z.boolean(),
});

export const restrictEntrySchema = z.object({
	block: z.boolean(),
});

export const pauseMembershipSchema = z.object({
	days: z.coerce.number().int().min(1).max(365),
});

export const listMembersQuerySchema = z.object({
	status: z.enum(MemberStatus).optional(),
	serialNumber: z.string().min(1).max(100).optional(),
	isMachine: z.coerce.boolean().default(false),
	search: z.string().optional(),
	page: z.coerce.number().min(1).default(1),
	limit: z.coerce.number().min(1).max(100).default(20),
	category: z.enum(["active", "expiring", "deleted", "expired", "no-machine"]).default("active"),
});

export const markAttendanceSchema = z.object({
	gym_hash: z.string().min(1).trim(),
	day: daysEnum,
});
export const gymMarkAttendanceSchema = z.object({ day: daysEnum });

export const reportQuerySchema = z.object({
	from: z.coerce.date().optional(),
	to: z.coerce.date().optional(),
});
export const machineFetchedMembers = z.array(z.number());

// "EmployeeCode": "01",
// "FPCount": "1",
// "Privilege": "USER"
export type OnboardMember = z.infer<typeof onboardMemberSchema>;
export type MemberToMachine = z.infer<typeof memberToMachineSchema>;
export type UpdateMember = z.infer<typeof updateMemberSchema>;
export type RestrictEntry = z.infer<typeof restrictEntrySchema>;
export type PauseMembership = z.infer<typeof pauseMembershipSchema>;
export type ListMembersQuery = z.infer<typeof listMembersQuerySchema>;
export type MarkAttendance = z.infer<typeof markAttendanceSchema>;
export type GymMarkAttendance = z.infer<typeof gymMarkAttendanceSchema>;
export type ReportQuery = z.infer<typeof reportQuerySchema>;
export type daysEnumType = z.infer<typeof daysEnum>;
