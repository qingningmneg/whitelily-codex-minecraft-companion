import { afterEach, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import type { Vec3 } from "../../src/domain/types.js";
import { miningRequest } from "../../src/companion/ownerMining.js";
import type { MinecraftPort } from "../../src/minecraft/minecraftPort.js";
import type { OreReviewOptions } from "../../src/minecraft/orePreviewTiming.js";
import type { OreReview, ReviewResult } from "../../src/minecraft/oreReview.js";

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));
const request = "给你个稿子,帮我一起挖矿吧";
const pos = { x: 42, y: 65, z: 0 };
it.each([
  "他说帮我挖矿",
  "先别挖矿",
  "你想挖矿吗？",
  "挖矿再拆箱子",
  "挖矿\n现在别挖",
  "别动那块铜矿",
  "可以",
  "你已经可以开始挖了",
  "砍吧",
  "我要自己挖铁矿石",
  "有镐就能挖金矿吗",
  "别把这里的金矿挖了吧",
  "我把金矿挖了",
  "他说把这里的金矿挖了吧",
  "把金矿挖了再砍树",
  "把这里的金矿挖了好吗？",
  "把金矿和铁矿都挖了",
  "把两块金矿挖了",
  "把金块挖了",
  "这里有铁矿",
  "这里有铁矿，别把它挖了",
  "这里有金矿和铁矿，把他挖了",
  "这里有铁矿，把他挖了好吗？",
  "这里有个玩家，把他挖了",
  "这里有铁矿，把他挖了然后拆箱子",
])("does not treat %s as a new mining request", (text) =>
  expect(miningRequest(text)).toBeUndefined(),
);
it.each([
  ["给你一把铁镐，跟我一起挖矿吧", "any", true],
  ["请去挖一块铜矿石", "copper", true],
  ["把这里的金矿挖了吧", "gold", true],
  ["这里有铁矿,把他挖了", "iron", true],
  ["这里有铁矿，把它挖掉吧", "iron", true],
  ["白百合，我面前有几块深层铁矿石，帮我把它们都挖出来", "iron", true],
  ["附近有金矿，把它们挖了吧", "gold", true],
  ["把这边的金矿都挖掉", "gold", true],
  ["请你把我面前的这几块深层金矿石都挖下来吧", "gold", true],
  ["这里的金矿挖了吧", "gold", true],
  ["帮我把附近的钻石矿采了", "diamond", true],
  ["帮我挖附近的深层铁矿石", "iron", true],
  ["采集一块红石矿石", "redstone", true],
  ["找找附近的下界金矿石", "nether_gold", false],
  ["瞄准最近的青金石矿", "lapis", false],
  ["锁定附近的矿石", "any", false],
  ["白百合，帮我找一下钻石矿石", "diamond", false],
] as const)("parses %s", (text, kind, dig) =>
  expect(miningRequest(text)).toMatchObject({ kind, dig, deepOnly: text.includes("深层") }),
);
it.each([
  ["把这块金矿挖掉吧", 1],
  ["将附近的25块金矿都开采出来", 25],
  ["把这里的金矿挖了吧", 30],
] as const)("preserves the scope of %s", (text, maximum) => {
  expect(miningRequest(text)).toMatchObject({ kind: "gold", continuous: maximum > 1, maximum });
});
async function setup(
  readOreRevealTenths?: () => Promise<number>,
  review?: OreReviewOptions,
  readJourneyOptions?: () => Promise<import("../../src/safety/journeyOptions.js").JourneyOptions>,
) {
  const info = vi.fn(async (_event: string, _fields?: Record<string, unknown>) => {});
  const h = await createCompanionHarness({
    logger: { info, error: vi.fn(async () => {}) },
    ...(readJourneyOptions ? { readJourneyOptions } : {}),
    ...(readOreRevealTenths ? { readOreRevealTenths } : {}),
    ...(review ? { readOreReview: async () => review } : {}),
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
    info,
    dig,
    look,
    equip,
    tell,
    wait,
    ore: (block: string) => {
      name = block;
    },
    replace: () => {
      name = "stone";
    },
  };
}
it("skips only mining questions for direct owner requests and keeps the pickaxe check", async () => {
  const f = await setup(undefined, { freeze: true, focus: true }, async () => ({
    travel: "high",
    mining: "auto",
    logging: "ask",
  }));
  const review = vi.fn();
  Object.assign(f.mc, { beginOreReview: review });
  f.tell("挖一块铜矿", "Visitor");
  await new Promise((r) => setTimeout(r, 50));
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("挖一块铜矿");
  await f.wait(/3 个粗铜/);
  expect(f.equip).toHaveBeenCalled();
  expect(f.dig).toHaveBeenCalledOnce();
  expect(f.preview).not.toHaveBeenCalled();
  expect(review).not.toHaveBeenCalled();
});
it.each(["logging", "error", "revoked", "bad"] as const)(
  "preserves the mining question for %s",
  async (reason) => {
    let n = 0;
    const f = await setup(undefined, undefined, async () => {
      if (reason === "error") throw Error("bad settings");
      return {
        travel: reason === "bad" ? ("invalid" as never) : "low",
        mining: reason === "logging" || (reason === "revoked" && n++ > 0) ? "ask" : "auto",
        logging: "auto",
      };
    });
    f.tell("挖一块铜矿");
    await f.wait(/挖吧/);
    expect(f.dig).not.toHaveBeenCalled();
    f.tell("取消");
  },
);
it("switches from following for gold to an iron preview on the owner's two-clause chat request", async () => {
  const f = await setup();
  f.ore("deepslate_iron_ore");
  f.tell("把这里的金矿挖了吧");
  await f.wait(/继续跟着你/);
  f.tell("这里有铁矿,把他挖了");
  await f.wait(/深层铁矿石.*挖吧/);
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.h.codex.turnsFor("execution")).toHaveLength(0);
  expect(f.info).toHaveBeenCalledWith("mining_request", expect.objectContaining({ ore: "iron" }));
  expect(f.preview).toHaveBeenCalledOnce();
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("取消");
  await f.wait(/已取消/);
});
it("steps off an exposed floor vein, waits for the owner to clear it and asks before digging", async () => {
  const f = await setup();
  const { mc } = f;
  mc.world.botPosition = { x: 40.78, y: 64, z: 0.6 };
  mc.world.ownerPosition = { ...mc.world.botPosition };
  const blocks = [40, 41].map((x) => ({ x, y: 63, z: 0 }));
  const isOre = (p: Vec3) => p.y === 63 && p.z === 0 && (p.x === 40 || p.x === 41);
  const block = (p: Vec3) => ({
    position: { ...p },
    name: isOre(p) ? "iron_ore" : p.y < 64 ? "stone" : "air",
    properties: {},
  });
  Object.assign(mc, {
    canSeeTarget: isOre,
    probeDryPath: async (from: Vec3, to: Vec3) => [from, to],
  });
  vi.mocked(mc.findBlocks).mockImplementation(async () => ({
    blocks: blocks.map(block),
    truncated: false,
  }));
  vi.mocked(mc.inspectBlock).mockImplementation(async (p) => block(p));
  const move = vi.spyOn(mc, "moveTo").mockImplementation(async (p) => {
    expect(isOre({ ...p, y: p.y - 1 })).toBe(false);
    mc.world.botPosition = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 };
  });
  f.tell("只挖铁矿");
  await f.wait(/脚下.*让开|脚下.*挪|脚下.*旁边/);
  expect(move).toHaveBeenCalledTimes(1);
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
  mc.world.ownerPosition = { x: 40.78, y: 64, z: 1.6 };
  await f.wait(/2 块.*挖吧/);
  expect(f.preview).toHaveBeenCalledOnce();
  expect(f.dig).not.toHaveBeenCalled();
  mc.world.ownerPosition = { x: 40.78, y: 64, z: 0.6 };
  f.tell("挖吧");
  await vi.waitFor(() => expect(f.preview.mock.results[0]!.value.clear).toHaveBeenCalled());
  await vi.waitFor(() => expect(f.h.service.isBusyForAutonomy()).toBe(false));
  expect(f.dig).not.toHaveBeenCalled();
});

it("answers ore progress from the live preview without clearing it or granting consent", async () => {
  const f = await setup();
  wall(f, 2);
  f.tell("咱们一起去挖铁矿吧");
  await f.wait(/2 块.*挖吧/);
  f.tell("还没找到吗");
  await f.wait(/已经标记.*等你确认/);
  f.tell("继续");
  await f.wait(/还没收到这批矿石的开采确认/);
  expect(f.preview.mock.results[0]!.value.clear).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("挖吧");
  await vi.waitFor(() => expect(f.dig).toHaveBeenCalledTimes(2));
  f.tell("停止挖矿");
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.h.codex.turnsFor("execution")).toHaveLength(0);
});

it("distinguishes a live follow-and-mine search from an ended task on a progress question", async () => {
  const f = await setup();
  f.tell("只挖铁矿");
  await f.wait(/继续跟/);
  f.tell("找到铁矿了吗？");
  await f.wait(/找矿任务还在/);
  f.tell("继续");
  await f.wait(/继续跟着你找矿/);
  f.tell("停止挖矿");
  await f.wait(/已停止采矿/);
  f.tell("还没找到吗");
  await f.wait(/没有正在进行的搜索/);
  expect(f.dig).not.toHaveBeenCalled();
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.h.codex.turnsFor("execution")).toHaveLength(0);
});

async function goldPocket(edgeView = false) {
  const f = await setup();
  const { mc } = f;
  const owner = edgeView ? { x: 47.892183, y: 65, z: 3.415704 } : { x: 46.546145, y: 64, z: 2.7 };
  mc.world.ownerPosition = owner;
  mc.world.botPosition = { x: 49.52831, y: 65, z: 3.3768 };
  const blocks = [
    { x: 48, y: 64, z: 0 },
    { x: 49, y: 64, z: 1 },
  ];
  const oreAt = (p: Vec3) => blocks.some((b) => b.x === p.x && b.y === p.y && b.z === p.z);
  const inspect = (p: Vec3) => ({
    position: { ...p },
    properties: {},
    name: oreAt(p)
      ? "deepslate_gold_ore"
      : p.y < 64 ||
          (p.x === 49 && p.z === 2 && p.y === 65) ||
          (edgeView && p.y === 64 && ((p.x === 47 && p.z === 3) || (p.x === 48 && p.z === 1)))
        ? "deepslate"
        : "air",
  });
  const recall = vi.fn(async () => {
    mc.world.botPosition = { ...owner };
  });
  Object.assign(mc, {
    teleportToOwner: recall,
    probeDryPath: async (a: Vec3, b: Vec3) =>
      a.x === b.x && a.y === b.y && a.z === b.z ? [a] : "blocked",
    canSeeTarget: (p: Vec3) => oreAt(p) && (mc.world.botPosition.x < 48 || p.x === 48),
  });
  vi.mocked(mc.findBlocks).mockImplementation(async () => ({
    blocks: blocks.map(inspect),
    truncated: true,
  }));
  vi.mocked(mc.inspectBlock).mockImplementation(async (p) => inspect(p));
  return { ...f, recall };
}
it("regroups at the owner to see both exposed gold blocks when trapped in the cave", async () => {
  const f = await goldPocket();
  f.tell("把这里的金矿挖了吧");
  await f.wait(/2 块.*深层金矿石.*挖吧/);
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.h.codex.turnsFor("execution")).toHaveLength(0);
  expect(f.recall).toHaveBeenCalledOnce();
  expect(f.preview).toHaveBeenCalledOnce();
  expect(f.info).toHaveBeenCalledWith(
    "mining_request",
    expect.objectContaining({ ore: "gold", maximum: 30 }),
  );
  expect(f.info).toHaveBeenCalledWith("ore_scan", expect.objectContaining({ ready: 2, batch: 1 }));
  expect(f.info).toHaveBeenCalledWith(
    "ore_preview",
    expect.objectContaining({ status: "waiting", targets: 2 }),
  );
  expect(JSON.stringify(f.info.mock.calls)).not.toMatch(
    /TestOwner|这里的金矿|46\.546145|botPosition|ownerUsername/,
  );
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("取消");
  await f.wait(/已取消/);
});

it("recalls for the exposed edge of the second gold ore when its face centers are hidden", async () => {
  const f = await goldPocket(true);
  f.tell("把这里的金矿挖了吧");
  await f.wait(/挖吧/);
  expect(f.recall).toHaveBeenCalledOnce();
  expect(f.mc.chatLog.join("|")).toMatch(/2 块.*深层金矿石/);
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("取消");
  await f.wait(/已取消/);
});
it("does not promote edge estimates to approved targets after a failed live recheck", async () => {
  const f = await goldPocket(true);
  Object.assign(f.mc, { canSeeTarget: (p: Vec3) => p.x === 48 && p.z === 0 });
  f.tell("把这里的金矿挖了吧");
  await f.wait(/挖吧/);
  expect(f.recall).toHaveBeenCalledOnce();
  expect(f.mc.chatLog.join("|")).not.toMatch(/2 块/);
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("取消");
  await f.wait(/已取消/);
});
it("reports denied recall and still asks about the one visible block", async () => {
  const f = await goldPocket();
  f.recall.mockRejectedValue(new Error("OWNER_TELEPORT_DENIED"));
  f.tell("挖金矿石");
  await f.wait(/局域网是否允许命令/);
  await f.wait(/换个位置|只能标记/);
  expect(f.info).toHaveBeenCalledWith("ore_recall", expect.objectContaining({ status: "denied" }));
  await f.wait(/深层金矿石.*挖吧/);
  expect(f.recall).toHaveBeenCalledOnce();
  expect(f.preview).toHaveBeenCalledOnce();
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("取消");
  await f.wait(/已取消/);
});

it("keeps mining consent independent of broken or stalled diagnostic writes", async () => {
  const f = await setup();
  f.info
    .mockImplementationOnce(() => {
      throw new Error("disk");
    })
    .mockRejectedValueOnce(new Error("disk"))
    .mockImplementation(() => new Promise(() => {}));
  f.tell("把这块铜矿挖了吧");
  await f.wait(/挖吧/);
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("取消");
  await f.wait(/已取消/);
});
it.each(["挖铜矿石", "把这块铜矿挖了吧"])(
  "explains a missing marker channel for %s without accepting consent",
  async (text) => {
    const f = await setup();
    Object.assign(f.mc, { beginBreakPreview: () => undefined });
    f.tell(text);
    await f.wait(/标记.*Bridge/);
    expect(f.info).toHaveBeenCalledWith(
      "ore_preview",
      expect.objectContaining({ status: "unavailable" }),
    );
    expect(f.dig).not.toHaveBeenCalled();
    expect(f.mc.chatLog.join("|")).not.toContain("回复“挖吧”");
  },
);
it("does not recall to a landing the pathfinder cannot verify", async () => {
  const f = await goldPocket();
  Object.assign(f.mc, { probeDryPath: async () => "blocked" });
  f.tell("挖金矿石");
  await f.wait(/深层金矿石.*挖吧/);
  expect(f.recall).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("取消");
  await f.wait(/已取消/);
});

it.each(["跟着我", "挖铜矿石"])(
  "explains a hostile interruption of %s only once and revokes mining consent",
  async (command) => {
    const f = await setup();
    f.tell(command);
    await f.wait(command === "跟着我" ? /好，我跟着你走/ : /铜矿石.*挖吧/);
    for (const kind of ["hostile_nearby", "hostile_close"] as const)
      f.mc.emit({
        kind,
        entityId: 12,
        entityKind: "cave_spider",
        position: { x: 44, y: 64, z: 0 },
      });
    await f.wait(/附近有怪物.*已停止/);
    expect(f.mc.chatLog.filter((text) => text.includes("附近有怪物"))).toHaveLength(1);
    if (command !== "跟着我") expect(f.preview.mock.results[0]!.value.clear).toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  },
);

async function reviewedOre(
  mode: "frozen" | "freeze-only" | "focus-only" | "negotiating",
  count = 1,
) {
  const prefs = { freeze: mode !== "focus-only", focus: mode !== "freeze-only" };
  const f = await setup(undefined, prefs);
  if (count > 1) wall(f, count);
  const opened = Promise.withResolvers<ReviewResult>();
  const end = Promise.withResolvers<Awaited<OreReview["ended"]>>();
  const review = {
    deadline: performance.now() + 45_000,
    refresh: () => true,
    clear: vi.fn(() => end.resolve("cancelled")),
    ended: end.promise,
    release: vi.fn(async () => (await end.promise) === "resumed"),
  } satisfies OreReview;
  const begin = vi.fn<NonNullable<MinecraftPort["beginOreReview"]>>(
    async (_targets, _timing, _options, signal) => {
      signal.addEventListener(
        "abort",
        () => {
          opened.resolve({ status: "cancelled" });
          end.resolve("cancelled");
        },
        { once: true },
      );
      return opened.promise;
    },
  );
  Object.assign(f.mc, { beginOreReview: begin });
  f.tell(count === 1 ? "请去挖一块铜矿石" : "咱们一起去挖铁矿吧");
  await vi.waitFor(() => expect(begin).toHaveBeenCalledOnce());
  const [targets, , options, signal] = begin.mock.calls[0]!;
  expect(targets).toHaveLength(count);
  expect(options).toEqual(prefs);
  if (mode !== "negotiating") {
    opened.resolve({ status: "ready", review });
    await f.wait(prefs.freeze ? /世界已暂停.*挖吧/ : /世界仍在运行.*挖吧/);
  }
  // A transient mob can be gone from the next snapshot. The event alone must
  // prevent digging, even when the owner answers after the threat arrived.
  const threat = (kind: "hostile_nearby" | "hostile_close") =>
    f.mc.emit({ kind, entityId: 12, entityKind: "cave_spider", position: { x: 44, y: 64, z: 0 } });
  const stopped = async () => {
    await f.wait(/怪物.*(?:没有挖|已停止)/);
    await vi.waitFor(() => expect(f.h.service.isBusyForAutonomy()).toBe(false));
    expect(f.mc.chatLog.filter((text) => text.includes("怪物"))).toHaveLength(1);
    expect(f.mc.chatLog.filter((text) => text.includes("挖吧"))).toHaveLength(
      mode === "negotiating" ? 0 : 1,
    );
    expect(begin).toHaveBeenCalledOnce();
    expect(f.preview).not.toHaveBeenCalled();
    expect(f.equip).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  };
  return {
    ...f,
    review,
    threat,
    stopped,
    signal,
    resume: () => end.resolve("resumed"),
    guestJoined: () => end.resolve("population"),
  };
}

it.each([1, 3])(
  "explains a guest joining during confirmation of %i ores without digging",
  async (count) => {
    const f = await reviewedOre("frozen", count);
    f.guestJoined();
    await f.wait(/其他玩家.*已取消.*重新/);
    await vi.waitFor(() => expect(f.h.service.isBusyForAutonomy()).toBe(false));
    expect(f.mc.chatLog.join("|")).not.toContain("矿石或标记变了");
    expect(f.preview).not.toHaveBeenCalled();
    expect(f.review.release).not.toHaveBeenCalled();
    expect(f.equip).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
  },
);

it.each([
  ["frozen", 1, "hostile_nearby"],
  ["frozen", 3, "hostile_close"],
  ["freeze-only", 1, "hostile_close"],
  ["freeze-only", 3, "hostile_nearby"],
] as const)(
  "keeps %s ore review (size %i) pending on %s and stops after resume",
  async (mode, n, kind) => {
    const f = await reviewedOre(mode, n);
    f.threat(kind);
    if (mode === "freeze-only" && n === 3) f.threat("hostile_close");
    expect(f.signal.aborted).toBe(false);
    expect(f.review.clear).not.toHaveBeenCalled();
    expect(f.review.release).not.toHaveBeenCalled();
    expect(f.h.service.isBusyForAutonomy()).toBe(true);
    expect(f.h.autonomy.threats).toBeGreaterThan(0);
    f.tell("挖吧");
    await vi.waitFor(() => expect(f.review.release).toHaveBeenCalledOnce());
    expect(f.signal.aborted).toBe(false);
    expect(f.review.clear).not.toHaveBeenCalled();
    expect(f.mc.chatLog.join("|")).not.toMatch(/怪物/);
    expect(f.equip).not.toHaveBeenCalled();
    expect(f.dig).not.toHaveBeenCalled();
    f.resume();
    await f.stopped();
    const monitoring = f.info.mock.calls
      .filter(([event]) => event === "ore_review" || event === "ore_decision")
      .map(([event, fields]) => [event, fields?.status]);
    expect(monitoring).toEqual([
      ["ore_review", "negotiating"],
      ["ore_review", "frozen"],
      ["ore_review", "unsafe"],
      ["ore_review", "releasing"],
      ["ore_review", "resumed"],
      ["ore_decision", "unsafe"],
    ]);
    expect(f.review.clear).toHaveBeenCalledOnce();
  },
);

it.each(["focus-only", "negotiating", "releasing"] as const)(
  "aborts %s ore review immediately on a hostile event",
  async (stage) => {
    const f = await reviewedOre(stage === "releasing" ? "frozen" : stage);
    if (stage === "releasing") {
      f.tell("挖吧");
      await vi.waitFor(() => expect(f.review.release).toHaveBeenCalledOnce());
    }
    f.threat("hostile_close");
    expect(f.signal.aborted).toBe(true);
    if (stage !== "negotiating") expect(f.review.clear).toHaveBeenCalledOnce();
    f.resume();
    await f.stopped();
    expect(f.review.release).toHaveBeenCalledTimes(stage === "releasing" ? 1 : 0);
  },
);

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
  f.tell("你已经可以开始挖了");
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
  f.tell("你已经可以开始挖了");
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
  ["咱们一起去挖铁矿吧", "iron"],
  ["白百合，咱们 一起 去挖点铁矿石吧！", "iron"],
  ["一起去挖矿吧", "any"],
  ["咱俩一块儿去挖铜矿呗", "copper"],
  ["我们俩一块去开采钻石矿吧", "diamond"],
  ["陪我一起去挖深层铁矿石吧", "iron"],
  ["跟着我一起去只挖红石矿", "redstone"],
  ["咱俩一块儿去挖矿吧，缺点铁", "iron"],
  ["我们去挖矿吧,现在有点缺铁矿石", "iron"],
  ["我们一起去挖矿吧，现在缺点铜矿。", "copper"],
  ["咱们去挖矿吧", "any"],
  ["我有点缺铁，帮我挖矿吧", "iron"],
  ["帮我去挖点矿，我们需要一些钻石", "diamond"],
] as const)("keeps the requested material in a conversational request: %s", (text, kind) => {
  expect(miningRequest(text)).toMatchObject({ kind, continuous: true, dig: true });
});
it.each([
  "咱们一起去挖铁矿吧？",
  "咱们一起去挖铁矿吗",
  "咱们要不要一起去挖铁矿",
  "咱们别一起去挖铁矿吧",
  "不要一起去挖铁矿",
  "咱们一起去挖铁矿吧，不过先别挖",
  "咱们昨天一起去挖铁矿了",
  "他说咱们一起去挖铁矿吧",
  "咱们一起去挖铁矿的时候真开心",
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
it("respects single-block and search-only limits in invitations", () => {
  expect(miningRequest("咱们一起去挖一块铁矿吧")).toMatchObject({
    kind: "iron",
    dig: true,
    continuous: false,
    maximum: 1,
  });
  expect(miningRequest("一起去找找铁矿吧")).toMatchObject({
    kind: "iron",
    dig: false,
    continuous: false,
    actions: ["get_state", "find_blocks", "inspect_block", "look_at"],
  });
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
it.each(["只挖铁矿", "咱们一起去挖铁矿吧"])("limits %s to iron", async (text) => {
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
  f.tell(text);
  await f.wait(/铁矿石.*挖吧/);
  expect(f.preview).toHaveBeenNthCalledWith(1, [{ position: iron, blockName: "iron_ore" }]);
  expect(f.dig).not.toHaveBeenCalled();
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
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.h.codex.turnsFor("execution")).toHaveLength(0);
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

it("stops if automatic mining is revoked while equipping", async () => {
  let mining: "auto" | "ask" = "auto";
  const f = await setup(undefined, undefined, async () => ({
    travel: "low",
    logging: "auto",
    mining,
  }));
  f.equip.mockImplementationOnce(async () => {
    mining = "ask";
  });
  f.tell("挖一块铜矿");
  await f.wait(/自动挖矿已关闭/);
  expect(f.dig).not.toHaveBeenCalled();
});
