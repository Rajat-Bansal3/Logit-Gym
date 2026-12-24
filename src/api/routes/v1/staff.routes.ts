import { Router } from "express";
import { StaffController } from "../../controller/staff.controller";
import { roleMiddleware } from "../../middleware/role.middleware";

const router = Router({ mergeParams: true });
const controller = new StaffController();

router.use(roleMiddleware("OWNER"));
router.get("/", controller.list);
router.post("/", controller.create);
router.patch("/:staffId", controller.update);
router.patch("/:staffId/deactivate", controller.deactivate);

export default router;
