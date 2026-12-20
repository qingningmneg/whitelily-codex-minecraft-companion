import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { FindBlockOptions } from "mineflayer";
import { createRequire } from "node:module";
import { Vec3 } from "vec3";
import {
  MineflayerResourceReader,
  normalizeColumnCoordinate,
} from "../../src/minecraft/mineflayerResourceReader.js";
import type { SearchResourcesInput } from "../../src/resources/resourceTypes.js";
import { ServerInventoryMirror } from "../../src/minecraft/serverInventoryMirror.js";
import { createServerEvidenceFixture } from "../support/serverEvidenceFixture.js";
const require = createRequire(import.meta.url);
const input: SearchResourcesInput = {
  selector: { group: "iron_ore" },
  scope: "loaded",
  radius: null,
  maxResults: 1,
  cursor: null,
};

function fixture() {
  const registry = require("minecraft-data")("1.21.5");
  const Chunk = require("prismarine-chunk")("1.21.5");
  const World = require("prismarine-world")("1.21.5");
  const world = new World().sync;
  const chunk = new Chunk({ minY: -64, worldHeight: 384 });
  world.setColumn(5, -1, chunk, false);
  const bot = Object.assign(new EventEmitter(), {
    _client: Object.assign(new EventEmitter(), {
      write: (_name: string, _packet: unknown) => undefined,
    }),
    registry,
    world,
    game: { minY: -64, height: 384 },
    entity: { position: new Vec3(0, 64, 0) },
    blockAt: (p: Vec3) => world.getBlock(p),
  });
  world.setBlockStateId(new Vec3(80, -32, -16), registry.blocksByName.iron_ore.defaultState);
  const player = require("prismarine-windows")("1.21.5").createWindow(
    0,
    "minecraft:inventory",
    "fixture",
  );
  Object.assign(bot, { inventory: player, currentWindow: null });
  return {
    bot: bot as typeof bot & { inventory: typeof player; currentWindow: { id: number } | null },
    world,
  };
}

describe("Mineflayer resource reader public SDK boundary", () => {
  it("reads only loaded resource directions using the 1.21.5 block search across columns", () => {
    const { bot, world } = fixture();
    require("mineflayer/lib/plugins/blocks.js")(bot, { version: "1.21.5" });
    bot.entity.position = new Vec3(70.5, -32, -15.5);
    const reader = new MineflayerResourceReader(bot, () => true);
    const signal = new AbortController().signal;
    const p = new Vec3(80, -32, -16);
    try {
      reader.bindTurn("scout");
      for (const group of ["iron_ore", "coal_ore"] as const) {
        for (const name of [group, "deepslate_" + group]) {
          world.setBlockStateId(p, bot.registry.blocksByName[name].defaultState);
          expect(reader.resourceDirection({ group }, 9, signal)).toBeNull();
          expect(reader.resourceDirection({ group }, 24, signal)).toEqual({
            x: 80,
            y: -32,
            z: -16,
          });
        }
      }
      // An immature field must not fill the entire result window before a mature stalk.
      const wheat = bot.registry.blocksByName.wheat.minStateId;
      for (let x = 80; x < 87; x++)
        for (let z = -16; z < -11; z++) world.setBlockStateId(new Vec3(x, -32, z), wheat + 6);
      world.setBlockStateId(new Vec3(88, -32, -16), wheat + 7);
      expect(reader.resourceDirection({ group: "wheat" }, 24, signal)).toEqual({
        x: 80,
        y: -32,
        z: -16,
      });
      expect(reader.resourceDirection({ group: "mature_wheat" }, 24, signal)).toEqual({
        x: 88,
        y: -32,
        z: -16,
      });
      world.setBlockStateId(p, bot.registry.blocksByName.oak_log.defaultState);
      expect(reader.resourceDirection({ names: ["oak_log"] }, 24, signal)).toEqual({
        x: 80,
        y: -32,
        z: -16,
      });
      world.unloadColumn(5, -1);
      expect(reader.resourceDirection({ names: ["oak_log"] }, 24, signal)).toBeNull();
    } finally {
      reader.close();
    }
  });
  it("drops only the optional direction on a dense section timeout", () => {
    const { bot } = fixture();
    bot.entity.position = new Vec3(70.5, -32, -15.5);
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    let calls = 0;
    const sdk = Object.assign(bot, {
      findBlocks: ({ matching }: FindBlockOptions) => {
        if (typeof matching !== "function") throw new Error("expected a palette filter");
        const block = bot.blockAt(new Vec3(80, -32, -16));
        now.mockReturnValue(1300);
        for (let i = 0; i < 4096; i++) {
          calls++;
          matching(block);
        }
        return [new Vec3(80, -32, -16)];
      },
    });
    const reader = new MineflayerResourceReader(sdk, () => true);
    try {
      reader.bindTurn("scout");
      expect(reader.resourceDirection(input.selector, 24, new AbortController().signal)).toBeNull();
      expect(calls).toBeGreaterThan(0);
      expect(calls).toBeLessThan(4096);
    } finally {
      now.mockRestore();
      reader.close();
    }
  });
  it("checks the world and cancellation before and after an optional direction read", () => {
    const { bot } = fixture();
    bot.entity.position = new Vec3(70.5, -32, -15.5);
    let live = true;
    let queries = 0;
    const sdk = Object.assign(bot, {
      findBlocks: () => {
        queries++;
        live = false;
        return [new Vec3(80, -32, -16)];
      },
    });
    const reader = new MineflayerResourceReader(sdk, () => live);
    try {
      reader.bindTurn("scout");
      const read = (signal: AbortSignal) => reader.resourceDirection(input.selector, 24, signal);
      expect(() => read(AbortSignal.abort())).toThrow();
      expect(queries).toBe(0);
      expect(() => read(new AbortController().signal)).toThrow("RESOURCE_QUERY_UNAVAILABLE");
      expect(() => read(new AbortController().signal)).toThrow("RESOURCE_QUERY_UNAVAILABLE");
      expect(queries).toBe(1);
    } finally {
      reader.close();
    }
  });
  it("plans from one authenticated snapshot using registry recipes without game interaction", async () => {
    const f = fixture();
    const Recipe = require("prismarine-recipe")("1.21.5").Recipe;
    const bot = Object.assign(f.bot, { recipesAll: (id: number) => Recipe.find(id, null) });
    const evidence = createServerEvidenceFixture(bot, {
      inventory: () => ({
        slots: Array.from({ length: 41 }, (_, index) =>
          index === 0 ? { name: "minecraft:wheat", count: 6 } : null,
        ),
        menu: "inventory",
        grid: [null, null, null, null],
        cursor: null,
        complete: true,
      }),
    });
    const reader = new MineflayerResourceReader(bot, () => true, evidence.mirror, evidence.client);
    try {
      const result = await reader.craftingPlan(
        { itemName: "bread", count: 2, origin: "self_craft" },
        { confirmedCraftCount: 0 },
        new AbortController().signal,
      );
      expect(result).toMatchObject({ status: "planned", missing: [], additionalOutputRequired: 2 });
      expect(result.steps[0]).toMatchObject({
        itemName: "bread",
        producedCount: 2,
        requiresTable: true,
      });
      expect(evidence.requests.filter((request) => request.kind === "snapshot")).toHaveLength(1);
      expect(
        evidence.requests.every((request) => ["hello", "snapshot"].includes(request.kind)),
      ).toBe(true);
    } finally {
      reader.close();
      evidence.close();
    }
  });

  it("refuses a crafting plan when the observed world is replaced after snapshot publication", async () => {
    const f = fixture();
    const evidence = createServerEvidenceFixture(f.bot, {
      inventory: () => ({
        slots: Array.from({ length: 41 }, () => null),
        menu: "inventory",
        grid: [null, null, null, null],
        cursor: null,
        complete: true,
      }),
    });
    const reader = new MineflayerResourceReader(
      f.bot,
      () => true,
      evidence.mirror,
      evidence.client,
    );
    evidence.afterPublish("snapshot", () => {
      f.bot.world = new (require("prismarine-world")("1.21.5"))().sync;
    });
    try {
      await expect(
        reader.craftingPlan(
          { itemName: "bread", count: 1, origin: "have" },
          { confirmedCraftCount: null },
          new AbortController().signal,
        ),
      ).rejects.toThrow();
    } finally {
      reader.close();
      evidence.close();
    }
  });
  it("a reader end-event cleanup error cannot escape or block a later lifecycle listener", () => {
    const f = fixture();
    const reader = new MineflayerResourceReader(f.bot, () => true);
    const remove = f.bot.removeListener;
    f.bot.removeListener = function (event, callback) {
      if (event === "respawn") throw new Error("synthetic reader removal failure");
      return remove.call(this, event, callback);
    };
    let ended = false;
    f.bot.on("end", () => {
      ended = true;
    });
    expect(() => f.bot.emit("end")).not.toThrow();
    expect(ended).toBe(true);
    expect(f.world.listenerCount("blockUpdate")).toBe(0);
    reader.close();
  });
  it("closes only the exact observed world after the bot world reference is replaced", () => {
    const f = fixture();
    const reader = new MineflayerResourceReader(f.bot, () => true);
    const replacement = new (require("prismarine-world")("1.21.5"))().sync;
    const unrelated = () => {};
    replacement.on("blockUpdate", unrelated);
    f.bot.world = replacement;
    reader.close();
    expect(f.world.listenerCount("blockUpdate")).toBe(0);
    expect(f.world.listenerCount("chunkColumnUnload")).toBe(0);
    expect(replacement.listeners("blockUpdate")).toEqual([unrelated]);
  });
  it("replacing a borrowed reader preserves its passive observer without promoting raw facts to evidence", async () => {
    const f = fixture();
    const Item = require("prismarine-item")("1.21.5");
    const mirror = new ServerInventoryMirror(f.bot);
    let current = true;
    const oldReader = new MineflayerResourceReader(f.bot, () => current, mirror);
    const baseline = () =>
      f.bot._client.emit(
        "packet",
        {
          windowId: 0,
          stateId: 0,
          items: Array.from({ length: 46 }, () => Item.toNotch(null)),
          carriedItem: Item.toNotch(null),
        },
        { name: "window_items", state: "play" },
      );
    try {
      baseline();
      expect(mirror.view().complete).toBe(true);
      await expect(oldReader.inventory(new AbortController().signal)).rejects.toThrow(
        "RESOURCE_EVIDENCE_UNSUPPORTED",
      );
      current = false;
      oldReader.close();
      f.bot._client.emit("packet", {}, { name: "respawn", state: "play" });
      const nextReader = new MineflayerResourceReader(f.bot, () => true, mirror);
      try {
        expect(mirror.view().complete).toBe(false);
        baseline();
        expect(mirror.view().complete).toBe(true);
        await expect(nextReader.inventory(new AbortController().signal)).rejects.toThrow(
          "RESOURCE_EVIDENCE_UNSUPPORTED",
        );
        await expect(oldReader.inventory(new AbortController().signal)).rejects.toThrow(
          "RESOURCE_QUERY_UNAVAILABLE",
        );
      } finally {
        nextReader.close();
      }
    } finally {
      oldReader.close();
      mirror.close();
    }
  });
  it("refuses a local SDK inventory without a complete server baseline", async () => {
    const f = fixture();
    const Item = require("prismarine-item")("1.21.5");
    f.bot.inventory.updateSlot(9, new Item(f.bot.registry.itemsByName.bread.id, 3));
    const reader = new MineflayerResourceReader(f.bot, () => true);
    try {
      await expect(reader.inventory(new AbortController().signal)).rejects.toThrow(
        "RESOURCE_EVIDENCE_UNSUPPORTED",
      );
    } finally {
      reader.close();
    }
  });
  it("keeps passive raw holdings separate from SDK predictions, but neither authorizes a production read", async () => {
    const f = fixture();
    const Item = require("prismarine-item")("1.21.5");
    const mirror = new ServerInventoryMirror(f.bot);
    const reader = new MineflayerResourceReader(f.bot, () => true, mirror);
    try {
      const items = Array.from({ length: 46 }, () => Item.toNotch(null));
      items[9] = Item.toNotch(new Item(f.bot.registry.itemsByName.bread.id, 1));
      f.bot._client.emit(
        "packet",
        { windowId: 0, stateId: 1, items, carriedItem: Item.toNotch(null) },
        { name: "window_items", state: "play" },
      );
      f.bot.inventory.updateSlot(9, new Item(f.bot.registry.itemsByName.bread.id, 64));
      const view = mirror.view();
      expect(view.items).toEqual([{ name: "bread", count: 1 }]);
      expect(view.complete).toBe(true);
      f.bot._client.write("window_click", {
        windowId: 0,
        stateId: 1,
        slot: 9,
        mode: 0,
        changedSlots: [{ location: 9 }],
        cursorItem: Item.toNotch(new Item(f.bot.registry.itemsByName.bread.id, 1)),
      });
      expect(mirror.view().complete).toBe(false);
      // An unrelated gift cannot confirm the pending result/cursor transfer.
      f.bot._client.emit(
        "packet",
        { slotId: 10, contents: Item.toNotch(new Item(f.bot.registry.itemsByName.bread.id, 2)) },
        { name: "set_player_inventory", state: "play" },
      );
      expect(mirror.view().complete).toBe(false);
      items[9] = Item.toNotch(null);
      items[10] = Item.toNotch(new Item(f.bot.registry.itemsByName.bread.id, 2));
      f.bot._client.emit(
        "packet",
        { windowId: 0, stateId: 2, items, carriedItem: Item.toNotch(null) },
        { name: "window_items", state: "play" },
      );
      expect(mirror.view()).toMatchObject({
        items: [{ name: "bread", count: 2 }],
        complete: false,
      });
      await expect(reader.inventory(new AbortController().signal)).rejects.toThrow(
        "RESOURCE_EVIDENCE_UNSUPPORTED",
      );
    } finally {
      reader.close();
      mirror.close();
    }
  });
  it("maps passive 1.21.5 player slots without relying on SDK container slots", async () => {
    const f = fixture();
    const Item = require("prismarine-item")("1.21.5");
    const mirror = new ServerInventoryMirror(f.bot);
    try {
      f.bot._client.emit(
        "packet",
        {
          windowId: 0,
          stateId: 1,
          items: Array.from({ length: 46 }, () => Item.toNotch(null)),
          carriedItem: Item.toNotch(null),
        },
        { name: "window_items", state: "play" },
      );
      f.bot._client.emit(
        "packet",
        {
          slotId: 0,
          contents: Item.toNotch(new Item(f.bot.registry.itemsByName.wheat_seeds.id, 4)),
        },
        { name: "set_player_inventory", state: "play" },
      );
      f.bot._client.emit(
        "packet",
        {
          slotId: 36,
          contents: Item.toNotch(new Item(f.bot.registry.itemsByName.iron_boots.id, 1)),
        },
        { name: "set_player_inventory", state: "play" },
      );
      f.bot._client.emit(
        "packet",
        { slotId: 40, contents: Item.toNotch(new Item(f.bot.registry.itemsByName.shield.id, 1)) },
        { name: "set_player_inventory", state: "play" },
      );
      const view = mirror.view();
      expect(view.items).toEqual([{ name: "wheat_seeds", count: 4 }]);
      expect(view.equipment).toEqual([
        { name: "iron_boots", count: 1, destination: "feet" },
        { name: "shield", count: 1, destination: "offhand" },
      ]);
    } finally {
      mirror.close();
    }
  });
  it("finds mature wheat from the real 1.21.5 SDK string-valued age", async () => {
    const f = fixture();
    f.world.setBlockStateId(
      new Vec3(80, -32, -16),
      f.bot.registry.blocksByName.wheat.minStateId + 7,
    );
    const reader = new MineflayerResourceReader(f.bot, () => true);
    try {
      const wheatInput = { ...input, selector: { group: "mature_wheat" as const } };
      let page = await reader.searchResources(wheatInput, new AbortController().signal);
      while (page.nextCursor && !page.candidates.length)
        page = await reader.searchResources(
          { ...wheatInput, cursor: page.nextCursor },
          new AbortController().signal,
        );
      expect(page.candidates).toHaveLength(1);
      expect(page.candidates[0]).toMatchObject({ blockName: "wheat", properties: { age: "7" } });
    } finally {
      reader.close();
    }
  });
  it("does not infer inventory support from an SDK window ID without Bridge evidence", async () => {
    const f = fixture();
    f.bot.currentWindow = { id: 1 };
    const reader = new MineflayerResourceReader(f.bot, () => true);
    await expect(reader.inventory(new AbortController().signal)).rejects.toThrow(
      "RESOURCE_EVIDENCE_UNSUPPORTED",
    );
    reader.close();
  });
  it("rejects a batch when an earlier candidate changes during a later assessment await", async () => {
    const f = fixture();
    const reader = new MineflayerResourceReader(f.bot, () => true);
    const refs: string[] = [];
    for (let i = 0; i < 2; i++) {
      let page = await reader.searchResources(input, new AbortController().signal);
      while (page.nextCursor && !page.candidates.length)
        page = await reader.searchResources(
          { ...input, cursor: page.nextCursor },
          new AbortController().signal,
        );
      refs.push(page.candidates[0]!.candidateId);
    }
    const original = reader.inspectCandidate.bind(reader);
    let calls = 0;
    reader.inspectCandidate = async (id, signal) => {
      const result = await original(id, signal);
      if (++calls === 4)
        f.world.setBlockStateId(
          new Vec3(80, -32, -16),
          f.bot.registry.blocksByName.air.defaultState,
        );
      return result;
    };
    await expect(reader.assessResources(refs, new AbortController().signal)).rejects.toThrow(
      "RESOURCE_REFERENCE_STALE",
    );
    reader.close();
  });
  it("normalizes actual numeric string and negative column coordinates strictly", () => {
    for (const value of ["-5", -5]) expect(normalizeColumnCoordinate(value)).toBe(-5);
    for (const value of [
      -562949953421312,
      "",
      " 5",
      "1.5",
      "0x10",
      "1e3",
      Infinity,
      NaN,
      null,
      "99999999999999999",
    ])
      expect(() => normalizeColumnCoordinate(value)).toThrow("RESOURCE_QUERY_UNAVAILABLE");
  });
  it("finds real SDK loaded underground blocks and detaches listeners on close", async () => {
    const f = fixture();
    const before = f.world.listenerCount("blockUpdate");
    const reader = new MineflayerResourceReader(f.bot, () => true);
    let page = await reader.searchResources(input, new AbortController().signal);
    while (page.nextCursor && !page.candidates.length)
      page = await reader.searchResources(
        { ...input, cursor: page.nextCursor },
        new AbortController().signal,
      );
    expect(page.candidates[0]).toMatchObject({
      blockName: "iron_ore",
      position: { x: 80, y: -32, z: -16 },
    });
    expect(f.world.listenerCount("blockUpdate")).toBe(before + 1);
    reader.close();
    expect(f.world.listenerCount("blockUpdate")).toBe(before);
    expect(f.world.listenerCount("chunkColumnUnload")).toBe(0);
  });
  it("preserves radius-query references through updates in unrelated columns", async () => {
    const f = fixture();
    const Chunk = require("prismarine-chunk")("1.21.5");
    f.world.setColumn(100, 0, new Chunk({ minY: -64, worldHeight: 384 }), false);
    const reader = new MineflayerResourceReader(f.bot, () => true);
    const bounded = { ...input, radius: 128 };
    let page = await reader.searchResources(bounded, new AbortController().signal);
    while (page.nextCursor && !page.candidates.length)
      page = await reader.searchResources(
        { ...bounded, cursor: page.nextCursor },
        new AbortController().signal,
      );
    const ref = page.candidates[0]!.candidateId;
    f.world.setBlockStateId(new Vec3(1600, 64, 0), f.bot.registry.blocksByName.stone.defaultState);
    expect(await reader.inspectCandidate(ref, new AbortController().signal)).toMatchObject({
      blockName: "iron_ore",
    });
    f.world.unloadColumn(100, 0);
    expect(await reader.inspectCandidate(ref, new AbortController().signal)).toMatchObject({
      blockName: "iron_ore",
    });
    reader.close();
  });
  it("makes actual SDK block changes and chunk unload invalidate references", async () => {
    const f = fixture();
    const reader = new MineflayerResourceReader(f.bot, () => true);
    let page = await reader.searchResources(input, new AbortController().signal);
    while (page.nextCursor && !page.candidates.length)
      page = await reader.searchResources(
        { ...input, cursor: page.nextCursor },
        new AbortController().signal,
      );
    const ref = page.candidates[0]!.candidateId;
    f.world.setBlockStateId(new Vec3(80, -32, -16), f.bot.registry.blocksByName.air.defaultState);
    await expect(reader.inspectCandidate(ref, new AbortController().signal)).rejects.toThrow(
      "RESOURCE_REFERENCE_STALE",
    );
    f.world.unloadColumn(5, -1);
    expect((await reader.searchResources(input, new AbortController().signal)).candidates).toEqual(
      [],
    );
    reader.close();
  });
});
