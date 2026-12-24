import { AppError } from "../../shared/errors/app-errors";
import { client } from "../../shared/utils/prisma";

const INDIA_OFFSET_MS = 330 * 60 * 1000;

function monthBounds(month: string) {
	const match = /^(\d{4})-(\d{2})$/.exec(month);
	if (!match) {
		throw new AppError("Choose a month in YYYY-MM format.", 400);
	}
	const year = Number(match[1]);
	const monthNumber = Number(match[2]);
	if (monthNumber < 1 || monthNumber > 12) {
		throw new AppError("Choose a valid month.", 400);
	}
	return {
		start: new Date(Date.UTC(year, monthNumber - 1, 1) - INDIA_OFFSET_MS),
		end: new Date(Date.UTC(year, monthNumber, 1) - INDIA_OFFSET_MS),
	};
}

function normalizeIndianPhone(value: string) {
	const digits = value.replace(/\D/g, "");
	if (digits.length === 10) {
		return `+91${digits}`;
	}
	if (digits.length === 12 && digits.startsWith("91")) {
		return `+${digits}`;
	}
	if (digits.length === 11 && digits.startsWith("0")) {
		return `+91${digits.slice(1)}`;
	}
	throw new AppError("Enter a valid Indian WhatsApp mobile number.", 400);
}

export class EnquiryService {
	private async assertGymAccess(gymId: string, actorUserId: string) {
		const gym = await client.gym.findFirst({
			where: {
				id: gymId,
				isDeleted: false,
				OR: [
					{ ownerId: actorUserId },
					{ staffProfiles: { some: { userId: actorUserId, isActive: true } } },
				],
			},
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("Gym not found or you do not have access to it.", 403);
		}
	}

	async listMonth(gymId: string, actorUserId: string, month: string) {
		await this.assertGymAccess(gymId, actorUserId);
		const bounds = monthBounds(month);
		return client.gymEnquiry.findMany({
			where: { gymId, createdAt: { gte: bounds.start, lt: bounds.end } },
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
		});
	}

	async create(
		gymId: string,
		actorUserId: string,
		input: {
			name: string;
			whatsappNumber: string;
			remarks?: string | null;
			whatsappOptIn: boolean;
		},
	) {
		await this.assertGymAccess(gymId, actorUserId);
		return client.$transaction(async (tx) => {
			const [actor, enquiry] = await Promise.all([
				tx.user.findUnique({
					where: { id: actorUserId },
					select: { username: true, staffProfile: { select: { fullName: true } } },
				}),
				tx.gymEnquiry.create({
					data: {
						gymId,
						name: input.name.trim(),
						whatsappNumber: normalizeIndianPhone(input.whatsappNumber),
						remarks: input.remarks?.trim() || null,
						whatsappOptIn: input.whatsappOptIn,
					},
				}),
			]);
			if (actor?.staffProfile) {
				await tx.activityLog.create({
					data: {
						gymId,
						actorUserId,
						actorName: actor.staffProfile.fullName,
						action: "enquiry.created",
						summary: `Added enquiry for ${enquiry.name}`,
						metadata: { enquiryId: enquiry.id },
					},
				});
			}
			return enquiry;
		});
	}
}
