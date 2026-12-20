import { join } from "node:path";
import { z } from "zod";
import type { ActionExecutor } from "../actions/actionExecutor.js";
import type { TaskController } from "../companion/taskController.js";
import type { MinecraftPort } from "../minecraft/minecraftPort.js";
import type { ModeManager } from "../mode/modeManager.js";
import type { SafetyContext } from "../safety/safetyEngine.js";
import type { TaskLease, TaskLimits, TaskStopReason } from "../safety/taskBudget.js";
import type { MaintenanceCoordinator } from "../resources/maintenanceCoordinator.js";
import type { TrustedResourceActionContext } from "../resources/resourceActionGuard.js";
import type { PendingEffects } from "../resources/pendingEffects.js";
import { inventoryViewSchema } from "../resources/resourceTypes.js";
import { sameEffectScope } from "../resources/pendingEffectGuard.js";
import { DocumentStore } from "../storage/documentStore.js";
import type { AutonomyReason } from "./autonomyScheduler.js";
import { survivalPriority } from "./survival.js";
import {
  type Grant,
  type SurvivalScope,
  parseSurvivalCommand,
  survivalDisclosure,
} from "./survivalGrant.js";
import { plainMeals } from "./survivalMeal.js";
import { restock, SurvivalBlock, type SurvivalWork } from "./survivalSupply.js";
import { retreat, retreatMovesAway } from "./survivalRetreat.js";

type LocalContext = Omit<
  TrustedResourceActionContext,
  "worldId" | "ownerRevision" | "plantingAuthorized"
> & { deadlineAt: number };
export interface SurvivalOutcome {
  status: "blocked" | "unknown" | "verified";
  reason: string;
  reply?: string;
}
export interface SurvivalPort {
  command(text: string, source: "desktop" | "game", isCurrent: () => boolean): Promise<string>;
  run(reason: AutonomyReason, isCurrent: () => boolean): Promise<SurvivalOutcome | null>;
  canRetreat?(): boolean;
  interrupt(): void;
  revoke(reason: TaskStopReason, scope?: "harvest"): void;
  resourceContext(): LocalContext | null;
}
interface Dependencies {
  mode: ModeManager;
  minecraft: MinecraftPort;
  taskController: TaskController;
  executor: ActionExecutor;
  ledger: PendingEffects;
  maintenance: MaintenanceCoordinator;
  ensureMaintenanceView(): Promise<void>;
  dataRoot: string;
  limits: Partial<TaskLimits>;
  scope(): SurvivalScope | null;
  safetyContextProvider(): Promise<SafetyContext>;
}
interface Active {
  lease: TaskLease;
  abort: AbortController;
  retreat: boolean;
  stage: string;
  live(): boolean;
}
const stateSchema = z.strictObject({
  at: z.number().int(),
  stage: z.string().max(64),
  reason: z.string().max(64),
  status: z.enum(["blocked", "verified", "unknown"]),
});
const blocked = (reason: string, reply?: string): SurvivalOutcome => ({
  status: "blocked",
  reason,
  ...(reply ? { reply } : {}),
});
const verified = (reason: string): SurvivalOutcome => ({ status: "verified", reason });
const stopHint = "我先停下了，食物或补给条件还没确认。";
const unknown: SurvivalOutcome = {
  status: "unknown",
  reason: "effect_unverified",
  reply: "这次操作还没核实，我不会重复执行。请在桌面查看生存状态。",
};
const invalidCommand = "这条生存指令未生效。可用 !survival status 查看状态。";

export class SurvivalController implements SurvivalPort {
  private grant: Grant | null = null;
  private commandEpoch = {};
  private pendingOwner: string | undefined;
  private active: Active | null = null;
  private readonly state: DocumentStore<z.infer<typeof stateSchema>>;
  private nextTry = 0;
  private nextRetreat = 0;
  private failures = 0;
  constructor(private readonly deps: Dependencies) {
    this.state = new DocumentStore({
      rootDirectory: deps.dataRoot,
      path: join(deps.dataRoot, "survival-status.json"),
      schemaVersion: 1,
      valueSchema: stateSchema,
      defaultValue: () => ({ at: 0, stage: "idle", reason: "none", status: "blocked" as const }),
    });
    deps.mode.subscribeProfile(() => this.revoke("owner_stop"));
    deps.minecraft.onEvent((event) => {
      // The active corridor already revalidates tracked enemies on each step.
      if (event.kind === "hostile_close" && this.active?.retreat) return;
      if (event.kind === "hostile_nearby" || event.kind === "hostile_close") {
        this.threat();
        return;
      }
      if (
        event.kind === "owner_offline" &&
        (event.username === this.grant?.scope.owner || event.username === this.pendingOwner)
      )
        this.revoke("disconnect");
      if (event.kind === "world_changed" || event.kind === "death") this.revoke("world_changed");
      if (
        event.kind === "disconnected" ||
        event.kind === "connection_failed" ||
        event.kind === "bridge_failed"
      )
        this.revoke("disconnect");
    });
    deps.taskController.onTerminal((reason, _force, task) => {
      const active = this.active;
      if (
        active &&
        active.lease.id === task.lease.id &&
        active.lease.startedAt === task.lease.startedAt
      ) {
        active.abort.abort(reason);
        if (reason !== "completed" && deps.executor.isBusy())
          deps.executor.stopAll({ preserveTask: true });
      }
    });
  }
  private allowed() {
    const { mode } = this.deps;
    return (
      mode.getMode() === "autonomous" &&
      !mode.snapshot().paused &&
      mode.getModeSettings().allowLowRiskMicroActions
    );
  }
  private currentGrant() {
    const grant = this.grant;
    if (
      !grant ||
      !grant.valid() ||
      !this.allowed() ||
      !sameEffectScope(grant.scope, this.deps.scope())
    ) {
      this.grant = null;
      return null;
    }
    return grant;
  }
  async command(
    text: string,
    source: "desktop" | "game",
    isCurrent: () => boolean,
  ): Promise<string> {
    const cmd = parseSurvivalCommand(text, source);
    if (!cmd || !isCurrent()) return invalidCommand;
    if (cmd.kind === "off") {
      this.revoke("owner_stop");
      return "已关闭自主生存和撤退，未核实的操作记录会保留。";
    }
    const { minecraft, mode, ledger, taskController, executor } = this.deps;
    // A delayed grant or review must not outlive a newer command, even if no grant yet exists.
    const changing = cmd.kind !== "status";
    if (changing) this.commandEpoch = {};
    const request = this.commandEpoch;
    try {
      const scope = this.deps.scope();
      if (!scope) return "当前存档或主人身份尚未核实，生存指令未生效。";
      if (changing) this.pendingOwner = scope.owner;
      const epoch = mode.captureAuthorityEpoch();
      const session = mode.captureSessionAuthorityEpoch();
      const idle = taskController.captureAuthorityEpoch();
      const live = () =>
        isCurrent() &&
        request === this.commandEpoch &&
        epoch() &&
        (!changing || idle()) &&
        sameEffectScope(scope, this.deps.scope());
      const online = await minecraft.isOwnerOnline(scope.owner);
      if (!live()) return invalidCommand;
      if (!online) {
        this.revoke("disconnect");
        return invalidCommand;
      }
      const old = this.currentGrant();
      if (cmd.kind === "status") {
        const summary =
          "自主生存 " + (old?.level ?? "关闭") + "，撤退" + (old?.retreat ? "开启" : "关闭") + "。";
        if (source === "game") return summary;
        const rows = await ledger.pending(scope);
        if (!live()) return invalidCommand;
        if (!rows.length) return summary + "当前没有待核实操作。";
        // Reconnection observations can inform a human, never authorize a replay.
        const view = await minecraft
          .getResourceReader?.()
          .inventory(AbortSignal.timeout(2500))
          .catch(() => undefined);
        if (!live()) return invalidCommand;
        return (
          summary +
          "待核实 " +
          rows.map((row) => row.kind + " " + row.id).join("，") +
          "。" +
          (view?.complete ? "已只读复查背包，仍无法单凭库存归因。" : "背包暂不可核实。")
        );
      }
      if (this.active || taskController.current() || executor.isBusy())
        return "请等当前操作停止后再更改生存授权。";
      if (cmd.kind === "review") {
        const reviewed = await ledger.review(cmd.id, scope, () => live() && !executor.isBusy());
        if (!live()) return invalidCommand;
        if (reviewed) this.revoke("owner_stop");
        return reviewed
          ? "已按结果未知关闭记录，不补发操作，不恢复额度。"
          : "未找到当前存档中对应的待核实操作。";
      }
      if (!this.allowed()) return "需先开启自主模式和低风险微任务。";
      if (cmd.kind === "farm" && !scope.plantingAuthorized)
        return "尚未获得种植许可，未开启自动采收。";
      this.grant = {
        scope,
        valid: session,
        level: cmd.kind === "retreat" ? (old?.level ?? null) : cmd.kind,
        retreat: cmd.kind === "retreat" || !!old?.retreat,
        plot:
          cmd.kind === "farm" ? cmd.position : cmd.kind === "retreat" ? (old?.plot ?? null) : null,
      };
      if (cmd.kind === "retreat" && !old?.retreat) this.nextRetreat = 0;
      this.nextTry = 0;
      this.failures = 0;
      return cmd.kind === "retreat"
        ? "本次会话已允许短程撤退。"
        : "本次会话已启用 " + cmd.kind + "，保留一份口粮，每小时最多吃三份。";
    } catch {
      return invalidCommand;
    } finally {
      if (changing && request === this.commandEpoch) this.pendingOwner = undefined;
    }
  }
  private cancel(reason: TaskStopReason) {
    const job = this.active;
    if (!job) return;
    job.abort.abort(reason);
    if (this.deps.taskController.isLeaseLive(job.lease)) this.deps.taskController.stop(reason);
  }
  interrupt() {
    this.cancel("owner_stop");
  }
  revoke(reason: TaskStopReason, scope?: "harvest") {
    this.commandEpoch = {};
    this.pendingOwner = undefined;
    if (scope === "harvest") {
      // Farm already includes bread. Only remove its added permission and private plot.
      if (this.grant?.level === "farm") this.grant = { ...this.grant, level: "bread", plot: null };
    } else this.grant = null;
    this.cancel(reason);
  }
  canRetreat(): boolean {
    return !this.active && !!this.currentGrant()?.retreat && Date.now() >= this.nextRetreat;
  }
  threat() {
    // A new proximity event also invalidates a retreat chosen for older threats.
    this.cancel("failed");
  }

  resourceContext(): LocalContext | null {
    const job = this.active;
    if (!job || !job.live()) return null;
    const current = this.deps.taskController.current();
    if (!current || current.id !== job.lease.id) return null;
    const costs = this.deps.taskController.budgetSnapshot();
    const limits = costs.limits;
    const deadlineAt = job.lease.startedAt + limits.maxDurationMs;
    return {
      taskLease: { ...job.lease },
      goalId: current.id,
      worldGeneration: this.grant!.scope.worldGeneration,
      goalMode: "normal_harvest",
      allowedActions: [...current.disclosure.expectedActions],
      deadlineAt,
      remainingBudget: {
        toolCalls: limits.maxToolCalls - costs.toolCalls,
        blockChanges: limits.maxBlockChanges - costs.blockChanges,
        horizontalTravel: limits.maxHorizontalTravel - costs.horizontalTravel,
        dangerousOperations: 0,
        durationMs: Math.max(0, deadlineAt - Date.now()),
      },
    };
  }
  async run(reason: AutonomyReason, isCurrent: () => boolean): Promise<SurvivalOutcome | null> {
    if (!["hungry", "food_shortage", "low_health", "nearby_threat"].includes(reason)) return null;
    const { taskController, executor, minecraft } = this.deps;
    const grant = this.currentGrant();
    if (!grant) return null;
    if (!isCurrent() || this.active || taskController.current() || executor.isBusy())
      return blocked("busy");
    const escape = reason === "nearby_threat";
    if (!escape && reason !== "low_health" && !grant.level) return null;
    if (Date.now() < (escape ? this.nextRetreat : this.nextTry)) return blocked("cooldown");
    const lease = taskController.start(survivalDisclosure(grant, escape, this.deps.limits)).lease;
    const abort = new AbortController();
    const job: Active = {
      lease,
      abort,
      retreat: escape,
      stage: "observe",
      live: () =>
        !abort.signal.aborted &&
        this.currentGrant() === grant &&
        isCurrent() &&
        taskController.isLeaseLive(lease),
    };
    this.active = job;
    let result = blocked("cancelled");
    try {
      const work = this.work(job, grant);
      const online = await minecraft.isOwnerOnline(grant.scope.owner);
      if (!online && this.grant === grant) this.revoke("disconnect");
      if (!online || !job.live()) throw new SurvivalBlock("authority_changed");
      const world = await work.snapshot();
      const priority = survivalPriority(world);
      if (!(world.health > 0)) result = blocked("dead");
      else if (priority === "nearby_threat") {
        // Only an authorized attempt against a confirmed close threat spends this interval.
        if (escape && grant.retreat) this.nextRetreat = Date.now() + 3 * 60_000;
        result =
          escape && grant.retreat && (await retreat(work, world))
            ? verified("retreated")
            : blocked("danger", "附近有危险，我已停止手头的操作。");
      } else if (priority === "low_health")
        result = blocked("low_health", "我的生命值很低，已经停下来了。");
      else if (escape || reason === "low_health" || !priority)
        result = blocked("condition_changed");
      else result = await this.food(work);
      if (!job.live()) result = blocked("cancelled");
    } catch (error) {
      result = job.live()
        ? error instanceof SurvivalBlock
          ? blocked(error.message, stopHint)
          : blocked("observation_failed", stopHint)
        : blocked("cancelled");
      if (job.live() && !escape) {
        const pending = await this.deps.ledger.pending(grant.scope).catch(() => undefined);
        if (!pending || pending.length) result = unknown;
      }
    } finally {
      if (!job.live())
        result = blocked(
          typeof abort.signal.reason === "string" ? abort.signal.reason : "authority_changed",
        );
      if (taskController.isLeaseLive(lease))
        taskController.stop(result.status === "verified" ? "completed" : "failed");
      if (this.active === job) this.active = null;
    }
    if (!escape) {
      this.failures = result.status === "verified" ? 0 : Math.min(4, this.failures + 1);
      this.nextTry = this.failures ? Date.now() + Math.min(15, 2 ** this.failures) * 60000 : 0;
    }
    try {
      const previous = await this.state.read();
      await this.state.replace(previous.revision, {
        at: Date.now(),
        stage: job.stage,
        status: result.status,
        reason: result.reason,
      });
    } catch {
      this.revoke("failed");
    }
    return result;
  }

  private async food(work: SurvivalWork): Promise<SurvivalOutcome> {
    const { game, signal, grant } = work;
    const { scope } = grant;
    if ((await this.deps.ledger.pending(scope)).length) return unknown;
    if ((await this.deps.ledger.meals(scope)) >= 3) return blocked("hourly_limit");
    const reader = game.getResourceReader?.();
    if (!reader) throw new SurvivalBlock("inventory_unavailable");
    signal.throwIfAborted();
    const inventory = () =>
      work.read("get_inventory", async () =>
        inventoryViewSchema.parse(await reader.inventory(signal)),
      );
    const initial = await inventory();
    if (grant.level === "farm") reader.bindTurn(this.active!.lease.id);
    const view = await restock(
      {
        ...work,
        reader,
        inventory,
        maintenance: this.deps.maintenance,
        ensureMaintenanceView: () => this.deps.ensureMaintenanceView(),
        farmingAllowed: () => this.deps.scope()?.plantingAuthorized === true,
      },
      initial,
    );
    const world = await work.snapshot();
    const meals = plainMeals(view, game);
    if (meals.total < 2 || !meals.names[0]) return blocked("food_reserved", stopHint);
    if (world.food > 10) return verified("restocked");
    if (survivalPriority(world) !== "hungry") return blocked("danger");
    await work.dispatch({ kind: "consume_item", itemName: meals.names[0] });
    return verified("ate");
  }

  private work(job: Active, grant: Grant): SurvivalWork {
    const { taskController, minecraft: game, executor } = this.deps;
    const { signal } = job.abort;
    const ensure = () => {
      if (!job.live()) throw new SurvivalBlock("authority_changed");
    };
    const charge = (kind: string, blockChanges = 0, horizontalTravel = 0) => {
      ensure();
      job.stage = kind;
      if (
        !taskController.consume({
          leaseId: job.lease.id,
          kind,
          now: Date.now(),
          blockChanges,
          horizontalTravel,
        }).ok
      )
        throw new SurvivalBlock("budget_exhausted");
    };
    const read = async <T>(label: string, observe: () => Promise<T>) => {
      charge(label);
      const value = await observe();
      ensure();
      return value;
    };
    const snapshot = () => read("get_state", () => game.snapshot(grant.scope.owner));
    return {
      grant,
      game,
      signal,
      read,
      snapshot,
      dispatch: async (action, path) => {
        ensure();
        const farm = action.kind === "plant_crop" || action.kind === "harvest_crop";
        const context = await this.deps.safetyContextProvider();
        ensure();
        const current = await game.snapshot(grant.scope.owner);
        ensure();
        if (!(await game.isOwnerOnline(grant.scope.owner))) {
          if (this.grant === grant) this.revoke("disconnect");
          throw new SurvivalBlock("owner_offline");
        }
        const priority = survivalPriority(current);
        if (
          job.retreat
            ? priority !== "nearby_threat" ||
              !path ||
              !retreatMovesAway(path, current.botPosition, current.nearbyHostiles)
            : priority === "nearby_threat" || !(current.health > 8)
        )
          throw new SurvivalBlock("danger");
        const travel =
          path?.reduce(
            (sum, p, i) =>
              i === 0 ? 0 : sum + Math.hypot(p.x - path[i - 1]!.x, p.z - path[i - 1]!.z),
            0,
          ) ?? 0;
        const live = () => job.live() && (!farm || this.deps.scope()?.plantingAuthorized === true);
        if (!live()) throw new SurvivalBlock("authority_changed");
        if (action.kind === "harvest_crop") {
          const remaining = this.resourceContext()?.remainingBudget;
          // Reserve the harvest, two plot checks, seed inventory, planting and
          // seedling verification. Only actual calls are charged.
          if (
            !remaining ||
            remaining.toolCalls < 6 ||
            remaining.blockChanges < 2 ||
            remaining.durationMs < 30000
          )
            throw new SurvivalBlock("replant_budget");
        }
        charge(action.kind, farm ? 1 : 0, travel);
        const result = await executor.execute(
          action,
          {
            ...context,
            taskLease: job.lease,
            autonomousSurvival: true,
            worldGeneration: grant.scope.worldGeneration,
            prepaidActionCosts: { toolCalls: 1, blockChanges: farm ? 1 : 0 },
            ...(path ? { estimatedTravelDistance: travel, reservedHorizontalTravel: travel } : {}),
          },
          { isLive: live, ...(path ? { corridor: path } : {}) },
        );
        ensure();
        if (result.status !== "completed") throw new SurvivalBlock("dispatch_" + result.status);
      },
    };
  }
}
