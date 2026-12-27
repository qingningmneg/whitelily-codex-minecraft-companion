import { expect, it } from "vitest";
import {
  clearOfWork,
  journeyRequest,
  planJourney,
  safeWork,
  surface,
  type TerrainCell,
} from "../../src/companion/journeyRoute.js";
import type { Vec3 } from "../../src/domain/types.js";

it("tolerates a single network quantum at a solid wall or ceiling, never at a support or placement", () => {
  const owner = { x: 35.2998, y: 52.000018, z: -127.5 };
  const side = { x: 34, y: 53, z: -128 };
  const roof = { x: 35, y: 54, z: -128 };
  expect(clearOfWork(side, owner, true)).toBe(true);
  expect(clearOfWork(side, owner, false)).toBe(false);
  expect(clearOfWork({ ...side, y: 51 }, owner, true)).toBe(false);
  expect(clearOfWork(side, { ...owner, x: 35.299 }, true)).toBe(false);
  expect(clearOfWork(roof, owner, true)).toBe(true);
  expect(clearOfWork(roof, owner, false)).toBe(false);
  expect(clearOfWork(roof, { ...owner, y: 52.1 }, true)).toBe(false);
});
it.each([
  "他说带我去村庄",
  "不许带我去村庄",
  "先别牵手",
  "带我去村庄然后砍树",
  "带我去村庄吗？",
  "带我去 1 20000 3",
  "带我去村庄\n停下",
])("rejects %s", (text) => expect(journeyRequest(text)).toBeUndefined());
it.each([
  "拉着我的手走路",
  "牵着我的手，带我去村庄",
  "白百合，从矿洞带我去村庄",
  "带我去好看的地方",
  "牵手",
  "带我去樱花林",
  "带我去 12 64 -90",
  "牵着我去水边",
])("understands %s", (text) => expect(journeyRequest(text)).toBeDefined());

it.each([
  ["带我离开这里吧,我想去村庄了", "village"],
  ["白百合，带我离开这里吧，我想去村庄了。", "village"],
  ["咱们出洞去村子吧", "village"],
  ["牵我的手带我去村庄吧", "village"],
  ["那附近有什么好看的地方呢", "scenic"],
  ["附近有没有什么好看的地方？", "scenic"],
  ["那咱们上去吧", "surface"],
  ["你牵我手上去吧", "surface"],
  ["拉着我的手，带我回地面吧", "surface"],
  ["带我走出矿洞", "surface"],
  ["咱们回地表吧", "surface"],
])("recognizes the complete conversational request %s", (line, kind) =>
  expect(journeyRequest(line)).toEqual({ kind }),
);
it.each([
  "你牵我手上去吗？",
  "别牵我手上去吧",
  "他说那咱们上去吧",
  "如果咱们上去吧",
  "我想去村庄了",
  "带我离开这里吧,我不想去村庄了",
  "带我离开这里吧,我想去村庄了再杀牛",
  "附近有什么好看的地方呢，不要带我过去",
  "那咱们上去吧，顺便把矿挖了",
  "你牵我手上去吧\n松手",
  "我问她“那咱们上去吧”",
  "我们上去看看吗",
])("refuses to infer a command from %s", (line) => expect(journeyRequest(line)).toBeUndefined());

const from = { x: 0, y: 64, z: 0 };
const destination = { x: 4, y: 64, z: 0 };
function terrain(change: (p: Vec3) => string | undefined) {
  return (p: Vec3): TerrainCell => {
    const name = change(p) ?? (p.y < 64 ? "stone" : "air");
    return {
      name,
      clear: name === "air",
      ground: ["stone", "dirt", "chest", "iron_ore"].includes(name),
      sky: 15,
    };
  };
}
const wall = terrain((p) =>
  p.x === 1 && p.y >= 64 ? "stone" : Math.abs(p.z) > 0 ? "bedrock" : undefined,
);
it("prefers a short detour over construction", () => {
  const path = planJourney(
    terrain((p) => (p.x === 1 && p.z === 0 ? "stone" : undefined)),
    from,
    destination,
    "low",
  );
  expect(path?.path.at(-1)).toEqual(destination);
  expect(path?.path.some((p) => p.z !== 0)).toBe(true);
  expect(path?.work).toBeUndefined();
});
it("allows only ordinary rock, rejects high mode and dangerous neighbors", () => {
  expect(planJourney(wall, from, destination, "high")).toBeUndefined();
  const work = planJourney(wall, from, destination, "standard")?.work;
  expect(work?.dig.length).toBeGreaterThan(0);
  for (const name of ["lava", "water", "sand", "chest", "oak_planks", "iron_ore", "tnt"]) {
    const map = terrain((p) =>
      p.x === 1 && p.y === 64 ? "stone" : p.x === 2 && p.y === 64 ? name : undefined,
    );
    expect(safeWork(map, { x: 1, y: 64, z: 0 }, "dig")).toBe(false);
  }
});
it("uses existing material to bridge a dry gap and will not bridge lava", () => {
  for (const name of ["air", "lava"]) {
    const map = terrain((p) =>
      Math.abs(p.z) > 0 ? "bedrock" : p.x === 1 && p.y < 64 ? name : undefined,
    );
    const plan = planJourney(map, from, destination, "low");
    if (name === "air") expect(plan?.work?.place).toEqual({ x: 1, y: 63, z: 0 });
    else expect(plan).toBeUndefined();
  }
});
it("heads upward in a dark cavern instead of following a village anchor at the bottom", () => {
  const map = terrain((p) =>
    p.y > 64 && p.y < 67 && p.x === 0 ? "air" : p.y >= 64 && p.x !== 0 ? "stone" : undefined,
  );
  const plan = planJourney((p) => ({ ...map(p), sky: 0 }), from, { x: 40, z: 0 }, "low");
  expect(plan?.work?.to.y).toBe(65);
});

it.each(["high", "standard", "low"] as const)(
  "walks away from the village to a dry uphill exit before opening the wall on %s",
  (mode) => {
    const tunnel = (p: Vec3) => {
      const floor = 50 + Math.max(0, -20 - p.x);
      const air = p.z === 0 && p.x <= 0 && p.x >= -24 && p.y >= floor && p.y <= floor + 2;
      return { name: air ? "air" : "stone", clear: air, ground: !air, sky: p.x === -24 ? 15 : 0 };
    };
    const result = planJourney(tunnel, { x: 0, y: 50, z: 0 }, { x: 500, z: 0 }, mode);
    expect(result?.path.at(-1)).toEqual({ x: -24, y: 54, z: 0 });
    expect(result?.work).toBeUndefined();
  },
);

it("does not call a skylit tunnel mouth with a dirt ceiling the surface", () => {
  const covered = terrain((p) => (p.y === 67 ? "dirt" : undefined));
  expect(surface(covered, from)).toBe(false);
  expect(
    surface(
      terrain(() => undefined),
      from,
    ),
  ).toBe(true);
});
