import { describe, expect, it, vi } from "vitest";
import { ActionExecutor, type ActionResult } from "../../src/actions/actionExecutor.js";
import { CompanionActionQueue } from "../../src/actions/actionQueue.js";
import { QueuedActionRunner } from "../../src/actions/queuedActionRunner.js";
import type { GameAction } from "../../src/domain/types.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import type { SafetyContext } from "../../src/safety/safetyEngine.js";
import type { TaskLease } from "../../src/safety/taskBudget.js";
import { createActionExecutorHarness } from "../support/actionExecutorHarness.js";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  return {
    promise: new Promise<T>((next, fail) => {
      resolve = next;
      reject = fail;
    }),
    resolve: (value) => resolve(value),
    reject: (reason) => reject(reason),
  };
}

function queue(): CompanionActionQueue {
  let next = 0;
  return new CompanionActionQueue({
    createId: () => `queue-${++next}`,
    now: () => new Date("2026-08-15T00:00:00.000Z"),
  });
}

function observingQueuedExecutor(executor: ActionExecutor): {
  readonly executor: {
    execute(...args: Parameters<ActionExecutor["execute"]>): Promise<ActionResult>;
    stopAll(...args: Parameters<ActionExecutor["stopAll"]>): void;
  };
  readonly actions: readonly GameAction[];
  readonly registrations: readonly Promise<ActionResult>[];
} {
  const actions: GameAction[] = [];
  const registrations: Promise<ActionResult>[] = [];
  return {
    executor: {
      execute: (...args) => {
        actions.push(args[0]);
        const result = executor.execute(...args);
        registrations.push(result);
        return result;
      },
      stopAll: (...args) => executor.stopAll(...args),
    },
    actions,
    registrations,
  };
}

async function flushUnhandledRejectionTurn(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

const taskLease: TaskLease = { id: "task-a", startedAt: 1_000 };
const safetyContext: SafetyContext = {
  owner: { x: 0, y: 64, z: 0 },
};

describe("QueuedActionRunner", () => {
  it.each(["resolved", "rejected"] as const)(
    "ignores a %s safety provider after the service directly cancels the claim",
    async (outcome) => {
      const queue = new CompanionActionQueue({ createId: () => "queue-1", now: () => new Date() });
      const provider = deferred<void>();
      const started = deferred<void>();
      const execute = vi.fn(async () => ({ status: "completed" as const }));
      const runner = new QueuedActionRunner({
        queue,
        executor: { execute, stopAll: () => undefined },
        executionContext: () => ({ taskLease, worldGeneration: 1 }),
        safetyContextProvider: async () => {
          started.resolve();
          await provider.promise;
          if (outcome === "rejected") throw new Error("snapshot failed");
          return safetyContext;
        },
      });
      const event = vi.fn();
      runner.subscribe(event);
      runner.start();
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: "跳跃",
        trustedObservationKey: "observation-a",
      });
      await started.promise;
      queue.cancelTask(taskLease, "task outcome finished");
      provider.resolve();
      await runner.waitForIdle();
      runner.resumeAfterReplan(taskLease, 1);
      await runner.waitForIdle();
      expect(execute).not.toHaveBeenCalled();
      expect(event).not.toHaveBeenCalled();
      expect(queue.snapshot().items[0]).toMatchObject({
        status: "cancelled",
        reason: "task outcome finished",
      });
    },
  );

  it.each(["completed", "confirmation_required", "retryable", "rejected"] as const)(
    "discards a late %s result without settling, retrying or starving a replacement task",
    async (outcome) => {
      let id = 0;
      let current = taskLease;
      const queue = new CompanionActionQueue({
        createId: () => "queue-" + ++id,
        now: () => new Date(),
      });
      const first = deferred<void>();
      const started = deferred<void>();
      const execute = vi.fn(async (action: GameAction): Promise<ActionResult> => {
        if (action.kind !== "jump") return { status: "completed" };
        started.resolve();
        await first.promise;
        if (outcome === "rejected") throw new Error("late rejection");
        if (outcome === "retryable")
          return { status: "failed", worldMutated: false, reason: "late failure" };
        if (outcome === "confirmation_required")
          return { status: outcome, confirmationId: 1, reason: "late permission" };
        return { status: "completed" };
      });
      const runner = new QueuedActionRunner({
        queue,
        executor: { execute, stopAll: () => undefined },
        executionContext: () => ({ taskLease: current, worldGeneration: 1, safetyContext }),
      });
      const events: unknown[] = [];
      const completed = vi.fn();
      runner.subscribe((event) => events.push(event));
      runner.subscribeCompletedAction(completed);
      runner.start();
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: "跳跃",
        trustedObservationKey: "observation-a",
      });
      await started.promise;
      queue.cancelTask(taskLease, "task replaced");
      current = { id: "task-b", startedAt: 2_000 };
      const replacement = { kind: "wait" as const, milliseconds: 50 };
      queue.enqueue({
        taskLease: current,
        worldGeneration: 1,
        action: replacement,
        summary: "等待",
        trustedObservationKey: "observation-b",
      });
      first.resolve();
      await runner.waitForIdle();
      expect(queue.snapshot().items.map((item) => item.status)).toEqual(["cancelled", "completed"]);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(completed.mock.calls).toEqual([[{ taskLease: current, action: replacement }]]);
      expect(events).toEqual([{ kind: "batch_completed", taskLease: current }]);
    },
  );

  it("checks the claim again if a retry observer synchronously cancels the task", async () => {
    const queue = new CompanionActionQueue({ createId: () => "queue-1", now: () => new Date() });
    const execute = vi.fn(async () => ({
      status: "failed" as const,
      worldMutated: false as const,
      reason: "retry",
    }));
    const runner = new QueuedActionRunner({
      queue,
      executor: { execute, stopAll: () => undefined },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    queue.subscribe(({ item }) => {
      if (item.status === "running" && item.retryCount === 1)
        queue.cancelTask(taskLease, "stopped");
    });
    const events = vi.fn();
    runner.subscribe(events);
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    await runner.waitForIdle();
    expect(execute).toHaveBeenCalledOnce();
    expect(events).not.toHaveBeenCalled();
    expect(queue.snapshot().items[0]?.status).toBe("cancelled");
  });

  it("passes the real queued task and already charged crop costs to dispatch without charging twice", async () => {
    const actionQueue = queue();
    const minecraft = new FakeMinecraftPort();
    const contexts: SafetyContext[] = [];
    const executor = new ActionExecutor(
      minecraft,
      {
        evaluate: (_action, context) => {
          contexts.push(context);
          return { kind: "allow" };
        },
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      new (await import("../../src/safety/confirmationStore.js")).ConfirmationStore(),
      () => "TestOwner",
    );
    const runner = new QueuedActionRunner({
      queue: actionQueue,
      executor,
      executionContext: () => ({
        taskLease,
        worldGeneration: 1,
        safetyContext: {
          ...safetyContext,
          prepaidActionCosts: { toolCalls: 0, blockChanges: 0 },
          taskLease: { id: "untrusted-stale", startedAt: 0 },
        },
      }),
    });
    runner.start();
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "harvest_crop", position: { x: 20, y: 64, z: 0 }, cropName: "wheat" },
      summary: "收获",
      trustedObservationKey: "current-observation",
    });
    await runner.waitForIdle();
    expect(contexts[0]).toMatchObject({
      taskLease,
      prepaidActionCosts: { toolCalls: 1, blockChanges: 1 },
      worldGeneration: 1,
    });
    expect(minecraft.calls.filter((call) => call.method === "harvestCrop")).toHaveLength(1);
  });

  it("aborts the running action before marking the task suspended", async () => {
    const queue = new CompanionActionQueue({
      createId: (() => {
        let next = 0;
        return () => `queue-${++next}`;
      })(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const result = deferred<ActionResult>();
    const order: string[] = [];
    const executor = {
      execute: (_action: GameAction, _context: SafetyContext) => result.promise,
      stopAll: () => {
        order.push("executor_stopped");
        result.resolve({ status: "cancelled" });
      },
    };
    queue.subscribe((event) => {
      if (event.item.status === "suspended") order.push("queue_suspended");
    });
    const runner = new QueuedActionRunner({
      queue,
      executor,
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "wait", milliseconds: 10_000 },
      summary: "等待",
      trustedObservationKey: "observation-a",
    });
    await vi.waitFor(() => expect(queue.snapshot().items[0]?.status).toBe("running"));

    runner.suspend(taskLease, "owner_message");
    await runner.waitForIdle();

    expect(order).toEqual(["executor_stopped", "queue_suspended"]);
    expect(queue.snapshot().items[0]?.status).toBe("suspended");
  });

  it("consumes queued physical actions in FIFO order before becoming idle", async () => {
    const queue = new CompanionActionQueue({
      createId: (() => {
        let next = 0;
        return () => `queue-${++next}`;
      })(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const executed: GameAction[] = [];
    const events: unknown[] = [];
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async (action) => {
          executed.push(action);
          return { status: "completed" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.subscribe((event) => events.push(event));
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "wait", milliseconds: 500 },
      summary: "等待",
      trustedObservationKey: "observation-a",
    });

    await runner.waitForIdle();

    expect(executed).toEqual([{ kind: "jump" }, { kind: "wait", milliseconds: 500 }]);
    expect(queue.snapshot().items.map(({ status }) => status)).toEqual(["completed", "completed"]);
    expect(events).toEqual([{ kind: "batch_completed", taskLease }]);
  });

  it("stops the batch when an action fails", async () => {
    const queue = new CompanionActionQueue({
      createId: (() => {
        let next = 0;
        return () => `queue-${++next}`;
      })(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    let executions = 0;
    const events: unknown[] = [];
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => {
          executions += 1;
          return { status: "failed", reason: "path blocked" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.subscribe((event) => events.push(event));
    runner.start();
    for (const summary of ["第一项", "第二项"]) {
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary,
        trustedObservationKey: "observation-a",
      });
    }

    await runner.waitForIdle();

    expect(executions).toBe(1);
    expect(queue.snapshot().items.map(({ status }) => status)).toEqual(["failed", "waiting"]);
    expect(events).toEqual([{ kind: "action_failed", taskLease, reason: "path blocked" }]);
  });

  it.each([
    {
      name: "action failure",
      result: { status: "failed" as const, reason: "path blocked" },
      expectedEvent: { kind: "action_failed", taskLease, reason: "path blocked" },
    },
    {
      name: "budget boundary",
      result: { status: "failed" as const, reason: "task budget exhausted" },
      expectedEvent: {
        kind: "budget_boundary",
        taskLease,
        reason: "task budget exhausted",
      },
    },
  ])(
    "keeps the batch stopped after $name when an ordinary enqueue arrives during execution",
    async ({ result, expectedEvent }) => {
      const actionQueue = queue();
      const firstExecutionEntered = deferred<void>();
      const firstResult = deferred<ActionResult>();
      const executed: GameAction[] = [];
      const events: unknown[] = [];
      const runner = new QueuedActionRunner({
        queue: actionQueue,
        executor: {
          execute: async (action) => {
            executed.push(action);
            if (executed.length === 1) {
              firstExecutionEntered.resolve(undefined);
              return firstResult.promise;
            }
            return { status: "completed" };
          },
          stopAll: () => undefined,
        },
        executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
      });
      runner.subscribe((event) => events.push(event));
      for (const [action, summary] of [
        [{ kind: "jump" } as const, "首个动作"],
        [{ kind: "say", message: "must remain waiting" } as const, "依赖动作"],
      ] as const) {
        actionQueue.enqueue({
          taskLease,
          worldGeneration: 1,
          action,
          summary,
          trustedObservationKey: "observation-a",
        });
      }
      runner.start();

      await firstExecutionEntered.promise;
      actionQueue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "say", message: "ordinary enqueue while running" },
        summary: "运行期间追加动作",
        trustedObservationKey: "observation-b",
      });
      firstResult.resolve(result);
      await runner.waitForIdle();

      expect(executed).toEqual([{ kind: "jump" }]);
      expect(actionQueue.snapshot().items.map(({ status }) => status)).toEqual([
        "failed",
        "waiting",
        "waiting",
      ]);
      expect(events).toEqual([expectedEvent]);
    },
  );

  it("retries once only when failure proves the world did not mutate", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    let executions = 0;
    const events: unknown[] = [];
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => {
          executions += 1;
          return executions === 1
            ? { status: "failed", reason: "temporary transport failure", worldMutated: false }
            : { status: "completed" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.subscribe((event) => events.push(event));
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });

    await runner.waitForIdle();

    expect(executions).toBe(2);
    expect(queue.snapshot().items[0]).toMatchObject({ status: "completed", retryCount: 1 });
    expect(events).toEqual([{ kind: "batch_completed", taskLease }]);
  });

  it("fails after the single transport retry without a third attempt", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    let executions = 0;
    const events: unknown[] = [];
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => {
          executions += 1;
          return {
            status: "failed",
            reason: "temporary transport failure",
            worldMutated: false,
          };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.subscribe((event) => events.push(event));
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });

    await runner.waitForIdle();

    expect(executions).toBe(2);
    expect(queue.snapshot().items[0]).toMatchObject({
      status: "failed",
      retryCount: 1,
      reason: "temporary transport failure",
    });
    expect(events).toEqual([
      { kind: "action_failed", taskLease, reason: "temporary transport failure" },
    ]);
  });

  it("does not revive a cancelled task when the old action reports late success", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const result = deferred<ActionResult>();
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: () => result.promise,
        stopAll: () => result.resolve({ status: "completed" }),
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "wait", milliseconds: 10_000 },
      summary: "等待",
      trustedObservationKey: "observation-a",
    });
    await vi.waitFor(() => expect(queue.snapshot().items[0]?.status).toBe("running"));

    runner.cancelTask(taskLease, "owner_stop");
    await runner.waitForIdle();

    expect(queue.snapshot().items[0]).toMatchObject({
      status: "cancelled",
      reason: "owner_stop",
    });
  });

  it("resumes queued work only after the explicit replan gate", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    let executions = 0;
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => {
          executions += 1;
          return { status: "completed" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    queue.suspendTask(taskLease, "owner_message");
    runner.start();
    await runner.waitForIdle();
    expect(executions).toBe(0);

    runner.resumeAfterReplan(taskLease, 1);
    await runner.waitForIdle();

    expect(executions).toBe(1);
    expect(queue.snapshot().items[0]?.status).toBe("completed");
  });

  it("holds actions enqueued after suspension until the replan gate opens", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    let executions = 0;
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => {
          executions += 1;
          return { status: "completed" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.start();
    runner.suspend(taskLease, "owner_message");
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "暂停期间入队",
      trustedObservationKey: "observation-a",
    });

    await runner.waitForIdle();
    expect(executions).toBe(0);
    expect(queue.snapshot().items[0]?.status).toBe("waiting");

    runner.resumeAfterReplan(taskLease, 1);
    await runner.waitForIdle();
    expect(executions).toBe(1);
    expect(queue.snapshot().items[0]?.status).toBe("completed");
  });

  it("services a same-task resume requested while the stale pump is still running", async () => {
    const actionQueue = queue();
    const safetyContextRequested = deferred<void>();
    const providedSafetyContext = deferred<SafetyContext>();
    const executed: GameAction[] = [];
    const runner = new QueuedActionRunner({
      queue: actionQueue,
      executor: {
        execute: async (action) => {
          executed.push(action);
          return { status: "completed" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1 }),
      safetyContextProvider: async () => {
        safetyContextRequested.resolve(undefined);
        return providedSafetyContext.promise;
      },
    });
    runner.start();
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "权限前动作",
      trustedObservationKey: "observation-a",
    });

    await safetyContextRequested.promise;
    runner.suspend(taskLease, "farming permission requested");
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "say", message: "fresh replan action" },
      summary: "重规划后的动作",
      trustedObservationKey: "observation-b",
    });
    runner.resumeAfterReplan(taskLease, 1);
    providedSafetyContext.resolve(safetyContext);
    await runner.waitForIdle();

    expect(executed).toEqual([{ kind: "say", message: "fresh replan action" }]);
    expect(actionQueue.snapshot().items.map(({ status, reason }) => ({ status, reason }))).toEqual([
      { status: "cancelled", reason: "replan discarded interrupted action" },
      { status: "completed", reason: undefined },
    ]);
  });

  it("does not self-spin or run newly queued work while the task remains suspended", async () => {
    const actionQueue = queue();
    const safetyContextRequested = deferred<void>();
    const providedSafetyContext = deferred<SafetyContext>();
    const executed: GameAction[] = [];
    const runner = new QueuedActionRunner({
      queue: actionQueue,
      executor: {
        execute: async (action) => {
          executed.push(action);
          return { status: "completed" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1 }),
      safetyContextProvider: async () => {
        safetyContextRequested.resolve(undefined);
        return providedSafetyContext.promise;
      },
    });
    runner.start();
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "权限前动作",
      trustedObservationKey: "observation-a",
    });

    await safetyContextRequested.promise;
    runner.suspend(taskLease, "farming permission requested");
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "say", message: "held while suspended" },
      summary: "暂停期间的新动作",
      trustedObservationKey: "observation-b",
    });
    providedSafetyContext.resolve(safetyContext);
    await runner.waitForIdle();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(executed).toEqual([]);
    expect(actionQueue.snapshot().items.map(({ status }) => status)).toEqual([
      "suspended",
      "waiting",
    ]);
  });

  it("does not revive cancelled work when a retained resume wakeup is released", async () => {
    const actionQueue = queue();
    const safetyContextRequested = deferred<void>();
    const providedSafetyContext = deferred<SafetyContext>();
    const executed: GameAction[] = [];
    const runner = new QueuedActionRunner({
      queue: actionQueue,
      executor: {
        execute: async (action) => {
          executed.push(action);
          return { status: "completed" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1 }),
      safetyContextProvider: async () => {
        safetyContextRequested.resolve(undefined);
        return providedSafetyContext.promise;
      },
    });
    runner.start();
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "权限前动作",
      trustedObservationKey: "observation-a",
    });

    await safetyContextRequested.promise;
    runner.suspend(taskLease, "farming permission requested");
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "say", message: "cancelled replan action" },
      summary: "将被取消的新动作",
      trustedObservationKey: "observation-b",
    });
    runner.resumeAfterReplan(taskLease, 1);
    runner.cancelTask(taskLease, "owner_stop");
    providedSafetyContext.resolve(safetyContext);
    await runner.waitForIdle();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(executed).toEqual([]);
    expect(actionQueue.snapshot().items.map(({ status, reason }) => ({ status, reason }))).toEqual([
      { status: "cancelled", reason: "replan discarded interrupted action" },
      { status: "cancelled", reason: "owner_stop" },
    ]);
  });

  it("reports stale queued work when the world generation changes", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const events: unknown[] = [];
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => ({ status: "completed" }),
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 2, safetyContext }),
    });
    runner.subscribe((event) => events.push(event));
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "move_to", position: { x: 10, y: 64, z: 10 } },
      summary: "旧世界动作",
      trustedObservationKey: "observation-a",
    });

    await runner.waitForIdle();

    expect(queue.snapshot().items[0]?.status).toBe("cancelled");
    expect(events).toEqual([{ kind: "world_stale", taskLease }]);
  });

  it("reports one world-stale event for a batch of stale actions", async () => {
    const queue = new CompanionActionQueue({
      createId: (() => {
        let next = 0;
        return () => `queue-${++next}`;
      })(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const events: unknown[] = [];
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => ({ status: "completed" }),
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 2, safetyContext }),
    });
    runner.subscribe((event) => events.push(event));
    runner.start();
    for (const summary of ["旧动作一", "旧动作二"]) {
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary,
        trustedObservationKey: "observation-a",
      });
    }

    await runner.waitForIdle();

    expect(queue.snapshot().items.map(({ status }) => status)).toEqual(["cancelled", "cancelled"]);
    expect(events).toEqual([{ kind: "world_stale", taskLease }]);
  });

  it("reports task budget failures as a budget boundary", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const events: unknown[] = [];
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => ({ status: "failed", reason: "task budget exhausted" }),
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.subscribe((event) => events.push(event));
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });

    await runner.waitForIdle();

    expect(events).toEqual([
      { kind: "budget_boundary", taskLease, reason: "task budget exhausted" },
    ]);
  });

  it("maps an executor cancellation to a cancelled queue batch", async () => {
    const queue = new CompanionActionQueue({
      createId: (() => {
        let next = 0;
        return () => `queue-${++next}`;
      })(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => ({ status: "cancelled" }),
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.start();
    for (const summary of ["第一项", "第二项"]) {
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary,
        trustedObservationKey: "observation-a",
      });
    }

    await runner.waitForIdle();

    expect(queue.snapshot().items.map(({ status }) => status)).toEqual(["cancelled", "cancelled"]);
  });

  it("waits for running action cleanup before becoming idle", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const cancelled = deferred<ActionResult>();
    const cleanup = deferred<void>();
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => {
          const result = await cancelled.promise;
          await cleanup.promise;
          return result;
        },
        stopAll: () => cancelled.resolve({ status: "cancelled" }),
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "wait", milliseconds: 10_000 },
      summary: "等待",
      trustedObservationKey: "observation-a",
    });
    await vi.waitFor(() => expect(queue.snapshot().items[0]?.status).toBe("running"));

    runner.cancelTask(taskLease, "owner_stop");
    let idleResolved = false;
    const idle = runner.waitForIdle().then(() => {
      idleResolved = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(idleResolved).toBe(false);

    cleanup.resolve(undefined);
    await idle;
    expect(idleResolved).toBe(true);
  });

  it("contains runner event subscriber errors", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const events: unknown[] = [];
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => ({ status: "completed" }),
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.subscribe(() => {
      throw new Error("observer failed");
    });
    runner.subscribe((event) => events.push(event));
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });

    await runner.waitForIdle();

    expect(queue.snapshot().items[0]?.status).toBe("completed");
    expect(events).toEqual([{ kind: "batch_completed", taskLease }]);
  });

  it("rejects suspension from a different task lease without stopping work", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const result = deferred<ActionResult>();
    let stops = 0;
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: () => result.promise,
        stopAll: () => {
          stops += 1;
        },
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.start();
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "wait", milliseconds: 10_000 },
      summary: "等待",
      trustedObservationKey: "observation-a",
    });
    await vi.waitFor(() => expect(queue.snapshot().items[0]?.status).toBe("running"));

    expect(() => runner.suspend({ id: "task-b", startedAt: 2_000 }, "owner_message")).toThrow(
      "runner task lease mismatch",
    );
    expect(() => runner.cancelTask({ id: "task-b", startedAt: 2_000 }, "owner_stop")).toThrow(
      "runner task lease mismatch",
    );
    expect(stops).toBe(0);
    expect(queue.snapshot().items[0]?.status).toBe("running");

    result.resolve({ status: "completed" });
    await runner.waitForIdle();
    expect(queue.snapshot().items[0]?.status).toBe("completed");
  });

  it("rejects replan resumption from a different task lease", async () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const otherTaskLease: TaskLease = { id: "task-b", startedAt: 2_000 };
    queue.enqueue({
      taskLease: otherTaskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "其他任务",
      trustedObservationKey: "observation-b",
    });
    queue.suspendTask(otherTaskLease, "owner_message");
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => ({ status: "completed" }),
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1, safetyContext }),
    });
    runner.start();

    expect(() => runner.resumeAfterReplan(otherTaskLease, 1)).toThrow("runner task lease mismatch");
    expect(queue.snapshot().items[0]?.status).toBe("suspended");
  });

  it("rejects replan resumption for a stale world generation", () => {
    const queue = new CompanionActionQueue({
      createId: () => "queue-1",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "旧世界动作",
      trustedObservationKey: "observation-a",
    });
    queue.suspendTask(taskLease, "owner_message");
    const runner = new QueuedActionRunner({
      queue,
      executor: {
        execute: async () => ({ status: "completed" }),
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 2, safetyContext }),
    });
    runner.start();

    expect(() => runner.resumeAfterReplan(taskLease, 1)).toThrow(
      "runner world generation mismatch",
    );
    expect(queue.snapshot().items[0]?.status).toBe("suspended");
  });

  it("fences a claimed action when its world changes during safety-context acquisition", async () => {
    const actionQueue = queue();
    const minecraft = new FakeMinecraftPort();
    const actionExecutor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const observedExecutor = observingQueuedExecutor(actionExecutor);
    const safetyContextRequested = deferred<void>();
    const providedSafetyContext = deferred<SafetyContext>();
    const events: unknown[] = [];
    const unhandled: unknown[] = [];
    let currentContext: { readonly taskLease: TaskLease; readonly worldGeneration: number } | null =
      {
        taskLease,
        worldGeneration: 1,
      };
    const recordUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", recordUnhandled);
    try {
      const runner = new QueuedActionRunner({
        queue: actionQueue,
        executor: observedExecutor.executor,
        executionContext: () => currentContext,
        safetyContextProvider: async () => {
          safetyContextRequested.resolve(undefined);
          return providedSafetyContext.promise;
        },
      });
      runner.subscribe((event) => events.push(event));
      runner.start();
      actionQueue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: "旧世界动作",
        trustedObservationKey: "observation-a",
      });

      await safetyContextRequested.promise;
      actionQueue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: "旧世界等待动作",
        trustedObservationKey: "observation-b",
      });
      currentContext = { taskLease, worldGeneration: 2 };
      providedSafetyContext.resolve(safetyContext);
      await runner.waitForIdle();
      await flushUnhandledRejectionTurn();

      expect(observedExecutor.registrations).toHaveLength(0);
      expect(actionExecutor.pendingCount()).toBe(0);
      expect(minecraft.calls).toEqual([]);
      expect(actionQueue.snapshot().items[0]).toMatchObject({
        status: "cancelled",
        reason: "world generation changed",
      });
      expect(actionQueue.snapshot().items[1]).toMatchObject({
        status: "cancelled",
        reason: "world generation changed",
      });
      expect(events).toEqual([{ kind: "world_stale", taskLease }]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", recordUnhandled);
    }
  });

  it("preserves an external terminal cancellation when safety-context acquisition rejects", async () => {
    const actionQueue = queue();
    const minecraft = new FakeMinecraftPort();
    const actionExecutor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const observedExecutor = observingQueuedExecutor(actionExecutor);
    const safetyContextRequested = deferred<void>();
    const providedSafetyContext = deferred<SafetyContext>();
    const events: unknown[] = [];
    const unhandled: unknown[] = [];
    let currentContext: { readonly taskLease: TaskLease; readonly worldGeneration: number } | null =
      {
        taskLease,
        worldGeneration: 1,
      };
    const recordUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", recordUnhandled);
    try {
      const runner = new QueuedActionRunner({
        queue: actionQueue,
        executor: observedExecutor.executor,
        executionContext: () => currentContext,
        safetyContextProvider: async () => {
          safetyContextRequested.resolve(undefined);
          return providedSafetyContext.promise;
        },
      });
      runner.subscribe((event) => events.push(event));
      runner.start();
      actionQueue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: "已终止动作",
        trustedObservationKey: "observation-a",
      });

      await safetyContextRequested.promise;
      currentContext = null;
      actionQueue.cancelTask(taskLease, "external terminal");
      providedSafetyContext.reject(new Error("safety context rejected after task terminal"));
      await runner.waitForIdle();
      await flushUnhandledRejectionTurn();

      expect(observedExecutor.registrations).toHaveLength(0);
      expect(actionExecutor.pendingCount()).toBe(0);
      expect(minecraft.calls).toEqual([]);
      expect(actionQueue.snapshot().items[0]).toMatchObject({
        status: "cancelled",
        reason: "external terminal",
      });
      expect(events).toEqual([]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", recordUnhandled);
    }
  });

  it("keeps a live claim's normal safety-context rejection as an action failure", async () => {
    const actionQueue = queue();
    const events: unknown[] = [];
    let executions = 0;
    const runner = new QueuedActionRunner({
      queue: actionQueue,
      executor: {
        execute: async () => {
          executions += 1;
          return { status: "completed" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1 }),
      safetyContextProvider: async () => {
        throw new Error("safety context unavailable");
      },
    });
    runner.subscribe((event) => events.push(event));
    runner.start();
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "安全上下文失败",
      trustedObservationKey: "observation-a",
    });

    await runner.waitForIdle();

    expect(executions).toBe(0);
    expect(actionQueue.snapshot().items[0]).toMatchObject({
      status: "failed",
      reason: "Error: safety context unavailable",
    });
    expect(events).toEqual([
      { kind: "action_failed", taskLease, reason: "Error: safety context unavailable" },
    ]);
  });

  it("keeps the batch stopped after a held safety-context rejection despite an ordinary enqueue", async () => {
    const actionQueue = queue();
    const safetyContextRequested = deferred<void>();
    const providedSafetyContext = deferred<SafetyContext>();
    const executed: GameAction[] = [];
    const events: unknown[] = [];
    let safetyContextRequests = 0;
    const runner = new QueuedActionRunner({
      queue: actionQueue,
      executor: {
        execute: async (action) => {
          executed.push(action);
          return { status: "completed" };
        },
        stopAll: () => undefined,
      },
      executionContext: () => ({ taskLease, worldGeneration: 1 }),
      safetyContextProvider: async () => {
        safetyContextRequests += 1;
        if (safetyContextRequests === 1) {
          safetyContextRequested.resolve(undefined);
          return providedSafetyContext.promise;
        }
        return safetyContext;
      },
    });
    runner.subscribe((event) => events.push(event));
    for (const [action, summary] of [
      [{ kind: "jump" } as const, "安全上下文前动作"],
      [{ kind: "say", message: "must remain waiting" } as const, "依赖动作"],
    ] as const) {
      actionQueue.enqueue({
        taskLease,
        worldGeneration: 1,
        action,
        summary,
        trustedObservationKey: "observation-a",
      });
    }
    runner.start();

    await safetyContextRequested.promise;
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "say", message: "ordinary enqueue while context is held" },
      summary: "上下文等待期间追加动作",
      trustedObservationKey: "observation-b",
    });
    providedSafetyContext.reject(new Error("safety context unavailable"));
    await runner.waitForIdle();

    expect(safetyContextRequests).toBe(1);
    expect(executed).toEqual([]);
    expect(actionQueue.snapshot().items.map(({ status }) => status)).toEqual([
      "failed",
      "waiting",
      "waiting",
    ]);
    expect(events).toEqual([
      { kind: "action_failed", taskLease, reason: "Error: safety context unavailable" },
    ]);
  });

  it("fences a gate-blocked executor job until queued authority reaches actual dispatch", async () => {
    const actionQueue = queue();
    const minecraft = new FakeMinecraftPort();
    const blockerStarted = deferred<void>();
    const releaseBlocker = deferred<void>();
    minecraft.wait = async () => {
      blockerStarted.resolve(undefined);
      await releaseBlocker.promise;
    };
    const actionExecutor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const observedExecutor = observingQueuedExecutor(actionExecutor);
    const events: unknown[] = [];
    let currentContext = { taskLease, worldGeneration: 1, safetyContext };
    const runner = new QueuedActionRunner({
      queue: actionQueue,
      executor: observedExecutor.executor,
      executionContext: () => currentContext,
    });
    runner.subscribe((event) => events.push(event));

    const blocker = actionExecutor.execute({ kind: "wait", milliseconds: 10_000 }, safetyContext);
    await blockerStarted.promise;
    runner.start();
    actionQueue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "gate 后的旧世界动作",
      trustedObservationKey: "observation-a",
    });
    await vi.waitFor(() => expect(observedExecutor.registrations).toHaveLength(1));
    expect(actionExecutor.pendingCount()).toBe(2);

    currentContext = { taskLease, worldGeneration: 2, safetyContext };
    releaseBlocker.resolve(undefined);
    await expect(blocker).resolves.toEqual({ status: "completed" });
    await runner.waitForIdle();

    await expect(observedExecutor.registrations[0]).resolves.toEqual({ status: "cancelled" });
    expect(minecraft.calls.filter((call) => call.method === "jump")).toEqual([]);
    expect(actionQueue.snapshot().items[0]).toMatchObject({
      status: "cancelled",
      reason: "world generation changed",
    });
    expect(events).toEqual([{ kind: "world_stale", taskLease }]);
  });

  it("hands off a stale pump to a waiting action for a replacement task", async () => {
    const replacementTaskLease: TaskLease = { id: "task-b", startedAt: 2_000 };
    const actionQueue = queue();
    const minecraft = new FakeMinecraftPort();
    const actionExecutor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const observedExecutor = observingQueuedExecutor(actionExecutor);
    const safetyContextRequested = deferred<void>();
    const providedSafetyContext = deferred<SafetyContext>();
    const events: unknown[] = [];
    const unhandled: unknown[] = [];
    let currentContext: {
      readonly taskLease: TaskLease;
      readonly worldGeneration: number;
      readonly safetyContext?: SafetyContext;
    } = { taskLease, worldGeneration: 1 };
    const recordUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", recordUnhandled);
    try {
      const runner = new QueuedActionRunner({
        queue: actionQueue,
        executor: observedExecutor.executor,
        executionContext: () => currentContext,
        safetyContextProvider: async () => {
          safetyContextRequested.resolve(undefined);
          return providedSafetyContext.promise;
        },
      });
      runner.subscribe((event) => events.push(event));
      runner.start();
      actionQueue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: "旧任务动作",
        trustedObservationKey: "observation-a",
      });

      await safetyContextRequested.promise;
      currentContext = {
        taskLease: replacementTaskLease,
        worldGeneration: 2,
        safetyContext,
      };
      actionQueue.enqueue({
        taskLease: replacementTaskLease,
        worldGeneration: 2,
        action: { kind: "say", message: "replacement action" },
        summary: "新任务动作",
        trustedObservationKey: "observation-b",
      });
      providedSafetyContext.resolve(safetyContext);
      await runner.waitForIdle();
      await flushUnhandledRejectionTurn();

      expect(observedExecutor.actions).toEqual([{ kind: "say", message: "replacement action" }]);
      expect(observedExecutor.registrations).toHaveLength(1);
      expect(actionExecutor.pendingCount()).toBe(0);
      expect(minecraft.calls.filter((call) => call.method === "jump")).toEqual([]);
      expect(minecraft.chatLog).toEqual(["replacement action"]);
      expect(
        actionQueue.snapshot().items.map(({ status, reason }) => ({ status, reason })),
      ).toEqual([
        { status: "cancelled", reason: "task authority lost" },
        { status: "completed", reason: undefined },
      ]);
      expect(events).toEqual([{ kind: "batch_completed", taskLease: replacementTaskLease }]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", recordUnhandled);
    }
  });

  it("does not register a safe retry after the first executor result loses queued authority", async () => {
    const actionQueue = queue();
    const minecraft = new FakeMinecraftPort();
    let fishCalls = 0;
    minecraft.fish = async () => {
      fishCalls += 1;
      throw Object.assign(new Error("transport failed before cast"), { worldMutated: false });
    };
    const actionExecutor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const observedExecutor = observingQueuedExecutor(actionExecutor);
    const events: unknown[] = [];
    const unhandled: unknown[] = [];
    let currentContext = { taskLease, worldGeneration: 1, safetyContext };
    const unsubscribeResult = actionExecutor.onResult((result) => {
      if (result.status === "failed" && result.worldMutated === false) {
        currentContext = { taskLease, worldGeneration: 2, safetyContext };
      }
    });
    const recordUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", recordUnhandled);
    try {
      const runner = new QueuedActionRunner({
        queue: actionQueue,
        executor: observedExecutor.executor,
        executionContext: () => currentContext,
      });
      runner.subscribe((event) => events.push(event));
      runner.start();
      actionQueue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "fish" },
        summary: "可安全重试的钓鱼",
        trustedObservationKey: "observation-a",
      });

      await runner.waitForIdle();
      await flushUnhandledRejectionTurn();

      expect(observedExecutor.actions).toEqual([{ kind: "fish" }]);
      expect(observedExecutor.registrations).toHaveLength(1);
      expect(fishCalls).toBe(1);
      expect(actionExecutor.pendingCount()).toBe(0);
      expect(actionQueue.snapshot().items[0]).toMatchObject({
        status: "cancelled",
        reason: "world generation changed",
        retryCount: 0,
      });
      expect(events).toEqual([{ kind: "world_stale", taskLease }]);
      expect(unhandled).toEqual([]);
    } finally {
      unsubscribeResult();
      process.off("unhandledRejection", recordUnhandled);
    }
  });

  it("preserves a terminal claim when the held safe-retry result settles", async () => {
    const actionQueue = queue();
    const minecraft = new FakeMinecraftPort();
    const retryEntered = deferred<void>();
    const releaseRetry = deferred<void>();
    let fishCalls = 0;
    minecraft.fish = async () => {
      fishCalls += 1;
      if (fishCalls === 1) {
        throw Object.assign(new Error("transport failed before cast"), { worldMutated: false });
      }
      retryEntered.resolve(undefined);
      await releaseRetry.promise;
      return { added: [], removed: [] };
    };
    const actionExecutor = createActionExecutorHarness(minecraft, { kind: "allow" });
    const observedExecutor = observingQueuedExecutor(actionExecutor);
    const events: unknown[] = [];
    const unhandled: unknown[] = [];
    let currentContext: {
      readonly taskLease: TaskLease;
      readonly worldGeneration: number;
      readonly safetyContext: SafetyContext;
    } | null = { taskLease, worldGeneration: 1, safetyContext };
    const recordUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", recordUnhandled);
    try {
      const runner = new QueuedActionRunner({
        queue: actionQueue,
        executor: observedExecutor.executor,
        executionContext: () => currentContext,
      });
      runner.subscribe((event) => events.push(event));
      runner.start();
      actionQueue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "fish" },
        summary: "持有重试结果的钓鱼",
        trustedObservationKey: "observation-a",
      });

      await retryEntered.promise;
      expect(observedExecutor.registrations).toHaveLength(2);
      expect(fishCalls).toBe(2);
      currentContext = null;
      actionQueue.cancelTask(taskLease, "external terminal");
      releaseRetry.resolve(undefined);
      await runner.waitForIdle();
      await flushUnhandledRejectionTurn();

      expect(observedExecutor.actions).toEqual([{ kind: "fish" }, { kind: "fish" }]);
      expect(observedExecutor.registrations).toHaveLength(2);
      expect(fishCalls).toBe(2);
      expect(actionExecutor.pendingCount()).toBe(0);
      expect(actionQueue.snapshot().items[0]).toMatchObject({
        status: "cancelled",
        reason: "external terminal",
        retryCount: 1,
      });
      expect(events).toEqual([]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", recordUnhandled);
    }
  });
});
