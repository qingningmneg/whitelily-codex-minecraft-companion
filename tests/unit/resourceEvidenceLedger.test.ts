import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceEvidenceLedger } from "../../src/resources/resourceEvidenceLedger.js";
import { ResourceEvidenceClient } from "../../src/minecraft/resourceEvidenceClient.js";
import type {
  ResourceEvidenceOwner,
  GoalEvidenceScope,
} from "../../src/minecraft/resourceEvidencePort.js";
import {
  decodeEvidenceRequest,
  encodeEvidenceResponse,
} from "../../src/minecraft/resourceEvidenceProtocol.js";
import { verifyGoalEvidence } from "../../src/companion/goalEvidenceVerifier.js";

const clients: ResourceEvidenceClient[] = [];
const goal = {
  itemName: "bread",
  count: 3,
  origin: "self_craft",
  maintenance: "restore_crop",
} as const;
function fixture() {
  let live = true;
  let sequence = 0;
  let made = 1;
  let verified = true;
  let operation = 0;
  const transport = Object.assign(new EventEmitter(), {
    write(name: string, packet: any) {
      if (name !== "custom_payload") throw new Error("unexpected physical write");
      const request = decodeEvidenceRequest(packet.data);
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
          seq: String(++sequence),
          status: "ready",
          ...(request.op ? { op: request.op } : {}),
          ...(request.kind === "hello"
            ? { capabilities: { inventory: true, craftPickup: true } }
            : {}),
          ...(request.kind === "seal"
            ? {
                inventory: {
                  slots: Array.from({ length: 41 }, (_, slot) =>
                    slot === 10 ? { name: "minecraft:bread", count: 3 } : null,
                  ),
                  menu: "inventory" as const,
                  grid: [null, null, null, null],
                  cursor: null,
                  complete: true,
                },
                craft: {
                  verified,
                  takes: [{ takeId: "1", itemName: "minecraft:bread", usableCount: made }],
                },
              }
            : {}),
        }),
      });
    },
  });
  const client = new ResourceEvidenceClient(transport, {
    now: Date.now,
    isCurrent: () => true,
    revision: () => 0n,
  });
  clients.push(client);
  const ledger = new ResourceEvidenceLedger({ client, now: Date.now });
  const owner: ResourceEvidenceOwner = {
    goalId: "goal-A",
    taskLease: { id: "task-A", startedAt: 0 },
    worldGeneration: 1,
    ownerRevision: 1,
    deadlineAt: 10000,
    resourceGoal: { ...goal },
    isLive: () => live,
  };
  const produce = async (op: string, count = 1, trustedCraft = true) => {
    made = count;
    verified = trustedCraft;
    const signal = new AbortController().signal;
    await client.hello(signal);
    await client.begin(op, signal, Date.now() + 2000);
    return client.seal(op, 0n, signal, Date.now() + 2000);
  };
  const receipt = async (scope: GoalEvidenceScope, count = 1, trustedCraft = true) => {
    const op = String(++operation);
    ledger.reserveOperation(scope, op);
    return produce(op, count, trustedCraft);
  };
  return {
    client,
    ledger,
    owner,
    produce,
    receipt,
    stop: () => {
      live = false;
    },
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  vi.useRealTimers();
});

describe("goal-scoped server craft ledger (automated exact client receipts)", () => {
  it("moves verified credit once across quantity changes without reviving old seals", async () => {
    const f = fixture();
    const first = f.ledger.bindGoal(f.owner);
    const old = await f.receipt(first, 2);
    f.ledger.accept(first, old);
    expect(f.ledger.isCurrentGoal(first)).toBe(true);
    f.stop(); // The service changed the count, making the previous owner predicate stale.
    const larger = { ...f.owner, isLive: () => true, resourceGoal: { ...goal, count: 5 } };
    const next = f.ledger.reviseGoalQuantity(first, larger);
    expect(next).not.toBe(first);
    expect(f.ledger.isCurrentGoal(first)).toBe(false);
    expect(f.ledger.bindGoal(larger)).toBe(next);
    expect(f.ledger.count(next, "bread")).toBe(2);
    expect(() => f.ledger.accept(first, old)).toThrow("RESOURCE_EVIDENCE_STALE");
    expect(() => f.ledger.reviseGoalQuantity(first, larger)).toThrow("RESOURCE_EVIDENCE_STALE");
    const fresh = await f.receipt(next, 1);
    expect(() => f.ledger.accept(next, old)).toThrow("RESOURCE_EVIDENCE_STALE");
    f.ledger.accept(next, fresh);
    const last = f.ledger.reviseGoalQuantity(next, { ...larger, resourceGoal: goal });
    f.ledger.invalidate(first);
    expect(f.ledger.count(last, "bread")).toBe(3);
    expect(() => f.ledger.accept(last, fresh)).toThrow("RESOURCE_EVIDENCE_STALE");
    vi.setSystemTime(10_000);
    expect(f.ledger.count(last, "bread")).toBe(0);
  });

  it("permits only a different count on the identical self-craft goal and authority", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    f.ledger.accept(scope, await f.receipt(scope));
    const changed = { ...goal, count: 4 };
    const owner = { ...f.owner, resourceGoal: changed };
    const invalid: ResourceEvidenceOwner[] = [
      f.owner,
      { ...owner, goalId: "other" },
      { ...owner, ownerRevision: 2 },
      { ...owner, worldGeneration: 2 },
      { ...owner, deadlineAt: 10_001 },
      { ...owner, taskLease: { ...owner.taskLease, id: "other" } },
      { ...owner, taskLease: { ...owner.taskLease, startedAt: 1 } },
      { ...owner, isLive: () => false },
      { ...owner, resourceGoal: { ...changed, count: 65 } },
      { ...owner, resourceGoal: { ...changed, origin: "have" } },
      { ...owner, resourceGoal: { ...changed, itemName: "minecraft:bread" } },
      { ...owner, resourceGoal: { ...changed, itemName: "stick" } },
      { ...owner, resourceGoal: { ...changed, maintenance: "none" } },
    ];
    vi.setSystemTime(10);
    for (const candidate of invalid) {
      expect(() => f.ledger.reviseGoalQuantity(scope, candidate)).toThrow();
      expect(f.ledger.count(scope, "bread")).toBe(1);
    }
    const have = f.ledger.bindGoal({ ...f.owner, resourceGoal: { ...goal, origin: "have" } });
    expect(() =>
      f.ledger.reviseGoalQuantity(have, { ...owner, resourceGoal: { ...changed, origin: "have" } }),
    ).toThrow();
  });

  it("does not transfer an outstanding claim or consume it on rejection", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    const receipt = await f.receipt(scope);
    expect(() =>
      f.ledger.reviseGoalQuantity(scope, { ...f.owner, resourceGoal: { ...goal, count: 4 } }),
    ).toThrow("RESOURCE_EVIDENCE_ACTION_IN_PROGRESS");
    f.ledger.accept(scope, receipt);
    expect(f.ledger.count(scope, "bread")).toBe(1);
  });

  it.each(["old", "new", "revoke", "replace", "session", "expiry"] as const)(
    "rechecks %s after the new live predicate before publishing a revision",
    async (boundary) => {
      const f = fixture();
      const scope = f.ledger.bindGoal(f.owner);
      f.ledger.accept(scope, await f.receipt(scope));
      let replacement: GoalEvidenceScope | undefined;
      const proposed: ResourceEvidenceOwner = {
        ...f.owner,
        resourceGoal: { ...goal, count: 4 },
        isLive() {
          if (boundary === "old") f.owner.ownerRevision++;
          if (boundary === "new") this.resourceGoal.count++;
          if (boundary === "revoke") f.ledger.invalidate(scope);
          if (boundary === "replace")
            replacement = f.ledger.bindGoal({ ...f.owner, goalId: "other" });
          if (boundary === "session") f.client.close();
          if (boundary === "expiry") vi.setSystemTime(10_000);
          return true;
        },
      };
      expect(() => f.ledger.reviseGoalQuantity(scope, proposed)).toThrow();
      if (boundary === "replace") {
        expect(f.ledger.isCurrentGoal(replacement!)).toBe(true);
        expect(f.ledger.count(replacement!, "bread")).toBe(0);
      }
    },
  );

  it("credits actual one rather than held three, so have3 passes but self_craft3 does not", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    const receipt = await f.receipt(scope, 1);
    f.ledger.accept(scope, receipt);
    expect(f.ledger.count(scope, "bread")).toBe(1);
    const evidence = {
      resourceGoal: { ...goal },
      currentWorldGeneration: 1,
      inventoryWorldGeneration: 1,
      inventory: {
        items: [{ name: "bread", count: 3 }],
        equipment: [],
        complete: true,
        observedAt: "1970-01-01T00:00:00.000Z",
      },
      confirmedCraftCount: f.ledger.count(scope, "bread"),
      outstandingPlots: 0,
      maintenanceAvailable: true,
      observationStartedAt: 0,
      now: 0,
    };
    expect(
      verifyGoalEvidence({ ...evidence, resourceGoal: { ...goal, origin: "have" } }).status,
    ).toBe("completed");
    expect(verifyGoalEvidence(evidence).reasonCodes).toContain("RESOURCE_CRAFT_ORIGIN_UNVERIFIED");
  });

  it("positively verifies actual three and current three once, without counting a repeated receipt twice", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    const receipt = await f.receipt(scope, 3);
    f.ledger.accept(scope, receipt);
    f.ledger.accept(scope, receipt);
    expect(f.ledger.count(scope, "minecraft:bread")).toBe(3);
    expect(
      verifyGoalEvidence({
        resourceGoal: goal,
        currentWorldGeneration: 1,
        inventoryWorldGeneration: 1,
        inventory: {
          items: [{ name: "bread", count: 3 }],
          equipment: [],
          complete: true,
          observedAt: "1970-01-01T00:00:00.000Z",
        },
        confirmedCraftCount: f.ledger.count(scope, "bread"),
        outstandingPlots: 0,
        maintenanceAvailable: true,
        observationStartedAt: 0,
        now: 0,
      }).status,
    ).toBe("completed");
    expect(f.ledger.count({ ...scope }, "bread")).toBe(0);
  });

  it("rejects structurally copied and foreign-client receipts before granting any origin", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    const receipt = await f.receipt(scope, 1);
    expect(() => f.ledger.accept(scope, { ...receipt })).toThrow("RESOURCE_EVIDENCE_STALE");
    const other = fixture();
    const foreign = await other.produce("1", 3);
    expect(() => f.ledger.accept(scope, foreign)).toThrow("RESOURCE_EVIDENCE_STALE");
    expect(f.ledger.count(scope, "bread")).toBe(0);
    f.ledger.accept(scope, receipt);
    expect(f.ledger.count(scope, "bread")).toBe(1);
  });

  it("preserves a same-goal scope and count without renewing its original deadline", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    f.ledger.accept(scope, await f.receipt(scope, 1));
    vi.setSystemTime(1000);
    expect(
      f.ledger.bindGoal({
        ...f.owner,
        resourceGoal: { ...goal },
        taskLease: { ...f.owner.taskLease },
      }),
    ).toBe(scope);
    expect(f.ledger.count(scope, "bread")).toBe(1);
    expect(() => f.ledger.bindGoal({ ...f.owner, deadlineAt: 20000 })).toThrow(
      "RESOURCE_EVIDENCE_OWNER_CHANGED",
    );
    vi.setSystemTime(10000);
    expect(f.ledger.count(scope, "bread")).toBe(0);
  });

  it("never lends A's receipts or late cleanup to a help goal or a later A scope", async () => {
    const f = fixture();
    const first = f.ledger.bindGoal(f.owner);
    const old = await f.receipt(first, 1);
    f.ledger.accept(first, old);
    const help = f.ledger.bindGoal({
      ...f.owner,
      goalId: "help-B",
      taskLease: { id: "task-B", startedAt: 0 },
    });
    expect(f.ledger.count(first, "bread")).toBe(0);
    f.ledger.reserveOperation(help, "2");
    f.ledger.discardOperation("1");
    expect(() => f.ledger.accept(help, old)).toThrow("RESOURCE_EVIDENCE_STALE");
    f.ledger.accept(help, await f.produce("2", 1));
    expect(f.ledger.count(help, "bread")).toBe(1);
    const again = f.ledger.bindGoal({ ...f.owner });
    expect(again).not.toBe(first);
    expect(f.ledger.count(again, "bread")).toBe(0);
    expect(() => f.ledger.accept(again, old)).toThrow("RESOURCE_EVIDENCE_STALE");
  });

  it("requires a pre-existing exact goal operation claim, not just a genuine current receipt", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    const receipt = await f.produce("1", 3);
    expect(() => f.ledger.accept(scope, receipt)).toThrow("RESOURCE_EVIDENCE_STALE");
    expect(f.ledger.count(scope, "bread")).toBe(0);
  });

  it.each(["owner", "client", "invalidate", "restart"] as const)(
    "retires old counts and late receipts on %s",
    async (boundary) => {
      const f = fixture();
      const scope = f.ledger.bindGoal(f.owner);
      const receipt = await f.receipt(scope, 1);
      f.ledger.accept(scope, receipt);
      let ledger = f.ledger;
      if (boundary === "owner") f.stop();
      else if (boundary === "client") f.client.close();
      else if (boundary === "invalidate") f.ledger.invalidate(scope);
      else ledger = new ResourceEvidenceLedger({ client: f.client, now: Date.now });
      expect(ledger.count(scope, "bread")).toBe(0);
      expect(() => ledger.accept(scope, receipt)).toThrow("RESOURCE_EVIDENCE_STALE");
    },
  );

  it.each(["worldGeneration", "ownerRevision"] as const)(
    "detects mutation of captured %s instead of adopting its new authority",
    async (field) => {
      const f = fixture();
      const scope = f.ledger.bindGoal(f.owner);
      f.ledger.accept(scope, await f.receipt(scope, 1));
      f.owner[field]++;
      expect(f.ledger.count(scope, "bread")).toBe(0);
      expect(() => f.ledger.reserveOperation(scope, "2")).toThrow("RESOURCE_EVIDENCE_STALE");
    },
  );

  it("never credits an explicitly unverified craft dimension even when inventory is complete", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    const receipt = await f.receipt(scope, 3, false);
    expect(receipt.inventory.complete).toBe(true);
    expect(() => f.ledger.accept(scope, receipt)).toThrow("RESOURCE_CRAFT_ORIGIN_UNVERIFIED");
    expect(f.ledger.count(scope, "bread")).toBe(0);
  });

  it("refuses to preclaim an operation already sealed by the client, even in a rebuilt ledger", async () => {
    const f = fixture();
    const oldReceipt = await f.produce("1", 3);
    const rebuilt = new ResourceEvidenceLedger({ client: f.client, now: Date.now });
    const scope = rebuilt.bindGoal(f.owner);
    expect(() => rebuilt.reserveOperation(scope, "1")).toThrow("RESOURCE_EVIDENCE_STALE");
    expect(() => rebuilt.accept(scope, oldReceipt)).toThrow("RESOURCE_EVIDENCE_STALE");
    expect(rebuilt.count(scope, "bread")).toBe(0);
  });

  it("does not retain an old claim if its live callback synchronously invalidates the scope", () => {
    const f = fixture();
    let invalidate = false;
    let scope: GoalEvidenceScope;
    f.owner.isLive = () => {
      if (invalidate) f.ledger.invalidate(scope);
      return true;
    };
    scope = f.ledger.bindGoal(f.owner);
    invalidate = true;
    expect(() => f.ledger.reserveOperation(scope, "1")).toThrow("RESOURCE_EVIDENCE_STALE");
    const replacement = f.ledger.bindGoal({ ...f.owner, goalId: "goal-B", isLive: () => true });
    expect(() => f.ledger.reserveOperation(replacement, "2")).not.toThrow();
  });

  it("invokes the captured live predicate on its original owner", async () => {
    const f = fixture();
    f.owner.isLive = function () {
      return this.goalId === "goal-A";
    };
    const scope = f.ledger.bindGoal(f.owner);
    f.ledger.accept(scope, await f.receipt(scope, 3));
    expect(f.ledger.count(scope, "bread")).toBe(3);
  });

  it("does not renew a returning task's deadline after a help goal replaced it", () => {
    const f = fixture();
    f.ledger.bindGoal(f.owner);
    f.ledger.bindGoal({ ...f.owner, goalId: "help", taskLease: { id: "help-task", startedAt: 0 } });
    expect(() => f.ledger.bindGoal({ ...f.owner, deadlineAt: 20000 })).toThrow(
      "RESOURCE_EVIDENCE_OWNER_CHANGED",
    );
  });

  it("does not return a replacement goal's scope from a reentrant same-goal bind", () => {
    const f = fixture();
    let probes = 0;
    let replacement: GoalEvidenceScope | undefined;
    f.owner.isLive = () => {
      if (++probes === 3)
        replacement = f.ledger.bindGoal({ ...f.owner, goalId: "goal-B", isLive: () => true });
      return true;
    };
    f.ledger.bindGoal(f.owner);
    expect(() => f.ledger.bindGoal({ ...f.owner })).toThrow("RESOURCE_EVIDENCE_STALE");
    expect(replacement).toBeDefined();
    expect(() => f.ledger.reserveOperation(replacement!, "1")).not.toThrow();
  });

  it.each([2, 3])("does not recreate a scope invalidated during bind probe %s", (atProbe) => {
    const f = fixture();
    let probes = 0;
    let scope: GoalEvidenceScope;
    f.owner.isLive = () => {
      if (++probes === atProbe) f.ledger.invalidate(scope);
      return true;
    };
    scope = f.ledger.bindGoal(f.owner);
    expect(() => f.ledger.bindGoal({ ...f.owner })).toThrow("RESOURCE_EVIDENCE_STALE");
    expect(f.ledger.count(scope, "bread")).toBe(0);
  });

  it("accumulates separate operations with operation-local take IDs, never counting current holdings", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    f.ledger.accept(scope, await f.receipt(scope, 2));
    f.ledger.accept(scope, await f.receipt(scope, 1));
    expect(f.ledger.count(scope, "bread")).toBe(3);
  });

  it("keeps the previous total unchanged when a strict-codec count would overflow on addition", async () => {
    const f = fixture();
    const scope = f.ledger.bindGoal(f.owner);
    f.ledger.accept(scope, await f.receipt(scope, Number.MAX_SAFE_INTEGER));
    const extra = await f.receipt(scope, 1);
    expect(() => f.ledger.accept(scope, extra)).toThrow("RESOURCE_EVIDENCE_LIMIT");
    expect(f.ledger.count(scope, "bread")).toBe(Number.MAX_SAFE_INTEGER);
    f.ledger.discardOperation(extra.operationId);
  });

  it.each(["goal", "lease", "deadline", "predicate"] as const)(
    "permanently retires counts when captured %s content changes",
    async (field) => {
      const f = fixture();
      const scope = f.ledger.bindGoal(f.owner);
      f.ledger.accept(scope, await f.receipt(scope, 3));
      if (field === "goal") f.owner.resourceGoal = { ...f.owner.resourceGoal, count: 4 };
      else if (field === "lease") f.owner.taskLease.id = "different-task";
      else if (field === "deadline") f.owner.deadlineAt++;
      else f.owner.isLive = () => true;
      expect(f.ledger.count(scope, "bread")).toBe(0);
      expect(() => f.ledger.reserveOperation(scope, "2")).toThrow("RESOURCE_EVIDENCE_STALE");
    },
  );
});
