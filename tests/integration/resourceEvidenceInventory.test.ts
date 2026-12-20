import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Vec3 } from "vec3";
import { ResourceEvidenceClient } from "../../src/minecraft/resourceEvidenceClient.js";
import { OperationWriterFence } from "../../src/minecraft/operationWriterFence.js";
import { ServerInventoryMirror } from "../../src/minecraft/serverInventoryMirror.js";
import { MineflayerResourceReader } from "../../src/minecraft/mineflayerResourceReader.js";
import {
  decodeEvidenceRequest,
  encodeEvidenceResponse,
  type EvidenceCraft,
  type EvidenceInventory,
  type EvidenceRequest,
} from "../../src/minecraft/resourceEvidenceProtocol.js";

const require = createRequire(import.meta.url);
const CHANNEL = "whitelily:resource_evidence_v1";
const epoch = {
  session: "11111111-1111-4111-8111-111111111111",
  world: "22222222-2222-4222-8222-222222222222",
};
const cleanups: (() => void)[] = [];
function fixture(withEvidence = true) {
  const registry = require("minecraft-data")("1.21.5");
  const world = new (require("prismarine-world")("1.21.5"))().sync;
  const facts: EvidenceInventory = {
    slots: Array.from({ length: 41 }, () => null),
    menu: "inventory",
    grid: [null, null, null, null],
    cursor: null,
    complete: true,
  };
  facts.slots[25] = { name: "minecraft:wheat_seeds", count: 5 };
  const craft: EvidenceCraft = { verified: false, takes: [] };
  const requests: EvidenceRequest[] = [];
  let seq = 0;
  let held: EvidenceRequest | undefined;
  let hold = false;
  const respond = (request: EvidenceRequest) => {
    transport.emit("custom_payload", {
      channel: CHANNEL,
      data: encodeEvidenceResponse({
        v: 1,
        rid: request.rid,
        kind: request.kind,
        epoch,
        seq: String(++seq),
        status: facts.complete || request.kind === "hello" ? "ready" : "unverified",
        ...(!facts.complete && request.kind !== "hello"
          ? { reason: "inventory_incomplete" as const }
          : {}),
        ...(request.op ? { op: request.op } : {}),
        ...(request.kind === "hello"
          ? { capabilities: { inventory: true, craftPickup: true } }
          : {}),
        ...(["snapshot", "seal"].includes(request.kind) ? { inventory: facts } : {}),
        ...(request.kind === "seal" ? { craft } : {}),
      }),
    });
  };
  const transport = Object.assign(new EventEmitter(), {
    write(name: string, packet: any) {
      if (name !== "custom_payload" || packet.channel !== CHANNEL) return;
      const request = decodeEvidenceRequest(packet.data);
      requests.push(request);
      if (hold && request.kind === "snapshot") held = request;
      else respond(request);
    },
  });
  let current = true;
  const bot = Object.assign(new EventEmitter(), {
    _client: transport,
    registry,
    world,
    game: { minY: -64, height: 384 },
    entity: { position: new Vec3(0, 64, 0) },
    blockAt: (p: Vec3) => world.getBlock(p),
    inventory: require("prismarine-windows")("1.21.5").createWindow(
      0,
      "minecraft:inventory",
      "fixture",
    ),
    currentWindow: null as { id: number } | null,
  });
  const writers = new OperationWriterFence(transport, {
    now: Date.now,
    isSessionCurrent: () => current,
    onRejectedWrite: () => {},
  });
  const evidence = new ResourceEvidenceClient(transport, {
    isCurrent: () => current,
    revision: () => writers.revision(),
    now: Date.now,
  });
  const mirror = new ServerInventoryMirror(bot, writers, withEvidence ? evidence : undefined);
  const reader = new MineflayerResourceReader(
    bot,
    () => current,
    mirror,
    withEvidence ? evidence : undefined,
  );
  cleanups.push(() => {
    reader.close();
    mirror.close();
    evidence.close();
    current = false;
    writers.close();
  });
  let op = 0;
  const write = () => {
    const cap = writers.open(
      {
        taskLease: { id: "controlled-task", startedAt: Date.now() },
        worldGeneration: 1,
        actionDeadlineAt: Date.now() + 1000,
        isLive: () => true,
      },
      String(++op),
    );
    writers.run(cap, () =>
      transport.write("window_click", { windowId: 0, slot: 9, mode: 0, changedSlots: [] }),
    );
    writers.revoke(cap);
  };
  const frame = () => {
    const Item = require("prismarine-item")("1.21.5");
    transport.emit(
      "packet",
      {
        windowId: 0,
        stateId: 1,
        items: Array.from({ length: 46 }, () => Item.toNotch(null)),
        carriedItem: Item.toNotch(null),
      },
      { name: "window_items", state: "play" },
    );
  };
  return {
    reader,
    mirror,
    evidence,
    transport,
    bot,
    facts,
    craft,
    requests,
    write,
    frame,
    hold: () => {
      hold = true;
    },
    hasHeld: () => held !== undefined,
    flush: () => {
      expect(held).toBeDefined();
      respond(held!);
      held = undefined;
    },
    stale: () => {
      current = false;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.useRealTimers();
});

describe("production reader and ordered inventory evidence (automated transport)", () => {
  it("supports an owned reader without replacing or closing the shared evidence writer", async () => {
    const f = fixture();
    const writer = f.transport.write;
    const reader = new MineflayerResourceReader(f.bot, () => true, undefined, f.evidence);
    try {
      expect((await reader.inventory(new AbortController().signal)).complete).toBe(true);
    } finally {
      reader.close();
    }
    expect(f.transport.write).toBe(writer);
    expect((await f.reader.inventory(new AbortController().signal)).complete).toBe(true);
  });

  it("rechecks the original read deadline between the client snapshot and reader continuation", async () => {
    const f = fixture();
    await f.evidence.hello(new AbortController().signal);
    f.hold();
    const result = f.reader.inventory(new AbortController().signal);
    const outcome = result.then(
      () => null,
      (error: unknown) => error,
    );
    await Promise.resolve();
    f.flush();
    // The client's queued continuation runs first and passes at time0; the
    // reader's continuation is queued after this clock transition.
    Promise.resolve().then(() => vi.setSystemTime(2000));
    expect(await outcome).toMatchObject({ message: "RESOURCE_EVIDENCE_TIMEOUT" });
    expect(() => f.mirror.view()).toThrow("RESOURCE_EVIDENCE_STALE");
  });

  it("never falls back to raw or SDK complete inventory when Bridge evidence is unavailable", async () => {
    const f = fixture(false);
    f.frame();
    const Item = require("prismarine-item")("1.21.5");
    f.bot.inventory.updateSlot(9, new Item(f.bot.registry.itemsByName.bread.id, 64));
    await expect(f.reader.inventory(new AbortController().signal)).rejects.toThrow(
      "RESOURCE_EVIDENCE_UNSUPPORTED",
    );
  });

  it("projects all server material and equipment slots while accepting a settled own CraftingMenu", async () => {
    const f = fixture();
    f.bot.currentWindow = { id: 4 };
    f.facts.menu = "crafting";
    f.facts.grid = Array.from({ length: 9 }, () => null);
    f.facts.slots[0] = { name: "minecraft:wheat_seeds", count: 2 };
    for (const [index, name] of [
      [36, "iron_boots"],
      [37, "iron_leggings"],
      [38, "iron_chestplate"],
      [39, "iron_helmet"],
      [40, "shield"],
    ] as const)
      f.facts.slots[index] = { name: `minecraft:${name}`, count: 1 };
    expect(await f.reader.inventory(new AbortController().signal)).toEqual({
      items: [{ name: "wheat_seeds", count: 7 }],
      equipment: [
        { name: "iron_helmet", count: 1, destination: "head" },
        { name: "iron_chestplate", count: 1, destination: "torso" },
        { name: "iron_leggings", count: 1, destination: "legs" },
        { name: "iron_boots", count: 1, destination: "feet" },
        { name: "shield", count: 1, destination: "offhand" },
      ],
      complete: true,
      observedAt: "1970-01-01T00:00:00.000Z",
    });
    expect(f.requests.map((r) => r.kind)).toEqual(["hello", "snapshot"]);
  });

  it("installs only the exact current producer object, never a copy or another client's facts", async () => {
    const f = fixture();
    await f.evidence.hello(new AbortController().signal);
    const snapshot = await f.evidence.snapshot(new AbortController().signal, 2000);
    expect(() => f.mirror.installSnapshot({ ...snapshot })).toThrow("RESOURCE_EVIDENCE_STALE");
    const other = fixture();
    await other.evidence.hello(new AbortController().signal);
    const foreign = await other.evidence.snapshot(new AbortController().signal, 2000);
    expect(() => f.mirror.installSnapshot(foreign)).toThrow("RESOURCE_EVIDENCE_STALE");
    f.mirror.installSnapshot(snapshot);
    expect(f.mirror.view().complete).toBe(true);
  });

  it("only a fresh ordered snapshot clears pending; raw frames and ping never do", async () => {
    const f = fixture();
    await f.reader.inventory(new AbortController().signal);
    f.write();
    f.frame();
    f.transport.emit("ping", { id: 1 });
    expect(() => f.mirror.view()).toThrow("RESOURCE_EVIDENCE_STALE");
    expect((await f.reader.inventory(new AbortController().signal)).complete).toBe(true);
    f.write();
    expect(() => f.mirror.view()).toThrow("RESOURCE_EVIDENCE_STALE");
  });

  it.each(["before_reply", "after_reply"] as const)(
    "refuses a new write %s without clearing newer pending state",
    async (boundary) => {
      const f = fixture();
      await f.evidence.hello(new AbortController().signal);
      f.hold();
      const result = f.reader.inventory(new AbortController().signal);
      const outcome = result.then(
        () => null,
        (error: unknown) => error,
      );
      await Promise.resolve();
      if (boundary === "before_reply") f.write();
      if (f.hasHeld()) f.flush();
      if (boundary === "after_reply") f.write();
      expect(await outcome).toMatchObject({ message: "RESOURCE_EVIDENCE_STALE" });
      expect(() => f.mirror.view()).toThrow("RESOURCE_EVIDENCE_STALE");
    },
  );

  it.each(["cursor", "grid", "unknown_menu"] as const)(
    "preserves incomplete server facts for %s without making materials complete",
    async (kind) => {
      const f = fixture();
      f.facts.complete = false;
      if (kind === "cursor") f.facts.cursor = { name: "minecraft:bread", count: 3 };
      else if (kind === "grid") f.facts.grid[0] = { name: "minecraft:wheat", count: 3 };
      else {
        f.facts.menu = "unsupported";
        f.facts.grid = [];
      }
      const view = await f.reader.inventory(new AbortController().signal);
      expect(view.items).toEqual([{ name: "wheat_seeds", count: 5 }]);
      expect(view.complete).toBe(false);
    },
  );

  it("can consume a sealed complete inventory independently of unverified craft provenance", async () => {
    const f = fixture();
    await f.evidence.hello(new AbortController().signal);
    await f.evidence.begin("1", new AbortController().signal, 2000);
    const seal = await f.evidence.seal("1", 0n, new AbortController().signal, 2000);
    expect(seal.craft.verified).toBe(false);
    f.mirror.installSnapshot(seal);
    expect(f.mirror.view()).toMatchObject({
      complete: true,
      items: [{ name: "wheat_seeds", count: 5 }],
    });
  });

  it("borrowed reader closure leaves the shared evidence client usable", async () => {
    const f = fixture();
    await f.reader.inventory(new AbortController().signal);
    f.reader.close();
    const snapshot = await f.evidence.snapshot(new AbortController().signal, 2000);
    f.mirror.installSnapshot(snapshot);
    expect(f.mirror.view().complete).toBe(true);
  });

  it("installs the exact seal covering an accepted write and invalidates it again on the next write", async () => {
    const f = fixture();
    await f.evidence.hello(new AbortController().signal);
    await f.evidence.begin("1", new AbortController().signal, 2000);
    f.write();
    f.facts.slots[25] = { name: "minecraft:wheat_seeds", count: 1 };
    const seal = await f.evidence.seal("1", 1n, new AbortController().signal, 2000);
    f.mirror.installSnapshot(seal);
    expect(f.mirror.view()).toMatchObject({
      complete: true,
      items: [{ name: "wheat_seeds", count: 1 }],
    });
    f.write();
    expect(() => f.mirror.installSnapshot(seal)).toThrow("RESOURCE_EVIDENCE_STALE");
    expect(() => f.mirror.view()).toThrow("RESOURCE_EVIDENCE_STALE");
  });

  it("keeps verified craft facts independent of an incomplete inventory dimension", async () => {
    const f = fixture();
    await f.evidence.hello(new AbortController().signal);
    await f.evidence.begin("1", new AbortController().signal, 2000);
    f.facts.complete = false;
    f.facts.cursor = { name: "minecraft:wheat", count: 1 };
    f.craft.verified = true;
    f.craft.takes = [{ takeId: "1", itemName: "minecraft:bread", usableCount: 1 }];
    const seal = await f.evidence.seal("1", 0n, new AbortController().signal, 2000);
    expect(f.evidence.ownsSeal(seal)).toBe(true);
    expect(seal.craft).toEqual({
      verified: true,
      takes: [{ takeId: "1", itemName: "minecraft:bread", usableCount: 1 }],
    });
    f.mirror.installSnapshot(seal);
    expect(f.mirror.view().complete).toBe(false);
  });

  it.each(["abort", "session", "respawn"] as const)(
    "does not install facts after %s between client and reader continuations",
    async (boundary) => {
      const f = fixture();
      await f.evidence.hello(new AbortController().signal);
      f.hold();
      const abort = new AbortController();
      const outcome = f.reader.inventory(abort.signal).then(
        () => null,
        (error: unknown) => error,
      );
      await Promise.resolve();
      f.flush();
      Promise.resolve().then(() => {
        if (boundary === "abort") abort.abort();
        else if (boundary === "session") f.stale();
        else f.transport.emit("respawn");
      });
      expect(await outcome).toBeInstanceOf(Error);
      expect(() => f.mirror.view()).toThrow("RESOURCE_EVIDENCE_STALE");
    },
  );

  it("never retimestamps a snapshot while the reader's own continuation is delayed", async () => {
    const f = fixture();
    await f.evidence.hello(new AbortController().signal);
    f.hold();
    const result = f.reader.inventory(new AbortController().signal);
    await Promise.resolve();
    f.flush();
    Promise.resolve().then(() => vi.setSystemTime(500));
    expect((await result).observedAt).toBe("1970-01-01T00:00:00.000Z");
    expect(Date.now()).toBe(500);
  });
});
