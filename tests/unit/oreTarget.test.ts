import { describe, it, expect } from "vitest";
import {
  selectOreTarget,
  recheckOreTarget,
  selectOreBatch,
  approachOreTarget,
  type OreTarget,
  type OreKind,
  type OreTargetContext,
} from "../../src/companion/oreTarget.js";
import type { Vec3, WorldSnapshot } from "../../src/domain/types.js";
import type { InspectedBlock } from "../../src/minecraft/minecraftPort.js";

const p = (x: number, y = -23, z = 0) => ({ x, y, z });
const key = (v: Vec3) => [v.x, v.y, v.z].join(",");
const block = (name: string, position: Vec3): InspectedBlock => ({
  name,
  position,
  properties: {},
});
function cave(kind: OreKind = "any", tool = "iron_pickaxe") {
  const world: WorldSnapshot = {
    botPosition: p(0.5, -23, 0.5),
    health: 20,
    food: 20,
    weather: "clear",
    timeOfDay: 0,
    inventorySummary: tool ? [{ name: tool, count: 1 }] : [],
    nearbyHostiles: [],
  };
  const blocks = new Map<string, InspectedBlock | null>();
  const put = (name: string, v: Vec3) => blocks.set(key(v), block(name, v));
  const blind = new Set<string>(),
    charges: string[] = [];
  const abort = new AbortController();
  const ctx: OreTargetContext = {
    kind,
    world,
    signal: abort.signal,
    charge(name) {
      charges.push(name);
    },
    check() {},
    minecraft: {
      async findBlocks({ names, maxResults }) {
        if (!names || names.length > 8 || maxResults > 32) throw Error("invalid query");
        const candidates = [...blocks.values()].filter(
          (b): b is InspectedBlock => !!b && names.includes(b.name),
        );
        return {
          blocks: candidates.slice(0, maxResults),
          truncated: candidates.length > maxResults,
        };
      },
      async inspectBlock(v) {
        if (blocks.has(key(v))) return blocks.get(key(v))!;
        return block(v.y < -23 ? "stone" : "cave_air", v);
      },
      canSeeTarget(v) {
        return (
          !blind.has(key(v)) &&
          Math.hypot(
            v.x + 0.5 - world.botPosition.x,
            v.y + 0.5 - world.botPosition.y - 1.62,
            v.z + 0.5 - world.botPosition.z,
          ) <= 5
        );
      },
      async probeDryPath(from, to) {
        if (to.x <= from.x || to.y !== from.y || to.z !== from.z) return "blocked";
        return Array.from({ length: to.x - from.x + 1 }, (_, i) => p(from.x + i));
      },
    },
  };
  return { ctx, world, put, blocks, blind, charges, abort };
}
describe("local ore selection", () => {
  it("prefers a visible harvestable ore over a closer hidden vein and ignores search order", async () => {
    const { ctx, put, blind } = cave();
    put("coal_ore", p(4));
    put("deepslate_iron_ore", p(2));
    put("copper_ore", p(3));
    blind.add(key(p(2)));
    expect(await selectOreTarget(ctx)).toMatchObject({
      status: "ready",
      target: { blockName: "copper_ore", position: p(3), pickaxe: "iron_pickaxe", label: "铜矿石" },
    });
  });
  it.each([
    ["iron", "deepslate_iron_ore", "stone_pickaxe"],
    ["lapis", "lapis_ore", "stone_pickaxe"],
    ["copper", "copper_ore", "stone_pickaxe"],
    ["coal", "coal_ore", "golden_pickaxe"],
    ["diamond", "deepslate_diamond_ore", "iron_pickaxe"],
    ["gold", "gold_ore", "iron_pickaxe"],
    ["redstone", "redstone_ore", "iron_pickaxe"],
    ["emerald", "emerald_ore", "iron_pickaxe"],
    ["quartz", "nether_quartz_ore", "wooden_pickaxe"],
    ["nether_gold", "nether_gold_ore", "wooden_pickaxe"],
    ["ancient_debris", "ancient_debris", "diamond_pickaxe"],
  ] as const)("matches an explicit %s request and its harvest tool", async (kind, name, tool) => {
    const { ctx, put } = cave(kind, "minecraft:" + tool);
    put(kind === "coal" ? "iron_ore" : "coal_ore", p(-1));
    put(name, p(2, -22));
    expect(await selectOreTarget(ctx)).toMatchObject({
      status: "ready",
      target: { blockName: name, pickaxe: tool },
    });
  });
  it.each([
    ["golden_pickaxe", "iron_ore"],
    ["wooden_pickaxe", "copper_ore"],
    ["stone_pickaxe", "diamond_ore"],
    ["iron_pickaxe", "ancient_debris"],
  ])("does not waste %s on %s", async (tool, name) => {
    const { ctx, put } = cave("any", tool);
    put(name, p(2));
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "tool" });
  });
  it("still picks coal when the nearby diamond block needs a better pickaxe", async () => {
    const { ctx, put } = cave("any", "wooden_pickaxe");
    put("diamond_ore", p(1));
    put("coal_ore", p(3));
    expect(await selectOreTarget(ctx)).toMatchObject({
      status: "ready",
      target: { blockName: "coal_ore" },
    });
  });
  it.each(["lava", "water", "fire", "magma_block", "gravel", "red_sand", "yellow_concrete_powder"])(
    "avoids %s above the target",
    async (name) => {
      const { ctx, put } = cave();
      put("coal_ore", p(2));
      put(name, p(2, -22));
      expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "unsafe" });
    },
  );
  it("rejects side lava yet still finds another safe target", async () => {
    const { ctx, put } = cave();
    put("coal_ore", p(2));
    put("lava", p(2, -23, 1));
    put("deepslate_iron_ore", p(-3));
    expect(await selectOreTarget(ctx)).toMatchObject({
      status: "ready",
      target: { blockName: "deepslate_iron_ore" },
    });
  });
  it("does not choose blocks under the bot, owner or other players including a straddled edge", async () => {
    const { ctx, put, world } = cave();
    world.ownerPosition = p(2.95, -23, 0.5);
    world.nearbyEntities = [{ id: 3, kind: "player", position: p(-2.5, -23, 0.5) }];
    for (const x of [0, 3, -3]) put("iron_ore", p(x, -24));
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "unsafe" });
  });
  it("requires known neighbours and an exposed face", async () => {
    const { ctx, blocks, put } = cave();
    put("coal_ore", p(2));
    for (const v of [p(1), p(3), p(2, -22), p(2, -23, -1), p(2, -23, 1)]) put("stone", v);
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "hidden" });
    blocks.set(key(p(1)), null);
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "unknown" });
  });
  it("allows a read-only target without a tool, never approving it for mining", async () => {
    const { ctx, put } = cave("iron", "");
    put("iron_ore", p(2));
    put("lava", p(3));
    expect(await selectOreTarget({ ...ctx, readonly: true })).toMatchObject({
      status: "ready",
      target: { pickaxe: "", blockName: "iron_ore" },
    });
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "tool" });
  });
  it("proposes only a dry approach for a far ore and revalidates that same block at arrival", async () => {
    const { ctx, world, put } = cave("diamond");
    put("diamond_ore", p(8, -22));
    const r = await selectOreTarget(ctx);
    if (r.status !== "approach") throw Error(r.status);
    expect(r.path[0]).toEqual(p(0));
    expect(r.path.at(-1)!.x).toBeGreaterThanOrEqual(4);
    expect(await recheckOreTarget(ctx, r.target)).toMatchObject({ status: "none" });
    world.botPosition = p(r.path.at(-1)!.x + 0.5, -23, 0.5);
    expect(await recheckOreTarget(ctx, r.target)).toEqual({ status: "ready", target: r.target });
    put("stone", r.target.position);
    put("diamond_ore", p(7, -22));
    expect(await recheckOreTarget(ctx, r.target)).toMatchObject({
      status: "none",
      reason: "changed",
    });
  });
  it("can report a far ore without probing a path or treating it as ready to break", async () => {
    const { ctx, put } = cave("any", "");
    put("deepslate_iron_ore", p(7, -22));
    ctx.minecraft.probeDryPath = async () => {
      throw Error("read only");
    };
    expect(await selectOreTarget({ ...ctx, readonly: true })).toMatchObject({
      status: "ready",
      target: { pickaxe: "", position: p(7, -22) },
    });
  });
  it("does not mistake an unloaded gap or a rock wall for a clear line of sight", async () => {
    const { ctx, put, blocks } = cave();
    put("coal_ore", p(9, -22));
    put("stone", p(4, -22));
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "hidden" });
    blocks.set(key(p(4, -22)), null);
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "unknown" });
  });
  it("rejects an invalid dry path rather than trusting the endpoint", async () => {
    const { ctx, put } = cave();
    put("gold_ore", p(7, -22));
    ctx.minecraft.probeDryPath = async (from, to) => [from, to];
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "path" });
  });
  it("rechecks inventory, hazards and sight without selecting a substitute", async () => {
    const { ctx, put, world, blind } = cave();
    put("gold_ore", p(2));
    const r = await selectOreTarget(ctx);
    if (r.status !== "ready") throw Error(r.status);
    put("iron_ore", p(-2));
    blind.add(key(p(2)));
    expect(await recheckOreTarget(ctx, r.target)).toMatchObject({
      status: "none",
      reason: "hidden",
    });
    blind.clear();
    put("lava", p(3));
    expect(await recheckOreTarget(ctx, r.target)).toMatchObject({
      status: "none",
      reason: "unsafe",
    });
    put("air", p(3));
    world.inventorySummary = [];
    expect(await recheckOreTarget(ctx, r.target)).toMatchObject({ status: "none", reason: "tool" });
  });
  it("accepts a dry route starting beside an overlapping owner but ending clear", async () => {
    const { ctx, put, world } = cave();
    put("iron_ore", p(7, -22));
    world.ownerPosition = { ...world.botPosition };
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "approach" });
  });
  it("reports a vanished lock even if the old target can no longer be raycast", async () => {
    const { ctx, put, blind } = cave();
    put("coal_ore", p(3));
    const r = await selectOreTarget(ctx);
    if (r.status !== "ready") throw Error(r.status);
    put("air", p(3));
    blind.add(key(p(3)));
    expect(await recheckOreTarget(ctx, r.target)).toMatchObject({
      status: "none",
      reason: "changed",
    });
  });
  it("does not see through a closed diagonal corner at long range", async () => {
    const { ctx, put } = cave();
    put("coal_ore", p(6, -22, 6));
    put("stone", p(1, -22, 2));
    put("stone", p(2, -22, 1));
    expect(await selectOreTarget({ ...ctx, readonly: true })).toMatchObject({
      status: "none",
      reason: "hidden",
    });
  });
  it("keeps the narrow band between physical reach and the five-block sight limit", async () => {
    const { ctx, put } = cave();
    put("coal_ore", p(4, -24));
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "approach" });
    expect(await selectOreTarget({ ...ctx, readonly: true })).toMatchObject({ status: "ready" });
  });
  it("rejects selection if the bot moves during inspection", async () => {
    const { ctx, put, world } = cave();
    put("gold_ore", p(2));
    let origin = world.botPosition;
    ctx.minecraft.currentBotPosition = () => origin;
    const inspect = ctx.minecraft.inspectBlock;
    ctx.minecraft.inspectBlock = async (v) => {
      origin = p(9);
      return inspect(v);
    };
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "changed" });
  });
  it("rejects a read-only reference even if a valid tool has since been picked up", async () => {
    const { ctx, put, world } = cave("any", "");
    put("coal_ore", p(2));
    const r = await selectOreTarget({ ...ctx, readonly: true });
    if (r.status !== "ready") throw Error(r.status);
    world.inventorySummary = [{ name: "iron_pickaxe", count: 1 }];
    expect(await recheckOreTarget(ctx, r.target)).toMatchObject({ status: "none" });
  });
  it("never claims an empty cave after an incomplete SDK search", async () => {
    const { ctx } = cave();
    ctx.minecraft.findBlocks = async () => ({ blocks: [], truncated: true });
    expect(await selectOreTarget(ctx)).toMatchObject({ status: "none", reason: "unknown" });
  });
  it.each(["any", "iron"] as const)("honors a strict deepslate-only %s request", async (kind) => {
    const { ctx, put } = cave(kind);
    put("iron_ore", p(1));
    put("deepslate_iron_ore", p(-3));
    const request = { ...ctx, deepOnly: true };
    expect(await selectOreTarget(request)).toMatchObject({
      status: "ready",
      target: { blockName: "deepslate_iron_ore", position: p(-3) },
    });
  });
  it("does not accept a regular ore on recheck if deepslate was required", async () => {
    const { ctx, put } = cave("iron");
    put("iron_ore", p(2));
    const target = await selectOreTarget(ctx);
    if (target.status !== "ready") throw Error(target.status);
    const strict = { ...ctx, deepOnly: true };
    expect(await recheckOreTarget(strict, target.target)).toMatchObject({
      status: "none",
      reason: "changed",
    });
    expect(await selectOreTarget({ ...strict, readonly: true })).toMatchObject({
      status: "none",
      reason: "empty",
    });
  });
  it("cannot substitute a Nether deposit for a deep-only request", async () => {
    const { ctx, put } = cave("quartz");
    put("nether_quartz_ore", p(2));
    const request = { ...ctx, deepOnly: true };
    expect(await selectOreTarget(request)).toMatchObject({ status: "none", reason: "empty" });
  });
  it("aborts after a revoked inspection before reporting the ore", async () => {
    const { ctx, put, abort } = cave();
    put("iron_ore", p(2));
    ctx.minecraft.inspectBlock = async (v) => {
      abort.abort();
      return block("iron_ore", v);
    };
    await expect(selectOreTarget(ctx)).rejects.toMatchObject({ name: "AbortError" });
  });
  it("passes authority or budget errors back to the task owner", async () => {
    const { ctx, put } = cave();
    put("iron_ore", p(2));
    ctx.charge = (kind) => {
      if (kind === "inspect_block") throw Error("no budget");
    };
    await expect(selectOreTarget(ctx)).rejects.toThrow("no budget");
  });
});

function openFloor() {
  const c = cave("iron");
  const probes: string[] = [],
    reads: string[] = [];
  const inspect = c.ctx.minecraft.inspectBlock;
  c.ctx.minecraft.canSeeTarget = (v) => {
    const { x, y, z } = c.world.botPosition,
      dx = v.x + 0.5 - x,
      dy = v.y + 0.5 - y - 1.62,
      dz = v.z + 0.5 - z;
    if (Math.hypot(dx, dy, dz) > 5 || c.blind.has(key(v))) return false;
    // Independent short-range test ray. Only the first occupied cell is visible.
    for (let i = 0; i <= 256; i++) {
      const at = p(
        Math.floor(x + (dx * i) / 256),
        Math.floor(y + 1.62 + (dy * i) / 256),
        Math.floor(z + (dz * i) / 256),
      );
      if (c.blocks.has(key(at))) return same(at, v);
    }
    return false;
  };
  c.ctx.minecraft.inspectBlock = async (v) => {
    reads.push(key(v));
    return inspect(v);
  };
  c.ctx.minecraft.probeDryPath = async (from, to) => {
    probes.push(key(to));
    if (to.y !== from.y) return "blocked";
    const path = [from];
    let at = from;
    while (!same(at, to)) {
      at = p(at.x + Math.sign(to.x - at.x), at.y, at.z + Math.sign(to.z - at.z));
      if (c.blocks.has(key(at)) || c.blocks.has(key({ ...at, y: at.y + 1 }))) return "blocked";
      path.push(at);
    }
    return path;
  };
  return { ...c, probes, reads };
}
const same = (a: Vec3, b: Vec3) => key(a) === key(b);
const lockedIron = (position: Vec3): OreTarget => ({
  blockName: "iron_ore",
  pickaxe: "iron_pickaxe",
  label: "铁矿石",
  position,
});

describe("continuous ore selection", () => {
  it.each([4, 8])(
    "plans all 30 blocks on a 6×5 exposed wall %i cells away without repeating observations or paths",
    async (x) => {
      const { ctx, put, reads, probes, charges } = openFloor();
      for (let y = -19; y >= -23; --y) for (let z = 3; z >= -2; --z) put("iron_ore", p(x, y, z));
      const selected = await selectOreBatch(ctx, 30);
      if (selected.status !== "batch") throw Error(selected.reason);
      expect(selected.targets).toHaveLength(30);
      expect(new Set(selected.targets.map((t) => key(t.position))).size).toBe(30);
      expect(selected.targets[0]).toEqual(lockedIron(p(x, -22)));
      expect(new Set(reads).size).toBe(reads.length);
      expect(reads.length).toBeLessThanOrEqual(512);
      expect(probes.length).toBeGreaterThan(0);
      expect(probes.length).toBeLessThanOrEqual(48);
      expect(new Set(probes).size).toBe(probes.length);
      expect(charges.filter((v) => v === "inspect_block").length).toBe(reads.length);
      expect(charges.filter((v) => v === "find_blocks")).toHaveLength(1);
      expect(ctx.world.botPosition).toEqual(p(0.5, -23, 0.5));
      for (const target of selected.targets) {
        const step = await approachOreTarget(ctx, target);
        if (step.status === "none") throw Error(key(target.position) + " " + step.reason);
        expect(step.target).toEqual(target);
        if (step.status === "approach") {
          const stand = step.path.at(-1)!;
          const start = ctx.world.botPosition;
          ctx.world.botPosition = p(stand.x + 0.5, stand.y, stand.z + 0.5);
          expect(await recheckOreTarget(ctx, target)).toEqual({ status: "ready", target });
          ctx.world.botPosition = start;
        }
      }
    },
  );
  it.each([4, 8])(
    "keeps all 30 locks workable after earlier blocks are removed at distance %i",
    async (x) => {
      const { ctx, world, blocks, put } = openFloor();
      for (let z = -3; z <= 2; z++) for (let y = -23; y <= -19; y++) put("iron_ore", p(x, y, z));
      const r = await selectOreBatch(ctx, 30);
      if (r.status !== "batch") throw Error(r.reason);
      expect(r.targets).toHaveLength(30);
      for (const target of r.targets) {
        const step = await approachOreTarget(ctx, target);
        if (step.status === "none")
          throw Error(key(world.botPosition) + " -> " + key(target.position) + " " + step.reason);
        if (step.status === "approach") {
          const stand = step.path.at(-1)!;
          world.botPosition = p(stand.x + 0.5, stand.y, stand.z + 0.5);
        }
        expect(await recheckOreTarget(ctx, target)).toEqual({ status: "ready", target });
        expect(blocks.delete(key(target.position))).toBe(true);
      }
      expect(blocks.size).toBe(0);
    },
  );
  it("does not expand an invalid count into a request for every ore", async () => {
    const { ctx, put, charges } = cave();
    put("coal_ore", p(2));
    for (const n of [0, -2, NaN, 2.8, Infinity])
      expect(await selectOreBatch(ctx, n)).toMatchObject({ status: "none" });
    expect(charges).toEqual([]);
  });
  it("clips at 30, deduplicates exact cells and honors the requested limit", async () => {
    const { ctx, put } = openFloor();
    for (let y = -23; y <= -20; y++) for (let z = -3; z <= 4; z++) put("iron_ore", p(7, y, z));
    const search = ctx.minecraft.findBlocks;
    ctx.minecraft.findBlocks = async (q) => {
      const r = await search(q);
      return { blocks: [r.blocks[0]!, ...r.blocks.slice(0, 31)], truncated: true };
    };
    for (const n of [1, 6, 55]) {
      const r = await selectOreBatch(ctx, n);
      if (r.status !== "batch") throw Error(r.reason);
      expect(r.targets.length).toBe(Math.min(n, 30));
      expect(new Set(r.targets.map((t) => key(t.position))).size).toBe(r.targets.length);
    }
  });
  it("uses all three ore queries but excludes wrong ores, missing tools, hazards, unknown cells, player support and hidden targets", async () => {
    const { ctx, put, blocks, blind, world, charges } = cave("any", "stone_pickaxe");
    put("coal_ore", p(1));
    blind.add(key(p(1)));
    put("diamond_ore", p(-2));
    put("gold_ore", p(2));
    put("iron_ore", p(0, -23, 3));
    put("gravel", p(0, -22, 3));
    put("coal_ore", p(-3, -24, 1));
    world.ownerPosition = p(-2.5, -23, 1.5);
    put("nether_quartz_ore", p(-2, -22, -2));
    put("iron_ore", p(0, -23, -2));
    blocks.set(key(p(0, -22, -2)), null);
    put("deepslate_copper_ore", p(2, -23, 1));
    const r = await selectOreBatch(ctx, 30);
    if (r.status !== "batch") throw Error(r.reason);
    expect(r.targets.map((t) => t.blockName)).toEqual([
      "deepslate_copper_ore",
      "nether_quartz_ore",
    ]);
    expect(charges.filter((x) => x === "find_blocks")).toHaveLength(3);
    expect(await selectOreBatch({ ...ctx, deepOnly: true }, 30)).toMatchObject({
      status: "batch",
      targets: [{ blockName: "deepslate_copper_ore" }],
    });
  });
  it("never accepts a wall or missing line of sight as permission to approach", async () => {
    const { ctx, blocks, put, probes } = openFloor();
    put("iron_ore", p(10, -22));
    put("stone", p(4, -22));
    expect(await selectOreBatch(ctx, 4)).toMatchObject({ status: "none", reason: "hidden" });
    blocks.set(key(p(4, -22)), null);
    expect(await selectOreBatch(ctx, 4)).toMatchObject({ status: "none", reason: "unknown" });
    expect(probes).toHaveLength(0);
  });
  it("rejects the entire partial scan if the origin moved after finding one good ore", async () => {
    const { ctx, world, put } = cave();
    put("iron_ore", p(2));
    put("iron_ore", p(-3));
    let position = world.botPosition;
    ctx.minecraft.currentBotPosition = () => position;
    const inspect = ctx.minecraft.inspectBlock;
    ctx.minecraft.inspectBlock = async (v) => {
      if (v.x < 0) position = p(12);
      return inspect(v);
    };
    expect(await selectOreBatch(ctx, 30)).toMatchObject({ status: "none", reason: "changed" });
  });
  it("bounds failed pathfinding across a whole view regardless of the requested maximum", async () => {
    const { ctx, put, reads } = openFloor();
    let n = 0;
    ctx.minecraft.probeDryPath = async () => {
      n++;
      return "blocked";
    };
    for (let y = -23; y <= -20; y++) for (let z = -3; z <= 4; z++) put("iron_ore", p(7, y, z));
    expect(await selectOreBatch(ctx, 300)).toMatchObject({ status: "none", reason: "path" });
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(48);
    expect(reads.length).toBeLessThanOrEqual(512);
  });
  it("cancels even after a partial success if authority is revoked while probing", async () => {
    const { ctx, put, abort } = cave();
    put("iron_ore", p(-2));
    put("iron_ore", p(8, -22));
    ctx.minecraft.probeDryPath = async () => {
      abort.abort();
      return "blocked";
    };
    await expect(selectOreBatch(ctx, 30)).rejects.toMatchObject({ name: "AbortError" });
  });
  it("requires a fresh exact block, material, tool and safe path for a distant lock, without searching again", async () => {
    const { ctx, put, world, charges } = cave("iron");
    const target = lockedIron(p(9, -22));
    put("iron_ore", target.position);
    expect(await recheckOreTarget(ctx, target)).toMatchObject({ status: "none", reason: "far" });
    expect(await approachOreTarget(ctx, target)).toMatchObject({ status: "approach", target });
    put("lava", p(9, -21));
    expect(await approachOreTarget(ctx, target)).toMatchObject({
      status: "none",
      reason: "unsafe",
    });
    put("air", p(9, -21));
    ctx.minecraft.probeDryPath = async (from, to) => [from, to];
    expect(await approachOreTarget(ctx, target)).toMatchObject({ status: "none", reason: "path" });
    world.inventorySummary = [{ name: "diamond_pickaxe", count: 1 }];
    expect(await approachOreTarget(ctx, target)).toMatchObject({ status: "none", reason: "tool" });
    put("deepslate_iron_ore", target.position);
    put("iron_ore", p(-2));
    expect(await approachOreTarget(ctx, target)).toMatchObject({
      status: "none",
      reason: "changed",
    });
    expect(charges).not.toContain("find_blocks");
  });
  it("cannot turn a read-only marker into a mining plan", async () => {
    const { ctx, put } = cave();
    const target = lockedIron(p(3));
    put("iron_ore", target.position);
    expect(await approachOreTarget(ctx, { ...target, pickaxe: "" })).toMatchObject({
      status: "none",
    });
    expect(await approachOreTarget({ ...ctx, readonly: true }, target)).toMatchObject({
      status: "none",
    });
    expect(await selectOreBatch({ ...ctx, readonly: true }, 5)).toMatchObject({ status: "none" });
  });
  it("checks a reachable ledge before consuming all probes on a missing floor", async () => {
    const { ctx, put } = cave("iron");
    const target = lockedIron(p(8, -21));
    put("iron_ore", target.position);
    ctx.minecraft.probeDryPath = async (from, to) => {
      if (to.z !== 0 || to.y !== -22 || to.x < 2) return "blocked";
      return [from, ...Array.from({ length: to.x }, (_, i) => p(i + 1, -22))];
    };
    expect(await selectOreBatch(ctx, 5)).toEqual({ status: "batch", targets: [target] });
    expect(await approachOreTarget(ctx, target)).toMatchObject({ status: "approach", target });
  });
  it("never switches the pickaxe or coordinates during a suspended lock inspection", async () => {
    const { ctx, put, world } = cave("iron");
    world.inventorySummary.push({ name: "diamond_pickaxe", count: 1 });
    const lock = { ...lockedIron(p(2)) };
    put("iron_ore", lock.position);
    const inspect = ctx.minecraft.inspectBlock;
    ctx.minecraft.inspectBlock = async (v) => {
      lock.pickaxe = "diamond_pickaxe";
      lock.position = p(9);
      return inspect(v);
    };
    expect(await approachOreTarget(ctx, lock)).toEqual({
      status: "ready",
      target: lockedIron(p(2)),
    });
  });
  it("never probes from a non-finite position or processes an undefined maximum", async () => {
    const { ctx, put, world, charges } = cave("iron");
    const lock = lockedIron(p(9, -22));
    put(lock.blockName, lock.position);
    expect(await selectOreBatch(ctx, undefined as unknown as number)).toMatchObject({
      status: "none",
    });
    world.botPosition.x = NaN;
    expect(await approachOreTarget(ctx, lock)).toMatchObject({ status: "none" });
    expect(charges).toHaveLength(0);
  });
});
