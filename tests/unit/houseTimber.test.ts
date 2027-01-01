import { expect, it, vi } from "vitest";
import type { Vec3 } from "../../src/domain/types.js";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { LoggingConsent } from "../../src/companion/loggingConsent.js";
import { HouseNight } from "../../src/companion/houseNight.js";
import { HouseShelter } from "../../src/companion/houseShelter.js";
import * as felling from "../../src/companion/ownerLogging.js";
import { HouseWoodTools } from "../../src/companion/houseWoodTools.js";
import { nearbyTimber, runOwnerLogging } from "../../src/companion/ownerLogging.js";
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
function setup(logs: number, maxToolCalls = 128, withAxe = false) {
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
    expectedActions: withAxe ? [...timberActions, "equip_item"] : [...timberActions],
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
  return { run, w, craft, minecraft, controller, tasks, budget, executor, task };
}

it.each([
  ["minecraft:sand", "有沙子挡住了"],
  ["custom:private", "有其他方块挡住了"],
  [undefined, "暂时看不清或有危险"],
] as const)("reports the first obstruction without acting on %s", async (name, reason) => {
  const f = setup(228);
  const execute = vi.spyOn(f.executor, "execute");
  let reads = 0;
  Object.assign(f.minecraft, {
    journeyCell: () => {
      const block = ++reads === 1 ? name : "dirt";
      return block && { name: block, clear: false, ground: true, sky: 15 };
    },
  });
  const reply = await f.run();
  expect(reply).toContain(reason);
  expect(reply).not.toContain("private");
  expect(reads).toBe(blocks.length);
  expect(execute).not.toHaveBeenCalled();
  expect(f.craft).not.toHaveBeenCalled();
  reads = 0;
  expect(await f.run()).toContain(reason);
  expect(reads).toBe(blocks.length);
  expect(execute).not.toHaveBeenCalled();
});

it.each([
  ["first only", 86, 112, 0, "我周围"],
  ["second only", 86.03, 112, 0, "我周围"],
  ["owner only", 85, 150, 168, "你周围"],
  ["outside both", 85.99, 150, 168.01, ""],
  ["room left", 86, 112, 0, "我周围"],
  ["no pickup", 86, 112, 0, "我周围"],
  ["stocked", 86, 112, 0, "我周围"],
] as const)("checks harvest settlement at %s", async (mode, z, ownerZ, otherZ, reason) => {
  const f = setup(mode === "stocked" ? 27 : 2, mode === "room left" ? 128 : 74);
  f.w.ownerPosition = { ...site, z: ownerZ };
  f.w.nearbyHostiles = [];
  const execute = vi.spyOn(f.executor, "execute");
  const log = vi.spyOn(felling, "runOwnerLogging").mockImplementation(async () => {
    if (log.mock.calls.length > 1) throw Error("unexpected second tree");
    const lease = f.budget.begin(f.task.lease, { allowedActions: ["dig_block"] });
    expect(f.budget.consume("dig_block", lease).ok).toBe(true);
    f.budget.end();
    if (mode !== "no pickup") f.w.inventorySummary[0]!.count += 5;
    const first = structuredClone(f.w);
    const threats = [z, otherZ].map((at, i) => ({
      entityId: i + 1,
      kind: "creeper",
      position: { ...site, z: at },
    }));
    if (mode !== "second only") first.nearbyHostiles = threats;
    if (mode !== "first only") f.w.nearbyHostiles = threats;
    vi.spyOn(f.minecraft, "snapshot").mockResolvedValueOnce(first);
    return { status: "completed" as const, reply: "已采集" };
  });
  try {
    const reply = await f.run();
    if (mode === "stocked") expect(reply).toContain("背包现有 32 根");
    else if (mode === "no pickup") expect(reply).toMatch(/没有核实新增原木.*背包现有 2 根/);
    else expect(reply).toContain("背包现有 7 根橡木原木，还需采集 25 根。");
    expect(reply?.includes("本段备料额度已用完")).toBe(mode !== "room left" && mode !== "stocked");
    if (reason) {
      expect(reply).toContain(reason);
      expect(reply).toMatch(/敌对生物.*已暂停备料/);
      expect(reply).not.toMatch(/继续建造|接着备料/);
    } else expect(reply).toContain("说“继续建造”可接着备料");
    expect(log).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    expect(f.tasks.budgetSnapshot().toolCalls).toBe(1);
    expect(f.budget.snapshot().active).toBe(false);
  } finally {
    log.mockRestore();
  }
});

async function finalTimber(withPair: boolean, uses = 59) {
  const f = setup(22, 128, true);
  f.w.botPosition = { x: 100.5, y: 65, z: 110.5 };
  f.w.nearbyHostiles = [];
  // Equidistant stems in scan order. The first crown fails live inspection.
  const height = ({ x, z }: Vec3) => {
    if (x === 99 && z === 110) return 6;
    if (x === 100 && z === 109) return 4;
    if (withPair && ((x === 100 && z === 111) || (x === 101 && z === 110))) return 5;
    return 0;
  };
  const cell = (p: Vec3) => {
    if (p.y < 65) return "dirt";
    const h = height(p);
    if (!h || p.y > 65 + h) return "air";
    return p.y === 65 + h ? "oak_leaves" : "oak_log";
  };
  Object.assign(f.minecraft, {
    journeyCell: (p: Vec3) => ({
      name: cell(p),
      clear: cell(p) === "air",
      ground: p.y < 65,
      sky: 15,
    }),
    woodenAxeUses: () => ({ remaining: uses }),
  });
  const inspect = vi.spyOn(f.minecraft, "inspectBlock").mockImplementation(async (position) => ({
    position,
    name: cell(position),
    properties: { persistent: height(position) === 6, distance: 1, axis: "y" },
  }));
  const woodTools = new HouseWoodTools(
    async () => true,
    () => true,
    () => {},
  );
  vi.spyOn(woodTools, "ready", "get").mockReturnValue(true);
  vi.spyOn(woodTools, "remaining", "get").mockReturnValue(uses);
  const asked: number[] = [];
  const result = await runOwnerLogging(
    "砍一棵橡树",
    {
      minecraft: f.minecraft,
      taskController: f.tasks,
      taskLease: f.task.lease,
      budget: f.budget,
      executor: f.executor,
      ownerUsername: "Owner",
      worldGeneration: 1,
      signal: f.controller.signal,
      isCurrent: () => true,
      safetyContextProvider: async () => ({ owner: f.w.ownerPosition!, spawn: f.w.worldSpawn! }),
      timberSite: { ...site, width: 7, depth: 7, radius: 32 },
      timberGoal: 10,
      woodTools,
    },
    async (logs) => {
      asked.push(logs.length);
      return "denied";
    },
  );
  expect(inspect).toHaveBeenCalledWith({ x: 99, y: 71, z: 110 });
  expect(result.status).toBe("stopped");
  if (withPair && uses < 5) expect(result.reply).toContain("木斧耐久不足");
  if (!withPair) {
    expect(result.reply).toContain("还缺 10 根橡木原木");
    expect(result.reply).toContain("整棵");
  }
  expect(f.minecraft.calls.some((c) => c.method === "digBlock")).toBe(false);
  return asked;
}

it("requires the whole selected stem before consent without reserving an extra tree", async () => {
  expect(await finalTimber(true, 4)).toEqual([]);
  expect(await finalTimber(true, 5)).toEqual([5]);
});

it("reserves only uncut logs when clearing a support leaf or a whole column", () => {
  const need = felling.timberUsesNeeded;
  expect(need(5, 10, 0, 2)).toBe(12);
  // Five cut, four picked up. The fifth is on the leaves, not on the tree.
  expect(need(5, 10, 5, 1)).toBe(6);
  expect(need(5, 10, 5, 2)).toBe(7);
  expect(need(5, 5, 5, 1)).toBe(1);
  expect(need(5, undefined, 0, 1)).toBe(6);
  expect(need(5, undefined, 5, 2)).toBe(2);
});

it("prefers 5+5 when the six-log stem of 6+4 fails inspection", async () => {
  expect(await finalTimber(true)).toEqual([5]);
});

it("stops before asking for four logs when the only matching six fails inspection", async () => {
  expect(await finalTimber(false)).toEqual([]);
});

it.each([
  { radius: 32, offset: 12, tree: 76, inner: -1 },
  { radius: 80, offset: 45, tree: 60, inner: 56 },
])(
  "checks the far side of a $radius-block site before declaring it exhausted",
  ({ radius, offset, tree, inner }) => {
    const found = nearbyTimber(
      ({ x, y, z }) => {
        if (y === 64) return { name: "dirt" };
        if (z !== 100 || ![tree, 100 + radius, 100 + offset].includes(x)) return { name: "air" };
        return { name: y < 70 ? "oak_log" : y === 70 ? "oak_leaves" : "air" };
      },
      { ...site, x: 100 + offset },
      site,
      radius,
      inner,
      radius,
    );
    expect(found.map(({ root }) => root.x)).toEqual(radius === 32 ? [112, 76] : [60]);
  },
);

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
it("reports available oak separately from the amount still needed after a craft", async () => {
  const f = setup(2, 32);
  f.w.inventorySummary[1]!.count = 4;
  const reply = await f.run();
  expect(reply).toContain("背包现有 2 根橡木原木，还需采集 29 根。");
  expect(reply).not.toContain("已收集");
  expect(f.tasks.budgetSnapshot().toolCalls).toBe(0);
  expect(f.craft).not.toHaveBeenCalled();
});
it("stops instead of recrafting when the server hasn't acknowledged the first craft", async () => {
  const f = setup(32);
  f.craft.mockResolvedValueOnce();
  expect(await f.run()).toContain("数量不符");
  expect(f.craft).toHaveBeenCalledTimes(1);
});

it.each([
  ["dusk", 9199, 9200, 27, "夜间选址", false],
  ["no site", 9199, 9200, 27, "附近没找到", false],
  ["cancelled", 9199, 9250, 27, "备料任务已停止", false],
  ["day", 9000, 9199, 27, undefined, true],
  ["blocked", 9199, 9490, 27, "被占用", false],
  ["stocked without workshop", 9410, 9410, 32, undefined, true],
  ["stocked after logging", 9410, 9410, 32, "夜间选址", false],
  ["late pickup", 9199, 9210, 27, "夜间选址", false],
  ["search supplied", 9199, 9210, 27, "夜间选址", false],
  ["search short", 9199, 9210, 27, "夜间选址", false],
  ["search daytime", 9000, 9199, 27, "原木已经够了", false],
  ["search threat", 9199, 9210, 27, "敌对生物", false],
  ["search revoked", 9199, 9210, 27, "备料任务已停止", false],
  ["failed", 9199, 9210, 27, "中断采木", false],
  ["no pickup", 9199, 9210, 27, "没有核实", false],
] as const)(
  "rechecks a final harvest before using the beams at %s",
  async (mode, start, end, stock, reason, crafted) => {
    const f = setup(stock, 128, true);
    const { w, controller, minecraft, tasks, budget, executor, task } = f;
    w.timeOfDay = start;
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
    vi.spyOn(shelter, "ready", "get").mockReturnValue(mode !== "stocked without workshop");
    const plan = vi.spyOn(night, "plan").mockImplementation(async (_ctx, world, _site, gap) => {
      if (world.timeOfDay < 9200) return;
      expect(gap).toBe(mode === "search short" ? 3 : 0);
      if (mode === "no site") return;
      if (mode === "cancelled") controller.abort();
      return "夜间选址";
    });
    const log = vi.spyOn(felling, "runOwnerLogging").mockImplementation(async () => {
      w.timeOfDay = end;
      if (mode.startsWith("search ")) {
        w.inventorySummary[0]!.count += mode === "search short" ? 2 : 5;
        if (mode === "search threat") w.nearbyHostiles[0]!.position = w.botPosition;
        return { status: "stopped" as const, timberExhausted: true as const, reply: "未找到树" };
      }
      if (mode !== "no pickup") w.inventorySummary[0]!.count += 5;
      if (mode === "late pickup") {
        const first = structuredClone(w);
        vi.spyOn(minecraft, "snapshot").mockImplementationOnce(async () => {
          w.inventorySummary[0]!.count++;
          return first;
        });
      }
      if (mode === "blocked") {
        const orig = (minecraft as unknown as { journeyCell: (p: Vec3) => unknown }).journeyCell;
        Object.assign(minecraft, {
          journeyCell: (p: Vec3) =>
            p.y === 65 ? { name: "stone", ground: true, clear: false, sky: 15 } : orig(p),
        });
      }
      return mode === "failed"
        ? { status: "stopped" as const, reply: "中断采木" }
        : { status: "completed" as const, reply: "已采齐" };
    });
    try {
      const prepare = () =>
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
          {
            night,
            shelter,
            woodTools: kit,
            confirm: async () => "denied",
            stillApproved: async () => mode !== "search revoked" || w.timeOfDay === start,
          },
          async () => {},
        );
      const result = await prepare();
      if (reason) expect(result).toContain(reason);
      else expect(result).toBeUndefined();
      expect(f.craft.mock.calls.length > 0).toBe(crafted);
      expect(plan.mock.calls.filter((c) => c[3] === 0)).toHaveLength(
        [
          "dusk",
          "no site",
          "cancelled",
          "stocked after logging",
          "late pickup",
          "search supplied",
        ].includes(mode)
          ? 1
          : 0,
      );
      if (mode.startsWith("search ")) {
        expect(plan.mock.calls.filter((c) => c[3] === 3)).toHaveLength(
          mode === "search short" ? 1 : 0,
        );
        expect(f.tasks.budgetSnapshot().toolCalls).toBe(0);
      }
      if (mode === "no site") {
        w.timeOfDay = 9600;
        expect(await prepare()).toContain("附近没找到");
        expect(f.craft).not.toHaveBeenCalled();
        w.timeOfDay = 1200;
        expect(await prepare()).toBeUndefined();
        expect(f.craft).toHaveBeenCalledTimes(2);
      }
      expect(log).toHaveBeenCalledTimes(stock === 32 ? 0 : 1);
      if (stock !== 32) {
        const used = log.mock.calls[0]![1];
        expect(used.woodTools).toBe(kit);
        expect(used.timberGoal).toBe(32 - stock);
      }
    } finally {
      log.mockRestore();
      tasks.stop("completed");
    }
  },
);

it("never asks again on a terminal nine-log failure without a recovery checkpoint", async () => {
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
  const run = vi.fn();
  const ask = vi.fn(async () => true);
  const failed = "掩体回收已暂停，南柱上层有 1 根原木落在柱旁。";
  // Inject only the post-stop state. No server, movement or grant is exercised.
  const camp = { c: site, remaining: 9, pickupRequired: false, sealedRecord: false, run };
  Object.assign(night, { pending: { phase: "recover", camp }, failed });
  expect(night.awaitingDawn).toBe(false);
  expect(night.invalidSeal).toBe(false);
  const ctx = {} as Parameters<HouseNight["execute"]>[0];
  expect(await night.execute(ctx, site, ask)).toBe(failed);
  expect(ask).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

// Exercise only progress reporting. No chat, pathing or live world is used.
it.each([
  "table",
  "shelter",
  "walked after shelter",
  "unfinished",
  "stale",
  "already ready",
  "hazard",
  "mixed",
  "deny",
  "timeout",
  "two prompts",
  "auto",
] as const)("reports only workshop transitions verified on this call: %s", async (mode) => {
  const f = setup(mode === "table" ? 10 : 8, 128, true);
  const { minecraft, tasks, budget, executor, controller, task, w } = f;
  w.nearbyHostiles = [];
  const kit = new HouseWoodTools(
    async () => false,
    () => !controller.signal.aborted,
    () => {},
  );
  const shelter = new HouseShelter(
    async () => false,
    () => true,
    () => {},
  );
  let toolsReady = mode !== "table";
  let hutReady = mode === "already ready";
  vi.spyOn(kit, "ready", "get").mockImplementation(() => toolsReady);
  vi.spyOn(shelter, "ready", "get").mockImplementation(() => hutReady);
  vi.spyOn(shelter, "authorize").mockResolvedValue(true);
  const snapshot = tasks.budgetSnapshot.bind(tasks);
  vi.spyOn(tasks, "budgetSnapshot").mockImplementation(() => {
    const actual = snapshot();
    return mode === "table" && toolsReady ? { ...actual, toolCalls: 100 } : actual;
  });
  const craft = vi.spyOn(kit, "prepare").mockImplementation(async () => {
    w.inventorySummary[0]!.count -= 8;
    w.inventorySummary[1]!.count = 1;
    toolsReady = true;
    return undefined;
  });
  const build = vi.spyOn(shelter, "build").mockImplementation(async () => {
    if (mode === "unfinished") return "本段已放好 20/24 件。";
    w.inventorySummary[0]!.count -= 6;
    hutReady = true;
    if (mode === "stale") controller.abort();
    return undefined;
  });
  const chat: string[] = [];
  const notes: string[] = [];
  let beforeSearch: string | undefined;
  const consent = new LoggingConsent();
  const confirm = vi.fn(
    async (targets: readonly { position: Vec3; blockName: string }[], take?: () => string) => {
      if (mode === "auto") return "allowed" as const;
      if (mode === "timeout") {
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
        });
      }
      const pending = consent.ask(
        { beginBreakPreview: () => ({ refresh: () => true, clear: () => {} }) },
        targets,
        controller.signal,
        () => true,
        async (line) => {
          chat.push((take?.() ?? "") + line);
        },
      );
      await Promise.resolve();
      if (mode === "timeout") {
        try {
          expect(chat[0]).toMatch(/^临时屋已搭好，木门已关好。要我砍掉/);
          await vi.advanceTimersByTimeAsync(45_001);
          expect(await pending).toBe("timeout");
          expect(consent.answer("砍吧")).toBe(false);
        } finally {
          vi.useRealTimers();
        }
      } else {
        expect(consent.answer(mode === "deny" ? "不是这棵" : "砍吧")).toBe(true);
      }
      return pending;
    },
  );
  const log = vi.spyOn(felling, "runOwnerLogging").mockResolvedValue(
    mode === "hazard"
      ? { status: "stopped", reply: "树旁有敌对生物。" }
      : mode === "mixed"
        ? {
            status: "stopped",
            reply: "本段剩余移动额度不足。",
            approachLimitedWithHazard: true,
          }
        : { status: "stopped", reply: "本段剩余移动额度不足。", approachLimited: true },
  );
  const walked = mode === "walked after shelter";
  if (walked)
    log.mockResolvedValue({
      status: "stopped",
      reply: "本段已沿安全路线走向橡树，还没有动树。说“继续建造”可复查地形和树木后接着备料。",
      approachStaged: true,
    } as const);
  const manual = mode === "deny" || mode === "timeout" || mode === "two prompts";
  const asking = manual || mode === "auto";
  if (asking) {
    log.mockImplementation(async (_text, _ctx, ask) => {
      beforeSearch = notes.at(-1);
      const targets = [{ position: site, blockName: "oak_log" }];
      const decision = await ask(targets);
      if (decision === "denied") return { status: "stopped", reply: "已取消。" } as const;
      if (decision === "timeout")
        return { status: "stopped", reply: "等了 45 秒还没有确认，已取消。" } as const;
      if (mode === "two prompts") await ask(targets);
      return { status: "stopped", reply: "本段剩余移动额度不足。", approachLimited: true } as const;
    });
  }
  try {
    const result = await prepareHouseTimber(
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
      { woodTools: kit, shelter, confirm, stillApproved: async () => true },
      async (message) => {
        notes.push(message);
      },
    );
    const completed = "临时屋已搭好，木门已关好。";
    if (asking) {
      expect(beforeSearch).toContain(completed);
      expect(beforeSearch).toContain("背包现有 2 根");
      expect(beforeSearch).toContain("正在找附近的天然橡树");
    }
    if (["unfinished", "table", "stale", "already ready"].includes(mode))
      expect(notes.join("")).not.toContain(completed);
    expect(result?.includes("已收回临时工作台")).toBe(mode === "table");
    expect(result?.includes("临时屋已搭好")).toBe(
      walked || mode === "shelter" || mode === "mixed" || mode === "auto",
    );
    if (walked) {
      expect(result).toMatch(/^临时屋已搭好，木门已关好。.*还没有动树.*背包现有 2 根/);
      expect(result?.match(/继续建造/g)).toHaveLength(1);
      expect(confirm).not.toHaveBeenCalled();
    }
    if (mode === "mixed") {
      expect(result).toMatch(/^临时屋已搭好，木门已关好。本段剩余移动额度不足。 背包现有 2 根/);
      expect(result).not.toContain("继续建造");
    }
    expect(craft).toHaveBeenCalledTimes(Number(mode === "table"));
    expect(build).toHaveBeenCalledTimes(Number(!["table", "already ready"].includes(mode)));
    expect(log).toHaveBeenCalledTimes(
      Number(walked || asking || ["shelter", "already ready", "hazard", "mixed"].includes(mode)),
    );
    if (mode === "table") expect(result).toMatch(/5 把木斧.*背包现有 2 根.*继续建造/);
    if (mode === "shelter") expect(result).toMatch(/木门.*移动额度不足.*背包现有 2 根.*继续建造/);
    if (mode === "already ready") expect(result).toMatch(/移动额度不足.*继续建造/);
    if (mode === "unfinished") expect(result).toBe("本段已放好 20/24 件。");
    if (mode === "stale") expect(result).toContain("已停止");
    if (mode === "hazard") {
      expect(result).toContain("敌对生物");
      expect(result).not.toContain("继续建造");
    }
    expect(confirm).toHaveBeenCalledTimes(mode === "two prompts" ? 2 : Number(asking));
    if (manual) {
      const question =
        "要我砍掉这棵橡树的 1 格原木吗？看清紫色标记后，回复“砍吧”或“不是这棵”。45 秒内不回复我就停下。";
      expect(chat).toEqual([
        "临时屋已搭好，木门已关好。" + question,
        ...(mode === "two prompts" ? [question] : []),
      ]);
      if (mode === "deny") expect(result).toContain("已取消");
      if (mode === "timeout") expect(result).toContain("等了 45 秒还没有确认");
    } else expect(chat).toEqual([]);
  } finally {
    log.mockRestore();
  }
});
