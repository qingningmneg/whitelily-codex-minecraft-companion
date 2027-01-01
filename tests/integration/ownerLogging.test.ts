import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { HouseWoodTools } from "../../src/companion/houseWoodTools.js";
import {
  loggingActions,
  requestsLogging,
  runOwnerLogging,
  stemEdgeSupport,
} from "../../src/companion/ownerLogging.js";
import { TaskController } from "../../src/companion/taskController.js";
import type { Vec3 } from "../../src/domain/types.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import {
  createWorldSnapshot,
  loadedHostileWithin,
} from "../../src/minecraft/mineflayerObservation.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import type { InspectedBlock } from "../../src/minecraft/minecraftPort.js";
import { horizontal, sameCell } from "../../src/resources/explorationRoute.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import {
  effectiveTaskLimits,
  TaskControllerBudget,
  type TaskLimits,
} from "../../src/safety/taskBudget.js";

vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: async () => {},
}));

const command = "把我旁边的树砍了";
const root = { x: 5, y: 64, z: 0 };
const offset = (p: Vec3, y: number) => ({ ...p, y: p.y + y });
const controllers: TaskController[] = [];
afterEach(() => {
  for (const task of controllers.splice(0)) task.stop("completed");
});
function setup(
  limits: Partial<TaskLimits> = {},
  expectedActions: readonly string[] = loggingActions,
) {
  const mc = new FakeMinecraftPort();
  mc.ownerOnline = true;
  mc.world.botPosition = { x: 0.5, y: 64, z: 0.5 };
  mc.world.ownerPosition = { x: 8.5, y: 64, z: 0.5 };
  mc.world.inventorySummary = [{ name: "spruce_log", count: 3 }];
  const map = new Map<string, InspectedBlock>();
  const key = (p: Vec3) => [p.x, p.y, p.z].join();
  const put = (position: Vec3, name: string, properties: InspectedBlock["properties"] = {}) =>
    map.set(key(position), { position, name, properties });
  function tree(p = root, height = 4, wood = "spruce") {
    put(offset(p, -1), "dirt");
    for (let y = 0; y < height; ++y) put(offset(p, y), wood + "_log", { axis: "y" });
    put(offset(p, height), wood + "_leaves", { persistent: false, distance: "1" });
  }
  tree();
  vi.spyOn(mc, "findBlocks").mockImplementation(async (q) => {
    const within = [...map.values()].filter(
      (b) =>
        q.names?.includes(b.name) && horizontal(b.position, mc.world.botPosition) <= q.maxDistance,
    );
    return {
      blocks: structuredClone(within.slice(0, q.maxResults)),
      truncated: within.length > q.maxResults,
    };
  });
  const inspect = vi
    .spyOn(mc, "inspectBlock")
    .mockImplementation(async (position) =>
      structuredClone(map.get(key(position)) ?? { position, name: "air", properties: {} }),
    );
  const dig = vi.spyOn(mc, "digBlock").mockImplementation(async (p, name) => {
    if (map.get(key(p))?.name !== name) throw Error("changed");
    put(p, "air");
    mc.world.inventorySummary.push({ name, count: 1 });
  });
  const probe = vi.fn(async (from: Vec3, to: Vec3): Promise<readonly Vec3[] | "blocked"> => {
    if (to.y !== 64 || from.z !== to.z || map.get(key(to))?.name.endsWith("_log")) return "blocked";
    return Array.from({ length: Math.abs(to.x - from.x) + 1 }, (_, i) => ({
      ...from,
      x: from.x + Math.sign(to.x - from.x) * i,
    }));
  });
  const see = vi.fn((p: Vec3) => p.y !== 64 || map.get(key(offset(p, 1)))?.name === "air");
  const minecraft = Object.assign(mc, { probeDryPath: probe, canSeeTarget: see });
  const move = vi.spyOn(mc, "moveTo").mockImplementation(async (p) => {
    mc.world.botPosition = { ...p, x: p.x + 0.5, z: p.z + 0.5 };
  });
  const shared = new TaskControllerBudget();
  const taskController = new TaskController(shared);
  controllers.push(taskController);
  const budget = new TurnToolBudget(shared);
  const task = taskController.start(
    {
      goal: command,
      limits: effectiveTaskLimits(limits),
      expectedActions: [...expectedActions],
      stopCondition: "核实原木",
    },
    limits,
  );
  const confirmations = new ConfirmationStore();
  const executor = new ActionExecutor(
    mc,
    new SafetyEngine(confirmations),
    confirmations,
    () => "Owner",
    undefined,
    taskController,
  );
  const abort = new AbortController();
  const safety = { owner: mc.world.ownerPosition, spawn: { x: 100, y: 70, z: 100 } };
  const ctx = {
    minecraft,
    executor,
    taskController,
    budget,
    taskLease: task.lease,
    worldGeneration: 2,
    ownerUsername: "Owner",
    signal: abort.signal,
    isCurrent: () => true,
    safetyContextProvider: async () => ({ ...safety, botPosition: mc.world.botPosition }),
  };
  const run = (text = command) => runOwnerLogging(text, ctx, async () => "allowed");
  return {
    mc,
    run,
    tree,
    put,
    move,
    dig,
    probe,
    see,
    inspect,
    ctx,
    abort,
    safety,
    get: (p: Vec3) => map.get(key(p)),
  };
}

describe("one owner-directed tree", () => {
  it("locates only a unique positive-width contact under a log above the cleared stem", () => {
    const base = { x: -4, y: 63, z: 7 };
    const leaf = { x: -5, y: 66, z: 7 };
    const pos = { x: -3.9375, y: 67, z: 7.125 };
    expect(stemEdgeSupport(base, pos, [leaf])).toBe(leaf);
    expect(stemEdgeSupport(base, pos, [])).toBeUndefined();
    for (const change of [{ x: -3.875 }, { z: 7.0625 }, { x: -4.5 }, { y: 67.01 }, { y: 64 }])
      expect(stemEdgeSupport(base, { ...pos, ...change }, [leaf])).toBeUndefined();
  });

  it.each([
    "collect",
    "deny",
    "gone",
    "moving",
    "unrelated",
    "duplicate",
    "wet",
    "crowded",
    "unconfirmed",
    "threat",
  ] as const)("requires an independent leaf grant for a witnessed rim drop: %s", async (reason) => {
    const f = setup({ maxToolCalls: 128, maxBlockChanges: 14, maxHorizontalTravel: 60 });
    f.tree(root, 6, "oak");
    const support = { x: root.x - 1, y: root.y + 3, z: root.z };
    const leaf = "oak_leaves";
    const properties = { persistent: false, distance: 1, waterlogged: false };
    f.put(support, leaf, properties);
    const { world } = f.mc;
    Object.assign(world, {
      health: 20,
      food: 20,
      nearbyHostiles: [],
      weather: "clear",
      timeOfDay: 3500,
      worldSpawn: f.safety.spawn,
      botPosition: { x: 4.5, y: 64, z: 0.5 },
      ownerPosition: { x: 20.5, y: 64, z: 0.5 },
      inventorySummary: [],
    });
    f.safety.owner = world.ownerPosition!;
    const position = { x: root.x + 0.08, y: root.y + 4, z: root.z + 0.125 };
    let live = false,
      got = false,
      approved = false;
    const item = { id: 37, position };
    Object.assign(f.mc, {
      journeyCell: (p: Vec3) => {
        const name = f.get(p)?.name ?? (p.y === 63 ? "dirt" : "air");
        return { name, sky: 15, ground: name !== "air", clear: name === "air" };
      },
      campSafetySnapshot: () => world,
      currentLoadedBlock: f.get,
      currentDroppedLogs: () => (live ? [item] : []),
      watchLogDrop: (p: Vec3) => {
        const valid = reason !== "unrelated" && (reason === "duplicate" || p.y === 69);
        return {
          matches: (id: number) => valid && id === item.id && live,
          liveDrop: () => (valid && live ? item : undefined),
          collected: (id: number) => valid && id === item.id && got && reason !== "unconfirmed",
          removed: () => {},
          dispose: () => {},
        };
      },
    });
    f.see.mockImplementation((p) => p.y <= 65 || Math.floor(world.botPosition.x) === root.x);
    const original = f.dig.getMockImplementation()!;
    f.dig.mockImplementation(async (p, n, s) => {
      if (n === leaf) {
        expect(approved).toBe(true);
        f.put(p, "air");
        live = false;
        got = true;
        world.inventorySummary.push({ name: "oak_log", count: 1 });
      } else if (p.y === 69) {
        f.put(p, "air");
        live = true;
        f.put(support, leaf, { ...properties, distance: 7, waterlogged: reason === "wet" });
      } else await original(p, n, s);
    });
    const result = await runOwnerLogging(
      "砍一棵橡树",
      { ...f.ctx, timberSite: { x: -25, y: 64, z: 0, width: 15, depth: 16, radius: 80 } },
      async (targets) => {
        if (targets[0]?.blockName === leaf) {
          expect(targets).toEqual([{ position: support, blockName: leaf }]);
          if (reason === "deny") return "denied";
          if (reason === "gone") live = false;
          if (reason === "moving") position.x += 0.03;
          if (reason === "crowded")
            world.nearbyEntities = [{ id: 92, kind: "player", position: world.botPosition }];
          if (reason === "threat")
            world.nearbyHostiles = [
              { entityId: 98, kind: "skeleton", position: world.botPosition },
            ];
          approved = true;
        }
        return "allowed";
      },
    );
    expect(
      f.dig.mock.calls.filter(([, n]) => n === "oak_log"),
      result.reply,
    ).toHaveLength(6);
    expect(
      f.dig.mock.calls.filter(([, n]) => n === leaf),
      result.reply,
    ).toHaveLength(["collect", "unconfirmed"].includes(reason) ? 1 : 0);
    expect(result.status, result.reply).toBe(reason === "collect" ? "completed" : "stopped");
  });

  it.each([
    "collect",
    "deny",
    "moved",
    "crowded",
    "hostile after lower",
    "persistent",
    "wet",
    "third",
    "hidden upper",
    "picked during grant",
    "picked while settling",
    "surplus while settling",
    "upper replaced in preparation",
    "lower flooded while aiming",
    "grant withdrawn",
    "one change left",
  ] as const)(
    "requires a separate bottom-up grant for two natural rim leaves: %s",
    async (reason) => {
      const f = setup({
        maxToolCalls: 128,
        maxBlockChanges: reason === "one change left" ? 7 : 14,
        maxHorizontalTravel: 60,
      });
      f.tree(root, 6, "oak");
      const upper = { ...offset(root, 4), z: root.z - 1 };
      const lower = offset(upper, -1);
      const leaf = "oak_leaves";
      const natural = { persistent: false, distance: 1, waterlogged: false };
      for (const p of [lower, upper]) f.put(p, leaf, natural);
      if (reason === "third") f.put(offset(lower, -1), leaf, natural);
      const { world } = f.mc;
      Object.assign(world, {
        health: 20,
        food: 20,
        nearbyHostiles: [],
        weather: "clear",
        timeOfDay: 3500,
        worldSpawn: f.safety.spawn,
        botPosition: { x: 4.5, y: 64, z: 0.5 },
        ownerPosition: { x: 20.5, y: 64, z: 0.5 },
        inventorySummary: [],
      });
      f.safety.owner = world.ownerPosition!;
      // Tangent on one axis, positive overlap only on the other.
      const position = { x: root.x + 0.875, y: upper.y + 1, z: root.z + 0.08 };
      const item = { id: 43, position };
      let live = false;
      let got = false;
      const collect = () => {
        live = false;
        got = true;
        world.inventorySummary.push({ name: "oak_log", count: 1 });
      };
      Object.assign(f.mc, {
        journeyCell: (p: Vec3) => {
          const name = f.get(p)?.name ?? (p.y === root.y - 1 ? "dirt" : "air");
          return { name, sky: 15, ground: name !== "air", clear: name === "air" };
        },
        campSafetySnapshot: () => world,
        currentLoadedBlock: f.get,
        currentDroppedLogs: () => (live ? [item] : []),
        watchLogDrop: (p: Vec3) => {
          const valid = p.y === root.y + 5;
          return {
            matches: (id: number) => {
              if (!valid || id !== item.id || !live) return false;
              if (reason === "picked while settling" || reason === "surplus while settling")
                queueMicrotask(() => {
                  if (!live) return;
                  collect();
                  if (reason === "surplus while settling")
                    world.inventorySummary.push({ name: "oak_log", count: 1 });
                });
              return true;
            },
            liveDrop: () => (valid && live ? item : undefined),
            collected: (id: number) => valid && id === item.id && got,
            removed: () => {},
            dispose: () => {},
          };
        },
      });
      f.see.mockImplementation((p) =>
        sameCell(p, upper)
          ? reason !== "hidden upper" && f.get(lower)?.name === "air"
          : p.y <= root.y + 1 || Math.floor(world.botPosition.x) === root.x,
      );
      const original = f.dig.getMockImplementation()!;
      const order: string[] = [];
      f.dig.mockImplementation(async (p, n, s, _tool?: string, canStart?: () => boolean) => {
        if (n === leaf) {
          if (reason === "lower flooded while aiming")
            f.put(lower, leaf, { ...natural, waterlogged: true });
          if (canStart && !canStart()) throw new Error("changed before swing");
          order.push("dig");
          f.put(p, "air");
          if (sameCell(p, upper)) collect();
          if (reason === "hostile after lower")
            world.nearbyHostiles = [
              { entityId: 91, kind: "skeleton", position: world.botPosition },
            ];
        } else if (p.y === root.y + 5) {
          f.put(p, "air");
          live = true;
          f.put(lower, leaf, { ...natural, distance: 7, persistent: reason === "persistent" });
          f.put(upper, leaf, { ...natural, distance: 7, waterlogged: reason === "wet" });
        } else await original(p, n, s);
      });
      const grants: unknown[] = [];
      const result = await runOwnerLogging(
        "砍一棵橡树",
        {
          ...f.ctx,
          timberSite: { x: -25, y: 64, z: 0, width: 15, depth: 16, radius: 80 },
          stillApproved: async () => reason !== "grant withdrawn" || !order.includes("grant"),
          safetyContextProvider: async () => {
            if (reason === "upper replaced in preparation" && order.includes("grant"))
              f.put(upper, leaf, { ...natural, persistent: true });
            return f.ctx.safetyContextProvider();
          },
        },
        async (targets) => {
          grants.push(targets);
          if (targets[0]?.blockName === leaf) {
            order.push("grant");
            if (reason === "deny") return "denied";
            if (reason === "moved") position.z += 0.03;
            if (reason === "crowded")
              world.nearbyEntities = [{ id: 92, kind: "player", position: world.botPosition }];
            if (reason === "picked during grant") collect();
          }
          return "allowed";
        },
      );
      const expected =
        reason === "collect"
          ? [lower, upper]
          : ["hidden upper", "hostile after lower"].includes(reason)
            ? [lower]
            : [];
      const eligible = ![
        "wet",
        "persistent",
        "third",
        "picked while settling",
        "surplus while settling",
        "one change left",
      ].includes(reason);
      expect(grants, result.reply).toHaveLength(eligible ? 2 : 1);
      if (eligible)
        expect(grants[1]).toEqual(
          [lower, upper].map((position) => ({ position, blockName: leaf })),
        );
      expect(order).toEqual(eligible ? ["grant", ...expected.map(() => "dig")] : []);
      expect(f.dig.mock.calls.filter(([, n]) => n === "oak_log")).toHaveLength(6);
      // Aiming enters the adapter. The veto must still precede the actual swing.
      const attempted = reason === "lower flooded while aiming" ? [lower] : expected;
      expect(f.dig.mock.calls.filter(([, n]) => n === leaf).map(([p]) => p)).toEqual(attempted);
      if (reason === "lower flooded while aiming") {
        expect(f.get(lower)?.name).toBe(leaf);
        expect(f.get(lower)?.properties.waterlogged).toBe(true);
        expect(f.get(upper)?.name).toBe(leaf);
      }
      expect(f.ctx.taskController.budgetSnapshot().toolCalls).toBeLessThanOrEqual(128);
      const completed = ["collect", "picked during grant", "picked while settling"].includes(
        reason,
      );
      if (reason === "surplus while settling") expect(result.reply).toContain("背包");
      if (reason === "one change left") expect(result.reply).toContain("额度");
      expect(result.status, result.reply).toBe(completed ? "completed" : "stopped");
    },
  );
  it.each([
    command,
    "帮我砍一棵我旁边的树",
    "砍一棵我身边的橡树",
    "白百合，帮我把我身边那棵树砍掉吧",
    "去砍树",
    "请你砍一棵树",
    "你去砍点木头吧",
    "把旁边的云杉树砍了",
    "砍掉我旁边的树",
  ])("accepts %s", (text) => expect(requestsLogging(text)).toBe(true));
  it.each([
    "可以呀",
    "要不要砍树？",
    "别砍树",
    "他说去砍树",
    "砍树了吗",
    "先别把我旁边的树砍了",
    "把我旁边的树砍了再拆房子",
    "砍树\n别砍了",
    "找一下树",
    "把木头给我",
    "砍两棵树",
  ])("does not infer a grant from %s", (text) => expect(requestsLogging(text)).toBe(false));

  it.each(["denied", "timeout", "changed"] as const)(
    "does not break a block when the trunk preview ends with %s",
    async (reason) => {
      const f = setup();
      const consent = vi.fn(async () => reason);
      const result = await runOwnerLogging(command, f.ctx, consent);
      expect(consent).toHaveBeenCalledWith(
        [0, 1, 2, 3].map((y) => ({ position: offset(root, y), blockName: "spruce_log" })),
      );
      expect(f.dig).not.toHaveBeenCalled();
      expect(result.status).toBe("stopped");
    },
  );
  it("checks every trunk cell again after approval and never substitutes another tree", async () => {
    const f = setup();
    f.tree({ x: 11, y: 64, z: 0 });
    const result = await runOwnerLogging(command, f.ctx, async () => {
      f.put(offset(root, 3), "oak_planks");
      return "allowed";
    });
    expect(result.status).toBe("stopped");
    expect(f.dig).not.toHaveBeenCalled();
  });
  it("removes precisely the selected logs after approval", async () => {
    const f = setup();
    const preview = vi.fn(async (_blocks: unknown) => "allowed" as const);
    const result = await runOwnerLogging(command, f.ctx, preview);
    expect(result.status).toBe("completed");
    expect(preview).toHaveBeenCalledTimes(1);
    expect(f.dig.mock.calls.map(([p]) => p.y).sort()).toEqual([64, 65, 66, 67]);
  });

  it("uses the live owner as anchor, rejects a closer pillar, and verifies new logs from the selected tree", async () => {
    const f = setup({ maxToolCalls: 40 });
    f.tree({ x: -2, y: 64, z: 0 });
    const pillar = { x: 10, y: 64, z: 0 };
    f.tree(pillar);
    f.put(offset(pillar, 4), "oak_planks");
    const result = await f.run();
    expect(result.status).toBe("completed");
    expect(result.reply).toContain("4");
    expect(f.dig.mock.calls.map(([p]) => p)).toEqual([
      offset(root, 1),
      root,
      offset(root, 2),
      offset(root, 3),
    ]);
    expect(f.move).toHaveBeenCalled();
    expect(f.ctx.taskController.budgetSnapshot()).toMatchObject({ blockChanges: 4 });
    expect(f.ctx.taskController.budgetSnapshot().horizontalTravel).toBeGreaterThanOrEqual(4);
    expect(f.ctx.budget.snapshot().active).toBe(false);
  });
  it.each([
    "horizontal",
    "stripped",
    "persistent",
    "unknown",
    "wall",
    "roof",
    "capped post with natural leaves on one side",
    "trunk changed during approach",
    "target moved before dispatch",
    "floor",
    "unloaded",
    "blocked",
    "unseen",
    "other species",
    "spawn",
    "owner missing",
    "owner moved",
    "owner overlap",
    "untrusted",
    "threat",
    "no budget",
    "no travel",
    "no permission",
    "aborted",
    "stale",
  ] as const)("does not cut when %s", async (reason) => {
    const f = setup(
      reason === "no budget"
        ? { maxBlockChanges: 0 }
        : reason === "no travel"
          ? { maxHorizontalTravel: 1 }
          : {},
      reason === "no permission" ? loggingActions.filter((k) => k !== "dig_block") : loggingActions,
    );
    switch (reason) {
      case "horizontal":
        f.put(root, "spruce_log", { axis: "x" });
        break;
      case "stripped":
        f.put(root, "stripped_spruce_log", { axis: "y" });
        break;
      case "persistent":
        f.put(offset(root, 4), "spruce_leaves", { persistent: true, distance: 1 });
        break;
      case "unknown":
        f.put(offset(root, 4), "spruce_leaves");
        break;
      case "wall":
        f.put({ ...root, x: 6 }, "glass");
        break;
      case "roof":
        f.put({ ...root, z: -1, y: 67 }, "oak_planks");
        break;
      case "capped post with natural leaves on one side":
        f.put(offset(root, 4), "oak_planks");
        f.put({ ...root, z: 1, y: 67 }, "spruce_leaves", { persistent: false, distance: 1 });
        break;
      case "trunk changed during approach":
        f.move.mockImplementation(async (p) => {
          f.mc.world.botPosition = p;
          f.put(root, "stripped_spruce_log", { axis: "y" });
        });
        break;
      case "target moved before dispatch":
        f.safety.owner = { ...f.safety.owner, x: 30 };
        break;
      case "floor":
        f.put(offset(root, -1), "stone_bricks");
        break;
      case "unloaded":
        f.inspect.mockResolvedValue(null);
        break;
      case "blocked":
        f.probe.mockResolvedValue("blocked");
        break;
      case "unseen":
        f.see.mockReturnValue(false);
        break;
      case "spawn":
        f.safety.spawn = root;
        break;
      case "owner missing":
        f.mc.world.ownerLastSeenPosition = f.safety.owner;
        delete f.mc.world.ownerPosition;
        break;
      case "owner moved":
        f.move.mockImplementation(async (p) => {
          f.mc.world.botPosition = p;
          f.mc.world.ownerPosition = { ...p, x: 100 };
        });
        break;
      case "owner overlap":
        f.safety.owner = root;
        f.mc.world.ownerPosition = root;
        break;
      case "untrusted":
        f.inspect.mockResolvedValue({ name: "dirt", position: root, properties: {} });
        break;
      case "threat":
        f.mc.world.nearbyHostiles.push({
          kind: "zombie",
          entityId: 1,
          position: f.mc.world.botPosition,
        });
        break;
      case "aborted":
        f.abort.abort();
        break;
      case "stale":
        f.ctx.isCurrent = () => false;
        break;
    }
    expect((await f.run(reason === "other species" ? "把我旁边的橡树砍了" : command)).status).toBe(
      "stopped",
    );
    expect(f.dig).not.toHaveBeenCalled();
    expect(f.ctx.budget.snapshot().active).toBe(false);
  });
  it("reports a missing nearby tree and never substitutes a distant one", async () => {
    const f = setup();
    f.mc.world.ownerPosition = { x: 15, y: 64, z: 0 };
    const result = await f.run();
    expect(result).toMatchObject({ status: "stopped", reply: expect.stringContaining("旁边") });
    expect(f.dig).not.toHaveBeenCalled();
    expect(f.move).not.toHaveBeenCalled();
  });
  it("never counts prior inventory or a successful dig as pickup", async () => {
    const f = setup();
    f.dig.mockImplementation(async (p) => {
      f.put(p, "air");
    });
    const result = await f.run();
    expect(result).toMatchObject({ status: "stopped", reply: expect.stringContaining("背包") });
    expect(f.dig).toHaveBeenCalled();
  });
  it("waits for delayed early drops at the cleared trunk before giving up", async () => {
    const f = setup({ maxToolCalls: 48 });
    const cut = f.dig.getMockImplementation()!;
    f.dig.mockImplementation(async (p, name, signal) => {
      if (p.y > root.y + 1) return cut(p, name, signal);
      f.put(p, "air");
    });
    const read = f.mc.snapshot.bind(f.mc);
    let readsAtTrunk = 0;
    vi.spyOn(f.mc, "snapshot").mockImplementation(async (owner) => {
      if (Math.floor(f.mc.world.botPosition.x) === root.x && ++readsAtTrunk === 3) {
        f.mc.world.inventorySummary.push({ name: "spruce_log", count: 2 });
      }
      return read(owner);
    });
    expect(await f.run()).toMatchObject({
      status: "completed",
      reply: expect.stringContaining("\u65b0\u589e\u4e86 4 \u5757"),
    });
    expect(f.dig).toHaveBeenCalledTimes(4);
  });
  it("enters the cleared base for drops missed from the stand", async () => {
    const f = setup();
    f.dig.mockImplementation(async (p) => {
      f.put(p, "air");
    });
    f.move.mockImplementation(async (p) => {
      f.mc.world.botPosition = { ...p, x: p.x + 0.5, z: p.z + 0.5 };
      if (sameCell(p, root)) f.mc.world.inventorySummary.push({ name: "spruce_log", count: 2 });
    });
    expect((await f.run()).reply).toContain("2");
    expect(f.move.mock.calls.some(([p]) => sameCell(root, p))).toBe(true);
  });
  it.each([
    "clear",
    "no budget",
    "persistent",
    "wrong tree",
    "waterlogged",
    "building",
    "protected trunk",
    "failed movement",
    "outer leaf only",
  ] as const)("handles a two-block canopy at head level: %s", async (reason) => {
    const f = setup(reason === "no budget" ? { maxBlockChanges: 2 } : {});
    const head = { y: 65, z: 0 };
    const inner = { ...head, x: 4 };
    const outer = { ...head, x: 3 };
    for (const x of [3, 4]) f.put({ ...head, x, y: 63 }, "grass_block");
    if (reason !== "outer leaf only")
      f.put(inner, "spruce_leaves", { persistent: false, distance: "1" });
    f.put(outer, reason === "wrong tree" ? "oak_leaves" : "spruce_leaves", {
      distance: "2",
      persistent: reason === "persistent",
      waterlogged: reason === "waterlogged",
    });
    if (reason === "building") f.put({ ...root, x: 6 }, "glass");
    if (reason === "protected trunk") f.safety.spawn = { ...root, x: 21 };
    let open = false;
    const dry = f.probe.getMockImplementation()!;
    f.probe.mockImplementation(async (from, to) => {
      if (to.x > 2 && !open) return "blocked";
      return dry(from, to);
    });
    const cut = f.dig.getMockImplementation()!;
    f.dig.mockImplementation(async (p, name, signal) => {
      if (name.endsWith("leaves")) {
        f.put(p, "air");
        if (sameCell(inner, p) && reason !== "failed movement") open = true;
        return;
      }
      await cut(p, name, signal);
    });
    const result = await f.run();
    if (reason === "clear") {
      expect(result.status).toBe("completed");
      expect(f.dig.mock.calls.map(([p]) => p)).toEqual([
        outer,
        inner,
        offset(root, 1),
        root,
        offset(root, 2),
        offset(root, 3),
      ]);
      expect(f.ctx.taskController.budgetSnapshot().blockChanges).toBe(6);
    } else if (reason === "failed movement") {
      expect(result.status).toBe("stopped");
      expect(f.dig).toHaveBeenCalledTimes(2);
      expect(result.reply).toContain("树叶");
      expect(result.reply).toContain("原木");
    } else {
      expect(result.status).toBe("stopped");
      expect(f.dig).not.toHaveBeenCalled();
    }
  });
  it.each([
    "recall",
    "corner",
    "one leaf",
    "protected entry",
    "blocked corner",
    "budget",
    "player leaves",
  ] as const)("handles a spruce on a one-block uphill ledge after %s", async (reason) => {
    const f = setup(reason === "budget" ? { maxHorizontalTravel: 5 } : {});
    f.tree(root, 6);
    const start = { x: 4, y: 63, z: 2 },
      bend = { x: 2, y: 63, z: 2 },
      outerStand = { x: 2, y: 63, z: 0 };
    const jump = { x: 3, y: 63, z: 0 },
      landing = { x: 4, y: 64, z: 0 };
    const outer = offset(jump, 2),
      inner = offset(landing, 1);
    const recall = reason === "recall";
    f.mc.world.botPosition = recall ? outerStand : start;
    f.mc.world.ownerPosition = f.safety.owner = recall ? outerStand : jump;
    f.put(offset(landing, -1), "grass_block");
    f.put(offset(jump, -1), "grass_block");
    const single = reason === "one leaf";
    if (!single)
      f.put(outer, "spruce_leaves", { distance: "2", persistent: reason === "protected entry" });
    f.put(inner, "spruce_leaves", { distance: "1", persistent: false });
    const dug: Vec3[] = [];
    const cut = f.dig.getMockImplementation()!;
    f.dig.mockImplementation(async (p, name, signal) => {
      dug.push(p);
      if (name === "spruce_log") await cut(p, name, signal);
      else f.put(p, "air");
    });
    f.probe.mockImplementation(async (from, to) => {
      if (sameCell(from, start) && sameCell(to, bend)) return [start, { ...start, x: 3 }, bend];
      if (reason !== "blocked corner" && sameCell(from, bend) && sameCell(to, outerStand))
        return [bend, { ...bend, z: 1 }, outerStand];
      if (sameCell(from, outerStand) && sameCell(to, jump)) return [outerStand, jump];
      if (sameCell(to, landing) && dug.length === (single ? 1 : 2))
        return sameCell(from, jump) ? [jump, landing] : [outerStand, jump, landing];
      return "blocked";
    });
    f.see.mockImplementation((p) => single || !sameCell(p, inner) || dug.length > 0);
    if (reason === "player leaves")
      f.move.mockImplementation(async (p) => {
        f.mc.world.botPosition = p;
        delete f.mc.world.ownerPosition;
      });
    const result = await f.run();
    if (recall || reason === "corner" || single) {
      expect(result.status).toBe("completed");
      expect(dug).toEqual([
        ...(single ? [] : [outer]),
        inner,
        offset(root, 1),
        root,
        ...[2, 3, 4, 5].map((y) => offset(root, y)),
      ]);
      expect(f.ctx.taskController.budgetSnapshot()).toMatchObject({
        blockChanges: single ? 7 : 8,
        horizontalTravel: recall ? 2 : 6,
      });
    } else {
      expect(result.status).toBe("stopped");
      expect(dug).toEqual([]);
    }
  });
  it.each(["late", "aborted", "lost"] as const)(
    "rechecks a %s final drop from the highest log",
    async (reason) => {
      const f = setup();
      f.tree(root, 6);
      f.see.mockImplementation((p) => p.y <= 65 || Math.floor(f.mc.world.botPosition.x) === root.x);
      const cut = f.dig.getMockImplementation()!;
      let pending = false,
        reads = 0;
      f.dig.mockImplementation(async (p, name, signal) => {
        if (p.y !== 69) return cut(p, name, signal);
        pending = true;
        f.put(p, "air");
      });
      const snapshot = f.mc.snapshot.bind(f.mc);
      vi.spyOn(f.mc, "snapshot").mockImplementation(async (owner) => {
        if (pending) {
          ++reads;
          if (reads === 2 && reason === "aborted") f.abort.abort();
          if (reads === 3 && reason === "late")
            f.mc.world.inventorySummary.push({ name: "spruce_log", count: 1 });
        }
        return snapshot(owner);
      });
      const result = await f.run();
      expect(f.dig).toHaveBeenCalledTimes(6);
      expect(result.status).toBe(reason === "late" ? "completed" : "stopped");
      expect(reads).toBe(reason === "late" ? 3 : reason === "lost" ? 4 : 2);
      if (reason === "late") expect(result.reply).toContain("新增了 6 块");
      if (reason === "lost") expect(result.reply).toContain("新增 5 块");
    },
  );
  it.each([
    "caught",
    "entry",
    "old",
    "unrelated",
    "replaced",
    "moving",
    "gone",
    "budget",
    "aborted",
    "waterlogged",
    "no support",
  ] as const)("only opens the verified column under a new stranded log: %s", async (reason) => {
    const f = setup(reason === "budget" ? { maxBlockChanges: 9 } : {});
    f.tree(root, 6);
    const entry = reason === "entry";
    const column = [1, 2, 3, 4].map((y) => offset({ ...root, x: entry ? 4 : 6 }, y));
    if (entry) {
      f.put({ ...root, x: 4, y: 63 }, "grass_block");
      const dry = f.probe.getMockImplementation()!;
      f.probe.mockImplementation(async (from, to) =>
        to.x !== 3 && !f.dig.mock.calls.length ? "blocked" : dry(from, to),
      );
    }
    const leaf = "spruce_leaves";
    for (const p of column) f.put(p, leaf, { persistent: false, distance: 1, waterlogged: false });
    f.see.mockImplementation((p) => p.y <= 65 || Math.floor(f.mc.world.botPosition.x) === root.x);
    let stranded = false;
    let reads = 0;
    const drops = vi.fn((name: string) => {
      if (name !== "spruce_log" || (!stranded && reason !== "old")) return [];
      if (stranded) ++reads;
      if (reason === "gone" && reads >= 3) return [];
      if (reason === "aborted" && reads === 2) f.abort.abort();
      return [
        {
          id: 37,
          position: {
            x: reason === "unrelated" ? 7.25 : entry ? 4.25 : 6.25,
            y: reason === "moving" && reads > 1 ? 68.8 : 69,
            z: 0.875,
          },
        },
      ];
    });
    Object.assign(f.mc, { currentDroppedLogs: drops });
    const cut = f.dig.getMockImplementation()!;
    f.dig.mockImplementation(async (p, name, signal) => {
      if (name === leaf) {
        f.put(p, "air");
        if (p.y === 68) f.mc.world.inventorySummary.push({ name: "spruce_log", count: 1 });
      } else if (p.y === 69) {
        f.put(p, "air");
        stranded = true;
        for (const c of column.slice(entry ? 1 : 0))
          f.put(c, leaf, {
            persistent: reason === "replaced",
            distance: 7,
            waterlogged: reason === "waterlogged",
          });
        if (reason === "no support") f.put(column[3]!, "air");
      } else await cut(p, name, signal);
    });
    const result = await f.run();
    if (entry) {
      expect(f.dig.mock.calls.filter(([, n]) => n === leaf).map(([p]) => p)).toEqual(column);
      expect(result.status).toBe("completed");
      return;
    }
    expect(f.dig.mock.calls.slice(6).map(([p]) => p)).toEqual(reason === "caught" ? column : []);
    expect(result.status).toBe(reason === "caught" ? "completed" : "stopped");
    expect(result.reply).toContain(reason === "caught" ? "新增了 6 块" : "新增 5 块");
  });
  it("does not repeat a dig with no confirmed world change", async () => {
    const f = setup();
    f.dig.mockResolvedValue(undefined);
    expect((await f.run()).status).toBe("stopped");
    expect(f.dig).toHaveBeenCalledTimes(1);
  });
  it("chops a tall snowy spruce only as far as it can reach and reports the partial result", async () => {
    const f = setup();
    f.tree(root, 9);
    f.put({ ...root, y: 66, z: 1 }, "spruce_leaves", { persistent: false, distance: 1 });
    f.put({ ...root, y: 67, z: 1 }, "snow", { layers: "1" });
    const result = await f.run();
    expect(result.status).toBe("stopped");
    expect(f.dig).toHaveBeenCalledTimes(6);
    expect(result.reply).toContain("6");
    expect(result.reply).toContain("太高");
  });
  it("steps into the cleared trunk when a higher log would otherwise be hidden", async () => {
    const f = setup();
    f.see.mockImplementation((p) => p.y < 67 || Math.floor(f.mc.world.botPosition.x) === root.x);
    expect((await f.run()).status).toBe("completed");
    expect(f.dig).toHaveBeenCalledTimes(4);
  });
  it("honors a tighter block-change cap even when more logs are reachable", async () => {
    const f = setup({ maxBlockChanges: 2 });
    const result = await f.run();
    expect(result.status).toBe("stopped");
    expect(result.reply).toContain("2");
    expect(f.dig).toHaveBeenCalledTimes(2);
    expect(f.ctx.taskController.budgetSnapshot().blockChanges).toBe(2);
  });
  it("stops when permission is withdrawn after the first mutation", async () => {
    const f = setup();
    f.dig.mockImplementation(async (p) => {
      f.put(p, "air");
      f.abort.abort();
    });
    expect((await f.run()).status).toBe("stopped");
    expect(f.dig).toHaveBeenCalledTimes(1);
  });
});

describe("construction timber selection before approval", () => {
  it.each([
    [80, 60, false, 12],
    [128, 8, false, 8],
    [128, 7, false, 0],
    [80, 60, true, 0],
  ] as const)(
    "stages walking without telemetry (calls %i, travel %i, withdrawn %s)",
    async (maxToolCalls, maxHorizontalTravel, withdrawn, steps) => {
      const f = setup({ maxToolCalls, maxHorizontalTravel, maxBlockChanges: 14 }, [
        ...loggingActions,
        "equip_item",
      ]);
      f.tree({ ...root, x: -13 }, 6, "oak");
      Object.assign(f.mc.world, {
        health: 20,
        food: 20,
        nearbyHostiles: [],
        weather: "clear",
        timeOfDay: 1800,
        worldSpawn: f.safety.spawn,
      });
      Object.assign(f.mc, {
        journeyCell: (p: Vec3) => {
          const name = f.get(p)?.name ?? (p.y === 63 ? "dirt" : "air");
          return { name, sky: 15, ground: name !== "air", clear: name === "air" };
        },
        woodenAxeUses: () => ({ count: 1, remaining: 59, held: 59 }),
      });
      const woodTools = new HouseWoodTools(async () => false, f.ctx.isCurrent, vi.fn());
      vi.spyOn(woodTools, "ready", "get").mockReturnValue(true);
      vi.spyOn(woodTools, "remaining", "get").mockReturnValue(59);
      const approve = vi.fn(async () => "denied" as const);
      const stillApproved = vi.fn(async () => !withdrawn).mockResolvedValueOnce(true);
      const result = await runOwnerLogging(
        "砍一棵橡树",
        {
          ...f.ctx,
          woodTools,
          stillApproved,
          timberSite: { x: -40, y: 64, z: 0, width: 15, depth: 16, radius: 80 },
        },
        approve,
      );
      expect(result.status).toBe("stopped");
      expect(f.move, result.reply).toHaveBeenCalledTimes(Math.ceil(steps / 8));
      expect(f.mc.world.botPosition.x).toBe(0.5 - steps);
      expect(approve).not.toHaveBeenCalled();
      expect(f.dig).not.toHaveBeenCalled();
      const audit = f.ctx.taskController.budgetSnapshot();
      expect(audit).toMatchObject({ horizontalTravel: steps, blockChanges: 0 });
      expect(audit.toolCalls).toBeLessThanOrEqual(maxToolCalls);
      if (steps) {
        expect(result).toMatchObject({ approachStaged: true });
        expect(result.reply).toMatch(/本段.*还没有动树.*继续建造/u);
        expect(result.reply).not.toContain("本段只走了");
      } else {
        expect(result).not.toHaveProperty("approachStaged");
        expect(result.reply).toContain(withdrawn ? "已关闭" : "额度不足");
      }
    },
  );

  it.each([39, 40])(
    "charges the local ring at the 128-call boundary after %i reads",
    async (used) => {
      const f = setup({ maxToolCalls: 128, maxHorizontalTravel: 60, maxBlockChanges: 14 }, [
        ...loggingActions,
        "equip_item",
      ]);
      f.tree({ ...root, x: -13 }, 6, "oak");
      Object.assign(f.mc.world, {
        health: 20,
        food: 20,
        nearbyHostiles: [],
        weather: "clear",
        timeOfDay: 1800,
        worldSpawn: f.safety.spawn,
      });
      Object.assign(f.mc, {
        journeyCell: (p: Vec3) => {
          const name = f.get(p)?.name ?? (p.y === 63 ? "dirt" : "air");
          return { name, sky: 15, ground: name !== "air", clear: name === "air" };
        },
        woodenAxeUses: () => ({ count: 1, remaining: 59, held: 59 }),
      });
      const woodTools = new HouseWoodTools(async () => false, f.ctx.isCurrent, vi.fn());
      vi.spyOn(woodTools, "ready", "get").mockReturnValue(true);
      vi.spyOn(woodTools, "remaining", "get").mockReturnValue(59);
      const { budget, taskLease } = f.ctx;
      const prior = budget.begin(taskLease, { allowedActions: ["get_state"] });
      for (let i = 0; i < used; i++) expect(budget.consume("get_state", prior).ok).toBe(true);
      budget.end();
      const approve = vi.fn(async () => "denied" as const);
      // Opening snapshot + ring + two legs + six-log reserve = 2 + 4 + 83.
      // Keep the 250 ms search refresh independent of machine load.
      const now = vi.spyOn(performance, "now").mockReturnValue(1000);
      try {
        const result = await runOwnerLogging(
          "砍一棵橡树",
          {
            ...f.ctx,
            woodTools,
            stillApproved: async () => true,
            timberSite: { x: -40, y: 64, z: 0, width: 15, depth: 16, radius: 80 },
          },
          approve,
        );
        expect(f.move, result.reply).toHaveBeenCalledTimes(2);
        expect(approve, result.reply).toHaveBeenCalledTimes(used === 39 ? 1 : 0);
        expect(result.reply).toContain(used === 39 ? "已取消" : "还没有动树");
        expect(f.dig).not.toHaveBeenCalled();
        expect(f.ctx.taskController.budgetSnapshot().toolCalls).toBeLessThanOrEqual(128);
      } finally {
        now.mockRestore();
      }
    },
  );

  function setupTimberPair(timeOfDay: number, invalidCrown: boolean) {
    const f = setup({ maxToolCalls: 128, maxBlockChanges: 14, maxHorizontalTravel: 60 }, [
      ...loggingActions,
      "equip_item",
    ]);
    const second = { ...root, x: 3 };
    f.tree(root, 6, "oak");
    f.tree(second, 5, "oak");
    if (invalidCrown) f.put(offset(second, 5), "oak_leaves", { persistent: true, distance: "1" });
    const { world } = f.mc;
    Object.assign(world, {
      health: 20,
      food: 20,
      nearbyHostiles: [],
      weather: "clear",
      timeOfDay,
      worldSpawn: f.safety.spawn,
      // Both trunks share a stand, slightly closer to the first.
      botPosition: { x: 4.7, y: 64, z: 0.5 },
      ownerPosition: { x: 20.5, y: 64, z: 0.5 },
      inventorySummary: [],
    });
    f.safety.owner = world.ownerPosition!;
    Object.assign(f.mc, {
      journeyCell: (p: Vec3) => {
        const name = f.get(p)?.name ?? (p.y === 63 ? "dirt" : "air");
        return { name, sky: 15, ground: name !== "air", clear: name === "air" };
      },
      campSafetySnapshot: () => world,
      woodenAxeUses: () => ({ count: 1, remaining: 59, held: 59 }),
    });
    const woodTools = new HouseWoodTools(async () => false, f.ctx.isCurrent, vi.fn());
    vi.spyOn(woodTools, "ready", "get").mockReturnValue(true);
    vi.spyOn(woodTools, "remaining", "get").mockReturnValue(59);
    return { f, second, woodTools };
  }

  it.each(["preferred", "failed crown", "cutoff", "foreign hint"] as const)(
    "keeps dusk hints inside the exact eleven-log combinations with %s",
    async (mode) => {
      const { f, second, woodTools } = setupTimberPair(
        mode === "cutoff" ? 10400 : 9153,
        mode === "failed crown",
      );
      const four = { ...root, x: 1 };
      f.tree(four, 4, "oak");
      const preferTimberRoot = vi.fn((_world: unknown, roots: readonly Vec3[]) =>
        mode === "foreign hint" ? four : roots[1],
      );
      const approve = vi.fn(async () => "denied" as const);
      const result = await runOwnerLogging(
        "砍一棵橡树",
        {
          ...f.ctx,
          woodTools,
          timberSite: { x: -25, y: 64, z: 0, width: 15, depth: 16, radius: 80 },
          timberGoal: 11,
          preferTimberRoot,
        },
        approve,
      );
      expect(result.status).toBe("stopped");
      expect(f.dig).not.toHaveBeenCalled();
      if (mode === "cutoff") {
        expect(preferTimberRoot).not.toHaveBeenCalled();
      } else {
        expect(preferTimberRoot).toHaveBeenCalledTimes(1);
        expect(preferTimberRoot.mock.calls[0]![1]).toEqual([root, second]);
      }
      if (mode === "failed crown") {
        // This isolates exact selection. A separate partial harvest is not enabled.
        expect(f.inspect.mock.calls.map(([p]) => p)).toContainEqual(offset(second, 5));
        expect(approve).not.toHaveBeenCalled();
        expect(result).toMatchObject({ timberExhausted: true, reportedShortage: 11 });
        return;
      }
      const useFive = mode === "preferred";
      expect(approve, result.reply).toHaveBeenCalledTimes(1);
      expect(approve).toHaveBeenCalledWith(
        Array.from({ length: useFive ? 5 : 6 }, (_, y) => ({
          position: offset(useFive ? second : root, y),
          blockName: "oak_log",
        })),
      );
      expect(result.reply).toContain("已取消");
    },
  );

  it.each(["preferred", "failed crown", "throwing trace", "exact pair"] as const)(
    "keeps the original first-ring ranks and respects denial with %s",
    async (mode) => {
      const { f, second, woodTools } = setupTimberPair(1800, mode === "failed crown");
      const preferTimberRoot = vi.fn((_world: unknown, roots: readonly Vec3[]) => roots[1]);
      const order: string[] = [];
      const trace = vi.fn((event: string, _fields: Record<string, unknown>) => {
        if (event !== "timber_selection") return;
        order.push(event);
        if (mode === "throwing trace") throw Error("observer unavailable");
      });
      const approve = vi.fn(async () => {
        order.push("approval");
        return "denied" as const;
      });
      const result = await runOwnerLogging(
        "砍一棵橡树",
        {
          ...f.ctx,
          woodTools,
          timberSite: { x: -25, y: 64, z: 0, width: 15, depth: 16, radius: 80 },
          ...(mode === "exact pair" ? { timberGoal: 11 } : {}),
          preferTimberRoot,
          trace,
        },
        approve,
      );
      // Refusal must precede the approval-time log query. The failed crown
      // below still has to be inspected, even without an SDK leaf search.
      expect(f.mc.findBlocks).not.toHaveBeenCalled();
      const first = mode === "failed crown" || mode === "exact pair";
      expect(approve, result.reply).toHaveBeenCalledTimes(1);
      expect(approve).toHaveBeenCalledWith(
        Array.from({ length: first ? 6 : 5 }, (_, y) => ({
          position: offset(first ? root : second, y),
          blockName: "oak_log",
        })),
      );
      if (mode === "exact pair") {
        expect(preferTimberRoot).not.toHaveBeenCalled();
        expect(order).toEqual(["approval"]);
      } else {
        expect(preferTimberRoot).toHaveBeenCalledTimes(1);
        expect(preferTimberRoot.mock.calls[0]![1]).toEqual([root, second]);
        if (mode === "failed crown")
          expect(f.inspect.mock.calls.map(([p]) => p)).toContainEqual(offset(second, 5));
        expect(order).toEqual(["timber_selection", "approval"]);
        expect(trace).toHaveBeenCalledWith(
          "timber_selection",
          expect.objectContaining({
            shortRoots: 2,
            preferredRank: 2,
            submittedRank: first ? 1 : 2,
          }),
        );
      }
      expect(result.status).toBe("stopped");
      expect(result.reply).toContain("已取消");
      expect(f.dig).not.toHaveBeenCalled();
    },
  );
});

describe("construction timber interruptions with an approved tree", () => {
  it.each(["inside", "outside", "ordinary", "withdrawn"] as const)(
    "checks the hazard radius after the third cut: %s",
    async (mode) => {
      const f = setup({ maxToolCalls: 128, maxBlockChanges: 14, maxHorizontalTravel: 60 });
      f.tree(root, 6, "oak");
      const { world } = f.mc;
      Object.assign(world, {
        health: 20,
        food: 20,
        nearbyHostiles: [],
        weather: "clear",
        timeOfDay: 1800,
        worldSpawn: f.safety.spawn,
        botPosition: { x: 4.5, y: 64, z: 0.5 },
        ownerPosition: { x: 20.5, y: 64, z: 0.5 },
        inventorySummary: [],
      });
      f.safety.owner = world.ownerPosition!;
      Object.assign(f.mc, {
        journeyCell: (p: Vec3) => {
          const name = f.get(p)?.name ?? (p.y === 63 ? "dirt" : "air");
          return { name, sky: 15, ground: name !== "air", clear: name === "air" };
        },
        campSafetySnapshot: () => world,
      });
      f.see.mockImplementation((p) => p.y <= 65 || Math.floor(world.botPosition.x) === root.x);
      // Use an off-centre stance on the cleared trunk.
      const feet = {
        x: root.x + 0.5,
        y: 64,
        z: root.z + 0.375,
      };
      const outside = mode === "outside" || mode === "withdrawn";
      const position = {
        x: feet.x - 12,
        y: feet.y - 6,
        z: feet.z + (outside ? 21 : 18),
      };
      const original = f.dig.getMockImplementation()!;
      f.dig.mockImplementation(async (p, n, s) => {
        await original(p, n, s);
        if (f.dig.mock.calls.length !== 3) return;
        expect(world.botPosition).toEqual({ x: 5.5, y: 64, z: 0.5 });
        world.botPosition = feet;
        world.nearbyHostiles = [{ entityId: 47, kind: "creeper", position }];
      });
      const danger = vi.fn();
      const consent = vi.fn(async () => "allowed" as const);
      const stillApproved = vi.fn(async () => mode !== "withdrawn" || f.dig.mock.calls.length < 3);
      const result = await runOwnerLogging(
        "砍一棵橡树",
        {
          ...f.ctx,
          stillApproved,
          onTimberHazard: danger,
          ...(mode === "ordinary"
            ? {}
            : { timberSite: { x: -25, y: 64, z: 0, width: 15, depth: 16, radius: 80 } }),
        },
        consent,
      );
      const searches = vi.mocked(f.mc.findBlocks).mock.calls.map(([q]) => q);
      expect(searches.some((q) => q.names?.includes("oak_leaves"))).toBe(mode === "ordinary");
      expect(searches.at(-1)).toMatchObject({ names: ["oak_log"], maxDistance: 8 });
      expect(f.inspect.mock.calls.map(([p]) => p)).toContainEqual(offset(root, 6));
      const stop = mode === "inside" || mode === "withdrawn";
      expect(consent).toHaveBeenCalledTimes(1);
      expect(result.status, result.reply).toBe(stop ? "stopped" : "completed");
      expect(f.dig.mock.calls.map(([p]) => p.y)).toEqual(
        stop ? [65, 64, 66] : [65, 64, 66, 67, 68, 69],
      );
      expect(world.inventorySummary).toHaveLength(stop ? 3 : 6);
      if (stop) {
        expect(f.get(offset(root, 3))?.name).toBe("oak_log");
        expect(f.move).toHaveBeenCalledTimes(1);
        expect(result.reply).toContain(mode === "withdrawn" ? "已关闭" : "敌对生物");
      }
      if (mode === "inside") {
        expect(danger).toHaveBeenCalledWith(expect.objectContaining({ radius: 24 }));
      } else expect(danger).not.toHaveBeenCalled();
    },
  );

  it.each([
    [1, 22.6, 0, true],
    [2, 18.9, 0, true],
    [2, 24, 0, true],
    [2, 24.1, 0, false],
    [2, 19, -10, true],
    [2, 22, -10, false],
  ] as const)("after cut %i a hostile at %f, dy %i, stop %s", async (cut, range, dy, stop) => {
    const f = setup({ maxToolCalls: 128, maxBlockChanges: 14, maxHorizontalTravel: 60 });
    f.tree(root, 6, "oak");
    const { world } = f.mc;
    Object.assign(world, {
      health: 20,
      food: 20,
      nearbyHostiles: [],
      weather: "clear",
      timeOfDay: 1800,
      worldSpawn: f.safety.spawn,
      botPosition: { x: 4.5, y: 64, z: 0.5 },
      ownerPosition: { x: 20.5, y: 64, z: 0.5 },
      inventorySummary: [],
    });
    f.safety.owner = world.ownerPosition!;
    Object.assign(f.mc, {
      journeyCell: (p: Vec3) => {
        const name = f.get(p)?.name ?? (p.y === 63 ? "dirt" : "air");
        return { name, sky: 15, ground: name !== "air", clear: name === "air" };
      },
      campSafetySnapshot: () => world,
    });
    f.see.mockImplementation((p) => p.y <= 65 || Math.floor(world.botPosition.x) === root.x);
    const original = f.dig.getMockImplementation()!;
    f.dig.mockImplementation(async (p, n, s) => {
      await original(p, n, s);
      if (f.dig.mock.calls.length === cut)
        world.nearbyHostiles = [
          { entityId: 19, kind: "zombie", position: { x: 4.5 - range, y: 64 + dy, z: 0.5 } },
        ];
    });
    const danger = vi.fn();
    const consent = vi.fn(async () => "allowed" as const);
    const result = await runOwnerLogging(
      "砍一棵橡树",
      {
        ...f.ctx,
        onTimberHazard: danger,
        timberSite: { x: -25, y: 64, z: 0, width: 15, depth: 16, radius: 80 },
      },
      consent,
    );
    expect(consent).toHaveBeenCalledTimes(1);
    expect(result.status, result.reply).toBe(stop ? "stopped" : "completed");
    expect(f.dig, result.reply).toHaveBeenCalledTimes(stop ? cut : 6);
    expect(world.inventorySummary).toHaveLength(stop ? cut : 6);
    if (stop) {
      expect(f.move).not.toHaveBeenCalled();
      expect(result.reply).toContain("敌对生物");
      expect(danger).toHaveBeenCalledWith(expect.objectContaining({ radius: 24 }));
    } else expect(danger).not.toHaveBeenCalled();
  });
});

it.each(["before final read", "after final read", "still pending", "unavailable"] as const)(
  "a tree hazard interrupts a second pickup (%s)",
  async (arrival) => {
    const { prepareHouseTimber, timberActions } =
      await import("../../src/companion/houseTimber.js");
    const f = setup(
      { maxToolCalls: 128, maxBlockChanges: 14, maxHorizontalTravel: 60 },
      timberActions,
    );
    f.tree(root, 5, "oak");
    const w = f.mc.world;
    Object.assign(w, {
      health: 20,
      food: 20,
      nearbyHostiles: [],
      weather: "clear",
      timeOfDay: 5100,
      worldSpawn: f.safety.spawn,
      botPosition: { x: 4.5, y: 64, z: 0.5 },
      ownerPosition: { x: 20.5, y: 64, z: 0.5 },
      inventorySummary: [64, 64, 34].map((count) => ({ name: "oak_log", count })),
    });
    f.safety.owner = w.ownerPosition!;
    Object.assign(f.mc, {
      journeyCell: (p: Vec3) => {
        const name = f.get(p)?.name ?? (p.y === 63 ? "dirt" : "air");
        return { name, sky: 15, ground: name !== "air", clear: name === "air" };
      },
      campSafetySnapshot: () => w,
    });
    f.see.mockImplementation((p) => p.y <= 65 || Math.floor(w.botPosition.x) === root.x);
    const cut = f.dig.getMockImplementation()!;
    f.dig.mockImplementation(async (p, name, signal) => {
      await cut(p, name, signal);
      // Fake port normally credits inventory on every cut. Withhold only the second log.
      if (f.dig.mock.calls.length === 2) w.inventorySummary.pop();
    });
    const move = f.move.getMockImplementation()!;
    f.move.mockImplementation(async (...args) => {
      await move(...args);
      if (f.dig.mock.calls.length === 2)
        w.nearbyHostiles = [
          { entityId: 19, kind: "zombie", position: { x: -13.5, y: 64, z: 0.5 } },
        ];
    });
    const credit = () => w.inventorySummary.push({ name: "oak_log", count: 1 });
    const danger = vi.fn(() => {
      if (arrival === "before final read") credit();
    });
    let readsAfterStop = 0;
    const snap = f.mc.snapshot.bind(f.mc);
    vi.spyOn(f.mc, "snapshot").mockImplementation(async (owner) => {
      const snapshot = await snap(owner);
      if (danger.mock.calls.length) readsAfterStop++;
      if (readsAfterStop && arrival === "unavailable") throw Error("inventory unavailable");
      return snapshot;
    });
    const confirm = vi.fn(async () => "allowed" as const);
    // Use a log-only plan to isolate the inventory calculation.
    const blocks = Array.from({ length: 249 }, (_, i) => ({
      x: i % 15,
      z: Math.floor(i / 15) % 16,
      y: Math.floor(i / 240),
      block: "oak_log",
    }));
    const reply = await prepareHouseTimber(
      f.ctx,
      { x: -25, y: 64, z: 0 },
      blocks,
      { confirm, stillApproved: async () => true, onTimberHazard: danger },
      async () => {},
    );
    // The report is already frozen when the server credits the second item.
    if (arrival === "after final read") credit();
    expect(w.inventorySummary.reduce((n, s) => n + s.count, 0)).toBe(
      arrival === "still pending" || arrival === "unavailable" ? 163 : 164,
    );
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(f.dig.mock.calls.map(([p]) => p.y)).toEqual([65, 64]);
    expect(f.move).toHaveBeenCalledTimes(1);
    expect(danger).toHaveBeenCalledTimes(1);
    expect(readsAfterStop).toBeLessThanOrEqual(1);
    expect(reply).toMatch(/敌对生物.*停止砍树/u);
    expect(reply).toMatch(/砍下\s*2/u);
    expect(reply).not.toMatch(/背包现有\s*163|还需采集\s*86/u);
    if (arrival !== "before final read") {
      expect(reply).toMatch(
        /(?:当时|截至|停砍时|停下时|最后一次|至少|暂|待核|待复|尚未|还没|未确认|再核|复核)/u,
      );
      expect(reply).not.toMatch(/新增\s*2|164|还需采集\s*85/u);
    }
  },
);

it.each(["before approach", "at tree"] as const)(
  "does not ask for a construction cut when a creeper is within the work radius %s",
  async (when) => {
    const f = setup({ maxToolCalls: 128, maxBlockChanges: 14, maxHorizontalTravel: 60 });
    f.tree(root, 6, "oak");
    const { world } = f.mc;
    const threat = { entityId: 91, kind: "creeper", position: { x: 26.5, y: 64, z: 0.5 } };
    Object.assign(world, {
      health: 20,
      food: 20,
      nearbyHostiles: when === "before approach" ? [threat] : [],
      weather: "clear",
      timeOfDay: 4100,
      worldSpawn: f.safety.spawn,
      botPosition: { x: 0.5, y: 64, z: 0.5 },
      ownerPosition: { x: -25.5, y: 64, z: 0.5 },
      inventorySummary: [],
    });
    f.safety.owner = world.ownerPosition!;
    Object.assign(f.mc, {
      journeyCell: (p: Vec3) => {
        const name = f.get(p)?.name ?? (p.y === 63 ? "dirt" : "air");
        return { name, sky: 15, ground: name !== "air", clear: name === "air" };
      },
      campSafetySnapshot: () => world,
    });
    const move = f.move.getMockImplementation()!;
    f.move.mockImplementation(async (p, s) => {
      await move(p, s);
      world.nearbyHostiles = [threat];
    });
    const approve = vi.fn(async () => "allowed" as const);
    const result = await runOwnerLogging(
      "砍一棵橡树",
      {
        ...f.ctx,
        timberSite: { x: -25, y: 64, z: 0, width: 15, depth: 16, radius: 80 },
      },
      approve,
    );
    expect(result.status, result.reply).toBe("stopped");
    if (when === "before approach") expect(f.move).not.toHaveBeenCalled();
    else expect(f.move).toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  },
);

describe("worksite timber checks the full approach and approval sphere", () => {
  function worksite(maxHorizontalTravel = 60) {
    const f = setup({ maxToolCalls: 128, maxBlockChanges: 14, maxHorizontalTravel });
    f.tree(root, 6, "oak");
    const { world } = f.mc;
    Object.assign(world, {
      health: 20,
      food: 20,
      nearbyHostiles: [],
      weather: "clear",
      timeOfDay: 5000,
      worldSpawn: f.safety.spawn,
      botPosition: { x: 0.5, y: 64, z: 0.5 },
      ownerPosition: { x: -25.5, y: 64, z: 0.5 },
      inventorySummary: [],
    });
    f.safety.owner = world.ownerPosition!;
    const safety = vi.fn(() => world);
    Object.assign(f.mc, {
      journeyCell: (p: Vec3) => {
        const name = f.get(p)?.name ?? (p.y === 63 ? "dirt" : "air");
        return { name, sky: 15, ground: name !== "air", clear: name === "air" };
      },
      campSafetySnapshot: safety,
    });
    const hazard = vi.fn();
    const approve = vi.fn(async () => "allowed" as const);
    const run = () =>
      runOwnerLogging(
        "砍一棵橡树",
        {
          ...f.ctx,
          onTimberHazard: hazard,
          timberSite: { x: -25, y: 64, z: 0, width: 15, depth: 16, radius: 80 },
        },
        approve,
      );
    return { ...f, world, safety, hazard, approve, run };
  }

  const creeper = (x: number, y: number, z: number) => ({
    entityId: 91,
    kind: "creeper",
    position: { x, y, z },
  });

  it("separates a budget stop with a rejected tree from a plain budget stop", async () => {
    const f = worksite(1);
    f.world.nearbyHostiles = [creeper(16.5, 43, 0.5)];
    f.tree({ x: -5, y: 64, z: 0 }, 5, "oak");
    const result = await f.run();
    expect(result).toMatchObject({ status: "stopped", approachLimitedWithHazard: true });
    expect(result.approachLimited).toBeUndefined();
    expect(result.reply).toContain("未开始砍这棵树");
    expect(f.hazard).not.toHaveBeenCalled();
    expect(f.move).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });

  it("separates a deep hostile near one root from an unverified approach", async () => {
    const f = worksite();
    // 21 below ground, outside the bot sphere and inside only the east root sphere.
    f.world.nearbyHostiles = [creeper(16.5, 43, 0.5)];
    f.tree({ x: -5, y: 64, z: 0 }, 5, "oak");
    f.probe.mockResolvedValue("blocked");
    const result = await f.run();
    expect(result.status).toBe("stopped");
    expect(result.reply).toContain("部分候选树旁发现敌对生物");
    expect(result.reply).toContain("还无法确认能安全走到");
    expect(result.reply).not.toMatch(/候选路线附近|我所在的位置|没找到其他安全路线/);
    expect(f.hazard).toHaveBeenCalledWith(expect.objectContaining({ kind: "tree", radius: 24 }));
    expect(f.probe).toHaveBeenCalled();
    expect(f.move).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });

  it.each([0, 1])(
    "records search rejection history at a stationary budget stop (%i)",
    async (bit) => {
      const f = worksite();
      const trace = vi.fn();
      Object.assign(f.ctx, { trace });
      const { taskController, taskLease } = f.ctx;
      expect(
        taskController.consume({
          leaseId: taskLease.id,
          now: Date.now(),
          kind: "move_to",
          horizontalTravel: 59,
        }).ok,
      ).toBe(true);
      if (bit) f.world.nearbyHostiles = [creeper(16.5, 43, 0.5)];
      f.tree({ x: -5, y: 64, z: 0 }, 5, "oak");
      const result = await f.run();
      expect(result.status).toBe("stopped");
      expect(result.reply).toContain("未开始砍这棵树");
      expect(trace.mock.calls.filter(([event]) => event === "timber_approach")).toEqual([
        ["timber_approach", expect.objectContaining({ movedLegs: 0, hadHazardRejection: bit })],
      ]);
      expect(f.hazard).not.toHaveBeenCalled();
      expect(f.move).not.toHaveBeenCalled();
      expect(f.approve).not.toHaveBeenCalled();
      expect(f.dig).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["route", creeper(2.5, 40.05, 0.5), "候选路线附近", "我所在的位置"],
    ["felling", creeper(-14.5, 64, 17.5), "我所在的位置", "候选路线附近"],
  ] as const)("distinguishes a %s hazard from a root veto", async (kind, mob, seen, absent) => {
    const f = worksite();
    f.world.nearbyHostiles = [mob];
    const result = await f.run();
    expect(result.status).toBe("stopped");
    expect(result.reply).toContain("敌对生物");
    expect(result.reply).toContain(seen);
    expect(result.reply).not.toContain(absent);
    expect(result.reply).not.toContain("候选树旁");
    expect(f.hazard).toHaveBeenCalledWith(expect.objectContaining({ kind, radius: 24 }));
    expect(f.move).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });

  it("reports both root and route evidence while keeping the nearest point callback", async () => {
    const f = worksite();
    f.tree({ x: 8, y: 64, z: 5 }, 5, "oak");
    f.world.nearbyHostiles = [
      creeper(2.5, 40.05, 0.5),
      { ...creeper(19.5, 43, 5.5), entityId: 92 },
    ];
    const result = await f.run();
    expect(result.status).toBe("stopped");
    expect(result.reply).toContain("部分候选树旁、部分候选路线附近发现敌对生物");
    expect(f.hazard).toHaveBeenCalledTimes(1);
    expect(f.hazard).toHaveBeenCalledWith(expect.objectContaining({ kind: "route" }));
    expect(f.move).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });

  it("does not infer a hostile from failed probes alone", async () => {
    const f = worksite();
    f.probe.mockResolvedValue("blocked");
    const result = await f.run();
    expect(result.status).toBe("stopped");
    expect(result.reply).toContain("没能核实通往树旁的安全干路");
    expect(result.reply).not.toContain("敌对");
    expect(f.hazard).not.toHaveBeenCalled();
    expect(f.move).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });

  it.each([-10, 10])("avoids a tree across a %i-block height difference", async (dy) => {
    const f = worksite();
    // 25.08 from the start, 21.02 from the root. The height does not
    // establish an occluding wall or excuse a hostile in the work sphere.
    f.world.nearbyHostiles = [creeper(23.5, 64 + dy, 0.5)];
    const outcome = await f.run();
    expect(outcome.status).toBe("stopped");
    expect(f.move).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
    expect(f.hazard).toHaveBeenCalledWith(expect.objectContaining({ radius: 24 }));
    expect(outcome.reply).toContain("部分候选树旁发现敌对生物");
    expect(outcome.reply).not.toMatch(/候选路线附近|还无法确认能安全走到|我所在的位置/);
  });

  it("one nearby hostile cannot mask another within a four-step corridor", async () => {
    const f = worksite();
    f.world.nearbyHostiles = [creeper(-14.5, 64, 17.5), creeper(2.5, 40.05, 0.5)];
    const outcome = await f.run();
    expect(outcome.status).toBe("stopped");
    expect(f.move).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });

  it.each(["visible", "outside the entity page"] as const)(
    "vetoes the approach before moving when the live threat is %s",
    async (kind) => {
      const f = worksite();
      f.safety.mockImplementation(() =>
        kind === "visible"
          ? { ...f.world, nearbyHostiles: [creeper(4.5 - 12, 54, 0.5 + 16)] }
          : paged(f, [{ x: 4.5, y: 40, z: 0.5 }]),
      );
      const outcome = await f.run();
      expect(outcome.status).toBe("stopped");
      expect(outcome.reply).toContain("24 格");
      expect(f.safety).toHaveBeenCalled();
      expect(f.move).not.toHaveBeenCalled();
      expect(f.approve).not.toHaveBeenCalled();
      expect(f.dig).not.toHaveBeenCalled();
    },
  );

  it("checks the live position immediately before asking, not just on arrival", async () => {
    const f = worksite();
    // The earlier departure check must see the original clear scene.
    f.safety.mockImplementation(() =>
      f.world.botPosition.x === 4.5
        ? { ...f.world, nearbyHostiles: [creeper(4.5 - 12, 54, 0.5 + 16)] }
        : f.world,
    );
    const outcome = await f.run();
    expect(outcome.status).toBe("stopped");
    expect(f.safety).toHaveBeenCalled();
    expect(f.move).toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
    expect(outcome.reply).toContain("24 格");
  });

  it("rechecks the approved site before swinging", async () => {
    const f = worksite();
    f.approve.mockImplementation(async () => {
      f.world.nearbyHostiles = [creeper(23.5, 54, 0.5)];
      return "allowed" as const;
    });
    const outcome = await f.run();
    expect(outcome.status).toBe("stopped");
    expect(f.approve).toHaveBeenCalledTimes(1);
    expect(f.dig).not.toHaveBeenCalled();
  });

  it("keeps the full 18-block radius around the owner even at a different level", async () => {
    const f = worksite();
    f.world.nearbyHostiles = [creeper(-25.5, 46, 0.5)];
    const outcome = await f.run();
    expect(outcome.status).toBe("stopped");
    expect(f.move).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });

  it("a deep mob just beyond both spheres does not veto the proposal", async () => {
    const f = worksite();
    f.world.nearbyHostiles = [creeper(5.5, 39.99, 0.5)];
    await f.run();
    expect(f.approve).toHaveBeenCalledTimes(1);
  });

  // Keep the actual snapshot object. Its extra hostile positions are stored
  // privately by mineflayerObservation and are lost by structuredClone.
  function paged(f: ReturnType<typeof worksite>, positions: Vec3[]) {
    const { world } = f;
    const entities = [
      ...Array.from({ length: 64 }, (_, i) => ({
        id: 100 + i,
        type: "animal",
        position: { ...world.botPosition, z: 2.5 },
      })),
      ...positions.map((position, i) => ({ id: 91 + i, type: "hostile", position })),
    ];
    const bot = {
      entity: { id: 1, type: "player", position: world.botPosition },
      players: { Owner: { entity: { id: 2, type: "player", position: world.ownerPosition } } },
      entities,
      health: 20,
      food: 20,
      time: { timeOfDay: 5000 },
      inventory: { items: () => world.inventorySummary },
    } as unknown as Parameters<typeof createWorldSnapshot>[0];
    const result = createWorldSnapshot(bot, "Owner", {
      worldSpawn: world.worldSpawn!,
      hostileEntityIds: new Set(positions.map((_, i) => 91 + i)),
      droppedItemEntityIds: new Set<number>(),
    });
    expect(result.nearbyHostiles).toEqual([]);
    expect(result.nearbyEntities).toHaveLength(64);
    return result;
  }

  function pickupSite() {
    const f = worksite();
    f.world.botPosition = { x: 4.5, y: 64, z: 0.5 };
    f.world.inventorySummary.push({ name: "oak_log", count: 12 });
    f.see.mockImplementation((p) => p.y <= 65 || Math.floor(f.world.botPosition.x) === root.x);
    return f;
  }

  it("honours withdrawal between cutting the trunk and taking the pickup step", async () => {
    const f = pickupSite();
    const allowed = vi.fn(async () => f.dig.mock.calls.length < 2);
    Object.assign(f.ctx, { stillApproved: allowed });
    const result = await f.run();
    expect(result.status).toBe("stopped");
    expect(f.dig).toHaveBeenCalledTimes(2);
    expect(f.move).not.toHaveBeenCalled();
    expect(result.reply).toContain("关闭");
    expect(f.hazard).not.toHaveBeenCalled();
  });

  it.each([
    "tree",
    "credited",
    "failed inventory",
    "before dispatch",
    "feet",
    "owner",
    "offline",
    "missing",
    "cancel",
    "clear",
  ] as const)("guards the step into a newly cleared trunk (%s)", async (when) => {
    const f = pickupSite();
    const cut = f.dig.getMockImplementation()!;
    const hidden = { x: 24.95, y: 50, z: 0.5 };
    f.dig.mockImplementation(async (p, n, signal) => {
      await cut(p, n, signal);
      if (f.dig.mock.calls.length !== 2) return;
      if (when !== "clear") f.world.inventorySummary.pop();
      if (when === "missing") Object.assign(f.mc, { campSafetySnapshot: undefined });
      if (when === "before dispatch") f.safety.mockImplementation(() => paged(f, [hidden]));
    });
    const checks: boolean[] = [];
    const snap = vi.spyOn(f.mc, "snapshot");
    let reads = 0;
    const step = vi.fn(
      async (p: Vec3, _: AbortSignal, _c?: Vec3[], _r?: string, safe?: () => boolean) => {
        if (!safe) throw Error("unguarded pickup");
        checks.push(safe());
        if (when === "offline")
          f.safety.mockImplementationOnce(() => {
            throw Error("offline");
          });
        if (when === "cancel") f.abort.abort();
        if (when === "credited") f.world.inventorySummary.push({ name: "oak_log", count: 1 });
        reads = snap.mock.calls.length;
        if (when === "failed inventory") snap.mockRejectedValueOnce(Error("inventory unavailable"));
        if (when === "tree" || when === "credited" || when === "failed inventory")
          f.safety.mockImplementationOnce(() => paged(f, [hidden]));
        if (when === "owner")
          f.safety.mockImplementationOnce(() => paged(f, [offset(f.world.ownerPosition!, 18)]));
        if (when === "feet")
          f.safety.mockImplementationOnce(() => paged(f, [offset(f.world.botPosition, 24)]));
        checks.push(safe(), safe());
        if (checks.includes(false)) throw Error("stopped");
        f.world.botPosition = { ...p, x: p.x + 0.5, z: p.z + 0.5 };
      },
    );
    Object.assign(f.mc, { moveTo: step });
    const result = await f.run();
    const clear = when === "clear";
    const before = when === "before dispatch" || when === "missing";
    expect(f.approve).toHaveBeenCalledTimes(1);
    expect(f.dig, result.reply).toHaveBeenCalledTimes(clear ? 6 : 2);
    expect(step).toHaveBeenCalledTimes(before ? 0 : 1);
    expect(checks).toEqual(before ? [] : [true, clear, clear]);
    expect(result.status, result.reply).toBe(clear ? "completed" : "stopped");
    if (!before && !clear) expect(snap.mock.calls.length - reads).toBe(when === "cancel" ? 0 : 1);
    if (["tree", "credited", "failed inventory", "before dispatch", "feet"].includes(when)) {
      expect(f.hazard).toHaveBeenCalledTimes(1);
      expect(f.hazard).toHaveBeenCalledWith({
        kind: when === "feet" ? "felling" : "tree",
        point: { x: when === "feet" ? 4.5 : 5.5, y: 64, z: 0.5 },
        radius: 24,
      });
      expect(result.reply).toContain("敌对生物");
      expect(result.reply).toContain(when === "credited" ? "确认新增 2" : "确认新增 1");
    } else expect(f.hazard).not.toHaveBeenCalled();
    if (when === "owner") expect(result.reply).toContain("18 格");
    if (when === "offline" || when === "missing") expect(result.reply).toContain("无法复核");
    if (when === "cancel") expect(result.reply).toContain("任务已停止");
  });

  it.each([
    ["touch", -1.25, 1.625, -1, true],
    ["outside", -1.25, 1.626, -1, false],
    ["falling", 0, 0, 0.25, false],
    ["past edge", -1.25, 1.75, -1, false],
    ["unwitnessed", 1.75, -1.25, 0, false],
    ["mirror", 1.75, -1.25, 0, false],
  ] as const)("keeps the original log footprint (%s)", async (kind, dx, dz, dy, inRange) => {
    const f = pickupSite();
    const item = {
      id: 61,
      position: { x: root.x + 0.5 + dx, y: root.y + dy, z: root.z + 0.5 + dz },
    };
    const observed = vi.fn();
    const trace = vi.fn((event: string) => {
      if (event === "timber_pickup" && kind === "mirror") throw Error("no disk");
    });
    Object.assign(f.ctx, { onTimberDrop: observed, trace });
    let dropped = false;
    Object.assign(f.mc, {
      currentDroppedLogs: () => (dropped ? [item] : []),
      watchLogDrop: (p: Vec3) => ({
        matches: (id: number) => kind !== "unwitnessed" && p.y === 69 && dropped && id === item.id,
        collected: () => false,
        removed: () => {},
        dispose: () => {},
      }),
    });
    const cut = f.dig.getMockImplementation()!;
    f.dig.mockImplementation(async (p, n, signal) => {
      await cut(p, n, signal);
      if (p.y !== 69) return;
      f.world.inventorySummary.pop();
      dropped = true;
      f.probe.mockImplementation(async () => "blocked");
    });
    const result = await f.run();
    expect(f.approve).toHaveBeenCalledTimes(1);
    expect(f.dig).toHaveBeenCalledTimes(6);
    expect(f.move).toHaveBeenCalledTimes(1);
    expect(observed).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "search",
        candidates: [{ ...item, old: false, inRange, witnesses: kind === "unwitnessed" ? 0 : 1 }],
      }),
    );
    if (!inRange)
      expect(observed).not.toHaveBeenCalledWith(expect.objectContaining({ phase: "route" }));
    expect(result).toMatchObject({ status: "stopped", pickupPending: true });
    const seen = kind !== "unwitnessed";
    expect(trace).toHaveBeenCalledWith("timber_pickup", {
      pickupStage: "search",
      inFootprint: inRange ? 1 : 0,
      witnessedInside: seen && inRange ? 1 : 0,
      witnessedOutside: seen && !inRange ? 1 : 0,
    });
    if (kind === "falling") {
      expect(result.reply).not.toContain("落在");
      expect(result.reply).toContain("高度");
    } else if (seen && !inRange)
      expect(result.reply).toContain("复核时有一根原木超出水平安全拾取范围");
    else expect(result.reply).not.toContain("水平安全拾取范围");
    expect(result.reply).toContain("背包里还没收齐原木");
  });

  it.each(["route", "tree", "collected", "inventory only"] as const)(
    "guards each leg to a witnessed diagonal drop (%s)",
    async (when) => {
      const f = pickupSite();
      if (when === "collected")
        Object.assign(f.ctx, {
          trace: (event: string) => {
            if (event === "timber_pickup") throw Error("write failed");
          },
        });
      const item = { id: 37, position: { x: 6.9, y: 64, z: 1.9 } };
      let dropped = false;
      let collected = false;
      Object.assign(f.mc, {
        currentDroppedLogs: () => (dropped ? [item] : []),
        watchLogDrop: (p: Vec3) => ({
          matches: (id: number) => p.y === 69 && dropped && id === item.id,
          collected: (id: number) => collected && id === item.id,
          removed: () => {},
          dispose: () => {},
        }),
      });
      const cut = f.dig.getMockImplementation()!;
      f.dig.mockImplementation(async (p, n, signal) => {
        await cut(p, n, signal);
        if (p.y === 69) {
          f.world.inventorySummary.pop();
          dropped = true;
          f.probe.mockImplementation(async (from, to) => [from, to]);
        }
      });
      const checks: boolean[][] = [];
      const step = vi.fn(
        async (p: Vec3, _: AbortSignal, _c?: Vec3[], _r?: string, safe?: () => boolean) => {
          const target = { ...p, x: p.x + 0.5, z: p.z + 0.5 };
          if (dropped) {
            if (!safe) throw Error("unguarded pickup");
            const leg = [safe()];
            checks.push(leg);
            if (when === "route")
              f.safety.mockImplementationOnce(() => paged(f, [offset(target, 24)]));
            if (when === "tree" && checks.length === 2)
              f.safety.mockImplementationOnce(() => paged(f, [{ x: -11.45, y: 64, z: -16.45 }]));
            leg.push(safe(), safe());
            if (leg.includes(false)) throw Error("stopped");
            if (when === "collected" || when === "inventory only") {
              collected = when === "collected";
              dropped = false;
              f.world.inventorySummary.push({ name: "oak_log", count: 1 });
            }
          }
          f.world.botPosition = target;
        },
      );
      Object.assign(f.mc, { moveTo: step });
      const result = await f.run();
      expect(f.approve).toHaveBeenCalledTimes(1);
      expect(f.dig, result.reply).toHaveBeenCalledTimes(6);
      expect(step, result.reply).toHaveBeenCalledTimes(when === "tree" ? 3 : 2);
      expect(result.status).toBe(when === "collected" ? "completed" : "stopped");
      if (when === "tree" || when === "route") {
        expect(checks.at(-1)).toEqual([true, false, false]);
        expect(f.hazard).toHaveBeenCalledTimes(1);
        expect(f.hazard).toHaveBeenCalledWith(expect.objectContaining({ kind: when, radius: 24 }));
      } else {
        expect(checks).toEqual([[true, true, true]]);
        expect(f.hazard).not.toHaveBeenCalled();
        if (!collected) expect(result.reply).toContain("未能同时确认");
      }
    },
  );

  it.each([false, true])(
    "checks a four-edge approach with an extra starting mob: %s",
    async (extra) => {
      const f = worksite();
      const crossing = { x: 2.5, y: 40.05, z: 0.5 };
      const start = { x: -14.5, y: 64, z: 17.5 };
      vi.spyOn(f.mc, "snapshot").mockImplementation(async () =>
        paged(f, extra ? [crossing, start] : [crossing]),
      );
      const single = paged(f, [crossing]);
      expect(loadedHostileWithin(single, f.world.botPosition, 24)).toBe(false);
      expect(loadedHostileWithin(single, { x: 2.5, y: 64, z: 0.5 }, 24)).toBe(true);
      expect(loadedHostileWithin(single, { x: 4.5, y: 64, z: 0.5 }, 24)).toBe(false);
      const result = await f.run();
      expect(result.status).toBe("stopped");
      expect(f.move).not.toHaveBeenCalled();
      expect(f.approve).not.toHaveBeenCalled();
      expect(f.dig).not.toHaveBeenCalled();
    },
  );

  it("does not let a visible starting mob mask a second hazard on a long leg", async () => {
    const f = worksite();
    f.world.nearbyHostiles = [
      creeper(-14.5, 64, 17.5),
      { ...creeper(2.5, 40.05, 0.5), entityId: 92 },
    ];
    await f.run();
    expect(f.move).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });

  it("checks a paged-out hostile arriving only at the final preview check", async () => {
    const f = worksite();
    // Reveal the hidden mob only at the tree stand, after the approach.
    f.safety.mockImplementation(() =>
      f.world.botPosition.x === 4.5 ? paged(f, [{ x: 4.5, y: 40, z: 0.5 }]) : f.world,
    );
    await f.run();
    expect(f.move).toHaveBeenCalled();
    expect(f.safety).toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });

  it("rechecks the four-edge last leg when a hidden mob arrives after the initial probe", async () => {
    const f = worksite();
    const at = (x: number, z: number) => ({ x, y: 64, z });
    const path = [
      at(0, 0),
      at(0, -1),
      at(0, -2),
      at(0, -3),
      at(0, -4),
      at(1, -4),
      at(2, -4),
      at(3, -4),
      at(4, -4),
      at(4, -3),
      at(4, -2),
      at(4, -1),
      at(4, 0),
    ];
    f.probe.mockImplementation(async (_from, to) => (sameCell(to, at(4, 0)) ? path : "blocked"));
    vi.spyOn(f.mc, "snapshot").mockImplementation(async () =>
      f.world.botPosition.x === 4.5 && f.world.botPosition.z === -3.5
        ? paged(f, [{ x: 4.5, y: 40.05, z: -1.5 }])
        : structuredClone(f.world),
    );
    const result = await f.run();
    expect(result.status).toBe("stopped");
    expect(f.move.mock.calls.map(([p]) => p)).toEqual([at(0, -4), at(4, -4)]);
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  });
});
