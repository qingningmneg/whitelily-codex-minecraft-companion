import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { OperationWriterFence } from "../../src/minecraft/operationWriterFence.js";
import { ScopedSdkCallbacks } from "../../src/minecraft/scopedSdkCallbacks.js";
const require = createRequire(import.meta.url);

function boundary() {
  const writes: string[] = [];
  const rejected: (string | null)[] = [];
  const client = Object.assign(new EventEmitter(), {
    write(name: string, _packet: unknown) {
      writes.push(name);
    },
  });
  const callbacks = new ScopedSdkCallbacks();
  callbacks.track(client);
  const fence = new OperationWriterFence(client, {
    now: () => 0,
    isSessionCurrent: () => true,
    onRejectedWrite: (event) => rejected.push(event.operationId),
  });
  const open = (id: string) =>
    fence.open(
      { taskLease: null, worldGeneration: 1, actionDeadlineAt: 100, isLive: () => true },
      id,
    );
  return { client, callbacks, fence, open, writes, rejected };
}

describe("SDK callback writer ownership (controlled transport, not live game)", () => {
  it("does not retain unreachable closed SDK windows for the lifetime of the connection", () => {
    const moduleUrl = new URL("../../src/minecraft/scopedSdkCallbacks.ts", import.meta.url).href;
    const result = execFileSync(
      process.execPath,
      [
        "--expose-gc",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
      import { EventEmitter } from 'node:events';
      import { ScopedSdkCallbacks } from ${JSON.stringify(moduleUrl)};
      const callbacks = new ScopedSdkCallbacks();
      const bot = Object.assign(new EventEmitter(), { _client: new EventEmitter() });
      callbacks.track(bot);
      const closed = (() => {
        const window = Object.assign(new EventEmitter(), { slots: new Array(46).fill(null) });
        bot.currentWindow = window;
        window.on('updateSlot', () => {});
        bot.currentWindow = null;
        return new WeakRef(window);
      })();
      for (let i = 0; i < 12; i++) { await new Promise(setImmediate); global.gc(); }
      process.stdout.write(closed.deref() ? 'retained' : 'released');
      callbacks.close();
    `,
      ],
      { encoding: "utf8", timeout: 4000 },
    );
    expect(result).toBe("released");
  });

  it("a still-reachable closed window keeps old and unowned listener registrations fenced", () => {
    const h = boundary();
    const bot = Object.assign(new EventEmitter(), { _client: h.client }) as EventEmitter &
      Record<string, any>;
    h.callbacks.track(bot);
    const window = new EventEmitter();
    const cap = h.open("1");
    h.fence.run(cap, () => {
      bot.currentWindow = window;
      window.on("old", () => h.client.write("window_click", {}));
    });
    bot.currentWindow = null;
    h.fence.revoke(cap);
    window.on("unowned", () => h.client.write("window_click", {}));
    const next = h.open("2");
    h.fence.run(next, () => {
      window.emit("old");
      window.emit("unowned");
      h.client.write("close_window", {});
    });
    expect(h.writes).toEqual(["close_window"]);
    expect(h.rejected).toEqual(["1", null]);
    h.fence.revoke(next);
    h.callbacks.close();
  });
  it.each([
    { methods: ["once", "on"], calls: 3, remaining: 1 },
    { methods: ["on", "once"], calls: 3, remaining: 1 },
    { methods: ["once", "once"], calls: 2, remaining: 0 },
    { methods: ["on", "on"], calls: 4, remaining: 2 },
  ])(
    "tracks actual delayed plugin injection and world proxy $methods",
    async ({ methods, calls, remaining }) => {
      const writes: string[] = [];
      const client = Object.assign(new EventEmitter(), {
        version: "1.21.5",
        write: (name: string, _packet: unknown) => writes.push(name),
      });
      const bot = require("mineflayer").createBot({
        client,
        loadInternalPlugins: false,
        plugins: { blocks: true, craft: true, inventory: true, simple_inventory: true },
        hideErrors: true,
        logErrors: false,
      });
      const callbacks = new ScopedSdkCallbacks();
      callbacks.track(bot);
      const rejected: unknown[] = [];
      const fence = new OperationWriterFence(client, {
        now: () => 0,
        isSessionCurrent: () => true,
        onRejectedWrite: (event) => rejected.push(event),
      });
      try {
        expect(bot.inventory).toBeUndefined();
        await new Promise<void>((resolve) => bot.once("inject_allowed", resolve));
        expect(bot.inventory.type).toBe("minecraft:inventory");
        client.emit("login", { worldState: { dimension: 0, name: "minecraft:overworld" } });
        expect(bot.world.constructor.name).toBe("WorldSync");
        client.emit("held_item_slot", { slot: 2 });
        expect(bot.quickBarSlot).toBe(2);
        const cap = fence.open(
          { taskLease: null, worldGeneration: 1, actionDeadlineAt: 100, isLive: () => true },
          "1",
        );
        const event = "blockUpdate:(0, 0, 0)";
        const same = () => client.write("window_click", {});
        fence.run(cap, () => {
          for (const method of methods) bot[method](event, same);
        });
        bot.world.emit(event, null, null);
        bot.world.emit(event, null, null);
        expect(writes).toHaveLength(calls);
        expect(bot.listenerCount(event)).toBe(remaining);
        expect(bot.world.listenerCount(event)).toBe(remaining);
        fence.revoke(cap);
        bot.world.emit(event, null, null);
        expect(writes).toHaveLength(calls);
        expect(rejected).toHaveLength(remaining);
        bot.removeAllListeners(event);
        expect(bot.world.listenerCount(event)).toBe(0);
      } finally {
        callbacks.close();
        fence.close();
      }
    },
  );
  it("an old listener emitted inside the next scope cannot borrow its writer", () => {
    const h = boundary();
    const first = h.open("1");
    h.fence.run(first, () => {
      h.client.on("old", () => h.client.write("window_click", {}));
      h.client.write("window_click", {});
    });
    h.fence.revoke(first);
    const second = h.open("2");
    h.fence.run(second, () => {
      h.client.emit("old");
      h.client.write("close_window", {});
    });
    expect(h.writes).toEqual(["window_click", "close_window"]);
    expect(h.rejected).toEqual(["1"]);
    h.fence.revoke(second);
    h.callbacks.close();
  });

  it("pre-existing and unowned listeners cannot borrow an ambient scope", () => {
    const h = boundary();
    const emitter = new EventEmitter();
    emitter.on("pre", () => h.client.write("window_click", {}));
    h.callbacks.track(emitter);
    emitter.on("unowned", () => h.client.write("use_item", {}));
    const cap = h.open("1");
    h.fence.run(cap, () => {
      emitter.emit("pre");
      emitter.emit("unowned");
      h.client.write("close_window", {});
    });
    expect(h.writes).toEqual(["close_window"]);
    expect(h.rejected).toEqual([null, null]);
    h.fence.revoke(cap);
    h.callbacks.close();
  });

  it.each([false, true])(
    "late timers and bound world callbacks remain old (next scope: %s)",
    async (openNext) => {
      vi.useFakeTimers();
      const h = boundary();
      try {
        const world = new EventEmitter();
        h.callbacks.track(world);
        const cap = h.open("1");
        h.fence.run(cap, () => {
          world.on("block", () => h.client.write("block_place", {}));
          setTimeout(
            h.callbacks.bind(() => h.client.write("window_click", {})),
            5,
          );
        });
        h.fence.revoke(cap);
        const next = openNext ? h.open("2") : undefined;
        if (next) h.fence.run(next, () => world.emit("block"));
        else world.emit("block");
        await vi.advanceTimersByTimeAsync(5);
        expect(h.writes).toEqual([]);
        expect(h.rejected).toEqual(["1", "1"]);
        if (next) {
          h.fence.run(next, () => h.client.write("use_item", {}));
          h.fence.revoke(next);
        }
      } finally {
        h.callbacks.close();
        vi.useRealTimers();
      }
    },
  );

  it("preserves once, prepend, original removal and receiver semantics", () => {
    const h = boundary();
    const order: string[] = [];
    function removed() {
      throw new Error("removed callback ran");
    }
    h.client.on("event", removed);
    h.client.removeListener("event", removed);
    h.client.addListener("event", function (this: EventEmitter) {
      expect(this).toBe(h.client);
      order.push("on");
    });
    h.client.prependListener("event", () => order.push("prepend"));
    h.client.once("event", () => {
      order.push("once");
      h.client.emit("event");
    });
    h.client.prependOnceListener("event", () => order.push("prependOnce"));
    h.client.emit("event");
    expect(order).toEqual(["prependOnce", "prepend", "on", "once", "prepend", "on"]);
    expect(h.client.listenerCount("event")).toBe(2);
    h.callbacks.close();
    h.callbacks.close();
    h.client.emit("event");
    expect(order.slice(-2)).toEqual(["prepend", "on"]);
  });

  it("tracks inventory, world and new windows before their first SDK listener is registered", () => {
    const h = boundary();
    const bot = Object.assign(new EventEmitter(), { _client: h.client }) as EventEmitter &
      Record<string, any>;
    const callbacks = h.callbacks;
    callbacks.track(bot);
    const first = h.open("1");
    h.fence.run(first, () => {
      for (const property of ["inventory", "world", "currentWindow"]) {
        bot[property] = new EventEmitter();
        bot[property].on("late", () => h.client.write("window_click", {}));
      }
    });
    h.fence.revoke(first);
    const second = h.open("2");
    h.fence.run(second, () => {
      for (const property of ["inventory", "world", "currentWindow"]) bot[property].emit("late");
      h.client.write("close_window", {});
    });
    expect(h.writes).toEqual(["close_window"]);
    expect(h.rejected).toEqual(["1", "1", "1"]);
    callbacks.close();
    expect(bot.inventory).toBeInstanceOf(EventEmitter);
    expect(Object.getOwnPropertyDescriptor(bot, "inventory")?.get).toBeUndefined();
    h.callbacks.close();
    h.fence.revoke(second);
  });

  it("keeps ownership when the actual blocks plugin pattern forwards newListener registrations to world", () => {
    const h = boundary();
    const bot = new EventEmitter();
    const world = new EventEmitter();
    h.callbacks.track(bot);
    h.callbacks.track(world);
    bot.on("newListener", (event, listener) => {
      if (event === "block") world.on(event, listener);
    });
    bot.on("removeListener", (event, listener) => {
      if (event === "block") world.off(event, listener);
    });
    const cap = h.open("1");
    const listener = () => h.client.write("block_place", {});
    h.fence.run(cap, () => bot.on("block", listener));
    world.emit("block");
    expect(h.writes).toEqual(["block_place"]);
    h.fence.revoke(cap);
    const next = h.open("2");
    h.fence.run(next, () => world.emit("block"));
    expect(h.writes).toHaveLength(1);
    expect(h.rejected).toEqual(["1"]);
    bot.off("block", listener);
    expect(world.listenerCount("block")).toBe(0);
    h.fence.revoke(next);
    h.callbacks.close();
  });

  it("keeps a shared once gate and removal across the SDK bot-to-world proxy", () => {
    const h = boundary();
    const bot = new EventEmitter();
    const world = new EventEmitter();
    h.callbacks.track(bot);
    h.callbacks.track(world);
    bot.on("newListener", (event, listener) => {
      if (event === "block") world.on(event, listener);
    });
    bot.on("removeListener", (event, listener) => {
      if (event === "block") world.off(event, listener);
    });
    const cap = h.open("1");
    h.fence.run(cap, () => bot.once("block", () => h.client.write("block_place", {})));
    world.emit("block");
    world.emit("block");
    bot.emit("block");
    expect(h.writes).toEqual(["block_place"]);
    expect(bot.listenerCount("block")).toBe(0);
    expect(world.listenerCount("block")).toBe(0);
    h.fence.revoke(cap);
    h.callbacks.close();
  });

  it("removes the matching proxy registration when the same callback is once then persistent", () => {
    const h = boundary();
    const bot = new EventEmitter();
    const world = new EventEmitter();
    h.callbacks.track(bot);
    h.callbacks.track(world);
    bot.on("newListener", (event, listener) => {
      if (event === "block") world.on(event, listener);
    });
    bot.on("removeListener", (event, listener) => {
      if (event === "block") world.off(event, listener);
    });
    const cap = h.open("1");
    const same = () => h.client.write("block_place", {});
    h.fence.run(cap, () => {
      bot.once("block", same);
      bot.on("block", same);
    });
    world.emit("block");
    world.emit("block");
    expect(h.writes).toEqual(["block_place", "block_place", "block_place"]);
    expect(bot.listenerCount("block")).toBe(1);
    expect(world.listenerCount("block")).toBe(1);
    bot.off("block", same);
    expect(world.listenerCount("block")).toBe(0);
    h.fence.revoke(cap);
    h.callbacks.close();
  });

  it("accepts server-selected hotbar updates without an unowned physical echo in the actual inventory plugin", () => {
    const h = boundary();
    const registry = require("prismarine-registry")("1.21.5");
    const bot = Object.assign(new EventEmitter(), {
      registry,
      version: "1.21.5",
      _client: h.client,
      supportFeature: registry.supportFeature,
      game: { gameMode: "survival" },
    });
    const callbacks = h.callbacks;
    callbacks.track(bot);
    require("mineflayer/lib/plugins/inventory.js")(bot, { hideErrors: true });
    require("mineflayer/lib/plugins/simple_inventory.js")(bot);
    h.client.emit("held_item_slot", { slot: 3 });
    expect((bot as any).quickBarSlot).toBe(3);
    expect(h.writes).toEqual([]);
    expect(h.rejected).toEqual([]);
    const cap = h.open("1");
    h.fence.run(cap, () => (bot as any).setQuickBarSlot(4));
    expect(h.writes).toEqual(["held_item_slot"]);
    h.fence.revoke(cap);
    callbacks.close();
    h.callbacks.close();
  });

  it("rolls back every newly installed wrapper and property on setup failure", () => {
    const callbacks = new ScopedSdkCallbacks();
    const client = new EventEmitter();
    const bot = Object.assign(new EventEmitter(), { _client: client });
    Object.defineProperty(bot, "world", { configurable: false, value: null });
    const botOn = bot.on;
    const clientOn = client.on;
    expect(() => callbacks.track(bot)).toThrow("RESOURCE_CALLBACK_PROPERTY_UNSUPPORTED");
    expect(bot.on).toBe(botOn);
    expect(client.on).toBe(clientOn);
    expect(Object.hasOwn(bot, "inventory")).toBe(false);
    expect(client.listenerCount("held_item_slot")).toBe(0);
    callbacks.close();
  });

  it("does not replace another registration or child-property owner on close", () => {
    const h = boundary();
    const bot = Object.assign(new EventEmitter(), { _client: h.client });
    h.callbacks.track(bot);
    const anotherOn = bot.on.bind(bot);
    bot.on = anotherOn;
    Object.defineProperty(bot, "world", { configurable: true, value: "replacement" });
    h.callbacks.close();
    expect(bot.on).toBe(anotherOn);
    expect((bot as any).world).toBe("replacement");
  });

  it("removes the selected-slot observer from the exact client it was installed on", () => {
    const h = boundary();
    const bot = Object.assign(new EventEmitter(), {
      _client: h.client,
      quickBarSlot: 0,
      updateHeldItem: () => {},
    });
    h.callbacks.track(bot);
    const replacement = new EventEmitter() as typeof h.client;
    const unrelated = () => {};
    replacement.on("held_item_slot", unrelated);
    bot._client = replacement;
    h.callbacks.close();
    expect(h.client.listenerCount("held_item_slot")).toBe(0);
    expect(replacement.listeners("held_item_slot")).toEqual([unrelated]);
    h.client.emit("held_item_slot", { slot: 6 });
    expect(bot.quickBarSlot).toBe(0);
  });

  it("runs actual SDK PICKUP material-return, result putAway and closeWindow twice on one transport", async () => {
    const registry = require("prismarine-registry")("1.21.5");
    const Item = require("prismarine-item")(registry);
    const { Vec3 } = require("vec3");
    const serializer = require("minecraft-protocol").createSerializer({
      state: "play",
      isServer: false,
      version: "1.21.5",
    });
    const writes: { name: string; packet: any }[] = [];
    const client = Object.assign(new EventEmitter(), {
      write(name: string, packet: any) {
        // Validate the exact real protocol structures produced by the plugins.
        expect(serializer.createPacketBuffer({ name, params: packet }).length).toBeGreaterThan(0);
        writes.push({ name, packet });
        if (name === "block_place")
          queueMicrotask(() => {
            client.emit("open_window", { windowId: 1, inventoryType: 12, windowTitle: "fixture" });
            const slots = Array.from({ length: 46 }, () => Item.toNotch(null));
            slots[10] = Item.toNotch(new Item(registry.itemsByName.wheat.id, 5));
            client.emit("window_items", {
              windowId: 1,
              stateId: 1,
              items: slots,
              carriedItem: Item.toNotch(null),
            });
          });
        if (name === "window_click" && packet.slot >= 1 && packet.slot <= 9)
          queueMicrotask(() => {
            client.emit("set_slot", { windowId: 1, stateId: 2, slot: 0, item: Item.toNotch(null) });
          });
      },
    });
    const bot = Object.assign(new EventEmitter(), {
      registry,
      version: "1.21.5",
      _client: client,
      supportFeature: registry.supportFeature,
      game: { gameMode: "survival" },
      lookAt: async () => {},
      swingArm: () => {},
    }) as any;
    const callbacks = new ScopedSdkCallbacks();
    callbacks.track(bot);
    const rejected: unknown[] = [];
    const fence = new OperationWriterFence(client, {
      now: () => 0,
      isSessionCurrent: () => true,
      onRejectedWrite: (event) => rejected.push(event),
    });
    try {
      require("mineflayer/lib/plugins/inventory.js")(bot, { hideErrors: true });
      require("mineflayer/lib/plugins/simple_inventory.js")(bot);
      require("mineflayer/lib/plugins/craft.js")(bot);
      const recipe = bot.recipesAll(registry.itemsByName.bread.id, null, {
        position: new Vec3(0, 0, 0),
      })[0];
      for (const op of ["1", "2"]) {
        const cap = fence.open(
          { taskLease: null, worldGeneration: 1, actionDeadlineAt: 100, isLive: () => true },
          op,
        );
        await fence.run(cap, () => bot.craft(recipe, 1, { position: new Vec3(0, 0, 0) }));
        fence.revoke(cap);
      }
      const names = writes.map((entry) => entry.name);
      expect(names.filter((name) => name === "block_place")).toHaveLength(2);
      expect(names.filter((name) => name === "close_window")).toHaveLength(2);
      const clicks = writes.filter((entry) => entry.name === "window_click");
      // 5 wheat picked up, three right-click placements, remainder returned,
      // actual SDK result-take and putAway each iteration (not a stubbed craft).
      expect(clicks.map((entry) => [entry.packet.slot, entry.packet.mouseButton])).toEqual([
        [10, 0],
        [1, 1],
        [2, 1],
        [3, 1],
        [10, 0],
        [0, 0],
        [11, 0],
        [10, 0],
        [1, 1],
        [2, 1],
        [3, 1],
        [10, 0],
        [0, 0],
        [11, 0],
      ]);
      expect(rejected).toEqual([]);
      expect(bot.inventory.items().map((item: any) => [item.name, item.count])).toEqual([
        ["wheat", 2],
        ["bread", 1],
      ]);
      // These are controlled SDK local effects, NOT authoritative server craft provenance.
    } finally {
      callbacks.close();
      fence.close();
    }
  });
});
