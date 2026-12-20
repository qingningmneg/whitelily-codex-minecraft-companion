import type {
  ActionDispatchLifecycle,
  ActionDispatchPreparation,
} from "../actions/actionExecutor.js";
import type { CompanionTaskBudgetView } from "../companion/promptBuilder.js";
import type { GameAction } from "../domain/types.js";
import type { MinecraftPort } from "../minecraft/minecraftPort.js";
import type { SafetyContext } from "../safety/safetyEngine.js";
import type { TaskLease } from "../safety/taskBudget.js";
import type { InventoryView } from "./resourceTypes.js";
import { inventoryViewSchema } from "./resourceTypes.js";
import type { MaintenanceCoordinator } from "./maintenanceCoordinator.js";
import type { HarvestPolicyInput } from "./resourcePolicy.js";
import { trustedWheatAge } from "./wheatAge.js";

export interface TrustedResourceActionContext {
  worldId: string;
  worldGeneration: number;
  goalId: string;
  ownerRevision: number;
  taskLease: TaskLease;
  goalMode: "normal_harvest" | "clear_plot";
  plantingAuthorized: boolean;
  allowedActions: readonly string[];
  remainingBudget: CompanionTaskBudgetView["remaining"];
}
const requiresResourceTask = (action: GameAction) =>
  action.kind === "harvest_crop" ||
  action.kind === "dig_block" ||
  action.kind === "plant_crop" ||
  action.kind === "till_soil";

export class ResourceActionGuard implements ActionDispatchLifecycle {
  constructor(
    private readonly dependencies: {
      minecraft: MinecraftPort;
      coordinator: MaintenanceCoordinator;
      context(): TrustedResourceActionContext | null;
      inventory(signal: AbortSignal): Promise<InventoryView>;
      ensureMaintenanceView?(): Promise<void>;
      now?: () => number;
    },
  ) {}
  preflightDenial(action: GameAction, context: SafetyContext): string | undefined {
    if (!requiresResourceTask(action)) return;
    const current = this.dependencies.context();
    if (
      !current ||
      context.taskLease?.id !== current.taskLease.id ||
      context.taskLease.startedAt !== current.taskLease.startedAt ||
      (context.worldGeneration !== undefined &&
        context.worldGeneration !== current.worldGeneration) ||
      !current.allowedActions.includes(action.kind)
    )
      return "RESOURCE_TASK_AUTHORITY_REQUIRED";

    // An already known legacy obligation prevents normal harvesting even if the
    // receipt port is down. Never infer permission from a cached maintenance view.
    if (
      current.goalMode === "normal_harvest" &&
      (action.kind === "harvest_crop" ||
        (action.kind === "dig_block" && action.blockName.replace(/^minecraft:/, "") === "wheat")) &&
      this.dependencies.coordinator
        .snapshot(current.worldId)
        .reasonCodes.includes("RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED")
    )
      return "RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED";
  }
  async prepare(
    action: GameAction,
    safetyContext: SafetyContext,
    signal: AbortSignal,
    isLive: () => boolean,
  ): Promise<ActionDispatchPreparation> {
    const noop: ActionDispatchPreparation = { allowed: true, settle: async () => undefined };
    if (!requiresResourceTask(action)) return noop;
    const captured = this.dependencies.context();
    const current = () => {
      const value = this.dependencies.context();
      return (
        !signal.aborted &&
        isLive() &&
        captured !== null &&
        value !== null &&
        value.worldId === captured.worldId &&
        value.worldGeneration === captured.worldGeneration &&
        value.ownerRevision === captured.ownerRevision &&
        value.goalId === captured.goalId &&
        value.goalMode === captured.goalMode &&
        value.allowedActions.includes(action.kind) &&
        value.taskLease.id === captured.taskLease.id &&
        value.taskLease.startedAt === captured.taskLease.startedAt
      );
    };
    const denied = (reason: string): ActionDispatchPreparation => ({ allowed: false, reason });
    if (
      !captured ||
      !current() ||
      safetyContext.taskLease?.id !== captured.taskLease.id ||
      safetyContext.taskLease.startedAt !== captured.taskLease.startedAt
    )
      return denied("RESOURCE_TASK_AUTHORITY_REQUIRED");
    if (!captured.allowedActions.includes(action.kind))
      return denied("RESOURCE_ACTION_NOT_AUTHORIZED");
    const prepaid = safetyContext.prepaidActionCosts ?? { toolCalls: 0, blockChanges: 0 };
    if (
      ![prepaid.toolCalls, prepaid.blockChanges].every(
        (value) => Number.isInteger(value) && value >= 0 && value <= 1,
      )
    )
      return denied("RESOURCE_PREPAID_COST_INVALID");
    const plantingAllowed = () =>
      this.dependencies.context()?.plantingAuthorized === true &&
      this.dependencies.context()?.allowedActions.includes("plant_crop") === true;
    if (action.kind === "plant_crop" && !plantingAllowed())
      return denied("RESOURCE_REPLANT_PERMISSION_REQUIRED");
    let maintenanceRequired = false;
    const ensureMaintenance = async () => {
      await this.dependencies.ensureMaintenanceView?.();
      if (!current()) throw new Error("RESOURCE_HARVEST_AUTHORITY_CHANGED");
      await this.dependencies.coordinator.initialize();
      if (!current() || !this.dependencies.coordinator.isMaintenanceAvailable())
        throw new Error("RESOURCE_MAINTENANCE_UNAVAILABLE");
      maintenanceRequired = true;
    };
    const applicable = (floor: number, requiresPlanting: boolean) => {
      const value = this.dependencies.context();
      return (
        current() &&
        (!maintenanceRequired || this.dependencies.coordinator.isMaintenanceAvailable()) &&
        value !== null &&
        (!requiresPlanting || plantingAllowed()) &&
        value.remainingBudget.toolCalls + prepaid.toolCalls >= floor &&
        value.remainingBudget.blockChanges + prepaid.blockChanges >= floor &&
        value.remainingBudget.durationMs > 0
      );
    };
    if (action.kind === "till_soil") {
      if (this.dependencies.context()?.plantingAuthorized !== true)
        return denied("RESOURCE_REPLANT_PERMISSION_REQUIRED");
      try {
        await ensureMaintenance();
      } catch {
        return denied("RESOURCE_OBSERVATION_OR_MAINTENANCE_UNAVAILABLE");
      }
      return {
        ...noop,
        isApplicable: () =>
          applicable(1, false) && this.dependencies.context()?.plantingAuthorized === true,
      };
    }
    const position =
      action.kind === "plant_crop"
        ? { ...action.position, y: action.position.y + 1 }
        : action.position;
    const inspect = async (target = position) => {
      if (![target.x, target.y, target.z].every(Number.isSafeInteger))
        throw new Error("RESOURCE_BLOCK_UNAVAILABLE");
      // Capture before the asynchronous read; later awaits cannot make this snapshot newer.
      const observedAt = this.now();
      const block = await this.dependencies.minecraft.inspectBlock(target);
      if (
        !current() ||
        !block ||
        block.position.x !== target.x ||
        block.position.y !== target.y ||
        block.position.z !== target.z
      )
        throw new Error("RESOURCE_BLOCK_UNAVAILABLE");
      return { block, observedAt };
    };
    const name = (value: string) => (value.startsWith("minecraft:") ? value.slice(10) : value);
    try {
      const observation = await inspect();
      const observed = observation.block;
      if (
        action.kind === "dig_block" &&
        name(observed.name) === "wheat" &&
        name(action.blockName) !== "wheat"
      )
        return denied("RESOURCE_CROP_CHANGED");
      if (
        action.kind === "dig_block" &&
        name(action.blockName) !== "wheat" &&
        name(observed.name) !== "wheat"
      )
        return { ...noop, isApplicable: () => applicable(1, false) };
      if (
        (action.kind === "dig_block" || action.kind === "harvest_crop") &&
        name(observed.name) !== "wheat"
      )
        return denied("RESOURCE_CROP_CHANGED");
      await ensureMaintenance();
      if (!current()) return denied("RESOURCE_HARVEST_AUTHORITY_CHANGED");
      await this.dependencies.coordinator.observePlot({
        worldId: captured.worldId,
        worldGeneration: captured.worldGeneration,
        observedAt: observation.observedAt,
        block: observed,
      });
      if (!current()) return denied("RESOURCE_HARVEST_AUTHORITY_CHANGED");
      if (action.kind === "plant_crop") {
        const farmland = (await inspect(action.position)).block;
        if (!plantingAllowed()) return denied("RESOURCE_REPLANT_PERMISSION_REQUIRED");
        if (
          name(farmland.name) !== "farmland" ||
          !["air", "cave_air", "void_air"].includes(name(observed.name))
        )
          return denied("RESOURCE_PLOT_REPLACED");
        const inventory = inventoryViewSchema.parse(await this.dependencies.inventory(signal));
        if (!current() || !plantingAllowed()) return denied("RESOURCE_REPLANT_PERMISSION_REQUIRED");
        if (
          !inventory.complete ||
          !inventory.items.some((item) => name(item.name) === "wheat_seeds" && item.count > 0)
        )
          return denied("RESOURCE_SEEDS_UNAVAILABLE");
        return {
          allowed: true,
          isApplicable: () => applicable(1, true),
          settle: async (result, dispatched) => {
            if (!dispatched || result.status !== "completed" || !current()) return;
            const observation = await inspect();
            await this.dependencies.coordinator.observePlot({
              worldId: captured.worldId,
              worldGeneration: captured.worldGeneration,
              observedAt: observation.observedAt,
              block: observation.block,
            });
          },
        };
      }
      const conditions = async (): Promise<HarvestPolicyInput> => {
        const block = (await inspect()).block;
        if (
          name(block.name) !== "wheat" ||
          (captured.goalMode !== "clear_plot" && trustedWheatAge(block.properties.age) !== 7)
        )
          throw new Error("RESOURCE_CROP_CHANGED");
        const inventory = inventoryViewSchema.parse(await this.dependencies.inventory(signal));
        const value = this.dependencies.context();
        if (!current() || !inventory.complete || !value)
          throw new Error("RESOURCE_INVENTORY_UNAVAILABLE");
        return {
          resourceKind: "wheat",
          goalMode: captured.goalMode,
          observedSeeds: inventory.items
            .filter((item) => name(item.name) === "wheat_seeds")
            .reduce((count, item) => count + item.count, 0),
          outstandingPlots: 0,
          bootstrapAttempts: 0,
          plantingAuthorized: plantingAllowed(),
          remainingBudget: {
            ...value.remainingBudget,
            toolCalls: value.remainingBudget.toolCalls + prepaid.toolCalls,
            blockChanges: value.remainingBudget.blockChanges + prepaid.blockChanges,
          },
        };
      };
      const preparation = await this.dependencies.coordinator.prepareHarvest({
        worldId: captured.worldId,
        worldGeneration: captured.worldGeneration,
        sourceGoalId: captured.goalId,
        plot: position,
        policy: await conditions(),
        isCurrent: current,
        revalidate: conditions,
      });
      if (!preparation.allowed) return denied(preparation.reasonCode ?? "RESOURCE_HARVEST_DENIED");
      return {
        allowed: true,
        isApplicable: () =>
          this.dependencies.coordinator.isHarvestPreparationCurrent(preparation) &&
          applicable(
            preparation.reservedBlockChanges,
            preparation.requiredRestoration === "replant",
          ),
        settle: async (result, dispatched) => {
          await this.dependencies.coordinator.observeHarvest({ preparation, result, dispatched });
          // Supplies may arrive while the Bridge opens, after reserving the plot.
          // Release that intent only on a fresh observation in the same live task.
          if (!dispatched && safetyContext.autonomousSurvival && current()) {
            const crop = await inspect();
            await this.dependencies.coordinator.observePlot({
              worldId: captured.worldId,
              worldGeneration: captured.worldGeneration,
              observedAt: crop.observedAt,
              block: crop.block,
            });
          }
        },
      };
    } catch {
      return denied("RESOURCE_OBSERVATION_OR_MAINTENANCE_UNAVAILABLE");
    }
  }
  private now(): number {
    return (this.dependencies.now ?? Date.now)();
  }
}
