import { describe, expect, it } from "vitest";
import { CompanionActionQueue } from "../../src/actions/actionQueue.js";
import type { TaskLease } from "../../src/safety/taskBudget.js";

const taskLease: TaskLease = { id: "task-secret", startedAt: 1_000 };

function sequenceIds(): () => string {
  let next = 0;
  return () => `queue-${++next}`;
}

describe("CompanionActionQueue", () => {
  it("restores only terminal lifecycle metadata and never creates executable work", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-25T00:00:05.000Z"),
    });

    queue.restoreTerminalHistory([
      {
        kind: "move_to",
        summary: "前往目标地点",
        status: "cancelled",
        retryCount: 0,
        enqueuedAt: "2026-08-25T00:00:00.000Z",
        startedAt: "2026-08-25T00:00:01.000Z",
        endedAt: "2026-08-25T00:00:04.000Z",
        reason: "process_exit",
      },
    ]);

    expect(queue.snapshot().items).toMatchObject([
      { index: 1, kind: "move_to", status: "cancelled", reason: "process_exit" },
    ]);
    expect(queue.claimNext(taskLease, 1)).toBeUndefined();
    expect(JSON.stringify(queue.snapshot())).not.toMatch(/position|taskLease|worldGeneration/u);
  });

  it("rejects nonterminal persisted queue metadata", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-25T00:00:05.000Z"),
    });

    expect(() =>
      queue.restoreTerminalHistory([
        {
          kind: "jump",
          summary: "不能恢复",
          status: "running",
          retryCount: 0,
          enqueuedAt: "2026-08-25T00:00:00.000Z",
        },
      ]),
    ).toThrow("restored queue history must be terminal");
  });

  it("keeps FIFO order and exposes only sanitized queue summaries", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳一下",
      trustedObservationKey: "observation-secret",
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "wait", milliseconds: 500 },
      summary: "短暂等待",
      trustedObservationKey: "observation-secret",
    });

    expect(
      queue.snapshot().items.map(({ status, summary, enqueuedAt }) => ({
        status,
        summary,
        enqueuedAt,
      })),
    ).toEqual([
      {
        status: "waiting",
        summary: "跳一下",
        enqueuedAt: "2026-08-15T00:00:00.000Z",
      },
      {
        status: "waiting",
        summary: "短暂等待",
        enqueuedAt: "2026-08-15T00:00:00.000Z",
      },
    ]);
    expect(JSON.stringify(queue.snapshot())).not.toContain("task-secret");
    expect(JSON.stringify(queue.snapshot())).not.toContain("observation-secret");
    expect(JSON.stringify(queue.snapshot())).not.toContain("milliseconds");
  });

  it("limits active capacity per task lease", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    for (let index = 0; index < 256; index += 1) {
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: `动作 ${index}`,
        trustedObservationKey: "observation-a",
      });
    }

    expect(() =>
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: "超出容量",
        trustedObservationKey: "observation-a",
      }),
    ).toThrow("queue capacity exhausted");
    expect(() =>
      queue.enqueue({
        taskLease: { id: "another-task", startedAt: 2_000 },
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: "另一个任务",
        trustedObservationKey: "observation-b",
      }),
    ).not.toThrow();
  });

  it("rejects an over-capacity batch without appending a partial prefix", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    for (let index = 0; index < 255; index += 1) {
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: `动作 ${index}`,
        trustedObservationKey: "observation-a",
      });
    }

    expect(() =>
      queue.enqueueBatch([
        {
          taskLease,
          worldGeneration: 1,
          action: { kind: "jump" },
          summary: "动作 256",
          trustedObservationKey: "observation-a",
        },
        {
          taskLease,
          worldGeneration: 1,
          action: { kind: "jump" },
          summary: "动作 257",
          trustedObservationKey: "observation-a",
        },
      ]),
    ).toThrow("queue capacity exhausted");
    expect(queue.snapshot().items).toHaveLength(255);
  });

  it.each([
    " Fishing   rod is not equipped ",
    "fishing rod is not equipped",
    "FISHING ROD IS NOT EQUIPPED",
  ])("normalizes an equipment failure and releases it after recovery: %s", (reason) => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const admission = {
      taskLease,
      worldGeneration: 1,
      action: { kind: "move_to", position: { x: 2, y: 64, z: 3 } } as const,
      summary: "前往目标",
      trustedObservationKey: "observation-a",
    };
    queue.enqueue(admission);
    const item = queue.claimNext(taskLease, 1);
    if (!item) throw new Error("expected queued action");
    queue.fail(item.id, taskLease, 1, reason);

    expect(() =>
      queue.enqueue({
        ...admission,
        trustedObservationKey: "observation-b",
      }),
    ).toThrow("equipment recovery required");

    queue.enqueue({
      ...admission,
      action: { kind: "equip_item", itemName: "fishing_rod", destination: "hand" },
      summary: "装备所需物品",
      trustedObservationKey: "observation-b",
    });
    const recovery = queue.claimNext(taskLease, 1);
    if (!recovery) throw new Error("expected recovery action");
    queue.complete(recovery.id, taskLease, 1);

    expect(() =>
      queue.enqueue({
        ...admission,
        trustedObservationKey: "observation-c",
      }),
    ).not.toThrow();
  });

  it("requires the next batch to start with equip_item after an equipment failure", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "fish" },
      summary: "尝试钓鱼",
      trustedObservationKey: "observation-a",
    });
    const failed = queue.claimNext(taskLease, 1);
    if (!failed) throw new Error("expected queued fishing action");
    queue.fail(failed.id, taskLease, 1, "Error: fishing rod is not equipped");

    expect(() =>
      queue.enqueueBatch([
        {
          taskLease,
          worldGeneration: 1,
          action: { kind: "move_to", position: { x: 2, y: 64, z: 3 } },
          summary: "尝试其他动作",
          trustedObservationKey: "observation-b",
        },
      ]),
    ).toThrow("equipment recovery required");

    expect(() =>
      queue.enqueueBatch([
        {
          taskLease,
          worldGeneration: 1,
          action: { kind: "equip_item", itemName: "fishing_rod", destination: "hand" },
          summary: "先装备鱼竿",
          trustedObservationKey: "observation-b",
        },
        {
          taskLease,
          worldGeneration: 1,
          action: { kind: "fish" },
          summary: "装备后再钓鱼",
          trustedObservationKey: "observation-b",
        },
      ]),
    ).not.toThrow();
  });

  it("rejects a duplicate opaque queue item id", () => {
    const queue = new CompanionActionQueue({
      createId: () => "duplicate-id",
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const input = {
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" } as const,
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    };
    queue.enqueue(input);

    expect(() => queue.enqueue(input)).toThrow("queue item id collision");
  });

  it.each(["", "space id", "x".repeat(65)])("rejects invalid opaque queue item id %j", (id) => {
    const queue = new CompanionActionQueue({
      createId: () => id,
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });

    expect(() =>
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: "跳跃",
        trustedObservationKey: "observation-a",
      }),
    ).toThrow("invalid queue item id");
  });

  it("bounds the diagnostic projection to the latest 256 queue items", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    for (let index = 0; index < 300; index += 1) {
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action: { kind: "jump" },
        summary: `动作 ${index + 1}`,
        trustedObservationKey: "observation-a",
      });
      const claimed = queue.claimNext(taskLease, 1);
      if (!claimed) throw new Error("expected queued action");
      queue.complete(claimed.id, taskLease, 1);
    }

    const snapshot = queue.snapshot();
    expect(snapshot.items).toHaveLength(256);
    expect(snapshot.items[0]?.index).toBe(45);
    expect(snapshot.items.at(-1)?.index).toBe(300);
  });

  it("claims the first physical action only for its task lease and world generation", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 7,
      action: { kind: "wait", milliseconds: 750 },
      summary: "等待",
      trustedObservationKey: "observation-a",
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 7,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });

    expect(queue.claimNext({ id: "another-task", startedAt: 2_000 }, 7)).toBeUndefined();
    expect(queue.claimNext(taskLease, 7)).toEqual({
      id: "queue-1",
      taskLease,
      worldGeneration: 7,
      action: { kind: "wait", milliseconds: 750 },
    });
    expect(queue.snapshot().items.map(({ status }) => status)).toEqual(["running", "waiting"]);
    expect(queue.snapshot().items[0]?.startedAt).toBe("2026-08-15T00:00:00.000Z");
  });

  it("keeps new world work and unrelated tasks when cancelling waiting siblings of a stale claim", () => {
    const queue = new CompanionActionQueue({ createId: sequenceIds(), now: () => new Date() });
    for (const [lease, worldGeneration] of [
      [taskLease, 1],
      [taskLease, 2],
      [{ ...taskLease, startedAt: taskLease.startedAt + 1 }, 1],
    ] as const) {
      queue.enqueue({
        taskLease: lease,
        worldGeneration,
        action: { kind: "jump" },
        summary: "跳跃",
        trustedObservationKey: "observation",
      });
    }

    expect(queue.cancelWaiting(taskLease, "world generation changed", 1)).toBe(1);
    expect(queue.snapshot().items.map(({ status }) => status)).toEqual([
      "cancelled",
      "waiting",
      "waiting",
    ]);
    expect(queue.claimNext(taskLease, 2)?.id).toBe("queue-2");
  });

  it("cancels stale waiting actions when the world generation changes", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const observed: string[] = [];
    queue.subscribe((event) => observed.push(event.item.status));
    queue.enqueue({
      taskLease,
      worldGeneration: 7,
      action: { kind: "move_to", position: { x: 10, y: 64, z: 10 } },
      summary: "前往旧坐标",
      trustedObservationKey: "observation-a",
    });

    expect(queue.claimNext(taskLease, 8)).toBeUndefined();
    expect(queue.snapshot().items[0]).toMatchObject({
      status: "cancelled",
      reason: "world generation changed",
      endedAt: "2026-08-15T00:00:00.000Z",
    });
    expect(observed).toEqual(["waiting", "cancelled"]);
  });

  it("allows only the owning task and world to complete a running action once", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 3,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    const claimed = queue.claimNext(taskLease, 3);
    expect(claimed).toBeDefined();

    expect(() => queue.complete("queue-1", { id: "another-task", startedAt: 2_000 }, 3)).toThrow(
      "queue item authority mismatch",
    );
    expect(() => queue.complete("queue-1", taskLease, 4)).toThrow("queue item authority mismatch");

    queue.complete("queue-1", taskLease, 3);
    expect(queue.snapshot().items[0]).toMatchObject({
      status: "completed",
      endedAt: "2026-08-15T00:00:00.000Z",
    });
    expect(() => queue.complete("queue-1", taskLease, 3)).toThrow("invalid queue item transition");
  });

  it("bounds diagnostic summaries by Unicode characters", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "花".repeat(161),
      trustedObservationKey: "observation-a",
    });

    expect(queue.snapshot().items[0]?.summary).toBe("花".repeat(160));
  });

  it("redacts secrets and local paths from diagnostic text", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: String.raw`password=hunter2 C:\Users\Other\private\task.txt`,
      trustedObservationKey: "observation-a",
    });
    queue.claimNext(taskLease, 1);
    queue.fail(
      "queue-1",
      taskLease,
      1,
      String.raw`token=private-token C:\Users\Other\private\failure.txt`,
    );

    const diagnostic = JSON.stringify(queue.snapshot());
    expect(diagnostic).not.toContain("hunter2");
    expect(diagnostic).not.toContain("private-token");
    expect(diagnostic).not.toContain(String.raw`C:\Users\Other`);
  });

  it("records a bounded failure reason exactly once", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    queue.claimNext(taskLease, 1);

    queue.fail("queue-1", taskLease, 1, "错".repeat(241));

    expect(queue.snapshot().items[0]).toMatchObject({
      status: "failed",
      reason: "错".repeat(240),
      endedAt: "2026-08-15T00:00:00.000Z",
    });
    expect(() => queue.fail("queue-1", taskLease, 1, "再次失败")).toThrow(
      "invalid queue item transition",
    );
  });

  it("records at most one transport retry for a running action", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    queue.claimNext(taskLease, 1);

    queue.recordTransportRetry("queue-1", taskLease, 1);

    expect(queue.snapshot().items[0]?.retryCount).toBe(1);
    expect(() => queue.recordTransportRetry("queue-1", taskLease, 1)).toThrow(
      "transport retry exhausted",
    );
  });

  it("suspends and cancels only the owning task lease", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const anotherLease: TaskLease = { id: "another-task", startedAt: 2_000 };
    for (const action of [
      { kind: "jump" } as const,
      { kind: "wait", milliseconds: 500 } as const,
    ]) {
      queue.enqueue({
        taskLease,
        worldGeneration: 1,
        action,
        summary: action.kind,
        trustedObservationKey: "observation-a",
      });
    }
    queue.enqueue({
      taskLease: anotherLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "另一个任务",
      trustedObservationKey: "observation-b",
    });
    queue.claimNext(taskLease, 1);

    queue.suspendTask(taskLease, "owner_message");

    expect(queue.snapshot().items.map(({ status }) => status)).toEqual([
      "suspended",
      "suspended",
      "waiting",
    ]);

    queue.cancelTask(taskLease, "owner_stop");

    expect(queue.snapshot().items.map(({ status, reason }) => ({ status, reason }))).toEqual([
      { status: "cancelled", reason: "owner_stop" },
      { status: "cancelled", reason: "owner_stop" },
      { status: "waiting", reason: undefined },
    ]);
  });

  it("holds a pending physical action and blocks siblings until resolution by its task", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const authority = { taskLease, worldGeneration: 1, trustedObservationKey: "observation-a" };
    queue.enqueueBatch([
      {
        ...authority,
        action: { kind: "move_to", position: { x: 300, y: 64, z: 0 } },
        summary: "move",
      },
      { ...authority, action: { kind: "jump" }, summary: "jump" },
    ]);
    const first = queue.claimNext(taskLease, 1)!;
    expect(() => queue.waitForConfirmation(first.id, taskLease, 2)).toThrow("authority mismatch");
    queue.waitForConfirmation(first.id, taskLease, 1);
    expect(queue.claimNext(taskLease, 1)).toBeUndefined();
    expect(queue.snapshot().items[0]?.status).toBe("waiting_permission");
    expect(() =>
      queue.resolvePermission(first.id, { ...taskLease, id: "other" }, "completed", "allowed"),
    ).toThrow("authority mismatch");
    queue.resolvePermission(first.id, taskLease, "failed", "path blocked");
    expect(queue.snapshot().items[0]?.status).toBe("failed");
    expect(queue.claimNext(taskLease, 1)?.action.kind).toBe("jump");
  });

  it("shows permission waits without exposing them as executable actions", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const permission = queue.beginPermissionWait({
      taskLease,
      worldGeneration: 1,
      permission: "wheat_farming",
      summary: "等待小麦种植许可",
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "可逆准备",
      trustedObservationKey: "observation-a",
    });

    expect(permission).toMatchObject({
      id: "queue-1",
      kind: "wheat_farming_permission",
      status: "waiting_permission",
    });
    expect(queue.claimNext(taskLease, 1)?.id).toBe("queue-2");

    queue.resolvePermission("queue-1", taskLease, "completed", "allowed");

    expect(queue.snapshot().items[0]).toMatchObject({
      status: "completed",
      reason: "allowed",
      endedAt: "2026-08-15T00:00:00.000Z",
    });
  });

  it("commits state even when one queue observer throws", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const observed: string[] = [];
    queue.subscribe(() => {
      throw new Error("observer failed");
    });
    const unsubscribe = queue.subscribe((event) => observed.push(event.item.status));

    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });

    expect(queue.snapshot().items[0]?.status).toBe("waiting");
    expect(observed).toEqual(["waiting"]);

    unsubscribe();
    queue.claimNext(taskLease, 1);
    expect(observed).toEqual(["waiting"]);
  });

  it("publishes each physical action lifecycle transition", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const observed: string[] = [];
    queue.subscribe((event) => observed.push(event.item.status));

    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    queue.claimNext(taskLease, 1);
    queue.complete("queue-1", taskLease, 1);

    expect(observed).toEqual(["waiting", "running", "completed"]);
  });

  it("cancels only a still-running claim and preserves an existing terminal reason", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "正在执行",
      trustedObservationKey: "observation-a",
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "wait", milliseconds: 500 },
      summary: "随后执行",
      trustedObservationKey: "observation-a",
    });
    const firstClaim = queue.claimNext(taskLease, 1);
    if (!firstClaim) throw new Error("expected first claim");

    expect(
      queue.cancelClaimIfRunning(
        firstClaim.id,
        firstClaim.taskLease,
        firstClaim.worldGeneration,
        "world generation changed",
      ),
    ).toBe(true);
    expect(queue.snapshot().items.map(({ status, reason }) => ({ status, reason }))).toEqual([
      { status: "cancelled", reason: "world generation changed" },
      { status: "waiting", reason: undefined },
    ]);
    expect(
      queue.cancelClaimIfRunning(
        firstClaim.id,
        firstClaim.taskLease,
        firstClaim.worldGeneration,
        "task authority lost",
      ),
    ).toBe(false);

    const secondClaim = queue.claimNext(taskLease, 1);
    if (!secondClaim) throw new Error("expected second claim");
    queue.cancelTask(taskLease, "external terminal");

    expect(
      queue.cancelClaimIfRunning(
        secondClaim.id,
        secondClaim.taskLease,
        secondClaim.worldGeneration,
        "task authority lost",
      ),
    ).toBe(false);
    expect(queue.snapshot().items[1]).toMatchObject({
      status: "cancelled",
      reason: "external terminal",
    });
  });

  it("publishes the permission wait lifecycle", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const observed: string[] = [];
    queue.subscribe((event) => observed.push(event.item.status));

    queue.beginPermissionWait({
      taskLease,
      worldGeneration: 1,
      permission: "wheat_farming",
      summary: "等待小麦种植许可",
    });
    queue.resolvePermission("queue-1", taskLease, "completed", "allowed");

    expect(observed).toEqual(["waiting_permission", "completed"]);
  });

  it("publishes transport retry and failure diagnostics", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const observed: Array<{ status: string; retryCount: number }> = [];
    queue.subscribe((event) =>
      observed.push({ status: event.item.status, retryCount: event.item.retryCount }),
    );
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    queue.claimNext(taskLease, 1);
    queue.recordTransportRetry("queue-1", taskLease, 1);
    queue.fail("queue-1", taskLease, 1, "transport failed");

    expect(observed).toEqual([
      { status: "waiting", retryCount: 0 },
      { status: "running", retryCount: 0 },
      { status: "running", retryCount: 1 },
      { status: "failed", retryCount: 1 },
    ]);
  });

  it("publishes owner suspension and cancellation", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    const observed: string[] = [];
    queue.subscribe((event) => observed.push(event.item.status));
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    queue.claimNext(taskLease, 1);

    queue.suspendTask(taskLease, "owner_message");
    queue.cancelTask(taskLease, "owner_stop");

    expect(observed).toEqual(["waiting", "running", "suspended", "cancelled"]);
  });

  it("resumes suspended work only through the replan gate", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "跳跃",
      trustedObservationKey: "observation-a",
    });
    queue.suspendTask(taskLease, "owner_message");

    expect(queue.claimNext(taskLease, 1)).toBeUndefined();

    queue.resumeTaskAfterReplan(taskLease, 1);

    expect(queue.snapshot().items[0]).toMatchObject({ status: "waiting" });
    expect(queue.snapshot().items[0]).not.toHaveProperty("reason");
    expect(queue.claimNext(taskLease, 1)?.id).toBe("queue-1");
  });

  it("never resumes the physical action that was running before suspension", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "move_to", position: { x: 10, y: 64, z: 10 } },
      summary: "前往旧坐标",
      trustedObservationKey: "observation-a",
    });
    queue.claimNext(taskLease, 1);
    queue.suspendTask(taskLease, "owner_message");

    queue.resumeTaskAfterReplan(taskLease, 1);

    expect(queue.snapshot().items[0]).toMatchObject({
      status: "cancelled",
      reason: "replan discarded interrupted action",
      endedAt: "2026-08-15T00:00:00.000Z",
    });
    expect(queue.claimNext(taskLease, 1)).toBeUndefined();
  });

  it("cancels only not-yet-executed physical actions", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "正在执行",
      trustedObservationKey: "observation-a",
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "wait", milliseconds: 500 },
      summary: "尚未执行",
      trustedObservationKey: "observation-a",
    });
    queue.beginPermissionWait({
      taskLease,
      worldGeneration: 1,
      permission: "wheat_farming",
      summary: "等待许可",
    });
    queue.claimNext(taskLease, 1);

    queue.cancelWaiting(taskLease, "model_replanned");

    expect(queue.snapshot().items.map(({ status }) => status)).toEqual([
      "running",
      "cancelled",
      "waiting_permission",
    ]);
  });

  it("isolates waiting and suspended physical actions before a fresh observation replan", () => {
    const queue = new CompanionActionQueue({
      createId: sequenceIds(),
      now: () => new Date("2026-08-15T00:00:00.000Z"),
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "jump" },
      summary: "old waiting action",
      trustedObservationKey: "observation-a",
    });
    queue.enqueue({
      taskLease,
      worldGeneration: 1,
      action: { kind: "wait", milliseconds: 500 },
      summary: "old suspended action",
      trustedObservationKey: "observation-a",
    });
    queue.beginPermissionWait({
      taskLease,
      worldGeneration: 1,
      permission: "wheat_farming",
      summary: "permission remains separate",
    });
    queue.suspendTask(taskLease, "owner_message");

    expect(queue.cancelPendingPhysicalActions(taskLease, "observation replan")).toBe(2);
    expect(queue.snapshot().items.map(({ status }) => status)).toEqual([
      "cancelled",
      "cancelled",
      "waiting_permission",
    ]);
  });
});
