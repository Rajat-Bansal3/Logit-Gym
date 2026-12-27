import { z } from "zod";
import { client } from "../../shared/utils/prisma";

export const ASSISTANT_READ_INTENTS = [
	"MEMBER_SEARCH",
	"EXPIRING_MEMBERS",
	"EXPIRED_MEMBERS",
	"DELETED_MEMBERS",
	"ATTENDANCE_SUMMARY",
	"FINANCE_SUMMARY",
	"GYM_PROFILE",
	"STAFF_LIST",
	"STAFF_ACTIVITY",
] as const;

const assistantReadIntentSchema = z.enum(ASSISTANT_READ_INTENTS);

export const updateAssistantPolicySchema = z.object({
	enabled: z.boolean(),
	minimumConfidence: z.number().min(0.7).max(0.99),
	enabledIntents: z
		.array(assistantReadIntentSchema)
		.max(ASSISTANT_READ_INTENTS.length)
		.refine((intents) => new Set(intents).size === intents.length),
	readOnlyNotice: z.string().trim().min(1).max(500),
});

export type UpdateAssistantPolicy = z.infer<typeof updateAssistantPolicySchema>;

const defaultPolicy = {
	version: 0,
	enabled: true,
	minimumConfidence: 0.7,
	enabledIntents: [...ASSISTANT_READ_INTENTS],
	readOnlyNotice:
		"Read-only test assistant. It can view permitted gym data, but cannot change records or send messages. Chat history stays on this device.",
};

interface AssistantPolicyRecord {
	version: number;
	enabled: boolean;
	minimumConfidence: number;
	enabledIntents: string[];
	readOnlyNotice: string;
	updatedAt?: Date | null;
}

function responseData(policy: AssistantPolicyRecord) {
	return {
		version: policy.version,
		enabled: policy.enabled,
		minimumConfidence: policy.minimumConfidence,
		enabledIntents: policy.enabledIntents,
		readOnlyNotice: policy.readOnlyNotice,
		updatedAt: policy.updatedAt?.toISOString() ?? null,
	};
}

export class AssistantPolicyService {
	getPolicy = async () => {
		const policy = await client.assistantPolicyConfig.findUnique({
			where: { id: "global" },
		});
		return { data: responseData(policy ?? defaultPolicy) };
	};

	updatePolicy = async (input: UpdateAssistantPolicy, updatedBy: string) => {
		const policy = await client.assistantPolicyConfig.upsert({
			where: { id: "global" },
			create: { id: "global", ...input, updatedBy },
			update: {
				...input,
				updatedBy,
				version: { increment: 1 },
			},
		});
		return { data: responseData(policy) };
	};
}
