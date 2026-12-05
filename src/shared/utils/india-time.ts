const INDIA_TIME_ZONE = "Asia/Kolkata";
const INDIA_DAY_MS = 24 * 60 * 60 * 1000;

export type IndiaDateParts = {
	year: string;
	month: string;
	day: string;
	time: string;
};

export function indiaDateParts(date: Date): IndiaDateParts {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: INDIA_TIME_ZONE,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(date);
	const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
	const { year, month, day, hour, minute } = values;
	if (!year || !month || !day || !hour || !minute) {
		throw new Error("Could not read the current Asia/Kolkata date and time.");
	}
	return {
		year,
		month,
		day,
		time: `${hour}:${minute}`,
	};
}

export function addIndiaCalendarDays(parts: IndiaDateParts, days: number): IndiaDateParts {
	const shifted = new Date(
		Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + days),
	);
	return {
		year: String(shifted.getUTCFullYear()),
		month: String(shifted.getUTCMonth() + 1).padStart(2, "0"),
		day: String(shifted.getUTCDate()).padStart(2, "0"),
		time: parts.time,
	};
}

export function indiaDayBounds(parts: IndiaDateParts): { start: Date; end: Date } {
	const start = new Date(
		Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), -5, -30),
	);
	return { start, end: new Date(start.getTime() + INDIA_DAY_MS) };
}
