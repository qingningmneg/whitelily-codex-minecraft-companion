import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import {
  loggingActions,
  requestsLogging,
  runOwnerLogging,
} from "../../src/companion/ownerLogging.js";
import { TaskController } from "../../src/companion/taskController.js";
import type { Vec3 } from "../../src/domain/types.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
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
  return { mc, run, tree, put, move, dig, probe, see, inspect, ctx, abort, safety };
}

describe("one owner-directed tree", () => {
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
