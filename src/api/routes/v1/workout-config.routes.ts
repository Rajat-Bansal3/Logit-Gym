import { Router } from "express";
import { WorkoutController } from "../../controller/workout.controller";

const router = Router();
const controller = new WorkoutController();

router.get("/config", controller.getCatalogConfig);

export default router;
