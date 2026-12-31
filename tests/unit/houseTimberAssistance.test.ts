import { expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { HouseStudio, type HouseDraft } from "../../src/companion/houseStudio.js";
import { HouseNight } from "../../src/companion/houseNight.js";
import { HouseShelter } from "../../src/companion/houseShelter.js";
import { prepareHouseTimber, timberActions } from "../../src/companion/houseTimber.js";
import { HouseWoodTools } from "../../src/companion/houseWoodTools.js";
import { TaskController } from "../../src/companion/taskController.js";
import type { Vec3 } from "../../src/domain/types.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { HARD_TASK_LIMITS, TaskControllerBudget } from "../../src/safety/taskBudget.js";

const site = { x: 100, y: 65, z: 100 };
const blocks = Array.from({ length: 11 }, (_, x) => ({
  x,
  y: 0,
  z: 0,
  block: x < 3 ? "oak_log" : "oak_planks",
}));

function setup(maxToolCalls = 128, drawing = blocks) {
  const minecraft = new FakeMinecraftPort();
  const w = minecraft.world;
  w.botPosition = { x: 100.5, y: 65, z: 110.5 };
  w.ownerPosition = { ...site, z: 112 };
  w.worldSpawn = { x: 0, y: 64, z: 0 };
  w.inventorySummary = [];
  w.nearbyHostiles = [];
  let treeX: number | undefined;
  const removed = new Set<number>();
  const cell = ({ x, y, z }: Vec3) => {
    if (y < 65) return "dirt";
    if (x === treeX && removed.has(y) && z === 110) return "air";
    if (x === treeX && z === 110 && y <= 70) return y === 70 ? "oak_leaves" : "oak_log";
    return "air";
  };
  Object.assign(minecraft, {
    journeyCell: (p: Vec3) => ({
      name: cell(p),
      clear: cell(p) === "air",
      ground: p.y < 65,
      sky: 15,
    }),
    woodenAxeUses: () => ({ remaining: 59 }),
  });
  const base = new TaskControllerBudget();
  const tasks = new TaskController(base);
  const store = new ConfirmationStore();
  const executor = new ActionExecutor(
    minecraft,
    new SafetyEngine(store, undefined, (lease) => tasks.isLeaseLive(lease)),
    store,
    () => "Owner",
    undefined,
    tasks,
  );
  const start = () =>
    tasks.start({
      goal: "从零建房",
      expectedActions: [...timberActions, "equip_item"],
      limits: { ...HARD_TASK_LIMITS, maxToolCalls },
      stopCondition: "完工或停止",
    });
  const ctx = {
    minecraft,
    taskController: tasks,
    taskLease: start().lease,
    budget: new TurnToolBudget(base),
    executor,
    ownerUsername: "Owner",
    worldGeneration: 1,
    signal: new AbortController().signal,
    isCurrent: () => true,
    safetyContextProvider: async () => ({ owner: w.ownerPosition!, spawn: w.worldSpawn! }),
  };
  const confirm = vi.fn(async (): Promise<"allowed" | "denied"> => "denied");
  const assistance = {};
  const approved = vi.fn(async () => true);
  const run = (woodTools?: HouseWoodTools, shelter?: HouseShelter) =>
    prepareHouseTimber(
      ctx,
      site,
      drawing,
      {
        confirm,
        assistance,
        stillApproved: approved,
        ...(woodTools ? { woodTools } : {}),
        ...(shelter ? { shelter } : {}),
      },
      async () => {},
    );
  const addTree = (persistent: boolean, x = 99) => {
    removed.clear();
    treeX = x;
    vi.spyOn(minecraft, "inspectBlock").mockImplementation(async (position) => ({
      position,
      name: cell(position),
      properties: { persistent, distance: 1, axis: "y" },
    }));
  };
  return {
    ctx,
    w,
    minecraft,
    run,
    confirm,
    approved,
    addTree,
    removed,
    nextSegment: () => {
      tasks.stop("completed");
      ctx.taskLease = start().lease;
    },
    execute: vi.spyOn(executor, "execute"),
  };
}

it("asks for the net oak deficit and counts actual deliveries on resume", async () => {
  const f = setup();
  const first = await f.run();
  expect(first).toContain("能帮我");
  expect(first).toContain("还差 5 根橡木原木");
  expect(first).toContain("继续建造");
  f.w.inventorySummary.push({ name: "minecraft:oak_log", count: 2 });
  const second = await f.run();
  expect(second).toContain("还差 3 根橡木原木");
  expect(second).not.toContain("能帮我");
  f.w.inventorySummary.push({ name: "oak_planks", count: 4 });
  expect(await f.run()).toContain("还差 2 根橡木原木");
  f.w.inventorySummary.push({ name: "oak_log", count: 1 }, { name: "oak_planks", count: 4 });
  expect(await f.run()).toBeUndefined();
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
});

it("asks after the only matching whole stem fails the natural leaf check", async () => {
  const f = setup();
  f.addTree(true);
  const tools = new HouseWoodTools(
    async () => true,
    () => true,
    () => {},
  );
  vi.spyOn(tools, "ready", "get").mockReturnValue(true);
  vi.spyOn(tools, "remaining", "get").mockReturnValue(59);
  const reply = await f.run(tools);
  expect(reply).toContain("整棵");
  expect(reply).toContain("能帮我");
  expect(reply).toContain("还差 5 根橡木原木");
  expect(f.confirm).not.toHaveBeenCalled();
});

it.each([1, 5])(
  "counts a remote tree hazard only for a usable stem when short by %i",
  async (missing) => {
    const f = setup();
    if (missing === 1) f.w.inventorySummary.push({ name: "oak_log", count: 4 });
    f.addTree(false, 127);
    f.w.nearbyHostiles = [{ entityId: 5, kind: "skeleton", position: { x: 130, y: 65, z: 110 } }];
    const tools = new HouseWoodTools(
      async () => true,
      () => true,
      () => {},
    );
    vi.spyOn(tools, "ready", "get").mockReturnValue(true);
    vi.spyOn(tools, "remaining", "get").mockReturnValue(59);

    const reply = await f.run(tools);
    if (missing === 1) {
      expect(reply).toContain("能帮我");
      expect(reply).toContain("还差 1 根橡木原木");
    } else {
      expect(reply).toContain("敌对生物");
      expect(reply).not.toContain("能帮我");
    }
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
  },
);

it("respects a declined cut without asking the owner to supply wood", async () => {
  const f = setup();
  f.addTree(false);
  const reply = await f.run();
  expect(f.confirm).toHaveBeenCalledTimes(1);
  expect(reply).toContain("已取消");
  expect(reply).not.toContain("能帮我");
  expect(f.execute).not.toHaveBeenCalled();
});

it("keeps danger and task limits separate from material requests", async () => {
  const f = setup();
  f.w.nearbyHostiles = [{ entityId: 1, kind: "creeper", position: f.w.botPosition }];
  const danger = await f.run();
  expect(danger).toContain("敌对生物");
  expect(danger).not.toContain("能帮我");
  const limit = await setup(64).run();
  expect(limit).toContain("至少 65 次");
  expect(limit).not.toContain("能帮我");
});

it("does not ask for a delivery after authorization changes", async () => {
  const f = setup();
  f.approved.mockResolvedValue(false);
  expect(await f.run()).not.toContain("能帮我");
  expect(f.execute).not.toHaveBeenCalled();
});

it("does not send the owner to a full inventory or unsafe handoff", async () => {
  const f = setup();
  f.w.inventorySummary = Array.from({ length: 36 }, () => ({ name: "dirt", count: 64 }));
  expect(await f.run()).not.toContain("能帮我");
  f.w.inventorySummary = [];
  f.w.weather = "rain";
  expect(await f.run()).not.toContain("能帮我");
  expect(f.execute).not.toHaveBeenCalled();
});

it("tries a smaller whole stem before asking the owner for any outstanding remainder", async () => {
  const f = setup(128, [...blocks, ...[11, 12].map((x) => ({ x, y: 0, z: 0, block: "oak_log" }))]);
  f.addTree(false);
  const tools = new HouseWoodTools(
    async () => true,
    () => true,
    () => {},
  );
  vi.spyOn(tools, "ready", "get").mockReturnValue(true);
  vi.spyOn(tools, "remaining", "get").mockReturnValue(59);
  const reply = await f.run(tools);
  expect(f.confirm).toHaveBeenCalledTimes(1);
  expect(reply).toContain("已取消");
  expect(reply).not.toContain("能帮我");
  expect(f.execute).not.toHaveBeenCalled();
});

it("accounts for space left in an existing oak stack when no planks are needed", async () => {
  const f = setup(
    128,
    blocks.slice(0, 5).map((b) => ({ ...b, block: "oak_log" })),
  );
  f.w.inventorySummary = Array.from({ length: 35 }, () => ({ name: "dirt", count: 64 }));
  f.w.inventorySummary.push({ name: "minecraft:oak_log", count: 2 });
  const reply = await f.run();
  expect(reply).toContain("能帮我");
  expect(reply).toContain("还差 3 根橡木原木");
  const withPlanks = setup();
  withPlanks.w.inventorySummary = f.w.inventorySummary;
  expect(await withPlanks.run()).toContain("整理背包");
});

function allowTree(f: ReturnType<typeof setup>, x: number, extra = 0) {
  const initial = f.w.inventorySummary[0]?.count ?? 0;
  f.addTree(false, x);
  const trunk = Array.from({ length: 5 }, (_, i) => ({
    name: "oak_log",
    position: { x, y: 65 + i, z: 110 },
    properties: { axis: "y" },
  }));
  f.minecraft.findBlocksResult = { blocks: trunk, truncated: false };
  Object.assign(f.minecraft, { canSeeTarget: () => true });
  f.confirm.mockResolvedValueOnce("allowed");
  vi.spyOn(f.minecraft, "digBlock").mockImplementation(async (p) => {
    f.removed.add(p.y);
    f.w.inventorySummary = [{ name: "oak_log", count: initial + f.removed.size + extra }];
  });
}

it.each([0, 1])(
  "rechecks the next tree after a help request and protects %i extra logs",
  async (extra) => {
    const f = setup(
      128,
      blocks.map((b) => ({ ...b, block: "oak_log" })),
    );
    const tools = new HouseWoodTools(
      async () => true,
      () => true,
      () => {},
    );
    expect(await f.run(tools)).toContain("能帮我");
    allowTree(f, 99, extra);
    const first = await f.run(tools);
    expect(f.removed.size, first).toBe(5);
    expect(first).not.toContain("能帮我");
    // A new owner request starts a new segment under the same limits.
    f.nextSegment();
    f.addTree(false, 101);
    const next = await f.run(tools);
    expect(next).not.toContain("能帮我");
    if (extra) {
      expect(next).toContain("还差 5 根");
      expect(f.confirm).toHaveBeenCalledTimes(1);
    } else {
      expect(next).toContain("已取消");
      expect(f.confirm).toHaveBeenCalledTimes(2);
    }
    expect(f.w.inventorySummary).toEqual([{ name: "oak_log", count: 5 + extra }]);
  },
  15000,
);

it.each([0, 1])(
  "keeps gathering after tool conversion unless %i unaccounted logs arrive",
  async (extra) => {
    const f = setup(
      128,
      Array.from({ length: 21 }, (_, x) => ({ x, y: 0, z: 0, block: "oak_log" })),
    );
    const tools = new HouseWoodTools(
      async () => true,
      () => true,
      () => {},
    );
    const shelter = new HouseShelter(
      async () => true,
      () => true,
      () => {},
    );
    vi.spyOn(shelter, "authorize").mockResolvedValue(true);
    let ready = false;
    vi.spyOn(tools, "ready", "get").mockImplementation(() => ready);
    vi.spyOn(tools, "remaining", "get").mockReturnValue(59);
    vi.spyOn(tools, "prepare").mockImplementation(async () => {
      // The workbench consumes eight logs, leaving one plank after the doors.
      f.w.inventorySummary = [
        { name: "oak_log", count: 2 + extra },
        { name: "oak_planks", count: 1 },
      ];
      ready = true;
    });
    expect(await f.run(tools, shelter)).toContain("能帮我");
    for (const x of [99, 101]) {
      f.nextSegment();
      allowTree(f, x);
      const reply = await f.run(tools, shelter);
      expect(f.removed.size, reply).toBe(5);
      expect(reply).not.toContain("能帮我");
    }
    expect(ready).toBe(true);
    f.nextSegment();
    f.addTree(false, 99);
    const next = await f.run(tools, shelter);
    expect(next).not.toContain("能帮我");
    if (extra) {
      expect(next).toContain("还差 18 根");
      expect(f.confirm).toHaveBeenCalledTimes(2);
    } else {
      expect(next).toContain("已取消");
      expect(f.confirm).toHaveBeenCalledTimes(3);
    }
  },
  15000,
);

it("reserves a partial delivery even if crafting previously increased the deficit", async () => {
  const f = setup(
    128,
    Array.from({ length: 21 }, (_, x) => ({ x, y: 0, z: 0, block: "oak_log" })),
  );
  const tools = new HouseWoodTools(
    async () => true,
    () => true,
    () => {},
  );
  const shelter = new HouseShelter(
    async () => true,
    () => true,
    () => {},
  );
  f.w.inventorySummary = [{ name: "oak_log", count: 7 }];
  expect(await f.run(tools, shelter)).toContain("还差 14 根");
  let ready = false;
  vi.spyOn(tools, "ready", "get").mockImplementation(() => ready);
  vi.spyOn(tools, "remaining", "get").mockReturnValue(59);
  vi.spyOn(shelter, "authorize").mockResolvedValue(true);
  vi.spyOn(tools, "prepare").mockImplementation(async () => {
    f.w.inventorySummary = [
      { name: "oak_log", count: 4 },
      { name: "oak_planks", count: 1 },
    ];
    ready = true;
  });
  const build = vi.spyOn(shelter, "build");
  f.nextSegment();
  allowTree(f, 99);
  await f.run(tools, shelter);
  expect(ready).toBe(true);
  f.nextSegment();
  f.w.inventorySummary[0]!.count += 2;
  const reply = await f.run(tools, shelter);
  expect(reply).toContain("还差 15 根");
  expect(reply).not.toContain("能帮我");
  expect(build).not.toHaveBeenCalled();
  expect(f.w.inventorySummary[0]!.count).toBe(6);
}, 15000);

it.each([0, 1])(
  "returns to a started hut before using its boards for the house (%i logs left)",
  async (left) => {
    const f = setup(
      128,
      blocks.map((b, x) => ({ ...b, block: x ? "oak_planks" : "oak_log" })),
    );
    const tools = new HouseWoodTools(
      async () => true,
      () => true,
      () => {},
    );
    const shelter = new HouseShelter(
      async () => true,
      () => true,
      () => {},
    );
    vi.spyOn(tools, "ready", "get").mockReturnValue(true);
    vi.spyOn(tools, "remaining", "get").mockReturnValue(59);
    expect(await f.run(tools, shelter)).toContain("能帮我");
    // A later segment can stop with 15 of the original 25 boards after ten placements.
    vi.spyOn(shelter, "started", "get").mockReturnValue(true);
    f.nextSegment();
    f.w.inventorySummary = [
      ...(left ? [{ name: "oak_log", count: left }] : []),
      { name: "oak_planks", count: 15 },
      { name: "oak_door", count: 3 },
    ];
    const reply = await f.run(tools, shelter);
    // No center was granted on this test port. The real hut must check its
    // own permission instead of yielding the stock to the main drawing.
    expect(reply).toContain("临时屋的授权失效");
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.w.inventorySummary.find((i) => i.name === "oak_planks")?.count).toBe(15);
  },
);

it("does not spend a partial delivery on axes before the next delivery", async () => {
  const f = setup(
    128,
    blocks.map((b) => ({ ...b, block: "oak_log" })),
  );
  const tools = new HouseWoodTools(
    async () => true,
    () => true,
    () => {},
  );
  expect(await f.run(tools)).toContain("还差 11 根橡木原木");
  f.w.inventorySummary.push({ name: "oak_log", count: 8 });
  const partial = await f.run(tools);
  expect(partial).toContain("还差 3 根橡木原木");
  expect(partial).not.toContain("能帮我");
  f.w.inventorySummary.push({ name: "oak_log", count: 3 });
  expect(await f.run(tools)).toBeUndefined();
  expect(f.execute).not.toHaveBeenCalled();
});

it("rechecks the environment after a search", async () => {
  const f = setup();
  const observe = vi.spyOn(f.minecraft, "snapshot");
  f.approved.mockImplementation(async () => {
    f.w.nearbyHostiles = [{ entityId: 2, kind: "zombie", position: f.w.botPosition }];
    return true;
  });
  const reply = await f.run();
  expect(observe).toHaveBeenCalled();
  expect(reply).not.toContain("能帮我");
  expect(f.execute).not.toHaveBeenCalled();
});

it("asks once per reviewed drawing and recomputes the full 700-block house on resume", async () => {
  const f = setup();
  const studio = new HouseStudio(
    async () => {},
    async () => ({ online: false, references: [], ideas: {} }),
  );
  const propose = () =>
    studio.propose(
      { style: "starter", width: 15, depth: 16, height: 12 },
      false,
      f.w.ownerPosition,
      ({ y }) => ({ name: y < 65 ? "dirt" : "air", clear: y >= 65, ground: y < 65, sky: 15 }),
      () => true,
      true,
      f.w.worldSpawn,
      undefined,
      undefined,
      () => true,
    );
  const approval = {
    confirm: f.confirm,
    stillApproved: f.approved,
    askWorkshop: vi.fn(async () => false),
  };
  await propose();
  expect(studio.authorize(false)).toBe(1);
  const first = await studio.run(f.ctx, 1, approval);
  expect(first.status).toBe("stopped");
  expect(first.reply).toContain("还差 250 根橡木原木");
  expect(first.reply).toContain("能帮我");
  expect(studio.authorize(true)).toBe(1);
  expect((await studio.run(f.ctx, 1, approval)).reply).not.toContain("能帮我");
  f.w.inventorySummary.push({ name: "oak_log", count: 64 });
  expect((await studio.run(f.ctx, 1, approval)).reply).toContain("还差 186 根橡木原木");
  f.w.inventorySummary.push(
    { name: "oak_log", count: 64 },
    { name: "oak_log", count: 64 },
    { name: "oak_log", count: 36 },
    { name: "oak_planks", count: 2 },
  );
  expect((await studio.run(f.ctx, 1, approval)).reply).toContain("还差 21 根橡木原木");
  expect(approval.askWorkshop).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
  await studio.reset();
  f.w.inventorySummary = [];
  await propose();
  const next = studio.authorize(false);
  if (typeof next !== "number") throw new Error(next);
  expect((await studio.run(f.ctx, next, approval)).reply).toContain("能帮我");
}, 15000);

const filler = (count: number) =>
  Array.from({ length: count }, () => ({ name: "dirt", count: 64 }));

it("reports the remaining bill and actual progress on the same drawing during resupply", async () => {
  const f = setup();
  const views: HouseDraft[] = [];
  const studio = new HouseStudio(async (v) => {
    if (v) views.push(v);
  });
  const terrain = ({ y }: Vec3) => ({
    name: y < 65 ? "dirt" : "air",
    clear: y >= 65,
    ground: y < 65,
    sky: 15,
  });
  await studio.propose(
    { style: "starter", width: 7, depth: 7, height: 6 },
    false,
    f.w.ownerPosition,
    terrain,
    () => true,
    true,
    f.w.worldSpawn,
  );
  const draft = views.at(-1)!;
  const origin = { x: 97, y: 65, z: 104 };
  const beam = draft.blocks.find((b) => b.block === "oak_log")!;
  let standing = true;
  Object.assign(f.minecraft, {
    journeyCell: (p: Vec3) =>
      standing &&
      p.x === origin.x + beam.x &&
      p.y === origin.y + beam.y &&
      p.z === origin.z + beam.z
        ? { name: "oak_log", clear: false, ground: true, sky: 15 }
        : terrain(p),
  });
  const approval = { confirm: f.confirm, stillApproved: f.approved };
  expect(studio.authorize(false)).toBe(draft.revision);
  const first = await studio.run(f.ctx, draft.revision, approval);
  expect(first.reply).toContain("还差 31 根橡木原木");
  expect(views.at(-1)?.built).toBe(1);
  expect(studio.show()).toContain("已核实 1/");
  expect(studio.show()).toContain("还差 31 根橡木原木");
  expect(studio.show()).not.toContain("能帮我");
  // Do not charge the same beam twice, or remember it after it is gone.
  f.w.inventorySummary = [{ name: "oak_log", count: 2 }];
  standing = false;
  expect(studio.authorize(true)).toBe(draft.revision);
  const second = await studio.run(f.ctx, draft.revision, approval);
  expect(second.reply).toContain("还差 30 根橡木原木");
  expect(second.reply).not.toContain("能帮我");
  expect(views.at(-1)).toMatchObject({ built: 0, revision: draft.revision });
  expect(studio.show()).toContain("还差 30 根橡木原木");
  expect(f.execute).not.toHaveBeenCalled();
  await studio.reset();
  expect(studio.show()).not.toContain("还差");
});

it("keeps the latest deficit visible if stock vanishes between preparation and placement", async () => {
  const f = setup();
  const studio = new HouseStudio(async () => {});
  await studio.propose(
    { style: "starter", width: 7, depth: 7, height: 6 },
    false,
    f.w.ownerPosition,
    ({ y }) => ({ name: y < 65 ? "dirt" : "air", clear: y >= 65, ground: y < 65, sky: 15 }),
    () => true,
    true,
    f.w.worldSpawn,
  );
  f.w.inventorySummary = [
    { name: "oak_log", count: 9 },
    { name: "oak_planks", count: 64 },
    { name: "oak_planks", count: 26 },
  ];
  Object.assign(f.minecraft, {
    followPositions: () => ({ owner: f.w.ownerPosition!, bot: f.w.botPosition }),
  });
  f.ctx.safetyContextProvider = async () => {
    f.w.inventorySummary = [];
    return { owner: f.w.ownerPosition!, spawn: f.w.worldSpawn! };
  };
  expect(studio.authorize(false)).toBe(1);
  const result = await studio.run(f.ctx, 1, { confirm: f.confirm, stillApproved: f.approved });
  expect(result.reply).toContain("还差 32 根橡木原木");
  expect(studio.show()).toContain("还差 32 根橡木原木");
  expect(f.execute).not.toHaveBeenCalled();
  await studio.reset();
});

it("reserves the camp logs if dusk falls while the crafting message is being sent", async () => {
  const f = setup();
  const tools = new HouseWoodTools(
    async () => true,
    () => true,
    () => {},
  );
  const shelter = new HouseShelter(
    async () => true,
    () => true,
    () => {},
  );
  const night = new HouseNight(shelter, tools, () => true);
  vi.spyOn(tools, "ready", "get").mockReturnValue(true);
  vi.spyOn(shelter, "ready", "get").mockReturnValue(true);
  const survey = vi.spyOn(night, "plan").mockResolvedValue("检查过夜点");
  f.w.timeOfDay = 9199;
  f.w.inventorySummary = [{ name: "oak_log", count: 12 }];
  const reply = await prepareHouseTimber(
    f.ctx,
    site,
    blocks,
    { confirm: f.confirm, stillApproved: f.approved, woodTools: tools, shelter, night },
    async () => {
      f.w.timeOfDay = 9200;
    },
  );
  expect(reply).toBe("检查过夜点");
  expect(survey).toHaveBeenCalledTimes(1);
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.ctx.taskController.budgetSnapshot().toolCalls).toBe(0);
});

it.each(["before", "during"] as const)(
  "preserves a self-supplied drawing when the last slot fills %s craft preparation",
  async (when) => {
    const f = setup();
    const tools = new HouseWoodTools(
      async () => true,
      () => true,
      () => {},
    );
    const full = [...filler(35), { name: "oak_log", count: 5 }];
    f.w.inventorySummary = when === "before" ? full : full.slice(1);
    const safety = vi.fn(async () => {
      f.w.inventorySummary = full;
      return { owner: f.w.ownerPosition!, spawn: f.w.worldSpawn! };
    });
    f.ctx.safetyContextProvider = safety;
    expect(await f.run(tools)).toContain("整理背包");
    expect(safety).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
    expect(tools.active).toBe(true);
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.ctx.taskController.budgetSnapshot().toolCalls).toBe(0);
    f.w.inventorySummary = [
      { name: "oak_log", count: 3 },
      { name: "oak_planks", count: 8 },
    ];
    expect(await f.run(tools)).toBeUndefined();
  },
);

it("recounts the framing reserve when a log disappears before self-supplied crafting", async () => {
  const f = setup();
  f.w.inventorySummary = [{ name: "oak_log", count: 5 }];
  f.ctx.safetyContextProvider = async () => {
    f.w.inventorySummary = [{ name: "oak_log", count: 4 }];
    return { owner: f.w.ownerPosition!, spawn: f.w.worldSpawn! };
  };
  const message = await f.run();
  expect(message).toContain("还差 1 根橡木原木");
  expect(message).toContain("继续建造");
  expect(message).not.toContain("能帮我");
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.ctx.taskController.budgetSnapshot().toolCalls).toBe(0);
});

it("does not dispatch a normal craft after approval is revoked", async () => {
  const f = setup();
  f.w.inventorySummary = [{ name: "oak_log", count: 5 }];
  f.approved.mockResolvedValue(false);
  expect(await f.run()).toContain("停止");
  expect(f.execute).not.toHaveBeenCalled();
});

it("checks room for all the planks before asking for a full house delivery", async () => {
  const drawing = Array.from({ length: 700 }, (_, i) => ({
    x: i % 15,
    y: Math.floor(i / 240),
    z: Math.floor(i / 15) % 16,
    block: i < 99 ? "oak_log" : "oak_planks",
  }));
  const f = setup(128, drawing);
  for (const used of [32, 31, 25]) {
    f.w.inventorySummary = filler(used);
    const reply = await f.run();
    expect(reply).toContain("整理背包");
    expect(reply).not.toContain("能帮我");
  }
  // Four stacks come in. Two are consumed in time to free output slots.
  f.w.inventorySummary = filler(24);
  expect(await f.run()).toContain("能帮我");
  expect(f.execute).not.toHaveBeenCalled();
}, 15000);

it("keeps the drawing resumable if unexpected pickups fill the last output slot", async () => {
  const f = setup();
  expect(await f.run()).toContain("能帮我");
  f.w.inventorySummary = [...filler(35), { name: "oak_log", count: 5 }];
  const tools = new HouseWoodTools(
    async () => true,
    () => true,
    () => {},
  );
  expect(await f.run(tools)).toContain("整理背包");
  expect(tools.active).toBe(true);
  expect(f.execute).not.toHaveBeenCalled();
  f.w.inventorySummary = [
    { name: "oak_log", count: 3 },
    { name: "oak_planks", count: 8 },
  ];
  expect(await f.run(tools)).toBeUndefined();
});

it("counts complete four-plank outputs, including space in existing stacks", async () => {
  const f = setup(
    128,
    Array.from({ length: 68 }, (_, x) => ({
      x,
      y: 0,
      z: 0,
      block: x < 3 ? "oak_log" : "oak_planks",
    })),
  );
  f.w.inventorySummary = [
    ...filler(34),
    { name: "oak_log", count: 2 },
    { name: "minecraft:oak_planks", count: 61 },
  ];
  expect(await f.run()).toContain("整理背包");
  // A 60-plank stack can take exactly one four-plank recipe.
  const ok = setup(
    128,
    Array.from({ length: 67 }, (_, x) => ({
      x,
      y: 0,
      z: 0,
      block: x < 3 ? "oak_log" : "oak_planks",
    })),
  );
  ok.w.inventorySummary = [
    ...filler(34),
    { name: "oak_log", count: 2 },
    { name: "minecraft:oak_planks", count: 60 },
  ];
  expect(await ok.run()).toContain("能帮我");
});

it("rechecks the handoff after the last log arrives and before releasing a ready build", async () => {
  const f = setup();
  expect(await f.run()).toContain("能帮我");
  f.w.inventorySummary = [{ name: "oak_log", count: 5 }];
  f.w.weather = "thunder";
  expect(await f.run()).toContain("晴");
  f.w.weather = "clear";
  f.w.timeOfDay = 9200;
  expect(await f.run()).toContain("白天");
  f.w.timeOfDay = 800;
  f.w.inventorySummary = [
    { name: "oak_log", count: 3 },
    { name: "oak_planks", count: 8 },
  ];
  f.w.nearbyHostiles = [{ entityId: 7, kind: "zombie", position: { ...f.w.botPosition, x: 121 } }];
  expect(await f.run()).toContain("敌对生物");
  f.w.nearbyHostiles = [];
  f.approved.mockResolvedValue(false);
  expect(await f.run()).toContain("停止");
  f.approved.mockResolvedValue(true);
  expect(await f.run()).toBeUndefined();
  expect(f.execute).not.toHaveBeenCalled();
});

it("checks again just before crafting after the progress notification", async () => {
  const f = setup();
  expect(await f.run()).toContain("能帮我");
  f.w.inventorySummary = [{ name: "oak_log", count: 5 }];
  f.ctx.safetyContextProvider = async () => {
    f.w.weather = "rain";
    return { owner: f.w.ownerPosition!, spawn: f.w.worldSpawn! };
  };
  expect(await f.run()).toContain("晴");
  expect(f.execute).not.toHaveBeenCalled();
});
