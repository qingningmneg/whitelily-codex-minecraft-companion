import { expect, it, vi } from "vitest";
import type { Vec3 } from "../../src/domain/types.js";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { nearbyTimber } from "../../src/companion/ownerLogging.js";
import { prepareHouseTimber, timberActions } from "../../src/companion/houseTimber.js";
import { designHouse } from "../../src/companion/houseDesign.js";
import { TaskController } from "../../src/companion/taskController.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { HARD_TASK_LIMITS, TaskControllerBudget } from "../../src/safety/taskBudget.js";

const site = { x: 100, y: 65, z: 100 };
const blocks = designHouse({
  width: 7,
  depth: 7,
  height: 6,
  style: "starter",
  garden: false,
  chimney: false,
  balcony: false,
  skylight: false,
}).filter((b) => b.block !== "glass");
function setup(logs: number, maxToolCalls = 128) {
  const minecraft = new FakeMinecraftPort();
  const w = minecraft.world;
  w.botPosition = { ...site, z: 110 };
  w.ownerPosition = { ...site, z: 112 };
  w.worldSpawn = { x: 0, y: 64, z: 0 };
  w.inventorySummary = [
    { name: "oak_log", count: logs },
    { name: "oak_planks", count: 0 },
  ];
  w.nearbyHostiles = [{ entityId: 8, kind: "creeper", position: { ...site, y: 20 } }];
  Object.assign(minecraft, {
    journeyCell: ({ y }: Vec3) => ({
      name: y < 65 ? "dirt" : "air",
      clear: y >= 65,
      ground: y < 65,
      sky: 15,
    }),
  });
  const base = new TaskControllerBudget(),
    tasks = new TaskController(base),
    budget = new TurnToolBudget(base);
  const store = new ConfirmationStore();
  const executor = new ActionExecutor(
    minecraft,
    new SafetyEngine(store, undefined, (l) => tasks.isLeaseLive(l)),
    store,
    () => "Owner",
    undefined,
    tasks,
  );
  const task = tasks.start({
    goal: "从零建房",
    expectedActions: [...timberActions],
    limits: { ...HARD_TASK_LIMITS, maxToolCalls },
    stopCondition: "完工或停止",
  });
  const controller = new AbortController();
  const craft = vi.spyOn(minecraft, "craftItem").mockImplementation(async (name, count) => {
    expect(name).toBe("oak_planks");
    w.inventorySummary[0]!.count -= count / 4;
    w.inventorySummary[1]!.count += count;
  });
  const run = () =>
    prepareHouseTimber(
      {
        minecraft,
        taskController: tasks,
        taskLease: task.lease,
        budget,
        executor,
        ownerUsername: "Owner",
        worldGeneration: 1,
        signal: controller.signal,
        isCurrent: () => true,
        safetyContextProvider: async () => ({ owner: w.ownerPosition!, spawn: w.worldSpawn! }),
      },
      site,
      blocks,
      { confirm: async () => "denied", stillApproved: async () => true },
      async () => {},
    );
  return { run, w, craft, minecraft, controller, tasks, budget };
}
it("finds a complete natural stem behind a saturated page of unsuitable tall trees", () => {
  const trees = nearbyTimber(
    ({ x, y, z }) => {
      if (y === 64) return { name: "dirt" };
      if (z !== 110 || x < 100 || x > 114) return { name: "air" };
      const top = x === 114 ? 70 : 74;
      return { name: y < top ? "oak_log" : y === top ? "oak_leaves" : "air" };
    },
    { ...site, z: 109 },
    site,
  );
  expect(trees).toEqual([{ root: { x: 114, y: 65, z: 110 }, height: 5, name: "oak_log" }]);
});
it("checks for lost foundation support before gathering or crafting", async () => {
  const f = setup(32);
  Object.assign(f.minecraft, {
    journeyCell: () => ({ name: "air", clear: true, ground: false, sky: 15 }),
  });
  expect(await f.run()).toMatch(/地板下缺少稳固支撑/);
  expect(f.craft).not.toHaveBeenCalled();
  expect(f.tasks.budgetSnapshot().toolCalls).toBe(0);
});

it("crafts just enough oak planks without consuming the nine structural logs", async () => {
  const f = setup(32);
  expect(await f.run()).toBeUndefined();
  expect(f.craft.mock.calls.map((c) => c[1])).toEqual([64, 28]);
  expect(f.w.inventorySummary.map((i) => i.count)).toEqual([9, 92]);
  expect(f.tasks.budgetSnapshot().toolCalls).toBe(2);
  expect(f.budget.snapshot().active).toBe(false);
});
it("resumes from actual material counts after a one-call budget", async () => {
  const f = setup(32, 1);
  expect(await f.run()).toContain("额度");
  expect(f.craft).toHaveBeenCalledTimes(1);
  expect(f.w.inventorySummary.map((i) => i.count)).toEqual([16, 64]);
});
it("explains a tight logging cap before starting and stops on a nearby threat", async () => {
  const f = setup(0, 32);
  expect(await f.run()).toMatch(/设置.*65/);
  f.w.nearbyHostiles[0]!.position = f.w.botPosition;
  expect(await f.run()).toContain("敌对");
  f.controller.abort();
  expect(await f.run()).toContain("停止");
  expect(f.tasks.budgetSnapshot().toolCalls).toBe(0);
  expect(f.craft).not.toHaveBeenCalled();
});
it("stops instead of recrafting when the server hasn't acknowledged the first craft", async () => {
  const f = setup(32);
  f.craft.mockResolvedValueOnce();
  expect(await f.run()).toContain("数量不符");
  expect(f.craft).toHaveBeenCalledTimes(1);
});
