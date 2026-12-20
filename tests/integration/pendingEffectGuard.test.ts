import { expect, it, vi } from "vitest";
import { fixture } from "../support/survivalFixture.js";
import { PendingEffectGuard } from "../../src/resources/pendingEffectGuard.js";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

it.each(["manual", "autonomous", "lostScope"])(
  "preserves the original guard for unconfigured manual play only (%s)",
  async (kind) => {
    const { game, ledger } = await fixture();
    const prepare = vi.fn(async () => ({ allowed: true as const, settle: async () => {} }));
    const guard = new PendingEffectGuard({
      minecraft: game,
      ledger,
      lifecycle: { prepare },
      scope: () => null,
      requiresScope: () => kind === "lostScope",
    });
    const request = await guard.prepare(
      { kind: "consume_item", itemName: "bread" },
      {
        owner: game.world.botPosition,
        ...(kind === "autonomous" ? { autonomousSurvival: true as const } : {}),
      },
      new AbortController().signal,
      () => true,
    );
    expect(request.allowed).toBe(kind === "manual");
    expect(prepare).toHaveBeenCalledTimes(kind === "manual" ? 1 : 0);
  },
);

it.each(["offline", "reserve"])(
  "rechecks %s after the asynchronous ledger write",
  async (cause) => {
    const f = await fixture();
    const begin = f.ledger.beginEffect.bind(f.ledger);
    f.ledger.beginEffect = async (input) => {
      const id = await begin(input);
      if (cause === "offline") f.game.ownerOnline = false;
      else f.stock.bread = 1;
      return id;
    };
    await f.command("eat");
    await f.run();
    expect(f.game.consumeItem).not.toHaveBeenCalled();
    expect(await f.ledger.pending(f.identity)).toHaveLength(0);
  },
);
it("never dispatches when ledger creation fails or the scope is revoked", async () => {
  const f = await fixture();
  const original = f.ledger.beginEffect.bind(f.ledger);
  f.ledger.beginEffect = async (input) => {
    const id = await original(input);
    f.identity.ownerRevision++;
    return id;
  };
  await f.command("eat");
  await f.run();
  expect(f.actions).toEqual([]);
  expect(await f.ledger.pending(f.identity)).toHaveLength(0);
  f.ledger.beginEffect = original;
  await writeFile(join(f.dataRoot, "pending-effects.json"), "{");
  await f.command("eat");
  await f.run();
  expect(f.actions).toEqual([]);
});

it("blocks repeated manual bread input even after a late or missing server receipt", async () => {
  const f = await fixture();
  const lifecycle = { prepare: async () => ({ allowed: true as const, settle: async () => {} }) };
  const guard = new PendingEffectGuard({
    minecraft: f.game,
    ledger: f.ledger,
    lifecycle,
    scope: () => f.identity,
  });
  const store = new ConfirmationStore();
  const executor = new ActionExecutor(
    f.game,
    new SafetyEngine(store),
    store,
    () => "Owner",
    () => {},
    undefined,
    guard,
  );
  f.stock.wheat = 6;
  f.game.craftItem = vi.fn(async () => {
    f.stock.wheat! -= 3;
    throw new Error("timeout");
  });
  const craft = () =>
    executor.execute(
      { kind: "craft_item", itemName: "bread", count: 1 },
      {
        owner: f.game.world.botPosition,
        taskLease: { id: "task", startedAt: 123 },
        worldGeneration: 1,
      },
    );
  expect((await craft()).status).toBe("failed");
  expect((await craft()).status).toBe("denied");
  expect(f.game.craftItem).toHaveBeenCalledTimes(1);
  const row = (await f.ledger.pending(f.identity))[0]!;
  expect(await f.survival.command("!survival status", "game", () => true)).not.toContain(row.id);
  expect(await f.command("status")).toContain(row.id);
  await f.survival.command("!survival review " + row.id, "game", () => true);
  expect(await f.ledger.pending(f.identity)).toHaveLength(1);
  await f.command("review " + row.id);
  expect(await f.ledger.pending(f.identity)).toHaveLength(0);
  expect(f.game.craftItem).toHaveBeenCalledTimes(1);
});

it("rejects an unauthenticated plot before reading receipts or reserving a pending effect", async () => {
  const f = await fixture();
  const receipts = vi.spyOn(f.game, "getResourceEvidence").mockImplementation(() => {
    throw new Error("unavailable");
  });
  const begin = vi.spyOn(f.ledger, "beginEffect");
  const action = {
    kind: "harvest_crop",
    cropName: "wheat",
    position: { x: 1, y: 64, z: 0 },
  } as const;
  const context = {
    owner: f.game.world.botPosition,
    taskLease: { id: "stale", startedAt: 1 },
    worldGeneration: 1,
    wheatFarmingAllowed: true,
  };
  await expect(f.executor.execute(action, { ...context, spawn: action.position })).resolves.toEqual(
    { status: "denied", reason: "Spawn protection radius is 16 blocks" },
  );
  await expect(
    f.executor.execute(action, { ...context, spawn: { x: 80, y: 64, z: 80 } }),
  ).resolves.toEqual({ status: "denied", reason: "RESOURCE_TASK_AUTHORITY_REQUIRED" });
  expect(receipts).not.toHaveBeenCalled();
  expect(begin).not.toHaveBeenCalled();
  expect(f.game.harvestCrop).not.toHaveBeenCalled();
});
