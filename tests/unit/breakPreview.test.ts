import { describe, it, expect, vi } from "vitest";
import type { Bot } from "mineflayer";
import { BreakPreviewChannel } from "../../src/minecraft/breakPreview.js";

const block = (y = 67, blockName = "oak_log") => ({ position: { x: 12, y, z: -15 }, blockName });
function fixture() {
  const channel = new BreakPreviewChannel();
  const write = vi.fn();
  const source = { name: "oak_log", stateId: 10 };
  const blockAt = vi.fn(() => source as typeof source | null);
  const bot = { _client: { write }, game: { dimension: "overworld" }, world: {}, blockAt };
  let live = true;
  const begin = (blocks = [block()]) => channel.begin(bot as unknown as Bot, blocks, () => live);
  const packet = (n: number) => {
    const [name, packet] = write.mock.calls[n]!;
    expect(name).toBe("custom_payload");
    expect(packet.channel).toBe("whitelily:break_preview_v1");
    expect(Buffer.isBuffer(packet.data)).toBe(true);
    return JSON.parse(packet.data.toString("utf8"));
  };
  return {
    begin,
    bot,
    source,
    packet,
    write,
    invalidate: () => {
      live = false;
    },
  };
}

describe("break preview transport", () => {
  it("writes only validated cells, snapshots the selection and preserves namespace", () => {
    const t = fixture();
    const trunk = [block(67), block(68, "minecraft:oak_log"), block(67)];
    const h = t.begin(trunk)!;
    const expected = {
      v: 1,
      dimension: "minecraft:overworld",
      blocks: [
        { x: 12, y: 67, z: -15, blockId: "minecraft:oak_log" },
        { x: 12, y: 68, z: -15, blockId: "minecraft:oak_log" },
      ],
    };
    expect(t.packet(0)).toEqual(expected);
    trunk[0]!.position.x = 50;
    expect(h.refresh()).toBe(true);
    expect(t.packet(1)).toEqual(expected);
    h.clear();
    h.clear();
    expect(h.refresh()).toBe(false);
    expect(t.packet(2)).toEqual({ ...expected, blocks: [] });
    expect(t.write).toHaveBeenCalledTimes(3);
  });
  it("supports nonstandard namespaced dimensions and loaded blocks", () => {
    const t = fixture();
    t.bot.game.dimension = "example:region/forest";
    t.source.name = "example:pine_log";
    const h = t.begin([block(1, "example:pine_log")]);
    expect(h).toBeDefined();
    expect(t.packet(0).dimension).toBe("example:region/forest");
    expect(t.packet(0).blocks[0].blockId).toBe("example:pine_log");
  });
  it.each(["session", "world", "dimension", "transport"] as const)(
    "refuses stale %s and never clears through another world",
    (key) => {
      const t = fixture();
      const h = t.begin()!;
      if (key === "session") t.invalidate();
      if (key === "world") t.bot.world = {};
      if (key === "dimension") t.bot.game.dimension = "the_nether";
      if (key === "transport") t.bot._client = { write: vi.fn() };
      expect(h.refresh()).toBe(false);
      h.clear();
      expect(t.write).toHaveBeenCalledTimes(1);
      if (key === "transport") expect(t.bot._client.write).not.toHaveBeenCalled();
    },
  );
  it("older handles cannot replace or clear a new selection", () => {
    const t = fixture();
    const a = t.begin()!,
      b = t.begin([block(22)])!;
    expect(a.refresh()).toBe(false);
    a.clear();
    expect(t.write).toHaveBeenCalledTimes(2);
    expect(t.packet(1).blocks[0].y).toBe(22);
    expect(b.refresh()).toBe(true);
    b.clear();
    expect(t.packet(3).blocks).toEqual([]);
  });
  it.each(["changed", "state", "unloaded", "exception"] as const)(
    "retires the whole selection if any cell is %s",
    (change) => {
      const t = fixture();
      const h = t.begin([block(67), block(68)])!;
      t.bot.blockAt.mockReturnValueOnce(t.source);
      if (change === "changed") t.bot.blockAt.mockReturnValueOnce({ name: "stone", stateId: 18 });
      if (change === "state") t.bot.blockAt.mockReturnValueOnce({ name: "oak_log", stateId: 11 });
      if (change === "unloaded") t.bot.blockAt.mockReturnValueOnce(null);
      if (change === "exception")
        t.bot.blockAt.mockImplementationOnce(() => {
          throw Error("no chunk");
        });
      expect(h.refresh()).toBe(false);
      expect(t.packet(1).blocks).toEqual([]);
      expect(h.refresh()).toBe(false);
      h.clear();
      expect(t.write).toHaveBeenCalledTimes(2);
    },
  );
  it("rejects invalid or missing blocks without showing a partial plan", () => {
    const t = fixture();
    for (const invalid of [
      [],
      [block(1.5)],
      [block(9000)],
      [block(NaN)],
      [block(10, "birch_log")],
      [block(), block(67, "birch_log")],
      Array.from({ length: 33 }, (_, n) => block(n)),
    ])
      expect(t.begin(invalid)).toBeUndefined();
    for (const name of ["air", "void_air", "cave_air", "A", "x\nz", "foo:foo:bar"]) {
      t.source.name = name;
      expect(t.begin([block(3, name)])).toBeUndefined();
    }
    t.source.name = "oak_log";
    t.bot.blockAt.mockReturnValueOnce(t.source).mockReturnValueOnce(null);
    expect(t.begin([block(2), block(3)])).toBeUndefined();
    t.bot.game.dimension = "";
    expect(t.begin()).toBeUndefined();
    expect(t.write).not.toHaveBeenCalled();
  });
  it("rejects oversized payloads even below the target count limit", () => {
    const t = fixture();
    t.source.name = "a".repeat(120);
    expect(t.begin(Array.from({ length: 32 }, (_, n) => block(n, t.source.name)))).toBeUndefined();
    expect(t.write).not.toHaveBeenCalled();
  });
  it("does not leak a broken transport into confirmation logic", () => {
    const t = fixture();
    const h = t.begin()!;
    t.write.mockImplementation(() => {
      throw Error("closed");
    });
    expect(h.refresh()).toBe(false);
    h.clear();
    expect(t.begin()).toBeUndefined();
  });
});
