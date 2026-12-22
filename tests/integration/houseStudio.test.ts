import { afterEach, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import { HouseStudio, type HouseDraft } from "../../src/companion/houseStudio.js";
import { parseOwnerIntentDecision, refersToHouse } from "../../src/companion/intentRouter.js";
import { findHouseReferences } from "../../src/companion/houseReferences.js";
import type { Vec3 } from "../../src/domain/types.js";
import * as references from "../../src/companion/houseReferences.js";
const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await teardownCompanionHarnesses(active.splice(0));
});
const open = ({ y }: Vec3) => ({
  name: y < 64 ? "grass_block" : "air",
  ground: y < 64,
  clear: y >= 64,
  sky: 15,
});
const point = { x: 100, y: 64, z: 100 };
const empty = async () => ({ references: [], online: false, ideas: {} });
const list =
  '<a href="/minecraft/cottage-with-balcony#blueprints">View</a><a href="https://bad.example/minecraft/a-house#blueprints">Ignore</a>';
it("ranks public references without accepting HTML commands or arbitrary hosts", async () => {
  const hit = await findHouseReferences("cottage", async (url) => {
    expect(url).toBe("https://www.grabcraft.com/minecraft/houses");
    return list;
  });
  expect(hit.ideas).toEqual({ balcony: true });
  expect(hit.references).toEqual([
    {
      title: "Cottage With Balcony",
      url: "https://www.grabcraft.com/minecraft/cottage-with-balcony#blueprints",
    },
  ]);
  expect(
    await findHouseReferences("starter", async () => {
      throw Error("offline");
    }),
  ).toEqual(await empty());
});
it("never gives a model the right to approve, place, supply coordinates or select a web origin", () => {
  for (const extra of [
    { authorized: true },
    { x: 1 },
    { height: 40 },
    { style: "http://example.org" },
    { block: "tnt" },
  ])
    expect(() =>
      parseOwnerIntentDecision({ kind: "house_design", edit: false, changes: extra }),
    ).toThrow();
  expect(() => parseOwnerIntentDecision({ kind: "confirm_build" })).toThrow();
  expect(() => parseOwnerIntentDecision({ kind: "rod_fishing", recipient: "other" })).toThrow();
});
it("rejects a delayed or expired preview and never authorizes a site without loaded terrain", async () => {
  const values: (HouseDraft | null)[] = [];
  const studio = new HouseStudio(async (v) => {
    values.push(v);
  }, empty);
  await studio.propose({}, false, point, open, () => false);
  expect(values).toEqual([]);
  await studio.propose(
    {},
    false,
    point,
    () => undefined,
    () => true,
  );
  expect(studio.authorize(false)).toMatch(/空地/);
  await studio.propose({}, true, point, open, () => true);
  expect(studio.authorize(false)).toBe(2);
  const ts = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(ts + 1200001);
  expect(studio.authorize(false)).toMatch(/过期/);
  expect(studio.context()).toBeNull();
});
it("respects explicit edits across turns, clears on world change, and never spends materials during review", async () => {
  vi.spyOn(references, "findHouseReferences").mockImplementation(empty);
  const views: (HouseDraft | null)[] = [];
  const h = await createCompanionHarness({
    safetyPresetAllows: true,
    compatibilityVerified: true,
    publishHouse: async (v) => {
      views.push(v);
    },
  });
  active.push(h);
  await h.start();
  const game = h.minecraft;
  Object.assign(game, { journeyCell: open, followPositions: () => ({ owner: point, bot: point }) });
  game.world.ownerPosition = point;
  game.world.botPosition = point;
  const send = async (text: string, decision?: object) => {
    if (decision) h.codex.queueResponseForThread("intent", JSON.stringify(decision));
    const n = game.chatLog.length;
    game.emit({ kind: "chat", username: "TestOwner", message: text });
    h.fireMergeTimers();
    await vi.waitFor(() => expect(game.chatLog.length).toBeGreaterThan(n), { timeout: 2200 });
    await h.untilExecutionSettled();
    return game.chatLog.at(-1);
  };
  expect(
    await send("请在水边设计一栋15x16x12的房子", {
      kind: "house_design",
      edit: false,
      changes: { width: 15, depth: 16, height: 12, style: "cottage" },
    }),
  ).toMatch(/第1版/);
  const first = views.at(-1)!;
  expect(first).toMatchObject({
    siteReady: true,
    width: 15,
    depth: 16,
    height: 12,
    status: "preview",
  });
  expect(
    await send("上面加根烟囱，再给我个能看星星的天窗。", {
      kind: "house_design",
      edit: true,
      changes: { chimney: true, skylight: true },
    }),
  ).toMatch(/第2版/);
  const next = views.at(-1)!;
  expect(next).toMatchObject({ revision: 2, width: 15, depth: 16, height: 12 });
  expect(next.blocks).not.toEqual(first.blocks);
  expect(h.codex.turnsFor("intent").at(-1)?.text).toContain('"revision":1');
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(await send("继续建造")).toContain("确认建造");
  expect(await send("取消建房")).toContain("清除");
  expect(await send("确认建造")).toContain("没有");
  expect(views.at(-1)).toBeNull();
  expect(
    game.calls.some((c) => ["placeBlock", "digBlock", "moveTo", "craftItem"].includes(c.method)),
  ).toBe(false);
  expect(
    await send("盖个简易的", { kind: "house_design", edit: false, changes: { style: "starter" } }),
  ).toContain("第3版");
  await send("确认建造");
  expect(views.some((v) => v?.status === "building")).toBe(true);
  expect(views.at(-1)?.status).toBe("paused");
  expect(game.calls.some((c) => ["placeBlock", "digBlock"].includes(c.method))).toBe(false);
  game.emit({ kind: "world_changed" } as Parameters<typeof game.emit>[0]);
  await vi.waitFor(() => expect(views.at(-1)).toBeNull());
});

it("rejects a model trying to bypass the preview with a direct building task", async () => {
  const wrong = JSON.stringify({
    kind: "start_task",
    naturalReply: "现在开工",
    task: {
      goal: "造一个小房子",
      allowedActions: [
        "get_state",
        "find_blocks",
        "move_to",
        "dig_block",
        "place_block",
        "collect_dropped",
        "craft_item",
      ],
      requestedLimits: {},
    },
    memoryCandidates: [],
  });
  const h = await createCompanionHarness({
    intentResponses: [wrong, wrong],
    safetyPresetAllows: true,
    compatibilityVerified: true,
    publishHouse: async () => {},
  });
  active.push(h);
  await h.start();
  await h.ownerSays("造一个小房子");
  expect(h.taskController.current()).toBeNull();
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(h.minecraft.chatLog.join("")).not.toContain("现在开工");
  expect(
    h.minecraft.calls.some((c) => ["placeBlock", "digBlock", "craftItem"].includes(c.method)),
  ).toBe(false);
});
it("cannot turn the refusal to build or a report of someone else's request into consent", async () => {
  const drafts: HouseDraft[] = [];
  const h = await createCompanionHarness({
    safetyPresetAllows: true,
    compatibilityVerified: true,
    publishHouse: async (d) => {
      if (d) drafts.push(d);
    },
    intentResponses: [
      JSON.stringify({ kind: "house_design", edit: false, changes: {} }),
      JSON.stringify({ kind: "rod_fishing", recipient: "owner" }),
    ],
  });
  active.push(h);
  await h.start();
  await h.ownerSays("刚才这个房子我不想盖了");
  await h.ownerSays("他让我钓鱼，我没答应");
  expect(h.taskController.current()).toBeNull();
  expect(drafts).toHaveLength(0);
  expect(h.minecraft.calls.some((c) => ["fish", "placeBlock", "digBlock"].includes(c.method))).toBe(
    false,
  );
});

it("rejects a rod_fishing output for the observed Qwen false positive", async () => {
  const h = await createCompanionHarness({
    safetyPresetAllows: true,
    compatibilityVerified: true,
    intentResponses: [JSON.stringify({ kind: "rod_fishing", recipient: "owner" })],
  });
  active.push(h);
  await h.start();
  await h.ownerSays("不要再给我钓鱼了");
  expect(h.minecraft.chatLog.at(-1)).toContain("不会下竿");
  expect(h.taskController.current()).toBeNull();
  expect(h.minecraft.calls.some((c) => c.method === "fish")).toBe(false);
});

it("keeps obstruction details in chat while reserving absolute coordinates for the local preview", async () => {
  vi.spyOn(references, "findHouseReferences").mockImplementation(empty);
  const views: HouseDraft[] = [];
  const h = await createCompanionHarness({
    safetyPresetAllows: true,
    compatibilityVerified: true,
    publishHouse: async (v) => {
      if (v) views.push(v);
    },
    intentResponses: [
      JSON.stringify({ kind: "house_design", edit: false, changes: { style: "starter" } }),
    ],
  });
  active.push(h);
  await h.start();
  const game = h.minecraft;
  const owner = { x: 214, y: 64, z: 201 };
  game.world.ownerPosition = owner;
  game.world.botPosition = owner;
  let blocked = false;
  Object.assign(game, {
    journeyCell: (p: Vec3) =>
      blocked && p.x === 211 && p.y === 64 && p.z === 193
        ? { ...open(p), name: "chest", clear: false, ground: true }
        : open(p),
    followPositions: () => ({ owner, bot: owner }),
  });
  await h.ownerSays("设计一座简易木屋");
  expect(views.at(-1)?.note).toContain("211，64，193");
  blocked = true;
  const n = game.chatLog.length;
  game.emit({ kind: "chat", username: "TestOwner", message: "确认建造" });
  h.fireMergeTimers();
  await vi.waitFor(() => expect(game.chatLog.length).toBeGreaterThan(n));
  await h.untilExecutionSettled();
  expect(views.at(-1)?.note).toContain("挡住");
  expect(game.chatLog.at(-1)).toContain("挡住");
  expect(game.chatLog.at(-1)).not.toMatch(/211|193/);
  expect(game.calls.some((c) => ["placeBlock", "digBlock"].includes(c.method))).toBe(false);
});
it.each([
  [false, true, "兼容"],
  [true, false, "安全"],
] as const)(
  "tells the owner which check stopped fishing (%s, %s)",
  async (compatibilityVerified, safetyPresetAllows, detail) => {
    const h = await createCompanionHarness({
      compatibilityVerified,
      safetyPresetAllows,
      intentResponses: [JSON.stringify({ kind: "rod_fishing", recipient: "bag" })],
    });
    active.push(h);
    await h.start();
    await h.ownerSays("钓条鱼吧");
    expect(h.minecraft.chatLog.at(-1)).toContain(detail);
    expect(h.minecraft.chatLog.at(-1)).not.toContain("在线状态");
    expect(h.taskController.current()).toBeNull();
  },
);

it("distinguishes a villa from a village in the construction preview guard", () => {
  expect(refersToHouse("walk to a village")).toBe(false);
  expect(refersToHouse("design a villa")).toBe(true);
  expect(refersToHouse("build a villa!")).toBe(true);
});

it("leaves the preview alone when a runtime is composed but never started", async () => {
  const published: (HouseDraft | null)[] = [];
  const h = await createCompanionHarness({
    publishHouse: async (v) => {
      published.push(v);
    },
  });
  active.push(h);
  await h.stop();
  await Promise.resolve();
  expect(published).toEqual([]);
});
it("finishes clearing the preview before releasing the runtime data directory", async () => {
  const published: (HouseDraft | null)[] = [];
  const h = await createCompanionHarness({
    publishHouse: async (v) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      published.push(v);
    },
  });
  active.push(h);
  await h.start();
  expect(published).toEqual([null]);
  h.minecraft.emit({ kind: "world_changed" });
  await h.stop();
  expect(published).toEqual([null, null, null]);
});
