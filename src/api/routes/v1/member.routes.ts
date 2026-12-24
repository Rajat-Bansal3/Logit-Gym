import { Router } from "express";
import { uploadSingleImage } from "../../../shared/utils/image_upload";
import { MemberController } from "../../controller/member.controller";
import { authMiddleware } from "../../middleware/auth.middleware";
import {
	featurePermissionMiddleware,
	featurePermissionsMiddleware,
} from "../../middleware/feature-permission.middleware";

const router = Router({ mergeParams: true });
const controller = new MemberController();

router.use(authMiddleware);
router.get(
	"/:memberId/membership",
	(req, res, next) => {
		if (req.user && req.user.role !== "OWNER" && req.user.role !== "STAFF") {
			return next();
		}
		return featurePermissionMiddleware("finance", "read")(req, res, next);
	},
	controller.getMemberMembership,
);
router.use((req, res, next) => {
	const read = req.method === "GET";
	const access = read ? "read" : "write";
	const path = req.path;
	let features: readonly ("members" | "attendance" | "finance")[] = ["members"];

	if (
		path === "/attendance" ||
		path === "/reports/attendances" ||
		/^\/[^/]+\/attendance$/.test(path)
	) {
		features = ["attendance"];
	} else if (path === "/reports/overview" || path === "/reports/metrics") {
		features = ["members", "finance"];
	} else if (path.includes("/membership")) {
		features = ["finance"];
	}

	return featurePermissionsMiddleware(features, access)(req, res, next);
});

router.get("/next-number", controller.getNextMemberNumber);
router.post("/", uploadSingleImage("memberImage"), controller.onboardMember);
router.post("/push-member-to-machine", controller.pushMemberToMachine);
router.get("/", controller.listMembers);
router.get("/attendance", controller.getGymAttendance);
router.get("/:memberId", controller.getMember);
router.get("/:memberId/attendance", controller.getMemberAttendanceGym);
router.post("/:memberId/attendance", controller.markGymMemberAttendance);
router.patch("/:memberId", uploadSingleImage("memberImage"), controller.updateMember);
router.delete("/:memberId", controller.deactivateMember);
router.delete("/delete/:memberId", controller.deleteMember);
router.get("/reports/overview", controller.getGymOverviewReport);
router.get("/reports/attendances", controller.getAttendanceReport);
router.get("/reports/metrics", controller.getMemberMetricsReport);
router.post("/:memberId/membership", controller.createMembership);
router.delete("/:memberId/membership/:membershipId", controller.deleteMembership);
router.post("/:memberId/restrict-entry", controller.restrictEntry);
router.post("/:memberId/membership/pause", controller.pauseMembership);
router.post("/:memberId/membership/resume", controller.resumeMembership);

export default router;
