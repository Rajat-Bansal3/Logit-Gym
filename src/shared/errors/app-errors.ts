export class AppError extends Error {
	readonly statusCode: number;
	readonly isOperational = true;
	readonly errorCode: string | undefined;
	readonly requestId: string | undefined;

	constructor(
		message: string,
		statusCode: number,
		options?: { cause?: unknown; code?: string | undefined; requestId?: string | undefined },
	) {
		super(message, options);
		this.statusCode = statusCode;
		this.errorCode = options?.code;
		this.requestId = options?.requestId;

		Object.setPrototypeOf(this, new.target.prototype);
		Error.captureStackTrace(this);
	}
}
