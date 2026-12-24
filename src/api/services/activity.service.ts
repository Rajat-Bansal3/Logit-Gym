import { UserRole } from "../../generated/enums";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";
import type { ActivityQuery } from "../../shared/types/staff.types";
import { client } from "../../shared/utils/prisma";

const dateFormatter = (timeZone: string) =>
	new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	});

const localMidnightAsUtc = (date: string, timeZone: string): Date => {
	const year = Number(date.slice(0, 4));
	const month = Number(date.slice(5, 7));
	const day = Number(date.slice(8, 10));
	const target = Date.UTC(year, month - 1, day);
	const check = new Date(target);
	if (
		check.getUTCFullYear() !== year ||
		check.getUTCMonth() !== month - 1 ||
		check.getUTCDate() !== day
	) {
		throw new AuthError(AuthErrorCode.BAD_REQUEST, "date must be a valid calendar date.");
	}

	let guess = target;
	const formatter = dateFormatter(timeZone);
	for (let attempt = 0; attempt < 4; attempt += 1) {
		const parts = Object.fromEntries(
			formatter.formatToParts(new Date(guess)).map(({ type, value }) => [type, value]),
		);
		const displayed = Date.UTC(
			Number(parts.year),
			Number(parts.month) - 1,
			Number(parts.day),
			Number(parts.hour),
			Number(parts.minute),
			Number(parts.second),
		);
		const adjustment = target - displayed;
		guess += adjustment;
		if (adjustment === 0) {
			break;
		}
	}

	const result = new Date(guess);
	const localParts = Object.fromEntries(
		formatter.formatToParts(result).map(({ type, value }) => [type, value]),
	);
	if (
		`${localParts.year}-${localParts.month}-${localParts.day}` !== date ||
		localParts.hour !== "00" ||
		localParts.minute !== "00" ||
		localParts.second !== "00"
	) {
		throw new AuthError(
			AuthErrorCode.BAD_REQUEST,
			"The requested local day does not have a midnight boundary in this timezone.",
		);
	}
	return result;
};

const nextDate = (date: string) => {
	const year = Number(date.slice(0, 4));
	const month = Number(date.slice(5, 7));
	const day = Number(date.slice(8, 10));
	const next = new Date(Date.UTC(year, month - 1, day + 1));
	return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(
		next.getUTCDate(),
	).padStart(2, "0")}`;
};

export class ActivityService {
	async list(gymId: string, query: ActivityQuery) {
		let start: Date;
		let end: Date;
		try {
			start = localMidnightAsUtc(query.date, query.timezone);
			end = localMidnightAsUtc(nextDate(query.date), query.timezone);
		} catch (error) {
			if (error instanceof AuthError) {
				throw error;
			}
			throw new AuthError(AuthErrorCode.BAD_REQUEST, "timezone must be a valid IANA timezone.");
		}

		const where = {
			gymId,
			createdAt: { gte: start, lt: end },
			actor: { is: { role: UserRole.STAFF } },
		};
		const [activities, total] = await Promise.all([
			client.activityLog.findMany({
				where,
				orderBy: [{ createdAt: "desc" }, { id: "desc" }],
				skip: (query.page - 1) * query.limit,
				take: query.limit,
				select: {
					id: true,
					actorUserId: true,
					actorName: true,
					action: true,
					summary: true,
					metadata: true,
					createdAt: true,
				},
			}),
			client.activityLog.count({ where }),
		]);
		return {
			date: query.date,
			timezone: query.timezone,
			range: { start: start.toISOString(), end: end.toISOString() },
			activities,
			pagination: {
				page: query.page,
				limit: query.limit,
				total,
				hasMore: query.page * query.limit < total,
			},
		};
	}
}
