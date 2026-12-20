import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropOneForOwner } from "../../src/minecraft/ownerDrop.js";
import { ownerDropFixture, player, stack } from "../support/ownerDropFixture.js";

const require = createRequire(import.meta.url);

function scene() {
  const fixture = ownerDropFixture();
  const { bot, client, owner } = fixture;
  const { entities, players } = bot;
  require("mineflayer/lib/plugins/entities.js")(bot);
  Object.assign(bot, { entities, players });
  const spawn = (id = 20, x = 0.5) =>
    client.emit("spawn_entity", {
      entityId: id,
      type: bot.registry.entitiesByName.item!.id,
      x,
      y: 65.32,
      z: 0.5,
      pitch: 0,
      yaw: 0,
      objectUUID: "item-" + id,
    });
  const metadata = (id = 20, count = 1, name = "cooked_cod") =>
    client.emit("entity_metadata", {
      entityId: id,
      metadata: [{ key: 8, type: "item_stack", value: stack(name, count) }],
    });
  const move = (id = 20, z = -1.5) =>
    client.emit("sync_entity_position", {
      entityId: id,
      x: 0.5,
      y: 64,
      z,
      dx: 0,
      dy: 0,
      dz: 0,
      yaw: 0,
      pitch: 0,
    });
  const land = (id = 20, name = "cooked_cod") => {
    spawn(id);
    metadata(id, 1, name);
    move(id);
  };
  const collect = (id = 20, collector = owner.id, count = 1) =>
    client.emit("collect", {
      collectedEntityId: id,
      collectorEntityId: collector,
      pickupItemCount: count,
    });
  const gone = (id = 20) => client.emit("entity_destroy", { entityIds: [id] });
  const subscriptions = () => [
    client.listenerCount("collect"),
    ...(
      ["entitySpawn", "entityMoved", "itemDrop", "entityGone", "end", "respawn", "death"] as const
    ).map((event) => bot.listenerCount(event)),
  ];
  const before = subscriptions();
  const checkReleased = () => {
    expect(subscriptions()).toEqual(before);
    expect(vi.getTimerCount()).toBe(0);
  };
  return { ...fixture, spawn, metadata, move, land, collect, gone, checkReleased };
}

describe("owner delivery receipts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());
  it.each(["owner", "self", "other"] as const)(
    "credits only the raw one-item collection by %s",
    async (picked) => {
      const { ctx, bot, land, collect, gone, checkReleased, clicks, owner, self } = scene();
      const result = dropOneForOwner(ctx);
      await vi.advanceTimersByTimeAsync(0);
      land();
      const collector =
        picked === "owner"
          ? owner
          : picked === "self"
            ? self
            : (bot.entities[15] = player(15, "Other", -1.5));
      collector.position.z = -1.5;
      collect(20, collector.id);
      collect(20, collector.id);
      gone();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await result).toEqual({ sent: true, removed: 1, picked });
      expect(clicks).toHaveLength(1);
      checkReleased();
    },
  );

  it("subscribes before the click and accepts collection before the inventory reply", async () => {
    const { ctx, client, clicks, land, collect, checkReleased } = scene();
    const server = Promise.withResolvers<number>();
    ctx.refreshCount = async () => (clicks.length ? server.promise : 4);
    const write = client.write;
    client.write = (name, packet) => {
      write(name, packet);
      land();
      collect();
    };
    const result = dropOneForOwner(ctx);
    await vi.advanceTimersByTimeAsync(50);
    server.resolve(3);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await result).toEqual({ sent: true, removed: 1, picked: "owner" });
    checkReleased();
  });

  it("cannot claim a pickup on local prediction or a larger inventory delta", async () => {
    for (const count of [null, 4, 2]) {
      const { ctx, clicks, client, land, collect, checkReleased } = scene();
      ctx.refreshCount = async () => (clicks.length ? count : 4);
      const write = client.write;
      client.write = (name, packet) => {
        write(name, packet);
        land();
        collect();
      };
      expect(await dropOneForOwner(ctx)).toEqual({ sent: true, removed: null, picked: "unknown" });
      checkReleased();
    }
  });

  it("allows exactly one confirmed pickup across two dispatches with an old drop nearby", async () => {
    const { ctx, clicks, land, collect, checkReleased } = scene();
    ctx.refreshCount = async () => 4 - clicks.length;
    land(19);
    const first = dropOneForOwner(ctx);
    await vi.advanceTimersByTimeAsync(0);
    collect(19);
    land();
    collect();
    await vi.advanceTimersByTimeAsync(5_000);
    const second = dropOneForOwner(ctx);
    await vi.advanceTimersByTimeAsync(0);
    land(21);
    collect();
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await first).picked).toBe("owner");
    expect((await second).picked).toBe("unknown");
    expect(clicks).toHaveLength(2);
    checkReleased();
  });

  it.each([
    "old",
    "wrong item",
    "ambiguous",
    "merged",
    "far spawn",
    "wrong way",
    "stationary",
    "no raw count",
    "multiple",
    "zero",
    "before spawn",
    "before metadata",
    "gone first",
    "changed owner",
    "unknown collector",
    "expired",
  ])("leaves %s unresolved", async (reason) => {
    const { ctx, bot, owner, land, spawn, metadata, move, collect, gone, checkReleased } = scene();
    if (reason === "old") land();
    const result = dropOneForOwner(ctx);
    await vi.advanceTimersByTimeAsync(0);
    switch (reason) {
      case "old":
        metadata();
        collect();
        break;
      case "wrong item":
        land(20, "bread");
        collect();
        break;
      case "ambiguous":
        land();
        land(21);
        collect();
        break;
      case "merged":
        land();
        metadata(20, 2);
        metadata();
        collect();
        break;
      case "far spawn":
        spawn(20, 10);
        metadata();
        move();
        collect();
        break;
      case "wrong way":
        land();
        move(20, 2.5);
        move();
        collect();
        break;
      case "stationary":
        spawn();
        metadata();
        owner.position.z = -0.5;
        collect();
        break;
      case "no raw count":
        land();
        bot.emit("playerCollect", owner, bot.entities[20]!);
        gone();
        break;
      case "multiple":
        land();
        collect(20, 11, 2);
        break;
      case "zero":
        land();
        collect(20, 11, 0);
        break;
      case "before spawn":
        collect();
        land();
        break;
      case "before metadata":
        spawn();
        collect();
        metadata();
        move();
        break;
      case "gone first":
        land();
        gone();
        collect();
        break;
      case "changed owner":
        land();
        bot.players.Alice!.entity = bot.entities[11] = player(11, "Alice", -1.5);
        collect();
        break;
      case "unknown collector":
        land();
        collect(20, 50);
        break;
      case "expired":
        land();
        ctx.assertCurrent = () => {
          throw Error("expired");
        };
        collect();
        break;
    }
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await result).toEqual({ sent: true, removed: 1, picked: "unknown" });
    checkReleased();
  });

  it("releases listeners after five seconds and never replays a late collect", async () => {
    const { ctx, land, collect, clicks, checkReleased } = scene();
    let settled = false;
    const result = dropOneForOwner(ctx).then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(0);
    land();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    checkReleased();
    collect();
    expect(await result).toEqual({ sent: true, removed: 1, picked: "unknown" });
    expect(clicks).toHaveLength(1);
  });

  it.each(["abort", "end", "respawn", "timeout"] as const)(
    "cleans up on %s during a stalled server refresh",
    async (reason) => {
      const { ctx, clicks, controller, bot, land, collect, checkReleased } = scene();
      const server = Promise.withResolvers<number>();
      ctx.refreshCount = async () => (clicks.length ? server.promise : 4);
      let settled = false;
      const result = dropOneForOwner(ctx).then((value) => {
        settled = true;
        return value;
      });
      await vi.advanceTimersByTimeAsync(0);
      land();
      if (reason === "abort") controller.abort();
      if (reason === "end") bot.emit("end", "disconnected");
      if (reason === "respawn") bot.emit("respawn");
      await vi.advanceTimersByTimeAsync(reason === "timeout" ? 5000 : 0);
      expect(settled).toBe(true);
      checkReleased();
      server.resolve(3);
      collect();
      expect(await result).toEqual({ sent: true, removed: null, picked: "unknown" });
      expect(clicks).toHaveLength(1);
    },
  );
});
