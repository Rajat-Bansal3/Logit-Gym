import { config } from "dotenv";

config();

import { z } from "zod";

const envSchema = z.object({
	PORT: z.coerce.number(),
	MACHINE_SERVER: z.coerce.string(),
	MACHINE_SERVER_API_KEY: z.coerce.string(),
	DATABASE_URL: z.coerce.string(),
	JWT_ACCESS_SECRET: z.string().nonempty(),
	JWT_REFRESH_SECRET: z.string().nonempty(),
	SALT: z.coerce.number().default(10),
	AWS_S3_BUCKET: z.coerce.string().min(5).max(50),
	AWS_REGION: z.coerce.string().min(5).max(50),
	RAZORPAY_KEY_ID: z.coerce.string(),
	RAZORPAY_KEY_SECRET: z.coerce.string(),
	RAZORPAY_WEBHOOK_SECRET: z.coerce.string(),
	OMNI_API_KEY: z.string().min(1).optional(),
	OMNI_WEBHOOK_URL: z.string().url().optional(),
	OMNI_WHATSAPP_PHONE: z.string().default("+918586948252"),
	OMNI_LOG_REQUEST_BODY: z
		.enum(["true", "false"])
		.default("false")
		.transform((value) => value === "true"),
	NODE_ENV: z.enum(["development", "testing", "production"]).default("development"),
	PLANS_API_KEY: z.string().min(1),
	ADMIN_USER_IDS: z.string().default(""),
	// Firebase Admin SDK (optional). Push notifications are skipped when unset.
	FIREBASE_PROJECT_ID: z.string().optional(),
	FIREBASE_CLIENT_EMAIL: z.string().optional(),
	FIREBASE_PRIVATE_KEY: z.string().optional(),
	EXERCISE_ASSETS_DIR: z.string().optional(),
});
const data = envSchema.safeParse(process.env);
if (!data.success) {
	process.exit(1);
}

export const env = data.data;
