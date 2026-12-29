import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { describe, expect, it, vi } from "vitest";
import { OperationWriterFence } from "../../src/minecraft/operationWriterFence.js";
import { ScopedSdkCallbacks } from "../../src/minecraft/scopedSdkCallbacks.js";
import {
  findNearestChest,
  findNearestContainer,
  depositIntoChest,
  depositIntoBarrel,
  depositIntoFurnace,
  furnaceSlot,
  type ChestContext,
} from "../../src/minecraft/nearestChest.js";

const require = createRequire(import.meta.url);
const registry = require("prismarine-registry")("1.21.5");
const Chunk = require("prismarine-chunk")(registry);

function world(position: Vec3) {
  const client = new EventEmitter();
  const bot = Object.assign(new EventEmitter(), {
    registry,
    version: "1.21.5",
    _client: client,
    supportFeature: registry.supportFeature,
    entity: { position, eyeHeight: 1.62 },
    game: { minY: -64, height: 384, dimension: "overworld" },
  }) as unknown as Bot;
  require("mineflayer/lib/plugins/blocks.js")(bot, { hideErrors: true });
  client.emit("login", { worldState: { dimension: 0, name: "overworld" } });
  function setBlock(point: Vec3, name = "chest", offset = 0) {
    const x = point.x >> 4,
      z = point.z >> 4;
    if (!bot.world.getColumn(x, z)) bot.world.setColumn(x, z, new Chunk());
    bot.world.setBlockStateId(point, registry.blocksByName[name].defaultState + offset);
  }
  return { bot, client, setBlock };
}

describe("nearest ordinary chest in loaded blocks", () => {
  it("ranks block centers from the live fractional position even across section boundaries", () => {
    const { bot, setBlock } = world(new Vec3(15.98, 64, 15.5));
    setBlock(new Vec3(15, 64, 14), "trapped_chest");
    setBlock(new Vec3(16, 64, 15), "ender_chest");
    setBlock(new Vec3(13, 64, 15));
    setBlock(new Vec3(17, 64, 15));
    expect(findNearestChest(bot)).toStrictEqual({ x: 17, y: 64, z: 15 });
    bot.entity.position.x = 15.01;
    expect(findNearestChest(bot)).toStrictEqual({ x: 13, y: 64, z: 15 });
  });

  it("includes diagonal 32-block neighbors missed by Mineflayer's default section traversal", () => {
    const { bot, setBlock } = world(new Vec3(15.99, 63.99, 15.99));
    setBlock(new Vec3(32, 80, 32));
    expect(findNearestChest(bot)).toStrictEqual({ x: 32, y: 80, z: 32 });
    bot.entity.position.set(12, 61, 12);
    expect(findNearestChest(bot)).toBeNull();
  });

  it("never substitutes trapped or ender chests, barrels, or an unloaded target", () => {
    const { bot, setBlock } = world(new Vec3(0.5, 64, 0.5));
    setBlock(new Vec3(1, 64, 0), "trapped_chest");
    setBlock(new Vec3(2, 64, 0), "ender_chest");
    setBlock(new Vec3(3, 64, 0), "barrel");
    setBlock(new Vec3(16, 64, 0));
    bot.world.unloadColumn(1, 0);
    expect(findNearestChest(bot)).toBeNull();
  });
});
const Item = require("prismarine-item")(registry);
const windows = require("prismarine-windows")("1.21.5");
const serializer = require("minecraft-protocol").createSerializer({
  state: "play",
  isServer: false,
  version: "1.21.5",
});

function fixture(itemName = "bread", count = 4, size = 27) {
  const { bot, client, setBlock } = world(new Vec3(0.5, 64, 0.5));
  const position = new Vec3(2, 64, 0);
  if (size === 3) setBlock(position, "furnace");
  else setBlock(position, "chest", size === 27 ? 0 : 2);
  if (size === 54) setBlock(position.offset(1, 0, 0), "chest", 4);
  const server = windows.createWindow(
    1,
    size === 3 ? "minecraft:furnace" : "minecraft:generic_9x" + size / 9,
    "Container",
  );
  function put(slot: number, count: number, name = itemName, custom = false) {
    const item = new Item(registry.itemsByName[name].id, count);
    if (custom) item.components.push({ type: "custom_name", data: "keepsake" });
    server.updateSlot(slot, item);
  }
  put(size, count);
  const hooks = {
    reply: true,
    rejectClicks: false,
    onClick: () => {},
    onOpen: () => {},
    onClose: () => {},
  };
  const clicks: number[] = [];
  const closed: number[] = [];
  let id = 0;
  const transport = Object.assign(client, {
    write(name: string, packet: any) {
      serializer.createPacketBuffer({ name, params: packet });
      if (name === "block_place" && hooks.reply) {
        queueMicrotask(() => {
          hooks.onOpen();
          client.emit("open_window", {
            windowId: ++id,
            inventoryType: size === 3 ? 14 : size / 9 - 1,
            windowTitle: "Chest",
          });
          client.emit("window_items", {
            windowId: id,
            stateId: 1,
            items: server.slots.map((item: unknown) => Item.toNotch(item)),
            carriedItem: Item.toNotch(server.selectedItem),
          });
        });
      } else if (name === "window_click") {
        clicks.push(packet.slot);
        if (hooks.rejectClicks) return;
        // The remote inventory runs its own clicks and ignores SDK-predicted changes.
        if (
          packet.windowId !== id ||
          packet.mode !== 0 ||
          packet.slot < 0 ||
          (packet.slot < size && !server.selectedItem)
        )
          throw new Error("unexpected remote click");
        server.acceptClick({ ...packet, item: server.slots[packet.slot] });
        hooks.onClick();
      } else if (name === "close_window") {
        closed.push(packet.windowId);
        hooks.onClose();
      }
    },
  });
  Object.assign(bot, {
    lookAt: async () => {},
    swingArm: () => {},
    getControlState: () => false,
    QUICK_BAR_START: 36,
  });
  require("mineflayer/lib/plugins/inventory.js")(bot, { hideErrors: true });
  bot.quickBarSlot = 0;
  const callbacks = new ScopedSdkCallbacks();
  callbacks.track(bot);
  const fence = new OperationWriterFence(transport, {
    isSessionCurrent: () => true,
    now: Date.now,
    onRejectedWrite: () => {},
  });
  const controller = new AbortController();
  const ctx: ChestContext = {
    bot,
    itemName,
    count,
    position,
    signal: controller.signal,
    assertCurrent: () => {},
    refreshCount: async () => {
      if (bot.currentWindow) throw new Error("snapshot while inventory is unavailable");
      return server
        .items()
        .filter(
          (item: any) =>
            item.name === itemName &&
            !item.components.length &&
            !(item.maxDurability && item.slot === size + 27),
        )
        .reduce((sum: number, item: any) => sum + item.count, 0);
    },
  };
  async function run(slot?: "input" | "fuel" | "barrel") {
    const cap = fence.open(
      {
        taskLease: null,
        worldGeneration: 1,
        actionDeadlineAt: Date.now() + 30_000,
        isLive: () => !controller.signal.aborted,
      },
      "1",
    );
    try {
      return await fence.run(cap, () =>
        slot === "barrel"
          ? depositIntoBarrel(ctx)
          : slot
            ? depositIntoFurnace(ctx, slot)
            : depositIntoChest(ctx),
      );
    } finally {
      fence.revoke(cap);
      callbacks.close();
    }
  }
  return {
    bot,
    client,
    ctx,
    put,
    server,
    hooks,
    clicks,
    closed,
    run,
    controller,
    setBlock,
    position,
  };
}

describe("chest lid clearance", () => {
  it.each(["single", "left", "right", "rotated", "incomplete", "during_aim"] as const)(
    "blocks an inaccessible chest before opening a window (%s)",
    async (scenario) => {
      const size = scenario === "single" || scenario === "during_aim" ? 27 : 54;
      const f = fixture("bread", 3, size);
      const other = f.position.offset(1, 0, 0);
      if (scenario === "right") f.ctx.position = other;
      f.bot.entity.position.set(f.ctx.position.x + 0.5, 64, 2.5);
      if (scenario === "rotated") {
        f.setBlock(f.position, "chest", 8);
        f.setBlock(f.position.offset(-1, 0, 0), "chest", 10);
        f.setBlock(f.position.offset(-1, 1, 0), "stone");
      } else if (scenario === "incomplete") f.setBlock(other, "air");
      else if (scenario === "during_aim")
        f.bot.lookAt = async () => f.setBlock(f.position.offset(0, 1, 0), "stone");
      else f.setBlock((scenario === "left" ? other : f.position).offset(0, 1, 0), "stone");
      f.ctx.retireWindowSession = vi.fn();
      let opened = false;
      f.hooks.onOpen = () => {
        opened = true;
      };
      expect(await f.run()).toBe(scenario === "incomplete" ? "unavailable" : "lid_blocked");
      expect(opened).toBe(false);
      expect(f.ctx.retireWindowSession).not.toHaveBeenCalled();
      expect(f.clicks).toEqual([]);
    },
  );
  it.each(["glass", "stone_slab", "water"])("permits %s above the lid", async (block) => {
    const f = fixture("bread", 3);
    f.setBlock(f.position.offset(0, 1, 0), block);
    expect(await f.run()).toBe("deposited");
  });
});

describe("ordinary barrels", () => {
  it("searches only for barrels and can restrict the search to the current view", () => {
    const { bot, setBlock } = world(new Vec3(0.5, 64, 0.5));
    bot.entity.yaw = Math.PI;
    setBlock(new Vec3(1, 64, 0), "chest");
    setBlock(new Vec3(0, 64, -2), "barrel");
    setBlock(new Vec3(0, 64, 3), "barrel");
    expect(findNearestContainer(bot, "barrel", false)).toEqual({ x: 0, y: 64, z: -2 });
    expect(findNearestContainer(bot, "barrel", true)).toEqual({ x: 0, y: 64, z: 3 });
  });

  it("accepts open state changes on the same barrel, verifying the last slot and player count", async () => {
    const f = fixture("bread", 3);
    f.setBlock(f.position, "barrel");
    for (let i = 0; i < 26; i++) f.put(i, 64);
    f.put(27, 8);
    f.hooks.onOpen = () => f.setBlock(f.position, "barrel", -1);
    f.hooks.onClose = () => f.setBlock(f.position, "barrel");
    expect(await f.run("barrel")).toBe("deposited");
    expect(f.server.slots[26].count).toBe(3);
    expect(f.server.slots[27].count).toBe(5);
    expect(f.closed).toEqual([1, 2]);
  });

  it.each(["rotate", "replace", "chest", "double"] as const)(
    "rejects a different barrel or window (%s)",
    async (reason) => {
      const f = fixture("bread", 3, reason === "double" ? 54 : 27);
      if (reason !== "chest") f.setBlock(f.position, "barrel");
      if (reason === "rotate") f.hooks.onOpen = () => f.setBlock(f.position, "barrel", 1);
      if (reason === "replace")
        f.hooks.onOpen = () => {
          f.setBlock(f.position, "air");
          f.setBlock(f.position, "barrel");
        };
      expect(await f.run("barrel")).toBe("unavailable");
      expect(f.clicks).toEqual([]);
    },
  );
});

describe("verified one-slot furnace deposits", () => {
  it.each([
    ["mutton", "input"],
    ["salmon", "input"],
    ["potato", "input"],
    ["raw_iron", "input"],
    ["deepslate_gold_ore", "input"],
    ["sand", "input"],
    ["clay_ball", "input"],
    ["spruce_log", "input"],
    ["coal", "fuel"],
    ["coal_block", "fuel"],
    ["stick", "fuel"],
    ["oak_planks", "fuel"],
    ["pufferfish", undefined],
    ["bread", undefined],
    ["lava_bucket", undefined],
    ["__proto__", undefined],
    ["unknown_log", undefined],
  ] as const)("classifies %s conservatively", (item, expected) => {
    expect(furnaceSlot(item)).toBe(expected);
  });

  it("puts only the requested mutton in the input slot, preserving output and excess stock", async () => {
    const f = fixture("mutton", 4, 3);
    f.put(0, 2);
    f.put(2, 3, "cooked_mutton");
    f.put(3, 10);
    f.put(4, 5, "coal");
    expect(await f.run("input")).toBe("deposited");
    expect(f.server.slots.slice(0, 5).map((x: any) => x?.count ?? 0)).toEqual([6, 0, 3, 6, 5]);
    expect(f.clicks.every((x) => x === 0 || x === 3)).toBe(true);
    expect(f.closed).toEqual([1, 2]);
    expect(f.bot.currentWindow).toBeNull();
  });

  it("puts only fuel in an idle furnace with an empty input slot", async () => {
    const f = fixture("coal", 3, 3);
    f.put(1, 6);
    f.put(3, 8);
    expect(await f.run("fuel")).toBe("deposited");
    expect(f.server.slots.slice(0, 4).map((x: any) => x?.count ?? 0)).toEqual([0, 9, 0, 5]);
    expect(f.clicks.every((x) => x === 1 || x === 3)).toBe(true);
    expect(f.closed).toEqual([1, 2]);
  });

  it("accepts natural ignition when a furnace with existing fuel receives input", async () => {
    const f = fixture("mutton", 2, 3);
    f.put(1, 2, "coal");
    f.hooks.onClose = () => {
      if (f.closed.length === 1) {
        f.put(1, 1, "coal");
        f.setBlock(f.position, "furnace", -1);
      }
    };
    expect(await f.run("input")).toBe("deposited");
    expect(f.clicks).toEqual([3, 0]);
    expect(f.server.slots[0].count).toBe(2);
    expect(f.server.slots[1].count).toBe(1);
  });

  it.each([
    "mixed",
    "custom",
    "wrong_output",
    "full",
    "auto_burn",
    "wrong_slot",
    "unavailable",
  ] as const)("rejects %s before the first click", async (reason) => {
    const fuel = reason === "auto_burn";
    const f = fixture(fuel ? "coal" : "mutton", 4, 3);
    if (reason === "mixed" || fuel) f.put(0, 1, "beef");
    if (reason === "custom") f.put(0, 2, "mutton", true);
    if (reason === "wrong_output") f.put(2, 3, "iron_ingot");
    if (reason === "full") f.put(0, 61);
    if (reason === "unavailable") f.setBlock(f.position, "blast_furnace");
    const result = await f.run(fuel || reason === "wrong_slot" ? "fuel" : "input");
    expect(result).toBe(
      reason === "full" ? "no_space" : reason === "unavailable" ? "unavailable" : "incompatible",
    );
    expect(f.clicks).toEqual([]);
    expect(f.bot.currentWindow).toBeNull();
  });

  it.each(["server_reject", "bag_mismatch", "aborted"] as const)(
    "does not retry or claim a deposit after %s",
    async (reason) => {
      const f = fixture("mutton", 4, 3);
      if (reason === "server_reject") f.hooks.rejectClicks = true;
      if (reason === "bag_mismatch") f.ctx.refreshCount = async () => 4;
      if (reason === "aborted") f.hooks.onClick = () => f.controller.abort();
      expect(await f.run("input")).toBe("uncertain");
      expect(f.clicks).toEqual(reason === "aborted" ? [3] : [3, 0]);
    },
  );
});

describe("deposit through the pinned Mineflayer inventory plugin and writer fence", () => {
  it("merges only ordinary stacks and splits the last stack to keep the requested quantity exact", async () => {
    const f = fixture("bread", 6);
    f.put(0, 1, "bread", true);
    f.put(1, 62);
    f.put(27, 4, "bread", true);
    f.put(28, 3);
    f.put(29, 10);
    expect(await f.run()).toBe("deposited");
    expect(f.server.slots[0].count).toBe(1);
    expect(f.server.slots[1].count).toBe(64);
    expect(f.server.slots[2].count).toBe(4);
    expect(f.server.slots[27].count).toBe(4);
    expect(f.server.count(registry.itemsByName.bread.id, null)).toBe(11);
    expect(f.server.selectedItem).toBeNull();
    expect(f.closed).toEqual([1, 2]);
    expect(f.bot.currentWindow).toBeNull();
  });

  it("respects the stack limit, last chest slot and hotbar mapping of a double chest", async () => {
    const f = fixture("egg", 2, 54);
    for (let i = 0; i < 53; i++) f.put(i, 64, "stone");
    f.put(53, 14);
    f.put(54, 64, "stone");
    f.put(89, 5);
    expect(await f.run()).toBe("deposited");
    expect(f.server.slots[53].count).toBe(16);
    expect(f.server.slots[89].count).toBe(3);
  });

  it.each([0, 1])("leaves the inventory untouched with only %i free places", async (free) => {
    const f = fixture();
    for (let i = 0; i < 26; i++) f.put(i, 64, "stone");
    f.put(26, 64 - free);
    expect(await f.run()).toBe("no_space");
    expect(f.clicks).toEqual([]);
    expect(f.closed).toEqual([1]);
  });

  it("refuses a short plain inventory even if a renamed stack would cover the shortfall", async () => {
    const f = fixture();
    f.put(27, 5, "bread", true);
    f.put(28, 3);
    expect(await f.run()).toBe("insufficient");
    expect(f.clicks).toEqual([]);
  });

  it("checks both server inventory and a fresh chest frame, independent of optimistic local clicks", async () => {
    const f = fixture();
    f.hooks.rejectClicks = true;
    let calls = 0;
    f.ctx.refreshCount = async () => (++calls === 1 ? 4 : 0);
    expect(await f.run()).toBe("uncertain");
    expect(f.server.slots[27].count).toBe(4);
    expect(f.closed).toEqual([1, 2]);
    expect(f.clicks).toEqual([27, 0]);
  });

  it("will not replay when the post-close inventory snapshot is missing", async () => {
    const f = fixture();
    f.ctx.refreshCount = async () => (f.closed.length ? null : 4);
    expect(await f.run()).toBe("uncertain");
    expect(f.server.slots[0].count).toBe(4);
    expect(f.clicks).toEqual([27, 0]);
  });
});
describe("interrupted or invalid chest transfers", () => {
  it.each(["trapped_chest", "barrel", "air"])(
    "does not activate a replacement %s",
    async (name) => {
      const f = fixture();
      f.setBlock(f.position, name);
      expect(await f.run()).toBe("unavailable");
      expect(f.clicks).toHaveLength(0);
      expect(f.closed).toHaveLength(0);
    },
  );

  it("never closes somebody else's open container", async () => {
    const f = fixture();
    f.bot.currentWindow = windows.createWindow(7, "minecraft:generic_9x3", "Other");
    expect(await f.run()).toBe("unavailable");
    expect(f.bot.currentWindow?.id).toBe(7);
    expect(f.closed).toEqual([]);
  });

  it("checks the raw server cursor, which Mineflayer omits from the SDK window", async () => {
    const f = fixture();
    f.server.selectedItem = new Item(registry.itemsByName.diamond.id, 1);
    let retired = false;
    f.ctx.retireWindowSession = () => {
      retired = true;
    };
    expect(await f.run()).toBe("unavailable");
    expect(f.clicks).toEqual([]);
    expect(f.closed).toEqual([]);
    expect(retired).toBe(true);
  });

  it("excludes the held tool and allows a pristine spare tool", async () => {
    const f = fixture("iron_pickaxe", 1);
    f.put(54, 1);
    f.put(27, 1, "iron_pickaxe", true);
    f.put(56, 1);
    expect(await f.run()).toBe("deposited");
    expect(f.server.slots[54].name).toBe("iron_pickaxe");
    expect(f.server.slots[56]).toBeNull();
    expect(f.server.slots[0].name).toBe("iron_pickaxe");
  });

  it("checks remaining capacity before clicking and quits on a newly occupied slot", async () => {
    const f = fixture();
    f.hooks.onClick = () =>
      f.client.emit("set_slot", {
        windowId: 1,
        stateId: 2,
        slot: 0,
        item: Item.toNotch(new Item(registry.itemsByName.diamond.id, 1)),
      });
    expect(await f.run()).toBe("uncertain");
    expect(f.clicks).toEqual([27]);
    expect(f.closed).toEqual([1]);
  });

  it("does not click through or close a replacement window", async () => {
    const f = fixture();
    f.hooks.onClick = () =>
      f.client.emit("open_window", { windowId: 9, inventoryType: 2, windowTitle: "Other" });
    expect(await f.run()).toBe("uncertain");
    expect(f.clicks).toEqual([27]);
    expect(f.closed).toEqual([]);
    expect(f.bot.currentWindow?.id).toBe(9);
  });

  it.each(["abort", "stale", "end", "respawn"] as const)(
    "stops all writes on %s",
    async (reason) => {
      const f = fixture();
      let retired = 0;
      f.ctx.retireWindowSession = () => {
        retired++;
      };
      f.hooks.onClick = () => {
        if (reason === "abort") f.controller.abort();
        else if (reason === "stale")
          f.ctx.assertCurrent = () => {
            throw new Error("expired");
          };
        else if (reason === "end") f.bot.emit("end", "lost");
        else f.bot.emit("respawn");
      };
      expect(await f.run()).toBe("uncertain");
      expect(f.clicks).toEqual([27]);
      expect(f.closed).toEqual([]);
      expect(retired).toBe(1);
    },
  );

  it("does not retry after the transport may have handed off a click", async () => {
    const f = fixture();
    f.hooks.onClick = () => {
      throw new Error("lost confirmation");
    };
    expect(await f.run()).toBe("uncertain");
    expect(f.clicks).toEqual([27]);
    expect(f.closed).toEqual([1]);
  });

  it("releases a timed-out open and does not replay after a late window arrives", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      f.hooks.reply = false;
      const pending = f.run();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toBe("unavailable");
      f.client.emit("open_window", { windowId: 7, inventoryType: 2, windowTitle: "Late" });
      f.client.emit("window_items", {
        windowId: 7,
        items: f.server.slots.map((item: unknown) => Item.toNotch(item)),
        carriedItem: Item.toNotch(null),
      });
      await vi.runAllTimersAsync();
      expect(f.clicks).toEqual([]);
      expect(f.closed).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
describe("chest selection during asynchronous SDK work", () => {
  it("ignores an unsolicited window opened while aiming at the target", async () => {
    const f = fixture();
    f.hooks.reply = false;
    f.bot.lookAt = async () => {
      f.client.emit("open_window", { windowId: 6, inventoryType: 2, windowTitle: "Other" });
      f.client.emit("window_items", {
        windowId: 6,
        stateId: 1,
        items: f.server.slots.map((item: unknown) => Item.toNotch(item)),
        carriedItem: Item.toNotch(null),
      });
    };
    expect(await f.run()).toBe("unavailable");
    expect(f.clicks).toEqual([]);
    expect(f.closed).toEqual([]);
    expect(f.bot.currentWindow?.id).toBe(6);
  });

  it("does not delay a click past its validation if Mineflayer is still waiting after digging", async () => {
    const f = fixture();
    Object.assign(f.bot, { lastDigTime: Date.now() });
    f.put(27, 1, "stone");
    f.put(59, 4);
    expect(await f.run()).toBe("unavailable");
    expect(f.clicks).toEqual([]);
  });

  it("stops when a server cursor update invalidates the SDK's pickup prediction", async () => {
    const f = fixture();
    f.hooks.onClick = () => f.client.emit("set_cursor_item", { contents: Item.toNotch(null) });
    expect(await f.run()).toBe("uncertain");
    expect(f.clicks).toEqual([27]);
    expect(f.closed).toEqual([1]);
  });

  it("rejects a changed chest even if it returns to the same block state", async () => {
    const f = fixture();
    f.hooks.onClose = () => {
      f.setBlock(f.position, "air");
      f.setBlock(f.position);
    };
    expect(await f.run()).toBe("uncertain");
    expect(f.clicks).toEqual([27, 0]);
    expect(f.closed).toEqual([1]);
  });

  it("does not act through a wall", async () => {
    const f = fixture();
    f.setBlock(new Vec3(1, 65, 0), "stone");
    f.setBlock(new Vec3(1, 64, 0), "stone");
    expect(await f.run()).toBe("out_of_sight");
    expect(f.clicks).toEqual([]);
    expect(f.closed).toEqual([]);
  });
});
describe("chest transfer boundaries", () => {
  it("rejects a same-coordinate replacement after a chunk unload", async () => {
    const f = fixture();
    f.hooks.onOpen = () => {
      f.bot.world.unloadColumn(0, 0);
      f.setBlock(f.position);
    };
    expect(await f.run()).toBe("unavailable");
    expect(f.clicks).toEqual([]);
    expect(f.closed).toEqual([1]);
  });

  it("stores 63 from a full stack without sending a click per item", async () => {
    const f = fixture("oak_log", 63);
    f.put(27, 64);
    expect(await f.run()).toBe("deposited");
    expect(f.server.slots[0].count).toBe(63);
    expect(f.server.slots[27].count).toBe(1);
    expect(f.clicks.length).toBeLessThan(10);
  });

  it("includes the distance boundary at negative coordinates", () => {
    const { bot, setBlock } = world(new Vec3(-0.5, 64.5, -0.5));
    setBlock(new Vec3(-33, 64, -1));
    expect(findNearestChest(bot)).toStrictEqual({ x: -33, y: 64, z: -1 });
    bot.entity.position.x = -0.49;
    expect(findNearestChest(bot)).toBeNull();
  });
});
