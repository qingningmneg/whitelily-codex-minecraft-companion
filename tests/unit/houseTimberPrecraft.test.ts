import { afterEach, expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { HouseNight } from "../../src/companion/houseNight.js";
import { HouseShelter } from "../../src/companion/houseShelter.js";
import { prepareHouseTimber, timberActions } from "../../src/companion/houseTimber.js";
import { HouseWoodTools } from "../../src/companion/houseWoodTools.js";
import * as logging from "../../src/companion/ownerLogging.js";
import { TaskController } from "../../src/companion/taskController.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { HARD_TASK_LIMITS, TaskControllerBudget } from "../../src/safety/taskBudget.js";

afterEach(() => vi.restoreAllMocks());
const site = { x: 100, y: 65, z: 100 };
const blocks = Array.from({ length: 700 }, (_, i) => ({
  x: i % 15,
  y: Math.floor(i / 240),
  z: Math.floor(i / 15) % 16,
  block: i < 99 ? "oak_log" : "oak_planks",
}));
function setup(mode = "normal", used = 90) {
  const mc = new FakeMinecraftPort(),
    w = mc.world;
  w.botPosition = site;
  w.ownerPosition = { ...site, z: 110 };
  w.worldSpawn = { x: 0, y: 64, z: 0 };
  w.timeOfDay = 2193;
  Object.assign(mc, {
    journeyCell: ({ y }: { y: number }) => ({
      name: y < 65 ? "dirt" : "air",
      ground: y < 65,
      clear: y >= 65,
      sky: 15,
    }),
  });
  const base = new TaskControllerBudget(),
    tasks = new TaskController(base),
    budget = new TurnToolBudget(base);
  const store = new ConfirmationStore();
  const executor = new ActionExecutor(
    mc,
    new SafetyEngine(store, undefined, (l) => tasks.isLeaseLive(l)),
    store,
    () => "Owner",
    undefined,
    tasks,
  );
  const task = tasks.start({
    goal: "从零建房",
    expectedActions: [...timberActions, "equip_item"],
    limits: HARD_TASK_LIMITS,
    stopCondition: "完工或暂停",
  });
  const kit = new HouseWoodTools(
    async () => false,
    () => true,
    () => {},
  );
  const shelter = new HouseShelter(
    async () => false,
    () => true,
    () => {},
  );
  const night = new HouseNight(shelter, kit, () => true);
  vi.spyOn(kit, "ready", "get").mockReturnValue(true);
  vi.spyOn(kit, "remaining", "get").mockReturnValue(24);
  vi.spyOn(shelter, "ready", "get").mockReturnValue(true);
  vi.spyOn(shelter, "protects").mockResolvedValue(mode !== "open door");
  let logs = mode === "earlier" ? 231 : 237,
    planks = 2;
  function stock() {
    w.inventorySummary = [];
    for (const [name, total] of [
      ["oak_log", logs],
      ["oak_planks", planks],
    ] as const) {
      for (let n = total; n > 0; n -= 64) w.inventorySummary.push({ name, count: Math.min(64, n) });
    }
    if (mode === "unknown slot") w.inventorySummary.push({ name: "stone", count: NaN });
    if (mode === "full")
      while (w.inventorySummary.length < 35) w.inventorySummary.push({ name: "stone", count: 64 });
  }
  stock();
  const log = vi.spyOn(logging, "runOwnerLogging").mockImplementation(async () => {
    for (let i = 0; i < used; i++)
      if (!tasks.consume({ leaseId: task.lease.id, kind: "move_to", now: Date.now() }).ok)
        throw Error("charge");
    logs += 6;
    stock();
    if (mode === "rain") w.weather = "rain";
    return { status: "completed", reply: "已核实" };
  });
  const craft = vi.spyOn(mc, "craftItem").mockImplementation(async (_, count) => {
    logs -= count / 4;
    planks += count;
    stock();
    if (mode === "weather change") w.weather = "thunder";
  });
  const run = () =>
    prepareHouseTimber(
      {
        minecraft: mc,
        taskController: tasks,
        taskLease: task.lease,
        budget,
        executor,
        ownerUsername: "Owner",
        worldGeneration: 1,
        signal: new AbortController().signal,
        isCurrent: () => true,
        safetyContextProvider: async () => {
          if (mode === "late rain") w.weather = "rain";
          return { owner: w.ownerPosition!, spawn: w.worldSpawn! };
        },
      },
      site,
      blocks,
      {
        woodTools: kit,
        shelter,
        night,
        confirm: async () => "denied",
        stillApproved: async () => mode !== "revoked",
      },
      async () => {
        if (mode === "threat")
          w.nearbyHostiles = [{ entityId: 10, kind: "zombie", position: w.ownerPosition! }];
        if (mode === "dusk") w.timeOfDay = 9200;
      },
    );
  return { run, log, craft, tasks, stock: () => [logs, planks] };
}
it("uses only spare calls after the penultimate harvest and keeps beams plus camp logs", async () => {
  const f = setup();
  expect(await f.run()).toContain("115 根橡木原木，还需采集 6 根");
  expect(f.stock()).toEqual([115, 514]);
  expect(f.craft).toHaveBeenCalledTimes(8);
  expect(f.craft.mock.calls.every(([name, count]) => name === "oak_planks" && count === 64)).toBe(
    true,
  );
  expect(f.log).toHaveBeenCalledTimes(1);
  expect(f.tasks.budgetSnapshot().toolCalls).toBe(98);
});
it.each([
  "earlier",
  "open door",
  "rain",
  "revoked",
  "full",
  "threat",
  "dusk",
  "late rain",
  "unknown slot",
])("skips advance crafting on %s", async (mode) => {
  const f = setup(mode);
  expect(await f.run()).toBeTruthy();
  expect(f.log).toHaveBeenCalledTimes(1);
  expect(f.craft).not.toHaveBeenCalled();
});
it.each([
  ["weather change", 90],
  ["normal", 127],
] as const)("stops between batches on %s with %i spent", async (mode, used) => {
  const f = setup(mode, used);
  expect(await f.run()).toBeTruthy();
  expect(f.craft).toHaveBeenCalledTimes(1);
  expect(f.tasks.budgetSnapshot().toolCalls).toBe(used + 1);
});
