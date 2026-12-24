import { Router } from "express";
import { catchAsync } from "../../../shared/utils/util_functions";
import { AssistantController } from "../../controller/assistant.controller";
import { authMiddleware } from "../../middleware/auth.middleware";

const router = Router();
const controller = new AssistantController();

router.use(authMiddleware);
router.get("/policy", catchAsync(controller.getPolicy));

export default router;
