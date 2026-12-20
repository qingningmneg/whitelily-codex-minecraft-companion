import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { ServerInventoryMirror } from "../../src/minecraft/serverInventoryMirror.js";
import { OperationWriterFence } from "../../src/minecraft/operationWriterFence.js";
const require = createRequire(import.meta.url);
function fixture(acceptedWrites = false) {
  const registry = require("minecraft-data")("1.21.5");
  const Item = require("prismarine-item")("1.21.5");
  const writes: unknown[] = [];
  const client = Object.assign(new EventEmitter(), {
    write: (name: string, packet: unknown) => {
      writes.push([name, packet]);
    },
  });
  const bot = Object.assign(new EventEmitter(), { registry, _client: client });
  const original = client.write;
  const fence = acceptedWrites
    ? new OperationWriterFence(client, {
        now: () => 0,
        isSessionCurrent: () => true,
        onRejectedWrite: () => {},
      })
    : undefined;
  const fencedWrite = client.write;
  const mirror = new ServerInventoryMirror(bot, fence);
  const slot = (name: string | null, count = 1) =>
    Item.toNotch(name ? new Item(registry.itemsByName[name].id, count) : null);
  const frame = (name: string, packet: unknown) =>
    client.emit("packet", packet, { name, state: "play" });
  const baseline = (stateId = 1, carriedItem = slot(null)) =>
    frame("window_items", {
      windowId: 0,
      stateId,
      items: Array.from({ length: 46 }, () => slot(null)),
      carriedItem,
    });
  return { bot, client, writes, original, mirror, slot, frame, baseline, fence, fencedWrite };
}
describe("server-backed inventory boundary (automated protocol fixtures)", () => {
  it("compares bridge and SDK slots before a transfer, including hotbar remapping", () => {
    const f = fixture();
    f.mirror.close();
    const snapshot = {
      inventory: {
        slots: Array(41).fill(null),
        cursor: null,
        complete: true,
        menu: "inventory",
        grid: Array(4).fill(null),
      },
    };
    snapshot.inventory.slots[0] = { name: "minecraft:cooked_cod", count: 2 };
    snapshot.inventory.slots[14] = { name: "diamond", count: 2 };
    const evidence = {
      ownsSnapshot: (s: unknown) => s === snapshot,
    } as unknown as import("../../src/minecraft/resourceEvidenceClient.js").ResourceEvidenceClient;
    const mirror = new ServerInventoryMirror(f.bot, undefined, evidence);
    const local = Array(46).fill(null);
    local[36] = { name: "cooked_cod", count: 2 };
    local[14] = { name: "diamond", count: 2 };
    expect(mirror.matchesPlayerSlots(local)).toBe(false);
    mirror.installSnapshot(snapshot);
    expect(mirror.matchesPlayerSlots(local)).toBe(true);
    snapshot.inventory.menu = "crafting";
    expect(mirror.matchesPlayerSlots(local)).toBe(false);
    snapshot.inventory.menu = "inventory";
    [local[14], local[36]] = [local[36], local[14]];
    expect(mirror.matchesPlayerSlots(local)).toBe(false);
    mirror.close();
  });

  it("an end-event cleanup failure cannot escape its emitter or block later lifecycle listeners", () => {
    const f = fixture();
    f.mirror.close();
    const mirror = new ServerInventoryMirror(f.bot, {
      subscribeAcceptedWrites: () => () => {
        throw new Error("unsubscribe failed");
      },
    });
    let ended = false;
    f.bot.on("end", () => {
      ended = true;
    });
    expect(() => f.bot.emit("end")).not.toThrow();
    expect(ended).toBe(true);
    expect(() => mirror.view()).toThrow("RESOURCE_QUERY_UNAVAILABLE");
  });
  it("still removes its listeners when an accepted-stream unsubscribe throws", () => {
    const f = fixture();
    f.mirror.close();
    const mirror = new ServerInventoryMirror(f.bot, {
      subscribeAcceptedWrites: () => () => {
        throw new Error("unsubscribe failed");
      },
    });
    expect(() => mirror.close()).toThrow("unsubscribe failed");
    expect(f.client.listenerCount("packet")).toBe(0);
    expect(f.bot.listenerCount("respawn")).toBe(0);
    expect(f.bot.listenerCount("end")).toBe(0);
  });
  it("closes the exact observed client without removing a replacement client's observer", () => {
    const f = fixture(true);
    const replacement = Object.assign(new EventEmitter(), { write: () => {} });
    const unrelated = () => {};
    replacement.on("packet", unrelated);
    f.bot._client = replacement;
    f.mirror.close();
    expect(f.client.listenerCount("packet")).toBe(0);
    expect(replacement.listeners("packet")).toEqual([unrelated]);
    f.fence!.close();
  });
  it("keeps the accepted-write subscription across initial login and removes it only on close", () => {
    const f = fixture(true);
    f.frame("login", {});
    f.baseline();
    const cap = f.fence!.open(
      { taskLease: null, worldGeneration: 1, actionDeadlineAt: 100, isLive: () => true },
      "1",
    );
    f.fence!.run(cap, () => f.client.write("held_item_slot", { slotId: 1 }));
    expect(f.mirror.view().complete).toBe(false);
    f.fence!.revoke(cap);
    f.mirror.close();
    f.fence!.close();
  });
  it("subscribes to accepted writes without installing another transport hook or counting denied writes", () => {
    const f = fixture(true);
    try {
      expect(f.client.write).toBe(f.fencedWrite);
      f.baseline();
      f.client.write("window_click", { windowId: 0, slot: 9, mode: 0, changedSlots: [] });
      expect(f.writes).toEqual([]);
      expect(f.mirror.view().complete).toBe(true);
      const cap = f.fence!.open(
        { taskLease: null, worldGeneration: 1, actionDeadlineAt: 100, isLive: () => true },
        "1",
      );
      f.fence!.run(cap, () =>
        f.client.write("window_click", { windowId: 0, slot: 9, mode: 0, changedSlots: [] }),
      );
      expect(f.writes).toHaveLength(1);
      expect(f.fence!.revision()).toBe(1n);
      expect(f.mirror.view().complete).toBe(false);
      f.fence!.revoke(cap);
      f.mirror.close();
      expect(f.client.write).toBe(f.fencedWrite);
    } finally {
      f.mirror.close();
      f.fence!.close();
    }
  });
  it("accepts the real 32767-to-zero container version wrap without treating it as a craft ACK", () => {
    const f = fixture();
    try {
      f.baseline(32767);
      f.baseline(0);
      expect(f.mirror.view().complete).toBe(true);
      f.frame("set_player_inventory", { slotId: 9, contents: f.slot("bread", 3) });
      expect(f.mirror.view().items).toEqual([{ name: "bread", count: 3 }]);
    } finally {
      f.mirror.close();
    }
  });
  it("does not let a delayed full snapshot acknowledge closing a container", () => {
    const f = fixture();
    try {
      f.baseline();
      f.frame("open_window", { windowId: 1, inventoryType: 11 });
      f.client.write("close_window", { windowId: 1 });
      f.baseline(2);
      expect(f.mirror.view().complete).toBe(false);
    } finally {
      f.mirror.close();
    }
  });
  it("does not treat delayed pre-write full snapshots as a post-operation acknowledgement", () => {
    const f = fixture();
    try {
      f.baseline(1);
      f.frame("set_player_inventory", { slotId: 9, contents: f.slot("bread", 3) });
      f.client.write("window_click", {
        windowId: 0,
        stateId: 1,
        slot: 9,
        mode: 0,
        changedSlots: [{ location: 9 }],
      });
      // It was sent before the click; later arrival (even a higher container version
      // due to an unrelated gift) is not an acknowledgement of that click.
      f.baseline(1);
      expect(f.mirror.view().complete).toBe(false);
      f.baseline(2);
      f.frame("set_cursor_item", { contents: f.slot(null) });
      expect(f.mirror.view().complete).toBe(false);
    } finally {
      f.mirror.close();
    }
  });
  it("keeps the early observer alive through initial login and world changes, clearing the old baseline", () => {
    const f = fixture();
    try {
      f.frame("login", {});
      f.baseline();
      expect(f.mirror.view().complete).toBe(true);
      f.frame("set_player_inventory", { slotId: 9, contents: f.slot("bread", 3) });
      expect(f.mirror.view().items).toEqual([{ name: "bread", count: 3 }]);
      f.frame("respawn", {});
      f.bot.emit("respawn");
      expect(f.mirror.view()).toMatchObject({ items: [], complete: false });
      f.baseline(0);
      expect(f.mirror.view()).toMatchObject({ items: [], complete: true });
    } finally {
      f.mirror.close();
    }
  });
  it("does not certify partial rows, unknown cursor, or nonempty cursor", () => {
    const f = fixture();
    try {
      f.frame("set_player_inventory", { slotId: 9, contents: f.slot("bread", 3) });
      expect(f.mirror.view()).toMatchObject({
        items: [{ name: "bread", count: 3 }],
        complete: false,
      });
      f.baseline(1, f.slot("bread", 1));
      expect(f.mirror.view().complete).toBe(false);
      f.frame("set_cursor_item", { contents: f.slot(null) });
      expect(f.mirror.view().complete).toBe(true);
      f.client.write("window_click", {
        windowId: 0,
        stateId: 1,
        slot: 0,
        mode: 0,
        changedSlots: [],
      });
      f.frame("set_slot", { windowId: 0, stateId: 2, slot: 9, item: f.slot("bread", 3) });
      f.frame("set_cursor_item", { contents: f.slot(null) });
      // Output and consumed crafting grid are still unconfirmed; an inventory gift is insufficient.
      expect(f.mirror.view().complete).toBe(false);
    } finally {
      f.mirror.close();
    }
  });
  it("never imports non-player windows or SDK close-window copies into player holdings", () => {
    const f = fixture();
    try {
      f.baseline();
      f.frame("open_window", { windowId: 1, inventoryType: 11 });
      f.frame("window_items", {
        windowId: 1,
        stateId: 2,
        items: Array.from({ length: 46 }, () => f.slot("bread", 64)),
        carriedItem: f.slot(null),
      });
      expect(() => f.mirror.view()).toThrow("RESOURCE_QUERY_UNAVAILABLE");
      f.client.write("close_window", { windowId: 1 });
      expect(f.mirror.view()).toMatchObject({ items: [], complete: false });
      f.baseline(3);
      expect(f.mirror.view().complete).toBe(false);
    } finally {
      f.mirror.close();
    }
  });
  it("fails closed for old container versions and malformed/unknown slots, without throwing into the transport", () => {
    const f = fixture();
    try {
      f.baseline(4);
      f.frame("set_slot", { windowId: 0, stateId: 3, slot: 9, item: f.slot("bread", 64) });
      expect(f.mirror.view()).toMatchObject({ items: [], complete: false });
      f.baseline(5);
      f.frame("set_player_inventory", { slotId: 45, contents: f.slot("bread", 64) });
      expect(f.mirror.view()).toMatchObject({ items: [], complete: false });
      f.frame("window_items", {
        windowId: 0,
        stateId: 6,
        items: Array.from({ length: 46 }, () => ({ name: "bread", count: 64 })),
        carriedItem: f.slot(null),
      });
      expect(f.mirror.view().complete).toBe(false);
    } finally {
      f.mirror.close();
    }
  });
  it("preserves write forwarding and rejects late old-session frames after end", () => {
    const f = fixture();
    f.baseline();
    const packet = { windowId: 0, stateId: 1, slot: 9, mode: 0, changedSlots: [] };
    f.client.write("window_click", packet);
    expect(f.writes).toEqual([["window_click", packet]]);
    f.bot.emit("end");
    f.baseline(2);
    expect(() => f.mirror.view()).toThrow("RESOURCE_QUERY_UNAVAILABLE");
    expect(f.client.write).toBe(f.original);
    expect(f.client.listenerCount("packet")).toBe(0);
    expect(f.bot.listenerCount("respawn")).toBe(0);
    expect(f.bot.listenerCount("end")).toBe(0);
    f.mirror.close();
  });
});
