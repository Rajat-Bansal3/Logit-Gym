import axios from "axios";
import { env } from "../../env";
import type { PrismaClient } from "../../generated/client";
import { GymError, GymErrorCode } from "../../shared/errors/gym-errors";
import { MachineError, MachineErrorCode } from "../../shared/errors/machine-errors";

export type LogType = {
	memberCode: number;
	logDate: string;
};

export class MachineRepository {
	constructor(private readonly prisma: PrismaClient) {}

	private machineRequestError(error: unknown, action: string, serialNumber?: string): MachineError {
		const machine = serialNumber ? ` for machine ${serialNumber}` : "";
		if (!axios.isAxiosError(error)) {
			return new MachineError(
				MachineErrorCode.REPOSITORY_ERROR,
				`Could not ${action}${machine}: ${error instanceof Error ? error.message : "unexpected integration error"}`,
			);
		}

		const response = error.response;
		const body = response?.data as Record<string, unknown> | string | undefined;
		const responseDetail =
			typeof body === "string"
				? body
				: body && typeof body === "object"
					? [body.message, body.Message, body.error, body.Error, body.description].find(
							(value): value is string => typeof value === "string" && value.trim().length > 0,
						)
					: undefined;
		const detail = responseDetail ? `: ${responseDetail.trim().slice(0, 240)}` : "";
		if (!response) {
			const timeout = error.code === "ECONNABORTED" ? " The request timed out." : "";
			return new MachineError(
				MachineErrorCode.API_UNREACHABLE,
				`No response from the biometric integration while trying to ${action}${machine}.${timeout} This does not confirm whether the physical machine is offline.`,
			);
		}

		if (response.status < 500) {
			return new MachineError(
				MachineErrorCode.API_REJECTED,
				`The biometric integration rejected the request to ${action}${machine} (HTTP ${response.status})${detail}`,
			);
		}
		return new MachineError(
			MachineErrorCode.API_SERVER_ERROR,
			`The biometric integration failed while trying to ${action}${machine} (HTTP ${response.status})${detail}`,
		);
	}

	async addMachine({
		serialNumber,
		machinename,
		apiKey,
		gymId,
	}: {
		serialNumber: string;
		machinename: string;
		apiKey: string;
		gymId: string;
	}): Promise<string> {
		let machineId: string;
		try {
			const db_machine = await this.prisma.$transaction(async (tx) => {
				// Serialize machine additions for this gym so concurrent requests
				// cannot both claim the single included machine slot.
				await tx.$queryRaw`SELECT id FROM gyms WHERE id = ${gymId} FOR UPDATE`;

				const includedMachineCount = await tx.machines.count({
					where: {
						gymId,
						isLegacyAddon: false,
						machineAddonPurchaseId: null,
					},
				});
				let machineAddonPurchaseId: string | null = null;

				if (includedMachineCount > 0) {
					const candidates = await tx.machineAddonPurchase.findMany({
						where: {
							gymId,
							status: "ACTIVE",
							expiresAt: { gt: new Date() },
						},
						include: { machine: { select: { id: true } } },
						orderBy: { createdAt: "asc" },
					});
					const available = candidates.find((purchase) => purchase.machine === null);
					if (!available) {
						throw new GymError(
							GymErrorCode.BAD_REQUEST,
							"One machine is included. Add another machine add-on for ₹1,199 per year before connecting this device.",
						);
					}
					machineAddonPurchaseId = available.id;
				}

				return tx.machines.create({
					data: {
						name: machinename,
						serialNumber,
						gymId,
						machineAddonPurchaseId,
					},
				});
			});
			machineId = db_machine.id;
		} catch (error) {
			if (error instanceof GymError) throw error;
			throw new MachineError(MachineErrorCode.REPOSITORY_ERROR);
		}

		try {
			const result = await axios.post(`${env.MACHINE_SERVER}/AddBiometric`, null, {
				params: {
					APIKey: apiKey,
					DeviceName: machineId,
					SerialNumber: serialNumber,
				},
				timeout: 20000,
			});
			return result.data;
		} catch (error) {
			await this.prisma.machines.delete({ where: { serialNumber } });

			if (axios.isAxiosError(error)) {
				if (!error.response) {
					throw new MachineError(MachineErrorCode.API_UNREACHABLE);
				}
				if (error.response.status < 500) {
					throw new MachineError(MachineErrorCode.API_REJECTED);
				}
				throw new MachineError(MachineErrorCode.API_SERVER_ERROR);
			}

			throw new MachineError(MachineErrorCode.REPOSITORY_ERROR);
		}
	}
	async removeMachine({
		serialNumber,
		apiKey,
	}: {
		serialNumber: string;
		apiKey: string;
	}): Promise<string> {
		try {
			await this.prisma.machines.delete({
				where: { serialNumber },
			});
		} catch (error) {
			console.log(error);
			throw new MachineError(MachineErrorCode.REPOSITORY_ERROR);
		}

		try {
			const res = await axios.get(`${env.MACHINE_SERVER}/DeleteBiometric`, {
				params: {
					APIKey: apiKey,
					SerialNumber: serialNumber,
				},
				timeout: 5000,
			});
			return res.data;
		} catch (error) {
			console.log(error);
			if (axios.isAxiosError(error)) {
				if (!error.response) {
					throw new MachineError(MachineErrorCode.API_UNREACHABLE);
				}
				if (error.response.status < 500) {
					throw new MachineError(MachineErrorCode.API_REJECTED);
				}
				throw new MachineError(MachineErrorCode.API_SERVER_ERROR);
			}

			throw new MachineError(MachineErrorCode.REPOSITORY_ERROR);
		}
	}

	async addUser({
		cardNumber,
		apiKey,
		serialNumbers,
		memberName,
		biometricCode,
		IsBioPasswordUpload,
		IsCardUpload,
		IsFaceUpload,
		IsFPUpload,
	}: {
		apiKey: string;
		serialNumbers: string[];
		memberName: string;
		biometricCode: number;
		cardNumber: string | undefined;
		IsFaceUpload: boolean;
		IsFPUpload: boolean;
		IsCardUpload: boolean;
		IsBioPasswordUpload: boolean;
	}): Promise<string> {
		try {
			const res = await axios.post(`${env.MACHINE_SERVER}/UploadUser`, null, {
				params: {
					APIKey: apiKey,
					EmployeeName: memberName,
					EmployeeCode: String(biometricCode),
					CardNumber: cardNumber || "",
					SerialNumbers: Array.isArray(serialNumbers) ? serialNumbers.join(",") : serialNumbers,
					IsBioPasswordUpload,
					IsCardUpload,
					IsFaceUpload,
					IsFPUpload,
				},
				timeout: 10000,
				headers: { "Content-Type": "application/json" },
			});

			return res.statusText;
		} catch (error) {
			throw this.machineRequestError(
				error,
				"upload the member",
				serialNumbers.length === 1 ? serialNumbers[0] : undefined,
			);
		}
	}
	async removeUser({
		apiKey,
		serialNumbers,
		biometricCode,
	}: {
		apiKey: string;
		serialNumbers: string[];
		biometricCode: number;
	}): Promise<string> {
		try {
			const res = await axios.post(`${env.MACHINE_SERVER}/DeleteUser`, null, {
				params: {
					APIKey: apiKey,
					EmployeeCode: String(biometricCode),
					SerialNumbers: Array.isArray(serialNumbers) ? serialNumbers.join(",") : serialNumbers,
				},
				timeout: 5000,
			});
			return res.statusText;
		} catch (error) {
			throw this.machineRequestError(
				error,
				"remove the member",
				serialNumbers.length === 1 ? serialNumbers[0] : undefined,
			);
		}
	}
	async toggleUserBlock({
		apiKey,
		serialNumbers,
		biometricCode,
		block,
	}: {
		apiKey: string;
		serialNumbers: string[];
		biometricCode: number;
		block: boolean;
	}): Promise<string> {
		const res = await axios.get(`${env.MACHINE_SERVER}/BlockUserinBiometric`, {
			params: {
				APIKey: apiKey,
				EmployeeCode: biometricCode.toString(),
				SerialNumber: serialNumbers.join(","),
				BlockUser: block ? 0 : 1,
			},
			timeout: 5000,
		});

		return res.statusText;
	}
	async setUserExpiration({
		apiKey,
		serialNumbers,
		biometricCode,
		expirationDate,
		throwOnFailure = false,
	}: {
		apiKey: string;
		serialNumbers: string[];
		biometricCode: number;
		expirationDate: Date;
		throwOnFailure?: boolean;
	}): Promise<boolean> {
		if (serialNumbers.length === 0) {
			return false;
		}

		const formattedDate = new Date(expirationDate).toISOString().split("T")[0];

		const results = await Promise.allSettled(
			serialNumbers.map((sn) =>
				axios
					.get(`${env.MACHINE_SERVER}/SetUserExpiration`, {
						params: {
							APIKey: String(apiKey),
							SerialNumber: String(sn),
							EmployeeCode: String(biometricCode),
							ExpirationDate: String(formattedDate),
						},
						timeout: 5000,
					})
					.then((r) => r.statusText),
			),
		);
		const { allOk } = this.summarizeSettled(serialNumbers, results);
		if (!allOk) {
			const failed = results.flatMap((result, index) =>
				result.status === "rejected"
					? [
							this.machineRequestError(
								result.reason,
								"set the member's access expiry",
								serialNumbers[index],
							),
						]
					: [],
			);
			console.error("SetUserExpiration failed for one or more devices", failed);
			if (throwOnFailure) {
				throw new MachineError(
					failed[0]?.code ?? MachineErrorCode.API_REJECTED,
					failed.map((failure) => failure.message).join("; "),
				);
			}
		}
		return allOk;
	}
	// async getDeviceLogs(serialNumbers: string[], apiKey: string, date: string): Promise<LogType[]> {
	// 	const results = await axios.get(`${env.MACHINE_SERVER}/GetDeviceLogs`, {
	// 		params: {
	// 			APIKey: String(apiKey),
	// 			SerialNumber: serialNumbers.map(String).join(","),
	// 			FromDate: String(date),
	// 			ToDate: String(date),
	// 		},
	// 		timeout: 5000,
	// 	});
	// 	return results.data.map((log: any) => ({
	// 		memberCode: Number(log.EmployeeCode),
	// 		logDate: log.LogDate,
	// 	}));
	// }
	async getDeviceLogs(serialNumbers: string[], apiKey: string, date: string): Promise<LogType[]> {
		const uniqueSerialNumbers = [
			...new Set(serialNumbers.filter((serial) => serial.trim().length > 0)),
		];

		const results = await Promise.all(
			uniqueSerialNumbers.map(async (serialNumber) => {
				try {
					const response = await axios.get(`${env.MACHINE_SERVER}/GetDeviceLogs`, {
						params: {
							APIKey: String(apiKey),
							SerialNumber: serialNumber,
							FromDate: String(date),
							ToDate: String(date),
						},
						timeout: 10000,
					});

					const logs = Array.isArray(response.data) ? response.data : [];

					console.info(`[Attendance Sync] Machine ${serialNumber}: ${logs.length} logs`);

					return logs.map((log: any) => ({
						memberCode: Number(log.EmployeeCode),
						logDate: log.LogDate,
					}));
				} catch (error) {
					console.error(
						`[Attendance Sync] Failed to fetch logs from machine ${serialNumber}:`,
						error,
					);

					// An offline machine must not block the other machines.
					return [];
				}
			}),
		);

		return results.flat();
	}

	async getDeviceCommands({
		apiKey,
		serialNumber,
		fromDate,
		toDate,
	}: {
		apiKey: string;
		serialNumber: string;
		fromDate: string;
		toDate: string;
	}): Promise<any[]> {
		try {
			const results = await axios.get(`${env.MACHINE_SERVER}/GetDeviceCommands`, {
				params: {
					APIKey: String(apiKey),
					FromDate: String(fromDate),
					ToDate: String(toDate),
					SerialNumbers: String(serialNumber),
				},
				timeout: 10000,
			});
			const records = results.data?.records;
			return Array.isArray(records) ? records : [];
		} catch (error) {
			if (axios.isAxiosError(error)) {
				if (!error.response) {
					throw new MachineError(MachineErrorCode.API_UNREACHABLE);
				}
				if (error.response.status < 500) {
					throw new MachineError(MachineErrorCode.API_REJECTED);
				}
				throw new MachineError(MachineErrorCode.API_SERVER_ERROR);
			}
			throw new MachineError(MachineErrorCode.REPOSITORY_ERROR);
		}
	}
	async getMachines(gymId: string, serialNumbers: string[]) {
		return await this.prisma.machines.findMany({
			where: {
				gymId: gymId,
				serialNumber: {
					in: serialNumbers,
				},
			},
		});
	}
	async getMachineUsers(serialNumber: string, apiKey: string) {
		try {
			const results = await axios.get(`${env.MACHINE_SERVER}/FetchLiveUsersFromBiometric`, {
				params: {
					APIKey: apiKey,
					SerialNumber: serialNumber,
				},
				timeout: 500000,
			});
			return results.data;
		} catch (error) {
			throw this.machineRequestError(error, "check existing users", serialNumber);
		}
	}

	private summarizeSettled(serialNumbers: string[], results: any) {
		const summary = results.map((r: any, i: number) => ({
			serialNumber: serialNumbers[i],
			ok: r.status === "fulfilled",
			result: r.status === "fulfilled" ? r.value : undefined,
			error:
				r.status === "rejected"
					? r.reason.response
						? { status: r.reason.response.status, data: r.reason.response.data }
						: { message: r.reason.message }
					: undefined,
		}));
		const allOk = summary.every((s: any) => s.ok);
		return { allOk, summary };
	}
}
