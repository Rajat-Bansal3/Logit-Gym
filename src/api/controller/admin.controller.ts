import type { Request, Response } from "express";
import { z } from "zod";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import {
	AdminService,
	adminGymListSchema,
	adminGymSearchSchema,
	adminGymUpdateSchema,
	adminMachineAddonGrantSchema,
	adminMemberCodeUpdateSchema,
	adminMemberDeletionSchema,
	adminMemberGymSearchSchema,
	adminMemberSearchSchema,
	adminPlanInputSchema,
	adminReferralQuerySchema,
	extendTrialInputSchema,
	gymStatusInputSchema,
	refundInputSchema,
} from "../services/admin.service";
import {
	AssistantPolicyService,
	updateAssistantPolicySchema,
} from "../services/assistant-policy.service";

const planStatusSchema = z.object({ isActive: z.boolean() });
const service = new AdminService();
const assistantPolicyService = new AssistantPolicyService();

export class AdminController {
	getOverview = async (_req: Request, res: Response) => res.json(await service.getOverview());
	getGyms = async (_req: Request, res: Response) => res.json(await service.getGyms());
	getGymsPage = async (req: Request, res: Response) => {
		const { search, page, limit } = adminGymListSchema.parse(req.query);
		res.json({ data: await service.getGymsPage(search, page, limit) });
	};
	searchMemberDeletionGyms = async (req: Request, res: Response) => {
		const { search } = adminMemberGymSearchSchema.parse(req.query);
		res.json({ data: await service.searchMemberDeletionGyms(search) });
	};
	searchGyms = async (req: Request, res: Response) => {
		const { search } = adminGymSearchSchema.parse(req.query);
		res.json({ data: await service.searchGyms(search) });
	};
	getGymDetails = async (req: Request, res: Response) => {
		res.json({ data: await service.getGymDetails(String(req.params.gymId)) });
	};
	updateGymDetails = async (req: Request, res: Response) => {
		const input = adminGymUpdateSchema.parse(req.body);
		res.json({
			data: await service.updateGymDetails(String(req.params.gymId), input),
		});
	};
	grantMachineAddons = async (req: Request, res: Response) => {
		const input = adminMachineAddonGrantSchema.parse(req.body);
		res.status(201).json({
			data: await service.grantMachineAddons(String(req.params.gymId), input),
		});
	};
	searchMemberDeletionMembers = async (req: Request, res: Response) => {
		const { search, page, limit } = adminMemberSearchSchema.parse(req.query);
		res.json({
			data: await service.searchMemberDeletionMembers(
				String(req.params.gymId),
				search,
				page,
				limit,
			),
		});
	};
	updateMemberCode = async (req: Request, res: Response) => {
		const { membershipCode } = adminMemberCodeUpdateSchema.parse(req.body);
		res.json({
			data: await service.updateMemberCode(
				String(req.params.gymId),
				String(req.params.memberId),
				membershipCode,
			),
		});
	};
	deleteMembersForGym = async (req: Request, res: Response) => {
		const input = adminMemberDeletionSchema.parse(req.body);
		res.json({
			data: await service.deleteMembersForGym(String(req.params.gymId), input),
		});
	};
	getPlans = async (_req: Request, res: Response) => res.json(await service.getPlans());
	getBilling = async (_req: Request, res: Response) => res.json(await service.getBilling());
	getReferrals = async (req: Request, res: Response) => {
		const { page, limit } = adminReferralQuerySchema.parse(req.query);
		res.json(await service.getReferrals(page, limit));
	};
	getAssistantPolicy = async (_req: Request, res: Response) => {
		res.json(await assistantPolicyService.getPolicy());
	};
	updateAssistantPolicy = async (req: Request, res: Response) => {
		if (!req.user) {
			throw new AuthError(AuthErrorCode.UNAUTHORIZED);
		}
		const input = updateAssistantPolicySchema.parse(req.body);
		res.json(await assistantPolicyService.updatePolicy(input, req.user.id));
	};
	createPlan = async (req: Request, res: Response) => {
		res.status(201).json(await service.createPlan(adminPlanInputSchema.parse(req.body)));
	};
	setPlanActive = async (req: Request, res: Response) => {
		const { isActive } = planStatusSchema.parse(req.body);
		res.json(await service.setPlanActive(String(req.params.planId), isActive));
	};
	setGymStatus = async (req: Request, res: Response) => {
		const { suspended } = gymStatusInputSchema.parse(req.body);
		res.json(await service.setGymSuspended(String(req.params.gymId), suspended));
	};
	extendTrial = async (req: Request, res: Response) => {
		const { days } = extendTrialInputSchema.parse(req.body);
		res.json(await service.extendTrial(String(req.params.gymId), days));
	};
	requestRefund = async (req: Request, res: Response) => {
		const input = refundInputSchema.parse(req.body);
		if (!req.user) {
			throw new AuthError(AuthErrorCode.UNAUTHORIZED);
		}
		res.status(201).json(await service.requestRefund(input.invoiceId, input.reason, req.user.id));
	};
}
