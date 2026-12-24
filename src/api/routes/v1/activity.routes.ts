import { Router } from "express";
import { ActivityController } from "../../controller/activity.controller";
import { featurePermissionMiddleware } from "../../middleware/feature-permission.middleware";

const router = Router({ mergeParams: true });
const controller = new ActivityController();

router.get("/", featurePermissionMiddleware("activity", "read"), controller.list);

export default router;
