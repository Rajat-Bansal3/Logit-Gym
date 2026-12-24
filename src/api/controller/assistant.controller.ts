import type { Request, Response } from "express";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import {
	AssistantPolicyService,
	updateAssistantPolicySchema,
} from "../services/assistant-policy.service";

const service = new AssistantPolicyService();

export class AssistantController {
	getPolicy = async (_req: Request, res: Response) => {
		res.json(await service.getPolicy());
	};

	updatePolicy = async (req: Request, res: Response) => {
		if (!req.user) {
			throw new AuthError(AuthErrorCode.UNAUTHORIZED);
		}
		const input = updateAssistantPolicySchema.parse(req.body);
		res.json(await service.updatePolicy(input, req.user.id));
	};
}
