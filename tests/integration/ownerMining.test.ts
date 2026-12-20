import { afterEach, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import type { Vec3 } from "../../src/domain/types.js";
import { miningRequest } from "../../src/companion/ownerMining.js";

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));
const request = "递给你一把稿子,陪我一起挖矿吧";
const pos = { x: 42, y: 65, z: 0 };
it.each([
  "他说帮我挖矿",
  "先别挖矿",
  "你想挖矿吗？",
  "挖矿再拆箱子",
  "挖矿\n现在别挖",
  "别动那块铜矿",
  "可以",
  "已经可以开始挖了！",
  "砍吧",
  "我要自己挖铁矿石",
  "有镐就能挖金矿吗",
])("does not treat %s as a new mining request", (text) =>
  expect(miningRequest(text)).toBeUndefined(),
);
it.each([
  ["给你一把铁镐，跟我一起挖矿吧", "any", true],
  ["请去挖一块铜矿石", "copper", true],
  ["帮我挖附近的深层铁矿石", "iron", true],
  ["采集一块红石矿石", "redstone", true],
  ["找找附近的下界金矿石", "nether_gold", false],
  ["瞄准最近的青金石矿", "lapis", false],
  ["锁定附近的矿石", "any", false],
  ["白百合，帮我找一下钻石矿石", "diamond", false],
] as const)("parses %s", (text, kind, dig) =>
  expect(miningRequest(text)).toMatchObject({ kind, dig, deepOnly: text.includes("深层") }),
);
async function setup(readOreRevealTenths?: () => Promise<number>) {
  const h = await createCompanionHarness({
    ...(readOreRevealTenths ? { readOreRevealTenths } : {}),
    compatibilityVerified: true,
    safetyPresetAllows: true,
    farmingPreferenceStatus: "denied",
    requestedTaskLimits: { maxToolCalls: 128 },
  });
  active.push(h);
  await h.start();
  const mc = h.minecraft;
  mc.world.botPosition = { x: 40.5, y: 64, z: 0.5 };
  mc.world.ownerPosition = { x: 39.5, y: 64, z: 0.5 };
  mc.world.inventorySummary = [
    { name: "iron_pickaxe", count: 1 },
    { name: "stone_pickaxe", count: 1 },
  ];
  let name = "copper_ore";
  const target = (p: Vec3) => p.x === pos.x && p.y === pos.y && p.z === pos.z;
  const block = (p: Vec3) => ({
    name: target(p) ? name : p.y < 64 ? "stone" : "air",
    position: { ...p },
    properties: {},
  });
  const preview = vi.fn(() => ({ refresh: () => true, clear: vi.fn() }));
  Object.assign(mc, {
    canSeeTarget: target,
    beginBreakPreview: preview,
    followPositions: () => ({ owner: mc.world.ownerPosition, bot: mc.world.botPosition }),
  });
  vi.spyOn(mc, "findBlocks").mockImplementation(async (q) => ({
    blocks: q.names?.includes(name) ? [block(pos)] : [],
    truncated: false,
  }));
  vi.spyOn(mc, "inspectBlock").mockImplementation(async (p) => block(p));
  const dig = vi.spyOn(mc, "digBlock").mockImplementation(async (p, n) => {
    if (n !== name || !target(p)) throw Error("mismatch");
    name = "air";
    mc.world.inventorySummary.push({ name: "raw_copper", count: 3 });
  });
  const equip = vi.spyOn(mc, "equipItem");
  const look = vi.spyOn(mc, "lookAt");
  const tell = (message: string, username = "TestOwner") => {
    mc.emit({ kind: "chat", message, username });
    h.fireMergeTimers();
  };
  const wait = (pattern: RegExp) =>
    vi.waitFor(() => expect(mc.chatLog.join("|")).toMatch(pattern), {
      timeout: 2500,
      interval: 20,
    });
  return {
    h,
    mc,
    preview,
    dig,
    look,
    equip,
    tell,
    wait,
    replace: () => {
      name = "stone";
    },
  };
}
it("handles the cave conversation using only the current highlighted block", async () => {
  const f = await setup();
  f.tell("跟我走");
  await f.wait(/跟着/);
  f.tell(request);
  await f.wait(/挖吧/);
  expect(f.preview).toHaveBeenCalledWith([{ position: pos, blockName: "copper_ore" }]);
  expect(f.look).toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("挖吧", "Guest");
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("已经可以开始挖了！");
  await f.wait(/3.*粗铜/);
  expect(f.equip).toHaveBeenCalled();
  expect(f.dig).toHaveBeenCalledTimes(1);
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.h.codex.turnsFor("execution")).toHaveLength(0);
});
it.each(["不是这块", "取消", "别挖了", "目标变了", "砍吧", "!stop"])(
  "never breaks after %s",
  async (text) => {
    const f = await setup();
    f.tell(request);
    await f.wait(/挖吧/);
    if (text === "目标变了") f.replace();
    f.tell(text === "目标变了" ? "挖吧" : text);
    await vi.waitFor(() => expect(f.preview.mock.results[0]!.value.clear).toHaveBeenCalled());
    expect(f.dig).not.toHaveBeenCalled();
  },
);
it("looks at the selected ore without asking to dig or moving", async () => {
  const f = await setup();
  f.tell("锁定附近的铜矿石");
  await f.wait(/看向约 2 格外的铜矿/);
  expect(f.mc.chatLog.join("|")).not.toMatch(/42[,，]/);
  expect(f.look).toHaveBeenCalledTimes(1);
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.equip).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
});
it("does not replay approval outside the live mining prompt", async () => {
  const f = await setup();
  f.tell("已经可以开始挖了！");
  await f.wait(/没有.*标记|先.*挖矿/);
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
});
it.each([0, 2])(
  "checks the actual bag delta (%i) without walking after breaking the ore",
  async (count) => {
    const f = await setup();
    let exists = true;
    vi.mocked(f.mc.inspectBlock).mockImplementation(async (p) => ({
      name:
        p.x === 42 && p.z === 0 && p.y === 65
          ? exists
            ? "copper_ore"
            : "air"
          : p.y < 64
            ? "stone"
            : "air",
      position: { ...p },
      properties: {},
    }));
    f.dig.mockImplementation(async () => {
      exists = false;
      if (count) f.mc.world.inventorySummary.push({ name: "raw_copper", count });
    });
    const probe = vi.fn(async (from: Vec3, to: Vec3) => [from, { ...from, x: 41 }, to]);
    Object.assign(f.mc, { probeDryPath: probe });
    const move = vi.spyOn(f.mc, "moveTo");
    const collect = vi.spyOn(f.mc, "collectDropped");
    f.tell(request);
    await f.wait(/挖吧/);
    f.tell("挖吧");
    await f.wait(count ? /2.*粗铜/ : /没在背包里确认/);
    expect(move).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(f.dig).toHaveBeenCalledTimes(1);
  },
);

function wall(f: Awaited<ReturnType<typeof setup>>, n = 30) {
  const blocks = Array.from({ length: n }, (_, i) => ({
    x: 43,
    y: 64 + Math.floor(i / 6),
    z: -2 + (i % 6),
  }));
  const cells = new Set(blocks.map((p) => JSON.stringify(p)));
  const has = (p: Vec3) => cells.has(JSON.stringify(p));
  const block = (p: Vec3) => ({
    name: has(p) ? "iron_ore" : p.y < 64 ? "stone" : "air",
    position: { ...p },
    properties: {},
  });
  f.mc.world.botPosition = { x: 41.25, y: 64, z: 1 };
  Object.assign(f.mc, { canSeeTarget: has });
  vi.mocked(f.mc.findBlocks).mockImplementation(async (q) => ({
    blocks: q.names?.includes("iron_ore") ? blocks.filter(has).map(block) : [],
    truncated: false,
  }));
  vi.mocked(f.mc.inspectBlock).mockImplementation(async (p) => block(p));
  const stack = { name: "raw_iron", count: 0 };
  f.mc.world.inventorySummary.push(stack);
  const dig = async (p: Vec3) => {
    if (!cells.delete(JSON.stringify(p))) throw Error("unapproved or repeated");
    stack.count++;
  };
  f.dig.mockImplementation(dig);
  return { cells, blocks, dig, stack };
}
it.each([
  ["我们去挖矿吧,现在有点缺铁矿石", "iron"],
  ["我们一起去挖矿吧，现在缺点铜矿。", "copper"],
  ["咱们去挖矿吧", "any"],
  ["我有点缺铁，帮我挖矿吧", "iron"],
  ["帮我去挖点矿，我们需要一些钻石", "diamond"],
] as const)("keeps the requested material in a conversational request: %s", (text, kind) => {
  expect(miningRequest(text)).toMatchObject({ kind, continuous: true, dig: true });
});
it.each([
  "我有点缺铁",
  "我缺铁，别去挖矿",
  "去挖矿吧，现在不缺铁",
  "去挖矿吧，缺铁和铜",
  "去挖矿吧，先别挖",
  "去挖铁矿吧，现在缺铜",
  "去挖矿吧，缺铁吗？",
])("does not infer mining permission from %s", (text) => {
  expect(miningRequest(text)).toBeUndefined();
});
it("keeps a mine invitation local, waits through travel talk, and re-equips if the hand changed", async () => {
  const f = await setup(),
    w = wall(f, 3);
  let held = "cooked_mutton";
  Object.assign(f.mc, { currentMainHand: () => held });
  f.equip.mockImplementation(async (item) => {
    held = item;
  });
  f.dig.mockImplementation(async (p) => {
    expect(held).toBe("iron_pickaxe");
    await w.dig(p);
    if (w.stack.count === 1) held = "cooked_mutton";
  });
  f.tell("我们去挖矿吧,现在有点缺铁矿石");
  await f.wait(/3 块.*铁.*挖吧/);
  f.tell("那走吧");
  await f.wait(/还没.*确认|等.*确认|先.*确认/);
  expect(f.preview.mock.results[0]!.value.clear).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
  expect(f.equip).not.toHaveBeenCalled();
  f.tell("挖吧");
  await vi.waitFor(() => expect(f.dig).toHaveBeenCalledTimes(3));
  expect(f.equip).toHaveBeenCalledTimes(2);
  expect(f.dig.mock.calls.every((call: readonly unknown[]) => call[3] === "iron_pickaxe")).toBe(
    true,
  );
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.h.codex.turnsFor("execution")).toHaveLength(0);
  f.tell("停止挖矿");
});
it("never uses a food stack when the SDK reports an unsuccessful equipment change", async () => {
  const f = await setup();
  wall(f, 2);
  Object.assign(f.mc, { currentMainHand: () => "cooked_mutton" });
  f.tell("只挖铁矿");
  await f.wait(/挖吧/);
  f.tell("挖吧");
  await f.wait(/主手|拿稳|拿起合适/);
  expect(f.dig).not.toHaveBeenCalled();
});
it("mines one approved 30-block wall, locks new ore and waits for another owner answer", async () => {
  const f = await setup(),
    w = wall(f);
  f.tell(request);
  await f.wait(/30 块.*挖吧/);
  expect(f.preview).toHaveBeenCalledWith(
    expect.arrayContaining(w.blocks.map((position) => ({ position, blockName: "iron_ore" }))),
  );
  expect(f.dig).not.toHaveBeenCalled();
  f.dig.mockImplementation(async (p) => {
    await w.dig(p);
    if (w.stack.count === 30) {
      const extra = { x: 42, y: 65, z: 0 };
      w.blocks.push(extra);
      w.cells.add(JSON.stringify(extra));
    }
  });
  f.tell("挖吧");
  await vi.waitFor(() => expect(f.preview).toHaveBeenCalledTimes(2), { timeout: 4000 });
  expect(f.dig).toHaveBeenCalledTimes(30);
  expect(w.stack.count).toBe(30);
  expect(f.mc.chatLog.filter((s) => s.includes("挖吧"))).toHaveLength(2);
  f.tell("这批也挖吧");
  await vi.waitFor(() => expect(f.dig).toHaveBeenCalledTimes(31));
  await f.wait(/继续跟/);
  f.tell("停止挖矿");
  await f.wait(/已停止采矿/);
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
});
it("samples the desktop preference once per approval even if it changes during a batch", async () => {
  const read = vi.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(50);
  const f = await setup(read);
  const w = wall(f, 1);
  f.dig.mockImplementation(async (p) => {
    await w.dig(p);
    const extra = { x: 42, y: 65, z: 0 };
    w.blocks.push(extra);
    w.cells.add(JSON.stringify(extra));
  });
  f.tell("只挖铁矿");
  await f.wait(/挖吧/);
  expect(f.preview).toHaveBeenNthCalledWith(1, expect.any(Array), 3);
  expect(read).toHaveBeenCalledTimes(1);
  f.tell("挖吧");
  await vi.waitFor(() => expect(f.preview).toHaveBeenNthCalledWith(2, expect.any(Array), 50), {
    timeout: 3_000,
  });
  f.tell("取消");
  await f.wait(/已取消/);
  expect(read).toHaveBeenCalledTimes(2);
  expect(f.dig).toHaveBeenCalledTimes(1);
});
it("keeps consent mandatory when a damaged display preference is unreadable", async () => {
  const f = await setup(async () => {
    throw new Error("test read failure");
  });
  f.tell("只挖铜矿");
  await f.wait(/挖吧/);
  expect(f.preview).toHaveBeenCalledWith([{ position: pos, blockName: "copper_ore" }]);
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("取消");
  await f.wait(/已取消/);
  expect(f.dig).not.toHaveBeenCalled();
});
it("abandons pending display preference reads if the owner stops the mining task", async () => {
  const deferred = Promise.withResolvers<number>();
  const read = vi.fn(() => deferred.promise);
  const f = await setup(read);
  f.tell("只挖铜矿");
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  f.tell("停止挖矿");
  deferred.resolve(24);
  await f.wait(/已停止采矿/);
  await vi.waitFor(() => expect(f.h.service.isBusyForAutonomy()).toBe(false));
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
});
it("does not use a singular answer for a multi-block question", async () => {
  const f = await setup();
  wall(f, 3);
  f.tell("跟着我一直挖铁矿");
  await f.wait(/3 块/);
  f.tell("就这块");
  await vi.waitFor(() => expect(f.preview.mock.results[0]!.value.clear).toHaveBeenCalled());
  expect(f.dig).not.toHaveBeenCalled();
});
it.each([
  ["只挖铁矿", "iron"],
  ["请帮我只挖钻石矿石", "diamond"],
  ["只采集深层煤矿石", "coal"],
  ["跟着我专门挖红石矿", "redstone"],
  ["仅开采青金石", "lapis"],
  ["挖一块钻石矿石", "diamond"],
  ["挖这块铁矿", "iron"],
  ["只挖下界金矿石", "nether_gold"],
  ["只挖石英矿", "quartz"],
  ["只挖远古残骸", "ancient_debris"],
  ["只挖绿宝石矿", "emerald"],
  ["只挖金矿", "gold"],
])("recognizes explicit ore filters in %s", (text, kind) => {
  expect(miningRequest(text)).toMatchObject({
    kind,
    dig: true,
    deepOnly: text.includes("深层"),
    continuous: !text.includes("块"),
  });
});
it("keeps the iron filter through a second preview, leaving adjacent copper intact", async () => {
  const f = await setup();
  const iron = { x: 41, y: 65, z: 0 },
    second = { x: 41, y: 65, z: 1 };
  const world = new Map([
    [pos, "copper_ore"],
    [iron, "iron_ore"],
  ]);
  const at = (p: Vec3) => [...world.keys()].find((q) => p.x === q.x && p.y === q.y && p.z === q.z);
  const block = (p: Vec3) => ({
    position: { ...p },
    name: world.get(at(p)!) ?? "air",
    properties: {},
  });
  Object.assign(f.mc, { canSeeTarget: (p: Vec3) => !!at(p) });
  vi.mocked(f.mc.inspectBlock).mockImplementation(async (p) => block(p));
  vi.mocked(f.mc.findBlocks).mockImplementation(async () => ({
    blocks: [...world.keys()].map(block),
    truncated: false,
  }));
  f.dig.mockImplementation(async (p) => {
    expect(p).toEqual(iron);
    world.delete(iron);
    world.set(second, "iron_ore");
    f.mc.world.inventorySummary.push({ name: "raw_iron", count: 1 });
  });
  f.tell("只挖铁矿");
  await f.wait(/铁矿石.*挖吧/);
  expect(f.preview).toHaveBeenNthCalledWith(1, [{ position: iron, blockName: "iron_ore" }]);
  f.tell("挖吧");
  await vi.waitFor(
    () =>
      expect(f.preview).toHaveBeenNthCalledWith(2, [{ position: second, blockName: "iron_ore" }]),
    { timeout: 2400 },
  );
  f.tell("取消");
  await f.wait(/已取消/);
  expect(f.dig).toHaveBeenCalledTimes(1);
  expect(world.get(pos)).toBe("copper_ore");
  expect(world.get(second)).toBe("iron_ore");
});
it("can call off a running survey before any ore is found", async () => {
  const f = await setup();
  wall(f, 0);
  f.tell("帮我挖矿");
  await f.wait(/跟着你/);
  f.tell("别挖了");
  await f.wait(/已停止采矿/);
  expect(f.dig).not.toHaveBeenCalled();
});
it.each(["帮我挖一块铁矿石", "帮我一直挖铁矿", "挖附近25块铁矿石"])(
  "records a refused batch as a user cancellation for %s",
  async (text) => {
    const f = await setup();
    wall(f);
    f.tell(text);
    await f.wait(/挖吧/);
    if (text.includes("25")) expect(f.mc.chatLog.join("|")).toMatch(/共 25 块/);
    f.tell("取消");
    await f.wait(/已取消/);
    await vi.waitFor(() =>
      expect(f.h.taskController.budgetSnapshot().stopReason).toBe("owner_stop"),
    );
    expect(f.dig).not.toHaveBeenCalled();
  },
);
