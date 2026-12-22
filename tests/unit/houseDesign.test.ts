import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { designHouse, type HouseSpec, type HouseVoxel } from "../../src/companion/houseDesign.js";

const data = createRequire(import.meta.url)("minecraft-data")("1.21.5");
const styles = ["starter", "cottage", "chalet", "modern", "sakura"] as const;
const plain: HouseSpec = {
  width: 15,
  depth: 16,
  height: 12,
  style: "cottage",
  chimney: false,
  skylight: false,
  balcony: false,
  garden: false,
};
const flowers = new Set(["poppy", "oxeye_daisy"]);

function inspect(spec: HouseSpec, plan: HouseVoxel[]) {
  const { width, depth, height } = spec;
  const placed = new Map<number, string>();
  const materials = new Set<string>();
  const key = (x: number, y: number, z: number) => x + z * 32 + y * 1024;
  const at = (x: number, y: number, z: number) => placed.get(key(x, y, z));
  let layer = 0;
  for (const { x, y, z, block } of plan) {
    const k = key(x, y, z);
    if (
      ![x, y, z].every(Number.isInteger) ||
      x < 0 ||
      y < layer ||
      z < 0 ||
      x >= width ||
      y >= height ||
      z >= depth ||
      placed.has(k)
    )
      throw Error("Invalid, repeated or out-of-order voxel " + [x, y, z, block]);
    if (y && ![k - 1024, k + 1, k - 1, k + 32, k - 32].some((n) => placed.has(n)))
      throw Error("Unsupported placement " + [x, y, z, block]);
    if (flowers.has(block) && at(x, y - 1, z) !== "moss_block") throw Error("Unplanted flower");
    materials.add(block);
    layer = y;
    placed.set(k, block);
  }
  expect(layer).toBe(height - 1);
  for (const name of materials) {
    const block = data.blocksByName[name];
    if (
      !data.itemsByName[name] ||
      !block ||
      name.includes(":") ||
      (!flowers.has(name) && block.boundingBox !== "block") ||
      block.states.some((state: { name: string }) => state.name !== "axis") ||
      /sand$|gravel|powder|redstone/.test(name)
    )
      throw Error("Not a supported vanilla building material " + name);
  }
  expect(plan.filter((v) => v.y === 0)).toHaveLength(width * depth);
  expect(plan.some((v) => v.y === 2 && v.block.endsWith("glass"))).toBe(true);
  const center = Math.floor((width - 1) / 2);
  for (let z = depth - 1; z >= 2; z--)
    for (let y = 1; y <= 2; y++)
      if (at(center, y, z)) throw Error("Blocked central aisle " + [center, y, z]);
  expect(at(center, 1, 1)).toBeDefined();
  if (spec.skylight)
    expect(
      plan.some(
        (v) => v.y > 2 && v.block === "glass" && v.x === center && v.z > 1 && v.z < depth - 2,
      ),
    ).toBe(true);
  if (spec.garden) expect(plan.some((v) => flowers.has(v.block))).toBe(true);
  if (spec.balcony) {
    const front = depth - (depth >= 13 ? 4 : 3),
      start = center - Math.min(3, center - 1);
    function footing(x: number, y: number, z: number) {
      if (!at(x, y, z) || at(x, y + 1, z) || at(x, y + 2, z))
        throw Error("No headroom at " + [x, y, z]);
    }
    if (!at(start + 1, 4, depth - 1)) {
      for (let step = 1; step <= 3; step++) footing(start - 2 + step, step, depth - 1);
    } else {
      for (let step = 1; step <= 3; step++) footing(start + 1, step, front - 5 + step);
      for (let x = start + 1; x <= center; x++) footing(x, 3, front - 2);
      for (let z = front - 1; z < depth - 1; z++) footing(center, 3, z);
    }
    footing(center, 3, front + 1);
  }
  return at;
}

describe("buildable house designs", () => {
  it.each(styles)("keeps the %s envelope supported for every option mask", (style) => {
    for (const [width, depth, height] of [
      [7, 7, 6],
      [8, 8, 7],
      [7, 25, 20],
      [25, 7, 6],
      [15, 16, 12],
      [16, 15, 11],
      [25, 25, 20],
    ] as const) {
      const variants = new Set<string>();
      for (let mask = 0; mask < 16; mask++) {
        const spec = {
          style,
          width,
          depth,
          height,
          chimney: !!(mask & 1),
          skylight: !!(mask & 2),
          garden: !!(mask & 4),
          balcony: !!(mask & 8),
        };
        const plan = designHouse(spec);
        inspect(spec, plan);
        variants.add(JSON.stringify(plan));
      }
      expect(variants.size).toBe(16);
    }
  });
  it("uses at most 110 basic survival items for the smallest starter house", () => {
    const plan = designHouse({ ...plain, style: "starter", width: 7, depth: 7, height: 6 });
    expect(plan.length).toBeLessThanOrEqual(110);
    expect(new Set(plan.map((v) => v.block))).toEqual(new Set(["oak_planks", "oak_log", "glass"]));
  });
  it("varies roof profiles rather than just recoloring a template", () => {
    const shapes = styles.map((style) => {
      const spec = { ...plain, style };
      const plan = designHouse(spec);
      expect(plan).toEqual(designHouse(spec));
      const tops = new Array(spec.width * spec.depth).fill(0);
      for (const v of plan) tops[v.x + v.z * spec.width] = v.y;
      return tops.join(",");
    });
    expect(new Set(shapes).size).toBe(styles.length);
  });
  it.each(styles)(
    "gives %s a glazed roof, a chimney and a balcony over the front path",
    (style) => {
      const spec = { ...plain, style, skylight: true, chimney: true, balcony: true, garden: true };
      const at = inspect(spec, designHouse(spec));
      expect(at(13, 11, 1)).toBe("stone_bricks");
      const skylight = Array.from({ length: 11 }, (_, i) => at(7, i + 1, 3)).filter(Boolean);
      expect(skylight.length).toBeGreaterThan(0);
      expect(skylight.every((v) => v === "glass")).toBe(true);
      expect(at(7, 3, 14)).toBeDefined();
      expect(at(7, 4, 14)).toBeUndefined();
      expect(at(7, 5, 14)).toBeUndefined();
      for (let z = 10; z <= 14; z++) for (const y of [4, 5]) expect(at(7, y, z)).toBeUndefined();
    },
  );
  it("rejects malformed dimensions and unknown styles before generating", () => {
    for (const invalid of [
      { width: NaN },
      { width: 7.2 },
      { width: 6 },
      { width: 26 },
      { depth: Infinity },
      { depth: 6 },
      { depth: 26 },
      { height: 5 },
      { height: 21 },
      { style: "castle" },
    ])
      expect(() => designHouse({ ...plain, ...invalid } as HouseSpec)).toThrow(RangeError);
  });
});
