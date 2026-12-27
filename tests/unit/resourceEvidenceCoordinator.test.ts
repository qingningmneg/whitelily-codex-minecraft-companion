import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceEvidenceCoordinator } from "../../src/minecraft/resourceEvidenceCoordinator.js";
import { ResourceEvidenceClient } from "../../src/minecraft/resourceEvidenceClient.js";
import {
  OperationWriterFence,
  captureWriterCallback,
} from "../../src/minecraft/operationWriterFence.js";
import { ResourceEvidenceLedger } from "../../src/resources/resourceEvidenceLedger.js";
import {
  decodeEvidenceRequest,
  encodeEvidenceResponse,
  type EvidenceKind,
} from "../../src/minecraft/resourceEvidenceProtocol.js";
import * as evidenceCodec from "../../src/minecraft/resourceEvidenceProtocol.js";
import type {
  EvidenceActionAuthority,
  ResourceEvidenceOwner,
} from "../../src/minecraft/resourceEvidencePort.js";

const cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.useRealTimers();
});
function fixture() {
  let session = true;
  let live = true;
  let seq = 0;
  let made = 3;
  let held = 3;
  let pause: EvidenceKind | undefined;
  const pending: (() => void)[] = [];
  const markers: { kind: EvidenceKind; op: string | undefined }[] = [];
  const writes: string[] = [];
  const events: string[] = [];
  const transport = Object.assign(new EventEmitter(), {
    write(name: string, packet: any) {
      if (name !== "custom_payload") {
        writes.push(name);
        events.push("sdk-write");
        return;
      }
      const request = decodeEvidenceRequest(packet.data);
      markers.push({ kind: request.kind, op: request.op });
      events.push(request.kind);
      const respond = () =>
        transport.emit("custom_payload", {
          channel: packet.channel,
          data: encodeEvidenceResponse({
            v: 1,
            rid: request.rid,
            kind: request.kind,
            epoch: {
              session: "11111111-1111-4111-8111-111111111111",
              world: "22222222-2222-4222-8222-222222222222",
            },
            seq: String(++seq),
            status: "ready",
            ...(request.op ? { op: request.op } : {}),
            ...(request.kind === "hello"
              ? { capabilities: { inventory: true, craftPickup: true } }
              : {}),
            ...(request.kind === "seal"
              ? {
                  inventory: {
                    slots: Array.from({ length: 41 }, (_, slot) =>
                      slot === 10 && held > 0 ? { name: "minecraft:bread", count: held } : null,
                    ),
                    menu: "inventory" as const,
                    grid: [null, null, null, null],
                    cursor: null,
                    complete: true,
                  },
                  craft: {
                    verified: true,
                    takes: [{ takeId: "1", itemName: "minecraft:bread", usableCount: made }],
                  },
                }
              : {}),
          }),
        });
      if (request.kind === pause) pending.push(respond);
      else respond();
    },
  });
  const writers = new OperationWriterFence(transport, {
    now: Date.now,
    isSessionCurrent: () => session,
    onRejectedWrite: () => {},
  });
  const client = new ResourceEvidenceClient(transport, {
    now: Date.now,
    isCurrent: () => session,
    revision: () => writers.revision(),
  });
  const ledger = new ResourceEvidenceLedger({ client, now: Date.now });
  const options = { client, writers, ledger, isSessionCurrent: () => session, now: Date.now };
  const coordinator = new ResourceEvidenceCoordinator(options);
  const lease = { id: "task-A", startedAt: 0 };
  const owner: ResourceEvidenceOwner = {
    goalId: "goal-A",
    taskLease: lease,
    worldGeneration: 1,
    ownerRevision: 1,
    deadlineAt: 1000,
    resourceGoal: { itemName: "bread", count: 3, origin: "self_craft", maintenance: "none" },
    isLive: () => live,
  };
  const authority: EvidenceActionAuthority = {
    taskLease: lease,
    worldGeneration: 1,
    actionDeadlineAt: 1000,
    isLive: () => live,
  };
  const controller = new AbortController();
  cleanups.push(() => {
    session = false;
    client.close();
    writers.close();
  });
  return {
    coordinator,
    options,
    writers,
    client,
    owner,
    authority,
    controller,
    transport,
    markers,
    writes,
    events,
    dispatch: async () => {
      transport.write("window_click", {});
    },
    pause: (kind: EvidenceKind) => {
      pause = kind;
    },
    release: () => {
      for (const reply of pending.splice(0)) reply();
    },
    revoke: () => {
      live = false;
    },
    loseSession: () => {
      session = false;
    },
    output: (count: number) => {
      made = count;
    },
    holdings: (count: number) => {
      held = count;
    },
  };
}
const craft = { kind: "craft_item", itemName: "bread", count: 3 } as const;

describe("production evidence coordinator composition (automated)", () => {
  it("does not reapply action geometry to the seal after a confirmed physical dispatch", async () => {
    const f = fixture();
    let ready = true;
    const coordinator = new ResourceEvidenceCoordinator({
      ...f.options,
      assertActionReady: () => {
        if (!ready) throw new Error("FARMING_TARGET_OUT_OF_REACH");
      },
    });
    await expect(
      coordinator.runAction(
        { kind: "till_soil", position: { x: 0, y: 63, z: 0 } },
        f.authority,
        f.controller.signal,
        async () => {
          f.transport.write("block_place", {});
          // The block interaction has already completed; an external push is not a new write.
          ready = false;
        },
      ),
    ).resolves.toBeUndefined();
    expect(f.writes).toEqual(["block_place"]);
    expect(f.events).toEqual(["hello", "begin", "sdk-write", "seal"]);
  });

  it("uses a fresh scope and the same craft credit on the next dispatch after a count edit", async () => {
    const f = fixture();
    const old = f.coordinator.bindGoal(f.owner);
    await f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch);
    expect(f.coordinator.isCurrentGoal(old)).toBe(true);
    const revised = { ...f.owner, resourceGoal: { ...f.owner.resourceGoal, count: 4 } };
    const scope = f.coordinator.reviseGoalQuantity(old, revised);
    expect(f.coordinator.isCurrentGoal(old)).toBe(false);
    expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(3);
    f.output(1);
    f.holdings(4);
    await f.coordinator.runAction(
      { ...craft, count: 1 },
      f.authority,
      f.controller.signal,
      f.dispatch,
    );
    expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(4);
    expect(f.writes).toHaveLength(2);
    f.coordinator.close();
    expect(() => f.coordinator.reviseGoalQuantity(scope, f.owner)).toThrow(
      "RESOURCE_EVIDENCE_STALE",
    );
  });

  it("rejects a quantity handoff while a non-crafting dispatch owns the writer", async () => {
    const f = fixture();
    const scope = f.coordinator.bindGoal(f.owner);
    await f.coordinator.runAction({ kind: "jump" }, f.authority, f.controller.signal, async () => {
      expect(() =>
        f.coordinator.reviseGoalQuantity(scope, {
          ...f.owner,
          resourceGoal: { ...f.owner.resourceGoal, count: 4 },
        }),
      ).toThrow("RESOURCE_EVIDENCE_ACTION_IN_PROGRESS");
    });
    expect(f.coordinator.isCurrentGoal(scope)).toBe(true);
  });

  it("preserves a replacement goal installed during the final session check", () => {
    const f = fixture();
    const scope = f.coordinator.bindGoal(f.owner);
    let replacement: typeof scope | undefined;
    const proposed = {
      ...f.owner,
      resourceGoal: { ...f.owner.resourceGoal, count: 4 },
      isLive() {
        f.options.isSessionCurrent = () => {
          replacement = f.coordinator.bindGoal({ ...f.owner, goalId: "other" });
          return true;
        };
        return true;
      },
    };
    expect(() => f.coordinator.reviseGoalQuantity(scope, proposed)).toThrow(
      "RESOURCE_EVIDENCE_STALE",
    );
    expect(f.coordinator.isCurrentGoal(replacement!)).toBe(true);
  });

  it("orders begin, owned SDK dispatch and seal then credits only the captured goal", async () => {
    const f = fixture();
    const scope = f.coordinator.bindGoal(f.owner);
    await f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch);
    expect(f.events).toEqual(["hello", "begin", "sdk-write", "seal"]);
    expect(f.writes).toEqual(["window_click"]);
    expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(3);
    f.transport.write("window_click", {});
    expect(f.writes).toEqual(["window_click"]);
  });

  it("records actual one and reports short output even when current holdings are three", async () => {
    const f = fixture();
    f.output(1);
    const scope = f.coordinator.bindGoal(f.owner);
    await expect(
      f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch),
    ).rejects.toThrow("RESOURCE_CRAFT_OUTPUT_SHORT");
    expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(1);
    expect(f.writes).toHaveLength(1);
  });

  it.each(["begin", "seal"] as const)(
    "rejects authority revoked during %s, never crediting a late receipt",
    async (phase) => {
      const f = fixture();
      f.pause(phase);
      const scope = f.coordinator.bindGoal(f.owner);
      const run = f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch);
      const result = expect(run).rejects.toThrow();
      await vi.waitFor(() => expect(f.markers.some((m) => m.kind === phase)).toBe(true), {
        interval: 1,
      });
      f.revoke();
      f.release();
      await result;
      expect(f.writes).toHaveLength(phase === "begin" ? 0 : 1);
      expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
    },
  );

  it.each(["begin", "seal"] as const)(
    "abort during %s revokes the writer before any detached callback",
    async (phase) => {
      const f = fixture();
      f.pause(phase);
      const scope = f.coordinator.bindGoal(f.owner);
      let late = () => {};
      const run = f.coordinator.runAction(craft, f.authority, f.controller.signal, async () => {
        late = captureWriterCallback(() => f.transport.write("window_click", {}));
        await f.dispatch();
      });
      const result = expect(run).rejects.toThrow();
      await vi.waitFor(() => expect(f.markers.some((m) => m.kind === phase)).toBe(true), {
        interval: 1,
      });
      f.controller.abort();
      late();
      f.release();
      await result;
      expect(f.writes).toHaveLength(phase === "begin" ? 0 : 1);
      expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
    },
  );

  it("keeps operation IDs increasing when a coordinator is reconstructed on the same writer", async () => {
    const f = fixture();
    await f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch);
    const replacement = new ResourceEvidenceCoordinator(f.options);
    await replacement.runAction(craft, f.authority, f.controller.signal, f.dispatch);
    expect(f.markers.filter((m) => m.kind === "begin").map((m) => m.op)).toEqual(["1", "2"]);
    expect(f.writes).toHaveLength(2);
  });

  it("never credits an action with no matching task attribution", async () => {
    const f = fixture();
    const scope = f.coordinator.bindGoal(f.owner);
    await f.coordinator.runAction(
      craft,
      { ...f.authority, taskLease: null },
      f.controller.signal,
      f.dispatch,
    );
    expect(f.writes).toHaveLength(1);
    expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
  });

  it.each([15_000, 670_000])(
    "revokes stalled smelting before Bridge expiry or its earlier action deadline (%i)",
    async (actionDeadlineAt) => {
      const f = fixture();
      const deadline = Math.min(85_000, actionDeadlineAt);
      const authority = { ...f.authority, actionDeadlineAt };
      let late = () => {};
      const run = f.coordinator.runAction(
        { kind: "smelt_item", itemName: "iron_ore", count: 64 },
        authority,
        f.controller.signal,
        async (signal) => {
          await f.dispatch();
          late = captureWriterCallback(() => f.transport.write("window_click", {}));
          await new Promise<void>((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          );
        },
      );
      const result = expect(run).rejects.toThrow("RESOURCE_EVIDENCE_TIMEOUT");
      await vi.advanceTimersByTimeAsync(deadline - 1);
      expect(f.events).toEqual(["hello", "begin", "sdk-write"]);
      await vi.advanceTimersByTimeAsync(1);
      await result;
      late();
      expect(f.events).toEqual(["hello", "begin", "sdk-write", "cancel"]);
      expect(authority.actionDeadlineAt).toBe(actionDeadlineAt);
      expect(f.controller.signal.aborted).toBe(false);
    },
  );

  it.each(["hello", "begin", "seal"] as const)(
    "does not extend the original deadline while awaiting %s",
    async (phase) => {
      const f = fixture();
      f.pause(phase);
      const scope = f.coordinator.bindGoal(f.owner);
      const run = f.coordinator.runAction(
        craft,
        { ...f.authority, actionDeadlineAt: 50 },
        f.controller.signal,
        f.dispatch,
      );
      const result = expect(run).rejects.toThrow();
      await vi.waitFor(() => expect(f.markers.some((m) => m.kind === phase)).toBe(true), {
        interval: 1,
      });
      await vi.advanceTimersByTimeAsync(50);
      await result;
      f.release();
      expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
      expect(f.writes).toHaveLength(phase === "seal" ? 1 : 0);
    },
  );

  it("keeps ordinary movement/look/jump/wait free of evidence RPC and hidden waits", async () => {
    const f = fixture();
    let dispatched = 0;
    for (const action of [
      { kind: "move_to", position: { x: 0, y: 0, z: 0 } },
      { kind: "look_at", position: { x: 0, y: 0, z: 0 } },
      { kind: "jump" },
      { kind: "wait", milliseconds: 1 },
    ] as const) {
      await f.coordinator.runAction(action, f.authority, f.controller.signal, async () => {
        dispatched++;
      });
    }
    expect(dispatched).toBe(4);
    expect(f.markers).toEqual([]);
  });

  it("opens an owned writer for sleeping without adding an inventory RPC or delaying SDK entry", async () => {
    const f = fixture();
    let entered = false;
    const run = f.coordinator.runAction(
      { kind: "sleep_in_bed", position: { x: 0, y: 64, z: 0 } },
      f.authority,
      f.controller.signal,
      async () => {
        entered = true;
        f.transport.write("block_place", {});
      },
    );
    const synchronousEntry = entered;
    await run;
    expect(synchronousEntry).toBe(true);
    expect(f.markers).toEqual([]);
    expect(f.writes).toEqual(["block_place"]);
  });

  it.each(["hello", "begin", "seal"] as const)(
    "rejects a goal invalidated during %s, not only a false action predicate",
    async (phase) => {
      const f = fixture();
      f.pause(phase);
      const scope = f.coordinator.bindGoal(f.owner);
      const run = f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch);
      const result = expect(run).rejects.toThrow();
      await vi.waitFor(() => expect(f.markers.some((m) => m.kind === phase)).toBe(true), {
        interval: 1,
      });
      f.coordinator.invalidateGoal(scope);
      f.release();
      await result;
      expect(f.writes).toHaveLength(phase === "seal" ? 1 : 0);
      expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
    },
  );

  it.each(["goal", "ownerRevision"] as const)(
    "does not dispatch after %s changes while begin is pending",
    async (change) => {
      const f = fixture();
      f.pause("begin");
      const scope = f.coordinator.bindGoal(f.owner);
      const run = f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch);
      const result = expect(run).rejects.toThrow();
      await vi.waitFor(() => expect(f.markers.some((m) => m.kind === "begin")).toBe(true), {
        interval: 1,
      });
      if (change === "goal") f.coordinator.bindGoal({ ...f.owner, goalId: "help-B" });
      else f.owner.ownerRevision++;
      f.release();
      await result;
      expect(f.writes).toEqual([]);
      expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
    },
  );

  it.each(["craft_item", "move_to"] as const)(
    "delivers the original shorter goal deadline into %s SDK cleanup",
    async (kind) => {
      const f = fixture();
      f.owner.deadlineAt = 50;
      f.coordinator.bindGoal(f.owner);
      let entered = false;
      let cleaned = false;
      const action =
        kind === "craft_item"
          ? craft
          : ({ kind: "move_to", position: { x: 0, y: 64, z: 0 } } as const);
      const run = f.coordinator
        .runAction(
          action,
          f.authority,
          f.controller.signal,
          async (effectiveSignal?: AbortSignal) => {
            entered = true;
            const signal = effectiveSignal ?? f.controller.signal;
            await new Promise<void>((_resolve, reject) =>
              signal.addEventListener(
                "abort",
                () => {
                  cleaned = true;
                  reject(new Error("SDK cleanup acknowledged"));
                },
                { once: true },
              ),
            );
          },
        )
        .catch(() => {});
      try {
        await vi.waitFor(() => expect(entered).toBe(true), { interval: 1 });
        await vi.advanceTimersByTimeAsync(50);
        expect(cleaned).toBe(true);
      } finally {
        f.controller.abort();
        await run;
      }
    },
  );

  it("permanently retires session evidence when the operation counter actually exhausts", async () => {
    const f = fixture();
    const scope = f.coordinator.bindGoal(f.owner);
    await f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch);
    expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(3);
    const increment = evidenceCodec.nextEvidenceCounter;
    const spy = vi
      .spyOn(evidenceCodec, "nextEvidenceCounter")
      .mockImplementationOnce(() => increment("9223372036854775807"));
    try {
      await expect(
        f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch),
      ).rejects.toThrow("RESOURCE_EVIDENCE_LIMIT");
    } finally {
      spy.mockRestore();
    }
    expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
    await expect(
      f.coordinator.runAction(craft, f.authority, f.controller.signal, f.dispatch),
    ).rejects.toThrow();
    expect(f.writes).toHaveLength(1);
  });

  it.each(["invalidate", "replace"] as const)(
    "immediately signals old SDK cleanup when its captured goal is %s",
    async (boundary) => {
      const f = fixture();
      const scope = f.coordinator.bindGoal(f.owner);
      let cleaned = false;
      const run = f.coordinator
        .runAction(
          { kind: "move_to", position: { x: 0, y: 64, z: 0 } },
          f.authority,
          f.controller.signal,
          async (signal) => {
            await new Promise<void>((_resolve, reject) =>
              signal.addEventListener(
                "abort",
                () => {
                  cleaned = true;
                  reject(new Error("captured SDK cleanup"));
                },
                { once: true },
              ),
            );
          },
        )
        .catch(() => {});
      try {
        if (boundary === "invalidate") f.coordinator.invalidateGoal(scope);
        else f.coordinator.bindGoal({ ...f.owner, goalId: "help-B" });
        expect(cleaned).toBe(true);
        await run;
        expect(f.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
      } finally {
        f.controller.abort();
        await run;
      }
    },
  );

  it("does not let invalidation of an old scope cancel a new goal's SDK dispatch", async () => {
    const f = fixture();
    const old = f.coordinator.bindGoal(f.owner);
    const next = f.coordinator.bindGoal({ ...f.owner, goalId: "help-B" });
    let cleaned = false;
    const run = f.coordinator
      .runAction(
        { kind: "move_to", position: { x: 0, y: 64, z: 0 } },
        f.authority,
        f.controller.signal,
        async (signal) => {
          await new Promise<void>((_resolve, reject) =>
            signal.addEventListener(
              "abort",
              () => {
                cleaned = true;
                reject(new Error("SDK stopped"));
              },
              { once: true },
            ),
          );
        },
      )
      .catch(() => {});
    try {
      f.coordinator.invalidateGoal(old);
      expect(cleaned).toBe(false);
      expect(f.coordinator.confirmedCraftCount(next, "bread")).toBe(0);
    } finally {
      f.controller.abort();
      await run;
    }
  });
});
