import type { MinecraftPort } from "../minecraft/minecraftPort.js";
import type { ModeManager } from "../mode/modeManager.js";
import type { ProactiveKind } from "../companion/promptBuilder.js";
import { survivalPriority, type SurvivalPriority } from "./survival.js";

export type AutonomyReason =
  "balanced_idle" | "autonomous_idle" | "goal_completed" | "action_failed" | SurvivalPriority;

// Keep observing on the configured cadence, but avoid paying for the same
// conversation every minute. Publication still has its own stricter checks.
const remindersInMinutes: Record<AutonomyReason, number> = {
  nearby_threat: 3,
  low_health: 5,
  hungry: 10,
  food_shortage: 15,
  action_failed: 2,
  goal_completed: 5,
  balanced_idle: 15,
  autonomous_idle: 15,
};

const idleReasons = {
  friend: null,
  balanced: "balanced_idle",
  autonomous: "autonomous_idle",
} as const;

const proactiveChatCooldowns = {
  friend: Number.POSITIVE_INFINITY,
  balanced: 180_000,
  autonomous: 120_000,
} as const;

export interface AutonomySchedulerOptions {
  mode: ModeManager;
  minecraft: Pick<MinecraftPort, "isOwnerOnline"> & Partial<Pick<MinecraftPort, "snapshot">>;
  ownerUsername: () => string;
  requestTurn: (reason: AutonomyReason) => Promise<void>;
  requestLocalCheck?: (reason: "hungry" | "food_shortage" | "nearby_threat") => Promise<void>;
  isBusy: () => boolean;
  now?: () => number;
  setTimer?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export class AutonomyScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private readonly drainingGenerations = new Set<number>();
  private pendingReason: AutonomyReason | null = null;
  private readonly nextReminder = new Map<AutonomyReason, number>();
  private failureBackoff = 1;
  private lastProactiveChatAt = Number.NEGATIVE_INFINITY;
  private generation = 0;
  private readonly now: () => number;
  private readonly setTimer: NonNullable<AutonomySchedulerOptions["setTimer"]>;
  private readonly clearTimer: NonNullable<AutonomySchedulerOptions["clearTimer"]>;

  constructor(private readonly options: AutonomySchedulerOptions) {
    this.now = options.now ?? (() => Date.now());
    this.setTimer =
      options.setTimer ?? ((callback, milliseconds) => setTimeout(callback, milliseconds));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
    options.mode.subscribeProfile(() => this.notifyModeChanged());
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.generation += 1;
    this.scheduleIdle();
  }

  stop(): void {
    if (!this.started && this.timer === null && this.pendingReason === null) return;
    this.started = false;
    this.generation += 1;
    this.drainingGenerations.clear();
    this.pendingReason = null;
    this.cancelTimer();
  }

  notifyModeChanged(): void {
    if (!this.started) return;
    this.generation += 1;
    this.drainingGenerations.clear();
    this.cancelTimer();
    this.pendingReason = null;
    this.scheduleIdle();
  }

  notifyGoalCompleted(): void {
    this.failureBackoff = 1;
    this.enqueue("goal_completed");
  }

  notifyActionFailed(): void {
    this.enqueue("action_failed");
  }

  notifyThreat(): void {
    this.enqueue("nearby_threat");
  }

  canChatProactively(): boolean {
    return this.canSendProactively("chat");
  }

  canSendProactively(kind: ProactiveKind): boolean {
    const { mode, paused } = this.options.mode.snapshot();
    if (paused) return false;
    const settings = this.options.mode.getModeSettings();
    if (kind === "chat" && !settings.allowProactiveChat) return false;
    if (kind === "suggestion" && !settings.allowSuggestions) return false;
    const cooldown = proactiveChatCooldowns[mode];
    return Number.isFinite(cooldown) && this.now() - this.lastProactiveChatAt >= cooldown;
  }

  markProactiveChat(): void {
    this.lastProactiveChatAt = this.now();
  }

  private enqueue(reason: AutonomyReason): void {
    if (!this.started) return;
    const checkThreat =
      reason === "nearby_threat" &&
      this.options.requestLocalCheck &&
      this.options.mode.getMode() === "autonomous";
    if (!checkThreat && (this.nextReminder.get(reason) ?? -Infinity) > this.now()) return;
    if (
      this.pendingReason !== "nearby_threat" &&
      (reason === "nearby_threat" || reason === "action_failed" || !this.pendingReason)
    ) {
      this.pendingReason = reason;
    }
    this.cancelTimer();
    const generation = this.generation;
    queueMicrotask(() => void this.drain(generation));
  }

  private scheduleIdle(delayOverride?: number): void {
    if (!this.started || this.timer !== null) return;
    const mode = this.options.mode.snapshot().mode;
    const delay =
      delayOverride ??
      (mode === "friend" ? null : this.options.mode.getModeSettings().idleMinutes * 60_000);
    if (delay === null) return;
    const idleReason = idleReasons[mode];
    if (idleReason === null) return;
    const generation = this.generation;
    this.timer = this.setTimer(() => {
      if (!this.started || generation !== this.generation) return;
      this.timer = null;
      this.pendingReason ??= idleReason;
      void this.drain(generation);
    }, delay);
  }

  private async drain(generation: number): Promise<void> {
    if (
      !this.started ||
      generation !== this.generation ||
      this.drainingGenerations.has(generation) ||
      this.pendingReason === null
    ) {
      return;
    }
    this.drainingGenerations.add(generation);
    try {
      const mode = this.options.mode.snapshot();
      if (mode.mode === "friend" || mode.paused) {
        this.pendingReason = null;
        this.scheduleIdle();
        return;
      }
      if (this.options.isBusy()) {
        this.scheduleIdle(1_000);
        return;
      }
      const owner = this.options.ownerUsername();
      const sameAuthority = this.options.mode.captureAuthorityEpoch();
      const settings = this.options.mode.getModeSettings();
      if (
        mode.mode === "balanced"
          ? !this.canSendProactively("chat") && !this.canSendProactively("suggestion")
          : !settings.allowLowRiskMicroActions
      ) {
        this.pendingReason = null;
        return;
      }
      if (!(await this.options.minecraft.isOwnerOnline(owner))) {
        if (!this.isCurrentGeneration(generation)) return;
        this.pendingReason = null;
        this.scheduleIdle();
        return;
      }
      if (!this.isCurrentGeneration(generation)) return;
      if (!sameAuthority() || owner !== this.options.ownerUsername()) {
        this.pendingReason = null;
        return;
      }
      const currentMode = this.options.mode.snapshot();
      if (currentMode.mode === "friend" || currentMode.paused || this.pendingReason === null) {
        this.pendingReason = null;
        this.scheduleIdle();
        return;
      }
      if (this.options.isBusy()) {
        this.scheduleIdle(1_000);
        return;
      }
      const world = await this.options.minecraft.snapshot?.(owner);
      if (!this.isCurrentGeneration(generation)) return;
      if (
        !sameAuthority() ||
        owner !== this.options.ownerUsername() ||
        (world && !(world.health > 0))
      ) {
        this.pendingReason = null;
        return;
      }
      if (this.options.isBusy()) {
        this.scheduleIdle(1_000);
        return;
      }
      const priority = world && survivalPriority(world);
      const idle = this.pendingReason === "autonomous_idle";
      const threat = this.pendingReason === "nearby_threat";
      const reason = threat ? "nearby_threat" : (priority ?? this.pendingReason);
      this.pendingReason = null;
      const now = this.now();
      // A cooldown after a failed action must not become an invitation to chat.
      if (
        (reason === "balanced_idle" || reason === "autonomous_idle") &&
        now <= (this.nextReminder.get("action_failed") ?? -Infinity)
      )
        return;
      const next = this.nextReminder.get(reason);
      if (next !== undefined && now < next) {
        // A previous reminder must not delay a new grant or the controller's own retry.
        if (currentMode.mode !== "autonomous") return;
        if (idle && (reason === "hungry" || reason === "food_shortage"))
          await this.options.requestLocalCheck?.(reason);
        else if ((idle || threat) && priority === "nearby_threat")
          await this.options.requestLocalCheck?.("nearby_threat");
        return;
      }
      let minutes = remindersInMinutes[reason];
      if (reason === "action_failed") {
        if (next === undefined || now - next > 30 * 60_000) this.failureBackoff = 1;
        minutes = Math.min(15, minutes * this.failureBackoff);
        this.failureBackoff = Math.min(8, this.failureBackoff * 2);
      }
      this.nextReminder.set(reason, now + minutes * 60_000);
      await this.options.requestTurn(reason);
    } catch {
      // Transient lookup / transport failure must not spin the microtask queue.
      if (this.isCurrentGeneration(generation)) this.pendingReason = null;
    } finally {
      this.drainingGenerations.delete(generation);
      if (!this.isCurrentGeneration(generation)) return;
      const mode = this.options.mode.snapshot();
      if (mode.mode === "friend" || mode.paused) {
        this.pendingReason = null;
        this.scheduleIdle();
        return;
      }
      if (this.options.isBusy()) {
        if (this.pendingReason !== null) this.scheduleIdle(1_000);
        else this.scheduleIdle();
        return;
      }
      if (this.pendingReason !== null && this.timer === null) {
        queueMicrotask(() => void this.drain(generation));
      } else if (this.pendingReason === null) {
        this.scheduleIdle();
      }
    }
  }

  private cancelTimer(): void {
    if (this.timer === null) return;
    this.clearTimer(this.timer);
    this.timer = null;
  }

  private isCurrentGeneration(generation: number): boolean {
    return this.started && generation === this.generation;
  }
}
