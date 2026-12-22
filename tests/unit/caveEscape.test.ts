import { expect, it } from "vitest";
import type { Vec3 } from "../../src/domain/types.js";
import {
  isCaveSurface,
  planCaveEscape,
  planSegmentedCaveEscape,
  type CaveEscapeOptions,
} from "../../src/companion/caveEscape.js";
import type { Terrain, TerrainCell } from "../../src/companion/journeyRoute.js";

const from = { x: 0, y: 64, z: 0 };
function block(name: string, sky = 0): TerrainCell {
  return { name, sky, clear: name === "air", ground: !["air", "water", "lava"].includes(name) };
}

// A dogleg tunnel around two stone blocks. Optional southern detour is
// longer than the tunnel, but avoids every cut.
function cave(detour: boolean, changed?: (p: Vec3) => TerrainCell | null | undefined): Terrain {
  return (p) => {
    const replace = changed?.(p);
    if (replace !== undefined) return replace ?? undefined;
    const { x, y, z } = p;
    if (y < 64) return block("bedrock");
    if ((z === 0 && x === 5) || x >= 6) return block("air", 15);
    if (y >= 66) return block("bedrock");
    if (z === 0 && x >= 0 && x < 5) return block(x === 2 ? "stone" : "air");
    if (detour && (((x === 0 || x === 4) && z >= 1 && z <= 6) || (z === 6 && x >= 0 && x <= 4)))
      return block("air");
    return block("bedrock");
  };
}
const solve = (read: Terrain, options: Partial<CaveEscapeOptions> = {}) =>
  planCaveEscape(read, from, { strategy: "fewest", ...options });

it("weighs mining against time and keeps cuts aligned with each movement", async () => {
  const read = cave(true);
  const fewest = await solve(read),
    fastest = await solve(read, { strategy: "fastest" }),
    none = await solve(read, { strategy: "none" });
  expect(fewest).toMatchObject({ ok: true, steps: 18, digCount: 0, radius: 192 });
  expect(none).toMatchObject({ ok: true, steps: 18, digCount: 0 });
  expect(fastest).toMatchObject({ ok: true, steps: 6, digCount: 2, calls: 5 });
  if (!fastest.ok || !fewest.ok) throw Error("missing plan");
  expect(fastest.estimatedMs).toBeLessThan(fewest.estimatedMs);
  expect(fastest.cuts).toHaveLength(fastest.path.length);
  expect(fastest.cuts[0]).toEqual([]);
  expect(fastest.cuts[2]).toEqual(
    [65, 64].map((y) => ({ position: { x: 2, y, z: 0 }, blockName: "stone" })),
  );
  expect(fastest.path.slice(-2)).toEqual([
    { x: 5, y: 64, z: 0 },
    { x: 6, y: 64, z: 0 },
  ]);
  expect(await solve(read, { strategy: "fastest" })).toEqual(fastest);
});

it("minimizes digs even when the first two alternatives both require mining", async () => {
  const result = await solve(
    cave(true, (p) => (p.x === 1 && p.z === 6 && p.y === 65 ? block("stone") : undefined)),
  );
  expect(result).toMatchObject({ ok: true, steps: 18, digCount: 1 });
});

it("keeps a zero-change route when cuts or pickaxe use are unavailable", async () => {
  const read = cave(true);
  for (const options of [{ maxDig: 0 }, { pickaxe: "cooked_beef" }, { maxDig: 1 }]) {
    expect(await solve(read, { strategy: "fastest", ...options })).toMatchObject({
      ok: true,
      digCount: 0,
    });
  }
  expect(await solve(cave(false), { strategy: "none" })).toMatchObject({
    ok: false,
    reason: "no_route",
  });
});

it("estimates mining time from the available pickaxe without modifying the terrain", async () => {
  const read = cave(false);
  const slow = await solve(read, { pickaxe: "wooden_pickaxe" });
  const quick = await solve(read, { pickaxe: "minecraft:diamond_pickaxe" });
  if (!slow.ok || !quick.ok) throw Error("no exit");
  expect(slow.estimatedMs).toBeGreaterThan(quick.estimatedMs);
  expect(read({ x: 2, y: 64, z: 0 })?.name).toBe("stone");
});

it.each(["water", "lava", "gravel", "iron_ore", "chest", "oak_planks", "unknown"])(
  "vetoes a cut touching %s",
  async (name) => {
    const read = cave(false, (p) =>
      p.x === 2 && p.y === 65 && p.z === 1 ? (name === "unknown" ? null : block(name)) : undefined,
    );
    expect(await solve(read)).toMatchObject({ ok: false, reason: "no_route" });
  },
);

it("rejects a lone landing, a roof over bright air and an unreadable upper column", async () => {
  for (const change of [
    (p: Vec3) => (p.x === 6 && p.z === 0 ? block("bedrock") : undefined),
    (p: Vec3) => (p.y === 126 ? block("stone") : undefined),
    (p: Vec3) => (p.y === 203 ? null : undefined),
  ]) {
    expect(await solve(cave(false, change))).toMatchObject({ ok: false, reason: "no_route" });
  }
});

it("rejects skylit ravine floors, small enclosed ledges and narrow open channels", () => {
  const level =
    (height: number, open: (x: number, z: number) => boolean): Terrain =>
    ({ x, y, z }) =>
      y < height || (!open(x, z) && y < height + 6) ? block("stone") : block("air", 15);
  expect(
    isCaveSurface(
      level(61, () => true),
      { ...from, y: 61 },
    ),
  ).toBe(false);
  expect(
    isCaveSurface(
      level(62, () => true),
      { ...from, y: 62 },
    ),
  ).toBe(true);
  // Thirty cells fit both players and have direct skylight, but end in walls.
  expect(
    isCaveSurface(
      level(64, (x, z) => Math.abs(x) <= 2 && z >= -2 && z <= 3),
      from,
    ),
  ).toBe(false);
  expect(
    isCaveSurface(
      level(64, (x, z) => z === 0 && Math.abs(x) <= 10),
      from,
    ),
  ).toBe(false);
});

it("rejects a broad pit with a high rim and checks the outlet through the full ceiling", () => {
  const pit: Terrain = ({ x, y, z }) =>
    y < 64 || (x * x + z * z >= 25 && y <= 74) ? block("stone") : block("air", 15);
  expect(isCaveSurface(pit, from)).toBe(false);
  const unknown: Terrain = (p) => (p.x * p.x + p.z * p.z >= 25 ? undefined : pit(p));
  expect(isCaveSurface(unknown, from)).toBe(false);
  const top: Terrain = ({ x, y, z }) =>
    y < 64 || (y === 319 && !x && !z) ? block("stone") : block("air", 15);
  expect(isCaveSurface(top, from)).toBe(false);
});

it("continues through a skylit ravine floor to a walkable open plateau", async () => {
  const read: Terrain = ({ x, y, z }) => {
    const level = Math.max(48, Math.min(65, 48 + x - 6));
    if (y < level || (x < 23 && Math.abs(z) > (x <= 6 ? 1 : 0))) return block("bedrock");
    return block("air", 15);
  };
  const result = await planCaveEscape(read, { ...from, y: 48 }, { strategy: "none" });
  expect(result).toMatchObject({ ok: true, digCount: 0 });
  if (!result.ok) throw Error("missing plateau");
  expect(result.path.at(-1)?.y).toBe(65);
  expect(result.path.slice(-2).every((p) => isCaveSurface(read, p))).toBe(true);
});

it("can descend before climbing and clears the inside of a one-block rise", async () => {
  const profile = [64, 63, 63, 64, 65, 65];
  const read: Terrain = ({ x, y, z }) => {
    if (x >= 5) return y < 65 ? block("bedrock") : block("air", 15);
    const floor = profile[x];
    if (z !== 0 || floor === undefined || y < floor) return block("bedrock");
    if (x >= 4) return block("air", 15);
    if (x === 2 && y === 65) return block("deepslate");
    return block(y <= floor + 2 ? "air" : "bedrock");
  };
  const result = await solve(read);
  expect(result).toMatchObject({ ok: true, steps: 5, digCount: 1 });
  if (!result.ok) throw Error("missing stair route");
  expect(result.path.map((p) => p.y)).toEqual(profile);
  expect(result.cuts[3]).toEqual([{ position: { x: 2, y: 65, z: 0 }, blockName: "deepslate" }]);
  expect(await solve(read, { strategy: "none" })).toMatchObject({ ok: false, reason: "no_route" });
});

it("distinguishes exhausted allowances, search limits and invalid footing", async () => {
  for (const cap of [{ maxSteps: 5 }, { maxDig: 1 }, { maxCalls: 3 }, { maxDurationMs: 200 }]) {
    expect(await solve(cave(false), cap)).toMatchObject({ ok: false, reason: "budget" });
  }
  expect(await solve(cave(false), { maxNodes: 1 })).toMatchObject({
    ok: false,
    reason: "search_limit",
    expanded: 1,
  });
  expect(await solve(cave(false), { radius: 4 })).toMatchObject({
    ok: false,
    reason: "no_route",
    radius: 4,
  });
  expect(await solve(() => undefined)).toMatchObject({ ok: false, reason: "start" });
});

it("checks cancellation before sampling and yields during longer searches", async () => {
  const stop = new AbortController();
  stop.abort();
  expect(
    await solve(
      () => {
        throw Error("should not read");
      },
      { signal: stop.signal },
    ),
  ).toMatchObject({ ok: false, reason: "cancelled", expanded: 0 });
  const controller = new AbortController();
  const read: Terrain = (p) => block(p.y < 64 ? "bedrock" : "air");
  const result = await solve(read, {
    signal: controller.signal,
    onProgress: () => controller.abort(),
  });
  expect(result).toMatchObject({ ok: false, reason: "cancelled" });
});

it("keeps heading after a four-cell run and avoids the extra final turn", async () => {
  const read: Terrain = ({ x, y, z }) => {
    if (y < 64) return block("bedrock");
    if ((z === 4 && x === 5) || x >= 6) return block("air", 15);
    const onSquare =
      x >= 0 && x <= 4 && z >= 0 && z <= 4 && (x === 0 || x === 4 || z === 0 || z === 4);
    return block(onSquare && y < 66 ? "air" : "bedrock");
  };
  const result = await solve(read, { strategy: "fastest" });
  expect(result).toMatchObject({ ok: true, steps: 10, digCount: 0, calls: 3 });
  if (!result.ok) throw Error("no exit");
  expect(result.path[1]).toEqual({ x: 0, y: 64, z: 1 });
  expect(result.path[8]).toEqual({ x: 4, y: 64, z: 4 });
});

it("keeps a middle-cost detour after three routes merge under a tight call budget", async () => {
  const read: Terrain = ({ x, y, z }) => {
    if (y < 64) return block("bedrock");
    if ((x === 14 && z === 0) || x >= 15) return block("air", 15);
    if (y >= 66) return block("bedrock");
    if ((x === 0 || x === 6) && z >= -9 && z <= 5) return block("air");
    if (z === 0 && x >= 0 && x < 14) return block(x === 2 ? "stone" : "air");
    if (z === 5 && x > 0 && x < 6) return block(x === 1 && y === 65 ? "stone" : "air");
    if (z === -9 && x > 0 && x < 6) return block("air");
    return block("bedrock");
  };
  expect(await solve(read, { maxCalls: 11 })).toMatchObject({ ok: true, calls: 11, digCount: 0 });
  expect(await solve(read, { maxCalls: 10 })).toMatchObject({ ok: true, calls: 10, digCount: 1 });
  expect(await solve(read, { maxCalls: 7 })).toMatchObject({ ok: true, calls: 7, digCount: 2 });
  expect(await solve(read, { maxCalls: 6 })).toMatchObject({ ok: false, reason: "budget" });
});

it("keeps digging outside protected areas even in the fastest mode", async () => {
  const protectedCell = (p: Vec3) => p.x !== 2 || p.z !== 0;
  expect(await solve(cave(true), { strategy: "fastest", canDig: protectedCell })).toMatchObject({
    ok: true,
    steps: 18,
    digCount: 0,
  });
  expect(await solve(cave(false), { strategy: "fastest", canDig: protectedCell })).toMatchObject({
    ok: false,
    reason: "no_route",
  });
});

it("only falls back to a completed, verified route at a fastest-search cap", async () => {
  const read: Terrain = ({ x, y, z }) => {
    if (((x === 60 && z === 0) || x >= 61) && y >= 64) return block("air", 15);
    return block(z === 0 && y >= 64 && y <= 65 ? "air" : "stone");
  };
  const result = await solve(read, { strategy: "fastest", maxNodes: 4096 });
  expect(result).toMatchObject({ ok: true, steps: 61, digCount: 0, bounded: true, expanded: 4096 });
  if (!result.ok) throw Error("missing fallback");
  expect(result.path.at(-1)).toEqual({ x: 61, y: 64, z: 0 });
});

it("keeps a verified fewest-cuts candidate without exceeding the shared search cap", async () => {
  // Many flat approaches lead to one two-block wall in a large cavern.
  const read: Terrain = ({ x, y, z }) => {
    if (y < 64) return block("bedrock");
    if (x >= 18) return block("air", 15);
    if (y > 65) return block("bedrock");
    if (Math.max(Math.abs(x), Math.abs(z)) <= 15) return block("air");
    return block(x > 15 && z === 0 ? "stone" : "bedrock");
  };
  const result = await solve(read, { maxNodes: 4096, maxCalls: 127 });
  expect(result).toMatchObject({ ok: true, bounded: true, steps: 19, digCount: 4 });
  if (!result.ok) throw Error("missing candidate");
  expect(result.expanded).toBeGreaterThan(3072);
  expect(result.expanded).toBeLessThanOrEqual(4096);
  expect(result.path.slice(-2).every((p) => isCaveSurface(read, p))).toBe(true);
  const stop = await solve(read, { maxNodes: 4096, maxCalls: 127, maxDig: 3 });
  expect(stop.ok).toBe(false);
});

const longTunnel: Terrain = ({ x, y, z }) => {
  if (y < 64 || x < 0) return block("bedrock");
  if ((x === 150 && z === 0) || x >= 151) return block("air", 15);
  if (z !== 0) return block("bedrock");
  return block(y <= 65 ? "air" : "bedrock");
};
it.each(["none", "fewest", "fastest"] as const)(
  "uses known dry tunnels beyond the excavation radius for %s",
  async (strategy) => {
    const result = await solve(longTunnel, { strategy, maxCalls: 38 });
    expect(result).toMatchObject({
      ok: true,
      steps: 151,
      calls: 38,
      digCount: 0,
      walkRadius: 192,
      digRadius: strategy === "none" ? 0 : 96,
      radius: 192,
    });
    const denied = await solve(longTunnel, { strategy, maxCalls: 37 });
    expect(denied).toMatchObject({ ok: false, reason: "budget" });
  },
);
it("does not mine outside the construction radius or cross unpublished chunks", async () => {
  const wall: Terrain = (p) =>
    p.x === 120 && p.z === 0 && p.y === 65 ? block("stone") : longTunnel(p);
  expect(await solve(wall)).toMatchObject({
    ok: false,
    reason: "no_route",
    walkRadius: 192,
    digRadius: 96,
  });
  expect(
    await solve((p) => (p.x === 136 ? undefined : longTunnel(p)), { strategy: "none" }),
  ).toMatchObject({ ok: false, reason: "no_route", walkRadius: 192, digRadius: 0 });
  expect(await solve(longTunnel, { strategy: "none", radius: 128 })).toMatchObject({
    ok: false,
    reason: "no_route",
    radius: 128,
  });
});

it("reserves an equipment action only on paths that need a cut", async () => {
  const tunnel = cave(false);
  expect(await solve(tunnel, { equipBeforeDig: true, maxCalls: 5 })).toMatchObject({ ok: false });
  expect(await solve(tunnel, { equipBeforeDig: true, maxCalls: 6 })).toMatchObject({
    ok: true,
    calls: 6,
  });
  const dry = await solve(cave(true));
  if (!dry.ok) throw Error("missing path");
  expect(await solve(cave(true), { equipBeforeDig: true, maxCalls: dry.calls })).toMatchObject({
    ok: true,
    digCount: 0,
    calls: dry.calls,
  });
});

it.each(["none", "fewest", "fastest"] as const)(
  "finds a complete pair of independent trips for an over-budget %s tunnel",
  async (strategy) => {
    const options = { strategy, maxCalls: 22 };
    expect(await solve(longTunnel, options)).toMatchObject({ ok: false, reason: "budget" });
    const result = await planSegmentedCaveEscape(longTunnel, from, options);
    expect(result).toMatchObject({
      ok: true,
      calls: 38,
      firstCalls: 19,
      secondCalls: 19,
      splitAt: 76,
      steps: 151,
      digCount: 0,
    });
    if (!result.ok || !result.splitAt) throw Error("missing split");
    const mid = result.path[result.splitAt]!;
    expect(mid.y).toBe(result.path[result.splitAt - 1]!.y);
    const second = await planCaveEscape(longTunnel, mid, options);
    expect(second).toMatchObject({ ok: true, calls: 19, steps: 75 });
    expect(second).not.toHaveProperty("splitAt");
  },
);

it("retains the total cut, travel, duration and defence allowances on both legs", async () => {
  const wall: Terrain = (p) =>
    p.x === 36 && p.z === 0 && p.y >= 64 && p.y <= 65
      ? block("stone")
      : longTunnel({ ...p, x: p.x + 64 });
  const options = { strategy: "fewest" as const, maxCalls: 15, equipBeforeDig: true };
  const result = await planSegmentedCaveEscape(wall, from, options);
  expect(result).toMatchObject({ ok: true, digCount: 2, steps: 87, calls: 25 });
  if (!result.ok || !result.splitAt) throw Error("missing split");
  expect(result.firstCalls! + result.secondCalls!).toBe(result.calls);
  expect(Math.max(result.firstCalls!, result.secondCalls!)).toBeLessThanOrEqual(14);
  expect(result.cuts[result.splitAt]).toEqual([]);
  expect(result.cuts[result.splitAt - 1]).toEqual([]);
  for (const extra of [
    { maxCalls: 13 },
    { maxDig: 1 },
    { maxSteps: 86 },
    { maxDurationMs: 2000 },
    { canDig: () => false },
  ]) {
    expect((await planSegmentedCaveEscape(wall, from, { ...options, ...extra })).ok).toBe(false);
  }
});

it("refuses to stop halfway up a staircase without a level pair of footholds", async () => {
  const stairs: Terrain = ({ x, y, z }) => {
    if (x >= 9) return y < 73 ? block("bedrock") : block("air", 15);
    if (x < 0 || z !== 0 || y < 64 + x || y > 66 + x) return block("bedrock");
    return block("air");
  };
  const options = { strategy: "none" as const, maxSteps: 10 };
  expect(await solve(stairs, { ...options, maxCalls: 10 })).toMatchObject({ ok: true, calls: 10 });
  expect((await planSegmentedCaveEscape(stairs, from, { ...options, maxCalls: 6 })).ok).toBe(false);
});
