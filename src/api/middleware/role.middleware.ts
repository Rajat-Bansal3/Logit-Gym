import type { NextFunction, Request, Response } from "express";
import type { UserRole } from "../../generated/enums";
import { AuthError, AuthErrorCode } from "../../shared/errors/auth-errors";

export const roleMiddleware = (role: UserRole) => {
	return (req: Request, _res: Response, next: NextFunction) => {
		const user = req.user;

		if (!user?.role) {
			next(new AuthError(AuthErrorCode.UNAUTHORIZED));
			return;
		}

		if (user.role !== role) {
			next(new AuthError(AuthErrorCode.FORBIDDEN));
			return;
		}

		next();
		return;
	};
};
