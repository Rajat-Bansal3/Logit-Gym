import { Router } from "express";
import { catchAsync } from "../../../shared/utils/util_functions";
import { AdminController } from "../../controller/admin.controller";
import { whatsAppAdminController } from "../../controller/whatsapp-admin.controller";
import { adminOnlyMiddleware } from "../../middleware/admin.middleware";
import { authMiddleware } from "../../middleware/auth.middleware";

const router = Router();
const controller = new AdminController();

router.use(authMiddleware, adminOnlyMiddleware);
router.get("/overview", catchAsync(controller.getOverview));
router.get("/gyms", catchAsync(controller.getGyms));
router.get("/gyms/search", catchAsync(controller.searchGyms));
router.get("/gyms/list", catchAsync(controller.getGymsPage));
router.get("/gyms/:gymId", catchAsync(controller.getGymDetails));
router.patch("/gyms/:gymId", catchAsync(controller.updateGymDetails));
router.post(
	"/gyms/:gymId/machine-addons/grant",
	catchAsync(controller.grantMachineAddons),
);
router.get("/member-deletion/gyms", catchAsync(controller.searchMemberDeletionGyms));
router.get(
	"/member-deletion/gyms/:gymId/members",
	catchAsync(controller.searchMemberDeletionMembers),
);
router.patch(
	"/member-deletion/gyms/:gymId/members/:memberId",
	catchAsync(controller.updateMemberCode),
);
router.post("/member-deletion/gyms/:gymId/delete", catchAsync(controller.deleteMembersForGym));
router.patch("/gyms/:gymId/status", catchAsync(controller.setGymStatus));
router.post("/gyms/:gymId/extend-trial", catchAsync(controller.extendTrial));
router.get("/plans", catchAsync(controller.getPlans));
router.post("/plans", catchAsync(controller.createPlan));
router.patch("/plans/:planId", catchAsync(controller.setPlanActive));
router.get("/billing", catchAsync(controller.getBilling));
router.get("/referrals", catchAsync(controller.getReferrals));
router.get("/assistant/policy", catchAsync(controller.getAssistantPolicy));
router.put("/assistant/policy", catchAsync(controller.updateAssistantPolicy));
router.post("/refunds", catchAsync(controller.requestRefund));
router.get("/whatsapp", catchAsync(whatsAppAdminController.getData));
router.put("/whatsapp/settings", catchAsync(whatsAppAdminController.setSettings));
router.get(
	"/whatsapp/templates/provider",
	catchAsync(whatsAppAdminController.listProviderTemplates),
);
router.post("/whatsapp/templates/sync", catchAsync(whatsAppAdminController.syncTemplates));
router.post("/whatsapp/templates", catchAsync(whatsAppAdminController.createTemplate));
router.put("/whatsapp/templates/:templateId", catchAsync(whatsAppAdminController.updateTemplate));
router.delete(
	"/whatsapp/templates/:templateId",
	catchAsync(whatsAppAdminController.deleteTemplate),
);
router.post("/whatsapp/wallets/:gymId/credit", catchAsync(whatsAppAdminController.creditWallet));
router.post(
	"/whatsapp/wallets/:gymId/free-messages",
	catchAsync(whatsAppAdminController.grantFreeMessages),
);

export default router;
