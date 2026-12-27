import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { runOwnerPlanting } from "../../src/companion/ownerPlanting.js";
import { TaskController } from "../../src/companion/taskController.js";
import type { Vec3 } from "../../src/domain/types.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import type { InspectedBlock } from "../../src/minecraft/minecraftPort.js";
import { sameCell } from "../../src/resources/explorationRoute.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import {
  effectiveTaskLimits,
  TaskControllerBudget,
  type TaskLimits,
} from "../../src/safety/taskBudget.js";

const soil = { x: 1, y: 63, z: 0 };
const above = { ...soil, y: 64 };
const grass = { x: -1, y: 64, z: 0 };
const actions = [
  "get_state",
  "find_blocks",
  "inspect_block",
  "move_to",
  "dig_block",
  "till_soil",
  "plant_crop",
];
const stopTasks: TaskController[] = [];
afterEach(() => {
  for (const controller of stopTasks.splice(0)) controller.stop("completed");
});

function setup(seeds = 1, limits: Partial<TaskLimits> = {}, expectedActions = actions) {
  const mc = new FakeMinecraftPort();
  mc.ownerOnline = true;
  mc.world.botPosition = { x: 0.5, y: 64, z: 0.5 };
  mc.world.inventorySummary = [
    { name: "wheat", count: 1 },
    { name: "sugar_cane", count: 5 },
    ...(seeds ? [{ name: "wheat_seeds", count: seeds }] : []),
  ];
  const blocks: InspectedBlock[] = [];
  const put = (position: Vec3, name: string, age = 0, sky: number | null = 15) => {
    const old = blocks.findIndex((block) => sameCell(position, block.position));
    if (old >= 0) blocks.splice(old, 1);
    blocks.push({ position: { ...position }, name, properties: { age }, light: { block: 0, sky } });
  };
  put(soil, "farmland");
  put(above, "air");
  const find = vi.spyOn(mc, "findBlocks").mockImplementation(async (query) => ({
    blocks: structuredClone(
      blocks.filter(
        (b) => query.names?.includes(b.name) || (query.tag === "water" && b.name === "water"),
      ),
    ),
    truncated: false,
  }));
  const inspect = vi
    .spyOn(mc, "inspectBlock")
    .mockImplementation(async (p) =>
      structuredClone(blocks.find((b) => sameCell(b.position, p)) ?? null),
    );
  const plant = vi.spyOn(mc, "plantCrop").mockImplementation(async (pos) => {
    const stack = mc.world.inventorySummary.find((item) => item.name === "wheat_seeds");
    if (!stack?.count) throw new Error("missing seeds");
    --stack.count;
    put({ ...pos, y: pos.y + 1 }, "wheat");
  });
  const dig = vi.spyOn(mc, "digBlock").mockImplementation(async (pos) => {
    put(pos, "air");
    mc.world.inventorySummary.push({ name: "wheat_seeds", count: 1 });
  });
  const till = vi.spyOn(mc, "tillSoil").mockImplementation(async (pos) => put(pos, "farmland"));
  const shared = new TaskControllerBudget();
  const taskController = new TaskController(shared);
  stopTasks.push(taskController);
  const budget = new TurnToolBudget(shared);
  const task = taskController.start(
    {
      goal: "在附近种点可以吃的小麦",
      limits: effectiveTaskLimits(limits),
      expectedActions,
      stopCondition: "确认幼苗",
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
  const safety = {
    owner: { x: 6, y: 64, z: 0 },
    spawn: { x: 100, y: 70, z: 100 },
    wheatFarmingAllowed: true,
  };
  const ctx = {
    minecraft: mc,
    executor,
    taskController,
    budget,
    taskLease: task.lease,
    worldGeneration: 2,
    ownerUsername: "Owner",
    safetyContextProvider: async () => ({ ...safety, botPosition: mc.world.botPosition }),
    isCurrent: () => true,
  };
  const run = (text = "那种点东西吃吧", review = false) => runOwnerPlanting(text, ctx, review);
  return { mc, ctx, run, put, dig, plant, till, inspect, find, taskController, safety };
}

describe("owner planting with live task budget and executor", () => {
  it("plants in lit empty farmland and reports only a witnessed seedling, even with old harvest records", async () => {
    const f = setup();
    expect(await f.run("帮我种点小麦吧", true)).toMatchObject({
      status: "completed",
      reply: expect.stringContaining("幼苗"),
    });
    expect(f.plant).toHaveBeenCalledWith(soil, "wheat_seeds", expect.any(AbortSignal));
    expect(f.dig).not.toHaveBeenCalled();
    expect(f.taskController.budgetSnapshot()).toMatchObject({
      blockChanges: 1,
      dangerousOperations: 0,
    });
    expect(f.ctx.budget.snapshot().active).toBe(false);
  });
  it("obtains real grass seeds before planting instead of harvesting wheat or planting sugar cane", async () => {
    const f = setup(0);
    f.put(grass, "short_grass");
    expect((await f.run(undefined, true))?.status).toBe("completed");
    expect(f.dig).toHaveBeenCalledWith(grass, "short_grass", expect.any(AbortSignal));
    expect(f.taskController.budgetSnapshot()).toMatchObject({ blockChanges: 2 });
    expect(f.mc.calls.some((c) => c.method === "harvestCrop")).toBe(false);
  });
  it.each([false, true])(
    "keeps the real off-centre landing when gathering grass (skip distant patch: %s)",
    async (skip) => {
      const f = setup(0);
      // Relative to the MC 1.21.5 trace: stand (40,-60,-2), feet
      // (40.69923484,-60,-1.30076516), grass (39,-60,-2).
      const patch = { x: -1, y: 64, z: -1 };
      const stand = { ...patch, x: 0 };
      const next = { ...stand, x: 1 };
      f.mc.world.botPosition = { x: 0.5, y: 64, z: 1.5 };
      f.put(patch, "short_grass");
      if (skip) f.put(next, "short_grass");
      Object.assign(f.mc, {
        probeDryPath: async (from: Vec3, to: Vec3) =>
          sameCell(to, stand) ? [from, { ...stand, z: 0 }, stand] : "blocked",
      });
      const move = vi.spyOn(f.mc, "moveTo").mockImplementation(async () => {
        f.mc.world.botPosition = {
          x: skip ? 0.93 : 0.699234841350126,
          y: 64,
          z: -0.3007651586493416,
        };
      });
      expect((await f.run())?.status).toBe("completed");
      expect(move).toHaveBeenCalledTimes(1);
      expect(f.dig).toHaveBeenCalledTimes(1);
      expect(f.dig).toHaveBeenCalledWith(
        skip ? next : patch,
        "short_grass",
        expect.any(AbortSignal),
      );
      expect(f.taskController.budgetSnapshot()).toMatchObject({
        blockChanges: 2,
        horizontalTravel: 2,
      });
    },
  );
  it("does not confuse wheat and seeds, and explains what an unresolved record blocks", async () => {
    const f = setup(0);
    const result = await f.run(undefined, true);
    expect(result?.status).toBe("stopped");
    expect(result?.reply).toMatch(/小麦种子/);
    expect(result?.reply).toMatch(/旧补种责任核对/);
    expect(f.plant).not.toHaveBeenCalled();
  });
  it("doesn't remove grass without a viable plot and names missing equipment", async () => {
    const f = setup(0);
    f.put(above, "wheat", 7);
    f.put(grass, "short_grass");
    const result = await f.run();
    expect(result?.reply).toMatch(/锄头/);
    expect(result?.reply).toMatch(/耕地/);
    expect(result?.reply).toMatch(/种子/);
    expect(f.dig).not.toHaveBeenCalled();
    expect(f.plant).not.toHaveBeenCalled();
  });
  it("authorizes and charges tilling once, then rechecks the plot for planting", async () => {
    const f = setup(1, { maxDangerousOperations: 1, maxBlockChanges: 2 });
    f.put(soil, "grass_block");
    f.put({ ...soil, x: 3 }, "water");
    f.mc.world.inventorySummary.push({ name: "stone_hoe", count: 1 });
    expect((await f.run())?.status).toBe("completed");
    expect(f.till).toHaveBeenCalledTimes(1);
    expect(f.taskController.budgetSnapshot()).toMatchObject({
      blockChanges: 2,
      dangerousOperations: 1,
    });
  });
  it.each([null, 7])("refuses unknown or inadequate light (%s)", async (sky) => {
    const f = setup();
    f.put(above, "air", 0, sky);
    expect((await f.run())?.status).toBe("stopped");
    expect(f.plant).not.toHaveBeenCalled();
  });
  it("does not treat a completed SDK call as a seedling", async () => {
    const f = setup();
    f.plant.mockResolvedValue(undefined);
    expect((await f.run())?.status).toBe("stopped");
    expect(f.plant).toHaveBeenCalledTimes(1);
  });
  it("accepts delayed inventory synchronization only after rechecking, without planting twice", async () => {
    const f = setup();
    f.plant.mockImplementation(async () => {
      f.put(above, "wheat");
      setTimeout(() => {
        f.mc.world.inventorySummary = [];
      }, 50);
    });
    expect((await f.run())?.status).toBe("completed");
    expect(f.plant).toHaveBeenCalledTimes(1);
  });
  it("names insufficient task allowance without misreporting empty plots", async () => {
    const f = setup(1, { maxToolCalls: 6 });
    const result = await f.run();
    expect(result?.status).toBe("stopped");
    expect(result?.reply).toContain("次数");
    expect(f.plant).not.toHaveBeenCalled();
  });
  it("requires verified seed use in addition to a new wheat block", async () => {
    const f = setup();
    f.plant.mockImplementation(async () => f.put(above, "wheat"));
    expect((await f.run())?.status).toBe("stopped");
  });
  it("retains the seed budget instead of wasting the final change on grass", async () => {
    const f = setup(0, { maxBlockChanges: 1 });
    f.put(grass, "short_grass");
    expect((await f.run())?.status).toBe("stopped");
    expect(f.dig).not.toHaveBeenCalled();
  });
  it("stops on revocation during the last read", async () => {
    const f = setup();
    f.inspect.mockImplementationOnce(async () => {
      f.ctx.isCurrent = () => false;
      return null;
    });
    await f.run();
    expect(f.plant).not.toHaveBeenCalled();
  });
  it.each([64, 63.9375])(
    "walks from y=%s on a checked dry route before inspecting distant crop space and charges each leg",
    async (height) => {
      const f = setup();
      f.mc.world.botPosition = { x: 12.5, y: height, z: 0.5 };
      if (height !== 64)
        Object.assign(f.mc, {
          dryFeetCell: (p: Vec3) => ({ x: Math.floor(p.x), y: 64, z: Math.floor(p.z) }),
        });
      Object.assign(f.mc, {
        probeDryPath: async (from: Vec3, to: Vec3) =>
          Array.from({ length: from.x - to.x + 1 }, (_, i) => ({ ...from, x: from.x - i })),
      });
      vi.spyOn(f.mc, "moveTo").mockImplementation(async (p) => {
        f.mc.world.botPosition = { ...p, x: p.x + 0.5, y: height, z: p.z + 0.5 };
      });
      const original = f.inspect.getMockImplementation()!;
      const outOfRange: Vec3[] = [];
      f.inspect.mockImplementation(async (p) => {
        if (sameCell(p, above) && f.mc.world.botPosition.x > 9) outOfRange.push(p);
        return original(p);
      });
      expect((await f.run())?.status).toBe("completed");
      expect(outOfRange).toEqual([]);
      expect(f.taskController.budgetSnapshot().horizontalTravel).toBe(9);
    },
  );
  it("does not walk to or disturb distant grass if the plot can't be approached", async () => {
    const f = setup(0);
    f.mc.world.botPosition = { x: 12.5, y: 64, z: 0.5 };
    f.put({ ...grass, x: 11 }, "short_grass");
    expect((await f.run())?.status).toBe("stopped");
    expect(f.dig).not.toHaveBeenCalled();
    expect(f.plant).not.toHaveBeenCalled();
  });
  it("does not till when the budget cannot cover verifying the seedling", async () => {
    const f = setup(1, { maxToolCalls: 12 });
    f.put(soil, "grass_block");
    f.put({ ...soil, x: 3 }, "water");
    f.mc.world.inventorySummary.push({ name: "stone_hoe", count: 1 });
    expect((await f.run())?.status).toBe("stopped");
    expect(f.till).not.toHaveBeenCalled();
  });
  it("does not dig if permission was withdrawn", async () => {
    const f = setup(0);
    f.put(grass, "short_grass");
    f.safety.wheatFarmingAllowed = false;
    expect((await f.run())?.status).toBe("stopped");
    expect(f.dig).not.toHaveBeenCalled();
  });
  it("checks the safety context and respects spawn protection", async () => {
    const f = setup();
    f.safety.spawn = { ...soil };
    expect((await f.run())?.status).toBe("stopped");
    expect(f.plant).not.toHaveBeenCalled();
  });
  it("does not grant planting or digging outside the validated actions", async () => {
    const f = setup(
      0,
      {},
      actions.filter((kind) => kind !== "dig_block"),
    );
    f.put(grass, "short_grass");
    expect((await f.run())?.status).toBe("stopped");
    expect(f.dig).not.toHaveBeenCalled();
    const other = setup(
      1,
      {},
      actions.filter((kind) => kind !== "plant_crop"),
    );
    expect(await other.run()).toBeUndefined();
  });
  it.each([
    "别种小麦",
    "能种小麦吗？",
    "种两格小麦",
    "种点小麦做面包",
    "种点甘蔗",
    "去收小麦",
    "你说过“种点东西吃吧”",
  ])("leaves other instructions alone: %s", async (text) => {
    const f = setup();
    expect(await f.run(text)).toBeUndefined();
    expect(f.find).not.toHaveBeenCalled();
  });
});
