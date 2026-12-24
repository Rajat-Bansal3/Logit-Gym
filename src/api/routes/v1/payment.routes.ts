import { Router } from "express";
import { PaymentController } from "../../controller/payment.controller";
import { authMiddleware } from "../../middleware/auth.middleware";
import { featurePermissionMiddleware } from "../../middleware/feature-permission.middleware";

const router = Router();
const paymentController = new PaymentController();

// All payment routes require authentication
router.use(authMiddleware);

/**
 * POST /gyms/:gymId
 * Add a new payment for a specific gym
 */
router.post(
	"/gyms/:gymId",
	featurePermissionMiddleware("finance", "write"),
	paymentController.addPayment,
);

/**
 * GET /gyms/:gymId
 * Get all payments for a gym with optional filtering (by member, date range, etc.)
 * Query parameters: page, limit, startDate, endDate, memberId
 */
router.get(
	"/gyms/:gymId",
	featurePermissionMiddleware("finance", "read"),
	paymentController.getPayments,
);

/**
 * DELETE /gyms/:gymId/payments/:paymentId
 * Delete a specific payment
 */
router.delete(
	"/gyms/:gymId/payments/:paymentId",
	featurePermissionMiddleware("finance", "write"),
	paymentController.deletePayment,
);

export default router;
