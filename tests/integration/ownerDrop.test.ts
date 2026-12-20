import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot } from "mineflayer";
import { dropOneForOwner, type OwnerDropContext } from "../../src/minecraft/ownerDrop.js";
import { ownerDropFixture, player, stack } from "../support/ownerDropFixture.js";

const blocked = { sent: false, removed: 0, picked: "unknown" };
const installPhysics = createRequire(import.meta.url)("mineflayer/lib/plugins/physics.js");
async function drop(ctx: OwnerDropContext) {
  const pending = dropOneForOwner(ctx);
  await vi.advanceTimersByTimeAsync(5_000);
  return pending;
}

describe("owner delivery via Mineflayer 4.37.1", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function frozenLake() {
    const f = ownerDropFixture();
    const ground = f.bot.blockAt;
    f.bot.blockAt = ((p) =>
      p.y === 63 ? { name: "ice", boundingBox: "block" } : ground(p)) as Bot["blockAt"];
    // Retain Mineflayer's real forced look and its 0.15 degree quantization.
    installPhysics(f.bot, {});
    vi.spyOn(f.bot, "look");
    f.bot.waitForTicks = vi.fn(async () => {});
    f.self.onGround = true;
    f.owner.onGround = true;
    return f;
  }

  it("keeps the ice aim until pickup observation ends, then lifts its head even on an unknown pickup", async () => {
    const f = frozenLake();
    const pending = dropOneForOwner(f.ctx);
    await vi.advanceTimersByTimeAsync(4999);
    expect((f.self.pitch * 180) / Math.PI).toBeCloseTo(-69, 0);
    expect(f.clicks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ sent: true, removed: 1, picked: "unknown" });
    expect(f.self.pitch).toBeCloseTo(0);
    expect(f.bot.look).toHaveBeenCalledTimes(2);
  });
  it("looks at the owner's live eyes on pickup and keeps the verified receipt", async () => {
    const f = frozenLake();
    const pending = dropOneForOwner(f.ctx);
    await vi.advanceTimersByTimeAsync(500);
    expect(f.clicks).toHaveLength(1);
    const item = Object.assign(player(20, "item", 0.5), {
      name: "item",
      type: "object" as const,
      getDroppedItem: () => ({ ...f.bot.inventory.slots[10]!, count: 1 }),
    });
    item.position.y = 65.32;
    f.bot.entities[item.id] = item;
    f.bot.emit("entitySpawn", item);
    f.bot.emit("itemDrop", item);
    item.position.z = -1.5;
    item.position.y = 64;
    f.owner.position.x += 0.25;
    Object.assign(f.owner, { eyeHeight: 1.27 });
    Object.assign(f.self, { eyeHeight: 1.62 });
    f.client.emit("collect", {
      collectedEntityId: item.id,
      collectorEntityId: f.owner.id,
      pickupItemCount: 1,
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toEqual({ sent: true, removed: 1, picked: "owner" });
    expect(f.self.yaw).toBeCloseTo(Math.atan2(-0.25, 2));
    expect(f.self.pitch).toBeCloseTo(Math.atan2(-0.35, Math.hypot(0.25, 2)));
  });
  it("aims afresh for each ice drop, releases all hooks, and never schedules a later look", async () => {
    const f = frozenLake();
    f.ctx.refreshCount = async () => 4 - f.clicks.length;
    const hooks = () =>
      (["death", "respawn", "end", "entityGone"] as const).map((event) =>
        f.bot.listenerCount(event),
      );
    const original = hooks();
    for (let i = 0; i < 2; i++) {
      expect((await drop(f.ctx)).removed).toBe(1);
      expect(f.self.pitch).toBeCloseTo(0);
      expect(hooks()).toEqual(original);
    }
    expect(f.clicks).toHaveLength(2);
    expect(f.bot.look).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([
    "yaw",
    "pitch",
    "aborted",
    "revoked",
    "replacement",
    "end",
    "respawn",
    "death",
    "gone",
    "client",
    "window",
    "digging",
    "moving",
    "using item",
  ] as const)("does not reclaim the ice aim after %s", async (reason) => {
    const f = frozenLake();
    const pending = dropOneForOwner(f.ctx);
    await vi.advanceTimersByTimeAsync(500);
    expect(f.clicks).toHaveLength(1);
    switch (reason) {
      case "yaw":
        f.self.yaw += 0.005;
        break;
      case "pitch":
        f.self.pitch += 0.005;
        break;
      case "aborted":
        f.controller.abort();
        break;
      case "revoked":
        f.ctx.assertCurrent = () => {
          throw Error("stale");
        };
        break;
      case "replacement":
        f.bot.entities[11] = f.bot.players.Alice!.entity = player(11, "Alice", -1.5);
        break;
      case "end":
        f.bot.emit("end", "lost");
        break;
      case "respawn":
        f.bot.emit("respawn");
        break;
      case "death":
        f.bot.emit("death");
        break;
      case "gone":
        f.bot.emit("entityGone", f.owner);
        break;
      case "client":
        f.bot._client.ended = true;
        break;
      case "window":
        f.bot.currentWindow = f.bot.inventory;
        break;
      case "digging":
        Object.assign(f.bot, { targetDigBlock: { name: "stone" } });
        break;
      case "moving":
        Object.assign(f.bot, { pathfinder: { isMoving: () => true } });
        break;
      case "using item":
        Object.assign(f.bot, { usingHeldItem: true });
        break;
    }
    const { yaw, pitch } = f.self;
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toEqual({ sent: true, removed: 1, picked: "unknown" });
    expect(f.bot.look).toHaveBeenCalledTimes(1);
    expect(f.self).toMatchObject({ yaw, pitch });
  });
  it("recovers after a changed stack before dispatch, without dropping anything", async () => {
    const f = frozenLake();
    f.bot.waitForTicks = vi.fn(async () => {
      f.put(10, stack("bread", 1));
    });
    expect(await drop(f.ctx)).toEqual(blocked);
    expect(f.self.pitch).toBeCloseTo(0);
    expect(f.clicks).toHaveLength(0);
  });
  it.each(["throw", "reject", "pending"])(
    "never lets a %s from restoring aim alter the receipt",
    async (reason) => {
      const f = frozenLake();
      const original = f.bot.look;
      f.bot.look = vi.fn((yaw: number, pitch: number, force?: boolean) => {
        if (pitch < -1) return original(yaw, pitch, force);
        if (reason === "throw") throw Error("lost");
        return reason === "pending"
          ? new Promise<void>(() => {})
          : Promise.reject(Error("transport"));
      });
      expect(await drop(f.ctx)).toEqual({ sent: true, removed: 1, picked: "unknown" });
      expect(f.bot.look).toHaveBeenCalledTimes(2);
      expect(f.clicks).toHaveLength(1);
    },
  );
  it.each(["open hole", "movement", "blocked", "aborted", "new player", "changed stack"] as const)(
    "rechecks the ice lane and the original owner after aiming: %s",
    async (reason) => {
      const f = frozenLake();
      const blockAt = f.bot.blockAt;
      f.bot.waitForTicks = vi.fn(async () => {
        if (reason === "open hole")
          f.bot.blockAt = ((p) =>
            p.y === 63 && p.z === -1
              ? { name: "water", boundingBox: "empty" }
              : blockAt(p)) as Bot["blockAt"];
        if (reason === "movement") f.owner.position.z = -3.5;
        if (reason === "blocked")
          f.bot.blockAt = ((p) =>
            p.y === 64 && p.z === -1
              ? { name: "stone", boundingBox: "block" }
              : blockAt(p)) as Bot["blockAt"];
        if (reason === "aborted") f.controller.abort();
        if (reason === "new player") f.bot.entities[12] = player(12, "Other", -1.4);
        if (reason === "changed stack") f.put(10, stack("cooked_cod", 3));
      });
      expect(await drop(f.ctx)).toEqual(blocked);
      expect(f.clicks).toEqual([]);
    },
  );

  it("dispatches one ordinary cod in mode 4 and leaves the named cod and held food intact", async () => {
    const { bot, clicks, ctx, put } = ownerDropFixture();
    put(9, stack("cooked_cod", 2, [{ type: "custom_name", data: "special" }]));
    put(36, stack("bread", 3));
    const before = structuredClone([bot.inventory.slots[9], bot.heldItem]);
    expect(await drop(ctx)).toEqual({ sent: true, removed: 1, picked: "unknown" });
    expect(clicks.map((c) => [c.slot, c.mouseButton, c.mode])).toEqual([[10, 0, 4]]);
    expect(clicks[0]?.windowId).toBe(0);
    expect(bot.inventory.slots[10]?.count).toBe(3);
    expect([bot.inventory.slots[9], bot.heldItem]).toEqual(before);
    expect(bot.inventory.selectedItem).toBeNull();
  });

  it("can spread two individually requested drops over two stacks but never uses offhand or armour slots", async () => {
    const { clicks, ctx, put } = ownerDropFixture("cooked_salmon", 1);
    for (const slot of [5, 44, 45]) put(slot, stack("cooked_salmon", 1));
    ctx.refreshCount = async () => 2 - clicks.length;
    expect((await drop(ctx)).removed).toBe(1);
    expect((await drop(ctx)).removed).toBe(1);
    expect(await drop(ctx)).toEqual(blocked);
    expect(clicks.map((c) => c.slot)).toEqual([10, 44]);
  });

  it.each(["iron_ingot", "oak_log", "iron_pickaxe"])(
    "selects a plain %s without touching special stacks",
    async (name) => {
      const { bot, ctx, clicks, put } = ownerDropFixture(name, 1);
      put(9, stack(name, 1, [{ type: "custom_name", data: "special" }]));
      put(11, stack(name, 1, [{ type: "enchantments", data: [{ id: 12, level: 1 }] }]));
      put(12, stack(name, 1, [{ type: "damage", data: 1 }]));
      put(13, { ...stack(name, 1), removeComponents: [1] });
      if (name === "iron_pickaxe") put(36, stack(name, 1));
      const protectedStacks = () => [9, 11, 12, 13, 36].map((slot) => bot.inventory.slots[slot]);
      const before = structuredClone(protectedStacks());
      expect((await drop(ctx)).removed).toBe(1);
      expect(clicks.map((c) => c.slot)).toEqual([10]);
      expect(protectedStacks()).toEqual(before);
      expect(bot.inventory.slots[10]).toBeNull();
    },
  );

  it.each(["held", "damaged", "custom"])(
    "protects a %s tool even without a component patch",
    async (kind) => {
      const { bot, ctx, clicks, put } = ownerDropFixture("iron_pickaxe", 1);
      const tool = bot.inventory.slots[10]!;
      if (kind === "held") {
        put(10, { itemCount: 0 });
        put(36, stack("iron_pickaxe", 1));
      } else if (kind === "damaged") tool.durabilityUsed = 2;
      else Object.assign(tool.nbt!.value as object, { extra: { type: "int", value: 1 } });
      expect(await drop(ctx)).toEqual(blocked);
      expect(clicks).toEqual([]);
    },
  );

  it.each([
    "cursor",
    "window",
    "moved",
    "slot",
    "count",
    "cancel",
    "authority",
    "absent",
    "untrusted",
    "delayed",
  ])("writes nothing when %s changes before dispatch", async (reason) => {
    const { bot, ctx, put, clicks, controller } = ownerDropFixture();
    let authorized = true;
    ctx.assertCurrent = () => {
      if (!authorized) throw Error("expired");
    };
    ctx.refreshCount = async () => {
      switch (reason) {
        case "cursor":
          bot.inventory.selectedItem = bot.inventory.slots[10]!;
          break;
        case "window":
          bot.currentWindow = bot.inventory;
          break;
        case "moved":
          put(10, stack("bread", 4));
          put(11, stack("cooked_cod", 4));
          break;
        case "slot":
          bot.inventory.slots[10]!.slot = 11;
          break;
        case "count":
          put(10, stack("cooked_cod", 2));
          put(11, stack("cooked_cod", 2));
          break;
        case "cancel":
          controller.abort();
          break;
        case "authority":
          authorized = false;
          break;
        case "absent":
          return null;
        case "untrusted":
          return 5;
        case "delayed":
          Object.assign(bot, { lastDigTime: new Date() });
          break;
      }
      return 4;
    };
    if (reason === "delayed") {
      put(10, { itemCount: 0 });
      put(44, stack("cooked_cod", 4));
    }
    expect(await drop(ctx)).toEqual(blocked);
    expect(clicks).toEqual([]);
  });

  it.each([
    "far",
    "high",
    "turned",
    "pitch",
    "stale",
    "spectator",
    "wrong player",
    "nearby",
    "wall",
    "magma",
    "lava behind owner",
    "ice",
    "pit",
    "unknown",
  ])("checks the live owner and landing area for %s after refreshing inventory", async (reason) => {
    const { bot, owner, self, ctx, clicks } = ownerDropFixture();
    ctx.refreshCount = async () => {
      switch (reason) {
        case "far":
          owner.position.z = -5;
          break;
        case "high":
          owner.position.y = 66;
          break;
        case "turned":
          self.yaw = Math.PI;
          break;
        case "pitch":
          self.pitch = Math.PI / 2;
          break;
        case "stale":
          delete bot.entities[11];
          break;
        case "spectator":
          bot.players.Alice!.gamemode = 3;
          break;
        case "wrong player":
          bot.players.Alice!.entity = bot.entities[12] = player(12, "Mallory", -1.5);
          break;
        case "nearby":
          bot.entities[12] = player(12, "Mallory", -2.5);
          break;
        default: {
          const original = bot.blockAt;
          bot.blockAt = ((pos) => {
            if (reason === "lava behind owner")
              return pos.z === -3 && pos.y === 63
                ? { name: "lava", boundingBox: "empty" }
                : original(pos);
            if (Math.floor(pos.z) !== -1) return original(pos);
            if (reason === "unknown") return null;
            if (reason === "ice" && pos.y === 63) return { name: "blue_ice", boundingBox: "block" };
            if (reason === "wall") return { name: "stone", boundingBox: "block" };
            if (pos.y < 64)
              return reason === "magma"
                ? { name: "magma_block", boundingBox: "block" }
                : { name: "air", boundingBox: "empty" };
            return original(pos);
          }) as Bot["blockAt"];
        }
      }
      return 4;
    };
    expect(await drop(ctx)).toEqual(blocked);
    expect(clicks).toEqual([]);
  });

  it.each([4, 2, 5, null])(
    "never trusts the SDK's predicted -1 when the server reports %s",
    async (after) => {
      const { bot, ctx, clicks } = ownerDropFixture();
      ctx.refreshCount = async () => (clicks.length ? after : 4);
      expect(await drop(ctx)).toEqual({ sent: true, removed: null, picked: "unknown" });
      expect(bot.inventory.slots[10]?.count).toBe(3);
      expect(clicks).toHaveLength(1);
    },
  );

  it("keeps the dispatch unresolved and does not retry if the transport throws", async () => {
    const { ctx, client } = ownerDropFixture();
    let attempts = 0;
    client.write = () => {
      attempts++;
      throw Error("transport");
    };
    expect(await drop(ctx)).toEqual({ sent: true, removed: null, picked: "unknown" });
    expect(attempts).toBe(1);
  });
});
