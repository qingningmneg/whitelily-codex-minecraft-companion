import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionExecutor, type ActionSafety } from "../../src/actions/actionExecutor.js";
import type { GameAction, SafetyDecision } from "../../src/domain/types.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import type {
  MinecraftPort,
  BlockSearchResult,
  FoodDelta,
  FurnaceSnapshot,
  InspectedBlock,
  InventoryDelta,
} from "../../src/minecraft/minecraftPort.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine, type SafetyContext } from "../../src/safety/safetyEngine.js";
import type { TaskLease } from "../../src/safety/taskBudget.js";
import { createActionExecutorHarness } from "../support/actionExecutorHarness.js";
import type {
  ResourceEvidencePort,
  EvidenceActionAuthority,
} from "../../src/minecraft/resourceEvidencePort.js";

const context: SafetyContext = {
  spawn: { x: 0, y: 64, z: 0 },
  owner: { x: 0, y: 64, z: 0 },
};
const taskLease: TaskLease = { id: "task-lease-a", startedAt: 1_000 };

describe("task-attributed action results", () => {
  it.each(["iron_ore", "deepslate_copper_ore", "minecraft:nether_gold_ore", "ancient_debris"])(
    "denies generic %s digging despite a permissive plan and a live task",
    async (blockName) => {
      const mc = new FakeMinecraftPort();
      const executor = new ActionExecutor(
        mc,
        { evaluate: () => ({ kind: "allow" }), evaluatePermanent: () => ({ kind: "allow" }) },
        new ConfirmationStore(),
        () => "TestOwner",
      );
      const result = await executor.execute(
        { kind: "dig_block", position: { x: 34, y: 64, z: 1 }, blockName },
        { ...context, taskLease },
        { isLive: () => true },
      );
      expect(result).toMatchObject({
        status: "denied",
        reason: expect.stringContaining("逐批确认"),
      });
      expect(mc.calls.some((c) => c.method === "digBlock")).toBe(false);
    },
  );
  it("checks a tightened action restriction after preparation, even without a queued ticket", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    let allowed = true;
    const executor = new ActionExecutor(
      minecraft,
      new SafetyEngine(confirmations),
      confirmations,
      () => "TestOwner",
      undefined,
      {
        isLeaseLive: () => true,
        reserveAdditionalTravel: () => ({ ok: false, reason: "task lease is invalid" }),
        allowsTaskAction: () => allowed,
      },
      {
        prepare: async () => {
          allowed = false;
          return { allowed: true, settle: async () => {} };
        },
      },
    );
    expect((await executor.execute({ kind: "jump" }, { ...context, taskLease })).status).not.toBe(
      "completed",
    );
    expect(minecraft.calls.some((c) => c.method === "jump")).toBe(false);
  });
  it("observes the original action and task after completion without changing existing results", async () => {
    const minecraft = new FakeMinecraftPort();
    const evaluated: SafetyContext[] = [];
    const executor = new ActionExecutor(
      minecraft,
      {
        evaluate: (_action, observedContext) => {
          evaluated.push(structuredClone(observedContext));
          return { kind: "allow" };
        },
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      new ConfirmationStore(),
      () => "TestOwner",
    );
    const events: unknown[] = [];
    const legacy: unknown[] = [];
    executor.onResult((result) => legacy.push(result));
    executor.onActionResult((event) => {
      if (event.taskLease) event.taskLease.id = "mutated-listener";
      throw new Error("observer failure");
    });
    const unsubscribe = executor.onActionResult((event) => events.push(event));
    const action = { kind: "craft_item" as const, itemName: "bread", count: 1 };
    const originalContext = { ...context, taskLease: { ...taskLease }, worldGeneration: 7 };
    const pending = executor.execute(action, originalContext);
    action.itemName = "stone";
    originalContext.taskLease.id = "mutated-caller";
    originalContext.worldGeneration = 8;
    expect(await pending).toEqual({ status: "completed" });
    expect(events).toEqual([
      {
        action: { kind: "craft_item", itemName: "bread", count: 1 },
        taskLease,
        worldGeneration: 7,
        result: { status: "completed" },
      },
    ]);
    expect(legacy).toEqual([{ status: "completed" }]);
    expect(evaluated[0]).toMatchObject({ taskLease, worldGeneration: 7 });
    expect(minecraft.calls.filter((call) => call.method === "craftItem")[0]?.args).toEqual([
      "bread",
      1,
    ]);
    unsubscribe();
    await executor.execute(action, context);
    expect(events).toHaveLength(1);
  });

  it("reports denied and cancelled jobs once, with no late success after stop", async () => {
    const minecraft = new FakeMinecraftPort();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    minecraft.jump = () => blocked;
    const executor = new ActionExecutor(
      minecraft,
      {
        evaluate: (action) =>
          action.kind === "wake_up" ? { kind: "deny", reason: "denied" } : { kind: "allow" },
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      new ConfirmationStore(),
      () => "TestOwner",
    );
    const results: string[] = [];
    executor.onActionResult((event) => results.push(event.result.status));
    expect(await executor.execute({ kind: "wake_up" }, context)).toMatchObject({
      status: "denied",
    });
    const pending = executor.execute(
      { kind: "jump" },
      { ...context, taskLease, worldGeneration: 7 },
    );
    await Promise.resolve();
    executor.stopAll();
    release();
    await pending;
    await executor.waitForIdle();
    expect(results).toEqual(["denied", "cancelled"]);
  });
});

describe("server evidence at the executor dispatch boundary", () => {
  const evidencePort = (runAction: ResourceEvidencePort["runAction"]): ResourceEvidencePort => ({
    bindGoal: () => {
      throw new Error("not used");
    },
    invalidateGoal: () => {},
    confirmedCraftCount: () => 0,
    isCurrentGoal: () => false,
    runAction,
  });
  const allow: ActionSafety = {
    evaluate: () => ({ kind: "allow" }),
    evaluatePermanent: () => ({ kind: "allow" }),
  };

  it.each(["complete", "seal failure", "cancel", "revoke", "timeout"] as const)(
    "keeps one deadline and one settlement across smelting evidence windows (%s)",
    async (outcome) => {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      let applicable = true;
      const action = { kind: "smelt_item", itemName: "iron_ore", count: 64 } as const;
      const windows: number[] = [];
      const deadlines: number[] = [];
      const stage = vi.fn(async (signal: AbortSignal, pauseAt: number) => {
        windows.push(pauseAt);
        if (outcome === "timeout" && windows.length === 12) {
          await new Promise<void>((_, reject) =>
            signal.addEventListener("abort", () => reject(abortError())),
          );
        }
        await new Promise<void>((resolve) =>
          setTimeout(resolve, windows.length === 11 && outcome === "complete" ? 40_000 : 60_000),
        );
        return windows.length === 11 && outcome === "complete"
          ? ("complete" as const)
          : ("pending" as const);
      });
      const port = evidencePort(async (original, authority, signal, dispatch) => {
        expect(original).toEqual(action);
        expect(authority.isLive()).toBe(true);
        deadlines.push(authority.actionDeadlineAt);
        await dispatch(signal);
        if (outcome === "seal failure") throw new Error("RESOURCE_EVIDENCE_TIMEOUT");
        if (outcome === "cancel") executor.stopAll();
        if (outcome === "revoke") applicable = false;
      });
      const minecraft = Object.assign(new FakeMinecraftPort(), {
        getResourceEvidence: () => port,
        createSmeltingOperation: vi.fn(() => stage),
      });
      const settle = vi.fn(async () => {});
      const prepare = vi.fn(async () => ({
        allowed: true as const,
        isApplicable: () => applicable,
        settle,
      }));
      const executor = new ActionExecutor(
        minecraft,
        allow,
        new ConfirmationStore(),
        () => "TestOwner",
        undefined,
        undefined,
        { prepare },
      );
      const result = executor.execute(action, context);
      await vi.advanceTimersByTimeAsync(670_000);
      await expect(result).resolves.toMatchObject(
        outcome === "complete"
          ? { status: "completed" }
          : outcome === "cancel"
            ? { status: "cancelled" }
            : outcome === "timeout"
              ? { status: "failed", reason: "action timed out" }
              : { status: "failed" },
      );
      await executor.waitForIdle();
      expect(windows).toHaveLength(outcome === "complete" ? 11 : outcome === "timeout" ? 12 : 1);
      expect(deadlines).toEqual(windows.map(() => 670_000));
      expect(windows).toEqual(windows.map((_, index) => Math.min(670_000, (index + 1) * 60_000)));
      expect(prepare).toHaveBeenCalledOnce();
      expect(settle).toHaveBeenCalledOnce();
      expect(minecraft.createSmeltingOperation).toHaveBeenCalledExactlyOnceWith("iron_ore", 64);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("persists preparation before begin and captures the action's original deadline before that await", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const events: string[] = [];
    let captured: EvidenceActionAuthority | undefined;
    const port = evidencePort(async (_action, authority, signal, dispatch) => {
      captured = authority;
      events.push("begin");
      await dispatch(signal);
      events.push("seal");
    });
    const minecraft = Object.assign(new FakeMinecraftPort(), { getResourceEvidence: () => port });
    minecraft.craftItem = async () => {
      events.push("sdk");
    };
    const executor = new ActionExecutor(
      minecraft,
      allow,
      new ConfirmationStore(),
      () => "TestOwner",
      undefined,
      undefined,
      {
        prepare: async () => {
          events.push("prepare");
          vi.setSystemTime(5000);
          return {
            allowed: true,
            settle: async () => {
              events.push("settle");
            },
          };
        },
      },
    );
    expect(
      await executor.execute(
        { kind: "craft_item", itemName: "bread", count: 3 },
        { ...context, taskLease, worldGeneration: 7 },
      ),
    ).toEqual({ status: "completed" });
    expect(captured?.actionDeadlineAt).toBe(20000);
    expect(captured?.taskLease).toEqual(taskLease);
    expect(captured?.worldGeneration).toBe(7);
    expect(events).toEqual(["prepare", "begin", "sdk", "seal", "settle"]);
  });

  it.each(["revoke", "stop"] as const)(
    "rechecks %s after an awaited begin before entering SDK",
    async (boundary) => {
      const begun = deferred<void>();
      const resume = deferred<void>();
      let applicable = true;
      let dispatched = false;
      const minecraft = Object.assign(new FakeMinecraftPort(), {
        getResourceEvidence: () =>
          evidencePort(async (_action, _authority, signal, dispatch) => {
            begun.resolve();
            await resume.promise;
            await dispatch(signal);
          }),
      });
      minecraft.harvestCrop = async () => {
        dispatched = true;
      };
      const settlements: boolean[] = [];
      const executor = new ActionExecutor(
        minecraft,
        allow,
        new ConfirmationStore(),
        () => "TestOwner",
        undefined,
        undefined,
        {
          prepare: async () => ({
            allowed: true,
            isApplicable: () => applicable,
            settle: async (_result, entered) => {
              settlements.push(entered);
            },
          }),
        },
      );
      const run = executor.execute(
        { kind: "harvest_crop", position: { x: 1, y: 64, z: 0 }, cropName: "wheat" },
        context,
      );
      await begun.promise;
      if (boundary === "revoke") applicable = false;
      else executor.stopAll();
      resume.resolve();
      const result = await run;
      expect(result.status).toBe(boundary === "stop" ? "cancelled" : "failed");
      if (result.status === "failed") expect(result.worldMutated).toBe(false);
      expect(dispatched).toBe(false);
      expect(settlements).toEqual([false]);
    },
  );

  it.each([false, true])(
    "preserves SDK-entry evidence when an evidence failure happens afterDispatch=%s",
    async (afterDispatch) => {
      const minecraft = Object.assign(new FakeMinecraftPort(), {
        getResourceEvidence: () =>
          evidencePort(async (_action, _authority, signal, dispatch) => {
            if (afterDispatch) await dispatch(signal);
            throw new Error("RESOURCE_EVIDENCE_TIMEOUT");
          }),
      });
      const settlements: boolean[] = [];
      const executor = new ActionExecutor(
        minecraft,
        allow,
        new ConfirmationStore(),
        () => "TestOwner",
        undefined,
        undefined,
        {
          prepare: async () => ({
            allowed: true,
            settle: async (_result, entered) => {
              settlements.push(entered);
            },
          }),
        },
      );
      const result = await executor.execute(
        { kind: "harvest_crop", position: { x: 1, y: 64, z: 0 }, cropName: "wheat" },
        context,
      );
      expect(result.status).toBe("failed");
      if (result.status === "failed") expect(result.worldMutated).toBe(afterDispatch);
      expect(settlements).toEqual([afterDispatch]);
    },
  );
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((next) => {
      resolve = next;
    }),
    resolve: (value) => resolve(value),
  };
}

function confirmedExecutor(
  minecraft: FakeMinecraftPort,
  safety: ActionSafety,
  confirmations: ConfirmationStore,
): ActionExecutor {
  return new ActionExecutor(minecraft, safety, confirmations, () => "TestOwner", undefined, {
    isLeaseLive: (lease) => lease.id === taskLease.id && lease.startedAt === taskLease.startedAt,
    reserveAdditionalTravel: () => {
      throw new Error("no additional travel expected");
    },
  });
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

function waitsForAbort(signal: AbortSignal): Promise<void> {
  return new Promise((_, reject) => signal.addEventListener("abort", () => reject(abortError())));
}

const livingActions = [
  {
    label: "fish",
    action: { kind: "fish" } as const,
    timeout: 90_000,
    install: (minecraft: FakeMinecraftPort) => {
      minecraft.fish = async (signal) => {
        await waitsForAbort(signal);
        return { added: [], removed: [] };
      };
    },
  },
  {
    label: "consume_item",
    action: { kind: "consume_item", itemName: "bread" } as const,
    timeout: 10_000,
    install: (minecraft: FakeMinecraftPort) => {
      minecraft.consumeItem = async (_itemName, signal) => {
        await waitsForAbort(signal);
        return { healthBefore: 20, healthAfter: 20, foodBefore: 10, foodAfter: 15 };
      };
    },
  },
  {
    label: "sleep_in_bed",
    action: { kind: "sleep_in_bed", position: { x: 1, y: 64, z: 1 } } as const,
    timeout: 20_000,
    install: (minecraft: FakeMinecraftPort) => {
      minecraft.sleepInBed = (_position, signal) => waitsForAbort(signal);
    },
  },
  {
    label: "wake_up",
    action: { kind: "wake_up" } as const,
    timeout: 10_000,
    install: (minecraft: FakeMinecraftPort) => {
      minecraft.wakeUp = (signal) => waitsForAbort(signal);
    },
  },
  {
    label: "till_soil",
    action: { kind: "till_soil", position: { x: 2, y: 64, z: 2 } } as const,
    timeout: 15_000,
    install: (minecraft: FakeMinecraftPort) => {
      minecraft.tillSoil = (_position, signal) => waitsForAbort(signal);
    },
  },
  {
    label: "plant_crop",
    action: {
      kind: "plant_crop",
      position: { x: 2, y: 64, z: 2 },
      seedName: "wheat_seeds",
    } as const,
    timeout: 15_000,
    install: (minecraft: FakeMinecraftPort) => {
      minecraft.plantCrop = (_position, _seedName, signal) => waitsForAbort(signal);
    },
  },
  {
    label: "harvest_crop",
    action: {
      kind: "harvest_crop",
      position: { x: 3, y: 64, z: 3 },
      cropName: "wheat",
    } as const,
    timeout: 15_000,
    install: (minecraft: FakeMinecraftPort) => {
      minecraft.harvestCrop = (_position, _cropName, signal) => waitsForAbort(signal);
    },
  },
] satisfies readonly {
  label: string;
  action: GameAction;
  timeout: number;
  install(minecraft: FakeMinecraftPort): void;
}[];

afterEach(() => vi.useRealTimers());

describe("ActionExecutor", () => {
  it("does not report a cancelled craft as completed when the SDK returns success late", async () => {
    const minecraft = new FakeMinecraftPort();
    const gate = deferred<void>();
    let entered = false;
    minecraft.craftItem = async () => {
      entered = true;
      await gate.promise;
    };
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const result = executor.execute(
      { kind: "craft_item", itemName: "bread", count: 3 },
      { ...context, taskLease, worldGeneration: 2 },
    );
    await vi.waitFor(() => expect(entered).toBe(true));
    executor.stopAll();
    gate.resolve();
    expect(await result).toEqual({ status: "cancelled" });
    await executor.waitForIdle();
  });
  it("waits for the internal dispatch preparation and cancels before mutation when stopped", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    const barrier = deferred<void>();
    let reached = false;
    const outcomes: unknown[] = [];
    const executor = new ActionExecutor(
      minecraft,
      { evaluate: () => ({ kind: "allow" }), evaluatePermanent: () => ({ kind: "allow" }) },
      confirmations,
      () => "TestOwner",
      undefined,
      undefined,
      {
        prepare: async () => {
          reached = true;
          await barrier.promise;
          return {
            allowed: true,
            settle: async (result, dispatched) => {
              outcomes.push({ result, dispatched });
            },
          };
        },
      },
    );
    const result = executor.execute(
      { kind: "harvest_crop", position: { x: 20, y: 64, z: 0 }, cropName: "wheat" },
      context,
    );
    await vi.waitFor(() => expect(reached).toBe(true));
    expect(minecraft.calls.filter((call) => call.method === "harvestCrop")).toEqual([]);
    executor.stopAll({ preserveTask: true });
    barrier.resolve();
    await expect(result).resolves.toEqual({ status: "cancelled" });
    expect(minecraft.calls.filter((call) => call.method === "harvestCrop")).toEqual([]);
    expect(outcomes).toEqual([{ result: { status: "cancelled" }, dispatched: false }]);
  });
  it("accounts a dispatched action result before acknowledging completion or dispatching the next job", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    const accounting = deferred<void>();
    let reached = false;
    const executor = new ActionExecutor(
      minecraft,
      { evaluate: () => ({ kind: "allow" }), evaluatePermanent: () => ({ kind: "allow" }) },
      confirmations,
      () => "TestOwner",
      undefined,
      undefined,
      {
        prepare: async (action) => ({
          allowed: true,
          settle: async (result, dispatched) => {
            if (action.kind === "harvest_crop") {
              expect(result.status).toBe("completed");
              expect(dispatched).toBe(true);
              reached = true;
              await accounting.promise;
            }
          },
        }),
      },
    );
    let acknowledged = false;
    const result = executor
      .execute(
        { kind: "harvest_crop", position: { x: 20, y: 64, z: 0 }, cropName: "wheat" },
        context,
      )
      .then((value) => {
        acknowledged = true;
        return value;
      });
    const following = executor.execute({ kind: "jump" }, context);
    await vi.waitFor(() => expect(reached).toBe(true));
    expect(acknowledged).toBe(false);
    expect(minecraft.calls.filter((call) => call.method === "jump")).toEqual([]);
    accounting.resolve();
    await expect(result).resolves.toEqual({ status: "completed" });
    await expect(following).resolves.toEqual({ status: "completed" });
  });
  it("reads the current owner when follow work reaches Minecraft", async () => {
    const minecraft = new FakeMinecraftPort();
    let owner = "OldOwner";
    const confirmations = new ConfirmationStore();
    const executor = new ActionExecutor(
      minecraft,
      new SafetyEngine(confirmations),
      confirmations,
      () => owner,
    );
    owner = "NewOwner";

    await expect(executor.execute({ kind: "follow_owner", distance: 4 }, context)).resolves.toEqual(
      { status: "completed" },
    );
    expect(minecraft.calls).toContainEqual({
      method: "followOwner",
      args: ["NewOwner", 4],
    });
  });

  it("invalidates task work synchronously before cancellation aborts the action", async () => {
    const minecraft = new FakeMinecraftPort();
    const order: string[] = [];
    let waitStarted = false;
    minecraft.wait = (_milliseconds, signal) => {
      waitStarted = true;
      signal.addEventListener("abort", () => order.push("action_aborted"), { once: true });
      return waitsForAbort(signal);
    };
    const confirmations = new ConfirmationStore();
    const executor = new ActionExecutor(
      minecraft,
      new SafetyEngine(confirmations),
      confirmations,
      () => "TestOwner",
      () => order.push("task_invalidated"),
    );
    const running = executor.execute({ kind: "wait", milliseconds: 60_000 }, context);
    await vi.waitFor(() => expect(waitStarted).toBe(true));

    executor.stopAll();

    expect(order).toEqual(["task_invalidated", "action_aborted"]);
    await expect(running).resolves.toEqual({ status: "cancelled" });
  });

  it.each(["throw", "reject"] as const)(
    "reports an undefined %s from retained sleep cleanup as failure",
    async (failure) => {
      const minecraft = new FakeMinecraftPort();
      Object.assign(minecraft, {
        cancelSleep: () => {
          if (failure === "throw") throw undefined;
          return Promise.reject(undefined);
        },
      });
      const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
      const published: unknown[] = [];
      executor.onResult((result) => published.push(result));
      executor.stopAll();
      await expect(executor.execute({ kind: "jump" }, context)).resolves.toEqual({
        status: "completed",
      });
      expect(
        published.filter((result) => (result as { status: string }).status === "failed"),
      ).toEqual([expect.objectContaining({ status: "failed", reason: "undefined" })]);
      expect(executor.isBusy()).toBe(false);
    },
  );

  it("can abort physical work while preserving the active task authority", async () => {
    const minecraft = new FakeMinecraftPort();
    const order: string[] = [];
    let waitStarted = false;
    minecraft.wait = (_milliseconds, signal) => {
      waitStarted = true;
      signal.addEventListener("abort", () => order.push("action_aborted"), { once: true });
      return waitsForAbort(signal);
    };
    const confirmations = new ConfirmationStore();
    const executor = new ActionExecutor(
      minecraft,
      new SafetyEngine(confirmations),
      confirmations,
      () => "TestOwner",
      () => order.push("task_invalidated"),
    );
    const running = executor.execute({ kind: "wait", milliseconds: 60_000 }, context);
    await vi.waitFor(() => expect(waitStarted).toBe(true));

    executor.stopAll({ preserveTask: true });

    expect(order).toEqual(["action_aborted"]);
    await expect(running).resolves.toEqual({ status: "cancelled" });
  });

  it("stops a running action locally", async () => {
    const minecraft = new FakeMinecraftPort();
    minecraft.wait = (_milliseconds, signal) => waitsForAbort(signal);
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const running = executor.execute({ kind: "wait", milliseconds: 60_000 }, context);

    await vi.waitFor(() => expect(executor.pendingCount()).toBe(1));
    executor.stopAll();

    await expect(running).resolves.toEqual({ status: "cancelled" });
    expect(executor.pendingCount()).toBe(0);
  });

  it("waits for active port cancellation before publishing one cancelled result", async () => {
    const minecraft = new FakeMinecraftPort();
    let settleDig: (() => void) | undefined;
    minecraft.digBlock = async () =>
      new Promise<void>((resolve) => {
        settleDig = resolve;
      });
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const published: string[] = [];
    executor.onResult((result) => published.push(result.status));
    const running = executor.execute(
      { kind: "dig_block", blockName: "stone", position: { x: 1, y: 64, z: 1 } },
      context,
    );
    await vi.waitFor(() => expect(settleDig).toBeTypeOf("function"));
    let outcome = "pending";
    void running.then((result) => {
      outcome = result.status;
    });

    executor.stopAll();
    await Promise.resolve();

    expect(outcome).toBe("pending");
    expect(published).toEqual([]);
    settleDig?.();
    await expect(running).resolves.toEqual({ status: "cancelled" });
    expect(published).toEqual(["cancelled"]);
  });

  it("cancels all queued actions from the old generation and accepts a new action", async () => {
    const minecraft = new FakeMinecraftPort();
    minecraft.wait = (_milliseconds, signal) => waitsForAbort(signal);
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const running = executor.execute({ kind: "wait", milliseconds: 60_000 }, context);
    const queued = executor.execute({ kind: "say", message: "old" }, context);

    await vi.waitFor(() => expect(executor.pendingCount()).toBe(2));
    executor.stopAll();

    await expect(Promise.all([running, queued])).resolves.toEqual([
      { status: "cancelled" },
      { status: "cancelled" },
    ]);
    await expect(executor.execute({ kind: "say", message: "new" }, context)).resolves.toEqual({
      status: "completed",
    });
    expect(minecraft.chatLog).toEqual(["new"]);
  });

  it("limits the local plank preference to checked house writes", async () => {
    const minecraft = new FakeMinecraftPort();
    const place = vi.spyOn(minecraft, "placeBlock");
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const position = { x: 30, y: 64, z: 0 };
    const action = { kind: "place_block", blockName: "oak_planks", position } as const;
    const fence = { isLive: () => true, housePlanks: true, roadStillSafe: () => true } as const;
    await executor.execute(action, context, fence);
    expect(place).toHaveBeenNthCalledWith(1, position, "oak_planks", expect.anything(), "house");
    await executor.execute(action, context);
    expect(place).toHaveBeenNthCalledWith(2, position, "oak_planks", expect.anything());
    await executor.execute({ ...action, blockName: "stone" }, context, fence);
    expect(place).toHaveBeenNthCalledWith(3, position, "stone", expect.anything());
    await executor.execute(action, context, { ...fence, roadStillSafe: () => false });
    expect(place).toHaveBeenCalledTimes(3);
  });

  it("holds cancellation and the port queue until an abort-ignoring action settles", async () => {
    vi.useFakeTimers();
    const minecraft = new FakeMinecraftPort();
    let settlePlace: (() => void) | undefined;
    minecraft.placeBlock = async () =>
      new Promise<void>((resolve) => {
        settlePlace = resolve;
      });
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const running = executor.execute(
      { kind: "place_block", blockName: "stone", position: { x: 30, y: 64, z: 0 } },
      context,
    );
    const oldQueued = executor.execute({ kind: "say", message: "old" }, context);

    await vi.advanceTimersByTimeAsync(0);
    executor.stopAll();
    await vi.advanceTimersByTimeAsync(0);

    await expect(oldQueued).resolves.toEqual({ status: "cancelled" });
    let runningOutcome = "pending";
    void running.then((result) => {
      runningOutcome = result.status;
    });
    expect(runningOutcome).toBe("pending");
    expect(executor.pendingCount()).toBe(1);
    expect(vi.getTimerCount()).toBe(1); // Only the cleanup grace timer remains.
    const afterStop = executor.execute({ kind: "say", message: "after stop" }, context);
    await vi.advanceTimersByTimeAsync(0);
    expect(executor.pendingCount()).toBe(2);
    expect(minecraft.chatLog).toEqual([]);

    settlePlace?.();
    await expect(running).resolves.toEqual({ status: "cancelled" });
    await expect(afterStop).resolves.toEqual({ status: "completed" });
    expect(minecraft.chatLog).toEqual(["after stop"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a gate-blocked job when its explicit dispatch fence becomes stale", async () => {
    const minecraft = new FakeMinecraftPort();
    const blockerStarted = deferred<void>();
    const releaseBlocker = deferred<void>();
    minecraft.wait = async () => {
      blockerStarted.resolve(undefined);
      await releaseBlocker.promise;
    };
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    let dispatchAuthorityLive = true;

    const blocker = executor.execute({ kind: "wait", milliseconds: 10_000 }, context);
    await blockerStarted.promise;
    const gated = executor.execute({ kind: "jump" }, context, {
      isLive: () => dispatchAuthorityLive,
    });
    expect(executor.pendingCount()).toBe(2);

    dispatchAuthorityLive = false;
    releaseBlocker.resolve(undefined);

    await expect(blocker).resolves.toEqual({ status: "completed" });
    await expect(gated).resolves.toEqual({ status: "cancelled" });
    expect(minecraft.calls.filter((call) => call.method === "jump")).toEqual([]);
  });

  it("reports busy until an abort-ignoring Minecraft operation physically settles", async () => {
    const minecraft = new FakeMinecraftPort();
    let settlePlace: (() => void) | undefined;
    minecraft.placeBlock = async () =>
      new Promise<void>((resolve) => {
        settlePlace = resolve;
      });
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const running = executor.execute(
      { kind: "place_block", blockName: "stone", position: { x: 30, y: 64, z: 0 } },
      context,
    );
    await vi.waitFor(() => expect(executor.pendingCount()).toBe(1));

    executor.stopAll();
    expect(executor.pendingCount()).toBe(1);
    expect(executor.isBusy()).toBe(true);

    settlePlace?.();
    await expect(running).resolves.toEqual({ status: "cancelled" });
    expect(executor.pendingCount()).toBe(0);
    await expect(executor.execute({ kind: "say", message: "settled" }, context)).resolves.toEqual({
      status: "completed",
    });
    expect(executor.isBusy()).toBe(false);
  });

  it("holds the gate through a late aborted-operation rejection without leaking it", async () => {
    const minecraft = new FakeMinecraftPort();
    let rejectPlace: ((error: Error) => void) | undefined;
    minecraft.placeBlock = async () =>
      new Promise<void>((_resolve, reject) => {
        rejectPlace = reject;
      });
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const running = executor.execute(
      { kind: "place_block", blockName: "stone", position: { x: 30, y: 64, z: 0 } },
      context,
    );
    await vi.waitFor(() => expect(executor.pendingCount()).toBe(1));
    executor.stopAll();

    const afterStop = executor.execute({ kind: "say", message: "after rejection" }, context);
    await Promise.resolve();
    expect(minecraft.chatLog).toEqual([]);
    rejectPlace?.(new Error("late failure"));

    await expect(running).resolves.toEqual({ status: "cancelled" });
    await expect(afterStop).resolves.toEqual({ status: "completed" });
    expect(minecraft.chatLog).toEqual(["after rejection"]);
  });

  it("does not call Minecraft or create a timer when safety denies", async () => {
    vi.useFakeTimers();
    const minecraft = new FakeMinecraftPort();
    const executor = createActionExecutorHarness(minecraft, { kind: "deny", reason: "forbidden" });

    await expect(
      executor.execute(
        { kind: "place_block", blockName: "tnt", position: { x: 20, y: 64, z: 20 } },
        context,
      ),
    ).resolves.toEqual({ status: "denied", reason: "forbidden" });
    expect(minecraft.calls).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(executor.pendingCount()).toBe(0);
  });

  it("returns confirmation requirements without starting Minecraft", async () => {
    const minecraft = new FakeMinecraftPort();
    const decision: SafetyDecision = {
      kind: "confirm",
      reason: "far away",
      confirmationId: 42,
      expiresAt: "2026-07-25T00:02:00.000Z",
    };
    const executor = createActionExecutorHarness(minecraft, decision);

    await expect(
      executor.execute({ kind: "move_to", position: { x: 300, y: 64, z: 0 } }, context),
    ).resolves.toEqual({
      status: "confirmation_required",
      confirmationId: 42,
      reason: "far away",
    });
    expect(minecraft.calls).toEqual([]);
  });

  it("contains a synchronous safety exception and leaves the gate usable", async () => {
    const minecraft = new FakeMinecraftPort();
    const safety: ActionSafety = {
      evaluate: () => {
        throw new Error("safety failed");
      },
      evaluatePermanent: () => ({ kind: "allow" }),
    };
    const executor = new ActionExecutor(
      minecraft,
      safety,
      new ConfirmationStore(),
      () => "TestOwner",
    );
    const failed = executor.execute({ kind: "say", message: "blocked" }, context);
    let result: string | undefined;
    void failed.then((value) => {
      result = value.status;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(result).toBe("failed");
    await expect(failed).resolves.toEqual({ status: "failed", reason: "Error: safety failed" });
    expect(executor.pendingCount()).toBe(0);

    safety.evaluate = () => ({ kind: "allow" });
    await expect(
      executor.execute({ kind: "say", message: "after safety" }, context),
    ).resolves.toEqual({
      status: "completed",
    });
    expect(minecraft.chatLog).toEqual(["after safety"]);
  });

  it("allows time for a long walk and still enforces a bounded timeout", async () => {
    vi.useFakeTimers();
    const minecraft = new FakeMinecraftPort();
    minecraft.moveTo = (_, signal) => waitsForAbort(signal);
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const result = executor.execute(
      { kind: "move_to", position: { x: 380, y: 63, z: 0 } },
      { ...context, botPosition: { x: 0, y: 14, z: 0 } },
    );
    await vi.advanceTimersByTimeAsync(100_000);
    expect(executor.pendingCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(200_000);
    await expect(result).resolves.toMatchObject({ status: "failed", reason: "action timed out" });
  });

  it("times out movement at 30 seconds and reports failure", async () => {
    vi.useFakeTimers();
    const minecraft = new FakeMinecraftPort();
    minecraft.moveTo = (_position, signal) => waitsForAbort(signal);
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const result = executor.execute({ kind: "move_to", position: { x: 30, y: 64, z: 0 } }, context);

    await vi.advanceTimersByTimeAsync(30_000);

    await expect(result).resolves.toEqual({ status: "failed", reason: "action timed out" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out world actions at 15 seconds and caps waits at 11 seconds", async () => {
    vi.useFakeTimers();
    const minecraft = new FakeMinecraftPort();
    minecraft.placeBlock = (_position, _blockName, signal) => waitsForAbort(signal);
    minecraft.wait = (_milliseconds, signal) => waitsForAbort(signal);
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });

    const place = executor.execute(
      { kind: "place_block", blockName: "stone", position: { x: 30, y: 64, z: 0 } },
      context,
    );
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(place).resolves.toEqual({ status: "failed", reason: "action timed out" });

    const wait = executor.execute({ kind: "wait", milliseconds: 60_000 }, context);
    await vi.advanceTimersByTimeAsync(11_000);
    await expect(wait).resolves.toEqual({ status: "failed", reason: "action timed out" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["live", "no inventory", "no guard", "ordinary", "other direction", "stale"] as const)(
    "keeps camp entry speed local to a live, approved south return (%s)",
    async (mode) => {
      const mc = new FakeMinecraftPort();
      const executor = createActionExecutorHarness(mc, { kind: "allow" });
      const target = { x: 5, y: 64, z: 3 };
      const corridor = [{ ...target, z: mode === "other direction" ? 2 : 4 }, target];
      let active = true;
      const check = vi.fn(() => true);
      const move = vi.spyOn(mc as MinecraftPort, "moveTo").mockImplementation(async (...args) => {
        if (mode === "stale") active = false;
        if (args[3] === "camp_entry") expect(args[4]?.()).toBe(active);
      });
      const result = await executor.execute({ kind: "move_to", position: target }, context, {
        isLive: () => active,
        corridor,
        ...(mode === "no inventory" ? {} : { timberInventory: true }),
        ...(mode === "no guard" ? {} : { roadStillSafe: () => true }),
        ...(mode === "ordinary" ? {} : { campEntrySafe: check }),
      });
      expect(move).toHaveBeenCalledOnce();
      expect(move.mock.calls[0]![3]).toBe(
        mode === "live" || mode === "stale" ? "camp_entry" : undefined,
      );
      expect(check).toHaveBeenCalledTimes(mode === "live" ? 1 : 0);
      if (mode === "stale") expect(result.status).not.toBe("completed");
    },
  );

  it.each([
    "live",
    "no lease",
    "no reserve",
    "no guard",
    "wrong cell",
    "stale",
    "no port",
  ] as const)("requires local authority for a single-cell camp stance (%s)", async (mode) => {
    const mc = new FakeMinecraftPort();
    if (mode !== "no port") Object.assign(mc, { supportsCampPostStep: true });
    const executor = createActionExecutorHarness(mc, { kind: "allow" });
    const position = { x: 34, y: 64, z: 3 };
    const origin = { x: 34.5, y: 64, z: 3.5 };
    let active = true;
    const move = vi.spyOn(mc as MinecraftPort, "moveTo").mockImplementation(async (...args) => {
      expect(args[3]).toBe("camp_post");
      expect(args[6]?.origin).toEqual(origin);
      expect(args[6]?.safe()).toBe(true);
      if (mode === "stale") active = false;
      expect(args[6]?.safe()).toBe(active);
    });
    const result = await executor.execute(
      { kind: "move_to", position },
      {
        ...context,
        botPosition: origin,
        ...(mode === "no lease" ? {} : { taskLease }),
        reservedHorizontalTravel: mode === "no reserve" ? 0 : 1,
      },
      {
        isLive: () => active,
        timberInventory: true,
        corridor: [mode === "wrong cell" ? { ...position, z: 4 } : position],
        ...(mode === "no guard" ? {} : { roadStillSafe: () => true }),
        campPostStep: { origin, safe: () => true },
      },
    );
    expect(move).toHaveBeenCalledTimes(mode === "live" || mode === "stale" ? 1 : 0);
    expect(result.status === "completed").toBe(mode === "live");
  });

  it.each(["live", "no inventory", "no guard", "no corridor", "stale"] as const)(
    "limits the pickup stop to a live local camp move (%s)",
    async (mode) => {
      const mc = new FakeMinecraftPort();
      const executor = createActionExecutorHarness(mc, { kind: "allow" });
      const target = { x: 5, y: 64, z: 3 };
      const corridor = [{ ...target, x: 4 }, target];
      const state = { live: true };
      const sample = vi.fn(() => target);
      const move = vi.spyOn(mc as MinecraftPort, "moveTo").mockImplementation(async (...args) => {
        if (mode === "stale") state.live = false;
        args[5]?.sample();
      });
      const result = await executor.execute({ kind: "move_to", position: target }, context, {
        isLive: () => state.live,
        ...(mode === "no inventory" ? {} : { timberInventory: true }),
        ...(mode === "no guard" ? {} : { roadStillSafe: () => true }),
        ...(mode === "no corridor" ? {} : { corridor }),
        campPickupStop: { begin: () => performance.now() + 245, sample, applied: () => {} },
      });
      expect(move).toHaveBeenCalledOnce();
      expect(sample).toHaveBeenCalledTimes(mode === "live" ? 1 : 0);
      if (mode === "stale") expect(result.status).not.toBe("completed");
    },
  );

  it.each(["entered", "unknown", "safe", "ordinary"] as const)(
    "polls only an active camp swing and drains its timer: %s",
    async (mode) => {
      vi.useFakeTimers();
      const mc = new FakeMinecraftPort();
      const executor = createActionExecutorHarness(mc, { kind: "allow" });
      let observed: AbortSignal | undefined;
      mc.digBlock = (_p, _name, signal) => {
        observed = signal;
        return new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 1500);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(abortError());
            },
            { once: true },
          );
        });
      };
      let changed = false;
      const safe = vi.fn(() => {
        if (changed && mode === "unknown") throw Error("snapshot unavailable");
        return !changed || mode === "safe";
      });
      const pre = vi.fn(() => true);
      const work = executor.execute(
        { kind: "dig_block", blockName: "oak_log", position: { x: 40, y: 64, z: 38 } },
        context,
        {
          isLive: () => true,
          timberInventory: true,
          roadStillSafe: pre,
          ...(mode === "ordinary" ? {} : { campSwingSafe: safe }),
        },
      );
      await vi.advanceTimersByTimeAsync(900);
      expect(observed?.aborted).toBe(false);
      changed = true;
      await vi.advanceTimersByTimeAsync(50);
      const cancel = mode === "entered" || mode === "unknown";
      expect(observed?.aborted).toBe(cancel);
      await vi.advanceTimersByTimeAsync(600);
      await expect(work).resolves.toMatchObject({ status: cancel ? "cancelled" : "completed" });
      expect(pre).toHaveBeenCalledOnce();
      expect(safe.mock.calls.length > 0).toBe(mode !== "ordinary");
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("lets a vanilla-speed cobweb dig finish instead of aborting it at 15 seconds", async () => {
    vi.useFakeTimers();
    const minecraft = new FakeMinecraftPort();
    let digSignal: AbortSignal | undefined;
    minecraft.digBlock = (_position, _blockName, signal) => {
      digSignal = signal;
      // Cobweb has hardness 4 and is not harvested by bare hands or a pickaxe,
      // so Mineflayer's digTime is 400 ticks = 20 s. The adapter aborts the dig
      // with AbortError once the signal fires, like it does on a timeout.
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 20_000);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(abortError());
          },
          { once: true },
        );
      });
    };
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const digging = executor.execute(
      { kind: "dig_block", blockName: "cobweb", position: { x: 529, y: 17, z: 193 } },
      context,
    );
    let outcome = "pending";
    void digging.then((result) => {
      outcome = result.status;
    });

    await vi.advanceTimersByTimeAsync(19_999);
    expect(digSignal?.aborted).toBe(false);
    expect(outcome).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);

    await expect(digging).resolves.toEqual({ status: "completed" });
    expect(digSignal?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out a dig_block at 30 seconds and aborts the dig only then", async () => {
    vi.useFakeTimers();
    const minecraft = new FakeMinecraftPort();
    let digSignal: AbortSignal | undefined;
    minecraft.digBlock = (_position, _blockName, signal) => {
      digSignal = signal;
      return waitsForAbort(signal);
    };
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const digging = executor.execute(
      { kind: "dig_block", blockName: "cobweb", position: { x: 529, y: 17, z: 193 } },
      context,
    );

    await vi.advanceTimersByTimeAsync(29_999);
    expect(digSignal).toBeDefined();
    expect(digSignal?.aborted).toBe(false);
    expect(executor.isBusy()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);

    await expect(digging).resolves.toEqual({ status: "failed", reason: "action timed out" });
    expect(digSignal?.aborted).toBe(true);
    expect(executor.isBusy()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(livingActions)("times out $label with conservative mutation evidence", async (entry) => {
    vi.useFakeTimers();
    const minecraft = new FakeMinecraftPort();
    entry.install(minecraft);
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const result = executor.execute(entry.action, {
      ...context,
      wheatFarmingAllowed: true,
    });

    await vi.advanceTimersByTimeAsync(entry.timeout);

    await expect(result).resolves.toEqual({
      status: "failed",
      reason: "action timed out",
      worldMutated: true,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(livingActions)("cancels $label when the owner preempts the queue", async (entry) => {
    const minecraft = new FakeMinecraftPort();
    entry.install(minecraft);
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const result = executor.execute(entry.action, {
      ...context,
      wheatFarmingAllowed: true,
    });
    await vi.waitFor(() => expect(executor.pendingCount()).toBe(1));

    executor.stopAll({ preserveTask: true });

    await expect(result).resolves.toEqual({ status: "cancelled" });
  });

  it("defaults living failures to mutated and accepts only explicit adapter no-mutation evidence", async () => {
    const minecraft = new FakeMinecraftPort();
    const unchanged = Object.assign(new Error("cast was never sent"), { worldMutated: false });
    minecraft.fish = async () => {
      throw unchanged;
    };
    minecraft.consumeItem = async () => {
      throw new Error("consume status is unknown");
    };
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });

    await expect(executor.execute({ kind: "fish" }, context)).resolves.toEqual({
      status: "failed",
      reason: "Error: cast was never sent",
      worldMutated: false,
    });
    await expect(
      executor.execute({ kind: "consume_item", itemName: "bread" }, context),
    ).resolves.toEqual({
      status: "failed",
      reason: "Error: consume status is unknown",
      worldMutated: true,
    });
  });

  it("does not publish a smelt timeout until physical cancellation settles", async () => {
    vi.useFakeTimers();
    const minecraft = new FakeMinecraftPort();
    let settleSmelt: (() => void) | undefined;
    minecraft.smeltItem = async () =>
      new Promise<void>((resolve) => {
        settleSmelt = resolve;
      });
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const smelting = executor.execute(
      { kind: "smelt_item", itemName: "iron_ore", count: 1 },
      context,
    );

    await vi.advanceTimersByTimeAsync(20_000);
    expect(executor.pendingCount()).toBe(1);
    let smeltOutcome = "pending";
    void smelting.then((result) => {
      smeltOutcome = result.status;
    });
    await vi.advanceTimersByTimeAsync(50_000);

    expect(smeltOutcome).toBe("pending");
    expect(executor.pendingCount()).toBe(1);
    const afterSmelt = executor.execute({ kind: "say", message: "after smelt" }, context);
    await vi.advanceTimersByTimeAsync(0);
    expect(minecraft.chatLog).toEqual([]);
    settleSmelt?.();
    await expect(smelting).resolves.toEqual({ status: "failed", reason: "action timed out" });
    await expect(afterSmelt).resolves.toEqual({ status: "completed" });
  });

  it.each([
    [1, 70_000],
    [8, 110_000],
    [64, 670_000],
    [1_000, 670_000],
  ] as const)(
    "allows %i smelting item(s) to run for %i ms before timing out",
    async (count, timeout) => {
      vi.useFakeTimers();
      const minecraft = new FakeMinecraftPort();
      let aborted = false;
      minecraft.smeltItem = (_itemName, _count, signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(abortError());
          });
        });
      const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
      const smelting = executor.execute(
        { kind: "smelt_item", itemName: "iron_ore", count },
        context,
      );

      await vi.advanceTimersByTimeAsync(timeout - 1);
      expect(aborted).toBe(false);
      expect(executor.pendingCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(1);
      await expect(smelting).resolves.toEqual({ status: "failed", reason: "action timed out" });
      expect(aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("treats synchronous and asynchronous AbortError results as cancelled", async () => {
    const minecraft = new FakeMinecraftPort();
    minecraft.moveTo = () => {
      throw abortError();
    };
    minecraft.followOwner = async () => {
      throw abortError();
    };
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });

    await expect(
      executor.execute({ kind: "move_to", position: { x: 30, y: 64, z: 0 } }, context),
    ).resolves.toEqual({
      status: "cancelled",
    });
    await expect(executor.execute({ kind: "follow_owner", distance: 2 }, context)).resolves.toEqual(
      {
        status: "cancelled",
      },
    );
  });

  it("never retries actions inside ActionExecutor", async () => {
    const minecraft = new FakeMinecraftPort();
    let moves = 0;
    minecraft.moveTo = async () => {
      moves += 1;
      throw new Error("temporary navigation failure");
    };
    let places = 0;
    minecraft.placeBlock = async () => {
      places += 1;
      throw new Error("placement failure");
    };
    let crafts = 0;
    minecraft.craftItem = async () => {
      crafts += 1;
      throw new Error("craft failure");
    };
    let smelts = 0;
    minecraft.smeltItem = async () => {
      smelts += 1;
      throw new Error("smelt failure");
    };
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });

    await executor.execute({ kind: "move_to", position: { x: 30, y: 64, z: 0 } }, context);
    await executor.execute(
      { kind: "place_block", blockName: "stone", position: { x: 30, y: 64, z: 0 } },
      context,
    );
    await executor.execute({ kind: "craft_item", itemName: "stick", count: 1 }, context);
    await executor.execute({ kind: "smelt_item", itemName: "iron_ingot", count: 1 }, context);

    expect(moves).toBe(1);
    expect(places).toBe(1);
    expect(crafts).toBe(1);
    expect(smelts).toBe(1);
  });

  it("dispatches each action to its narrow Minecraft port method", async () => {
    const minecraft = new FakeMinecraftPort();
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const actions: GameAction[] = [
      { kind: "say", message: "hello" },
      { kind: "move_to", position: { x: 1, y: 2, z: 3 } },
      { kind: "follow_owner", distance: 4 },
      { kind: "look_at", position: { x: 5, y: 6, z: 7 } },
      { kind: "jump" },
      { kind: "dig_block", position: { x: 8, y: 9, z: 10 }, blockName: "stone" },
      { kind: "place_block", position: { x: 11, y: 12, z: 13 }, blockName: "dirt" },
      { kind: "craft_item", itemName: "stick", count: 2 },
      { kind: "smelt_item", itemName: "iron_ingot", count: 3 },
      { kind: "collect_dropped", entityId: 4 },
      { kind: "equip_item", itemName: "iron_helmet", destination: "head" },
      { kind: "attack_hostile", entityId: 5 },
      { kind: "approach_food_fish", entityId: 6 },
      { kind: "attack_food_fish", entityId: 6 },
      { kind: "wait", milliseconds: 6 },
      { kind: "fish" },
      { kind: "consume_item", itemName: "bread" },
      { kind: "sleep_in_bed", position: { x: 14, y: 15, z: 16 } },
      { kind: "wake_up" },
      { kind: "till_soil", position: { x: 17, y: 18, z: 19 } },
      {
        kind: "plant_crop",
        position: { x: 20, y: 21, z: 22 },
        seedName: "wheat_seeds",
      },
      { kind: "harvest_crop", position: { x: 23, y: 24, z: 25 }, cropName: "wheat" },
    ];

    for (const action of actions)
      await expect(executor.execute(action, context)).resolves.toEqual({ status: "completed" });

    expect(minecraft.chatLog).toEqual(["hello"]);
    expect(minecraft.calls).toEqual([
      { method: "moveTo", args: [{ x: 1, y: 2, z: 3 }] },
      { method: "followOwner", args: ["TestOwner", 4] },
      { method: "lookAt", args: [{ x: 5, y: 6, z: 7 }] },
      { method: "jump", args: [] },
      { method: "digBlock", args: [{ x: 8, y: 9, z: 10 }, "stone"] },
      { method: "placeBlock", args: [{ x: 11, y: 12, z: 13 }, "dirt"] },
      { method: "craftItem", args: ["stick", 2] },
      { method: "smeltItem", args: ["iron_ingot", 3] },
      { method: "collectDropped", args: [4] },
      { method: "equipItem", args: ["iron_helmet", "head"] },
      { method: "attackHostile", args: [5] },
      { method: "approachFoodFish", args: [6] },
      { method: "attackFoodFish", args: [6] },
      { method: "wait", args: [6] },
      { method: "fish", args: [] },
      { method: "consumeItem", args: ["bread"] },
      { method: "sleepInBed", args: [{ x: 14, y: 15, z: 16 }] },
      { method: "wakeUp", args: [] },
      { method: "tillSoil", args: [{ x: 17, y: 18, z: 19 }] },
      { method: "plantCrop", args: [{ x: 20, y: 21, z: 22 }, "wheat_seeds"] },
      { method: "harvestCrop", args: [{ x: 23, y: 24, z: 25 }, "wheat"] },
    ]);
  });

  it("executes only the stored confirmed action once and cannot be substituted or replayed", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    const safety = new SafetyEngine(confirmations, undefined, () => true);
    const executor = confirmedExecutor(minecraft, safety, confirmations);
    const decision = safety.evaluate(
      { kind: "move_to", position: { x: 300, y: 64, z: 0 } },
      { ...context, taskLease, reservedHorizontalTravel: 300 },
    );
    if (decision.kind !== "confirm") throw new Error("expected travel confirmation");

    const result = await executor.executeConfirmed(decision.confirmationId, context, taskLease);

    expect(result).toEqual({ status: "completed" });
    expect(minecraft.calls).toEqual([{ method: "moveTo", args: [{ x: 300, y: 64, z: 0 }] }]);
    await expect(
      executor.executeConfirmed(decision.confirmationId, context, taskLease),
    ).resolves.toEqual({
      status: "confirmation_invalid",
      reason: "missing",
    });
  });

  it("never treats a prepaid generic safety confirmation as approval for ore mining", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    const executor = confirmedExecutor(
      minecraft,
      new SafetyEngine(confirmations, undefined, () => true),
      confirmations,
    );
    const ticket = confirmations.createGameAction(
      "generic dig",
      { kind: "dig_block", blockName: "coal_ore", position: { x: 34, y: 64, z: 1 } },
      taskLease,
      0,
      { toolCalls: 1, blockChanges: 1 },
    );
    await expect(
      executor.executeConfirmed(ticket.id, { ...context, taskLease }, taskLease),
    ).resolves.toMatchObject({
      status: "denied",
      reason: expect.stringContaining("逐批确认"),
    });
    await expect(executor.executeConfirmed(ticket.id, context, taskLease)).resolves.toEqual({
      status: "confirmation_invalid",
      reason: "missing",
    });
    expect(minecraft.calls.some((c) => c.method === "digBlock")).toBe(false);
  });

  it("does not consume another task's confirmation and executes it once for the live owner task", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    const executor = new ActionExecutor(
      minecraft,
      {
        evaluate: () => ({ kind: "allow" }),
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      confirmations,
      () => "TestOwner",
      undefined,
      {
        isLeaseLive: (lease) =>
          lease.id === taskLease.id && lease.startedAt === taskLease.startedAt,
        reserveAdditionalTravel: () => {
          throw new Error("no additional travel expected");
        },
      },
    );
    const ticket = confirmations.createGameAction(
      "stored",
      { kind: "say", message: "confirmed" },
      taskLease,
    );
    const otherLease = { id: "task-lease-b", startedAt: taskLease.startedAt };

    await expect(executor.executeConfirmed(ticket.id, context, otherLease)).resolves.toEqual({
      status: "confirmation_invalid",
      reason: "wrong_task",
    });
    expect(confirmations.hasGameActions(taskLease)).toBe(true);
    expect(minecraft.chatLog).toEqual([]);

    await expect(executor.executeConfirmed(ticket.id, context, taskLease)).resolves.toEqual({
      status: "completed",
    });
    await expect(executor.executeConfirmed(ticket.id, context, taskLease)).resolves.toEqual({
      status: "confirmation_invalid",
      reason: "missing",
    });
    expect(minecraft.chatLog).toEqual(["confirmed"]);
  });

  it("does not dispatch a consumed confirmation after its task capability becomes stale", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    let live = true;
    const executor = new ActionExecutor(
      minecraft,
      {
        evaluate: () => ({ kind: "allow" }),
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      confirmations,
      () => "TestOwner",
      undefined,
      {
        isLeaseLive: () => live,
        reserveAdditionalTravel: () => {
          throw new Error("no additional travel expected");
        },
      },
    );
    const ticket = confirmations.createGameAction(
      "stored",
      { kind: "say", message: "must not dispatch" },
      taskLease,
    );

    const pending = executor.executeConfirmed(ticket.id, context, taskLease);
    live = false;

    await expect(pending).resolves.toEqual({ status: "cancelled" });
    expect(minecraft.chatLog).toEqual([]);
  });

  it("reports expired confirmed IDs without calling Minecraft", async () => {
    let now = new Date("2026-07-25T00:00:00Z");
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore(() => now);
    const safety: ActionSafety = {
      evaluate: () => ({ kind: "allow" }),
      evaluatePermanent: () => ({ kind: "allow" }),
    };
    const executor = confirmedExecutor(minecraft, safety, confirmations);
    const ticket = confirmations.createGameAction(
      "wait",
      { kind: "wait", milliseconds: 1 },
      taskLease,
    );
    now = new Date("2026-07-25T00:02:00Z");

    await expect(executor.executeConfirmed(ticket.id, context, taskLease)).resolves.toEqual({
      status: "confirmation_invalid",
      reason: "expired",
    });
    expect(minecraft.calls).toEqual([]);
  });

  it("contains permanent safety exceptions after consuming a confirmation", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    const safety: ActionSafety = {
      evaluate: () => ({ kind: "allow" }),
      evaluatePermanent: () => {
        throw new Error("permanent safety failed");
      },
    };
    const executor = confirmedExecutor(minecraft, safety, confirmations);
    const ticket = confirmations.createGameAction(
      "confirmed",
      { kind: "say", message: "stored" },
      taskLease,
    );
    const failed = executor.executeConfirmed(ticket.id, context, taskLease);
    let result: string | undefined;
    void failed.then((value) => {
      result = value.status;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(result).toBe("failed");
    await expect(failed).resolves.toEqual({
      status: "failed",
      reason: "Error: permanent safety failed",
    });
    await expect(executor.executeConfirmed(ticket.id, context, taskLease)).resolves.toEqual({
      status: "confirmation_invalid",
      reason: "missing",
    });
    expect(minecraft.calls).toEqual([]);
    expect(executor.pendingCount()).toBe(0);
  });

  it("converts confirmation-store exceptions into failed action results", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    vi.spyOn(confirmations, "allowGameAction").mockImplementation(() => {
      throw new Error("confirmation storage failed");
    });
    const executor = confirmedExecutor(
      minecraft,
      {
        evaluate: () => ({ kind: "allow" }),
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      confirmations,
    );

    expect(() => executor.executeConfirmed(1, context, taskLease)).not.toThrow();
    await expect(executor.executeConfirmed(1, context, taskLease)).resolves.toEqual({
      status: "failed",
      reason: "Error: confirmation storage failed",
    });
    expect(executor.pendingCount()).toBe(0);
    expect(minecraft.calls).toEqual([]);
  });

  it("keeps non-game confirmations pending and rechecks permanent safety before execution", async () => {
    const minecraft = new FakeMinecraftPort();
    const confirmations = new ConfirmationStore();
    const executor = confirmedExecutor(minecraft, new SafetyEngine(confirmations), confirmations);
    const memory = confirmations.create("clear", { kind: "memory_clear" });
    const tnt = confirmations.createGameAction(
      "seeded",
      { kind: "place_block", blockName: "tnt", position: { x: 30, y: 64, z: 0 } },
      taskLease,
    );
    const spawn = confirmations.createGameAction(
      "seeded",
      { kind: "dig_block", blockName: "stone", position: { x: 1, y: 64, z: 1 } },
      taskLease,
    );
    const protectedTarget = confirmations.createGameAction(
      "seeded",
      { kind: "attack_hostile", entityId: 9 },
      taskLease,
    );

    await expect(executor.executeConfirmed(memory.id, context, taskLease)).resolves.toEqual({
      status: "confirmation_invalid",
      reason: "wrong_operation",
    });
    expect(confirmations.allow(memory.id)).toEqual({
      ok: true,
      operation: { kind: "memory_clear" },
    });
    await expect(executor.executeConfirmed(tnt.id, context, taskLease)).resolves.toEqual({
      status: "denied",
      reason: "TNT is permanently forbidden",
    });
    await expect(executor.executeConfirmed(spawn.id, context, taskLease)).resolves.toEqual({
      status: "denied",
      reason: "Spawn protection radius is 16 blocks",
    });
    await expect(
      executor.executeConfirmed(
        protectedTarget.id,
        { ...context, protectedTarget: "villager" },
        taskLease,
      ),
    ).resolves.toEqual({
      status: "denied",
      reason: "Attacking a villager is permanently forbidden",
    });
    expect(minecraft.calls).toEqual([]);
  });

  it("publishes each real failed action once without listener errors changing the result", async () => {
    const minecraft = new FakeMinecraftPort();
    minecraft.moveTo = async () => {
      throw new Error("path blocked");
    };
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const failures: string[] = [];
    const unsubscribeThrowing = executor.onResult(() => {
      throw new Error("observer failed");
    });
    const unsubscribeRecording = executor.onResult((result) => {
      if (result.status === "failed") failures.push(result.reason);
    });

    await expect(
      executor.execute({ kind: "move_to", position: { x: 30, y: 64, z: 0 } }, context),
    ).resolves.toEqual({ status: "failed", reason: "Error: path blocked" });
    expect(failures).toEqual(["Error: path blocked"]);

    unsubscribeThrowing();
    unsubscribeRecording();
    await executor.execute({ kind: "move_to", position: { x: 31, y: 64, z: 0 } }, context);
    expect(failures).toEqual(["Error: path blocked"]);
  });

  it("publishes frozen defensive result copies that observers cannot mutate", async () => {
    const minecraft = new FakeMinecraftPort();
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    let firstView: Readonly<{ status: string }> | undefined;
    let laterView: Readonly<{ status: string }> | undefined;
    executor.onResult((result) => {
      firstView = result;
      (result as { status: string }).status = "failed";
    });
    executor.onResult((result) => {
      laterView = result;
    });

    const callerResult = await executor.execute({ kind: "say", message: "safe" }, context);

    expect(callerResult).toEqual({ status: "completed" });
    expect(laterView).toEqual({ status: "completed" });
    expect(Object.isFrozen(firstView)).toBe(true);
    expect(Object.isFrozen(laterView)).toBe(true);
    expect(firstView).not.toBe(laterView);
    expect(laterView).not.toBe(callerResult);
  });

  it("does not expose mutable fake-port read model state", async () => {
    const minecraft = new FakeMinecraftPort();
    const inspected: InspectedBlock = {
      name: "wheat",
      position: { x: 1, y: 64, z: 2 },
      properties: { age: 7 },
    };
    const furnace: FurnaceSnapshot = {
      position: { x: 3, y: 64, z: 4 },
      input: { name: "raw_cod", count: 1 },
      fuel: { name: "coal", count: 1 },
      output: null,
      progress: 0.5,
    };
    minecraft.inspectBlockResult = inspected;
    minecraft.findBlocksResult = { blocks: [inspected], truncated: false };
    minecraft.furnaceSnapshotResult = furnace;

    const firstBlock = await minecraft.inspectBlock(inspected.position);
    const firstSearch = await minecraft.findBlocks({
      names: ["wheat"],
      maxDistance: 16,
      maxResults: 8,
    });
    const firstFurnace = await minecraft.furnaceSnapshot(furnace.position);
    (firstBlock as { position: { x: number } }).position.x = 99;
    (firstSearch as unknown as { blocks: Array<{ name: string }> }).blocks[0]!.name = "stone";
    (firstFurnace as { progress: number }).progress = 1;

    expect(await minecraft.inspectBlock(inspected.position)).toEqual(inspected);
    expect(
      await minecraft.findBlocks({ names: ["wheat"], maxDistance: 16, maxResults: 8 }),
    ).toEqual({ blocks: [inspected], truncated: false } satisfies BlockSearchResult);
    expect(await minecraft.furnaceSnapshot(furnace.position)).toEqual(furnace);
  });

  it("does not expose mutable fake-port living action deltas", async () => {
    const minecraft = new FakeMinecraftPort();
    const fishResult: InventoryDelta = {
      added: [{ name: "cod", count: 1 }],
      removed: [],
    };
    const consumeResult: FoodDelta = {
      healthBefore: 18,
      healthAfter: 18,
      foodBefore: 12,
      foodAfter: 17,
    };
    minecraft.fishResult = fishResult;
    minecraft.consumeItemResult = consumeResult;
    const signal = new AbortController().signal;

    const firstFish = await minecraft.fish(signal);
    const firstConsume = await minecraft.consumeItem("bread", signal);
    (firstFish as unknown as { added: Array<{ count: number }> }).added[0]!.count = 99;
    (firstConsume as { foodAfter: number }).foodAfter = 0;

    expect(await minecraft.fish(signal)).toEqual(fishResult);
    expect(await minecraft.consumeItem("bread", signal)).toEqual(consumeResult);
  });

  it("reports spoken say lines to the observer only after the port call succeeds", async () => {
    const minecraft = new FakeMinecraftPort();
    const observed: string[] = [];
    const safety: ActionSafety = {
      evaluate: () => ({ kind: "allow" }),
      evaluatePermanent: () => ({ kind: "allow" }),
    };
    const executor = new ActionExecutor(
      minecraft,
      safety,
      new ConfirmationStore(),
      () => "TestOwner",
      undefined,
      undefined,
      undefined,
      (message) => observed.push(message),
    );

    await expect(executor.execute({ kind: "say", message: "第一句" }, context)).resolves.toEqual({
      status: "completed",
    });
    expect(observed).toEqual(["第一句"]);

    minecraft.say = async () => {
      throw new Error("chat unavailable");
    };
    await expect(executor.execute({ kind: "say", message: "第二句" }, context)).resolves.toEqual({
      status: "failed",
      reason: "Error: chat unavailable",
    });
    expect(observed).toEqual(["第一句"]);

    minecraft.say = async () => undefined;
    const failingObserver = new ActionExecutor(
      minecraft,
      safety,
      new ConfirmationStore(),
      () => "TestOwner",
      undefined,
      undefined,
      undefined,
      () => {
        throw new Error("observer failed");
      },
    );
    await expect(
      failingObserver.execute({ kind: "say", message: "第三句" }, context),
    ).resolves.toEqual({ status: "completed" });
  });
});

describe("bounded action cleanup", () => {
  const allow: ActionSafety = {
    evaluate: () => ({ kind: "allow" }),
    evaluatePermanent: () => ({ kind: "allow" }),
  };

  it.each(["stop", "timeout"] as const)(
    "answers once on %s without releasing an unresponsive port or replaying work",
    async (cause) => {
      vi.useFakeTimers();
      const minecraft = new FakeMinecraftPort();
      const gate = deferred<void>();
      const consume = vi.spyOn(minecraft, "consumeItem").mockImplementation(async () => {
        await gate.promise;
        if (cause === "stop") throw new Error("old session failure");
        return { healthBefore: 20, healthAfter: 20, foodBefore: 3, foodAfter: 8 };
      });
      const observeFoodDelta = vi.fn();
      const settle = vi.fn(async () => {});
      const executor = new ActionExecutor(
        minecraft,
        allow,
        new ConfirmationStore(),
        () => "TestOwner",
        undefined,
        undefined,
        {
          prepare: async () => ({ allowed: true, observeFoodDelta, settle }),
        },
      );
      const release = vi.fn();
      executor.observeRunning(() => release);
      const observed = vi.fn();
      const published = vi.fn();
      executor.onActionResult(observed);
      executor.onResult(published);
      const action = { kind: "consume_item", itemName: "bread" } as const;
      const running = executor.execute(action, { ...context, taskLease, worldGeneration: 7 });
      const idle = vi.fn();
      void executor.waitForIdle().then(
        () => idle("idle"),
        (error: Error) => idle(error.message),
      );
      await vi.advanceTimersByTimeAsync(cause === "timeout" ? 10_000 : 0);
      if (cause === "stop") executor.stopAll();
      expect(consume.mock.calls[0]?.[1].aborted).toBe(true);
      const queued = executor.execute({ kind: "jump" }, context);
      await vi.advanceTimersByTimeAsync(1_499);
      expect(published).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(executor.pendingCount()).toBe(0);
      const outcome =
        cause === "stop"
          ? { status: "cancelled" }
          : { status: "failed", reason: "action timed out", worldMutated: true };
      await expect(running).resolves.toEqual(outcome);
      expect(observed).toHaveBeenCalledWith({
        action,
        taskLease,
        worldGeneration: 7,
        result: outcome,
      });
      await expect(queued).resolves.toEqual({ status: "cancelled" });
      expect(consume).toHaveBeenCalledOnce();
      expect(settle).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
      expect(idle).toHaveBeenCalledExactlyOnceWith("ACTION_CLEANUP_PENDING");
      expect(executor.isBusy()).toBe(true);
      await expect(executor.waitForIdle()).rejects.toThrow("ACTION_CLEANUP_PENDING");
      await expect(executor.execute(action, context)).resolves.toEqual({
        status: "denied",
        reason: "ACTION_CLEANUP_PENDING",
      });
      expect(consume).toHaveBeenCalledOnce();
      executor.stopAll();
      gate.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await executor.waitForIdle();
      expect(executor.isBusy()).toBe(false);
      expect(observeFoodDelta).not.toHaveBeenCalled();
      expect(settle).toHaveBeenCalledExactlyOnceWith(outcome, true);
      expect(release).toHaveBeenCalledOnce();
      expect(observed).toHaveBeenCalledTimes(3);
      expect(published).toHaveBeenCalledTimes(3);
      expect(minecraft.calls.some((call) => call.method === "jump")).toBe(false);
      await expect(executor.execute({ kind: "jump" }, context)).resolves.toEqual({
        status: "completed",
      });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["prepare", "settle"] as const)(
    "retains one physical settlement when %s ignores the deadline",
    async (stage) => {
      vi.useFakeTimers();
      const minecraft = new FakeMinecraftPort();
      const gate = deferred<void>();
      const settle = vi.fn(async () => {
        if (stage === "settle") await gate.promise;
      });
      const executor = new ActionExecutor(
        minecraft,
        allow,
        new ConfirmationStore(),
        () => "TestOwner",
        undefined,
        undefined,
        {
          prepare: async () => {
            if (stage === "prepare") await gate.promise;
            return { allowed: true, settle };
          },
        },
      );
      const published = vi.fn();
      executor.onResult(published);
      const result = executor.execute({ kind: "jump" }, context);
      await vi.advanceTimersByTimeAsync(11_500);
      expect(published).toHaveBeenCalledExactlyOnceWith({
        status: "failed",
        reason: "action timed out",
      });
      await expect(result).resolves.toEqual({ status: "failed", reason: "action timed out" });
      expect(executor.isBusy()).toBe(true);
      expect(settle).toHaveBeenCalledTimes(stage === "prepare" ? 0 : 1);
      gate.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await executor.waitForIdle();
      expect(settle).toHaveBeenCalledExactlyOnceWith(
        { status: stage === "prepare" ? "cancelled" : "completed" },
        stage === "settle",
      );
      expect(published).toHaveBeenCalledOnce();
      expect(minecraft.calls.filter((call) => call.method === "jump")).toHaveLength(
        stage === "prepare" ? 0 : 1,
      );
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["prepare", "settle"] as const)(
    "does not mislabel a %s timeout as an owner cancellation when cleanup finishes promptly",
    async (stage) => {
      vi.useFakeTimers();
      const gate = deferred<void>();
      const minecraft = new FakeMinecraftPort();
      const executor = new ActionExecutor(
        minecraft,
        allow,
        new ConfirmationStore(),
        () => "TestOwner",
        undefined,
        undefined,
        {
          prepare: async () => {
            if (stage === "prepare") await gate.promise;
            return {
              allowed: true,
              settle: async () => {
                if (stage === "settle") await gate.promise;
              },
            };
          },
        },
      );
      const result = executor.execute({ kind: "jump" }, context);
      await vi.advanceTimersByTimeAsync(10_100);
      gate.resolve();
      await expect(result).resolves.toEqual({ status: "failed", reason: "action timed out" });
      await executor.waitForIdle();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("keeps a stopped generation's timeout from failing the replacement task during cleanup", async () => {
    vi.useFakeTimers();
    const gate = deferred<void>();
    const minecraft = new FakeMinecraftPort();
    minecraft.jump = () => gate.promise;
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const result = executor.execute({ kind: "jump" }, context);
    await vi.advanceTimersByTimeAsync(10_100);
    executor.stopAll();
    const published = vi.fn();
    executor.onResult(published);
    gate.resolve();
    await expect(result).resolves.toEqual({ status: "cancelled" });
    await executor.waitForIdle();
    expect(published).toHaveBeenCalledExactlyOnceWith({ status: "cancelled" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not publish a late wake failure into a new session", async () => {
    vi.useFakeTimers();
    const gate = deferred<void>();
    let first = true;
    const minecraft = Object.assign(new FakeMinecraftPort(), {
      cancelSleep: () =>
        first
          ? gate.promise.then(() => {
              throw new Error("stale wake");
            })
          : undefined,
    });
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    executor.stopAll();
    await vi.advanceTimersByTimeAsync(1_500);
    first = false;
    executor.stopAll();
    const published = vi.fn();
    executor.onResult(published);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await executor.waitForIdle();
    expect(published).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a retained sleep cleanup isolated across repeated stops", async () => {
    vi.useFakeTimers();
    const gate = deferred<void>();
    const minecraft = Object.assign(new FakeMinecraftPort(), { cancelSleep: () => gate.promise });
    const executor = createActionExecutorHarness(minecraft, { kind: "allow" });
    executor.stopAll();
    await vi.advanceTimersByTimeAsync(1000);
    executor.stopAll();
    const queued = executor.execute({ kind: "jump" }, context);
    await vi.advanceTimersByTimeAsync(500);
    expect(executor.pendingCount()).toBe(0);
    await expect(queued).resolves.toEqual({ status: "cancelled" });
    await expect(executor.waitForIdle()).rejects.toThrow("ACTION_CLEANUP_PENDING");
    expect(executor.isBusy()).toBe(true);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await executor.waitForIdle();
    expect(executor.isBusy()).toBe(false);
    expect(minecraft.calls).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not write a late chat acknowledgement into the replacement session", async () => {
    vi.useFakeTimers();
    const gate = deferred<void>();
    const minecraft = new FakeMinecraftPort();
    minecraft.say = () => gate.promise;
    const transcript = vi.fn();
    const executor = new ActionExecutor(
      minecraft,
      allow,
      new ConfirmationStore(),
      () => "TestOwner",
      undefined,
      undefined,
      undefined,
      transcript,
    );
    const result = executor.execute({ kind: "say", message: "old" }, context);
    await vi.advanceTimersByTimeAsync(10_500);
    executor.stopAll();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(executor.pendingCount()).toBe(0);
    await expect(result).resolves.toEqual({ status: "cancelled" });
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await executor.waitForIdle();
    expect(transcript).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
