import { Router } from "express";
import { InventoryController } from "../../controller/inventory.controller";
import { authMiddleware } from "../../middleware/auth.middleware";
import { featurePermissionMiddleware } from "../../middleware/feature-permission.middleware";

const router = Router();
const controller = new InventoryController();

router.use(authMiddleware);
router.use((req, res, next) =>
	featurePermissionMiddleware("inventory", req.method === "GET" ? "read" : "write")(req, res, next),
);

router.get("/products", controller.listProducts);
router.post("/products", controller.createProduct);
router.patch("/products/:productId", controller.updateProduct);
router.delete("/products/:productId", controller.deleteProduct);

router.get("/sales", controller.listSales);
router.post("/sales", controller.createSale);
router.delete("/sales/:saleId", controller.deleteSale);

export default router;
