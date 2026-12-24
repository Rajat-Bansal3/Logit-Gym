import type { Prisma, PrismaClient } from "../../generated/client";
import type { RegisterInput } from "../../shared/types/auth.types";

type UserEmailLookup = Prisma.UserGetPayload<{
	select: {
		id: true;
		role: true;
		username: true;
		password: true;
		mustChangePassword: true;
		member: {
			select: {
				id: true;
			};
		};
		gym: {
			select: {
				id: true;
			};
		};
		staffProfile: {
			select: {
				id: true;
				gymId: true;
				fullName: true;
				isActive: true;
				phone: true;
				designation: true;
				permissions: {
					select: {
						feature: true;
						canRead: true;
						canWrite: true;
					};
				};
			};
		};
	};
}>;

export class UserRepository {
	private client: PrismaClient;
	constructor(client: PrismaClient) {
		this.client = client;
	}
	getUserByUsername = async (username: string): Promise<UserEmailLookup | null> => {
		console.log("LOGIN USERNAME:", username);

		try {
			return await this.client.user.findUnique({
				where: {
					username,
				},
				select: {
					id: true,
					role: true,
					username: true,
					password: true,
					mustChangePassword: true,
					member: {
						select: {
							id: true,
						},
					},
					gym: {
						where: { isDeleted: false },
						orderBy: [{ createdAt: "asc" }, { id: "asc" }],
						select: {
							id: true,
						},
					},
					staffProfile: {
						select: {
							id: true,
							gymId: true,
							fullName: true,
							isActive: true,
							phone: true,
							designation: true,
							permissions: {
								select: { feature: true, canRead: true, canWrite: true },
							},
						},
					},
				},
			});
		} catch (error) {
			console.error("===== PRISMA USER LOOKUP ERROR =====");
			console.error(error);
			console.error("=====================================");
			throw error;
		}
	};
	createUser = async (data: RegisterInput): Promise<UserEmailLookup> => {
		return this.client.user.create({
			data: {
				...(data.email && { email: data.email }),
				username: data.username,
				password: data.password,
				role: data.role,
				...(data.role === "MEMBER" && {
					member: {
						connect: { username: data.username },
					},
				}),
			},
			select: {
				id: true,
				role: true,
				username: true,
				password: true,
				mustChangePassword: true,
				member: {
					select: {
						id: true,
					},
				},
				gym: {
					where: { isDeleted: false },
					orderBy: [{ createdAt: "asc" }, { id: "asc" }],
					select: {
						id: true,
					},
				},
				staffProfile: {
					select: {
						id: true,
						gymId: true,
						fullName: true,
						isActive: true,
						phone: true,
						designation: true,
						permissions: {
							select: { feature: true, canRead: true, canWrite: true },
						},
			},
				},
			},
		});
	};

	getPasswordById = async (id: string) => {
		return this.client.user.findUnique({
			where: { id },
			select: { id: true, password: true },
		});
	};

	updatePassword = async (id: string, password: string) => {
		return this.client.user.update({
			where: { id },
			data: { password, mustChangePassword: false },
			select: { id: true },
		});
	};
}
