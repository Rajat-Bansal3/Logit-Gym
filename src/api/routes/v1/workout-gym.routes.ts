import { Router } from "express";
import { WorkoutController } from "../../controller/workout.controller";
import { featurePermissionMiddleware } from "../../middleware/feature-permission.middleware";

const router = Router({ mergeParams: true });
const controller = new WorkoutController();

router.get("/members", featurePermissionMiddleware("workouts", "write"), controller.listAssignableMembers);
router.get("/templates", featurePermissionMiddleware("workouts", "read"), controller.listTemplates);
router.post("/templates", featurePermissionMiddleware("workouts", "write"), controller.createTemplate);
router.patch(
	"/templates/:templateId",
	featurePermissionMiddleware("workouts", "write"),
	controller.updateTemplate,
);
router.post(
	"/templates/:templateId/assign",
	featurePermissionMiddleware("workouts", "write"),
	controller.assignTemplate,
);
router.get(
	"/assignments",
	featurePermissionMiddleware("workouts", "read"),
	controller.listAssignments,
);
router.get(
	"/progress",
	featurePermissionMiddleware("workouts", "read"),
	controller.listGymWorkoutProgress,
);

export default router;
