import z from "zod";
import { BillingCycle, BioPref } from "../../generated/enums";

const parseJson = <T extends z.ZodTypeAny>(schema: T) =>
	z.preprocess((val) => {
		if (typeof val === "string") {
			try {
				return JSON.parse(val);
			} catch {
				return val;
			}
		}
		return val;
	}, schema);
export const createGymSchema = z.object({
	name: z.string().min(1),
	address: z.string().min(1),
	startingMembershipCode: z.coerce.number().optional(),
	profile: parseJson(
		z.object({
			timing: z.string(),
			openDays: z.preprocess((val) => {
				if (typeof val === "string") {
					return [val];
				}
				return val;
			}, z.array(z.string())),
			instagram: z.string().optional(),
			genderAllowed: z.string(),
			ownerName: z.string(),
			ownerContact: z.string(),
			fitnessProfession: z.string().optional(),
			amenities: z.preprocess((val) => {
				if (typeof val === "string") {
					return [val];
				}
				return val;
			}, z.array(z.string()).optional()),
			referralOffer: z.string().optional(),
		}),
	),
	settings: parseJson(
		z.object({
			biometricCodePreference: z.enum(BioPref).default("AUTO"),
		}),
	),
});

export const updateGymSchema = z.object({
	name: z.string().min(1).optional(),

	address: z.string().min(1).optional(),

	profile: parseJson(
		z
			.object({
				timing: z.string().optional(),

				openDays: z.array(z.string()).optional(),

				instagram: z.string().optional(),

				genderAllowed: z.string().optional(),

				ownerName: z.string().optional(),

				ownerContact: z.string().optional(),

				fitnessProfession: z.string().optional(),

				amenities: z.array(z.string()).optional(),

				images: z.array(z.string()).optional(),

				referralOffer: z.string().optional(),
			})
			.optional(),
	),
});

export const addMachineSchema = z.object({
	serialNumber: z.string().min(1).max(100),
	machineName: z.string().min(1).max(100),
});
export const machineAddonPaymentLinkSchema = z.object({
	serialNumber: z.string().min(1).max(100).optional(),
});
export const deviceCommandsQuerySchema = z.object({
	serialNumber: z.string().min(1).max(100),
	fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "fromDate must be yyyy-MM-dd"),
	toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "toDate must be yyyy-MM-dd"),
});
export const getPresignedUrlsSchema = z.object({
	id: z.string(),
	mimeType: z.string(),
});
export const createSubscriptionSchema = z.object({
	planId: z.string(),
	// status: z.enum(SubscriptionStatus),
	// currentPeriodStart: z.coerce.date(),
	// currentPeriodEnd: z.coerce.date(),
	// trialEndsAt: z.coerce.date(),
	// gracePeriodEnd: z.coerce.date(),
	// cancelAtPeriodEnd: z.boolean().default(false),
});
export const syncDataSchema = z.object({
	gymId: z.string(),
	date: z.string(),
	serialNumber: z.array(z.string()).min(1),
});
export const bulkAddSchema = z.object({
	method: z.enum(["machineSync", "excel"]),
	serialNumber: z.string().optional(),
});
export const bulkMember = z.object({
	EmployeeCode: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
	EmployeeName: z.string().trim().min(1, "EmployeeName is required"),
	Gender: z.string().optional(),
	PhoneNumber: z.number().optional(),
	EmergencyContact: z.number().optional(),
	Email: z.email().optional(),
	DOB: z.coerce.date().optional(),
	Weight: z.number().optional(),
	Height: z.number().optional(),
	MachineID: z.preprocess(
		(value) => (typeof value === "number" ? String(value) : value),
		z.string().trim().optional(),
	),
});
export type bulkMemberType = z.infer<typeof bulkMember>;
export const bulkMembersSchema = z.array(bulkMember);
export type bulkMembersType = z.infer<typeof bulkMembersSchema>;
export const createPlanSchema = z.object({
	apiKey: z.string().min(10).max(20),
	plan_name: z.string(),
	billing_cycle: z.enum(BillingCycle),
	planAmount: z.number(),
	interval: z.number(),
});
export const createMembershipPackageSchema = z.object({
	name: z.string(),
	amount: z.coerce.number().min(1),
	entries: z.coerce.number().optional(),
	days: z.coerce.number().optional(),
});
export const updateMembershipPackageSchema = z.object({
	planId: z.string(),
	name: z.string().optional(),
	amount: z.coerce.number().optional(),
	entries: z.coerce.number().optional(),
	days: z.coerce.number().optional(),
	isActive: z.coerce.boolean().optional(),
});
export type createMembershipPackageInput = z.infer<typeof createMembershipPackageSchema>;
export type updateMembershipPackageInput = z.infer<typeof updateMembershipPackageSchema>;
export type CreatePlanInput = z.infer<typeof createPlanSchema>;
export type CreatePlanRepoInput = CreatePlanInput & { rzp_planID: string };

export type ValidMember = {
	membershipCode: number;
	rowNumber: number;
	data: bulkMemberType;
};
export type UpdateGym = z.infer<typeof updateGymSchema>;
export type CreateGym = z.infer<typeof createGymSchema>;
export type AddMachine = z.infer<typeof addMachineSchema>;
export type CreateSubscription = z.infer<typeof createSubscriptionSchema>;
export type SyncData = z.infer<typeof syncDataSchema>;
export type DeviceCommandsQuery = z.infer<typeof deviceCommandsQuerySchema>;
export type bulkAdd = z.infer<typeof bulkAddSchema>;
export type bulkAddMembers = z.infer<typeof bulkMembersSchema>;
