import { Router } from "express";
import { WorkoutController } from "../../controller/workout.controller";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";

const router = Router();
const controller = new WorkoutController();

router.use(authMiddleware, roleMiddleware("MEMBER"));
router.get("/", controller.listMemberWorkouts);
router.post("/", controller.createMemberWorkout);
router.get("/schedule", controller.listMemberSchedule);
router.put("/schedule", controller.saveMemberSchedule);
router.get("/records", controller.listMemberWorkoutRecords);
router.get("/history", controller.listMemberWorkoutSessions);
router.post("/:workoutId/sessions", controller.completeMemberWorkout);
router.patch("/:workoutId", controller.updateMemberWorkout);
router.delete("/:workoutId", controller.deleteMemberWorkout);

export default router;
