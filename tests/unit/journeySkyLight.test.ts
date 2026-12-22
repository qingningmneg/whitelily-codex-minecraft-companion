import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect, it, vi } from "vitest";
import { journeyCell } from "../../src/minecraft/explorationNavigation.js";

it("permits only dry leaf litter with no collision shape on a landing", () => {
  const block = {
    name: "leaf_litter",
    boundingBox: "empty",
    shapes: [] as number[][],
    skyLight: 15,
    isWaterlogged: false,
  };
  const bot = { blockAt: () => block } as unknown as Bot;
  expect(journeyCell(bot, point)?.clear).toBe(true);
  block.shapes = [[0, 0, 0, 1, 0.1, 1]];
  expect(journeyCell(bot, point)?.clear).toBe(false);
  block.shapes = [];
  block.isWaterlogged = true;
  expect(journeyCell(bot, point)).toBeUndefined();
});

const point = new Vec3(-407, 64, 391);
function fakeBot(column: unknown, skyLight: number) {
  const blockAt = vi.fn(() => ({
    name: "stone",
    boundingBox: "block",
    shapes: [[0, 0, 0, 1, 1, 1]],
    skyLight,
  }));
  const bot = { world: { getColumnAt: () => column }, blockAt } as unknown as Bot;
  return { bot, blockAt };
}

it("reads all sixteen network sky nibbles at negative world coordinates without mirroring blocks", () => {
  const Chunk = createRequire(import.meta.url)("prismarine-chunk")("1.21.5");
  const column = new Chunk({ minY: -64, worldHeight: 384 });
  if (!("loadParsedLight" in column) || !column.loadParsedLight)
    throw Error("missing network codec");
  const sky = Buffer.alloc(2048);
  const row = (point.z & 15) * 8;
  for (let i = 0; i < 8; i++) sky[row + i] = i * 2 + ((i * 2 + 1) << 4);
  column.loadParsedLight([sky], [], [[0, 1 << 9]], [[0, 0]], [[0, 0]], [[0, 0]]);
  const write = vi.spyOn(column, "loadParsedLight");
  for (let x = -416; x < -400; x++) {
    const p = new Vec3(x, point.y, point.z);
    const local = new Vec3(x & 15, p.y, p.z & 15);
    const { bot, blockAt } = fakeBot(column, column.getSkyLight(local));
    expect(journeyCell(bot, p)).toEqual({ name: "stone", ground: true, clear: false, sky: x & 15 });
    expect(blockAt).toHaveBeenCalledExactlyOnceWith(p, false);
  }
  expect(write).not.toHaveBeenCalled();
});

it("detects a fixed network codec once per constructor and leaves correct sky values intact", () => {
  const count = vi.fn();
  class Correct {
    data: Buffer = Buffer.alloc(2048);
    loadParsedLight([data]: Buffer[]) {
      this.data = data!;
      count();
    }
    getSkyLight(p: Vec3) {
      return (this.data[p.x >> 1]! >> ((p.x & 1) * 4)) & 15;
    }
  }
  for (const raw of [15, 6, 0]) {
    const { bot } = fakeBot(new Correct(), raw);
    expect(journeyCell(bot, point)?.sky).toBe(raw);
  }
  expect(count).toHaveBeenCalledOnce();
});

it("does not infer an open exit from an unknown or failing network light codec", () => {
  class Unknown {
    loadParsedLight() {}
    getSkyLight() {
      return 15;
    }
  }
  class Failing extends Unknown {
    override loadParsedLight() {
      throw Error("incompatible codec");
    }
  }
  for (const column of [new Unknown(), new Failing()]) {
    expect(journeyCell(fakeBot(column, 15).bot, point)).toBeUndefined();
  }
});

it("keeps ordinary non-network terrain reads working", () => {
  const { blockAt } = fakeBot(undefined, 12);
  expect(journeyCell({ blockAt } as unknown as Bot, point)?.sky).toBe(12);
});
