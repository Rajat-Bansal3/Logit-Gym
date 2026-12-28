import path from "node:path";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { WebhookController } from "./api/controller/webhook.controller";
import { whatsAppController } from "./api/controller/whatsapp.controller";
import { errorHandler } from "./api/middleware/error.middleware";
// import {
// httpLogger,
// requestIdMiddleware,
// requestLogger,
// } from "./api/middleware/logger.middleware";
import { notFoundHandler } from "./api/middleware/not-found.middleware";
import { env } from "./env";
import { appLogger } from "./shared/utils/logger";

export const createApp = () => {
	const app = express();

	app.use(helmet());
	app.use(
		cors({
			origin: true,
			credentials: true,
		}),
	);
	app.use("/uploads", express.static(path.join(process.cwd(), "/uploads")));
	const exerciseAssetsDirectory = env.EXERCISE_ASSETS_DIR?.trim()
		? path.resolve(env.EXERCISE_ASSETS_DIR.trim())
		: path.join(process.cwd(), "exercise-assets");
	app.use(
		"/exercise-assets",
		express.static(exerciseAssetsDirectory, {
			index: false,
			maxAge: "1y",
			immutable: true,
		}),
	);

	const webhookController = new WebhookController();

	app.post(
		"/webhook/v1/razorpay",
		express.raw({ type: "application/json" }),
		webhookController.handleRazorpay,
	);
	app.post(
		"/api/v1/webhooks/omni",
		express.raw({ type: "application/json", limit: "1mb" }),
		whatsAppController.handleOmniWebhook,
	);
	app.use(express.json({ limit: "10mb" }));

	app.use(express.urlencoded({ extended: true, limit: "2mb", parameterLimit: 5000 }));

	// app.use(requestIdMiddleware);
	// app.use(httpLogger);
	// app.use(requestLogger);

	app.get("/api/v1/health", (req, res) => {
		const logger = appLogger.withRequest(req);
		logger.info("Health check endpoint hit");

		res.status(200).json({
			status: "OK",
			timestamp: new Date().toISOString(),
			uptime: process.uptime(),
			environment: env.NODE_ENV || "development",
		});
	});
	app.use("/api/v1/auth", require("./api/routes/v1/auth.routes").default);
	app.use("/api/v1/workouts", require("./api/routes/v1/workout-config.routes").default);
	app.use("/api/v1/assistant", require("./api/routes/v1/assistant.routes").default);
	app.use("/api/v1/admin", require("./api/routes/v1/admin.routes").default);
	app.use("/api/v1/gym", require("./api/routes/v1/whatsapp.routes").default);
	app.use("/api/v1/gym", require("./api/routes/v1/gym.routes").default);
	app.use("/api/v1/payments", require("./api/routes/v1/payment.routes").default);
	app.use("/api/v1/inventory", require("./api/routes/v1/inventory.routes").default);
	app.use("/api/v1/member", require("./api/routes/v1/member-side.routes").default);
	app.use("/admin", (_req, res) => res.redirect(302, "https://gosynapse.in/admin"));

	app.use(notFoundHandler);
	app.use(errorHandler);

	return app;
};
