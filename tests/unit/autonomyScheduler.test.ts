import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutonomyScheduler, type AutonomyReason } from "../../src/autonomy/autonomyScheduler.js";
import type { WorldSnapshot } from "../../src/domain/types.js";
import { ModeManager } from "../../src/mode/modeManager.js";
import { createAutonomySchedulerHarness } from "../support/autonomySchedulerHarness.js";

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

interface DeferredValue<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferredValue<T>(): DeferredValue<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function healthyWorld(): WorldSnapshot {
  return {
    botPosition: { x: 0, y: 64, z: 0 },
    health: 20,
    food: 20,
    timeOfDay: 13000,
    weather: "clear",
    inventorySummary: [],
    nearbyHostiles: [],
  };
}

describe("AutonomyScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs twelve simulated hours without waking while paused, offline or on every idle tick", async () => {
    const mode = new ModeManager();
    mode.setMode("autonomous");
    mode.pause();
    const world = healthyWorld();
    const snapshot = vi.fn(async () => structuredClone(world));
    const period = 2 * 60 * 60_000;
    let online = true;
    const calls: { reason: AutonomyReason; at: number }[] = [];
    const scheduler = new AutonomyScheduler({
      mode,
      minecraft: { snapshot, isOwnerOnline: async () => online },
      ownerUsername: () => "TestOwner",
      isBusy: () => false,
      requestTurn: async (reason) => {
        expect(scheduler.canChatProactively()).toBe(true);
        scheduler.markProactiveChat();
        calls.push({ reason, at: Date.now() });
      },
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(period);
    mode.resume();
    online = false;
    await vi.advanceTimersByTimeAsync(period);
    expect(calls).toEqual([]);
    expect(snapshot).not.toHaveBeenCalled();

    online = true;
    world.food = 14;
    world.inventorySummary = [
      { name: "wheat_seeds", count: 20 },
      { name: "salmon", count: 1 },
    ];
    await vi.advanceTimersByTimeAsync(period);
    expect(calls.map((call) => call.reason)).toEqual(Array(8).fill("food_shortage"));
    world.food = 6;
    world.inventorySummary = [{ name: "minecraft:cooked_salmon", count: 1 }];
    await vi.advanceTimersByTimeAsync(period);
    expect(calls.slice(8).map((call) => call.reason)).toEqual(Array(12).fill("hungry"));
    world.food = 20;
    await vi.advanceTimersByTimeAsync(period);
    expect(calls.slice(20).map((call) => call.reason)).toEqual(Array(8).fill("autonomous_idle"));
    mode.pause();
    await vi.advanceTimersByTimeAsync(period);
    expect(calls).toHaveLength(28);
    expect(calls.every((call, i) => i === 0 || call.at - calls[i - 1]!.at >= 120_000)).toBe(true);
    expect(snapshot).toHaveBeenCalledTimes(360);
    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [9, "hungry", 10],
    [15, "food_shortage", 15],
  ] as const)(
    "rechecks food level %i without resetting the %s reminder",
    async (food, reason, minutes) => {
      const mode = new ModeManager();
      mode.setMode("autonomous");
      const world = { ...healthyWorld(), food };
      const requestTurn = vi.fn(async () => undefined);
      const requestLocalCheck = vi.fn(async () => undefined);
      let online = true;
      const scheduler = new AutonomyScheduler({
        mode,
        minecraft: { snapshot: async () => world, isOwnerOnline: async () => online },
        ownerUsername: () => "TestOwner",
        isBusy: () => false,
        requestTurn,
        requestLocalCheck,
      });
      scheduler.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(requestTurn).toHaveBeenCalledWith(reason);
      scheduler.notifyActionFailed();
      await vi.advanceTimersByTimeAsync(0);
      expect(requestLocalCheck).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(requestLocalCheck).toHaveBeenCalledWith(reason);
      online = false;
      await vi.advanceTimersByTimeAsync(60_000);
      online = true;
      mode.pause();
      await vi.advanceTimersByTimeAsync(60_000);
      mode.resume();
      mode.setMode("balanced");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(requestLocalCheck).toHaveBeenCalledTimes(1);
      mode.setMode("autonomous");
      await vi.advanceTimersByTimeAsync((minutes - 5) * 60_000 - 1);
      expect(requestTurn).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(requestTurn).toHaveBeenCalledTimes(2);
      scheduler.stop();
    },
  );

  it("prioritizes a nearby hostile and then an injury over hunger or queued chatter", async () => {
    const mode = new ModeManager();
    mode.setMode("autonomous");
    const world = healthyWorld();
    world.food = 5;
    world.health = 7;
    world.nearbyHostiles = [{ entityId: 1, kind: "zombie", position: { x: 2, y: 64, z: 1 } }];
    const calls: AutonomyReason[] = [];
    const scheduler = new AutonomyScheduler({
      mode,
      minecraft: { snapshot: async () => world, isOwnerOnline: async () => true },
      ownerUsername: () => "TestOwner",
      requestTurn: async (reason) => {
        calls.push(reason);
      },
      isBusy: () => false,
    });
    scheduler.start();
    scheduler.notifyGoalCompleted();
    scheduler.notifyActionFailed();
    await vi.advanceTimersByTimeAsync(0);
    world.nearbyHostiles = [];
    await vi.advanceTimersByTimeAsync(60_000);
    world.health = 20;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual(["nearby_threat", "low_health", "hungry"]);
    scheduler.stop();
  });

  it("backs off repeated failures without hiding a fresh threat", async () => {
    const { scheduler, reasons } = createAutonomySchedulerHarness({ mode: "autonomous" });
    scheduler.start();
    for (let second = 0; second < 360; second++) {
      scheduler.notifyActionFailed();
      if (second === 30) scheduler.notifyThreat();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(reasons).toEqual(["action_failed", "nearby_threat", "action_failed"]);
    scheduler.notifyActionFailed();
    await vi.advanceTimersByTimeAsync(0);
    expect(reasons.at(-1)).toBe("action_failed");
    expect(reasons).toHaveLength(4);
    scheduler.stop();
  });

  it("drops a stale snapshot across pause/resume and recovers from a failed read", async () => {
    const mode = new ModeManager();
    mode.setMode("balanced");
    const world = healthyWorld();
    const deferred = deferredValue<WorldSnapshot>();
    const snapshot = vi
      .fn(async () => world)
      .mockImplementationOnce(() => deferred.promise)
      .mockRejectedValueOnce(new Error("disconnected"));
    const requestTurn = vi.fn(async () => undefined);
    const scheduler = new AutonomyScheduler({
      mode,
      minecraft: { snapshot, isOwnerOnline: async () => true },
      ownerUsername: () => "TestOwner",
      requestTurn,
      isBusy: () => false,
    });
    scheduler.start();
    scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(0);
    mode.pause();
    mode.resume();
    deferred.resolve(world);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requestTurn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requestTurn).toHaveBeenCalledWith("balanced_idle");
    scheduler.stop();
  });

  it("honors opt-outs and live publication cooldowns before planning a chat-only turn", async () => {
    const mode = new ModeManager();
    mode.setMode("balanced");
    const profile = mode.getProfile();
    const scheduler = new AutonomyScheduler({
      mode,
      minecraft: { isOwnerOnline: async () => true },
      ownerUsername: () => "TestOwner",
      isBusy: () => false,
      requestTurn: async (reason) => {
        calls.push(reason);
      },
    });
    const calls: AutonomyReason[] = [];
    scheduler.start();
    scheduler.markProactiveChat();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toEqual(["balanced_idle"]);
    const { balanced, autonomous } = profile.modeSettings;
    mode.applyProfile({
      ...profile,
      modeSettings: {
        ...profile.modeSettings,
        balanced: { ...balanced, allowProactiveChat: false, allowSuggestions: false },
        autonomous: { ...autonomous, allowLowRiskMicroActions: false },
      },
    });
    scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(120_000);
    mode.setMode("autonomous");
    scheduler.notifyActionFailed();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual(["balanced_idle"]);
    scheduler.stop();
  });

  it("checks presence for the current owner when work drains", async () => {
    const mode = new ModeManager();
    mode.setMode("autonomous");
    let owner = "OldOwner";
    const checkedOwners: string[] = [];
    const scheduler = new AutonomyScheduler({
      mode,
      minecraft: {
        isOwnerOnline: async (ownerUsername) => {
          checkedOwners.push(ownerUsername);
          return false;
        },
      },
      ownerUsername: () => owner,
      requestTurn: async () => undefined,
      isBusy: () => false,
    });
    scheduler.start();
    owner = "NewOwner";

    scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(0);

    expect(checkedOwners).toEqual(["NewOwner"]);
    scheduler.stop();
  });

  it("never performs idle planning in friend mode across ten minutes", async () => {
    const value = createAutonomySchedulerHarness({ mode: "friend" });

    value.scheduler.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(value.reasons).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reschedules from the live profile idle minutes and proactive-chat restriction", async () => {
    const value = createAutonomySchedulerHarness({ mode: "balanced" });
    const profile = value.mode.getProfile();
    value.mode.applyProfile({
      ...profile,
      mode: "balanced",
      modeSettings: {
        ...profile.modeSettings,
        balanced: {
          ...profile.modeSettings.balanced,
          idleMinutes: 3,
          allowProactiveChat: false,
        },
      },
    });

    value.scheduler.start();
    await vi.advanceTimersByTimeAsync(179_999);
    expect(value.reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(value.reasons).toEqual(["balanced_idle"]);
    expect(value.scheduler.canChatProactively()).toBe(false);
  });

  it("distinguishes suggestion-only authority from proactive chat authority", () => {
    const value = createAutonomySchedulerHarness({ mode: "balanced" });
    const profile = value.mode.getProfile();
    value.mode.applyProfile({
      ...profile,
      mode: "balanced",
      modeSettings: {
        ...profile.modeSettings,
        balanced: {
          ...profile.modeSettings.balanced,
          allowProactiveChat: false,
          allowSuggestions: true,
        },
      },
    });

    expect(value.scheduler.canSendProactively("chat")).toBe(false);
    expect(value.scheduler.canSendProactively("suggestion")).toBe(true);
  });

  it.each([
    ["balanced", 120_000, "balanced_idle"],
    ["autonomous", 60_000, "autonomous_idle"],
  ] as const)("fires %s idle planning exactly at %d ms", async (mode, interval, reason) => {
    const value = createAutonomySchedulerHarness({ mode });
    value.scheduler.start();

    await vi.advanceTimersByTimeAsync(interval - 1);
    expect(value.reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(value.reasons).toEqual([reason]);
  });

  it.each([
    ["owner offline", { ownerOnline: false }],
    ["paused", { paused: true }],
    ["Codex or action busy", { busy: true }],
  ] as const)("does not request a turn while %s", async (_label, options) => {
    const value = createAutonomySchedulerHarness({ mode: "autonomous", ...options });
    value.scheduler.start();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(value.reasons).toEqual([]);
  });

  it("retries a busy pending event after exactly one second without losing its reason", async () => {
    const value = createAutonomySchedulerHarness({ mode: "autonomous", busy: true });
    value.scheduler.start();
    value.scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(0);
    expect(value.reasons).toEqual([]);

    value.setBusy(false);
    await vi.advanceTimersByTimeAsync(999);
    expect(value.reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(value.reasons).toEqual(["nearby_threat"]);
  });

  it("clears offline pending work and returns to the normal idle interval", async () => {
    const value = createAutonomySchedulerHarness({ mode: "autonomous", ownerOnline: false });
    value.scheduler.start();
    value.scheduler.notifyActionFailed();
    await vi.advanceTimersByTimeAsync(0);

    value.setOwnerOnline(true);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(value.reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(value.reasons).toEqual(["autonomous_idle"]);
  });

  it.each([
    [
      "goal",
      "goal_completed",
      (value: ReturnType<typeof createAutonomySchedulerHarness>) =>
        value.scheduler.notifyGoalCompleted(),
    ],
    [
      "action",
      "action_failed",
      (value: ReturnType<typeof createAutonomySchedulerHarness>) =>
        value.scheduler.notifyActionFailed(),
    ],
    [
      "threat",
      "nearby_threat",
      (value: ReturnType<typeof createAutonomySchedulerHarness>) => value.scheduler.notifyThreat(),
    ],
  ] as const)(
    "an immediate %s event cancels the idle timer and drains now",
    async (_label, reason, notify) => {
      const value = createAutonomySchedulerHarness({ mode: "autonomous" });
      value.scheduler.start();
      await vi.advanceTimersByTimeAsync(1_000);

      notify(value);
      await vi.advanceTimersByTimeAsync(0);

      expect(value.reasons).toEqual([reason]);
      expect(vi.getTimerCount()).toBe(1);
    },
  );

  it("coalesces pending events and never overlaps requests", async () => {
    const first = deferred();
    const second = deferred();
    const calls: AutonomyReason[] = [];
    let active = 0;
    let maximumActive = 0;
    const value = createAutonomySchedulerHarness({
      mode: "autonomous",
      requestTurn: async (reason) => {
        calls.push(reason);
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await (calls.length === 1 ? first.promise : second.promise);
        active -= 1;
      },
    });
    value.scheduler.start();
    value.scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(0);

    value.scheduler.notifyActionFailed();
    value.scheduler.notifyGoalCompleted();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["nearby_threat"]);

    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["nearby_threat", "action_failed"]);
    second.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(maximumActive).toBe(1);
  });

  it("mode changes replace the previous idle interval without resuming a pause", async () => {
    const value = createAutonomySchedulerHarness({ mode: "balanced", paused: true });
    value.scheduler.start();
    await vi.advanceTimersByTimeAsync(60_000);
    value.mode.setMode("autonomous");
    value.scheduler.notifyModeChanged();

    expect(value.mode.snapshot().paused).toBe(true);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(value.reasons).toEqual([]);
    value.mode.resume();
    await vi.advanceTimersByTimeAsync(1);

    expect(value.reasons).toEqual(["autonomous_idle"]);
  });

  it("switching to friend clears a busy pending event instead of replaying it later", async () => {
    const value = createAutonomySchedulerHarness({ mode: "autonomous", busy: true });
    value.scheduler.start();
    value.scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(0);

    value.mode.setMode("friend");
    value.scheduler.notifyModeChanged();
    value.setBusy(false);
    value.mode.setMode("balanced");
    value.scheduler.notifyModeChanged();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(value.reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(value.reasons).toEqual(["balanced_idle"]);
  });

  it("invalidates autonomous idle work awaiting owner presence when mode changes to balanced", async () => {
    const online = deferredValue<boolean>();
    const value = createAutonomySchedulerHarness({
      mode: "autonomous",
      isOwnerOnline: () => online.promise,
    });
    value.scheduler.start();
    await vi.advanceTimersByTimeAsync(60_000);

    value.mode.setMode("balanced");
    value.scheduler.notifyModeChanged();
    online.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(value.reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(value.reasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(value.reasons).toEqual(["balanced_idle"]);
  });

  it("suppresses a pending threat when paused during the owner-presence check", async () => {
    const online = deferredValue<boolean>();
    const value = createAutonomySchedulerHarness({
      mode: "autonomous",
      isOwnerOnline: () => online.promise,
    });
    value.scheduler.start();
    value.scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(0);

    value.mode.pause();
    online.resolve(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(value.reasons).toEqual([]);
  });

  it("never dispatches a null reason when friend mode clears work awaiting owner presence", async () => {
    const online = deferredValue<boolean>();
    const calls: unknown[] = [];
    const value = createAutonomySchedulerHarness({
      mode: "autonomous",
      isOwnerOnline: () => online.promise,
      requestTurn: async (reason) => {
        calls.push(reason);
      },
    });
    value.scheduler.start();
    value.scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(0);

    value.mode.setMode("friend");
    value.scheduler.notifyModeChanged();
    online.resolve(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(calls).toEqual([]);
  });

  it("a stale pending online check cannot wedge immediate work after restart", async () => {
    const oldOnline = deferredValue<boolean>();
    let checks = 0;
    const value = createAutonomySchedulerHarness({
      mode: "autonomous",
      isOwnerOnline: () => {
        checks += 1;
        return checks === 1 ? oldOnline.promise : Promise.resolve(true);
      },
    });
    value.scheduler.start();
    value.scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(0);

    value.scheduler.stop();
    value.scheduler.start();
    value.scheduler.notifyActionFailed();
    await vi.advanceTimersByTimeAsync(0);

    expect(value.reasons).toEqual(["action_failed"]);
  });

  it("a stale pending request turn cannot wedge immediate work after restart", async () => {
    const oldTurn = deferred();
    const calls: AutonomyReason[] = [];
    const value = createAutonomySchedulerHarness({
      mode: "autonomous",
      requestTurn: async (reason) => {
        calls.push(reason);
        if (calls.length === 1) await oldTurn.promise;
      },
    });
    value.scheduler.start();
    value.scheduler.notifyThreat();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["nearby_threat"]);

    value.scheduler.stop();
    value.scheduler.start();
    value.scheduler.notifyGoalCompleted();
    await vi.advanceTimersByTimeAsync(0);

    expect(calls).toEqual(["nearby_threat", "goal_completed"]);
  });

  it("enforces proactive chat cooldown boundaries in every mode", () => {
    const friend = createAutonomySchedulerHarness({ mode: "friend" });
    const balanced = createAutonomySchedulerHarness({ mode: "balanced" });
    const autonomous = createAutonomySchedulerHarness({ mode: "autonomous" });

    expect(friend.scheduler.canChatProactively()).toBe(false);
    expect(balanced.scheduler.canChatProactively()).toBe(true);
    expect(autonomous.scheduler.canChatProactively()).toBe(true);
    balanced.scheduler.markProactiveChat();
    autonomous.scheduler.markProactiveChat();

    vi.setSystemTime(119_999);
    expect(autonomous.scheduler.canChatProactively()).toBe(false);
    vi.setSystemTime(120_000);
    expect(autonomous.scheduler.canChatProactively()).toBe(true);
    expect(balanced.scheduler.canChatProactively()).toBe(false);
    vi.setSystemTime(179_999);
    expect(balanced.scheduler.canChatProactively()).toBe(false);
    vi.setSystemTime(180_000);
    expect(balanced.scheduler.canChatProactively()).toBe(true);
    expect(friend.scheduler.canChatProactively()).toBe(false);
  });

  it("is idempotently startable and stoppable with no late callback or timer", async () => {
    const value = createAutonomySchedulerHarness({ mode: "autonomous" });

    value.scheduler.start();
    value.scheduler.start();
    expect(vi.getTimerCount()).toBe(1);
    value.scheduler.notifyThreat();
    value.scheduler.stop();
    value.scheduler.stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(value.reasons).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
