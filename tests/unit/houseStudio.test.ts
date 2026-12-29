import { afterEach, expect, it, vi } from "vitest";
import { runHouseConstruction } from "../../src/companion/houseConstruction.js";
import { HouseStudio, houseControl, type HouseDraft } from "../../src/companion/houseStudio.js";
import type { Terrain } from "../../src/companion/journeyRoute.js";
import type { ScoutContext } from "../../src/companion/resourceExploration.js";

vi.mock("../../src/companion/houseConstruction.js", () => ({ runHouseConstruction: vi.fn() }));
const construct = vi.mocked(runHouseConstruction);
afterEach(() => {
  construct.mockReset();
});

const owner = { x: 100.5, y: 64, z: 100.5 };
const away = { ...owner, x: 180.5 };
const initialLocation = "地板西北角（97，64，92），门朝南。";
const flat: Terrain = ({ y }) => ({
  ground: y < 64,
  clear: y >= 64,
  sky: 15,
  name: y < 64 ? "grass_block" : "air",
});
const valid = () => true;
const live = { isCurrent: valid, signal: new AbortController().signal } as ScoutContext;
const starter = { style: "starter" } as const;

it("binds timber gathering to a reviewed open-window design, never a normal approval", async () => {
  const { studio, last } = setup();
  expect(houseControl("从零建房")).toBe("survival");
  expect(houseControl("从0建房。")).toBe("survival");
  expect(houseControl("从零建房！")).toBe("survival");
  expect(houseControl("从零建房？")).toBeUndefined();
  expect(houseControl("从0建房，确认建造")).toBeUndefined();
  expect(houseControl("不要从零建房")).toBeUndefined();
  const reply = await studio.propose(starter, false, owner, flat, valid, true);
  expect(reply).toContain("32");
  expect(last().blocks).toHaveLength(99);
  expect(last().blocks.every((b) => /^(oak_log|oak_planks)$/.test(b.block))).toBe(true);
  expect(studio.needsTimber(1)).toBe(true);
  expect(construct).not.toHaveBeenCalled();
  await studio.propose(starter, false, owner, flat, valid);
  expect(studio.needsTimber(1)).toBe(false);
  expect(studio.needsTimber(2)).toBe(false);
  expect(last().blocks).toHaveLength(109);
  expect((await studio.run(live, 1)).status).toBe("stopped");
  expect(construct).not.toHaveBeenCalled();
});

it("chooses a buildable site outside spawn protection before requesting consent", async () => {
  const { studio, last } = setup();
  const spawn = { x: 0, y: 64, z: 0 };
  const nearby = { ...spawn, z: 15 };
  await studio.propose(starter, false, nearby, flat, valid, true, spawn);
  expect(last().note).toContain("（-3，64，17）");
  expect(studio.authorize(false)).toBe(1);
  await studio.propose({}, true, spawn, flat, valid, false, spawn);
  expect(last().siteReady).toBe(true);
  expect(last().note).toContain("（-3，64，-23）");
  expect(studio.needsTimber(2)).toBe(true);
  const onlyProtected: Terrain = (p) => (Math.hypot(p.x, p.z) <= 16 ? flat(p) : undefined);
  await studio.propose({}, true, spawn, onlyProtected, valid, false, spawn);
  expect(last().siteReady).toBe(false);
  expect(studio.show()).toContain("出生点");
  expect(studio.authorize(false)).toContain("空地");
  expect(construct).not.toHaveBeenCalled();
});

function setup() {
  const history: HouseDraft[] = [];
  const studio = new HouseStudio(
    async (draft) => {
      if (draft) history.push(structuredClone(draft));
    },
    async () => ({ online: false, references: [], ideas: {} }),
  );
  return { studio, history, last: () => history.at(-1)! };
}

it("reports verified live progress without another approval and keeps the location through a pause and completion", async () => {
  const { studio, history, last } = setup();
  await studio.propose(starter, false, owner, flat, valid);
  expect(studio.authorize(false)).toBe(1);
  let queried: Array<string | number> = [];
  construct.mockImplementationOnce(async (_ctx, _origin, _blocks, progress) => {
    await progress(8);
    await progress(9);
    queried = [studio.show(), studio.authorize(false), studio.authorize(true)];
    return { status: "stopped", built: 9, reply: "请求暂停。" };
  });
  await studio.run(live, 1);
  expect(queried).toHaveLength(3);
  for (const msg of queried) {
    expect(msg).toMatch(/9\s*\/\s*109/);
    expect(msg).not.toMatch(/确认建造|继续建造/);
  }
  expect(last()).toMatchObject({ status: "paused", built: 9 });
  expect(last().note).toContain("请求暂停");
  expect(studio.authorize(false)).toMatch(/已暂停.*9\s*\/\s*109.*继续建造/);
  expect(studio.authorize(true)).toBe(1);
  construct.mockResolvedValueOnce({ status: "completed", built: 109, reply: "已完成。" });
  await studio.run(live, 1);
  expect(last()).toMatchObject({ status: "completed", built: 109 });
  expect(construct).toHaveBeenCalledTimes(2);
  for (const draft of history) {
    expect(draft.note).toContain(initialLocation);
    expect(draft.note.split(initialLocation)).toHaveLength(2);
  }
});

it("clears earlier progress only after a verified zero on resume", async () => {
  const { studio, last } = setup();
  await studio.propose(starter, false, owner, flat, valid);
  construct.mockResolvedValueOnce({ status: "stopped", built: 9, reply: "请求暂停。" });
  await studio.run(live, 1);
  expect(studio.authorize(true)).toBe(1);
  construct.mockResolvedValueOnce({ status: "stopped", built: 0, reply: "地形尚未加载。" });
  await studio.run(live, 1);
  expect(last()).toMatchObject({ status: "paused", built: 9 });
  expect(studio.show()).toContain("9/109");
  expect(await studio.propose(starter, false, owner, flat, valid, true)).toContain("已有施工进度");
  expect(last().revision).toBe(1);
  expect(studio.authorize(true)).toBe(1);
  construct.mockResolvedValueOnce({
    status: "stopped",
    built: 0,
    verifiedZero: true,
    reply: "地板下缺少稳固支撑。",
  });
  await studio.run(live, 1);
  expect(last()).toMatchObject({ status: "paused", built: 0 });
  expect(studio.show()).toContain("已核实 0/109 块");
  await studio.propose(starter, false, owner, flat, valid, true);
  expect(last()).toMatchObject({ revision: 2, built: 0, status: "preview" });
  expect(studio.authorize(true)).toContain("还没有开工");
  expect(construct).toHaveBeenCalledTimes(3);
});

it("explains a zero-progress pause on a second approval and waits for explicit resume", async () => {
  const { studio, last } = setup();
  await studio.propose(starter, false, owner, flat, valid);
  construct.mockResolvedValueOnce({ status: "stopped", built: 0, reply: "箱子挡住了。" });
  await studio.run(live, 1);
  expect(studio.authorize(false)).toMatch(/已暂停.*已核实 0\/109 块.*继续建造/);
  expect(studio.show()).toMatch(/已暂停.*已核实 0\/109 块.*继续建造/);
  expect(last()).toMatchObject({ status: "paused", built: 0, revision: 1 });
  expect(studio.authorize(true)).toBe(1);
  expect(construct).toHaveBeenCalledOnce();
});

it("keeps the north-west corner after walking away and resizing until asked to relocate", async () => {
  const { studio, last } = setup();
  await studio.propose(starter, false, owner, flat, valid);
  await studio.propose({ width: 9 }, true, away, flat, valid);
  expect(last()).toMatchObject({ siteReady: true, width: 9 });
  expect(last().note).toContain(initialLocation);
  expect(studio.authorize(false)).toBe(2);
  await studio.propose({}, true, away, flat, valid);
  expect(last()).toMatchObject({ siteReady: true, width: 9 });
  expect(last().note).toContain("地板西北角（176，64，92）");
  expect(studio.authorize(false)).toBe(3);
});

it("refuses a blocked extension without silently relocating, and rechecks the same site on a later edit", async () => {
  const { studio, last } = setup();
  await studio.propose(starter, false, owner, flat, valid);
  const obstructed: Terrain = (p) =>
    p.x === 105 && p.z === 92 && p.y === 69
      ? { name: "stone", ground: true, clear: false, sky: 0 }
      : flat(p);
  const reply = await studio.propose({ width: 9 }, true, away, obstructed, valid);
  expect(reply).toContain("重新选址");
  expect(last().note).toContain(initialLocation);
  expect(last().siteReady).toBe(false);
  expect(studio.authorize(false)).toContain("重新选址");
  expect((await studio.run(live, 2)).status).toBe("stopped");
  expect(construct).not.toHaveBeenCalled();
  await studio.propose({ width: 7 }, true, away, obstructed, valid);
  expect(last().note).toContain(initialLocation);
  expect(last().siteReady).toBe(true);
  expect(studio.authorize(false)).toBe(3);
  construct.mockResolvedValueOnce({ status: "stopped", built: 0, reply: "材料不足。" });
  await studio.run(live, 3);
  expect(construct).toHaveBeenCalledOnce();
  expect(construct.mock.calls[0]![1]).toEqual({ x: 97, y: 64, z: 92 });
});

it("remembers an unloaded site but can select one if the first preview had none", async () => {
  const { studio, last } = setup();
  await studio.propose(starter, false, undefined, flat, valid);
  expect(last().siteReady).toBe(false);
  await studio.propose({ garden: true }, true, owner, flat, valid);
  expect(last().note).toContain(initialLocation);
  const distantOnly: Terrain = (p) => (p.x < 150 ? undefined : flat(p));
  await studio.propose({ garden: false }, true, away, distantOnly, valid);
  expect(last().note).toContain(initialLocation);
  expect(last().siteReady).toBe(false);
  await studio.propose({}, true, away, distantOnly, valid);
  expect(last().note).toContain("地板西北角（177，64，92）");
  expect(last().siteReady).toBe(true);
});

it("publishes the same expiry it enforces and stops prompting for an expired approval", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(100000);
  try {
    const { studio, last } = setup();
    await studio.propose(starter, false, owner, flat, valid);
    expect(last()).toMatchObject({ expiresAt: 1300000 });
    clock.mockReturnValue(1300001);
    expect(studio.show()).toContain("过期");
    expect(studio.context()).toBeNull();
  } finally {
    clock.mockRestore();
  }
});
it("revokes approval even when clearing the desktop file fails and reports the stale preview", async () => {
  const studio = new HouseStudio(
    async (d) => {
      if (!d) throw Error("private");
    },
    async () => ({ online: false, references: [], ideas: {} }),
  );
  await studio.propose(starter, false, owner, flat, valid);
  expect(studio.authorize(false)).toBe(1);
  expect(await studio.reset()).toBe(false);
  expect(studio.authorize(false)).toContain("没有");
});
it("keeps a failed revision from authorizing either an invisible design or its predecessor", async () => {
  const studio = new HouseStudio(
    async (d) => {
      if (d?.revision === 2) throw Error("private");
    },
    async () => ({ online: false, references: [], ideas: {} }),
  );
  await studio.propose(starter, false, owner, flat, valid);
  expect(await studio.propose({ height: 9 }, true, owner, flat, valid)).toMatch(/预览.*保存.*开工/);
  expect(studio.authorize(false)).toContain("没有");
});

it("creates a new preview without carrying a workshop or its grant into a starter", async () => {
  const { studio, last } = setup();
  await studio.propose(starter, false, owner, flat, valid, true);
  await studio.propose(
    { width: 15, depth: 16, height: 12 },
    true,
    owner,
    flat,
    valid,
    false,
    undefined,
    undefined,
    undefined,
    valid,
  );
  expect(studio.needsWorkshop(2)).toBe(true);
  expect(houseControl("查看房子")).toBe("show");
  expect(houseControl("从零建房")).toBe("survival");
  await studio.propose(starter, false, owner, flat, valid, true);
  expect(last()).toMatchObject({ revision: 3, status: "preview", width: 7, depth: 7, height: 6 });
  expect(studio.needsWorkshop(2)).toBe(false);
  expect(studio.needsWorkshop(3)).toBe(false);
  expect(studio.campTask(2)).toBeUndefined();
  expect(studio.authorize(true)).toContain("还没有开工");
  expect((await studio.run(live, 2)).status).toBe("stopped");
  expect(construct).not.toHaveBeenCalled();
});
it("keeps a terminal camp failure visible without offering another grant", async () => {
  const { studio } = setup();
  await studio.propose(starter, false, owner, flat, valid, true);
  await studio.propose(
    { width: 15, depth: 16, height: 12 },
    true,
    owner,
    flat,
    valid,
    false,
    undefined,
    undefined,
    undefined,
    valid,
  );
  const draft = studio["current"]!;
  const night = draft.workshop!.night;
  const why = "南柱上层掉落物尚未核实，暂停回收。";
  const run = vi.fn();
  const camp = { c: { x: 777, y: 64, z: 888 }, remaining: 9, sealedRecord: false, run };
  Object.assign(night, { pending: { phase: "recover", camp }, failed: why });
  draft.view.status = "paused";
  expect(studio.campTask(2)).toBeUndefined();
  for (const message of [
    studio.show(),
    studio.authorize(true),
    studio.authorize(false),
    (await studio.run(live, 2)).reply,
  ]) {
    expect(message).toContain("南柱上层");
    expect(message).not.toMatch(/说“继续建造”|777|888/u);
  }
  expect(construct).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(studio["current"]).toBe(draft);
});
