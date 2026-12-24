import { Router } from "express";
import { catchAsync } from "../../../shared/utils/util_functions";
import { absentMemberReminderController } from "../../controller/absent-member-reminder.controller";
import { birthdayController } from "../../controller/birthday.controller";
import { enquiryController } from "../../controller/enquiry.controller";
import { membershipReminderController } from "../../controller/membership-reminder.controller";
import { whatsAppController } from "../../controller/whatsapp.controller";
import { authMiddleware } from "../../middleware/auth.middleware";
import { featurePermissionMiddleware } from "../../middleware/feature-permission.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";

const router = Router();
router.get(
	"/:gymId/enquiries",
	authMiddleware,
	featurePermissionMiddleware("enquiries", "read"),
	catchAsync(enquiryController.getMonth),
);
router.post(
	"/:gymId/enquiries",
	authMiddleware,
	featurePermissionMiddleware("enquiries", "write"),
	catchAsync(enquiryController.create),
);
router.post(
	"/:gymId/enquiries/:enquiryId/messages",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(enquiryController.sendMessage),
);
router.get(
	"/:gymId/whatsapp/absent-reminders/members",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(absentMemberReminderController.getMembers),
);
router.get(
	"/:gymId/whatsapp/absent-reminders/automation",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(absentMemberReminderController.getAutomation),
);
router.put(
	"/:gymId/whatsapp/absent-reminders/automation",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(absentMemberReminderController.saveAutomation),
);
router.get(
	"/:gymId/birthdays",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(birthdayController.getMonth),
);
router.get(
	"/:gymId/birthdays/automation",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(birthdayController.getAutomation),
);
router.patch(
	"/:gymId/birthdays/automation",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(birthdayController.saveAutomation),
);
router.get(
	"/:gymId/whatsapp/fee-reminders/automation",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(membershipReminderController.getAutomation),
);
router.put(
	"/:gymId/whatsapp/fee-reminders/automation",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(membershipReminderController.saveAutomation),
);
router.get(
	"/:gymId/whatsapp/fee-reminders/members",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(membershipReminderController.getMembers),
);
router.get(
	"/:gymId/whatsapp",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(whatsAppController.getOverview),
);
router.get(
	"/:gymId/whatsapp/members",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(whatsAppController.getMembers),
);
router.patch(
	"/:gymId/whatsapp/settings",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(whatsAppController.setEnabled),
);
router.patch(
	"/:gymId/whatsapp/consent/:memberId",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(whatsAppController.setConsent),
);
router.get(
	"/:gymId/whatsapp/messages",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(whatsAppController.getHistory),
);
router.get(
	"/:gymId/whatsapp/wallet/history",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(whatsAppController.getWalletHistory),
);
router.post(
	"/:gymId/whatsapp/messages/quote",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(whatsAppController.quoteBulk),
);
router.post(
	"/:gymId/whatsapp/messages/bulk",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(whatsAppController.sendBulk),
);
router.post(
	"/:gymId/whatsapp/messages",
	authMiddleware,
	roleMiddleware("OWNER"),
	catchAsync(whatsAppController.sendMessage),
);

export default router;
