import { afterEach, expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import {
  fishingActions,
  fishingDeliveryActions,
  runOwnerFishing,
} from "../../src/companion/ownerFishing.js";
import type { DeliveryAccess } from "../../src/companion/ownerDeliveryController.js";
import { TaskController } from "../../src/companion/taskController.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import type { DropOutcome } from "../../src/minecraft/ownerDrop.js";
import type { ResourceEvidencePort } from "../../src/minecraft/resourceEvidencePort.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { effectiveTaskLimits, TaskControllerBudget } from "../../src/safety/taskBudget.js";

// Skip the two inventory/aim settling delays. The real executor, tool budget,
// task permission checks, delivery controller and transfer dispatch remain live.
vi.mock("node:timers/promises", () => ({
  setTimeout: async (_ms: number, _value: unknown, { signal }: { signal: AbortSignal }) =>
    signal.throwIfAborted(),
}));
const active: TaskController[] = [];
afterEach(() => {
  for (const task of active.splice(0)) task.stop("owner_stop");
});
function setup(maxToolCalls = 8, allowed: readonly string[] = fishingDeliveryActions) {
  const taskBudget = new TaskControllerBudget();
  const budget = new TurnToolBudget(taskBudget);
  const taskController = new TaskController(taskBudget);
  active.push(taskController);
  const limits = effectiveTaskLimits({ maxToolCalls });
  const task = taskController.start({
    goal: "钓鱼",
    expectedActions: [...allowed],
    limits,
    stopCondition: "收竿或停止",
  });
  const game = new FakeMinecraftPort();
  game.world.inventorySummary = [{ name: "minecraft:fishing_rod", count: 1 }];
  game.world.ownerPosition = { x: 2, y: 64, z: 0 };
  const controller = new AbortController();
  const scope = { saveId: "world", dimension: "overworld", owner: "TestOwner", character: "Lily" };
  const ledger = {
    beginEffect: vi.fn(async () => "receipt"),
    settleEffect: vi.fn(async () => {}),
    pending: vi.fn(async () => []),
  };
  const delivery: DeliveryAccess = { ledger, scope: () => scope };
  const evidence: ResourceEvidencePort["runAction"] = async (
    _action,
    authority,
    signal,
    dispatch,
  ) => {
    expect(authority.isLive()).toBe(true);
    await dispatch(signal);
  };
  const drop = vi.fn(async (): Promise<DropOutcome> => ({
    sent: true,
    removed: 1,
    picked: "owner",
  }));
  const inventory = vi.fn(async (): Promise<number | null> => 1);
  Object.assign(game, {
    getResourceEvidence: () => ({ runAction: evidence }),
    deliveryCount: inventory,
    dropOneForOwner: drop,
  });
  const cast = vi.spyOn(game, "fish").mockImplementation(async () => {
    game.world.inventorySummary.push({ name: "minecraft:cod", count: 1 });
    return { added: [{ name: "cod", count: 1 }], removed: [] };
  });
  const confirmations = new ConfirmationStore();
  const safety = new SafetyEngine(confirmations, undefined, (lease) =>
    taskController.isLeaseLive(lease),
  );
  const executor = new ActionExecutor(
    game,
    safety,
    confirmations,
    () => scope.owner,
    () => {},
    taskController,
  );
  const execute = vi.spyOn(executor, "execute");
  const ctx = {
    minecraft: game,
    delivery,
    executor,
    budget,
    taskController,
    taskLease: task.lease,
    worldGeneration: 1,
    ownerUsername: scope.owner,
    signal: controller.signal,
    isCurrent: () => true,
    safetyContextProvider: async () => ({ owner: { x: 2, y: 64, z: 0 } }),
  };
  return { ctx, game, execute, cast, controller, scope, drop, inventory, ledger };
}
it.each(["cod", "salmon", "tropical_fish"])(
  "hands a single new %s to the verified owner via the prepaid executor",
  async (name) => {
    const t = setup();
    t.game.world.inventorySummary.push({ name: "cooked_cod", count: 4 });
    t.cast.mockImplementation(async () => {
      t.game.world.inventorySummary.push({ name: "minecraft:" + name, count: 1 });
      return { added: [{ name, count: 1 }], removed: [] };
    });
    const result = await runOwnerFishing(t.ctx, "owner");
    expect(result.status).toBe("completed");
    expect(result).toMatchObject({ pickup: { itemName: name, count: 1 } });
    expect(result.reply).toContain("你捡到了");
    expect(t.execute.mock.calls.map(([a]) => a.kind)).toEqual([
      "equip_item",
      "fish",
      "look_at",
      "transfer_item",
    ]);
    for (const [, context] of t.execute.mock.calls) {
      expect(context.prepaidActionCosts).toEqual({ toolCalls: 1, blockChanges: 0 });
      expect(context.taskLease).toEqual(t.ctx.taskLease);
    }
    expect(t.ctx.taskController.budgetSnapshot().toolCalls).toBe(8);
    expect(t.ctx.budget.snapshot().active).toBe(false);
    expect(t.drop).toHaveBeenCalledWith(
      name,
      t.scope.owner,
      expect.any(AbortSignal),
      expect.any(Function),
      1,
    );
    expect(t.ledger.beginEffect).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "transfer_item",
        target: name + "/1/owner",
        before: { count: 1 },
        autonomous: false,
      }),
    );
    expect(t.ledger.settleEffect).toHaveBeenCalledWith("receipt", "verified");
  },
);

it("keeps the original four-call bag flow independent of owner delivery", async () => {
  const t = setup(4, fishingActions);
  expect((await runOwnerFishing({ ...t.ctx, delivery: undefined })).reply).toMatch(/鳕鱼.*背包/u);
  expect(t.ctx.taskController.budgetSnapshot().toolCalls).toBe(4);
  expect(t.drop).not.toHaveBeenCalled();
});
it.each([
  [3, 0, "还缺 2 根线"],
  [1, 1, "还缺 2 根木棍和 1 根线"],
  [0, 2, "还缺 3 根木棍"],
  [4, 3, "工作台"],
] as const)(
  "counts %i sticks and %i threads without crafting or spending materials",
  async (sticks, threads, detail) => {
    const t = setup();
    const items = [];
    if (sticks > 0) items.push({ name: "minecraft:stick", count: sticks });
    if (threads > 0) items.push({ name: "string", count: threads });
    t.game.world.inventorySummary = structuredClone(items);
    const result = await runOwnerFishing(t.ctx, "owner");
    expect(result.status).toBe("stopped");
    expect(result.reply).toContain(detail);
    expect(t.ctx.taskController.budgetSnapshot().toolCalls).toBe(1);
    expect(t.execute).not.toHaveBeenCalled();
    expect(t.game.world.inventorySummary).toEqual(items);
  },
);
it("requires explicit transfer disclosure, delivery scope and eight available calls before casting", async () => {
  for (const t of [setup(7), setup(8, fishingActions), setup()]) {
    if (
      t.ctx.taskController.current()!.disclosure.expectedActions.includes("transfer_item") &&
      t.ctx.taskController.budgetSnapshot().limits.maxToolCalls === 8
    )
      t.ctx.delivery.scope = () => null;
    expect((await runOwnerFishing(t.ctx, "owner")).status).toBe("stopped");
    expect(t.cast).not.toHaveBeenCalled();
    expect(t.drop).not.toHaveBeenCalled();
  }
});
it.each(["pufferfish", "cooked_cod", "rotten_flesh", "mod:cod", "cod_bucket", "salmon_spawn_egg"])(
  "never hands out %s",
  async (name) => {
    const t = setup();
    t.cast.mockImplementation(async () => {
      t.game.world.inventorySummary.push({ name, count: 1 });
      return { added: [{ name, count: 1 }], removed: [] };
    });
    const result = await runOwnerFishing(t.ctx, "owner");
    expect(result.status).toBe("stopped");
    if (name === "pufferfish") expect(result.reply).toMatch(/河豚.*毒/u);
    expect(t.drop).not.toHaveBeenCalled();
  },
);
it.each([0, 1.5, 2, NaN])("rejects an impossible single-cast gain of %s", async (count) => {
  const t = setup();
  t.cast.mockImplementation(async () => {
    t.game.world.inventorySummary.push({ name: "cod", count });
    return { added: [], removed: [] };
  });
  expect((await runOwnerFishing(t.ctx, "owner")).status).toBe("stopped");
  expect(t.drop).not.toHaveBeenCalled();
});
it("does not pick a stack when the new fish could be mixed with earlier stock", async () => {
  const t = setup();
  t.game.world.inventorySummary.push({ name: "cod", count: 2 });
  expect((await runOwnerFishing(t.ctx, "owner")).reply).toMatch(/原有|之前|原来/u);
  expect(t.ledger.beginEffect).not.toHaveBeenCalled();
  expect(t.drop).not.toHaveBeenCalled();
});
it.each([null, 0, 2])("stops if usable stock is now %s", async (stock) => {
  const t = setup();
  t.inventory.mockResolvedValue(stock);
  expect((await runOwnerFishing(t.ctx, "owner")).status).toBe("stopped");
  expect(t.ledger.beginEffect).not.toHaveBeenCalled();
  expect(t.drop).not.toHaveBeenCalled();
});
it.each(["stale", "danger", "abort", "no_owner", "unconfirmed", "ambiguous"])(
  "revokes handoff after %s",
  async (cause) => {
    const t = setup();
    t.cast.mockImplementation(async () => {
      if (cause === "stale") t.scope.dimension = "the_nether";
      if (cause === "danger")
        t.game.world.nearbyHostiles = [
          { kind: "zombie", entityId: 123, position: { ...t.game.world.botPosition } },
        ];
      if (cause === "abort") t.controller.abort();
      if (cause === "no_owner") delete t.game.world.ownerPosition;
      if (cause === "ambiguous") t.game.world.inventorySummary.push({ name: "salmon", count: 1 });
      if (cause !== "unconfirmed") t.game.world.inventorySummary.push({ name: "cod", count: 1 });
      return { added: [{ name: "cod", count: 1 }], removed: [] };
    });
    expect((await runOwnerFishing(t.ctx, "owner")).status).toBe("stopped");
    expect(t.drop).not.toHaveBeenCalled();
    expect(t.ctx.budget.snapshot().active).toBe(false);
  },
);
it("does not repeat an uncertain write or claim the owner picked it up", async () => {
  const t = setup();
  t.drop.mockResolvedValue({ sent: true, removed: null, picked: "unknown" });
  const result = await runOwnerFishing(t.ctx, "owner");
  expect(result.status).toBe("stopped");
  expect(result.reply).toContain("核实");
  expect(t.ledger.settleEffect).toHaveBeenCalledWith("receipt", "unknown");
  expect(t.drop).toHaveBeenCalledTimes(1);
});
it("does not cast in danger, or release stock after an earlier unsettled transfer", async () => {
  const danger = setup();
  danger.game.world.health = 6;
  expect((await runOwnerFishing(danger.ctx, "owner")).reply).toContain("血量");
  expect(danger.cast).not.toHaveBeenCalled();
  const t = setup();
  t.ctx.delivery.ledger.pending = async () => [
    {
      ...t.scope,
      id: "old",
      at: 0,
      result: "unknown",
      kind: "transfer_item",
      target: "cod/1/owner",
      before: { count: 1 },
      autonomous: false,
    },
  ];
  expect((await runOwnerFishing(t.ctx, "owner")).reply).toContain("核实");
  expect(t.ledger.beginEffect).not.toHaveBeenCalled();
  expect(t.drop).not.toHaveBeenCalled();
});
it.each(["self", "other", "unknown"] as const)(
  "does not report receipt when the collector is %s",
  async (picked) => {
    const t = setup();
    t.drop.mockResolvedValue({ sent: true, removed: 1, picked });
    const result = await runOwnerFishing(t.ctx, "owner");
    expect(result.status).toBe("stopped");
    expect(result.reply).not.toContain("你捡到了");
    expect(result).not.toHaveProperty("pickup");
    expect(t.drop).toHaveBeenCalledTimes(1);
  },
);
it("requires the real action-evidence capability for the local transfer", async () => {
  const t = setup();
  Object.assign(t.game, { getResourceEvidence: () => undefined });
  expect((await runOwnerFishing(t.ctx, "owner")).status).toBe("stopped");
  expect(t.ledger.beginEffect).not.toHaveBeenCalled();
  expect(t.drop).not.toHaveBeenCalled();
});
it.each([
  ["action timed out", "超时"],
  ["no suitable nearby water for fishing", "水面"],
  ["fishing was reeled in but no catch reached the inventory", "鱼获"],
])("explains %s without recasting", async (reason, detail) => {
  const t = setup();
  t.cast.mockRejectedValue(new Error(reason));
  expect((await runOwnerFishing(t.ctx, "owner")).reply).toContain(detail);
  expect(t.cast).toHaveBeenCalledTimes(1);
  expect(t.drop).not.toHaveBeenCalled();
});

it.each(["before", "after"] as const)(
  "names the %s-cast inventory read that failed without guessing stock",
  async (when) => {
    const t = setup();
    const snapshot = t.game.snapshot.bind(t.game);
    vi.spyOn(t.game, "snapshot").mockImplementation(async (owner) => {
      if ((when === "after") === t.cast.mock.calls.length > 0) throw Error("private detail");
      return snapshot(owner);
    });
    const result = await runOwnerFishing(t.ctx, "owner");
    expect(result.reply).toMatch(when === "before" ? /背包.*没有下竿/ : /收竿.*背包/);
    expect(result.reply).not.toMatch(/没找到鱼竿|private detail/);
    expect(t.cast).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
    expect(t.drop).not.toHaveBeenCalled();
  },
);
it("distinguishes a rod equip timeout from a cast timeout", async () => {
  const t = setup();
  t.execute.mockResolvedValueOnce({ status: "failed", reason: "action timed out" });
  expect((await runOwnerFishing(t.ctx)).reply).toMatch(/装备鱼竿.*超时.*没有下竿/);
  expect(t.cast).not.toHaveBeenCalled();
});
it("reports an unsupported bobber instead of a failed catch", async () => {
  const t = setup();
  t.cast.mockRejectedValueOnce(new Error("unsupported fishing bobber"));
  expect((await runOwnerFishing(t.ctx)).reply).toMatch(/版本.*鱼漂/);
  expect(t.cast).toHaveBeenCalledOnce();
});
