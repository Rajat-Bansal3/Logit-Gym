import type { PrismaClient } from "../../generated/client";
import { GymError, GymErrorCode } from "../../shared/errors/gym-errors";
import { client } from "../../shared/utils/prisma";

export const MACHINE_ADDON_AMOUNT_MINOR = 119900;
export const MACHINE_ADDON_VALIDITY_DAYS = 365;

export class MachineAddonService {
	constructor(private readonly prisma: PrismaClient = client) { }

	async assertMachineActive(gymId: string, serialNumber: string): Promise<void> {
		const machine = await this.prisma.machines.findFirst({
			where: { gymId, serialNumber },
			include: { machineAddonPurchase: true },
		});
		if (!machine) {
			throw new GymError(GymErrorCode.NOT_FOUND, "Machine not found for this gym");
		}
		if (machine.isLegacyAddon || !machine.machineAddonPurchase) return;

		const addon = machine.machineAddonPurchase;
		if (addon.status !== "ACTIVE" || !addon.expiresAt || addon.expiresAt <= new Date()) {
			throw new GymError(
				GymErrorCode.FORBIDDEN,
				`The add-on for machine ${machine.name} has expired. Renew its ₹1,199/year add-on to restore member access and attendance sync. Attendance from this machine is not synced while expired.`,
			);
		}
	}

	async getStatus(gymId: string) {
		const now = new Date();
		const machines = await this.prisma.machines.findMany({
			where: { gymId },
			include: { machineAddonPurchase: true },
		});
		const unassigned = await this.prisma.machineAddonPurchase.findMany({
			where: { gymId, status: "ACTIVE", expiresAt: { gt: now } },
			include: { machine: { select: { id: true } } },
			orderBy: { createdAt: "asc" },
		});
		const paidMachineCount = await this.prisma.machineAddonPurchase.count({
			where: { gymId, status: "ACTIVE", expiresAt: { gt: now } },
		});
		const availableAddonCount = unassigned.filter((purchase) => !purchase.machine).length;
		const registeredMachineCount = machines.length;
		const freeMachineAvailable = registeredMachineCount === 0;

		return {
			price: MACHINE_ADDON_AMOUNT_MINOR / 100,
			currency: "INR",
			validityDays: MACHINE_ADDON_VALIDITY_DAYS,
			includedMachineCount: 1,
			registeredMachineCount,
			paidMachineCount,
			freeMachineAvailable,
			availableAddonCount,
			canAddMachine: freeMachineAvailable || availableAddonCount > 0,
			machines: machines.map((machine) => {
				const addon = machine.machineAddonPurchase;
				const active = Boolean(
					machine.isLegacyAddon ||
					!addon ||
					(addon.status === "ACTIVE" && addon.expiresAt && addon.expiresAt > now),
				);
				return {
					serialNumber: machine.serialNumber,
					machineName: machine.name,
					isAddon: Boolean(addon),
					isLegacyAddon: machine.isLegacyAddon,
					addonActive: active,
					addonExpiresAt: addon?.expiresAt ?? null,
				};
			}),
		};
	}
}
