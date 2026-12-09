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
	private async assertOwnerGym(gymId: string, ownerId: string) {
		const gym = await client.gym.findFirst({
			where: { id: gymId, ownerId, isDeleted: false },
			select: { id: true },
		});
		if (!gym) {
			throw new AppError("Gym not found or you do not have access to it.", 404);
		}
	}

	async listMonth(gymId: string, ownerId: string, month: string) {
		await this.assertOwnerGym(gymId, ownerId);
		const bounds = monthBounds(month);
		return client.gymEnquiry.findMany({
			where: { gymId, createdAt: { gte: bounds.start, lt: bounds.end } },
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
		});
	}

	async create(
		gymId: string,
		ownerId: string,
		input: {
			name: string;
			whatsappNumber: string;
			remarks?: string | null;
			whatsappOptIn: boolean;
		},
	) {
		await this.assertOwnerGym(gymId, ownerId);
		return client.gymEnquiry.create({
			data: {
				gymId,
				name: input.name.trim(),
				whatsappNumber: normalizeIndianPhone(input.whatsappNumber),
				remarks: input.remarks?.trim() || null,
				whatsappOptIn: input.whatsappOptIn,
			},
		});
	}
}
