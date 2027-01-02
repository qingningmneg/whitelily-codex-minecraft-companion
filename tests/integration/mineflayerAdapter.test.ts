import { EventEmitter, getEventListeners } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pathfinderPackage from "mineflayer-pathfinder";
import { Vec3 } from "vec3";

const { createBot, pathfinder, Movements, createBridgeProofIssuer, issueProof, closeIssuer } =
  vi.hoisted(() => {
    class SafeMovements {
      canDig = true;
      readonly blocksToAvoid = new Set<number>();
      scafoldingBlocks = [1];
      getNeighbors(_node: {
        x: number;
        y: number;
        z: number;
      }): Array<{ x: number; y: number; z: number }> {
        return [];
      }
    }
    return {
      createBot: vi.fn(),
      pathfinder: vi.fn(),
      Movements: SafeMovements,
      createBridgeProofIssuer: vi.fn(),
      issueProof: vi.fn(),
      closeIssuer: vi.fn(),
    };
  });

vi.mock("mineflayer", () => ({ createBot }));
vi.mock("mineflayer-pathfinder", async (importOriginal) => {
  const { default: actual } = await importOriginal<{ default: typeof pathfinderPackage }>();
  const goals = actual.goals;
  return {
    default: { pathfinder, goals, Movements },
    pathfinder,
    goals,
    Movements,
  };
});
vi.mock("../../src/minecraft/bridgeProofIssuer.js", () => ({ createBridgeProofIssuer }));

import {
  fuelOutputCapacity,
  MineflayerAdapter,
  smeltWaitTicks,
} from "../../src/minecraft/mineflayerAdapter.js";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { captureWriterCallback } from "../../src/minecraft/operationWriterFence.js";
import { ORE_CONFIRM_REQUIRED, ORE_TOOL_REQUIRED } from "../../src/minecraft/oreGuard.js";
import {
  createWorldSnapshot,
  type EntityTracking,
} from "../../src/minecraft/mineflayerObservation.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { createPickupBreadFixture } from "../support/serverEvidenceFixture.js";
import { createCompanionHarness } from "../support/companionHarness.js";
import { scenarioDecision, scenarioOutcome } from "../support/resourceScenarioFixtures.js";
import {
  decodeEvidenceRequest,
  encodeEvidenceResponse,
  type EvidenceInventory,
  type EvidenceRequest,
} from "../../src/minecraft/resourceEvidenceProtocol.js";

const { GoalNear, GoalBlock, GoalLookAtBlock } = pathfinderPackage.goals;

interface FakeEntity {
  id: number;
  name: string;
  type: string;
  position: { x: number; y: number; z: number };
  getDroppedItem?(): { name: string } | null;
}

interface FakeItem {
  name: string;
  count: number;
  type: number;
}

class FakeFurnace {
  input: FakeItem | null = null;
  fuel: FakeItem | null = null;
  output: FakeItem | null = null;
  progress: number | null = 0;
  readonly close = vi.fn();
  readonly inputItem = vi.fn(() => this.input);
  readonly fuelItem = vi.fn(() => this.fuel);
  readonly outputItem = vi.fn(() => this.output);
  readonly putInput = vi.fn(async (type: number, _metadata: number | null, count: number) => {
    this.input = { name: "iron_ore", type, count };
  });
  readonly putFuel = vi.fn(async (type: number, _metadata: number | null, count: number) => {
    this.fuel = { name: "coal", type, count };
  });
  readonly takeOutput = vi.fn(async () => this.output);
}

class FakeBot extends EventEmitter {
  throwOnEvent: string | undefined;
  readonly game: { dimension: unknown; gameMode: string } = {
    dimension: "overworld",
    gameMode: "survival",
  };
  readonly _client = Object.assign(new EventEmitter(), {
    write: vi.fn(),
    end: vi.fn(),
    socket: { end: vi.fn(), destroy: vi.fn() },
  });
  readonly supportFeature = vi.fn(() => false);
  readonly chat = vi.fn();
  readonly loadPlugin = vi.fn();
  readonly end = vi.fn();
  readonly clearControlStates = vi.fn();
  readonly setControlState = vi.fn();
  readonly look = vi.fn(async (_yaw: number, _pitch: number, _force: boolean) => undefined);
  readonly lookAt = vi.fn(async () => undefined);
  readonly equip = vi.fn<(...args: unknown[]) => Promise<void>>(
    async (): Promise<void> => undefined,
  );
  readonly activateItem = vi.fn();
  readonly activateBlock = vi.fn<(...args: unknown[]) => Promise<void>>(
    async (): Promise<void> => undefined,
  );
  readonly deactivateItem = vi.fn();
  readonly fish = vi.fn<() => Promise<void>>(async (): Promise<void> => undefined);
  readonly consume = vi.fn<() => Promise<void>>(async (): Promise<void> => undefined);
  readonly sleep = vi.fn<(...args: unknown[]) => Promise<void>>(
    async (): Promise<void> => undefined,
  );
  readonly wake = vi.fn<() => Promise<void>>(async (): Promise<void> => undefined);
  readonly isABed = vi.fn<(block: unknown) => boolean>(() => false);
  readonly canDigBlock = vi.fn<(block: unknown) => boolean>(() => true);
  readonly attack = vi.fn();
  readonly dig = vi.fn<(...args: unknown[]) => Promise<void>>(async (): Promise<void> => undefined);
  readonly stopDigging = vi.fn<() => unknown>();
  readonly placeBlock = vi.fn<(...args: unknown[]) => Promise<void>>(
    async (): Promise<void> => undefined,
  );
  readonly craft = vi.fn<(...args: unknown[]) => Promise<void>>(
    async (): Promise<void> => undefined,
  );
  readonly recipesFor = vi.fn<(...args: unknown[]) => unknown[]>(() => []);
  readonly waitForTicks = vi.fn<() => Promise<void>>(async (): Promise<void> => undefined);
  readonly openFurnace = vi.fn<(block: unknown) => Promise<FakeFurnace>>();
  readonly findBlock = vi.fn<(options: unknown) => unknown>(() => null);
  readonly findBlocks = vi.fn<(options: unknown) => Array<{ x: number; y: number; z: number }>>(
    () => [],
  );
  readonly blockAt = vi.fn<(position: unknown) => unknown>(() => null);
  readonly nearestEntity = vi.fn<(predicate: (entity: FakeEntity) => boolean) => FakeEntity | null>(
    () => null,
  );
  readonly pathfinder = {
    goto: vi.fn<(...args: unknown[]) => Promise<void>>(async (): Promise<void> => undefined),
    getPathTo: vi.fn(() => ({ status: "success", path: [] })),
    getPathFromTo: vi.fn(function* () {
      yield { result: { status: "success", path: [] } };
    }),
    movements: { kind: "default" },
    setMovements: vi.fn(),
    setGoal: vi.fn(),
    stop: vi.fn(),
  };
  fishingWater: { x: number; y: number; z: number }[] = [];
  blockTypeReads = 0;
  readonly world = {
    getBlockType: ({ x, y, z }: Vec3) => {
      this.blockTypeReads++;
      return this.fishingWater.some((p) => p.x === x && p.y === y && p.z === z)
        ? this.registry.blocksByName.water.id
        : this.registry.blocksByName.air.id;
    },
    raycast: vi.fn<(...args: unknown[]) => unknown>(() => null),
  };
  readonly registry = {
    blocksByName: {
      stone: { id: 1, name: "stone" },
      water: { id: 9, name: "water" },
      bubble_column: { id: 10, name: "bubble_column" },
      seagrass: { id: 11, name: "seagrass" },
      tall_seagrass: { id: 12, name: "tall_seagrass" },
      kelp: { id: 13, name: "kelp" },
      kelp_plant: { id: 14, name: "kelp_plant" },
      furnace: { id: 61, name: "furnace" },
      white_bed: { id: 100, name: "white_bed" },
      blue_bed: { id: 121, name: "blue_bed" },
      crafting_table: { id: 58, name: "crafting_table" },
      wheat: { id: 59, name: "wheat" },
      dirt: { id: 3, name: "dirt" },
      grass_block: { id: 2, name: "grass_block" },
      farmland: { id: 60, name: "farmland" },
      air: { id: 0, name: "air" },
    },
    itemsByName: {
      stick: { id: 2, name: "stick" },
      stone: { id: 1, name: "stone" },
      blue_bed: { id: 121, name: "blue_bed" },
      fishing_rod: { id: 346, name: "fishing_rod" },
      bread: { id: 297, name: "bread" },
      wheat_seeds: { id: 295, name: "wheat_seeds" },
      wooden_hoe: { id: 290, name: "wooden_hoe" },
      iron_ore: { id: 15, name: "iron_ore" },
      coal: { id: 263, name: "coal" },
      tnt: { id: 46, name: "tnt" },
      lava_bucket: { id: 327, name: "lava_bucket" },
      flint_and_steel: { id: 259, name: "flint_and_steel" },
      fire_charge: { id: 385, name: "fire_charge" },
    },
    foodsByName: { bread: { id: 297, name: "bread", foodPoints: 5 } },
  };
  readonly entity = { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0 };
  inventoryItems: FakeItem[] = [{ name: "stick", count: 2, type: 2 }];
  readonly inventory = { items: () => this.inventoryItems };
  readonly players: Record<string, { entity?: FakeEntity }> = {};
  readonly entities: Record<string, FakeEntity> = {};
  readonly time = { timeOfDay: 1000 };
  heldItem: FakeItem | null = null;
  isSleeping = false;
  health = 20;
  food = 20;
  isRaining = false;
  thunderState = 0;

  override on(eventName: string | symbol, listener: (...args: any[]) => void): this {
    const result = super.on(eventName, listener);
    if (eventName === this.throwOnEvent) throw new Error(`attach failed for ${String(eventName)}`);
    return result;
  }
}

function config() {
  return {
    host: "127.0.0.1" as const,
    port: 25565,
    botUsername: "WhiteLily" as const,
    ownerUsername: "TestOwner",
    dataRoot: "C:\\WhiteLilyData",
  };
}

function inventoryEvidenceResponder(bot: FakeBot) {
  const requests: EvidenceRequest[] = [];
  const pending: Buffer[] = [];
  const facts: EvidenceInventory = {
    slots: Array.from({ length: 41 }, () => null),
    menu: "inventory",
    grid: [null, null, null, null],
    cursor: null,
    complete: true,
  };
  facts.slots[25] = { name: "minecraft:wheat_seeds", count: 5 };
  let world = "22222222-2222-4222-8222-222222222222";
  let seq = 0;
  let hold = false;
  const deliver = (data: Buffer) =>
    bot._client.emit("custom_payload", { channel: "whitelily:resource_evidence_v1", data });
  bot._client.write.mockImplementation((name, packet) => {
    if (name !== "custom_payload" || packet.channel !== "whitelily:resource_evidence_v1") return;
    const request = decodeEvidenceRequest(packet.data);
    requests.push(request);
    const data = encodeEvidenceResponse({
      v: 1,
      rid: request.rid,
      kind: request.kind,
      epoch: { session: "11111111-1111-4111-8111-111111111111", world },
      seq: String(++seq),
      status: "ready",
      ...(request.op ? { op: request.op } : {}),
      ...(request.kind === "hello" ? { capabilities: { inventory: true, craftPickup: true } } : {}),
      ...(request.kind === "identity"
        ? {
            identity: {
              saveId: "33333333-3333-4333-8333-333333333333",
              actorId: "44444444-4444-4444-8444-444444444444",
            },
          }
        : {}),
      ...(request.kind === "snapshot" ? { inventory: facts } : {}),
      ...(request.kind === "seal"
        ? {
            inventory: facts,
            craft: {
              verified: true,
              takes: [{ takeId: "1", itemName: "minecraft:bread", usableCount: 3 }],
            },
          }
        : {}),
    });
    if (hold && request.kind === "snapshot") pending.push(data);
    else deliver(data);
  });
  return {
    facts,
    requests,
    hold: () => {
      hold = true;
    },
    rotate: () => {
      hold = false;
      world = "33333333-3333-4333-8333-333333333333";
    },
    release: () => {
      for (const data of pending.splice(0)) deliver(data);
    },
  };
}

function bedDimensionRegistry(bedWorks: unknown = { type: "byte", value: 1 }) {
  return {
    id: "minecraft:dimension_type",
    entries: [
      {
        key: "minecraft:overworld",
        value: {
          type: "compound",
          value: {
            min_y: { type: "int", value: -64 },
            height: { type: "int", value: 384 },
            bed_works: bedWorks,
          },
        },
      },
    ],
  };
}

const ownedAdapters = new Set<MineflayerAdapter>();

function createOwnedAdapter(
  options: ConstructorParameters<typeof MineflayerAdapter>[0],
): MineflayerAdapter {
  const adapter = new MineflayerAdapter(options);
  ownedAdapters.add(adapter);
  return adapter;
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function settleMicrotasks(rounds = 20): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
}

function emulateFloorOriginBlockSearch(bot: FakeBot, positions: FakeEntity["position"][]) {
  // The external SDK floors its search origin, bounds candidates, then sorts
  // by that floored origin. Keep this assumption separate from adapter logic.
  bot.findBlocks.mockImplementation((value: unknown) => {
    const options = value as { maxDistance: number; count?: number };
    const origin = {
      x: Math.floor(bot.entity.position.x),
      y: Math.floor(bot.entity.position.y),
      z: Math.floor(bot.entity.position.z),
    };
    const distance = (position: FakeEntity["position"]) =>
      Math.hypot(position.x - origin.x, position.y - origin.y, position.z - origin.z);
    return positions
      .filter((position) => distance(position) <= options.maxDistance)
      .sort((left, right) => distance(left) - distance(right))
      .slice(0, options.count ?? 1);
  });
  bot.blockAt.mockImplementation((position: unknown) => ({
    name: "furnace",
    position,
    getProperties: () => ({ facing: "north", lit: false }),
  }));
  bot.findBlock.mockImplementation((options: unknown) => {
    const first = bot.findBlocks(options)[0];
    return first ? bot.blockAt(first) : null;
  });
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

afterEach(async () => {
  const adapters = [...ownedAdapters];
  ownedAdapters.clear();
  // Stop this test's retry timers before another test installs global SDK mocks.
  // Some fixtures intentionally exercise terminal disconnect failures.
  await Promise.all(adapters.map((adapter) => adapter.disconnect().catch(() => undefined)));
  vi.useRealTimers();
});

describe("createWorldSnapshot", () => {
  it("omits malformed transient entities without making the trusted snapshot unusable", () => {
    const bot = new FakeBot();
    bot.entities.valid = {
      id: 7,
      name: "item",
      type: "other",
      position: { x: 2, y: 64, z: 1 },
    };
    bot.entities.missingKind = {
      id: 8,
      position: { x: 3, y: 64, z: 1 },
    } as unknown as FakeEntity;
    bot.entities.nonFinitePosition = {
      id: 9,
      name: "item",
      type: "other",
      position: { x: Number.NaN, y: 64, z: 1 },
    };

    const snapshot = createWorldSnapshot(bot as never, "TestOwner", {
      hostileEntityIds: new Set(),
      droppedItemEntityIds: new Set(),
    });

    expect(snapshot.nearbyEntities).toEqual([
      { id: 7, kind: "item", position: { x: 2, y: 64, z: 1 } },
    ]);
  });

  it("bounds projection output, returns fresh values, and leaves tracking input unchanged", () => {
    const bot = new FakeBot();
    bot.inventoryItems = Array.from({ length: 40 }, (_, index) => ({
      name: `item_${index}`,
      count: index + 1,
      type: index,
    }));
    for (let index = 0; index < 70; index += 1) {
      bot.entities[String(index)] = {
        id: index,
        name: `hostile_${index}`,
        type: "hostile",
        position: { x: index + 1, y: 64, z: 0 },
      };
    }
    const hostileEntityIds = new Set(Array.from({ length: 70 }, (_, index) => index));
    const droppedItemEntityIds = new Set([100, 101]);
    const worldSpawn = { x: 10, y: 70, z: -20 };
    bot.players.TestOwner = {
      entity: {
        id: 500,
        name: "player",
        type: "player",
        position: { x: 5, y: 64, z: 5 },
      },
    };
    const tracking: EntityTracking = {
      worldSpawn,
      hostileEntityIds,
      droppedItemEntityIds,
    };

    const first = createWorldSnapshot(bot as never, "TestOwner", tracking);
    const second = createWorldSnapshot(bot as never, "TestOwner", tracking);

    expect(first.inventorySummary).toHaveLength(36);
    expect(first.nearbyEntities).toHaveLength(64);
    expect(first.nearbyHostiles).toHaveLength(64);
    expect(first.nearbyHostiles[0]).toMatchObject({
      entityId: 0,
      kind: "hostile_0",
      position: { x: 1, y: 64, z: 0 },
    });
    expect(hostileEntityIds).toHaveLength(70);
    expect(droppedItemEntityIds).toEqual(new Set([100, 101]));
    expect(first).not.toBe(second);
    expect(first.botPosition).not.toBe(bot.entity.position);
    expect(first.botPosition).not.toBe(second.botPosition);
    expect(first.worldSpawn).not.toBe(worldSpawn);
    expect(first.ownerPosition).not.toBe(bot.players.TestOwner?.entity?.position);
    expect(first.ownerPosition).not.toBe(second.ownerPosition);
    expect(first.inventorySummary[0]).not.toBe(second.inventorySummary[0]);
    expect(first.nearbyEntities?.[0]?.position).not.toBe(second.nearbyEntities?.[0]?.position);
    expect(first.nearbyHostiles[0]?.position).not.toBe(second.nearbyHostiles[0]?.position);

    first.worldSpawn!.x = 999;
    first.inventorySummary[0]!.count = 999;
    first.nearbyEntities![0]!.position.x = 999;
    expect(second.worldSpawn).toEqual({ x: 10, y: 70, z: -20 });
    expect(second.inventorySummary[0]).toEqual({ name: "item_0", count: 1 });
    expect(second.nearbyEntities?.[0]).toMatchObject({
      id: 0,
      position: { x: 1, y: 64, z: 0 },
    });
  });
});

describe("MineflayerAdapter", () => {
  describe("confirmed Java chat-only connection", () => {
    it.each([
      ["1.20.1", 763],
      ["1.21.11", 774],
      ["1.21.10", 773],
    ] as const)(
      "checks %s and publishes chat without evidence or transport reuse",
      async (version, protocolVersion) => {
        const bot = Object.assign(new FakeBot(), {
          version: version === "1.21.10" ? "1.21.9" : version,
          protocolVersion,
        });
        createBot.mockReturnValue(bot);
        const originalWrite = bot._client.write;
        const adapter = createOwnedAdapter({ ...config(), basicJavaVersion: version });
        const events = vi.fn();
        adapter.onEvent(events);
        const pending = adapter.connect();
        await settleMicrotasks();
        expect(issueProof).toHaveBeenCalledWith(25565);
        expect(createBot).toHaveBeenCalledWith(
          expect.objectContaining({
            host: "127.0.0.1",
            auth: "offline",
            fakeHost: expect.stringContaining("WL1"),
          }),
        );
        bot.emit("chat", "TestOwner", "early");
        expect(events).not.toHaveBeenCalled();
        bot.emit("spawn");
        await pending;
        expect(events).toHaveBeenCalledWith({ kind: "connected" });
        bot.emit("chat", "TestOwner", "hello");
        expect(events).toHaveBeenCalledWith({
          kind: "chat",
          username: "TestOwner",
          message: "hello",
        });
        await adapter.say("hi");
        expect(bot.chat).toHaveBeenCalledWith("hi");
        await expect(adapter.say("/op TestOwner")).rejects.toThrow();
        await expect(adapter.getSaveIdentity(new AbortController().signal)).rejects.toThrow(
          "SAVE_IDENTITY_UNAVAILABLE",
        );
        expect(originalWrite).not.toHaveBeenCalled();
        bot.emit("end");
        await settleMicrotasks();
        expect(events).toHaveBeenCalledWith(expect.objectContaining({ kind: "connection_failed" }));
        expect(createBot).toHaveBeenCalledTimes(1);
      },
    );

    it.each(["unknown", "1.21.5", "1.18.2"])("rejects %s as a chat-only fallback", (version) => {
      expect(() => new MineflayerAdapter({ ...config(), basicJavaVersion: version })).toThrow(
        "MINECRAFT_VERSION_UNVERIFIED",
      );
      expect(createBot).not.toHaveBeenCalled();
    });

    it("fails closed before publishing the wrong protocol or an unverified session", async () => {
      const bot = Object.assign(new FakeBot(), { version: "1.21.5", protocolVersion: 770 });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter({ ...config(), basicJavaVersion: "1.21.11" });
      const events = vi.fn();
      adapter.onEvent(events);
      const pending = adapter.connect();
      await settleMicrotasks();
      bot.emit("spawn");
      await expect(pending).rejects.toThrow("MINECRAFT_VERSION_UNVERIFIED");
      expect(events).not.toHaveBeenCalled();
      expect(bot.end).toHaveBeenCalled();
    });

    it("does not convert proof failure into a direct login", async () => {
      issueProof.mockRejectedValue(new Error("unavailable"));
      const adapter = createOwnedAdapter({ ...config(), basicJavaVersion: "1.20.1" });
      await expect(adapter.connect()).rejects.toMatchObject({ code: "MINECRAFT_BRIDGE_REQUIRED" });
      expect(createBot).not.toHaveBeenCalled();
    });
  });

  describe("placement inventory wakeup", () => {
    async function setup() {
      const bot = new FakeBot();
      const items = vi.fn(() => bot.inventoryItems);
      const inventory = Object.assign(new EventEmitter(), { items });
      Object.assign(bot, { inventory });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot._client.emit("login", { worldName: "minecraft:overworld" });
      bot.emit("spawn");
      await connecting;
      const controller = new AbortController();
      const wait = () => adapter.waitForPlacementInventory("stick", 2, controller.signal);
      const initial = inventory.listenerCount("updateSlot");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const clean = () => {
        expect(inventory.listenerCount("updateSlot")).toBe(initial);
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(0);
      };
      return { bot, inventory, items, controller, adapter, wait, clean };
    }

    it("rereads after subscribing and never writes or equips", async () => {
      const { bot, wait, clean } = await setup();
      const write = vi.spyOn(bot._client, "write");
      bot.inventoryItems = [];
      await expect(wait()).resolves.toBe("hint");
      clean();
      expect(write).not.toHaveBeenCalled();
      write.mockRestore();
      expect(bot.equip).not.toHaveBeenCalled();
      expect(bot.placeBlock).not.toHaveBeenCalled();
    });

    it("ignores unrelated updates, split stacks and synchronous swaps until a real decrease", async () => {
      const { bot, wait, inventory, clean } = await setup();
      const one = { name: "stick", type: 2, count: 1 };
      const pending = wait();
      const resolved = vi.fn();
      void pending.then(resolved);
      bot.inventoryItems = [];
      inventory.emit("updateSlot", 9, { name: "stone" }, null);
      await flush();
      expect(resolved).not.toHaveBeenCalled();
      inventory.emit("updateSlot", 10, one, null);
      bot.inventoryItems = [one, { ...one, name: "minecraft:stick" }];
      inventory.emit("updateSlot", 11, null, one);
      await flush();
      expect(resolved).not.toHaveBeenCalled();
      bot.inventoryItems = [one];
      inventory.emit("updateSlot", 11, one, null);
      await expect(pending).resolves.toBe("hint");
      clean();
    });

    it("does not extend the 60 ms timer on repeated slot notifications", async () => {
      const { wait, inventory, clean } = await setup();
      const pending = wait();
      const resolved = vi.fn();
      void pending.then(resolved);
      await vi.advanceTimersByTimeAsync(59);
      inventory.emit("updateSlot", 12, null, { name: "stick" });
      await flush();
      expect(resolved).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBe("timer");
      clean();
    });

    it.each(["abort", "respawn", "disconnect"])("rejects a queued hint on %s", async (mode) => {
      const { bot, wait, inventory, controller, adapter, clean } = await setup();
      const rejected = expect(wait()).rejects.toMatchObject({ name: "AbortError" });
      bot.inventoryItems = [];
      inventory.emit("updateSlot", 12, { name: "stick" }, null);
      if (mode === "abort") controller.abort();
      else if (mode === "respawn")
        bot._client.emit("respawn", { worldName: "minecraft:overworld" });
      else await adapter.disconnect();
      await rejected;
      clean();
    });

    it("removes even a partially registered inventory callback", async () => {
      const { inventory, wait, clean } = await setup();
      const on = inventory.on.bind(inventory);
      vi.spyOn(inventory, "on").mockImplementationOnce((event, listener) => {
        on(event, listener);
        throw new Error("registration failed");
      });
      await expect(wait()).rejects.toThrow("registration failed");
      clean();
    });

    it("cleans up pre-abort and inventory read errors without leaking a slot listener", async () => {
      const { controller, items, wait, inventory, clean } = await setup();
      const pending = wait();
      items.mockImplementationOnce(() => {
        throw new Error("slot read failed");
      });
      inventory.emit("updateSlot", 9, { name: "stick" }, null);
      await expect(pending).rejects.toThrow("slot read failed");
      clean();
      controller.abort();
      await expect(wait()).rejects.toMatchObject({ name: "AbortError" });
      clean();
    });
  });

  it("observes only matching nearby live log drops and copies positions without authorizing a pickup", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const drop = (id: number, name = "spruce_log") => ({
      id,
      name: "item",
      type: "other",
      position: { x: -0.3, y: 69, z: 0.6 },
      isValid: true,
      getDroppedItem: () => ({ name, count: 1 }),
    });
    Object.assign(bot.entities, {
      1: drop(1),
      2: drop(2, "oak_log"),
      3: { ...drop(3), isValid: false },
      4: { ...drop(4), position: { x: NaN, y: 64, z: 0 } },
      5: {
        ...drop(5),
        getDroppedItem: () => {
          throw Error("missing metadata");
        },
      },
      6: { ...drop(6), position: { x: 42, y: 65, z: 0 } },
      7: { ...drop(7), type: "player" },
      8: drop(8, "diamond"),
      9: { ...drop(9), getDroppedItem: () => ({ name: "spruce_log", count: 0 }) },
    });
    const result = adapter.currentDroppedLogs("spruce_log");
    expect(result).toEqual([{ id: 1, position: { x: -0.3, y: 69, z: 0.6 } }]);
    result[0]!.position.x = 11;
    expect(adapter.currentDroppedLogs("spruce_log")[0]!.position.x).toBe(-0.3);
    expect(adapter.currentDroppedLogs("diamond")).toEqual([]);
    await expect(adapter.collectDropped(1, new AbortController().signal)).rejects.toThrow(
      /not authorized/,
    );
    delete bot.entities[1];
    expect(adapter.currentDroppedLogs("spruce_log")).toEqual([]);
  });
  it("faces only the owner's live eyes and verifies the actual rotation", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const signal = new AbortController().signal;
    const face = () => adapter.faceOwner("TestOwner", signal);
    expect(await face()).toBe("missing");
    const owner = {
      id: 7,
      type: "player",
      uuid: "owner",
      username: "TestOwner",
      isValid: true,
      eyeHeight: 1.27,
      position: { x: 3, y: 65, z: 0 },
    };
    Object.assign(bot.entity, { eyeHeight: 1.62 });
    Object.assign(bot.entities, { 7: owner });
    Object.assign(bot.players, {
      TestOwner: { entity: owner, username: "TestOwner", uuid: "owner", gamemode: 0 },
    });
    expect(await face()).toBe("unconfirmed");
    expect(bot.lookAt).toHaveBeenCalledWith(
      expect.objectContaining({ x: 3, y: 66.27, z: 0 }),
      true,
    );
    bot.entity.yaw = -Math.PI / 2;
    bot.entity.pitch = Math.atan2(0.65, 3);
    expect(await face()).toBe("aligned");
    expect(bot.lookAt).toHaveBeenCalledTimes(1);
    owner.position = { x: 0, y: 64, z: 0 };
    expect(await face()).toBe("overlap");
    owner.position = { x: 3, y: 64, z: 0 };
    delete bot.entities[7];
    expect(await face()).toBe("missing");
    expect(bot.lookAt).toHaveBeenCalledTimes(1);
    await expect(adapter.faceOwner("TestOwner", AbortSignal.abort())).rejects.toThrow();
  });
  it("contains a replacement-evidence failure plus total transport-fence failure while preserving its terminal diagnosis", async () => {
    const bot = new FakeBot();
    Object.assign(bot, { world: new EventEmitter() });
    inventoryEvidenceResponder(bot);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const failures: string[] = [];
    adapter.onEvent((event) => {
      if (event.kind === "connection_failed") failures.push(event.code);
    });
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const reader = adapter.getResourceReader();
    await reader.inventory(new AbortController().signal);
    const foreign = vi.fn();
    bot._client.on("respawn", foreign);
    const on = bot._client.on;
    bot._client.on = function (event, listener) {
      const result = on.call(this, event, listener);
      if (event === "custom_payload") throw new Error("controlled replacement observer failure");
      return result;
    };
    for (const close of [
      bot.end,
      bot._client.end,
      bot._client.socket.end,
      bot._client.socket.destroy,
    ])
      close.mockImplementation(() => {
        throw new Error("controlled close failure");
      });
    let thrown: unknown;
    try {
      bot._client.emit("respawn", { worldName: "minecraft:overworld" });
    } catch (error) {
      thrown = error;
    }
    try {
      await expect(reader.inventory(new AbortController().signal)).rejects.toThrow(
        "RESOURCE_QUERY_UNAVAILABLE",
      );
      await expect(adapter.connect()).rejects.toThrow("adapter is stopped");
      expect(failures).toEqual(["MINECRAFT_TRANSPORT_FENCE_FAILED"]);
      expect(createBot).toHaveBeenCalledTimes(1);
      expect(thrown).toBeUndefined();
      expect(foreign).toHaveBeenCalledTimes(1);
    } finally {
      bot._client.on = on;
      await expect(adapter.disconnect()).rejects.toMatchObject({
        name: "MineflayerTransportFenceError",
      });
    }
  });

  it("installs the private observer before plugins and keeps only current evidence listeners across repeated respawns", async () => {
    const bot = new FakeBot();
    Object.assign(bot, { world: new EventEmitter() });
    const bridge = inventoryEvidenceResponder(bot);
    bot.loadPlugin.mockImplementation(() => {
      expect(bot._client.listenerCount("custom_payload")).toBe(1);
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("login", { worldName: "minecraft:overworld" });
    bot.emit("spawn");
    await connecting;
    const listeners = bot._client.listenerCount("respawn");
    try {
      for (let index = 0; index < 5; index++) {
        bridge.rotate();
        bot._client.emit("respawn", { worldName: "minecraft:overworld" });
        expect(
          (await adapter.getResourceReader().inventory(new AbortController().signal)).complete,
        ).toBe(true);
        expect(bot._client.listenerCount("custom_payload")).toBe(1);
        expect(bot._client.listenerCount("respawn")).toBe(listeners);
      }
    } finally {
      await adapter.disconnect();
    }
    expect(bot._client.listenerCount("custom_payload")).toBe(0);
  });

  it("fences only the captured bot if constructing replacement world evidence fails without blocking later respawn listeners", async () => {
    const bot = new FakeBot();
    Object.assign(bot, { world: new EventEmitter() });
    inventoryEvidenceResponder(bot);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const reader = adapter.getResourceReader();
    const foreign = vi.fn();
    bot._client.on("respawn", foreign);
    const on = bot._client.on;
    bot._client.on = function (event, listener) {
      const result = on.call(this, event, listener);
      if (event === "custom_payload")
        throw new Error("controlled world evidence registration failure");
      return result;
    };
    try {
      expect(() => bot._client.emit("respawn", { worldName: "minecraft:overworld" })).not.toThrow();
      expect(foreign).toHaveBeenCalledTimes(1);
      expect(bot.end).toHaveBeenCalledTimes(1);
      await expect(reader.inventory(new AbortController().signal)).rejects.toThrow(
        "RESOURCE_QUERY_UNAVAILABLE",
      );
      expect(bot._client.listenerCount("custom_payload")).toBe(0);
    } finally {
      bot._client.on = on;
      await adapter.disconnect();
    }
  });

  it("supplies fresh, isolated desktop inventory without exposing data during container transfers", async () => {
    const bot = new FakeBot();
    Object.assign(bot, { world: new EventEmitter() });
    inventoryEvidenceResponder(bot);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("login", { worldName: "minecraft:overworld" });
    bot.emit("spawn");
    await connecting;
    try {
      const bag = adapter.desktopInventory();
      expect(bag).toEqual([{ name: "stick", count: 2 }]);
      bot.inventoryItems[0]!.count = 3;
      expect(bag[0]!.count).toBe(2);
      expect(adapter.desktopInventory()).toEqual([{ name: "stick", count: 3 }]);
      Object.assign(bot, { currentWindow: { id: 1 } });
      expect(() => adapter.desktopInventory()).toThrow();
    } finally {
      await adapter.disconnect();
    }
    expect(() => adapter.desktopInventory()).toThrow();
  });

  it("binds server evidence before lazy reads and renews it on same-dimension respawn without accepting old replies", async () => {
    const bot = new FakeBot();
    Object.assign(bot, { world: new EventEmitter() });
    const bridge = inventoryEvidenceResponder(bot);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const events: string[] = [];
    adapter.onEvent((event) => events.push(event.kind));
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("login", { worldName: "minecraft:overworld" });
    bot.emit("spawn");
    await connecting;
    try {
      const oldReader = adapter.getResourceReader();
      expect(await oldReader.inventory(new AbortController().signal)).toMatchObject({
        items: [{ name: "wheat_seeds", count: 5 }],
        complete: true,
      });
      bridge.hold();
      const oldRead = oldReader.inventory(new AbortController().signal).then(
        () => null,
        (error: unknown) => error,
      );
      await flush();
      bridge.rotate();
      bot._client.emit("respawn", { worldName: "minecraft:overworld" });
      const nextReader = adapter.getResourceReader();
      const changedReader = oldReader !== nextReader;
      const retired = await oldRead;
      const nextView = await nextReader.inventory(new AbortController().signal);
      bridge.release();
      expect(changedReader).toBe(true);
      expect(retired).toBeInstanceOf(Error);
      expect(nextView.complete).toBe(true);
      expect((await nextReader.inventory(new AbortController().signal)).complete).toBe(true);
      expect(bridge.requests.map((r) => r.rid)).toEqual(["1", "2", "3", "4", "5", "6"]);
      expect(events).toEqual(["connected"]); // no world_changed is required for equal dimension identity.
    } finally {
      await adapter.disconnect();
    }
    expect(bot._client.listenerCount("custom_payload")).toBe(0);
  });

  it("exposes only the current evidence coordinator and retires goal credit on same-dimension raw respawn", async () => {
    const bot = new FakeBot();
    Object.assign(bot, { world: new EventEmitter() });
    const bridge = inventoryEvidenceResponder(bot);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("login", { worldName: "minecraft:overworld" });
    bot.emit("spawn");
    await connecting;
    try {
      const first = (
        adapter as import("../../src/minecraft/minecraftPort.js").MinecraftPort
      ).getResourceEvidence?.();
      expect(first).toBeDefined();
      expect(
        (
          adapter as import("../../src/minecraft/minecraftPort.js").MinecraftPort
        ).getResourceEvidence?.(),
      ).toBe(first);
      const taskLease = { id: "task-A", startedAt: Date.now() };
      const deadlineAt = Date.now() + 1000;
      const owner = {
        goalId: "goal-A",
        taskLease,
        worldGeneration: 1,
        ownerRevision: 1,
        deadlineAt,
        resourceGoal: {
          itemName: "bread",
          count: 3,
          origin: "self_craft",
          maintenance: "none",
        } as const,
        isLive: () => true,
      };
      const scope = first!.bindGoal(owner);
      const authority = {
        taskLease,
        worldGeneration: 1,
        actionDeadlineAt: deadlineAt,
        isLive: () => true,
      };
      const dispatch = async () => {
        bot._client.write("window_click", {});
      };
      await first!.runAction(
        { kind: "craft_item", itemName: "bread", count: 3 },
        authority,
        new AbortController().signal,
        dispatch,
      );
      expect(first!.confirmedCraftCount(scope, "bread")).toBe(3);
      bridge.rotate();
      bot._client.emit("respawn", { worldName: "minecraft:overworld" });
      const next = (adapter as import("../../src/minecraft/minecraftPort.js").MinecraftPort)
        .getResourceEvidence!()!;
      expect(next).not.toBe(first);
      expect(first!.confirmedCraftCount(scope, "bread")).toBe(0);
      const nextScope = next.bindGoal(owner);
      expect(next.confirmedCraftCount(nextScope, "bread")).toBe(0);
      await next.runAction(
        { kind: "craft_item", itemName: "bread", count: 3 },
        authority,
        new AbortController().signal,
        dispatch,
      );
      expect(bridge.requests.filter((r) => r.kind === "begin").map((r) => r.op)).toEqual([
        "1",
        "2",
      ]);
      expect(next.confirmedCraftCount(nextScope, "bread")).toBe(3);
      await adapter.disconnect();
      expect(next.confirmedCraftCount(nextScope, "bread")).toBe(0);
    } finally {
      await adapter.disconnect();
    }
  });

  it("aborts the old SDK dispatch when a same-dimension raw respawn replaces its evidence generation", async () => {
    const bot = new FakeBot();
    Object.assign(bot, { world: new EventEmitter() });
    inventoryEvidenceResponder(bot);
    const pendingMove = deferred<void>();
    bot.pathfinder.goto.mockReturnValue(pendingMove.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("login", { worldName: "minecraft:overworld" });
    bot.emit("spawn");
    await connecting;
    const old = adapter.getResourceEvidence();
    const taskLease = { id: "task-A", startedAt: Date.now() };
    old.bindGoal({
      goalId: "goal-A",
      taskLease,
      worldGeneration: 1,
      ownerRevision: 1,
      deadlineAt: Date.now() + 10000,
      resourceGoal: { itemName: "bread", count: 3, origin: "self_craft", maintenance: "none" },
      isLive: () => true,
    });
    const controller = new AbortController();
    let effectiveSignal: AbortSignal | undefined;
    const run = old.runAction(
      { kind: "move_to", position: { x: 1, y: 64, z: 1 } },
      { taskLease, worldGeneration: 1, actionDeadlineAt: Date.now() + 10000, isLive: () => true },
      controller.signal,
      async (signal) => {
        effectiveSignal = signal;
        await adapter.moveTo({ x: 1, y: 64, z: 1 }, signal);
      },
    );
    const rejected = run.catch(() => {});
    try {
      await vi.waitFor(() => expect(bot.pathfinder.goto).toHaveBeenCalledOnce());
      bot._client.emit("respawn", { worldName: "minecraft:overworld" });
      await flush();
      expect(effectiveSignal?.aborted).toBe(true);
      await rejected;
      expect(adapter.getResourceEvidence()).not.toBe(old);
      expect(bot.pathfinder.stop).toHaveBeenCalled();
    } finally {
      controller.abort();
      await rejected;
      pendingMove.resolve();
      await adapter.disconnect();
    }
  });

  it("production setup rejects an unowned physical write before transport and fences only that bot", async () => {
    const bot = new FakeBot();
    const transport = bot._client.write;
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    bot._client.write("window_click", { windowId: 0, slot: 9, mode: 0, changedSlots: [] });
    expect(transport).not.toHaveBeenCalled();
    expect(bot.end).toHaveBeenCalledTimes(1);
    expect(bot._client.listenerCount("packet")).toBe(0);
    expect(bot._client.listenerCount("held_item_slot")).toBe(0);
    await adapter.disconnect();
  });

  it("fences a created bot after early observer setup failure without leaving own listeners", async () => {
    const bot = new FakeBot();
    const originalOn = bot.on;
    Object.defineProperty(bot, "world", { configurable: false, value: null });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect().catch(() => {});
    await flush();
    expect(bot.end).toHaveBeenCalledTimes(1);
    expect(bot.on).toBe(originalOn);
    expect(bot._client.listenerCount("packet")).toBe(0);
    expect(bot._client.listenerCount("held_item_slot")).toBe(0);
    await adapter.disconnect();
    await connecting;
  });

  it("rolls back a partially constructed inventory observer before the setup object is returned", async () => {
    const bot = new FakeBot();
    bot.throwOnEvent = "respawn";
    const originalOn = bot.on;
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect().catch(() => {});
    await flush();
    expect(bot.end).toHaveBeenCalledTimes(1);
    expect(bot._client.listenerCount("packet")).toBe(0);
    expect(bot.listenerCount("respawn")).toBe(0);
    expect(bot.listenerCount("end")).toBe(0);
    expect(bot.on).toBe(originalOn);
    await adapter.disconnect();
    await connecting;
  });

  it("continues exact transport fencing and callback cleanup after an observer removal throws", async () => {
    const bot = new FakeBot();
    const originalOn = bot.on;
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const remove = bot.removeListener;
    bot.removeListener = function (event, callback) {
      if (event === "respawn") throw new Error("observer cleanup failed");
      return remove.call(this, event, callback);
    };
    await expect(adapter.disconnect()).resolves.toBeUndefined();
    expect(bot.end).toHaveBeenCalledTimes(1);
    expect(bot.on).toBe(originalOn);
    expect(bot._client.listenerCount("packet")).toBe(0);
    expect(bot._client.listenerCount("held_item_slot")).toBe(0);
    expect(bot.listenerCount("end")).toBe(0);
  });

  it("fences transport and closes proof ownership even when an already borrowed resource reader cannot close", async () => {
    const bot = new FakeBot();
    Object.assign(bot, { world: new EventEmitter() });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    adapter.getResourceReader();
    const remove = bot.removeListener;
    bot.removeListener = function (event, callback) {
      if (event === "respawn") throw new Error("reader cleanup failed");
      return remove.call(this, event, callback);
    };
    await expect(adapter.disconnect()).rejects.toThrow("reader cleanup failed");
    expect(bot.end).toHaveBeenCalledTimes(1);
    expect(closeIssuer).toHaveBeenCalledTimes(1);
    expect(bot.listenerCount("end")).toBe(0);
    expect(bot._client.listenerCount("packet")).toBe(0);
    expect(bot._client.listenerCount("held_item_slot")).toBe(0);
  });

  it.each(["world_changed", "disconnected"])(
    "observer cleanup failure cannot suppress the %s lifecycle event",
    async (kind) => {
      const bot = new FakeBot();
      Object.assign(bot, { world: new EventEmitter() });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const events: string[] = [];
      adapter.onEvent((event) => events.push(event.kind));
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const reader = adapter.getResourceReader();
      const remove = bot.removeListener;
      bot.removeListener = function (event, callback) {
        if (event === "respawn") throw new Error("lifecycle observer cleanup failed");
        return remove.call(this, event, callback);
      };
      try {
        if (kind === "world_changed") {
          bot.game.dimension = "the_nether";
          expect(() =>
            bot._client.emit("respawn", { worldName: "minecraft:the_nether" }),
          ).not.toThrow();
        } else {
          expect(() => bot.emit("end", "synthetic disconnect")).not.toThrow();
        }
        expect(events).toContain(kind);
        await expect(reader.inventory(new AbortController().signal)).rejects.toThrow(
          "RESOURCE_QUERY_UNAVAILABLE",
        );
      } finally {
        bot.removeListener = remove;
        await adapter.disconnect();
      }
    },
  );
  it("keeps early raw facts passive and reads new Bridge evidence after lazy creation and changed-world respawn", async () => {
    const require = createRequire(import.meta.url);
    const registry = require("minecraft-data")("1.21.5");
    const Item = require("prismarine-item")("1.21.5");
    const bot = new FakeBot();
    const bridge = inventoryEvidenceResponder(bot);
    bridge.facts.slots[25] = null;
    bridge.facts.slots[9] = { name: "minecraft:bread", count: 1 };
    Object.assign(bot, {
      registry,
      world: new EventEmitter(),
      inventory: require("prismarine-windows")("1.21.5").createWindow(
        0,
        "minecraft:inventory",
        "fixture",
      ),
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit(
      "packet",
      { worldName: "minecraft:overworld" },
      { name: "login", state: "play" },
    );
    bot.emit("spawn");
    await connecting;
    const slots = Array.from({ length: 46 }, () => Item.toNotch(null));
    slots[9] = Item.toNotch(new Item(registry.itemsByName.bread.id, 3));
    const baseline = () =>
      bot._client.emit(
        "packet",
        { windowId: 0, stateId: 0, items: slots, carriedItem: Item.toNotch(null) },
        { name: "window_items", state: "play" },
      );
    baseline();
    const oldReader = adapter.getResourceReader();
    try {
      expect(await oldReader.inventory(new AbortController().signal)).toMatchObject({
        items: [{ name: "bread", count: 1 }],
        complete: true,
      });
      bot.game.dimension = "the_nether";
      bridge.rotate();
      bot._client.emit(
        "packet",
        { worldName: "minecraft:the_nether" },
        { name: "respawn", state: "play" },
      );
      bot._client.emit("respawn", { worldName: "minecraft:the_nether" });
      const nextReader = adapter.getResourceReader();
      expect((await nextReader.inventory(new AbortController().signal)).complete).toBe(true);
      baseline();
      expect((await nextReader.inventory(new AbortController().signal)).complete).toBe(true);
      expect(bridge.requests.filter((request) => request.kind === "hello")).toHaveLength(2);
      await expect(oldReader.inventory(new AbortController().signal)).rejects.toThrow(
        "RESOURCE_QUERY_UNAVAILABLE",
      );
    } finally {
      await adapter.disconnect();
    }
    baseline();
    expect(bot._client.listenerCount("packet")).toBe(0);
  });
  it("reads a current resource dimension and refuses unknown data instead of inventing overworld", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    expect(() => adapter.getResourceDimension()).toThrow();
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    expect(adapter.getResourceDimension()).toBe("overworld");
    const { saveResourceScope } = await import("../../src/world/saveIdentity.js");
    expect(
      saveResourceScope("aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa", adapter.getResourceDimension()),
    ).toBe("save-v1:aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa:minecraft:overworld");
    bot.game.dimension = "minecraft:the_nether";
    expect(adapter.getResourceDimension()).toBe("the_nether");
    expect(
      saveResourceScope("aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa", adapter.getResourceDimension()),
    ).toBe("save-v1:aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa:minecraft:the_nether");
    bot.game.dimension = "minecraft:the_end";
    expect(
      saveResourceScope("aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa", adapter.getResourceDimension()),
    ).toBe("save-v1:aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa:minecraft:the_end");
    bot.game.dimension = "custom:underground";
    expect(
      saveResourceScope("aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa", adapter.getResourceDimension()),
    ).toBe("save-v1:aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa:custom:underground");
    bot.game.dimension = { unknown: true };
    expect(() => adapter.getResourceDimension()).toThrow("RESOURCE_WORLD_DIMENSION_UNAVAILABLE");
    await adapter.disconnect();
    expect(() => adapter.getResourceDimension()).toThrow();
    expect(bot.dig).not.toHaveBeenCalled();
    expect(bot.placeBlock).not.toHaveBeenCalled();
  });
  describe("save reconnect admission", () => {
    const world = { worldName: "minecraft:overworld" };
    async function fixture() {
      const first = new FakeBot();
      const second = new FakeBot();
      const third = new FakeBot();
      createBot.mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValueOnce(third);
      const bridge = inventoryEvidenceResponder(second);
      inventoryEvidenceResponder(first);
      inventoryEvidenceResponder(third);
      Object.assign(second.players, {
        TestOwner: { username: "TestOwner", uuid: "55555555-5555-4555-8555-555555555555" },
      });
      Object.assign(second, { version: "1.21.5", username: "WhiteLily" });
      Object.assign(second._client, {
        username: "WhiteLily",
        uuid: "44444444-4444-4444-8444-444444444444",
      });
      Object.assign(second._client.socket, { remoteAddress: "127.0.0.1", remotePort: 25565 });
      second.entities["1"] = Object.assign(second.entity, {
        id: 1,
        type: "player",
        name: "player",
        username: "WhiteLily",
        isValid: true,
      });
      const adapter = createOwnedAdapter({
        ...config(),
        dataRoot: join(tmpdir(), "save-reconnect-fixture"),
        lanSessionFingerprint: "a".repeat(43),
      });
      const events: string[] = [];
      adapter.onEvent((e) => events.push(e.kind));
      const connecting = adapter.connect();
      await flush();
      first._client.emit("login", world);
      first.emit("spawn");
      await connecting;
      const signal = new AbortController().signal;
      const previous = await adapter.getSaveIdentity(signal);
      const admission = deferred();
      const renew = vi.fn(() => admission.promise);
      const respawn = vi.fn(async () => {});
      adapter.onSaveRespawn(respawn);
      const unregister = adapter.onSaveReconnect(renew);
      vi.useFakeTimers();
      first.emit("end", "lost");
      expect(previous.isSessionCurrent()).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      const spawn = async (bot = second, login: unknown = world) => {
        bot._client.emit("login", login);
        bot.emit("spawn");
        await settleMicrotasks();
      };
      return {
        adapter,
        second,
        third,
        bridge,
        events,
        spawn,
        renew,
        respawn,
        admission,
        unregister,
        signal,
      };
    }

    it("allows only admission reads until the new bot proves the same save", async () => {
      const { adapter, second, bridge, events, spawn, renew, admission, signal } = await fixture();
      const blocked = async () => {
        second.emit("chat", "TestOwner", "!resume");
        second.emit("playerJoined", { username: "TestOwner" });
        second.emit("playerLeft", { username: "TestOwner" });
        second.emit("entitySpawn", {
          id: 3,
          name: "zombie",
          type: "hostile",
          position: { x: 0, y: 64, z: 1 },
        });
        expect(events).toEqual(["connected", "disconnected"]);
        await expect(adapter.say("hello")).rejects.toThrow();
        await expect(adapter.snapshot("TestOwner")).rejects.toThrow();
        await expect(adapter.lookAt({ x: 1, y: 64, z: 0 }, signal)).rejects.toThrow();
        await expect(adapter.teleportToOwner("TestOwner", signal)).rejects.toThrow(
          "OWNER_TELEPORT_UNAVAILABLE",
        );
        expect(() => adapter.getResourceReader()).toThrow();
        expect(() => adapter.getResourceEvidence()).toThrow();
        expect(second.chat).not.toHaveBeenCalled();
        expect(second.lookAt).not.toHaveBeenCalled();
        expect(second.pathfinder.setMovements).not.toHaveBeenCalled();
      };
      await blocked();
      expect(renew).not.toHaveBeenCalled();
      await spawn();
      expect(renew).toHaveBeenCalledOnce();
      await blocked();
      expect(bridge.requests).toEqual([]);
      const proof = await adapter.getSaveIdentity(signal);
      proof.assertFresh();
      expect(adapter.getResourceDimension()).toBe("overworld");
      expect(await adapter.isOwnerOnline("TestOwner")).toBe(true);
      expect(bridge.requests.map((r) => r.kind)).toEqual(["hello", "identity"]);
      admission.resolve();
      await settleMicrotasks();
      expect(events).toEqual(["connected", "disconnected", "connected"]);
      expect(proof.isSessionCurrent()).toBe(true);
      await adapter.say("ready");
      expect(second.chat).toHaveBeenCalledExactlyOnceWith("ready");
      second.emit("chat", "TestOwner", "fresh");
      expect(events.at(-1)).toBe("chat");
    });

    it.each(["refused", "unregistered", "death"])(
      "retires the pending save proof when verification ends with %s",
      async (reason) => {
        const { adapter, second, spawn, admission, signal, unregister } = await fixture();
        await spawn();
        const proof = await adapter.getSaveIdentity(signal);
        proof.assertFresh();
        if (reason === "refused") admission.reject(new Error("SAVE_IDENTITY_STALE"));
        else {
          if (reason === "death") second.emit("death");
          else unregister();
          admission.resolve();
        }
        await settleMicrotasks();
        expect(proof.isSessionCurrent()).toBe(false);
        expect(proof.assertFresh).toThrow("SAVE_IDENTITY_STALE");
      },
    );

    it.each(["refused", "changed", "malformed"])(
      "withdraws the world on %s re-admission",
      async (why) => {
        const { adapter, second, renew, events, spawn, admission } = await fixture();
        await spawn(
          second,
          why === "refused" ? world : { worldName: why === "changed" ? "custom:mirror" : {} },
        );
        if (why === "refused") admission.reject(new Error("SAVE_IDENTITY_STALE"));
        else expect(renew).not.toHaveBeenCalled();
        await settleMicrotasks();
        second.emit("chat", "TestOwner", "!resume");
        expect(events).toEqual(["connected", "disconnected", "world_changed"]);
        await expect(adapter.say("blocked")).rejects.toThrow();
        expect(second.chat).not.toHaveBeenCalled();
      },
    );

    it.each(["reject", "resolve"])(
      "ignores a late %s across two replacement bots",
      async (outcome) => {
        const { adapter, second, third, renew, events, spawn, admission } = await fixture();
        await spawn();
        second.emit("end", "lost again");
        await vi.advanceTimersByTimeAsync(1000);
        const next = deferred();
        renew.mockReturnValueOnce(next.promise);
        await spawn(third);
        if (outcome === "reject") admission.reject(new Error("late"));
        else admission.resolve();
        await settleMicrotasks();
        expect(renew).toHaveBeenCalledTimes(2);
        expect(events).toEqual(["connected", "disconnected", "disconnected"]);
        await expect(adapter.say("blocked")).rejects.toThrow();
        next.resolve();
        await settleMicrotasks();
        expect(events).toEqual(["connected", "disconnected", "disconnected", "connected"]);
        await adapter.say("new bot");
        expect(third.chat).toHaveBeenCalledExactlyOnceWith("new bot");
      },
    );

    it.each(["disconnect", "unregister", "change"])(
      "drops a pending admission on %s",
      async (reason) => {
        const { adapter, events, second, spawn, admission, unregister } = await fixture();
        await spawn();
        if (reason === "disconnect") await adapter.disconnect();
        else if (reason === "unregister") unregister();
        else second._client.emit("respawn", { worldName: "minecraft:the_nether" });
        admission.resolve();
        await settleMicrotasks();
        expect(events.filter((e) => e === "connected")).toHaveLength(1);
        expect(events.filter((e) => e === "world_changed")).toHaveLength(
          reason === "change" ? 1 : 0,
        );
        await expect(adapter.say("stale")).rejects.toThrow();
      },
    );

    it("restarts interrupted admission after a living spawn and preserves later respawn handling", async () => {
      const { adapter, second, renew, respawn, events, spawn, admission } = await fixture();
      await spawn();
      second.emit("death");
      admission.resolve();
      await settleMicrotasks();
      expect(events).toEqual(["connected", "disconnected", "death"]);
      await expect(adapter.say("stale")).rejects.toThrow();
      renew.mockResolvedValueOnce();
      second._client.emit("respawn", world);
      second.emit("spawn");
      second.emit("spawn");
      await settleMicrotasks();
      expect(renew).toHaveBeenCalledTimes(2);
      expect(respawn).not.toHaveBeenCalled();
      expect(events).toEqual(["connected", "disconnected", "death", "connected"]);
      second.emit("death");
      second._client.emit("respawn", world);
      second.emit("spawn");
      await settleMicrotasks();
      expect(renew).toHaveBeenCalledTimes(2);
      expect(respawn).toHaveBeenCalledOnce();
      expect(events).toEqual(["connected", "disconnected", "death", "connected", "death"]);
    });
  });

  it("revalidates a fresh save proof only after respawn and withdraws the world on failure", async () => {
    const bot = new FakeBot();
    const bridge = inventoryEvidenceResponder(bot);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const events: string[] = [];
    adapter.onEvent((event) => events.push(event.kind));
    const renew = vi.fn(async () => {
      const proof = await adapter.getSaveIdentity(new AbortController().signal);
      proof.assertFresh();
    });
    adapter.onSaveRespawn(renew);
    const connecting = adapter.connect();
    await flush();
    const world = { worldName: "minecraft:overworld" };
    bot._client.emit("login", world);
    bot.emit("spawn");
    await connecting;
    expect(renew).not.toHaveBeenCalled();
    const previous = await adapter.getSaveIdentity(new AbortController().signal);
    bot.emit("death");
    bot._client.emit("respawn", world);
    expect(previous.isSessionCurrent()).toBe(false);
    expect(renew).not.toHaveBeenCalled();
    bot.emit("spawn");
    bot.emit("spawn");
    await vi.waitFor(() => expect(renew).toHaveBeenCalledOnce());
    await renew.mock.results[0]!.value;
    expect(bridge.requests.map(({ kind }) => kind)).toEqual([
      "hello",
      "identity",
      "hello",
      "identity",
    ]);
    expect(events).toEqual(["connected", "death"]);

    renew.mockRejectedValueOnce(new Error("SAVE_IDENTITY_STALE"));
    bot.emit("death");
    bot._client.emit("respawn", world);
    bot.emit("spawn");
    await vi.waitFor(() =>
      expect(events).toEqual(["connected", "death", "death", "world_changed"]),
    );
  });

  it("excludes automatic world memories after same-dimension client reset without a crop lookup or world_changed event", async () => {
    const { LiveSaveBinding } = await import("../../src/world/liveSaveBinding.js");
    const { deriveSaveProfileId } = await import("../../src/world/saveIdentity.js");
    const { searchLiveMemories } = await import("../../src/world/liveMemoryQuery.js");
    const { ScopedMemoryStore } = await import("../../src/memory/scopedMemoryStore.js");
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const bot = new FakeBot();
    const bridge = inventoryEvidenceResponder(bot);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const events: string[] = [];
    adapter.onEvent((event) => events.push(event.kind));
    const connecting = adapter.connect();
    await flush();
    bot._client.emit(
      "packet",
      { worldName: "minecraft:overworld" },
      { name: "login", state: "play" },
    );
    bot._client.emit("login", { worldName: "minecraft:overworld" });
    bot.emit("spawn");
    await connecting;
    const live = new LiveSaveBinding({
      commit: async (authority) => {
        authority.assertFresh();
        return deriveSaveProfileId(authority.identity);
      },
      setMemoryWorld: () => {},
    });
    try {
      await live.activate(await adapter.getSaveIdentity(new AbortController().signal));
      const worldId = live.current()!;
      const root = await mkdtemp(join(tmpdir(), "same-dimension-memory-"));
      const store = new ScopedMemoryStore(join(root, "memories.json"));
      await store.add({
        category: "project",
        summary: "fixture global memory",
        importance: 3,
        scope: "global",
      });
      await store.add({
        category: "project",
        summary: "fixture old world memory",
        importance: 3,
        scope: "world",
        worldId,
      });
      bot._client.emit("respawn", { worldName: "minecraft:overworld" });
      expect(events).not.toContain("world_changed");
      const automatic = await searchLiveMemories(
        store,
        "fixture",
        { mode: "layered", worldId },
        (id) => live.captureCurrent(id),
      );
      expect(automatic.map((row) => row.summary)).toEqual(["fixture global memory"]);
      expect(
        (await store.search("fixture", { mode: "world", worldId })).map((row) => row.summary),
      ).toEqual(["fixture old world memory"]);
      expect(bridge.requests.map((request) => request.kind)).toEqual(["hello", "identity"]);
      expect(live.current()).toBeNull();
      expect(bot.dig).not.toHaveBeenCalled();
      expect(bot.placeBlock).not.toHaveBeenCalled();
    } finally {
      live.invalidate();
      await adapter.disconnect();
    }
  });
  it.each(["minecraft:", ":", "foo::bar", ":overworld", "UPPER", " overworld", "overworld "])(
    "rejects malformed resource dimension %j",
    async (dimension) => {
      const bot = new FakeBot();
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      bot.game.dimension = dimension;
      expect(() => adapter.getResourceDimension()).toThrow("RESOURCE_WORLD_DIMENSION_UNAVAILABLE");
      await adapter.disconnect();
    },
  );
  beforeEach(() => {
    createBot.mockReset();
    pathfinder.mockReset();
    issueProof.mockReset();
    closeIssuer.mockReset();
    createBridgeProofIssuer.mockReset();
    let proofIndex = 0;
    issueProof.mockImplementation(async () => ({
      fakeHost: `127.0.0.1\0WL1\0adapter-proof-${++proofIndex}`,
      close: vi.fn(async () => undefined),
    }));
    closeIssuer.mockResolvedValue(undefined);
    createBridgeProofIssuer.mockReturnValue({ issue: issueProof, close: closeIssuer });
  });

  it.each([false, true])(
    "composes actual Adapter craftItem with SDK PICKUP and Service; respawn pending seal=%s",
    async (respawn) => {
      // Install no local observers first: a closed writer must never be reused on a live transport.
      const sdk = createPickupBreadFixture(9, 0, true);
      const bot = sdk.bot;
      Object.assign(bot, {
        loadPlugin: () => {},
        pathfinder: { setMovements: () => {}, stop: () => {}, setGoal: () => {} },
        findBlock: () => ({
          name: "crafting_table",
          position: bot.entity.position.offset(1, 0, 0),
        }),
        clearControlStates: () => {},
        setControlState: () => {},
        end: () => {},
        players: {},
        entities: {},
      });
      Object.assign(bot.game, { dimension: "overworld" });
      Object.assign(bot._client, { end: () => {}, socket: { end: () => {}, destroy: () => {} } });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      try {
        const connecting = adapter.connect();
        void connecting.catch(() => {});
        await vi.waitFor(() => expect(bot.listenerCount("spawn")).toBeGreaterThan(1));
        bot.emit("spawn");
        await connecting;
        const port = adapter.getResourceEvidence();
        const bind = vi.spyOn(port, "bindGoal");
        const disclosed = JSON.parse(scenarioDecision());
        disclosed.task.resourceGoal.count = 3;
        const h = await createCompanionHarness({
          resourceEvidence: port,
          intentResponses: [JSON.stringify(disclosed)],
          executionResponses: [scenarioOutcome("completed")],
          deferredTurns: [0, 1],
          resourceMaintenance: {
            invalidateActiveActions: () => {},
            view: async () => ({
              status: "ready",
              outstandingPlots: 0,
              restoredPlots: 0,
              needsInspection: 0,
              reasonCodes: [],
            }),
          },
        });
        h.minecraft.getResourceEvidence = () => adapter.getResourceEvidence();
        h.minecraft.resourceReader = adapter.getResourceReader();
        h.minecraft.craftItem = (...args) => adapter.craftItem(...args);
        try {
          await h.start();
          await h.emitOwnerText("亲自制作三块面包");
          await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
          const scope = bind.mock.results[0]!.value;
          await h.executeRawTool("minecraft_get_state", { turnLease: h.budgetLeases[0] });
          if (respawn) sdk.evidence.hold("seal");
          await h.executeRawTool("minecraft_enqueue_actions", {
            turnLease: h.budgetLeases[0],
            actions: [
              { kind: "craft_item", itemName: "bread", count: 3, summary: "真实适配器入口" },
            ],
          });
          await vi.waitFor(() => {
            if (!sdk.evidence.requests.some((request) => request.kind === "seal"))
              throw new Error(
                JSON.stringify({
                  requests: sdk.evidence.requests.map((request) => request.kind),
                  clicks: sdk.clicks().map((click) => click.slot),
                  queue: h.actionQueue
                    .snapshot()
                    .items.map((item) => ({ status: item.status, reason: item.reason })),
                  errors: h.errors,
                }),
              );
          });
          if (respawn) {
            await vi.waitFor(() =>
              expect(sdk.evidence.requests.some((request) => request.kind === "seal")).toBe(true),
            );
            expect(sdk.held("bread")).toBe(3);
            bot._client.emit("respawn", {});
            const next = adapter.getResourceEvidence();
            expect(next).not.toBe(port);
            sdk.evidence.release("seal");
            await h.actionRunner.waitForIdle();
            expect(port.confirmedCraftCount(scope, "bread")).toBe(0);
            expect(next.confirmedCraftCount(scope, "bread")).toBe(0);
            expect(
              (await adapter.getResourceReader().inventory(new AbortController().signal)).items,
            ).toContainEqual({ name: "bread", count: 3 });
            expect(h.actionQueue.snapshot().items[0]?.status).not.toBe("completed");
            expect(h.autonomy.goalsCompleted).toBe(0);
          } else {
            await h.actionRunner.waitForIdle();
            expect(h.actionQueue.snapshot().items[0]?.reason).toBeUndefined();
            expect(h.actionQueue.snapshot().items[0]?.status).toBe("completed");
            expect(port.confirmedCraftCount(scope, "bread")).toBe(3);
            h.codex.releaseTurnResultFor("execution", 0);
            await h.untilExecutionSettled();
            expect(h.autonomy.goalsCompleted).toBe(1);
          }
          expect(sdk.held("wheat")).toBe(0);
          expect(sdk.held("bread")).toBe(3);
          expect(sdk.clicks().filter((click) => click.slot === 0)).toHaveLength(3);
        } finally {
          await h.stop();
          await h.cleanup();
        }
      } finally {
        await adapter.disconnect();
        sdk.close();
      }
    },
  );

  it("refuses immature wheat without changing the block", async () => {
    const bot = new FakeBot();
    const position = { x: 4, y: 64, z: 4 };
    bot.blockAt.mockReturnValue({
      name: "wheat",
      position,
      getProperties: () => ({ age: 6 }),
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.harvestCrop(position, "wheat", new AbortController().signal),
    ).rejects.toThrow("crop is not mature");
    expect(bot.dig).not.toHaveBeenCalled();
  });

  it("uses a trusted nearby crafting table when the recipe requires one", async () => {
    const bot = new FakeBot();
    const recipe = { result: { id: 297, count: 1 } };
    const craftingTable = { name: "crafting_table", position: { x: 2, y: 64, z: 2 } };
    bot.recipesFor.mockImplementation((_itemId, _metadata, _count, table) =>
      table ? [recipe] : [],
    );
    bot.findBlock.mockReturnValue(craftingTable);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.craftItem("bread", 1, new AbortController().signal);

    expect(bot.findBlock).toHaveBeenCalledWith({ matching: 58, maxDistance: 4 });
    expect(bot.craft).toHaveBeenCalledWith(recipe, 1, craftingTable);
  });

  it("treats craft count as desired output quantity for multi-output recipes", async () => {
    const bot = new FakeBot();
    const recipe = { result: { id: 2, count: 4 } };
    bot.recipesFor.mockReturnValue([recipe]);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.craftItem("stick", 12, new AbortController().signal);

    expect(bot.recipesFor).toHaveBeenCalledWith(2, null, 12, null);
    expect(bot.craft).toHaveBeenCalledWith(recipe, 3, undefined);
  });

  it("rejects a crafting table outside interaction range before opening its window", async () => {
    const bot = new FakeBot();
    const recipe = { result: { id: 297, count: 1 } };
    const distantCraftingTable = {
      name: "crafting_table",
      position: { x: 8, y: 64, z: 0 },
    };
    bot.recipesFor.mockImplementation((_itemId, _metadata, _count, table) =>
      table ? [recipe] : [],
    );
    bot.findBlock.mockImplementation((options) =>
      (options as { maxDistance: number }).maxDistance >= 8 ? distantCraftingTable : null,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.craftItem("bread", 1, new AbortController().signal)).rejects.toThrow(
      "no craftable recipe for bread",
    );
    expect(bot.craft).not.toHaveBeenCalled();
  });

  describe("conservative farming interaction reach", () => {
    async function fixture(kind: "till_soil" | "plant_crop") {
      const bot = new FakeBot();
      inventoryEvidenceResponder(bot);
      const transport = bot._client.write;
      const position = { x: 0, y: 63, z: 0 };
      const soil = {
        name: kind === "till_soil" ? "dirt" : "farmland",
        position,
        getProperties: () => ({}),
      };
      const crop = {
        name: "air",
        position: { ...position, y: 64 },
        light: 10,
        skyLight: 12,
        getProperties: () => ({}),
      };
      bot.inventoryItems = [
        { name: "wooden_hoe", count: 1, type: 290 },
        { name: "wheat_seeds", count: 2, type: 295 },
      ];
      bot.blockAt.mockImplementation((value: unknown) =>
        (value as { y: number }).y === 64 ? crop : soil,
      );
      const confirm = () => {
        if (kind === "till_soil") {
          soil.name = "farmland";
          bot.emit("blockUpdate", null, soil);
        } else {
          Object.assign(crop, { name: "wheat", getProperties: () => ({ age: 0 }) });
          bot.emit("blockUpdate", null, crop);
        }
      };
      bot.activateBlock.mockImplementation(async () => confirm());
      bot.placeBlock.mockImplementation(async () => confirm());
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const dispatch = (signal: AbortSignal) =>
        kind === "till_soil"
          ? adapter.tillSoil(position, signal)
          : adapter.plantCrop(position, "wheat_seeds", signal);
      return { bot, adapter, position, soil, crop, transport, confirm, dispatch };
    }

    for (const kind of ["till_soil", "plant_crop"] as const) {
      it.each([
        { label: "six blocks away", feet: { x: 6.5, y: 64, z: 0.5 } },
        { label: "just beyond the cap", feet: { x: -2.5001, y: 63.5, z: 0.5 } },
        { label: "too far vertically", feet: { x: 0.5, y: 66.5001, z: 0.5 } },
        { label: "unknown x", feet: { x: Number.NaN, y: 64, z: 0 } },
        { label: "infinite y", feet: { x: 0, y: Number.POSITIVE_INFINITY, z: 0 } },
      ])(`${kind} refuses $label before equipping or interaction`, async ({ feet }) => {
        const f = await fixture(kind);
        Object.assign(f.bot.entity.position, feet);
        try {
          await expect(f.dispatch(new AbortController().signal)).rejects.toThrow(
            "FARMING_TARGET_OUT_OF_REACH",
          );
          expect(f.bot.equip).not.toHaveBeenCalled();
          expect(f.bot.activateBlock).not.toHaveBeenCalled();
          expect(f.bot.placeBlock).not.toHaveBeenCalled();
          expect(f.transport.mock.calls.filter(([name]) => name === "block_place")).toEqual([]);
        } finally {
          await f.adapter.disconnect();
        }
      });

      it.each([
        { label: "horizontal exact boundary", feet: { x: -2.5, y: 63.5, z: 0.5 } },
        { label: "inside boundary", feet: { x: -2.4999, y: 63.5, z: 0.5 } },
        { label: "vertical exact boundary", feet: { x: 0.5, y: 66.5, z: 0.5 } },
      ])(`${kind} accepts $label with a genuine observed postcondition`, async ({ feet }) => {
        const f = await fixture(kind);
        Object.assign(f.bot.entity.position, feet);
        try {
          await expect(f.dispatch(new AbortController().signal)).resolves.toBeUndefined();
          expect(kind === "till_soil" ? f.soil.name : f.crop.name).toBe(
            kind === "till_soil" ? "farmland" : "wheat",
          );
        } finally {
          await f.adapter.disconnect();
        }
      });

      it(`${kind} refuses a fractional target instead of using a different floored block`, async () => {
        const f = await fixture(kind);
        f.position.x = 0.1;
        try {
          await expect(f.dispatch(new AbortController().signal)).rejects.toThrow(
            "FARMING_TARGET_OUT_OF_REACH",
          );
          expect(f.bot.equip).not.toHaveBeenCalled();
        } finally {
          await f.adapter.disconnect();
        }
      });

      it(`${kind} rechecks reach after equipment awaits`, async () => {
        const f = await fixture(kind);
        f.bot.equip.mockImplementation(async () => {
          f.bot.entity.position.x = 6.5;
        });
        try {
          await expect(f.dispatch(new AbortController().signal)).rejects.toThrow(
            "FARMING_TARGET_OUT_OF_REACH",
          );
          expect(f.bot.activateBlock).not.toHaveBeenCalled();
          expect(f.bot.placeBlock).not.toHaveBeenCalled();
        } finally {
          await f.adapter.disconnect();
        }
      });

      it.each([false, true])(
        `${kind} rechecks the real SDK write after delayed lookAt (drift=%s)`,
        async (drift) => {
          vi.useFakeTimers();
          const f = await fixture(kind);
          const require = createRequire(import.meta.url);
          const { Vec3 } = require("vec3");
          const registry = require("prismarine-registry")("1.21.5");
          const looking = deferred<void>();
          const sdkBot: any = Object.assign(new EventEmitter(), {
            registry,
            version: "1.21.5",
            _client: f.bot._client,
            supportFeature: registry.supportFeature,
            game: { gameMode: "survival" },
            lookAt: vi.fn(() => looking.promise),
            swingArm: () => {},
          });
          require("mineflayer/lib/plugins/inventory.js")(sdkBot, { hideErrors: true });
          require("mineflayer/lib/plugins/generic_place.js")(sdkBot);
          sdkBot.QUICK_BAR_START = 36;
          sdkBot.quickBarSlot = 0;
          const Item = require("prismarine-item")(registry);
          sdkBot.inventory.slots[sdkBot.QUICK_BAR_START] = new Item(
            registry.itemsByName[kind === "till_soil" ? "wooden_hoe" : "wheat_seeds"].id,
            1,
          );
          const interact = async () => {
            const block = { ...f.soil, position: new Vec3(0, 63, 0) };
            if (kind === "till_soil") await sdkBot.activateBlock(block);
            else await sdkBot._genericPlace(block, new Vec3(0, 1, 0), {});
            if (f.transport.mock.calls.some(([name]) => name === "block_place")) f.confirm();
          };
          f.bot.activateBlock.mockImplementation(interact);
          f.bot.placeBlock.mockImplementation(interact);
          const controller = new AbortController();
          const action =
            kind === "till_soil"
              ? { kind, position: f.position }
              : { kind, position: f.position, seedName: "wheat_seeds" as const };
          const result = f.adapter
            .getResourceEvidence()
            .runAction(
              action,
              {
                taskLease: null,
                worldGeneration: 0,
                actionDeadlineAt: Date.now() + 10_000,
                isLive: () => true,
              },
              controller.signal,
              f.dispatch,
            )
            .then(
              () => null,
              (error: unknown) => error,
            );
          try {
            await vi.waitFor(() => expect(sdkBot.lookAt).toHaveBeenCalledOnce());
            if (drift) f.bot.entity.position.x = 6.5;
            looking.resolve();
            // The actual SDK continuation, not a fake action method, owns this raw write.
            await vi.advanceTimersByTimeAsync(0);
            expect(f.transport.mock.calls.filter(([name]) => name === "block_place")).toHaveLength(
              drift ? 0 : 1,
            );
            if (drift) {
              await vi.advanceTimersByTimeAsync(5_000);
              expect(await result).toBeInstanceOf(Error);
              expect(controller.signal.aborted).toBe(false);
              expect(
                f.transport.mock.calls.filter(([name]) => name === "block_place"),
              ).toHaveLength(0);
              expect(f.soil.name).toBe(kind === "till_soil" ? "dirt" : "farmland");
              expect(f.crop.name).toBe("air");
            } else {
              expect(await result).toBeNull();
            }
            expect(f.bot.end).not.toHaveBeenCalled();
          } finally {
            looking.resolve();
            controller.abort();
            await result;
            await f.adapter.disconnect();
            vi.useRealTimers();
          }
        },
      );
    }

    it.each(["soil", "above"])("rechecks %s after equipping a hoe", async (changed) => {
      const f = await fixture("till_soil");
      f.bot.equip.mockImplementation(async () => {
        (changed === "soil" ? f.soil : f.crop).name = "stone";
      });
      try {
        await expect(f.dispatch(new AbortController().signal)).rejects.toThrow(
          "RESOURCE_PLOT_REPLACED",
        );
        expect(f.bot.activateBlock).not.toHaveBeenCalled();
      } finally {
        await f.adapter.disconnect();
      }
    });
  });

  it("tills only unobstructed dirt or grass with an available hoe", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const dirt = { name: "dirt", position, getProperties: () => ({}) };
    const air = { name: "air", position: { x: 4, y: 65, z: 4 }, getProperties: () => ({}) };
    const hoe = { name: "wooden_hoe", count: 1, type: 290 };
    bot.inventoryItems = [hoe];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : dirt,
    );
    bot.activateBlock.mockImplementationOnce(async () => {
      dirt.name = "farmland";
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.tillSoil(position, new AbortController().signal);

    expect(bot.equip).toHaveBeenCalledWith(hoe, "hand");
    expect(bot.activateBlock).toHaveBeenCalledWith(dirt);
  });

  it("waits for the local world to show farmland after tilling before resolving", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const soil = { name: "dirt", position, getProperties: () => ({}) };
    const air = { name: "air", position: { x: 4, y: 65, z: 4 }, getProperties: () => ({}) };
    const hoe = { name: "wooden_hoe", count: 1, type: 290 };
    bot.inventoryItems = [hoe];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : soil,
    );
    bot.activateBlock.mockImplementation(async () => {
      setTimeout(() => {
        soil.name = "farmland";
      }, 180);
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const tilling = adapter.tillSoil(position, new AbortController().signal);
    let outcome = "pending";
    void tilling.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "rejected";
      },
    );
    await settleMicrotasks();
    expect(bot.activateBlock).toHaveBeenCalledWith(soil);
    await vi.advanceTimersByTimeAsync(150);
    expect(outcome).toBe("pending");
    await vi.advanceTimersByTimeAsync(50);
    await expect(tilling).resolves.toBeUndefined();
    expect(outcome).toBe("resolved");
  });

  it("times out with the current block name when tilling never shows farmland", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const soil = { name: "dirt", position, getProperties: () => ({}) };
    const air = { name: "air", position: { x: 4, y: 65, z: 4 }, getProperties: () => ({}) };
    const hoe = { name: "wooden_hoe", count: 1, type: 290 };
    bot.inventoryItems = [hoe];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : soil,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const tilling = adapter.tillSoil(position, new AbortController().signal);
    const outcome = tilling.then(
      () => undefined,
      (error: unknown) => error,
    );
    await settleMicrotasks();
    expect(bot.activateBlock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5_000);

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("farmland within 5000ms");
    expect((error as Error).message).toContain("current block is dirt");
  });

  it.each(["snow", "snow_layer"] as const)(
    "clears a %s layer above the soil before tilling",
    async (snowName) => {
      const bot = new FakeBot();
      Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
      const position = { x: 4, y: 64, z: 4 };
      const grass = { name: "grass_block", position, getProperties: () => ({ snowy: true }) };
      const snow = {
        name: snowName as string,
        position: { x: 4, y: 65, z: 4 },
        diggable: true,
        getProperties: () => ({ layers: 1 }),
      };
      const hoe = { name: "stone_hoe", count: 1, type: 291 };
      bot.inventoryItems = [hoe];
      bot.blockAt.mockImplementation((value: unknown) =>
        (value as { y: number }).y === 65 ? snow : grass,
      );
      bot.dig.mockImplementation(async () => {
        snow.name = "air";
      });
      bot.activateBlock.mockImplementation(async () => {
        grass.name = "farmland";
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      await adapter.tillSoil(position, new AbortController().signal);

      expect(bot.dig).toHaveBeenCalledWith(snow);
      expect(bot.equip).toHaveBeenCalledWith(hoe, "hand");
      expect(bot.activateBlock).toHaveBeenCalledWith(grass);
      expect(bot.dig.mock.invocationCallOrder[0]).toBeLessThan(
        bot.activateBlock.mock.invocationCallOrder[0]!,
      );
    },
  );

  it("reports the remaining blocker when a snow layer is not cleared", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const grass = { name: "grass_block", position, getProperties: () => ({ snowy: true }) };
    const snow = {
      name: "snow",
      position: { x: 4, y: 65, z: 4 },
      diggable: true,
      getProperties: () => ({ layers: 1 }),
    };
    bot.inventoryItems = [{ name: "wooden_hoe", count: 1, type: 290 }];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? snow : grass,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.tillSoil(position, new AbortController().signal)).rejects.toThrow(
      "space above soil is still blocked by snow",
    );
    expect(bot.activateBlock).not.toHaveBeenCalled();
  });

  it("refuses to clear snow without a hoe", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const grass = { name: "grass_block", position, getProperties: () => ({ snowy: true }) };
    const snow = {
      name: "snow",
      position: { x: 4, y: 65, z: 4 },
      diggable: true,
      getProperties: () => ({ layers: 1 }),
    };
    bot.inventoryItems = [];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? snow : grass,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.tillSoil(position, new AbortController().signal)).rejects.toThrow(
      "missing hoe",
    );
    expect(bot.dig).not.toHaveBeenCalled();
    expect(bot.activateBlock).not.toHaveBeenCalled();
  });

  it("waits for the exact till target to become farmland after activation", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const dirt = { name: "dirt", position, getProperties: () => ({}) };
    const air = { name: "air", position: { x: 4, y: 65, z: 4 }, getProperties: () => ({}) };
    let target = dirt;
    bot.inventoryItems = [{ name: "wooden_hoe", count: 1, type: 290 }];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : target,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const baselineListeners = bot.listenerCount("blockUpdate");

    const tilling = adapter.tillSoil(position, new AbortController().signal);
    let outcome = "pending";
    void tilling.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "rejected";
      },
    );
    await vi.waitFor(() => expect(bot.activateBlock).toHaveBeenCalledOnce());
    await flush();
    expect(outcome).toBe("pending");

    const unrelatedFarmland = {
      name: "farmland",
      position: { x: 5, y: 64, z: 4 },
      getProperties: () => ({}),
    };
    bot.emit(
      "blockUpdate",
      { name: "dirt", position: unrelatedFarmland.position },
      unrelatedFarmland,
    );
    await flush();
    expect(outcome).toBe("pending");

    const farmland = { name: "farmland", position, getProperties: () => ({}) };
    target = farmland;
    bot.emit("blockUpdate", dirt, farmland);

    await expect(tilling).resolves.toBeUndefined();
    expect(bot.listenerCount("blockUpdate")).toBe(baselineListeners);
  });

  it.each(["dirt", "air", null])(
    "rejects a transient till observation replaced by %s before activation completes",
    async (replacementName) => {
      const bot = new FakeBot();
      Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
      const position = { x: 4, y: 64, z: 4 };
      const dirt = { name: "dirt", position, getProperties: () => ({}) };
      const air = { name: "air", position: { x: 4, y: 65, z: 4 }, getProperties: () => ({}) };
      let target: typeof dirt | null = dirt;
      bot.inventoryItems = [{ name: "wooden_hoe", count: 1, type: 290 }];
      bot.blockAt.mockImplementation((value: unknown) =>
        (value as { y: number }).y === 65 ? air : target,
      );
      bot.activateBlock.mockImplementationOnce(async () => {
        const farmland = { name: "farmland", position, getProperties: () => ({}) };
        target = farmland;
        bot.emit("blockUpdate", dirt, farmland);
        target = replacementName === null ? null : { ...dirt, name: replacementName };
        if (target) bot.emit("blockUpdate", farmland, target);
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const baselineListeners = bot.listenerCount("blockUpdate");

      try {
        await expect(adapter.tillSoil(position, new AbortController().signal)).rejects.toThrow(
          "RESOURCE_PLOT_REPLACED",
        );
        expect(bot.listenerCount("blockUpdate")).toBe(baselineListeners);
      } finally {
        await adapter.disconnect();
      }
    },
  );

  it("rejects and cleans up when tilling is not confirmed within five seconds", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const dirt = { name: "dirt", position, getProperties: () => ({}) };
    const air = { name: "air", position: { x: 4, y: 65, z: 4 }, getProperties: () => ({}) };
    bot.inventoryItems = [{ name: "wooden_hoe", count: 1, type: 290 }];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : dirt,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const baselineListeners = bot.listenerCount("blockUpdate");

    const tilling = adapter.tillSoil(position, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(4_999);
    let outcome = "pending";
    void tilling.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "rejected";
      },
    );
    await flush();
    expect(outcome).toBe("pending");

    await vi.advanceTimersByTimeAsync(1);

    await expect(tilling).rejects.toThrow("tilling was not confirmed");
    expect(bot.listenerCount("blockUpdate")).toBe(baselineListeners);
  });

  it("aborts a pending till confirmation and ignores a late block update", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const dirt = { name: "dirt", position, getProperties: () => ({}) };
    const air = { name: "air", position: { x: 4, y: 65, z: 4 }, getProperties: () => ({}) };
    let target = dirt;
    bot.inventoryItems = [{ name: "wooden_hoe", count: 1, type: 290 }];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : target,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const baselineListeners = bot.listenerCount("blockUpdate");
    const controller = new AbortController();
    let settlements = 0;

    const tilling = adapter.tillSoil(position, controller.signal);
    void tilling.then(
      () => {
        settlements += 1;
      },
      () => {
        settlements += 1;
      },
    );
    await vi.waitFor(() => expect(bot.listenerCount("blockUpdate")).toBe(baselineListeners + 1));
    controller.abort();

    await expect(tilling).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.listenerCount("blockUpdate")).toBe(baselineListeners);
    const farmland = { name: "farmland", position, getProperties: () => ({}) };
    target = farmland;
    bot.emit("blockUpdate", dirt, farmland);
    await flush();
    expect(settlements).toBe(1);
  });

  it("rejects a pending till confirmation when its session is replaced", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const dirt = { name: "dirt", position, getProperties: () => ({}) };
    const air = { name: "air", position: { x: 4, y: 65, z: 4 }, getProperties: () => ({}) };
    bot.inventoryItems = [{ name: "wooden_hoe", count: 1, type: 290 }];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : dirt,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const baselineListeners = bot.listenerCount("blockUpdate");

    const tilling = adapter.tillSoil(position, new AbortController().signal);
    await vi.waitFor(() => expect(bot.listenerCount("blockUpdate")).toBe(baselineListeners + 1));
    await adapter.disconnect();

    await expect(tilling).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.listenerCount("blockUpdate")).toBe(baselineListeners);
  });

  it("refuses tilling obstructed or unsupported ground and refuses to work without a hoe", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const ground = { name: "stone", position, getProperties: () => ({}) };
    const above = { name: "air", position: { x: 4, y: 65, z: 4 }, getProperties: () => ({}) };
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? above : ground,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.tillSoil(position, new AbortController().signal)).rejects.toThrow(
      "target block cannot be tilled",
    );
    ground.name = "dirt";
    above.name = "stone";
    await expect(adapter.tillSoil(position, new AbortController().signal)).rejects.toThrow(
      "space above soil is blocked by stone",
    );
    above.name = "air";
    await expect(adapter.tillSoil(position, new AbortController().signal)).rejects.toThrow(
      "missing hoe",
    );
    expect(bot.activateBlock).not.toHaveBeenCalled();
  });

  describe("fresh wheat placement postcondition", () => {
    async function fixture() {
      const bot = new FakeBot();
      Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
      const soil = { x: 4, y: 64, z: 4 };
      const plot = { ...soil, y: 65 };
      const farmland = { name: "farmland", position: soil, getProperties: () => ({}) };
      let crop = {
        name: "air",
        position: plot,
        light: 8,
        skyLight: 0,
        getProperties: () => ({}) as Record<string, string | number>,
      };
      bot.inventoryItems = [{ name: "wheat_seeds", count: 2, type: 295 }];
      bot.blockAt.mockImplementation((position: unknown) =>
        (position as { y: number }).y === 65 ? crop : farmland,
      );
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connection = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connection;
      return {
        bot,
        adapter,
        soil,
        plot,
        replace: (name: string, age?: number | string, eventPosition = plot) => {
          const old = crop;
          crop = { ...crop, name, getProperties: () => (age === undefined ? {} : { age }) };
          bot.emit("blockUpdate", old, { ...crop, position: eventPosition });
        },
      };
    }
    it("does not treat an SDK return or a different plot's update as confirmed planting", async () => {
      const f = await fixture();
      let completed = false;
      const controller = new AbortController();
      const result = f.adapter.plantCrop(f.soil, "wheat_seeds", controller.signal).then(
        () => {
          completed = true;
          return true;
        },
        () => false,
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(completed).toBe(false);
      f.replace("wheat", 0, { ...f.plot, x: 5 });
      await flush();
      expect(completed).toBe(false);
      f.replace("wheat", "0");
      expect(await result).toBe(true);
      expect(completed).toBe(true);
      expect(f.bot.listenerCount("blockUpdate")).toBe(0);
    });
    it("times out unconfirmed planting at 2000ms without fabricating a crop", async () => {
      vi.useFakeTimers();
      const f = await fixture();
      let settled = false;
      const result = f.adapter.plantCrop(f.soil, "wheat_seeds", new AbortController().signal).then(
        () => {
          settled = true;
          return { ok: true, error: null };
        },
        (error: unknown) => {
          settled = true;
          return { ok: false, error };
        },
      );
      await flush();
      await vi.advanceTimersByTimeAsync(1999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toMatchObject({
        ok: false,
        error: { message: "RESOURCE_PLANT_NOT_CONFIRMED" },
      });
      expect(f.bot.listenerCount("blockUpdate")).toBe(0);
      expect(f.bot.end).not.toHaveBeenCalled();
    });
    it.each([false, true])(
      "preserves timeout-owned transport fence outcome when closing throws=%j",
      async (throws) => {
        vi.useFakeTimers();
        const f = await fixture();
        f.bot.placeBlock.mockImplementation(() => new Promise<undefined>(() => undefined));
        if (throws)
          for (const close of [
            f.bot.end,
            f.bot._client.end,
            f.bot._client.socket.end,
            f.bot._client.socket.destroy,
          ])
            close.mockImplementation(() => {
              throw new Error("fixture close failed");
            });
        const result = f.adapter
          .plantCrop(f.soil, "wheat_seeds", new AbortController().signal)
          .then(
            () => null,
            (error: unknown) => error,
          );
        await flush();
        await vi.advanceTimersByTimeAsync(2000);
        expect(await result).toMatchObject(
          throws
            ? { name: "MineflayerTransportFenceError" }
            : { message: "RESOURCE_PLANT_NOT_CONFIRMED" },
        );
        expect(f.bot.listenerCount("blockUpdate")).toBe(0);
      },
    );
    it("ignores late crop evidence after owner cancellation and releases listeners", async () => {
      const f = await fixture();
      const controller = new AbortController();
      const result = f.adapter.plantCrop(f.soil, "wheat_seeds", controller.signal).then(
        () => true,
        () => false,
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      controller.abort();
      expect(await result).toBe(false);
      f.replace("wheat", 0);
      await flush();
      expect(f.bot.listenerCount("blockUpdate")).toBe(0);
    });
    it("rechecks the plot after equipment awaits instead of placing over a new building", async () => {
      const f = await fixture();
      let release!: () => void;
      f.bot.equip.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      const result = f.adapter.plantCrop(f.soil, "wheat_seeds", new AbortController().signal);
      const rejected = expect(result).rejects.toThrow("RESOURCE_PLOT_REPLACED");
      await flush();
      f.replace("stone");
      release();
      await rejected;
      expect(f.bot.placeBlock).not.toHaveBeenCalled();
    });
  });
  it("plants wheat seeds only on lit unobstructed farmland", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const farmland = { name: "farmland", position, getProperties: () => ({}) };
    const air = {
      name: "air",
      position: { x: 4, y: 65, z: 4 },
      light: 8,
      skyLight: 0,
      getProperties: () => ({}),
    };
    const seeds = { name: "wheat_seeds", count: 2, type: 295 };
    bot.inventoryItems = [seeds];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : farmland,
    );
    bot.placeBlock.mockImplementation(async () => {
      const old = { ...air };
      Object.assign(air, { name: "wheat", getProperties: () => ({ age: 0 }) });
      bot.emit("blockUpdate", old, air);
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.plantCrop(position, "wheat_seeds", new AbortController().signal);

    expect(bot.equip).toHaveBeenCalledWith(seeds, "hand");
    expect(bot.placeBlock).toHaveBeenCalledWith(farmland, expect.objectContaining({ y: 1 }));
  });

  it("plants wheat when raw brightness comes from sky light", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const farmland = { name: "farmland", position, getProperties: () => ({}) };
    const air = {
      name: "air",
      position: { x: 4, y: 65, z: 4 },
      light: 0,
      skyLight: 15,
      getProperties: () => ({}),
    };
    const seeds = { name: "wheat_seeds", count: 2, type: 295 };
    bot.inventoryItems = [seeds];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : farmland,
    );
    bot.placeBlock.mockImplementation(async () => {
      const old = { ...air };
      Object.assign(air, { name: "wheat", getProperties: () => ({ age: 0 }) });
      bot.emit("blockUpdate", old, air);
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.plantCrop(position, "wheat_seeds", new AbortController().signal);

    expect(bot.equip).toHaveBeenCalledWith(seeds, "hand");
    expect(bot.placeBlock).toHaveBeenCalledWith(farmland, expect.objectContaining({ y: 1 }));
  });

  it("plants wheat at raw brightness 8 from sky light", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const farmland = { name: "farmland", position, getProperties: () => ({}) };
    const air = {
      name: "air",
      position: { x: 4, y: 65, z: 4 },
      light: 0,
      skyLight: 8,
      getProperties: () => ({}),
    };
    const seeds = { name: "wheat_seeds", count: 2, type: 295 };
    bot.inventoryItems = [seeds];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : farmland,
    );
    bot.placeBlock.mockImplementation(async () => {
      const old = { ...air };
      Object.assign(air, { name: "wheat", getProperties: () => ({ age: 0 }) });
      bot.emit("blockUpdate", old, air);
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.plantCrop(position, "wheat_seeds", new AbortController().signal);

    expect(bot.equip).toHaveBeenCalledWith(seeds, "hand");
    expect(bot.placeBlock).toHaveBeenCalledWith(farmland, expect.objectContaining({ y: 1 }));
  });

  it.each([
    { label: "block light is missing", channels: { skyLight: 15 } },
    { label: "sky light is missing", channels: { light: 15 } },
    { label: "block light is non-finite", channels: { light: Number.NaN, skyLight: 15 } },
    {
      label: "sky light is non-finite",
      channels: { light: 15, skyLight: Number.POSITIVE_INFINITY },
    },
  ])("refuses planting when $label", async ({ channels }) => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const farmland = { name: "farmland", position, getProperties: () => ({}) };
    const air = {
      name: "air",
      position: { x: 4, y: 65, z: 4 },
      ...channels,
      getProperties: () => ({}),
    };
    const seeds = { name: "wheat_seeds", count: 2, type: 295 };
    bot.inventoryItems = [seeds];
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : farmland,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.plantCrop(position, "wheat_seeds", new AbortController().signal),
    ).rejects.toThrow("insufficient light for wheat");
    expect(bot.equip).not.toHaveBeenCalled();
    expect(bot.placeBlock).not.toHaveBeenCalled();
  });

  it("refuses planting on non-farmland, blocked, dark, or seedless targets", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const farmland = { name: "dirt", position, getProperties: () => ({}) };
    const air = {
      name: "air",
      position: { x: 4, y: 65, z: 4 },
      light: 9,
      skyLight: 0,
      getProperties: () => ({}),
    };
    bot.blockAt.mockImplementation((value: unknown) =>
      (value as { y: number }).y === 65 ? air : farmland,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.plantCrop(position, "wheat_seeds", new AbortController().signal),
    ).rejects.toThrow("target block is not farmland");
    farmland.name = "farmland";
    air.name = "stone";
    await expect(
      adapter.plantCrop(position, "wheat_seeds", new AbortController().signal),
    ).rejects.toThrow("space above farmland is blocked");
    air.name = "air";
    air.light = 7;
    air.skyLight = 7;
    await expect(
      adapter.plantCrop(position, "wheat_seeds", new AbortController().signal),
    ).rejects.toThrow("insufficient light for wheat");
    air.light = 0;
    air.skyLight = 7;
    await expect(
      adapter.plantCrop(position, "wheat_seeds", new AbortController().signal),
    ).rejects.toThrow("insufficient light for wheat");
    air.skyLight = 15;
    await expect(
      adapter.plantCrop(position, "wheat_seeds", new AbortController().signal),
    ).rejects.toThrow("missing wheat_seeds in inventory");
    air.skyLight = 0;
    air.light = 9;
    air.skyLight = 9;
    await expect(
      adapter.plantCrop(position, "wheat_seeds", new AbortController().signal),
    ).rejects.toThrow("missing wheat_seeds in inventory");
    expect(bot.placeBlock).not.toHaveBeenCalled();
  });

  it("plants on unlit open-sky farmland using sky light after the snow layer is cleared", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity.position, { x: 4, y: 65, z: 4 });
    const position = { x: 4, y: 64, z: 4 };
    const grass = { name: "grass_block", position, getProperties: () => ({ snowy: true }) };
    const snow = {
      name: "snow",
      position: { x: 4, y: 65, z: 4 },
      diggable: true,
      getProperties: () => ({ layers: 1 }),
    };
    // The cleared cell is air under open sky: prismarine-block reports `light`
    // (block light) as 0 with no torches nearby while `skyLight` is 15.
    const air = {
      name: "air",
      position: { x: 4, y: 65, z: 4 },
      light: 0,
      skyLight: 15,
      getProperties: () => ({}),
    };
    const hoe = { name: "stone_hoe", count: 1, type: 291 };
    const seeds = { name: "wheat_seeds", count: 2, type: 295 };
    bot.inventoryItems = [hoe, seeds];
    bot.blockAt.mockImplementation((value: unknown) => {
      const y = (value as { y: number }).y;
      if (y === 64) return grass;
      return snow.name === "air" ? air : snow;
    });
    bot.dig.mockImplementation(async () => {
      snow.name = "air";
    });
    bot.activateBlock.mockImplementation(async () => {
      grass.name = "farmland";
    });
    bot.placeBlock.mockImplementation(async () => {
      const old = { ...air };
      Object.assign(air, { name: "wheat", getProperties: () => ({ age: 0 }) });
      bot.emit("blockUpdate", old, air);
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.tillSoil(position, new AbortController().signal);
    await adapter.plantCrop(position, "wheat_seeds", new AbortController().signal);

    expect(bot.dig).toHaveBeenCalledWith(snow);
    expect(bot.equip).toHaveBeenLastCalledWith(seeds, "hand");
    expect(bot.placeBlock).toHaveBeenCalledWith(grass, expect.objectContaining({ y: 1 }));
  });

  it("harvests mature wheat through the cancellable dig path", async () => {
    const bot = new FakeBot();
    const position = { x: 4, y: 64, z: 4 };
    const wheat = { name: "wheat", position, getProperties: () => ({ age: "7" }) };
    bot.blockAt.mockReturnValue(wheat);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.harvestCrop(position, "wheat", new AbortController().signal);

    expect(bot.dig).toHaveBeenCalledWith(wheat);
  });

  it("announces a loaded 1.21.5 player once after live physics on each spawn", async () => {
    const bot = new FakeBot();
    const raw = bot._client.write;
    const loaded = () => raw.mock.calls.filter(([name]) => name === "player_loaded");
    Object.assign(bot, { version: "1.21.5" });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("physicsTick");
    bot.emit("spawn");
    await connecting;
    expect(loaded()).toHaveLength(0);
    bot.emit("physicsTick");
    bot.emit("spawn");
    bot.emit("physicsTick");
    expect(loaded()).toEqual([["player_loaded", {}]]);
    bot._client.emit("respawn", { worldName: "minecraft:overworld" });
    bot.emit("physicsTick");
    expect(loaded()).toHaveLength(1);
    bot.emit("spawn");
    bot.emit("physicsTick");
    bot.emit("physicsTick");
    expect(loaded()).toHaveLength(2);
    await adapter.disconnect();
    bot.emit("spawn");
    bot.emit("physicsTick");
    expect(loaded()).toHaveLength(2);
  });

  it("opens and closes one observed furnace through the real SDK without reconnecting", async () => {
    const bot = new FakeBot();
    const rawWrite = bot._client.write;
    const require = createRequire(import.meta.url);
    const registry = require("prismarine-registry")("1.21.5");
    const sdk: any = Object.assign(new EventEmitter(), {
      registry,
      version: "1.21.5",
      _client: bot._client,
      supportFeature: registry.supportFeature,
      entity: bot.entity,
      game: bot.game,
      lookAt: bot.lookAt,
      swingArm: () => {},
    });
    require("mineflayer/lib/plugins/inventory.js")(sdk, { hideErrors: true });
    require("mineflayer/lib/plugins/furnace.js")(sdk);
    sdk.on("windowClose", () => Object.assign(bot, { currentWindow: null }));
    const position = new Vec3(2, 64, 0);
    bot.blockAt.mockReturnValue({ name: "furnace", position });
    bot.openFurnace.mockImplementation(async (block) => {
      const pending = sdk.openFurnace(block);
      queueMicrotask(() => {
        sdk.currentWindow = Object.assign(new EventEmitter(), {
          id: 5,
          type: "minecraft:furnace",
          slots: [{ name: "mutton", count: 10 }, null, null],
          inventoryStart: 3,
          inventoryEnd: 3,
        });
        Object.assign(bot, { currentWindow: sdk.currentWindow });
        sdk.emit("windowOpen", sdk.currentWindow);
      });
      return pending;
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(adapter.furnaceSnapshot(position)).resolves.toMatchObject({
      input: { name: "mutton", count: 10 },
    });
    expect(bot.end).not.toHaveBeenCalled();
    expect(rawWrite.mock.calls.filter(([name]) => name !== "custom_payload")).toEqual([
      ["block_place", expect.objectContaining({ location: position, hand: 0 })],
      ["close_window", { windowId: 5 }],
    ]);
    expect(sdk.currentWindow).toBeNull();
  });

  it.each([
    "expired",
    "wrong_block",
    "inventory",
    "too_far",
    "already_open",
    "sneaking",
    "using_item",
  ] as const)(
    "does not authorize unrelated writes during a furnace read (%s)",
    async (scenario) => {
      const bot = new FakeBot();
      const rawWrite = bot._client.write;
      const position = new Vec3(scenario === "too_far" ? 7 : 2, 64, 0);
      bot.blockAt.mockReturnValue({ name: "furnace", position });
      let current = true;
      bot.openFurnace.mockImplementation(async () => {
        await Promise.resolve();
        if (scenario === "expired") current = false;
        if (scenario === "inventory") bot._client.write("window_click", { windowId: 3 });
        else
          bot._client.write("block_place", {
            location: scenario === "wrong_block" ? new Vec3(1, 64, 0) : position,
            hand: 0,
          });
        return new FakeFurnace();
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      if (scenario === "already_open") Object.assign(bot, { currentWindow: { id: 6 } });
      if (scenario === "sneaking")
        Object.assign(bot, { getControlState: (control: string) => control === "sneak" });
      if (scenario === "using_item") Object.assign(bot, { usingHeldItem: true });
      await expect(adapter.furnaceSnapshot(position, () => current)).rejects.toThrow();
      expect(bot.end).not.toHaveBeenCalled();
      expect(rawWrite.mock.calls.filter(([name]) => name !== "custom_payload")).toEqual([]);
      if (["too_far", "already_open", "sneaking", "using_item"].includes(scenario))
        expect(bot.openFurnace).not.toHaveBeenCalled();
    },
  );

  it("expires an unanswered furnace query and rejects delayed writes without disconnecting", async () => {
    const bot = new FakeBot();
    const rawWrite = bot._client.write;
    const position = new Vec3(2, 64, 0);
    bot.blockAt.mockReturnValue({ name: "furnace", position });
    const gate = deferred<void>();
    bot.openFurnace.mockImplementation(async () => {
      await gate.promise;
      bot._client.write("block_place", { location: position, hand: 0 });
      return new FakeFurnace();
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    vi.useFakeTimers();
    try {
      const result = adapter.furnaceSnapshot(position).catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(5_000);
      gate.resolve();
      expect(await result).toMatch(/timeout|timed out/i);
      await settleMicrotasks();
      expect(bot.end).not.toHaveBeenCalled();
      expect(rawWrite.mock.calls.filter(([name]) => name !== "custom_payload")).toEqual([]);
    } finally {
      gate.resolve();
      vi.useRealTimers();
    }
  });

  it("rejects an unrelated furnace result when its SDK open never reached the server", async () => {
    const bot = new FakeBot();
    const position = new Vec3(1, 64, 0);
    bot.blockAt.mockReturnValue({ name: "furnace", position });
    bot.openFurnace.mockResolvedValue(new FakeFurnace());
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(adapter.furnaceSnapshot(position)).rejects.toThrow();
    expect(bot.end).not.toHaveBeenCalled();
  });

  it("reads a bounded furnace snapshot and always closes the window", async () => {
    const bot = new FakeBot();
    const position = { x: 5, y: 64, z: 5 };
    bot.entity.position = { x: 4, y: 64, z: 5 };
    const block = { name: "furnace", position, getProperties: () => ({ lit: true }) };
    const furnace = new FakeFurnace();
    furnace.input = { name: "raw_cod", type: 349, count: 2 };
    furnace.fuel = { name: "coal", type: 263, count: 1 };
    furnace.output = { name: "cooked_cod", type: 350, count: 1 };
    furnace.progress = 0.5;
    bot.blockAt.mockReturnValue(block);
    bot.openFurnace.mockImplementation(async () => {
      bot._client.write("block_place", { location: position, hand: 0 });
      Object.assign(bot, { currentWindow: Object.assign(furnace, { id: 9 }) });
      furnace.close.mockImplementation(() => {
        bot._client.write("close_window", { windowId: 9 });
        Object.assign(bot, { currentWindow: null });
      });
      return furnace;
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.furnaceSnapshot(position)).resolves.toEqual({
      position,
      input: { name: "raw_cod", count: 2 },
      fuel: { name: "coal", count: 1 },
      output: { name: "cooked_cod", count: 1 },
      progress: 0.5,
    });
    expect(furnace.close).toHaveBeenCalledOnce();
  });

  it("continues compatible partial furnace input and fuel", async () => {
    const bot = new FakeBot();
    const furnace = new FakeFurnace();
    furnace.input = { name: "iron_ore", type: 15, count: 1 };
    furnace.fuel = { name: "coal", type: 263, count: 1 };
    furnace.putInput.mockImplementation(async (type, _metadata, count) => {
      furnace.input = { name: "iron_ore", type, count: (furnace.input?.count ?? 0) + count };
    });
    bot.inventoryItems = [{ name: "iron_ore", type: 15, count: 1 }];
    bot.findBlock.mockReturnValue({ name: "furnace", position: { x: 1, y: 64, z: 1 } });
    bot.openFurnace.mockResolvedValue(furnace);
    bot.waitForTicks.mockImplementation(async () => {
      furnace.output = { name: "iron_ingot", type: 265, count: 2 };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.smeltItem("iron_ore", 2, new AbortController().signal);

    expect(furnace.putInput).toHaveBeenCalledWith(15, null, 1);
    expect(furnace.putFuel).not.toHaveBeenCalled();
    expect(furnace.takeOutput).toHaveBeenCalledOnce();
    expect(furnace.close).toHaveBeenCalledOnce();
  });

  it("refuses a furnace containing incompatible input", async () => {
    const bot = new FakeBot();
    const furnace = new FakeFurnace();
    furnace.input = { name: "gold_ore", type: 14, count: 1 };
    bot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 1 },
      { name: "coal", type: 263, count: 1 },
    ];
    bot.findBlock.mockReturnValue({ name: "furnace", position: { x: 1, y: 64, z: 1 } });
    bot.openFurnace.mockResolvedValue(furnace);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.smeltItem("iron_ore", 1, new AbortController().signal)).rejects.toThrow(
      "furnace input is incompatible",
    );
    expect(furnace.putInput).not.toHaveBeenCalled();
    expect(furnace.close).toHaveBeenCalledOnce();
  });

  it("retracts fishing and rejects late completion after abort", async () => {
    const bot = new FakeBot();
    const pendingFish = deferred<void>();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
    bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
    bot.fish.mockReturnValue(pendingFish.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();

    let rejection: unknown;
    const fishing = adapter.fish(controller.signal).catch((error: unknown) => {
      rejection = error;
    });
    await vi.waitFor(() => expect(bot.fish).toHaveBeenCalledOnce());
    controller.abort();

    await fishing;
    expect(rejection).toMatchObject({ name: "AbortError" });
    expect(bot.deactivateItem).toHaveBeenCalledOnce();
    pendingFish.resolve();
    await flush();
    expect(bot.fish).toHaveBeenCalledOnce();
  });

  it.each([
    "caught",
    "aborted",
    "other",
    "destroyed",
    "grounded",
    "respawn",
    "switched",
    "after_reel",
  ] as const)(
    "scopes actual SDK fishing use_item writes to the bot's own live bobber (%s)",
    async (outcome) => {
      const bot = new FakeBot();
      inventoryEvidenceResponder(bot);
      const rawWrite = bot._client.write;
      const require = createRequire(import.meta.url);
      const registry = require("prismarine-registry")("1.21.5");
      Object.assign(bot, { registry, version: "1.21.5", supportFeature: registry.supportFeature });
      Object.assign(bot.entity, { id: 1 });
      const sdkBot: any = Object.assign(new EventEmitter(), {
        registry,
        version: "1.21.5",
        _client: bot._client,
        supportFeature: registry.supportFeature,
        entity: bot.entity,
        game: bot.game,
      });
      require("mineflayer/lib/plugins/inventory.js")(sdkBot, { hideErrors: true });
      Object.assign(bot, {
        activateItem: sdkBot.activateItem,
        deactivateItem: sdkBot.deactivateItem,
      });
      Object.defineProperty(bot, "usingHeldItem", {
        get: () => sdkBot.usingHeldItem,
        set: (value: boolean) => {
          sdkBot.usingHeldItem = value;
        },
      });
      require("mineflayer/lib/plugins/fishing.js")(bot);
      bot.heldItem = { name: "fishing_rod", count: 1, type: registry.itemsByName.fishing_rod.id };
      bot.inventoryItems = [bot.heldItem];
      bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
      bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const uses = () => rawWrite.mock.calls.filter(([name]) => name === "use_item");
      const countListeners = () =>
        [
          "spawn_entity",
          "world_particles",
          "entity_destroy",
          "rel_entity_move",
          "entity_move_look",
          "entity_look",
          "sync_entity_position",
        ].map((event) => bot._client.listenerCount(event));
      const baseline = countListeners();
      const controller = new AbortController();
      let caught: unknown;
      const result = adapter
        .getResourceEvidence()
        .runAction(
          { kind: "fish" },
          {
            taskLease: null,
            worldGeneration: 1,
            actionDeadlineAt: Date.now() + 5_000,
            isLive: () => true,
          },
          controller.signal,
          async (signal) => {
            caught = await adapter.fish(signal);
          },
        )
        .then(
          () => null,
          (error: unknown) => error,
        );
      try {
        await vi.waitFor(() => expect(uses()).toHaveLength(1));
        const spawn = (entityId: number, owner: number) => {
          bot.entities[entityId] = {
            id: entityId,
            type: "projectile",
            name: "fishing_bobber",
            position: new Vec3(2.5, 64, 2.5),
          };
          bot._client.emit("spawn_entity", {
            type: registry.entitiesByName.fishing_bobber.id,
            objectData: owner,
            entityId,
          });
        };
        const bite = () =>
          bot._client.emit("world_particles", {
            particle: { type: "fishing" },
            amount: 6,
            x: 2.5,
            z: 2.5,
          });
        spawn(41, 99);
        bite();
        expect(uses()).toHaveLength(1);
        if (outcome !== "other") spawn(42, 1);
        bot._client.emit("sync_entity_position", { entityId: 41, onGround: true });
        bot._client.emit("rel_entity_move", { entityId: 42, onGround: false });
        expect(uses()).toHaveLength(1);
        if (outcome === "caught") {
          bite();
          bot.inventoryItems.push({ name: "cod", count: 1, type: registry.itemsByName.cod.id });
          expect(await result).toBeNull();
          expect(caught).toEqual({ added: [{ name: "cod", count: 1 }], removed: [] });
        } else if (outcome === "grounded") {
          bot._client.emit("entity_move_look", { entityId: 42, onGround: true });
          expect(uses()).toHaveLength(2);
          expect(await result).toMatchObject({
            message: expect.stringContaining("fishing bobber landed on dry ground"),
          });
          expect(caught).toBeUndefined();
        } else if (outcome === "respawn") {
          bot._client.emit("respawn", { worldName: "minecraft:overworld" });
          expect(await result).toMatchObject({ name: "AbortError" });
        } else if (outcome !== "destroyed") {
          if (outcome === "switched") bot.heldItem = null;
          if (outcome === "after_reel") {
            bite();
            await settleMicrotasks();
          }
          controller.abort();
          expect(await result).toMatchObject({ name: "AbortError" });
        } else {
          bot._client.emit("entity_destroy", { entityIds: [42] });
          expect(await result).toMatchObject({
            message: expect.stringContaining("bobber was destroyed"),
          });
        }
        bite();
        expect(uses()).toHaveLength(
          ["destroyed", "other", "respawn", "switched"].includes(outcome) ? 1 : 2,
        );
        expect(rawWrite.mock.calls.filter(([name]) => name === "block_dig")).toHaveLength(0);
        expect(bot.end).not.toHaveBeenCalled();
        expect(countListeners()).toEqual(baseline);
        if (outcome === "aborted" || outcome === "caught") expect(sdkBot.usingHeldItem).toBe(false);
      } finally {
        controller.abort();
        await result;
      }
    },
  );

  it("fences the exact bot when revoked owned cancellation blocks the actual SDK release-use packet", async () => {
    const bot = new FakeBot();
    inventoryEvidenceResponder(bot);
    const rawWrite = bot._client.write;
    const require = createRequire(import.meta.url);
    const registry = require("prismarine-registry")("1.21.5");
    const sdkBot: any = Object.assign(new EventEmitter(), {
      registry,
      version: "1.21.5",
      _client: bot._client,
      supportFeature: registry.supportFeature,
      game: { gameMode: "survival" },
    });
    require("mineflayer/lib/plugins/inventory.js")(sdkBot, { hideErrors: true });
    bot.deactivateItem.mockImplementation(() => sdkBot.deactivateItem());
    const pending = deferred<void>();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
    bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const executor = new ActionExecutor(
      adapter,
      { evaluate: () => ({ kind: "allow" }), evaluatePermanent: () => ({ kind: "allow" }) },
      new ConfirmationStore(),
      () => "TestOwner",
    );
    let stopInOwnedCallback = () => {};
    bot.fish.mockImplementation(() => {
      stopInOwnedCallback = captureWriterCallback(() => executor.stopAll());
      return pending.promise;
    });
    const fishing = executor.execute({ kind: "fish" }, { owner: { x: 0, y: 64, z: 0 } });
    try {
      await vi.waitFor(() => expect(bot.fish).toHaveBeenCalledOnce());
      stopInOwnedCallback();
      expect((await fishing).status).toBe("cancelled");
      expect(bot.deactivateItem).toHaveBeenCalledOnce();
      expect(rawWrite.mock.calls.filter(([name]) => name === "block_dig")).toHaveLength(0);
      expect(bot.end).toHaveBeenCalledOnce();
    } finally {
      pending.resolve();
      await adapter.disconnect();
    }
  });

  it("returns a bounded inventory delta after successful fishing", async () => {
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
    bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
    bot.fish.mockImplementation(async () => {
      bot.inventoryItems = [
        { name: "fishing_rod", count: 1, type: 346 },
        { name: "cod", count: 1, type: 349 },
      ];
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.fish(new AbortController().signal)).resolves.toEqual({
      added: [{ name: "cod", count: 1 }],
      removed: [],
    });
  });

  it.each([false, true])(
    "prefers exposed open water at casting range and skips obstructed casts (blocked=%s)",
    async (blocked) => {
      const bot = new FakeBot();
      bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
      bot.inventoryItems = [bot.heldItem];
      const shallow = { x: 1, y: 63, z: 0 };
      const pool = (x: number) =>
        Array.from({ length: 9 }, (_, i) => ({
          x: x + (i % 3) - 1,
          y: 63,
          z: Math.floor(i / 3) - 1,
        }));
      bot.fishingWater = [shallow, ...pool(5), ...pool(13)];
      bot.blockAt.mockImplementation((position) => ({
        name: (position as { y: number }).y === 64 ? "air" : "stone",
        position,
      }));
      bot.world.raycast.mockImplementation((_origin, _dir, distance) =>
        blocked && (distance as number) > 4 ? { name: "stone" } : null,
      );
      bot.fish.mockImplementation(async () => {
        bot.inventoryItems.push({ name: "name_tag", count: 1, type: 421 });
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      await expect(adapter.fish(new AbortController().signal)).resolves.toEqual({
        added: [{ name: "name_tag", count: 1 }],
        removed: [],
      });
      expect(bot.lookAt).toHaveBeenCalledWith(
        expect.objectContaining({ x: blocked ? 1.5 : 5.5, y: expect.any(Number), z: 0.5 }),
        true,
      );
    },
  );

  it("finds an exposed fishing hole beyond the nearest 256 ice-covered water blocks", async () => {
    const bot = new FakeBot();
    const require = createRequire(import.meta.url);
    const version = "1.21.5";
    const registry = require("prismarine-registry")(version);
    const World = require("prismarine-world")(version);
    const Chunk = require("prismarine-chunk")(version);
    const world = new World().sync;
    world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }), false);
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        for (let y = 57; y <= 63; y++) {
          const name = y === 63 && !(x === 14 && z === 8) ? "ice" : "water";
          world.setBlockStateId(new Vec3(x, y, z), registry.blocksByName[name].defaultState);
        }
      }
    }
    Object.assign(bot, { version, registry, world });
    Object.assign(bot.game, { minY: -64, height: 384 });
    Object.assign(bot.entity, { position: new Vec3(7.5, 64, 8.5), eyeHeight: 1.62 });
    require("mineflayer/lib/plugins/blocks.js")(bot, { version });
    const unfiltered = bot.findBlocks({
      matching: registry.blocksByName.water.id,
      maxDistance: 16,
      count: 256,
    });
    expect(unfiltered).toHaveLength(256);
    expect(unfiltered.every(({ y }) => y < 63)).toBe(true);
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [bot.heldItem];
    bot.fish.mockImplementation(async () => {
      bot.inventoryItems.push({ name: "cod", count: 1, type: 349 });
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.fish(new AbortController().signal)).resolves.toEqual({
      added: [{ name: "cod", count: 1 }],
      removed: [],
    });
    expect(bot.lookAt).toHaveBeenCalledWith(
      expect.objectContaining({ x: 14.5, y: expect.closeTo(64.88, 1), z: 8.5 }),
      true,
    );
  });

  it("clears the lip of the measured 3x3 ice hole with the Java 1.21.5 fishing trajectory", async () => {
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [bot.heldItem];
    bot.entity.position = new Vec3(40.5, -60, 0.5);
    bot.fishingWater = Array.from(
      { length: 9 },
      (_, i) => new Vec3(39 + (i % 3), -61, 6 + Math.floor(i / 3)),
    );
    bot.blockAt.mockReturnValue({ name: "air" });
    bot.fish.mockImplementation(async () => {
      bot.inventoryItems.push({ name: "cod", count: 1, type: 349 });
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.fish(new AbortController().signal);
    const aim = (bot.lookAt.mock.calls[0] as unknown as [Vec3])[0];
    expect(aim).toMatchObject({ x: 40.5, z: 7.5 });
    const pitchSlope = (aim.y - (-60 + 1.62)) / (aim.z - 0.5);
    // Independently step the server's per-tick movement with worst-case
    // launch jitter. Vertical collision is resolved before horizontal motion.
    for (const jitter of [-0.0103365, 0, 0.0103365]) {
      const speed = 0.5 + 0.6 / Math.hypot(1, pitchSlope);
      let vy = (speed - jitter) * pitchSlope;
      let vz = speed + jitter;
      let y = -60 + 1.62;
      let z = 0.5 + 0.3;
      for (let tick = 0; tick < 40 && y >= -60; tick++) {
        vy -= 0.03;
        y += vy;
        if (y < -60) expect(z).toBeGreaterThan(6.125);
        z += vz;
        vy *= 0.92;
        vz *= 0.92;
      }
      expect(y).toBeLessThan(-60);
      expect(z).toBeLessThan(8.875);
    }
  });

  it("aims above the fishing surface when the bank hides the middle of the water block", async () => {
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [bot.heldItem];
    bot.fishingWater = [new Vec3(5, 63, 0)];
    bot.blockAt.mockReturnValue({ name: "air" });
    bot.world.raycast.mockImplementation((origin, direction) => {
      const ray = direction as Vec3;
      const edgeY = (origin as Vec3).y + (5 * ray.y) / ray.x;
      return edgeY < 64 ? { name: "ice" } : null;
    });
    bot.fish.mockImplementation(async () => {
      bot.inventoryItems.push({ name: "salmon", count: 1, type: 349 });
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.fish(new AbortController().signal)).resolves.toEqual({
      added: [{ name: "salmon", count: 1 }],
      removed: [],
    });
    expect(bot.lookAt).toHaveBeenCalledWith(
      expect.objectContaining({ x: 5.5, y: expect.closeTo(64.46, 1), z: 0.5 }),
      true,
    );
  });

  it.each(["clear", "snow", "unsafe", "fence", "blocked", "unknown", "no path"])(
    "only suggests a dry fishing bank with a clear cast and path (%s)",
    async (state) => {
      const bot = new FakeBot();
      bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
      bot.inventoryItems = [bot.heldItem];
      const water = new Vec3(20, 63, 0);
      bot.fishingWater = [water];
      bot.blockAt.mockImplementation((point) => {
        const { x, y, z } = point as Vec3;
        if (z !== 0) return null;
        if (x === 20 && y === 64) return { name: "air" };
        if (x !== 15) return null;
        if (y === 64 && state === "snow") return { name: "snow", shapes: [] };
        if (y === 64 || (y === 65 && state !== "unknown")) return { name: "air" };
        if (y === 63)
          return {
            name: state === "unsafe" ? "magma_block" : "dirt",
            boundingBox: "block",
            shapes: state === "fence" ? [[0.3, 0, 0.3, 0.7, 1.5, 0.7]] : [[0, 0, 0, 1, 1, 1]],
          };
        return null;
      });
      if (state === "blocked") bot.world.raycast.mockReturnValue({ name: "stone" });
      if (state === "no path")
        bot.pathfinder.getPathFromTo.mockImplementation(function* () {
          yield { result: { status: "noPath", path: [] } };
        });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      await expect(adapter.fish(new AbortController().signal)).rejects.toThrow(
        state === "clear" || state === "snow"
          ? /rod equipped.*dry bank.*15,64,0.*exposed water.*20,63,0/
          : /rod equipped.*no verified dry bank/,
      );
      expect(bot.pathfinder.goto).not.toHaveBeenCalled();
      expect(bot.dig).not.toHaveBeenCalled();
      expect(bot.lookAt).not.toHaveBeenCalled();
      expect(bot.fish).not.toHaveBeenCalled();
    },
  );

  it("faces the open water surface before casting and waits for the catch to reach inventory", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
    bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const fishing = adapter.fish(new AbortController().signal);
    let outcome = "pending";
    void fishing.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "rejected";
      },
    );
    await settleMicrotasks();
    expect(bot.fish).toHaveBeenCalledOnce();
    expect(bot.lookAt).toHaveBeenCalledWith(
      expect.objectContaining({ x: 2.5, y: expect.closeTo(64.08, 1), z: 2.5 }),
      true,
    );
    expect(bot.lookAt.mock.invocationCallOrder[0]).toBeLessThan(
      bot.fish.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );

    await vi.advanceTimersByTimeAsync(1_000);
    expect(outcome).toBe("pending");

    bot.inventoryItems = [
      { name: "fishing_rod", count: 1, type: 346 },
      { name: "salmon", count: 1, type: 349 },
    ];
    await vi.advanceTimersByTimeAsync(100);
    await expect(fishing).resolves.toEqual({
      added: [{ name: "salmon", count: 1 }],
      removed: [],
    });
  });

  it.each([
    "before",
    "after",
    "other player",
    "custom",
    "stack",
    "duplicate",
    "stale",
    "distant",
    "different world",
    "log",
  ] as const)("separates the bench receipt from an incidental stick (%s)", async (mode) => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const item = (id: number, name: string, x: number) => ({
      id,
      type: "other",
      name: "item",
      isValid: true,
      position: new Vec3(x, 64, 0.5),
      getDroppedItem: () => ({
        name,
        count: name === "stick" && mode === "stack" ? 2 : 1,
        metadata: 0,
        nbt: null,
        components: [],
        removedComponents: [],
        componentMap: new Map(),
        customName: name === "stick" && mode === "custom" ? "renamed" : undefined,
      }),
    });
    const name = mode === "log" ? "oak_log" : "crafting_table";
    const drop = adapter.watchLogDrop({ x: 1, y: 64, z: 0 }, name);
    const bench = item(21, name, 1.5);
    const stick = item(20, "stick", mode === "distant" ? 15.2 : 0.4);
    bot.entities[20] = mode === "stale" ? { ...stick } : stick;
    bot.entities[21] = bench;
    bot.emit("entitySpawn", stick);
    bot.emit("entitySpawn", bench);
    drop.removed();
    const collect = () =>
      bot.emit("playerCollect", mode === "other player" ? {} : bot.entity, stick);
    if (mode !== "after") collect();
    if (mode === "duplicate") collect();
    expect(drop.collectedId()).toBeUndefined();
    bot.emit("playerCollect", bot.entity, bench);
    if (mode === "after") collect();
    expect(drop.collectedId()).toBe(21);
    if (mode === "different world") bot.game.dimension = "the_nether";
    const conflict = ["custom", "stack", "duplicate", "stale", "distant"].includes(mode);
    expect(drop.incidentalStickId?.()).toBe(
      conflict ? null : mode === "before" || mode === "after" ? 20 : undefined,
    );
    drop.dispose();
    expect(drop.incidentalStickId?.()).toBeUndefined();
    expect(bot.listenerCount("playerCollect")).toBe(0);
  });

  it("accepts a playerCollect pickup once the inventory reflects it", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
    bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const fishing = adapter.fish(new AbortController().signal);
    let outcome = "pending";
    void fishing.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "rejected";
      },
    );
    await settleMicrotasks();
    expect(bot.fish).toHaveBeenCalledOnce();

    bot.inventoryItems = [
      { name: "fishing_rod", count: 1, type: 346 },
      { name: "cod", count: 1, type: 349 },
    ];
    bot.emit("playerCollect", { id: 1 }, { id: 9 });
    await flush();
    expect(outcome).toBe("pending");

    bot.emit("playerCollect", bot.entity, { id: 9 });
    await flush();
    await expect(fishing).resolves.toEqual({
      added: [{ name: "cod", count: 1 }],
      removed: [],
    });
    expect(bot.listenerCount("playerCollect")).toBe(0);
  });

  it("accepts a newly spawned dropped item entity when the reeled catch lands away from the bot", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    bot.entity.position = { x: 546.5, y: 15, z: 181.5 };
    bot.fishingWater = [{ x: 546, y: 11, z: 189 }];
    bot.blockAt.mockReturnValue({ name: "air", position: { x: 546, y: 12, z: 189 } });
    // A dropped item that was already on the ground before the cast is not this
    // cast's catch.
    bot.entities["60"] = {
      id: 60,
      name: "item",
      type: "other",
      position: { x: 546, y: 11, z: 188 },
      getDroppedItem: () => ({ name: "cod" }),
    };
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const fishing = adapter.fish(new AbortController().signal);
    let outcome = "pending";
    void fishing.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "rejected";
      },
    );
    await settleMicrotasks();
    expect(bot.fish).toHaveBeenCalledOnce();

    // A newly spawned fish mob is not a dropped item.
    bot.entities["61"] = {
      id: 61,
      name: "cod",
      type: "mob",
      position: { x: 546.125, y: 11.201, z: 189.125 },
    };
    await vi.advanceTimersByTimeAsync(2_000);
    expect(outcome).toBe("pending");

    // The reeled catch stays at the bobber as an item entity roughly ten blocks
    // away instead of flying into the inventory.
    bot.entities["15459"] = {
      id: 15459,
      name: "item",
      type: "other",
      position: { x: 546.125, y: 11.201, z: 189.125 },
      getDroppedItem: () => ({ name: "cod" }),
    };
    await vi.advanceTimersByTimeAsync(100);
    await expect(fishing).resolves.toEqual({ added: [], removed: [] });
    expect(outcome).toBe("resolved");
    expect(bot.listenerCount("playerCollect")).toBe(0);
  });

  it.each([
    "before reel",
    "far away",
    "off to the side",
    "unrelated drop",
    "unrelated pickup",
    "no metadata",
  ])(
    "ignores a fishing false positive (%s) and accepts a subsequent non-fish catch",
    async (reason) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
      bot.inventoryItems = [bot.heldItem];
      bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
      bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
      const reel = deferred<void>();
      bot.fish.mockReturnValue(reel.promise);
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const fishing = adapter.fish(new AbortController().signal);
      await settleMicrotasks();
      expect(bot.fish).toHaveBeenCalledOnce();
      const drop: FakeEntity = {
        id: 73,
        type: "other",
        name: "item",
        position: { x: 2.5, y: 64, z: 2.5 },
        getDroppedItem: () => ({ name: "salmon" }),
      };
      if (reason === "before reel") bot.entities["73"] = drop;
      reel.resolve();
      await settleMicrotasks();
      if (reason === "far away") drop.position = { x: 546, y: 11, z: 189 };
      if (reason === "off to the side") drop.position = { x: -4, y: 64, z: 3 };
      if (reason === "unrelated drop") drop.getDroppedItem = () => ({ name: "stone" });
      if (reason === "no metadata")
        drop.getDroppedItem = () => {
          throw new Error("item stack pending");
        };
      if (reason === "unrelated pickup") {
        bot.inventoryItems.push({ name: "stone", count: 1, type: 1 });
      } else {
        bot.entities["73"] = drop;
      }
      await vi.advanceTimersByTimeAsync(500);
      expect(await Promise.race([fishing, Promise.resolve("waiting")])).toBe("waiting");
      bot.entities["74"] = {
        id: 74,
        type: "other",
        name: "item",
        position: { x: 1.5, y: 64, z: 1.5 },
        getDroppedItem: () => ({ name: "enchanted_book" }),
      };
      await vi.advanceTimersByTimeAsync(100);
      await expect(fishing).resolves.toEqual({ added: [], removed: [] });
      expect(bot.listenerCount("playerCollect")).toBe(0);
    },
  );

  it("reports fishing failure when the reeled catch never reaches the inventory or drops nearby", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
    bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
    // An older dropped item must not be mistaken for the catch of this cast.
    bot.entities["50"] = {
      id: 50,
      name: "item",
      type: "other",
      position: { x: 4, y: 63, z: 4 },
    };
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const fishing = adapter.fish(new AbortController().signal);
    const outcome = fishing.then(
      () => undefined,
      (error: unknown) => error,
    );
    await settleMicrotasks();
    expect(bot.fish).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(await Promise.race([outcome, Promise.resolve("pending")])).toBe("pending");
    await vi.advanceTimersByTimeAsync(1_000);

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      "no catch reached the inventory or appeared as a dropped item nearby within 10000ms",
    );
    expect(bot.listenerCount("playerCollect")).toBe(0);
    expect(bot.deactivateItem).not.toHaveBeenCalled();
  });

  it("explains that a cancelled cast means the server destroyed the bobber", async () => {
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
    bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
    bot.fish.mockRejectedValue(new Error("Fishing cancelled"));
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const error = await adapter
      .fish(new AbortController().signal)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      'the bobber was destroyed (Mineflayer: "Fishing cancelled")',
    );
    expect((error as Error).message).toContain("landed outside water");
    expect((error as Error & { cause?: unknown }).cause).toMatchObject({
      message: "Fishing cancelled",
    });
    expect(bot.fish).toHaveBeenCalledOnce();
    expect(bot.deactivateItem).not.toHaveBeenCalled();
  });

  it("cancels the catch confirmation wait and removes its listeners on abort", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
    bot.blockAt.mockReturnValue({ name: "air", position: { x: 2, y: 64, z: 2 } });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const controller = new AbortController();
    const fishing = adapter.fish(controller.signal);
    let rejection: unknown;
    void fishing.catch((error: unknown) => {
      rejection = error;
    });
    await settleMicrotasks();
    expect(bot.fish).toHaveBeenCalledOnce();
    expect(bot.listenerCount("playerCollect")).toBe(1);

    controller.abort();
    await settleMicrotasks();
    expect(rejection).toMatchObject({ name: "AbortError" });
    expect(bot.deactivateItem).toHaveBeenCalledOnce();
    expect(bot.listenerCount("playerCollect")).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
  });

  it("reports a missing fishing rod before requiring equipment recovery", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.fish(new AbortController().signal)).rejects.toThrow(
      "missing fishing_rod in inventory",
    );
    expect(bot.blockTypeReads).toBe(0);
    expect(bot.fish).not.toHaveBeenCalled();
  });

  it("requires equipment recovery when an inventory fishing rod is not held", async () => {
    const bot = new FakeBot();
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.fish(new AbortController().signal)).rejects.toThrow(
      "fishing rod is not equipped",
    );
    expect(bot.blockTypeReads).toBe(0);
    expect(bot.fish).not.toHaveBeenCalled();
  });

  it("refuses fishing without suitable nearby water", async () => {
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.fish(new AbortController().signal)).rejects.toThrow(
      "no suitable nearby water",
    );
    expect(bot.fish).not.toHaveBeenCalled();
  });

  it("refuses fishing at water without an open surface", async () => {
    const bot = new FakeBot();
    bot.heldItem = { name: "fishing_rod", count: 1, type: 346 };
    bot.inventoryItems = [{ name: "fishing_rod", count: 1, type: 346 }];
    bot.fishingWater = [{ x: 2, y: 63, z: 2 }];
    bot.blockAt.mockReturnValue({ name: "stone", position: { x: 2, y: 64, z: 2 } });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.fish(new AbortController().signal)).rejects.toThrow(
      /no suitable nearby water for fishing.*rod equipped.*no exposed water/,
    );
    expect(bot.dig).not.toHaveBeenCalled();
    expect(bot.fish).not.toHaveBeenCalled();
  });

  it("returns bounded block properties without exposing registry objects", async () => {
    const bot = new FakeBot();
    const position = { x: 3, y: 65, z: 4 };
    const properties = Object.fromEntries([
      ["age", 7],
      ["description", "x".repeat(100)],
      ...Array.from({ length: 20 }, (_, index) => [`property_${index}`, index]),
    ]);
    bot.blockAt.mockReturnValue({ name: "wheat", position, getProperties: () => properties });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const inspected = await adapter.inspectBlock(position);

    expect(inspected).toMatchObject({ name: "wheat", position });
    expect(Object.keys(inspected?.properties ?? {})).toHaveLength(16);
    expect(String(inspected?.properties.description ?? "").length).toBeLessThanOrEqual(64);
    expect(inspected?.position).not.toBe(position);
  });

  it.each([
    { block: 0, sky: 15, want: { block: 0, sky: 15 } },
    { block: 8, sky: 0, want: { block: 8, sky: 0 } },
    { block: 0, sky: 0, want: { block: 0, sky: 0 } },
    { block: undefined, sky: undefined, want: { block: null, sky: null } },
    { block: NaN, sky: 15, want: { block: null, sky: 15 } },
    { block: 0, sky: Infinity, want: { block: 0, sky: null } },
    { block: "8", sky: "15", want: { block: null, sky: null } },
    { block: -1, sky: 16, want: { block: null, sky: null } },
    { block: 7.5, sky: null, want: { block: null, sky: null } },
  ])(
    "exposes bounded block light facts without treating unknown light as darkness: $block/$sky",
    async ({ block, sky, want }) => {
      const bot = new FakeBot();
      const position = { x: 3, y: 65, z: 4 };
      bot.blockAt.mockReturnValue({
        name: "air",
        position,
        light: block,
        skyLight: sky,
        getProperties: () => ({}),
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      expect(await adapter.inspectBlock(position)).toEqual({
        name: "air",
        position,
        properties: {},
        light: want,
      });
      expect(bot.equip).not.toHaveBeenCalled();
      expect(bot.placeBlock).not.toHaveBeenCalled();
      expect(bot.dig).not.toHaveBeenCalled();
      expect(bot.activateBlock).not.toHaveBeenCalled();
    },
  );

  it("sorts block searches stably, limits results, and reports truncation", async () => {
    const bot = new FakeBot();
    const positions = Array.from({ length: 33 }, (_, index) => ({
      x: 33 - index,
      y: 64,
      z: index % 2,
    }));
    bot.findBlocks.mockReturnValue(positions);
    bot.blockAt.mockImplementation((value: unknown) => ({
      name: "stone",
      position: value,
      getProperties: () => ({}),
    }));
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const result = await adapter.findBlocks({ names: ["stone"], maxDistance: 64, maxResults: 32 });

    expect(result.blocks).toHaveLength(32);
    expect(result.truncated).toBe(true);
    expect(result.blocks[0]?.position).toEqual({ x: 1, y: 64, z: 0 });
    expect(bot.findBlocks).toHaveBeenCalledWith({ matching: [1], maxDistance: 64, count: 33 });
  });

  it.each(["single", "many"] as const)(
    "filters an SDK floor-origin match outside the exact radius for %s lookup",
    async (kind) => {
      const bot = new FakeBot();
      bot.entity.position = { x: 0.9, y: 64, z: 0.9 };
      emulateFloorOriginBlockSearch(bot, [{ x: -16, y: 64, z: 0 }]);
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      if (kind === "single") {
        await expect(adapter.findBlock("furnace", 16)).resolves.toBeNull();
      } else {
        await expect(
          adapter.findBlocks({ names: ["furnace"], maxDistance: 16, maxResults: 4 }),
        ).resolves.toEqual({ blocks: [], truncated: false });
      }
      expect(bot.pathfinder.goto).not.toHaveBeenCalled();
      expect(bot.openFurnace).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      { x: 0.9, y: 64, z: 0.9 },
      { x: 12, y: 64, z: 12 },
    ],
    [
      { x: -0.1, y: 64, z: -0.1 },
      { x: 11, y: 64, z: 11 },
    ],
  ])(
    "finds an exact-in-radius diagonal omitted by the original SDK radius: %j",
    async (origin, target) => {
      const bot = new FakeBot();
      bot.entity.position = origin;
      emulateFloorOriginBlockSearch(bot, [target]);
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      const result = await adapter.findBlocks({
        names: ["furnace"],
        maxDistance: 16,
        maxResults: 4,
      });

      expect(result.blocks.map((block) => block.position)).toEqual([target]);
      expect(result.truncated).toBe(false);
      expect(bot.pathfinder.goto).not.toHaveBeenCalled();
      expect(bot.openFurnace).not.toHaveBeenCalled();
    },
  );

  it("returns a valid singular match after filtering the SDK's closer floor-origin candidate", async () => {
    const bot = new FakeBot();
    bot.entity.position = { x: 0.9, y: 64, z: 0.9 };
    emulateFloorOriginBlockSearch(bot, [
      { x: -15, y: 64, z: -5 },
      { x: 12, y: 64, z: 12 },
    ]);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.findBlock("furnace", 16)).resolves.toEqual({ x: 12, y: 64, z: 12 });
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
  });

  it.each(["single", "many"] as const)(
    "does not claim absence after the SDK candidate cap filters to empty for %s lookup",
    async (kind) => {
      const bot = new FakeBot();
      bot.entity.position = { x: 0.9, y: 64, z: 0.9 };
      emulateFloorOriginBlockSearch(bot, [
        { x: -15, y: 64, z: -5 },
        { x: -16, y: 64, z: 0 },
        { x: 12, y: 64, z: 12 },
      ]);
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      if (kind === "single") {
        await expect(adapter.findBlock("furnace", 16)).rejects.toThrow(
          "block search coverage is incomplete",
        );
      } else {
        await expect(
          adapter.findBlocks({ names: ["furnace"], maxDistance: 16, maxResults: 1 }),
        ).resolves.toEqual({ blocks: [], truncated: true });
      }
      expect(bot.findBlocks).toHaveBeenCalledTimes(1);
      expect(bot.pathfinder.goto).not.toHaveBeenCalled();
      expect(bot.openFurnace).not.toHaveBeenCalled();
    },
  );

  it("keeps the exact public radius64 while internally covering the SDK floor offset", async () => {
    const bot = new FakeBot();
    bot.entity.position = { x: 0.9, y: 64, z: 0.9 };
    emulateFloorOriginBlockSearch(bot, [
      { x: -64, y: 64, z: 0 },
      { x: 46, y: 64, z: 46 },
    ]);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const result = await adapter.findBlocks({
      names: ["furnace"],
      maxDistance: 64,
      maxResults: 32,
    });

    expect(result.blocks.map((block) => block.position)).toEqual([{ x: 46, y: 64, z: 46 }]);
    expect(result.truncated).toBe(false);
    expect(bot.findBlocks).toHaveBeenCalledExactlyOnceWith({
      matching: [61],
      maxDistance: 66,
      count: 33,
    });
  });

  it("retains a block exactly on the requested integer-origin boundary", async () => {
    const bot = new FakeBot();
    emulateFloorOriginBlockSearch(bot, [{ x: 16, y: 64, z: 0 }]);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.findBlock("furnace", 16)).resolves.toEqual({ x: 16, y: 64, z: 0 });
  });

  it("rejects unknown exact blocks and unsupported search tags", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.findBlocks({ names: ["unknown_block"], maxDistance: 16, maxResults: 8 }),
    ).rejects.toThrow("unknown block");
    await expect(
      adapter.findBlocks({
        tag: "valuable_ore" as "bed",
        maxDistance: 16,
        maxResults: 8,
      }),
    ).rejects.toThrow("unsupported block search tag");
  });

  it("matches only mature wheat for the mature crop search tag", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.findBlocks({ tag: "mature_wheat", maxDistance: 16, maxResults: 8 });
    const matching = (
      bot.findBlocks.mock.calls[0]?.[0] as { matching: (block: unknown) => boolean }
    ).matching;

    expect(matching({ name: "wheat", getProperties: () => ({ age: 7 }) })).toBe(true);
    expect(matching({ name: "wheat", getProperties: () => ({ age: "7" }) })).toBe(true);
    expect(matching({ name: "wheat", getProperties: () => ({ age: 6 }) })).toBe(false);
    expect(matching({ name: "wheat", getProperties: () => ({ age: "6" }) })).toBe(false);
    expect(matching({ name: "carrots", getProperties: () => ({ age: 7 }) })).toBe(false);
  });

  it("consumes only registered inventory food and returns health and hunger changes", async () => {
    const bot = new FakeBot();
    const bread = { name: "bread", count: 1, type: 297 };
    bot.inventoryItems = [bread];
    bot.health = 18;
    bot.food = 12;
    bot.consume.mockImplementation(async () => {
      bot.food = 17;
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.consumeItem("bread", new AbortController().signal)).resolves.toEqual({
      healthBefore: 18,
      healthAfter: 18,
      foodBefore: 12,
      foodAfter: 17,
    });
    expect(bot.equip).toHaveBeenCalledWith(bread, "hand");
    expect(bot.consume).toHaveBeenCalledOnce();
  });

  describe("autonomous meal confirmation", () => {
    async function setupMeal() {
      vi.useFakeTimers();
      const bot = new FakeBot();
      const bread = {
        name: "bread",
        type: 297,
        count: 2,
        metadata: 0,
        nbt: null,
        components: [],
        removedComponents: [],
        componentMap: new Map(),
      };
      bot.inventoryItems = [bread];
      bot.heldItem = bread;
      bot.food = 8;
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      return { bot, bread, adapter };
    }

    async function start() {
      const { adapter, bot, bread } = await setupMeal();
      const controller = new AbortController();
      const result = adapter.consumeItem("bread", controller.signal, true).catch((e: Error) => e);
      await settleMicrotasks();
      expect(bot.consume).toHaveBeenCalledOnce();
      return { adapter, bot, bread, controller, result };
    }

    it.each(["bread", "cooked_cod", "customized", "unchanged"])(
      "rechecks the spare meal after equipping when the reserve is %s",
      async (reserve) => {
        const { adapter, bot, bread } = await setupMeal();
        const cod = { ...bread, name: "cooked_cod", type: 350, count: 1 };
        if (reserve !== "bread") {
          bread.count = 1;
          bot.inventoryItems.push(cod);
        }
        bot.equip.mockImplementation(async () => {
          if (reserve === "bread") bread.count = 1;
          if (reserve === "cooked_cod") bot.inventoryItems = [bread];
          if (reserve === "customized") Object.assign(cod, { customName: "Gift" });
        });
        bot.consume.mockImplementation(async () => {
          bread.count--;
          if (bread.count === 0)
            bot.inventoryItems = bot.inventoryItems.filter((item) => item !== bread);
          bot.food = 13;
        });
        const result = adapter.consumeItem("bread", new AbortController().signal, true);

        if (reserve === "unchanged") {
          await expect(result).resolves.toMatchObject({ foodAfter: 13 });
          expect(bot.consume).toHaveBeenCalledOnce();
          expect(cod.count).toBe(1);
        } else {
          await expect(result).rejects.toThrow("SURVIVAL_STACK_CHANGED");
          expect(bot.consume).not.toHaveBeenCalled();
          expect(bread.count).toBe(1);
        }
        expect(bot.equip).toHaveBeenCalledOnce();
      },
    );

    it.each(["food", "inventory"])("waits for both receipts when %s is first", async (first) => {
      const { bot, bread, result } = await start();
      if (first === "food") bot.food = 13;
      else bread.count = 1;
      await vi.advanceTimersByTimeAsync(200);
      expect(await Promise.race([result, Promise.resolve("pending")])).toBe("pending");
      bread.count = 1;
      bot.food = 13;
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toMatchObject({ foodBefore: 8, foodAfter: 13 });
      expect(bot.consume).toHaveBeenCalledOnce();
    });

    it("allows the full eating animation when equipping prematurely resolves consume", async () => {
      const { bot, bread, result } = await start();
      await vi.advanceTimersByTimeAsync(1_600);
      expect(await Promise.race([result, Promise.resolve("pending")])).toBe("pending");
      bot.food = 13;
      bread.count = 1;
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toMatchObject({ foodBefore: 8, foodAfter: 13 });
      expect(bot.consume).toHaveBeenCalledOnce();
    });

    it.each(["both", "food", "inventory"])("fails closed with %s missing", async (missing) => {
      const { bot, bread, result } = await start();
      if (missing === "food") bread.count = 1;
      if (missing === "inventory") bot.food = 13;
      await vi.advanceTimersByTimeAsync(2_500);
      expect(await result).toEqual(new Error("SURVIVAL_MEAL_UNVERIFIED"));
      expect(bot.consume).toHaveBeenCalledOnce();
    });

    it.each(["abort", "disconnect"])("ignores late updates after %s", async (reason) => {
      const { adapter, bot, bread, controller, result } = await start();
      bot.food = 13;
      await vi.advanceTimersByTimeAsync(100);
      if (reason === "abort") controller.abort();
      else await adapter.disconnect();
      bread.count = 1;
      await settleMicrotasks();
      expect(await Promise.race([result, Promise.resolve("pending")])).toMatchObject({
        name: "AbortError",
      });
      await vi.advanceTimersByTimeAsync(2_600);
      expect(bot.consume).toHaveBeenCalledOnce();
      expect(bot.deactivateItem).toHaveBeenCalledOnce();
    });
  });

  it("refuses non-food items before equipping or consuming them", async () => {
    const bot = new FakeBot();
    bot.inventoryItems = [{ name: "stick", count: 2, type: 2 }];
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.consumeItem("stick", new AbortController().signal)).rejects.toThrow(
      "item is not edible",
    );
    expect(bot.equip).not.toHaveBeenCalled();
    expect(bot.consume).not.toHaveBeenCalled();
  });

  it("sleeps only in an unoccupied reachable bed at night", async () => {
    const bot = new FakeBot();
    const position = { x: 2, y: 64, z: 2 };
    const bed = { name: "white_bed", position, getProperties: () => ({ occupied: false }) };
    bot.time.timeOfDay = 13_000;
    bot.blockAt.mockReturnValue(bed);
    bot.isABed.mockReturnValue(true);
    bot.sleep.mockImplementation(async () => {
      bot.isSleeping = true;
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("registry_data", bedDimensionRegistry());
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.sleepInBed(position, new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(bot.canDigBlock).toHaveBeenCalledWith(bed);
    expect(bot.sleep).toHaveBeenCalledWith(bed);
  });

  it.each([
    "the_nether",
    "minecraft:the_nether",
    "the_end",
    "minecraft:the_end",
    "custom:dimension",
    undefined,
    null,
    { name: "overworld" },
  ])("refuses unsafe or unknown bed dimension %j before physical sleep", async (dimension) => {
    const bot = new FakeBot();
    const position = { x: 2, y: 64, z: 2 };
    bot.game.dimension = dimension;
    bot.time.timeOfDay = 13_000;
    bot.blockAt.mockReturnValue({
      name: "white_bed",
      position,
      getProperties: () => ({ occupied: false }),
    });
    bot.isABed.mockReturnValue(true);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.sleepInBed(position, new AbortController().signal)).rejects.toThrow(
      "sleeping is unsafe in this dimension",
    );
    expect(bot.sleep).not.toHaveBeenCalled();
    expect(bot.activateBlock).not.toHaveBeenCalled();
    expect(bot.listenerCount("sleep")).toBe(0);
    expect(adapter.cancelSleep()).toBeUndefined();
  });

  it("allows bed sleep in the namespaced vanilla overworld dimension", async () => {
    const bot = new FakeBot();
    const position = { x: 2, y: 64, z: 2 };
    bot.game.dimension = "minecraft:overworld";
    bot.time.timeOfDay = 13_000;
    const bed = { name: "white_bed", position, getProperties: () => ({ occupied: false }) };
    bot.blockAt.mockReturnValue(bed);
    bot.isABed.mockReturnValue(true);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("registry_data", bedDimensionRegistry());
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.sleepInBed(position, new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(bot.sleep).toHaveBeenCalledExactlyOnceWith(bed);
  });

  it("rechecks the bed dimension at the asynchronous physical sleep dispatch", async () => {
    const bot = new FakeBot();
    const position = { x: 2, y: 64, z: 2 };
    bot.time.timeOfDay = 13_000;
    bot.blockAt.mockReturnValue({
      name: "white_bed",
      position,
      getProperties: () => ({ occupied: false }),
    });
    bot.isABed.mockReturnValue(true);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("registry_data", bedDimensionRegistry());
    bot.emit("spawn");
    await connecting;

    const sleeping = adapter.sleepInBed(position, new AbortController().signal);
    bot.game.dimension = "the_nether";
    await expect(sleeping).rejects.toThrow("sleeping is unsafe in this dimension");
    expect(bot.sleep).not.toHaveBeenCalled();
    expect(bot.activateBlock).not.toHaveBeenCalled();
    expect(bot.listenerCount("sleep")).toBe(0);
    expect(bot.listenerCount("wake")).toBe(0);
    expect(adapter.cancelSleep()).toBeUndefined();
  });

  it.each([
    { label: "not observed", packet: undefined },
    { label: "bed works disabled", packet: bedDimensionRegistry({ type: "byte", value: 0 }) },
    { label: "missing bed works", packet: bedDimensionRegistry(null) },
    { label: "wrong NBT type", packet: bedDimensionRegistry({ type: "string", value: "1" }) },
    { label: "wrong byte value", packet: bedDimensionRegistry({ type: "byte", value: 2 }) },
    { label: "missing overworld", packet: { id: "minecraft:dimension_type", entries: [] } },
    {
      label: "duplicate overworld",
      packet: {
        id: "minecraft:dimension_type",
        entries: [
          ...bedDimensionRegistry().entries,
          ...bedDimensionRegistry({ type: "byte", value: 0 }).entries,
        ],
      },
    },
    {
      label: "unrelated registry",
      packet: { ...bedDimensionRegistry(), id: "minecraft:worldgen/biome" },
    },
  ])("requires trusted bed capability, not the overworld name: $label", async ({ packet }) => {
    const bot = new FakeBot();
    const position = { x: 2, y: 64, z: 2 };
    bot.time.timeOfDay = 13_000;
    bot.blockAt.mockReturnValue({
      name: "white_bed",
      position,
      getProperties: () => ({ occupied: false }),
    });
    bot.isABed.mockReturnValue(true);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    if (packet !== undefined) bot._client.emit("registry_data", packet);
    bot.emit("spawn");
    await connecting;

    await expect(adapter.sleepInBed(position, new AbortController().signal)).rejects.toThrow(
      "sleeping is unsafe in this dimension",
    );
    expect(bot.sleep).not.toHaveBeenCalled();
    expect(adapter.cancelSleep()).toBeUndefined();
    await adapter.disconnect();
  });

  it("cancels pre-dispatch sleep when the trusted bed capability is revoked", async () => {
    const bot = new FakeBot();
    const position = { x: 2, y: 64, z: 2 };
    bot.time.timeOfDay = 13_000;
    bot.blockAt.mockReturnValue({
      name: "white_bed",
      position,
      getProperties: () => ({ occupied: false }),
    });
    bot.isABed.mockReturnValue(true);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("registry_data", bedDimensionRegistry());
    bot.emit("spawn");
    await connecting;

    const sleeping = adapter.sleepInBed(position, new AbortController().signal);
    bot._client.emit("registry_data", bedDimensionRegistry({ type: "byte", value: 0 }));
    await expect(sleeping).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.sleep).not.toHaveBeenCalled();
    expect(bot.end).not.toHaveBeenCalled();
    expect(bot.listenerCount("sleep")).toBe(0);
    expect(bot.listenerCount("wake")).toBe(0);
    expect(adapter.cancelSleep()).toBeUndefined();
    await adapter.disconnect();
  });

  it("fences a started SDK sleep before its delayed bed click when capability is revoked", async () => {
    const bot = new FakeBot();
    const position = { x: 2, y: 64, z: 2 };
    const lookAtFinished = deferred<void>();
    const acceptedBedClicks: string[] = [];
    let transportClosed = false;
    bot.end.mockImplementation(() => {
      transportClosed = true;
    });
    bot.time.timeOfDay = 13_000;
    bot.blockAt.mockReturnValue({
      name: "white_bed",
      position,
      getProperties: () => ({ occupied: false }),
    });
    bot.isABed.mockReturnValue(true);
    // Mineflayer activateBlock awaits lookAt before writing block_place.
    bot.sleep.mockImplementation(async () => {
      await lookAtFinished.promise;
      if (!transportClosed) acceptedBedClicks.push("block_place");
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("registry_data", bedDimensionRegistry());
    bot.emit("spawn");
    await connecting;

    const sleeping = adapter.sleepInBed(position, new AbortController().signal);
    const result = sleeping.catch((error: unknown) => error);
    await flush();
    expect(bot.sleep).toHaveBeenCalledOnce();
    bot._client.emit("registry_data", bedDimensionRegistry({ type: "byte", value: 0 }));
    lookAtFinished.resolve();
    await flush();

    expect(acceptedBedClicks).toEqual([]);
    expect(await result).toMatchObject({ name: "AbortError" });
    expect(transportClosed).toBe(true);
    expect(bot.listenerCount("sleep")).toBe(0);
    expect(bot.listenerCount("wake")).toBe(0);
    expect(adapter.cancelSleep()).toBeUndefined();
    await expect(adapter.jump(new AbortController().signal)).rejects.toThrow("not connected");
    expect(bot.waitForTicks).not.toHaveBeenCalled();
    await adapter.disconnect();
  });

  it("refuses occupied beds and daytime sleep before calling Mineflayer sleep", async () => {
    const bot = new FakeBot();
    const position = { x: 2, y: 64, z: 2 };
    bot.blockAt.mockReturnValue({
      name: "white_bed",
      position,
      getProperties: () => ({ occupied: true }),
    });
    bot.isABed.mockReturnValue(true);
    bot.time.timeOfDay = 13_000;
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("registry_data", bedDimensionRegistry());
    bot.emit("spawn");
    await connecting;

    await expect(adapter.sleepInBed(position, new AbortController().signal)).rejects.toThrow(
      "bed is occupied",
    );
    bot.blockAt.mockReturnValue({
      name: "white_bed",
      position,
      getProperties: () => ({ occupied: false }),
    });
    bot.time.timeOfDay = 1_000;
    await expect(adapter.sleepInBed(position, new AbortController().signal)).rejects.toThrow(
      "sleeping is not allowed now",
    );
    expect(bot.sleep).not.toHaveBeenCalled();
  });

  it("wakes a sleeping bot when the sleep action is aborted", async () => {
    const bot = new FakeBot();
    const position = { x: 2, y: 64, z: 2 };
    const pendingSleep = deferred<void>();
    bot.time.timeOfDay = 13_000;
    bot.blockAt.mockReturnValue({
      name: "white_bed",
      position,
      getProperties: () => ({ occupied: false }),
    });
    bot.isABed.mockReturnValue(true);
    bot.sleep.mockReturnValue(pendingSleep.promise);
    bot.wake.mockImplementation(async () => {
      bot.isSleeping = false;
      bot.emit("wake");
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("registry_data", bedDimensionRegistry());
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    let rejection: unknown;
    const sleeping = adapter.sleepInBed(position, controller.signal).catch((error: unknown) => {
      rejection = error;
    });
    await flush();
    bot.isSleeping = true;
    bot.emit("sleep");

    controller.abort();

    await sleeping;
    expect(rejection).toMatchObject({ name: "AbortError" });
    expect(bot.wake).toHaveBeenCalledOnce();
    pendingSleep.resolve();
    await flush();
  });

  describe("sleep cancellation acknowledgement", () => {
    async function fixture() {
      vi.useFakeTimers();
      const bot = new FakeBot();
      const position = { x: 2, y: 64, z: 2 };
      const requestedSleep = deferred<void>();
      bot.time.timeOfDay = 13_000;
      bot.blockAt.mockReturnValue({
        name: "white_bed",
        position,
        getProperties: () => ({ occupied: false }),
      });
      bot.isABed.mockReturnValue(true);
      bot.sleep.mockReturnValue(requestedSleep.promise);
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot._client.emit("registry_data", bedDimensionRegistry());
      bot._client.emit("login", { worldState: { name: "minecraft:overworld" } });
      bot.emit("spawn");
      await connecting;
      const controller = new AbortController();
      const listenersBefore = {
        sleep: bot.listenerCount("sleep"),
        wake: bot.listenerCount("wake"),
      };
      const sleepAck = () => {
        bot.isSleeping = true;
        bot.emit("sleep");
        requestedSleep.resolve();
      };
      const wakeAck = () => {
        bot.isSleeping = false;
        bot.emit("wake");
      };
      return {
        bot,
        position,
        requestedSleep,
        adapter,
        controller,
        sleepAck,
        wakeAck,
        listenersBefore,
      };
    }

    function outcome(promise: Promise<void>) {
      const state = { result: "pending", error: undefined as unknown };
      void promise.then(
        () => {
          state.result = "completed";
        },
        (error: unknown) => {
          state.result = "rejected";
          state.error = error;
        },
      );
      return state;
    }

    it("fences retained completed sleep when the current registry disables beds", async () => {
      const f = await fixture();
      const sleeping = f.adapter.sleepInBed(f.position, f.controller.signal);
      await flush();
      f.sleepAck();
      await sleeping;

      f.bot._client.emit("registry_data", bedDimensionRegistry({ type: "byte", value: 0 }));
      await flush();

      expect(f.bot.end).toHaveBeenCalledOnce();
      expect(f.bot.wake).not.toHaveBeenCalled();
      expect(f.adapter.cancelSleep()).toBeUndefined();
      await expect(f.adapter.jump(new AbortController().signal)).rejects.toThrow("not connected");
      expect(f.bot.waitForTicks).not.toHaveBeenCalled();
      await f.adapter.disconnect();
    });

    it("keeps the bot awake when sleep completes after cancellation", async () => {
      const f = await fixture();
      const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
      const state = outcome(operation);
      await flush();
      f.controller.abort();
      await flush();
      f.sleepAck();
      await flush();
      expect(state.result).toBe("pending");
      expect(f.bot.wake).toHaveBeenCalledOnce();
      expect(f.bot.isSleeping).toBe(true);
      f.wakeAck();
      await expect(operation).rejects.toMatchObject({ name: "AbortError" });
      expect(f.bot.isSleeping).toBe(false);
      expect(f.bot.end).not.toHaveBeenCalled();
      expect(f.bot.listenerCount("sleep")).toBe(f.listenersBefore.sleep);
      expect(f.bot.listenerCount("wake")).toBe(f.listenersBefore.wake);
      await f.adapter.disconnect();
    });

    it("holds the ActionExecutor gate until cancellation receives wake acknowledgement", async () => {
      const f = await fixture();
      const executor = new ActionExecutor(
        f.adapter,
        {
          evaluate: () => ({ kind: "allow" }),
          evaluatePermanent: () => ({ kind: "allow" }),
        },
        new ConfirmationStore(),
        () => "TestOwner",
      );
      const context = { spawn: { x: 0, y: 64, z: 0 }, owner: { x: 0, y: 64, z: 0 } };
      const active = executor.execute({ kind: "sleep_in_bed", position: f.position }, context);
      await flush();
      await flush();
      expect(f.bot.sleep).toHaveBeenCalledOnce();
      executor.stopAll();
      const next = executor.execute({ kind: "jump" }, context);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.bot.waitForTicks).not.toHaveBeenCalled();
      f.sleepAck();
      await flush();
      await flush();
      expect(f.bot.waitForTicks).not.toHaveBeenCalled();
      f.wakeAck();
      await expect(active).resolves.toEqual({ status: "cancelled" });
      await expect(next).resolves.toEqual({ status: "completed" });
      expect(f.bot.isSleeping).toBe(false);
      await f.adapter.disconnect();
    });

    it("wakes a completed sleep on owner stop while holding the next action behind wake acknowledgement", async () => {
      const f = await fixture();
      const executor = new ActionExecutor(
        f.adapter,
        {
          evaluate: () => ({ kind: "allow" }),
          evaluatePermanent: () => ({ kind: "allow" }),
        },
        new ConfirmationStore(),
        () => "TestOwner",
      );
      const context = { spawn: { x: 0, y: 64, z: 0 }, owner: { x: 0, y: 64, z: 0 } };
      const sleeping = executor.execute({ kind: "sleep_in_bed", position: f.position }, context);
      await flush();
      await flush();
      f.sleepAck();
      await expect(sleeping).resolves.toEqual({ status: "completed" });
      expect(f.bot.isSleeping).toBe(true);
      executor.stopAll({ preserveTask: true });
      executor.stopAll({ preserveTask: true });
      const next = executor.execute({ kind: "jump" }, context);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.bot.wake).toHaveBeenCalledOnce();
      expect(f.bot.waitForTicks).not.toHaveBeenCalled();
      expect(executor.isBusy()).toBe(true);
      f.wakeAck();
      await expect(next).resolves.toEqual({ status: "completed" });
      expect(f.bot.isSleeping).toBe(false);
      await f.adapter.disconnect();
    });

    it("retains completed sleep cancellation until natural waking cleans its listeners", async () => {
      const f = await fixture();
      const sleeping = f.adapter.sleepInBed(f.position, f.controller.signal);
      await flush();
      f.sleepAck();
      await sleeping;
      expect(f.bot.listenerCount("wake")).toBe(f.listenersBefore.wake + 1);
      f.wakeAck();
      expect(f.bot.listenerCount("wake")).toBe(f.listenersBefore.wake);
      expect(f.bot.listenerCount("sleep")).toBe(f.listenersBefore.sleep);
      f.controller.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(f.bot.wake).not.toHaveBeenCalled();
      expect(f.bot.end).not.toHaveBeenCalled();
      await f.adapter.disconnect();
    });

    it("reserves the sleep cleanup gate before a cancelled-result listener enqueues new work", async () => {
      const f = await fixture();
      const executor = new ActionExecutor(
        f.adapter,
        {
          evaluate: () => ({ kind: "allow" }),
          evaluatePermanent: () => ({ kind: "allow" }),
        },
        new ConfirmationStore(),
        () => "TestOwner",
      );
      const context = { spawn: { x: 0, y: 64, z: 0 }, owner: { x: 0, y: 64, z: 0 } };
      const sleeping = executor.execute({ kind: "sleep_in_bed", position: f.position }, context);
      await flush();
      await flush();
      f.sleepAck();
      await sleeping;
      const queued = executor.execute({ kind: "wait", milliseconds: 10 }, context);
      let subsequent: Promise<unknown> | undefined;
      executor.onResult((result) => {
        if (result.status === "cancelled" && subsequent === undefined) {
          subsequent = executor.execute({ kind: "jump" }, context);
        }
      });
      executor.stopAll();
      await expect(queued).resolves.toEqual({ status: "cancelled" });
      await vi.advanceTimersByTimeAsync(0);
      expect(subsequent).toBeDefined();
      expect(f.bot.waitForTicks).not.toHaveBeenCalled();
      expect(f.bot.wake).toHaveBeenCalledOnce();
      f.wakeAck();
      await expect(subsequent).resolves.toEqual({ status: "completed" });
      await f.adapter.disconnect();
    });

    it("never wakes a completed sleep in a changed world", async () => {
      const f = await fixture();
      const sleeping = f.adapter.sleepInBed(f.position, f.controller.signal);
      await flush();
      f.sleepAck();
      await sleeping;
      f.bot._client.emit("respawn", {});
      await flush();
      expect(f.bot.end).toHaveBeenCalledOnce();
      expect(f.bot.wake).not.toHaveBeenCalled();
      f.wakeAck();
      await f.adapter.disconnect();
    });

    it("does not start sleep when aborted before the operation microtask", async () => {
      const f = await fixture();
      const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
      const state = outcome(operation);
      f.controller.abort();
      await expect(operation).rejects.toMatchObject({ name: "AbortError" });
      expect(state.error).toMatchObject({ name: "AbortError" });
      expect(f.bot.sleep).not.toHaveBeenCalled();
      expect(f.bot.wake).not.toHaveBeenCalled();
      expect(f.bot.end).not.toHaveBeenCalled();
      await f.adapter.disconnect();
    });

    it.each(["sleep", "wake", "wake-call"] as const)(
      "fences an unacknowledged %s at the original cancellation deadline",
      async (stage) => {
        const f = await fixture();
        if (stage === "wake-call") f.bot.wake.mockReturnValue(new Promise<void>(() => undefined));
        const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
        const state = outcome(operation);
        await flush();
        f.controller.abort();
        await vi.advanceTimersByTimeAsync(800);
        if (stage !== "sleep") f.sleepAck();
        await vi.advanceTimersByTimeAsync(199);
        expect(state.result).toBe("pending");
        expect(f.bot.end).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await expect(operation).rejects.toMatchObject({ name: "AbortError" });
        expect(f.bot.end).toHaveBeenCalledOnce();
        const wakeCalls = f.bot.wake.mock.calls.length;
        f.sleepAck();
        f.wakeAck();
        f.requestedSleep.reject(new Error("late rejection"));
        await flush();
        expect(f.bot.wake).toHaveBeenCalledTimes(wakeCalls);
        expect(f.bot.listenerCount("sleep")).toBe(f.listenersBefore.sleep);
        expect(f.bot.listenerCount("wake")).toBe(f.listenersBefore.wake);
        await f.adapter.disconnect();
      },
    );

    it.each(["throw", "reject", "ack-then-reject"] as const)(
      "fences a %s wake cleanup failure instead of releasing a healthy gate",
      async (failure) => {
        const f = await fixture();
        f.bot.wake.mockImplementation(() => {
          if (failure === "ack-then-reject") f.wakeAck();
          if (failure === "throw") throw new Error("wake write failed");
          return Promise.reject(new Error("wake write failed"));
        });
        const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
        outcome(operation);
        await flush();
        f.controller.abort();
        f.sleepAck();
        await expect(operation).rejects.toMatchObject({ name: "AbortError" });
        expect(f.bot.end).toHaveBeenCalledOnce();
        await f.adapter.disconnect();
      },
    );

    it("accepts synchronous wake acknowledgement only after the wake call succeeds", async () => {
      const f = await fixture();
      const write = deferred<void>();
      f.bot.wake.mockImplementation(() => {
        f.wakeAck();
        return write.promise;
      });
      const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
      const state = outcome(operation);
      await flush();
      f.controller.abort();
      f.sleepAck();
      await flush();
      expect(f.bot.wake).toHaveBeenCalledOnce();
      expect(f.bot.isSleeping).toBe(false);
      expect(state.result).toBe("pending");
      write.resolve();
      await expect(operation).rejects.toMatchObject({ name: "AbortError" });
      expect(f.bot.end).not.toHaveBeenCalled();
      await f.adapter.disconnect();
    });

    it("does not trust a wake event while the bot still reports sleeping", async () => {
      const f = await fixture();
      const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
      const state = outcome(operation);
      await flush();
      f.controller.abort();
      f.sleepAck();
      await flush();
      f.bot.emit("wake");
      await flush();
      expect(state.result).toBe("pending");
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(operation).rejects.toMatchObject({ name: "AbortError" });
      expect(f.bot.end).toHaveBeenCalledOnce();
      await f.adapter.disconnect();
    });

    it("fences a sleep rejection during cancellation even when currently awake", async () => {
      const f = await fixture();
      const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
      outcome(operation);
      await flush();
      f.controller.abort();
      f.requestedSleep.reject(new Error("bot is not sleeping"));
      await expect(operation).rejects.toMatchObject({ name: "AbortError" });
      expect(f.bot.end).toHaveBeenCalledOnce();
      expect(f.bot.wake).not.toHaveBeenCalled();
      await f.adapter.disconnect();
    });

    it.each(["sleep", "wake"] as const)(
      "invalidates %s cancellation before a same-bot world-change listener can run",
      async (stage) => {
        const f = await fixture();
        const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
        outcome(operation);
        await flush();
        f.controller.abort();
        if (stage === "wake") {
          f.sleepAck();
          await flush();
        }
        const wakeCalls = f.bot.wake.mock.calls.length;
        f.adapter.onEvent((event) => {
          if (event.kind === "world_changed") f.sleepAck();
        });
        f.bot._client.emit("respawn", { worldState: { name: "custom:mirror_world" } });
        await expect(operation).rejects.toMatchObject({ name: "AbortError" });
        expect(f.bot.end).toHaveBeenCalledOnce();
        expect(f.bot.wake).toHaveBeenCalledTimes(wakeCalls);
        await f.adapter.disconnect();
      },
    );

    it("never sends late wake or fences a replacement connection", async () => {
      const f = await fixture();
      const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
      outcome(operation);
      await flush();
      f.controller.abort();
      f.bot.emit("end", "server closed");
      await expect(operation).rejects.toMatchObject({ name: "AbortError" });
      const replacement = new FakeBot();
      createBot.mockReturnValue(replacement);
      await vi.advanceTimersByTimeAsync(1_000);
      replacement.emit("spawn");
      await flush();
      expect(createBot).toHaveBeenCalledTimes(2);
      f.sleepAck();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(f.bot.wake).not.toHaveBeenCalled();
      expect(replacement.wake).not.toHaveBeenCalled();
      expect(replacement.end).not.toHaveBeenCalled();
      await f.adapter.disconnect();
    });

    it("preserves transport-fence failure when every sleep cancellation fallback throws", async () => {
      const f = await fixture();
      for (const stop of [
        f.bot.end,
        f.bot._client.end,
        f.bot._client.socket.end,
        f.bot._client.socket.destroy,
      ]) {
        stop.mockImplementation(() => {
          throw new Error("transport unavailable");
        });
      }
      const operation = f.adapter.sleepInBed(f.position, f.controller.signal);
      outcome(operation);
      await flush();
      f.controller.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(operation).rejects.toMatchObject({ name: "MineflayerTransportFenceError" });
      await expect(f.adapter.jump(new AbortController().signal)).rejects.toThrow("not connected");
    });

    it.each(["active", "completed"] as const)(
      "reports a %s sleep fence failure once when outage synchronously reenters stopAll",
      async (stage) => {
        const f = await fixture();
        for (const stop of [
          f.bot.end,
          f.bot._client.end,
          f.bot._client.socket.end,
          f.bot._client.socket.destroy,
        ]) {
          stop.mockImplementation(() => {
            throw new Error("transport unavailable");
          });
        }
        f.bot.wake.mockImplementation(() => {
          throw new Error("wake write failed");
        });
        const executor = new ActionExecutor(
          f.adapter,
          {
            evaluate: () => ({ kind: "allow" }),
            evaluatePermanent: () => ({ kind: "allow" }),
          },
          new ConfirmationStore(),
          () => "TestOwner",
        );
        const results: unknown[] = [];
        executor.onResult((result) => results.push(result));
        f.adapter.onEvent((event) => {
          if (event.kind === "disconnected") executor.stopAll();
        });
        const context = { spawn: { x: 0, y: 64, z: 0 }, owner: { x: 0, y: 64, z: 0 } };
        const sleeping = executor.execute({ kind: "sleep_in_bed", position: f.position }, context);
        await flush();
        await flush();
        f.sleepAck();
        if (stage === "completed") await expect(sleeping).resolves.toEqual({ status: "completed" });
        executor.stopAll();
        if (stage === "active") await expect(sleeping).resolves.toMatchObject({ status: "failed" });
        await vi.advanceTimersByTimeAsync(0);
        expect(
          results.filter((result) => (result as { status: string }).status === "failed"),
        ).toEqual([
          expect.objectContaining({
            reason: expect.stringContaining("physical transport fence failed"),
          }),
        ]);
        expect(executor.isBusy()).toBe(false);
        await expect(executor.execute({ kind: "jump" }, context)).resolves.toMatchObject({
          status: "failed",
        });
        expect(f.bot.waitForTicks).not.toHaveBeenCalled();
      },
    );
  });

  it("treats waking while already awake as an idempotent success", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.wakeUp(new AbortController().signal)).resolves.toBeUndefined();
    expect(bot.wake).not.toHaveBeenCalled();
    bot.isSleeping = true;
    await expect(adapter.wakeUp(new AbortController().signal)).resolves.toBeUndefined();
    expect(bot.wake).toHaveBeenCalledOnce();
  });

  it("fails every living and observation method closed while disconnected", async () => {
    const adapter = createOwnedAdapter(config());
    const position = { x: 1, y: 64, z: 2 };
    const signal = new AbortController().signal;
    const attempts = [
      () => adapter.inspectBlock(position),
      () => adapter.findBlocks({ names: ["stone"], maxDistance: 16, maxResults: 8 }),
      () => adapter.furnaceSnapshot(position),
      () => adapter.fish(signal),
      () => adapter.consumeItem("bread", signal),
      () => adapter.sleepInBed(position, signal),
      () => adapter.wakeUp(signal),
      () => adapter.tillSoil(position, signal),
      () => adapter.plantCrop(position, "wheat_seeds", signal),
      () => adapter.harvestCrop(position, "wheat", signal),
    ];

    for (const attempt of attempts) await expect(attempt()).rejects.toThrow("not connected");
  });

  it("keeps third-party parser diagnostics off the desktop protocol stream", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const events: string[] = [];
    adapter.onEvent((event) => events.push(event.kind));

    const connecting = adapter.connect();
    await vi.waitFor(() => expect(createBot).toHaveBeenCalledOnce());
    bot.emit("playerJoined", { username: "TestOwner" });
    bot.emit("chat", "TestOwner", "hello");
    bot.emit("spawn");
    await connecting;
    bot.emit("playerLeft", { username: "TestOwner" });
    const secondConnect = adapter.connect();

    expect(createBot).toHaveBeenCalledWith({
      host: "127.0.0.1",
      port: 25565,
      username: "WhiteLily",
      auth: "offline",
      hideErrors: true,
      logErrors: false,
      fakeHost: "127.0.0.1\0WL1\0adapter-proof-1",
    });
    expect(createBridgeProofIssuer).toHaveBeenCalledWith({ dataRoot: "C:\\WhiteLilyData" });
    expect(issueProof).toHaveBeenCalledWith(25565);
    expect(bot.loadPlugin).toHaveBeenCalledWith(pathfinder);
    expect(events).toEqual(["owner_online", "chat", "connected", "owner_offline"]);
    expect(createBot).toHaveBeenCalledTimes(1);
    await expect(secondConnect).resolves.toBeUndefined();
  });

  it("forwards one stable terminal Bridge event after post-connect automatic rejections", async () => {
    vi.useFakeTimers();
    const bots: FakeBot[] = [];
    createBot.mockImplementation(() => {
      const bot = new FakeBot();
      bots.push(bot);
      return bot;
    });
    const adapter = createOwnedAdapter(config());
    const events: unknown[] = [];
    adapter.onEvent((event) => events.push(event));
    const connecting = adapter.connect();
    await flush();
    bots[0]?.emit("spawn");
    await connecting;

    bots[0]?.emit("end", "private connected end");
    await flush();
    for (let rejectionIndex = 0; rejectionIndex < 5; rejectionIndex += 1) {
      await vi.advanceTimersToNextTimerAsync();
      await flush();
      bots.at(-1)?.emit("kicked", `private rejection ${rejectionIndex}`, false);
      await flush();
    }

    expect(createBot).toHaveBeenCalledTimes(6);
    expect(events).toContainEqual({
      kind: "bridge_failed",
      code: "MINECRAFT_BRIDGE_REJECTED",
    });
    expect(JSON.stringify(events)).not.toContain("private rejection");
    await adapter.disconnect().catch(() => undefined);
  });

  it("projects reconnect exhaustion as one exact terminal event without private outage details", async () => {
    vi.useFakeTimers();
    const bots: FakeBot[] = [];
    createBot.mockImplementation(() => {
      const bot = new FakeBot();
      bots.push(bot);
      return bot;
    });
    const adapter = createOwnedAdapter(config());
    const events: unknown[] = [];
    adapter.onEvent((event) => events.push(event));
    const connecting = adapter.connect();
    await flush();
    bots[0]?.emit("spawn");
    await connecting;

    bots[0]?.emit("end", "private connected end");
    await flush();
    for (let retryIndex = 0; retryIndex < 5; retryIndex += 1) {
      await vi.advanceTimersToNextTimerAsync();
      await flush();
      bots.at(-1)?.emit("end", `private retry outage ${retryIndex}`);
      await flush();
    }
    bots.at(-1)?.emit("end", "private late callback");
    await flush();

    expect(
      events.filter((event) => (event as { kind?: string }).kind === "connection_failed"),
    ).toEqual([{ kind: "connection_failed", code: "MINECRAFT_RECONNECT_EXHAUSTED" }]);
    expect(JSON.stringify(events)).not.toContain("private");
    await adapter.disconnect().catch(() => undefined);
  });

  it("maps issuer preparation failure without creating a bot or exposing issuer details", async () => {
    const secret =
      "nonce-secret C:\\Users\\Owner\\WhiteLily\\bridge\\requests\\private.json 127.0.0.1:25565";
    issueProof.mockRejectedValueOnce(new Error(secret));
    const adapter = createOwnedAdapter(config());

    const rejection = await adapter.connect().catch((error: unknown) => error);

    expect(rejection).toMatchObject({ code: "MINECRAFT_BRIDGE_REQUIRED" });
    expect(String(rejection)).not.toContain(secret);
    expect(createBot).not.toHaveBeenCalled();
    await adapter.disconnect();
    expect(closeIssuer).toHaveBeenCalledOnce();
  });

  it("drains pending preparation and proof close before shutting down the issuer", async () => {
    const issueGate = deferred<{
      fakeHost: string;
      close: ReturnType<typeof vi.fn>;
    }>();
    const closeGate = deferred();
    const proof = {
      fakeHost: "127.0.0.1\0WL1\0adapter-disconnect-drain",
      close: vi.fn(() => closeGate.promise),
    };
    issueProof.mockReturnValueOnce(issueGate.promise);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect().catch((error: unknown) => error);

    let disconnectSettled = false;
    const disconnecting = adapter.disconnect().finally(() => {
      disconnectSettled = true;
    });
    await flush();
    expect(disconnectSettled).toBe(false);
    expect(closeIssuer).not.toHaveBeenCalled();

    issueGate.resolve(proof);
    await flush();
    expect(proof.close).toHaveBeenCalledOnce();
    expect(disconnectSettled).toBe(false);
    expect(closeIssuer).not.toHaveBeenCalled();

    closeGate.resolve();
    await disconnecting;
    await connecting;
    expect(closeIssuer).toHaveBeenCalledOnce();
  });

  it("passes the pinned Mineflayer logging opt-out and fails repeated bot errors closed once", async () => {
    const bot = new FakeBot();
    const protocolStdoutLines: string[] = [];
    // This mock mirrors the pinned loader's logErrors branch; the separate loader
    // boundary test below exercises the installed dependency itself.
    createBot.mockImplementation((options: { logErrors?: boolean }) => {
      if (options.logErrors !== false) {
        bot.on("error", (error: Error) => {
          protocolStdoutLines.push(...(error.stack ?? error.message).split(/\r?\n/u));
        });
      }
      return bot;
    });
    const adapter = createOwnedAdapter(config());
    const events: string[] = [];
    adapter.onEvent((event) => events.push(event.kind));
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    expect(() => bot.emit("error", new Error("private stack"))).not.toThrow();

    expect(protocolStdoutLines).toEqual([]);
    expect(events).toEqual(["connected", "disconnected"]);
    expect(bot.end).toHaveBeenCalledWith("Minecraft connection error");

    expect(() => bot.emit("error", new Error("late private stack"))).not.toThrow();
    expect(protocolStdoutLines).toEqual([]);
    expect(events).toEqual(["connected", "disconnected"]);
    expect(bot.end).toHaveBeenCalledTimes(1);
  });

  it("maps a connected kick to one generic public disconnect without exposing its reason", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const events: Array<{ kind: string; reason?: string }> = [];
    adapter.onEvent((event) => events.push(event));
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const privateReason = '{"text":"private server rejection"}';

    expect(() => bot.emit("kicked", privateReason, true)).not.toThrow();
    expect(() => bot.emit("kicked", "late private rejection", true)).not.toThrow();
    expect(() => bot.emit("error", new Error("late private error"))).not.toThrow();
    expect(() => bot.emit("end", "late private end")).not.toThrow();

    expect(bot.end).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      { kind: "connected" },
      { kind: "disconnected", reason: "Minecraft connection rejected" },
    ]);
    expect(JSON.stringify(events)).not.toContain(privateReason);
    await adapter.disconnect();
  });

  it("reports a tab-list owner online even when their entity is outside tracking range", async () => {
    const bot = new FakeBot();
    bot.players.TestOwner = {};
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.isOwnerOnline("TestOwner")).resolves.toBe(true);
    await expect(adapter.isOwnerOnline("OtherOwner")).resolves.toBe(false);
  });

  it("keeps sightings separate from live tracking and expires them without refreshing on reads", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const position = { x: 183.5, y: 63, z: 120 };
    bot.players.TestOwner = { entity: { id: 9, name: "player", type: "player", position } };
    const observedAt = Date.now();
    const visible = await adapter.snapshot("TestOwner");
    expect(visible.ownerPosition).toEqual(position);
    expect(visible.ownerLastSeenPosition).toBeUndefined();
    visible.ownerPosition!.x = 999;
    bot.players.TestOwner = {};
    vi.setSystemTime(observedAt + 1_000);
    const missing = await adapter.snapshot("TestOwner");
    expect(missing.ownerPosition).toBeUndefined();
    expect(missing.ownerLastSeenPosition).toEqual(position);
    expect(missing.ownerLastSeenAt).toBe(new Date(observedAt).toISOString());
    missing.ownerLastSeenPosition!.x = 999;
    expect((await adapter.snapshot("OtherOwner")).ownerLastSeenPosition).toBeUndefined();
    expect((await adapter.snapshot("TestOwner")).ownerLastSeenPosition).toEqual(position);
    await expect(
      adapter.followOwner("TestOwner", 2, new AbortController().signal),
    ).rejects.toThrow();
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();

    vi.setSystemTime(observedAt - 1);
    expect((await adapter.snapshot("TestOwner")).ownerLastSeenPosition).toBeUndefined();
    vi.setSystemTime(observedAt + 24 * 60 * 60 * 1_000);
    expect((await adapter.snapshot("TestOwner")).ownerLastSeenPosition).toBeUndefined();
    bot.players.TestOwner = {
      entity: { id: 10, name: "player", type: "player", position: { ...position, x: 40 } },
    };
    expect((await adapter.snapshot("TestOwner")).ownerPosition?.x).toBe(40);
    bot.players.TestOwner = {};
    expect((await adapter.snapshot("TestOwner")).ownerLastSeenPosition?.x).toBe(40);
    bot.game.dimension = "the_nether";
    bot._client.emit("respawn", { worldName: "minecraft:the_nether" });
    expect((await adapter.snapshot("TestOwner")).ownerLastSeenPosition).toBeUndefined();
    await adapter.disconnect();
  });

  it("restores only the last observed position for the same confirmed LAN session, owner and dimension", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "wl-sighting-"));
    const fingerprint = "a".repeat(43);
    const connect = async (lanSessionFingerprint?: string, name = "minecraft:overworld") => {
      const bot = new FakeBot();
      createBot.mockReturnValue(bot);
      const adapter = new MineflayerAdapter({
        ...config(),
        dataRoot,
        ...(lanSessionFingerprint ? { lanSessionFingerprint } : {}),
      });
      const connecting = adapter.connect();
      await flush();
      bot.game.dimension = undefined;
      Object.assign(bot.registry, { dimensionsArray: [{ name: "overworld" }] });
      bot._client.on("login", () => {
        bot.game.dimension = "overworld";
      });
      bot._client.emit("login", { worldState: { name, dimension: 0 } });
      bot.emit("spawn");
      await connecting;
      return { adapter, bot };
    };
    const path = join(dataRoot, "data", "owner-last-seen.json");
    try {
      const { adapter, bot } = await connect(fingerprint);
      const position = { x: 183.5, y: 63, z: 120 };
      bot.players.TestOwner = { entity: { id: 7, type: "player", name: "player", position } };
      await adapter.snapshot("TestOwner");
      position.x = 180.5;
      await adapter.snapshot("TestOwner");
      await adapter.disconnect();
      const stored = await readFile(path, "utf8");
      expect(stored).not.toContain(fingerprint);
      expect(stored).not.toContain("TestOwner");

      const restored = await connect(fingerprint);
      expect((await restored.adapter.snapshot("OtherOwner")).ownerLastSeenPosition).toBeUndefined();
      const unseen = await restored.adapter.snapshot("TestOwner");
      expect(unseen.ownerPosition).toBeUndefined();
      expect(unseen.ownerLastSeenPosition).toEqual(position);
      expect(JSON.stringify(unseen)).not.toContain(fingerprint);
      restored.bot._client.emit("respawn", { worldState: { name: "custom:other" } });
      expect((await restored.adapter.snapshot("TestOwner")).ownerLastSeenPosition).toBeUndefined();
      restored.bot._client.emit("respawn", { worldState: {} });
      expect((await restored.adapter.snapshot("TestOwner")).ownerLastSeenPosition).toBeUndefined();
      await restored.adapter.disconnect();
      for (const other of [undefined, "b".repeat(43)]) {
        const isolated = await connect(other);
        expect(
          (await isolated.adapter.snapshot("TestOwner")).ownerLastSeenPosition,
        ).toBeUndefined();
        await isolated.adapter.disconnect();
      }
      await writeFile(path, "{}", "utf8");
      const damaged = await connect(fingerprint);
      expect((await damaged.adapter.snapshot("TestOwner")).ownerLastSeenPosition).toBeUndefined();
      const fresh = { x: 37, y: 70, z: 11 };
      damaged.bot.players.TestOwner = {
        entity: { id: 17, type: "player", name: "player", position: fresh },
      };
      await damaged.adapter.snapshot("TestOwner");
      await damaged.adapter.disconnect();
      const repaired = await connect(fingerprint);
      expect((await repaired.adapter.snapshot("TestOwner")).ownerLastSeenPosition).toEqual(fresh);
      await repaired.adapter.disconnect();
      await expect(readFile(`${path}.backup`, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("maps only trusted active-bot dimension transitions to the public world event", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const events: string[] = [];
    adapter.onEvent((event) => events.push(event.kind));
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("login", { worldName: "minecraft:overworld" });
    bot.emit("spawn");
    await connecting;

    bot._client.emit("respawn", { worldName: "minecraft:overworld" });
    bot.game.dimension = "the_nether";
    bot._client.emit("respawn", { worldName: "minecraft:the_nether" });
    bot._client.emit("respawn", { worldName: "minecraft:the_nether" });

    expect(events).toEqual(["connected", "world_changed"]);
  });

  it("publishes only protocol-authoritative world spawn and tracks nonzero runtime changes", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.snapshot("TestOwner")).resolves.not.toHaveProperty("worldSpawn");

    bot._client.emit("spawn_position", { location: { x: 120, y: 71, z: -45 } });
    await expect(adapter.snapshot("TestOwner")).resolves.toMatchObject({
      worldSpawn: { x: 120, y: 71, z: -45 },
    });

    bot._client.emit("spawn_position", { location: { x: -80, y: 64, z: 230 } });
    await expect(adapter.snapshot("TestOwner")).resolves.toMatchObject({
      worldSpawn: { x: -80, y: 64, z: 230 },
    });
  });

  it.each(["tnt", "lava_bucket", "flint_and_steel", "fire_charge"])(
    "rejects dangerous item %s at the live adapter equip boundary",
    async (itemName) => {
      const bot = new FakeBot();
      bot.inventoryItems = [{ name: itemName, type: 1, count: 1 }];
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      await expect(
        adapter.equipItem(itemName, "hand", new AbortController().signal),
      ).rejects.toThrow("dangerous item is permanently forbidden");
      expect(bot.equip).not.toHaveBeenCalled();
    },
  );

  it("announces the close threshold once per crossing from the outer zone", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const events: string[] = [];
    adapter.onEvent((event) => {
      if (event.kind === "hostile_nearby" || event.kind === "hostile_close")
        events.push(event.kind);
    });
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const zombie: FakeEntity = {
      id: 7,
      name: "zombie",
      type: "hostile",
      position: { x: 20, y: 64, z: 0 },
    };
    bot.entities["7"] = zombie;
    bot.emit("entitySpawn", zombie);
    for (const x of [15, 8.01, 6, 5, 6]) {
      zombie.position = { x, y: 64, z: 0 };
      bot.emit("entityMoved", zombie);
    }
    expect(events).toEqual(["hostile_nearby", "hostile_close"]);
    bot.entity.position = { x: -3, y: 64, z: 0 };
    bot.emit("move");
    bot.entity.position = { x: -2, y: 64, z: 0 };
    bot.emit("forcedMove");
    bot.emit("move");
    expect(events).toEqual(["hostile_nearby", "hostile_close", "hostile_close"]);
    bot.emit("entityGone", zombie);
    bot.emit("entitySpawn", zombie);
    expect(events.slice(3)).toEqual(["hostile_nearby"]);
  });

  it("emits bounded hostile proximity entries once per near interval and permits re-entry", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const threats: Array<{
      kind: "hostile_nearby";
      entityId: number;
      entityKind: string;
      position: { x: number; y: number; z: number };
    }> = [];
    adapter.onEvent((event) => {
      if (event.kind === "hostile_nearby") threats.push(event);
    });
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const zombie: FakeEntity = {
      id: 7,
      name: "zombie",
      type: "hostile",
      position: { x: 17, y: 64, z: 0 },
    };
    bot.entities["7"] = zombie;

    bot.emit("entitySpawn", zombie);
    expect(threats).toEqual([]);
    zombie.position = { x: 16, y: 64, z: 0 };
    bot.emit("entityMoved", zombie);
    bot.emit("entityMoved", zombie);
    expect(threats).toEqual([
      {
        kind: "hostile_nearby",
        entityId: 7,
        entityKind: "zombie",
        position: { x: 16, y: 64, z: 0 },
      },
    ]);

    zombie.position = { x: 17, y: 64, z: 0 };
    bot.emit("entityMoved", zombie);
    zombie.position = { x: 1, y: 64, z: 1 };
    bot.emit("entityMoved", zombie);
    expect(threats).toHaveLength(2);

    bot.emit("entityGone", zombie);
    bot.emit("entitySpawn", zombie);
    expect(threats).toHaveLength(3);
  });

  it("reevaluates a stationary hostile when only the bot moves or is forcibly moved", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const threatIds: number[] = [];
    adapter.onEvent((event) => {
      if (event.kind === "hostile_nearby") threatIds.push(event.entityId);
    });
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const stationaryZombie: FakeEntity = {
      id: 7,
      name: "zombie",
      type: "hostile",
      position: { x: 20, y: 64, z: 0 },
    };
    bot.entities["7"] = stationaryZombie;
    bot.emit("entitySpawn", stationaryZombie);
    expect(threatIds).toEqual([]);

    bot.entity.position = { x: 5, y: 64, z: 0 };
    bot.emit("move");
    bot.emit("move");
    expect(threatIds).toEqual([7]);

    bot.entity.position = { x: 0, y: 64, z: 0 };
    bot.emit("forcedMove");
    bot.entity.position = { x: 5, y: 64, z: 0 };
    bot.emit("forcedMove");

    expect(threatIds).toEqual([7, 7]);
  });

  it("caps known hostiles at 64 while retaining a nearer sixty-fifth hostile", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const threatIds: number[] = [];
    adapter.onEvent((event) => {
      if (event.kind === "hostile_nearby") threatIds.push(event.entityId);
    });
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    for (let id = 1; id <= 64; id += 1) {
      const hostile: FakeEntity = {
        id,
        name: `hostile-${id}`,
        type: "hostile",
        position: { x: id * 1_000, y: 64, z: 0 },
      };
      bot.entities[String(id)] = hostile;
      bot.emit("entitySpawn", hostile);
    }
    const nearer: FakeEntity = {
      id: 65,
      name: "nearer",
      type: "hostile",
      position: { x: 1, y: 64, z: 0 },
    };
    bot.entities["65"] = nearer;
    bot.emit("entitySpawn", nearer);
    expect(threatIds).toEqual([65]);

    bot.entity.position = { x: 64_000, y: 64, z: 0 };
    bot.emit("move");
    bot.entity.position = { x: 63_000, y: 64, z: 0 };
    bot.emit("forcedMove");

    expect(threatIds).toEqual([65, 63]);
    expect(threatIds).not.toContain(64);
  });

  it("detaches hostile tracking from an old bot across disconnect and reconnect", async () => {
    vi.useFakeTimers();
    const first = new FakeBot();
    const second = new FakeBot();
    createBot.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const adapter = createOwnedAdapter(config());
    const threatIds: number[] = [];
    adapter.onEvent((event) => {
      if (event.kind === "hostile_nearby") threatIds.push(event.entityId);
    });
    const connecting = adapter.connect();
    await flush();
    first.emit("spawn");
    await connecting;
    const oldZombie: FakeEntity = {
      id: 7,
      name: "zombie",
      type: "hostile",
      position: { x: 1, y: 64, z: 1 },
    };
    first.entities["7"] = oldZombie;
    first.emit("entitySpawn", oldZombie);
    expect(threatIds).toEqual([7]);
    expect(first.listenerCount("move")).toBe(1);
    expect(first.listenerCount("forcedMove")).toBe(1);

    first.emit("end", "lost");
    await vi.advanceTimersByTimeAsync(1_000);
    second.emit("spawn");
    first.emit("entityMoved", oldZombie);
    const newZombie: FakeEntity = {
      id: 8,
      name: "husk",
      type: "hostile",
      position: { x: 2, y: 64, z: 2 },
    };
    second.entities["8"] = newZombie;
    second.emit("entitySpawn", newZombie);

    expect(threatIds).toEqual([7, 8]);
    expect(first.listenerCount("entitySpawn")).toBe(0);
    expect(first.listenerCount("entityMoved")).toBe(0);
    expect(first.listenerCount("entityGone")).toBe(0);
    expect(first.listenerCount("move")).toBe(0);
    expect(first.listenerCount("forcedMove")).toBe(0);
    vi.useRealTimers();
  });

  async function teleportFixture(verified = true) {
    const bot = new FakeBot();
    const require = createRequire(import.meta.url);
    const registry = require("prismarine-registry")("1.21.5");
    Object.assign(bot, {
      registry,
      version: "1.21.5",
      username: "WhiteLily",
      supportFeature: registry.supportFeature,
    });
    bot.entities["1"] = Object.assign(bot.entity, {
      id: 1,
      type: "player",
      name: "player",
      username: "WhiteLily",
      isValid: true,
    });
    const client = Object.assign(bot._client, {
      version: "1.21.5",
      username: "WhiteLily",
      uuid: "44444444-4444-4444-8444-444444444444",
      socket: Object.assign(bot._client.socket, { remoteAddress: "127.0.0.1", remotePort: 25565 }),
    });
    require("minecraft-protocol/src/client/chat.js")(client, {});
    Object.assign(client, { chat: (client as any)._signedChat });
    require("mineflayer/lib/plugins/chat.js")(bot, {});
    const bridge = inventoryEvidenceResponder(bot);
    const raw = bot._client.write;
    const owner = { username: "TestOwner", uuid: "55555555-5555-4555-8555-555555555555" };
    const identity = {
      ownerUsername: owner.username,
      configured: true,
      revision: 4,
      presence: "online" as const,
    };
    Object.assign(bot.players, { TestOwner: owner });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter({
      ...config(),
      dataRoot: join(tmpdir(), "teleport-fixture"),
      ...(verified ? { lanSessionFingerprint: "a".repeat(43) } : {}),
      currentOwner: () => identity,
    });
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    vi.useFakeTimers();
    const controller = new AbortController();
    const run = (name = owner.username) =>
      adapter.teleportToOwner(name, controller.signal).then(
        () => "confirmed",
        (error: Error) => (error.name === "AbortError" ? "aborted" : error.message),
      );
    const commands = () =>
      raw.mock.calls
        .filter(([name]) => name === "chat_command" || name === "chat_command_signed")
        .map(([, packet]) => packet.command);
    const arrive = () => {
      bot.entity.position = new Vec3(501, 64, -700);
      client.emit("position", {
        x: 501,
        y: 64,
        z: -700,
        teleportId: 16,
        flags: { x: false, y: false, z: false },
      });
    };
    const spawn = (x = 501, uuid = owner.uuid) => {
      const player = {
        id: 6,
        name: "player",
        type: "player",
        username: owner.username,
        uuid,
        isValid: true,
        position: new Vec3(x, 64, -700),
      };
      bot.entities["6"] = player;
      Object.assign(owner, { entity: player });
      bot.emit("entitySpawn", player);
    };
    return {
      adapter,
      bot,
      owner,
      identity,
      client,
      raw,
      controller,
      run,
      commands,
      arrive,
      spawn,
      bridge,
    };
  }

  it.each(["cancel", "owner changed", "expired"] as const)(
    "revalidates teleport authority after awaiting the Bridge identity (%s)",
    async (reason) => {
      const f = await teleportFixture();
      const result = f.run();
      if (reason === "cancel") f.controller.abort();
      if (reason === "owner changed") f.identity.revision++;
      if (reason === "expired") vi.setSystemTime(Date.now() + 8_000);
      expect(await result).toBe(
        reason === "cancel"
          ? "aborted"
          : reason === "owner changed"
            ? "OWNER_TELEPORT_STALE"
            : "OWNER_TELEPORT_UNCONFIRMED",
      );
      expect(f.commands()).toEqual([]);
    },
  );

  it("does not borrow an inventory operation to send a teleport command", async () => {
    const f = await teleportFixture();
    await f.adapter.getResourceEvidence().runAction(
      { kind: "equip_item", itemName: "stick", destination: "hand" },
      {
        taskLease: null,
        worldGeneration: 1,
        actionDeadlineAt: Date.now() + 5_000,
        isLive: () => true,
      },
      f.controller.signal,
      async () => {
        f.client.write("chat_command_signed", { command: "tp TestOwner" });
        expect(await f.run()).toBe("OWNER_TELEPORT_UNAVAILABLE");
        f.client.write("held_item_slot", { slotId: 1 });
      },
    );
    expect(f.commands()).toEqual([]);
    expect(f.bridge.requests.at(-1)?.kind).toBe("seal");
    expect(f.bot.end).not.toHaveBeenCalled();
  });

  it.each([1, 3, 4])(
    "preserves %i chat acknowledgements across an unsigned LAN recall",
    async (count) => {
      const f = await teleportFixture();
      const require = createRequire(import.meta.url);
      const { createSerializer, createDeserializer } = require("minecraft-protocol");
      const options = { version: "1.21.5", state: "play" };
      const outbound = createSerializer(options);
      const inbound = createDeserializer({ ...options, isServer: true });
      const seen = (f.client as any)._lastSeenMessages;
      for (let i = 1; i <= count; i++) seen.push(Buffer.alloc(256, i));
      const result = f.run();
      await vi.advanceTimersByTimeAsync(1);
      f.arrive();
      f.spawn();
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toBe("confirmed");
      await f.adapter.say("我到了");
      await f.adapter.say("在这里");
      // Round-trip with the actual wire schema. SDK objects can contain fields
      // which are silently discarded by the command serializer.
      const packets = f.raw.mock.calls
        .filter(([name]) => name.startsWith("chat_"))
        .map(
          ([name, params]) =>
            inbound.parsePacketBuffer(outbound.createPacketBuffer({ name, params })).data,
        );
      expect(packets.map((p) => p.name)).toEqual(["chat_command", "chat_message", "chat_message"]);
      expect(packets[0].params).toEqual({ command: "tp TestOwner" });
      expect(packets[1].params.offset).toBe(count);
      expect(packets[1].params.acknowledged.readUIntLE(0, 3)).toBe(
        ((1 << count) - 1) << (20 - count),
      );
      expect(packets[2].params.offset).toBe(0);
    },
  );
  it("acknowledges signed player chat in wire order after the 20-message window rolls over", async () => {
    const f = await teleportFixture();
    const require = createRequire(import.meta.url);
    const { createSerializer, createDeserializer } = require("minecraft-protocol");
    const { computeChatChecksum } = require("minecraft-protocol/src/datatypes/checksums");
    const options = { version: "1.21.5", state: "play" };
    const encoder = createSerializer(options);
    const decoder = createDeserializer({ ...options, isServer: true });
    const seen = (f.client as any)._lastSeenMessages;
    const history: { signature: Buffer }[] = [];
    for (let i = 1; i <= 83; i++) {
      const signature = Buffer.alloc(256);
      signature.writeUInt32BE(i * i + 123, 252);
      seen.push(signature);
      history.push({ signature });
      const expected = computeChatChecksum(history.slice(-20));
      for (const offset of [1, 0]) {
        await f.adapter.say("收到");
        const [name, params] = f.raw.mock.calls.at(-1)!;
        const packet = decoder.parsePacketBuffer(encoder.createPacketBuffer({ name, params })).data;
        expect(packet.name).toBe("chat_message");
        expect(packet.params.checksum, "chat " + i).toBe(expected);
        expect(packet.params.offset).toBe(offset);
        expect(packet.params.acknowledged.readUIntLE(0, 3)).toBe(
          ((1 << Math.min(i, 20)) - 1) << Math.max(0, 20 - i),
        );
      }
    }
  });

  it("keeps the SDK signed command and consumes its acknowledgements only once", async () => {
    const f = await teleportFixture();
    Object.assign(f.client, { profileKeys: {}, _session: {} });
    (f.client as any)._lastSeenMessages.push(Buffer.alloc(256, 1));
    const result = f.run();
    await vi.advanceTimersByTimeAsync(1);
    f.arrive();
    f.spawn();
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBe("confirmed");
    expect(f.raw).toHaveBeenCalledWith(
      "chat_command_signed",
      expect.objectContaining({ messageCount: 1 }),
    );
    expect((f.client as any)._lastSeenMessages.pending).toBe(0);
  });

  it("teleports only WhiteLily with the actual SDK command and waits for both position and live owner", async () => {
    const f = await teleportFixture();
    const baseline = f.client.listenerCount("position");
    const first = f.run();
    expect(await f.run()).toBe("OWNER_TELEPORT_UNAVAILABLE");
    await vi.advanceTimersByTimeAsync(1);
    expect(f.commands()).toEqual(["tp TestOwner"]);
    expect(f.bridge.requests.map((r) => r.kind)).toEqual(["hello", "identity"]);
    f.arrive();
    f.spawn(520);
    await vi.advanceTimersByTimeAsync(100);
    expect(await Promise.race([first, Promise.resolve("pending")])).toBe("pending");
    f.spawn();
    await vi.advanceTimersByTimeAsync(100);
    expect(await first).toBe("confirmed");
    expect(f.client.listenerCount("position")).toBe(baseline);
    f.arrive();
    expect(f.commands()).toEqual(["tp TestOwner"]);
    expect(f.bot.end).not.toHaveBeenCalled();
  });

  it.each([
    "@a",
    "TestOwner\n/op WhiteLily",
    "OtherPlayer",
    "WhiteLily",
    "TestOwner ",
    "TestOwner\r",
    "YourMcName",
    "__proto__",
  ])("rejects an untrusted teleport target %j before transport", async (name) => {
    const f = await teleportFixture();
    expect(await f.run(name)).toBe("OWNER_TELEPORT_UNAVAILABLE");
    expect(f.commands()).toEqual([]);
    expect(f.bridge.requests).toEqual([]);
  });

  it.each(["unverified", "remote", "port", "actor", "owner offline", "cancelled"] as const)(
    "refuses an invalid teleport session (%s)",
    async (reason) => {
      const f = await teleportFixture(reason !== "unverified");
      if (reason === "remote") f.client.socket.remoteAddress = "192.0.2.4";
      if (reason === "port") f.client.socket.remotePort++;
      if (reason === "actor") f.client.uuid = "66666666-6666-4666-8666-666666666666";
      if (reason === "owner offline") delete f.bot.players.TestOwner;
      if (reason === "cancelled") f.controller.abort();
      expect(await f.run()).toBe(
        reason === "cancelled"
          ? "aborted"
          : reason === "owner offline"
            ? "OWNER_TELEPORT_OFFLINE"
            : "OWNER_TELEPORT_UNAVAILABLE",
      );
      expect(f.commands()).toEqual([]);
    },
  );

  it.each([
    "cancel",
    "permission",
    "owner",
    "world",
    "actor",
    "player",
    "disconnect",
    "stale entity",
    "no position",
  ] as const)("never reports or retries unverified teleport completion (%s)", async (reason) => {
    const f = await teleportFixture();
    const baseline = f.client.listenerCount("position");
    const result = f.run();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.commands()).toEqual(["tp TestOwner"]);
    if (reason === "cancel") f.controller.abort();
    if (reason === "permission")
      f.bot.emit("message", { translate: "command.unknown.command" }, "system");
    if (reason === "owner") f.identity.revision++;
    if (reason === "world") f.bot.game.dimension = "the_nether";
    if (reason === "actor") f.client.username = "Someone";
    if (reason === "player") f.owner.uuid = "66666666-6666-4666-8666-666666666666";
    if (reason === "disconnect") await f.adapter.disconnect();
    if (reason === "stale entity") {
      f.arrive();
      f.spawn(501, "77777777-7777-4777-8777-777777777777");
    }
    if (reason === "no position") {
      f.bot.entity.position = new Vec3(501, 64, -700);
      f.spawn();
      f.bot.emit("message", { translate: "commands.teleport.success.entity.single" }, "system");
      f.bot.emit("forcedMove");
    }
    await vi.advanceTimersByTimeAsync(reason === "no position" ? 8_000 : 150);
    expect(await result).toBe(
      reason === "cancel"
        ? "aborted"
        : reason === "permission"
          ? "OWNER_TELEPORT_DENIED"
          : reason === "no position"
            ? "OWNER_TELEPORT_UNCONFIRMED"
            : "OWNER_TELEPORT_STALE",
    );
    f.arrive();
    f.spawn();
    expect(f.commands()).toEqual(["tp TestOwner"]);
    expect(f.client.listenerCount("position")).toBe(baseline);
  });

  it("rejects slash chat after leading whitespace before reaching Mineflayer", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.say("  /op WhiteLily")).rejects.toThrow("commands");
    await expect(adapter.say("hello\n/tp TestOwner")).rejects.toThrow("commands");
    await expect(adapter.say("x".repeat(256) + "/tp TestOwner")).rejects.toThrow("commands");
    expect(bot.chat).not.toHaveBeenCalled();
  });

  it("caps block searches at 64 and rejects unknown registry names", async () => {
    const bot = new FakeBot();
    bot.findBlocks.mockReturnValue([{ x: 4, y: 65, z: 6 }]);
    bot.blockAt.mockImplementation((position: unknown) => ({
      name: "stone",
      position,
      getProperties: () => ({}),
    }));
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.findBlock("stone", 999)).resolves.toEqual({ x: 4, y: 65, z: 6 });
    await expect(adapter.findBlock("unknown_block", 5)).rejects.toThrow("unknown block");
    await expect(
      adapter.craftItem("unknown_item", 1, new AbortController().signal),
    ).rejects.toThrow("unknown item");
    expect(bot.findBlocks).toHaveBeenCalledWith({ matching: 1, maxDistance: 64, count: 2 });
  });

  it("authorizes only Mineflayer hostile and dropped-item types from the latest nearest snapshot", async () => {
    const bot = new FakeBot();
    const zombie = { id: 7, name: "zombie", type: "hostile", position: { x: 20, y: 64, z: 2 } };
    const drop = { id: 8, name: "item", type: "other", position: { x: 2, y: 64, z: 2 } };
    const allay = { id: 9, name: "allay", type: "mob", position: { x: 1, y: 64, z: 1 } };
    bot.entities["7"] = zombie;
    bot.entities["8"] = drop;
    bot.entities["9"] = allay;
    bot.nearestEntity.mockImplementation((predicate: (entity: FakeEntity) => boolean) =>
      predicate(drop) ? drop : null,
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.attackHostile(7, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    const snapshot = await adapter.snapshot("TestOwner");
    bot.attack.mockImplementation((entity: FakeEntity) => {
      bot.emit("entityDead", entity);
      delete bot.entities[String(entity.id)];
    });
    await adapter.attackHostile(7, new AbortController().signal);
    bot.entity.position = { ...drop.position };
    await adapter.collectDropped(8, new AbortController().signal);
    await expect(adapter.attackHostile(9, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    expect(snapshot.nearbyEntities?.map((entity) => entity.id)).toEqual([9, 8, 7]);
    bot.entities["7"] = { ...zombie, type: "mob" };
    await expect(adapter.attackHostile(7, new AbortController().signal)).rejects.toThrow(
      "no longer available",
    );
    bot.entities["8"] = { ...drop, type: "object" };
    await expect(adapter.collectDropped(8, new AbortController().signal)).rejects.toThrow(
      "no longer available",
    );
    delete bot.entities["7"];
    await adapter.snapshot("TestOwner");
    await expect(adapter.attackHostile(7, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );

    expect(bot.attack).toHaveBeenCalledWith(zombie);
    expect(bot.pathfinder.goto).toHaveBeenCalledWith(expect.any(GoalNear));
  });

  it("rechecks hostile escort reach and sight without pursuing the target", async () => {
    const bot = new FakeBot();
    const hostile = { id: 7, name: "zombie", type: "hostile", position: { x: 3.3, y: 64, z: 0 } };
    bot.entities["7"] = hostile;
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    expect(adapter.visibleHostile(7)).toBe(false);
    await adapter.snapshot("TestOwner");
    expect(adapter.visibleHostile(7)).toBe(true);
    bot.waitForTicks
      .mockImplementationOnce(async () => {
        hostile.position.x = 2.8;
      })
      .mockImplementationOnce(async () => {
        bot.world.raycast.mockReturnValue({});
      });
    await expect(
      adapter.attackHostile(7, new AbortController().signal, () => true),
    ).rejects.toThrow("lost contact");
    expect(bot.attack).toHaveBeenCalledOnce();
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
    expect(bot.waitForTicks.mock.calls).toEqual([[2], [17]]);
  });

  it("repeats hostile attacks until the exact authorized object emits entityDead and cleans listeners", async () => {
    const bot = new FakeBot();
    const zombie = { id: 7, name: "zombie", type: "hostile", position: { x: 2, y: 64, z: 2 } };
    const reusedZombie = { ...zombie };
    const firstCooldown = deferred();
    const secondCooldown = deferred();
    bot.entities["7"] = zombie;
    bot.waitForTicks
      .mockReturnValueOnce(firstCooldown.promise)
      .mockReturnValueOnce(secondCooldown.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    const baselineDeadListeners = bot.listenerCount("entityDead");
    const baselineGoneListeners = bot.listenerCount("entityGone");
    const attacking = adapter.attackHostile(7, new AbortController().signal);
    let succeeded = false;
    void attacking.then(
      () => {
        succeeded = true;
      },
      () => undefined,
    );
    await vi.waitFor(() => expect(bot.attack).toHaveBeenCalledWith(zombie));
    await flush();
    expect(succeeded).toBe(false);
    expect(bot.attack).toHaveBeenCalledOnce();
    expect(bot.waitForTicks).toHaveBeenCalledWith(10);
    const listenersAttached =
      bot.listenerCount("entityDead") === baselineDeadListeners + 1 &&
      bot.listenerCount("entityGone") === baselineGoneListeners + 1;

    bot.emit("entityDead", reusedZombie);
    bot.emit("entityGone", reusedZombie);
    await flush();
    expect(succeeded).toBe(false);

    firstCooldown.resolve();
    await vi.waitFor(() => expect(bot.attack).toHaveBeenCalledTimes(2));

    bot.emit("entityDead", zombie);
    await expect(attacking).resolves.toBeUndefined();

    expect(listenersAttached).toBe(true);
    expect(succeeded).toBe(true);
    expect(bot.attack).toHaveBeenCalledTimes(2);
    expect(bot.listenerCount("entityDead")).toBe(baselineDeadListeners);
    expect(bot.listenerCount("entityGone")).toBe(baselineGoneListeners);

    secondCooldown.resolve();
    await flush();
    expect(bot.attack).toHaveBeenCalledTimes(2);
  });

  it("rejects an exact hostile entityGone without confirmed death and cleans listeners", async () => {
    const bot = new FakeBot();
    const zombie = { id: 7, name: "zombie", type: "hostile", position: { x: 2, y: 64, z: 2 } };
    const cooldown = deferred();
    bot.entities["7"] = zombie;
    bot.waitForTicks.mockReturnValueOnce(cooldown.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    const baselineDeadListeners = bot.listenerCount("entityDead");
    const baselineGoneListeners = bot.listenerCount("entityGone");
    const attacking = adapter.attackHostile(7, new AbortController().signal);
    await vi.waitFor(() => expect(bot.attack).toHaveBeenCalledWith(zombie));

    delete bot.entities["7"];
    bot.emit("entityGone", zombie);
    cooldown.resolve();

    await expect(attacking).rejects.toThrow("hostile disappeared without confirmed death");
    expect(bot.listenerCount("entityDead")).toBe(baselineDeadListeners);
    expect(bot.listenerCount("entityGone")).toBe(baselineGoneListeners);
    await flush();
    expect(bot.attack).toHaveBeenCalledOnce();
  });

  it("aborts a hostile cooldown without fencing the Mineflayer session or attacking late", async () => {
    const bot = new FakeBot();
    const zombie = { id: 7, name: "zombie", type: "hostile", position: { x: 2, y: 64, z: 2 } };
    const tick = deferred();
    bot.entities["7"] = zombie;
    bot.waitForTicks.mockReturnValueOnce(tick.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    const baselineDeadListeners = bot.listenerCount("entityDead");
    const baselineGoneListeners = bot.listenerCount("entityGone");
    const controller = new AbortController();
    const attacking = adapter.attackHostile(7, controller.signal);
    await vi.waitFor(() => expect(bot.attack).toHaveBeenCalledWith(zombie));
    const listenersAttached =
      bot.listenerCount("entityDead") === baselineDeadListeners + 1 &&
      bot.listenerCount("entityGone") === baselineGoneListeners + 1;
    controller.abort();

    await expect(attacking).rejects.toMatchObject({ name: "AbortError" });
    expect(listenersAttached).toBe(true);
    expect(bot.listenerCount("entityDead")).toBe(baselineDeadListeners);
    expect(bot.listenerCount("entityGone")).toBe(baselineGoneListeners);
    expect(bot.end).not.toHaveBeenCalled();
    expect(bot._client.end).not.toHaveBeenCalled();
    expect(bot._client.socket.end).not.toHaveBeenCalled();
    expect(bot._client.socket.destroy).not.toHaveBeenCalled();
    await expect(adapter.isOwnerOnline("TestOwner")).resolves.toBe(false);

    tick.resolve();
    await flush();
    expect(bot.attack).toHaveBeenCalledOnce();
  });

  it("attacks only a nearby cod or salmon object authorized by the latest snapshot", async () => {
    const bot = new FakeBot();
    const cod = { id: 17, name: "cod", type: "mob", position: { x: 2, y: 64, z: 0 } };
    const salmon = { id: 18, name: "salmon", type: "mob", position: { x: 3, y: 64, z: 0 } };
    const tropicalFish = {
      id: 19,
      name: "tropical_fish",
      type: "mob",
      position: { x: 2, y: 64, z: 1 },
    };
    const farCod = { id: 20, name: "cod", type: "mob", position: { x: 3.01, y: 64, z: 0 } };
    const reusedCod = { id: 21, name: "cod", type: "mob", position: { x: 2, y: 64, z: 1 } };
    for (const entity of [cod, salmon, tropicalFish, farCod, reusedCod]) {
      bot.entities[String(entity.id)] = entity;
    }
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (x === 3 && y === 63 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (x === 3 && (y === 64 || y === 65) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return null;
    });
    bot.attack.mockImplementation((entity: FakeEntity) => {
      bot.emit("entityDead", entity);
      delete bot.entities[String(entity.id)];
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.attackFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    await adapter.snapshot("TestOwner");
    await expect(adapter.attackFoodFish(17, new AbortController().signal)).resolves.toBeUndefined();
    await expect(adapter.attackFoodFish(18, new AbortController().signal)).resolves.toBeUndefined();
    await expect(adapter.attackFoodFish(19, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    await expect(adapter.attackFoodFish(20, new AbortController().signal)).rejects.toThrow(
      "out of reach",
    );
    bot.entities["21"] = {
      id: 21,
      name: "cod",
      type: "mob",
      position: { x: 2, y: 64, z: 1 },
    };
    await expect(adapter.attackFoodFish(21, new AbortController().signal)).rejects.toThrow(
      "no longer available",
    );

    expect(bot.attack).toHaveBeenCalledWith(cod);
    expect(bot.attack).toHaveBeenCalledWith(salmon);
  });

  it("authorizes the Minecraft 1.21.5 water_creature classification for food fish", async () => {
    const bot = new FakeBot();
    const cod = {
      id: 17,
      name: "cod",
      type: "water_creature",
      position: { x: 2, y: 64, z: 0 },
    };
    const salmon = {
      id: 18,
      name: "salmon",
      type: "water_creature",
      position: { x: 3, y: 64, z: 0 },
    };
    bot.entities["17"] = cod;
    bot.entities["18"] = salmon;
    bot.attack.mockImplementation((entity: FakeEntity) => {
      bot.emit("entityDead", entity);
      delete bot.entities[String(entity.id)];
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.snapshot("TestOwner");

    await expect(adapter.attackFoodFish(17, new AbortController().signal)).resolves.toBeUndefined();
    await expect(adapter.attackFoodFish(18, new AbortController().signal)).resolves.toBeUndefined();
    expect(bot.attack).toHaveBeenCalledWith(cod);
    expect(bot.attack).toHaveBeenCalledWith(salmon);
  });

  it("omits and rejects food fish that have no bounded dry approach from the latest snapshot", async () => {
    const bot = new FakeBot();
    bot.entities["17"] = {
      id: 17,
      name: "salmon",
      type: "water_creature",
      position: { x: 4, y: 56, z: 0 },
    };
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      return { name: "water", boundingBox: "empty", position: { x, y, z } };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const snapshot = await adapter.snapshot("TestOwner");

    expect(snapshot.nearbyEntities).not.toContainEqual(
      expect.objectContaining({ id: 17, kind: "salmon" }),
    );
    await expect(adapter.approachFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    await expect(adapter.attackFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
    expect(bot.attack).not.toHaveBeenCalled();
  });

  it("omits a food fish behind terrain even when a dry standing block exists beside it", async () => {
    const bot = new FakeBot();
    bot.entities["17"] = {
      id: 17,
      name: "salmon",
      type: "water_creature",
      position: { x: 4, y: 64, z: 0 },
    };
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (x === 3 && y === 63 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (x === 3 && (y === 64 || y === 65) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return null;
    });
    bot.world.raycast.mockReturnValue({ name: "stone" });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const snapshot = await adapter.snapshot("TestOwner");

    expect(snapshot.nearbyEntities).not.toContainEqual(
      expect.objectContaining({ id: 17, kind: "salmon" }),
    );
    await expect(adapter.approachFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
  });

  it("omits a visible food fish when its dry standing block has no safe path", async () => {
    const bot = new FakeBot();
    bot.entities["17"] = {
      id: 17,
      name: "salmon",
      type: "water_creature",
      position: { x: 4, y: 64, z: 0 },
    };
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (x === 3 && y === 63 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (x === 3 && (y === 64 || y === 65) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return null;
    });
    bot.pathfinder.getPathFromTo.mockReturnValue(
      (function* () {
        yield { result: { status: "noPath", path: [] } };
      })(),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const snapshot = await adapter.snapshot("TestOwner");

    expect(snapshot.nearbyEntities).not.toContainEqual(
      expect.objectContaining({ id: 17, kind: "salmon" }),
    );
    await expect(adapter.approachFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    expect(bot.pathfinder.getPathFromTo).toHaveBeenCalledOnce();
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
  });

  it("bounds food-fish snapshot evaluation to the nearest eight candidates", async () => {
    const bot = new FakeBot();
    for (let index = 0; index < 9; index += 1) {
      bot.entities[String(17 + index)] = {
        id: 17 + index,
        name: "cod",
        type: "water_creature",
        position: index < 8 ? { x: 2, y: 64, z: 0 } : { x: 4, y: 64, z: 0 },
      };
    }
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      return { name: "water", boundingBox: "empty", position: { x, y, z } };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const snapshot = await adapter.snapshot("TestOwner");

    expect(snapshot.nearbyEntities?.filter((entity) => entity.kind === "cod")).toHaveLength(8);
    expect(snapshot.nearbyEntities).not.toContainEqual(expect.objectContaining({ id: 25 }));
    expect(bot.blockAt).not.toHaveBeenCalled();
  });

  it("refuses to attack when terrain blocks a fish after the authorizing snapshot", async () => {
    const bot = new FakeBot();
    bot.entities["17"] = {
      id: 17,
      name: "cod",
      type: "water_creature",
      position: { x: 2, y: 64, z: 0 },
    };
    bot.attack.mockImplementation((entity: FakeEntity) => {
      delete bot.entities[String(entity.id)];
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");
    bot.world.raycast.mockReturnValue({ name: "stone" });

    await expect(adapter.attackFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "no longer visible",
    );
    expect(bot.attack).not.toHaveBeenCalled();
  });

  it("approaches an authorized food fish only through the nearest dry supported standing block", async () => {
    const bot = new FakeBot();
    const salmon = {
      id: 17,
      name: "salmon",
      type: "mob",
      position: { x: 2.5, y: 63, z: 1.5 },
    };
    bot.entities["17"] = salmon;
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (x === 2 && y === 63 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (x === 2 && (y === 64 || y === 65) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return { name: "water", boundingBox: "empty", position: { x, y, z } };
    });
    bot.pathfinder.goto.mockImplementation(async (goal: unknown) => {
      const value = goal as { x: number; y: number; z: number };
      bot.entity.position = { x: value.x + 0.5, y: value.y, z: value.z + 0.5 };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.approachFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    await adapter.snapshot("TestOwner");
    await expect(
      adapter.approachFoodFish(17, new AbortController().signal),
    ).resolves.toBeUndefined();

    expect(bot.pathfinder.goto).toHaveBeenCalledWith(expect.any(GoalBlock));
    expect(bot.pathfinder.goto).toHaveBeenCalledWith(
      expect.objectContaining({ x: 2, y: 64, z: 0 }),
    );
    const safeMovements = bot.pathfinder.setMovements.mock.calls
      .map(
        ([movements]) =>
          movements as {
            canDig: boolean;
            blocksToAvoid: Set<number>;
            scafoldingBlocks: number[];
          },
      )
      .find((movements) => movements.blocksToAvoid.has(bot.registry.blocksByName.water.id));
    expect(safeMovements).toMatchObject({ canDig: false, scafoldingBlocks: [] });
    expect(safeMovements?.blocksToAvoid.has(bot.registry.blocksByName.water.id)).toBe(true);
    expect(bot.pathfinder.setMovements).toHaveBeenLastCalledWith(bot.pathfinder.movements);
    expect(bot.entity.position).toEqual({ x: 2.5, y: 64, z: 0.5 });
  });

  it("waits on a dry staging block until an out-of-reach food fish swims within reach", async () => {
    const bot = new FakeBot();
    const salmon = {
      id: 17,
      name: "salmon",
      type: "water_creature",
      position: { x: 6.5, y: 63, z: 1.5 },
    };
    bot.entities["17"] = salmon;
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (x === 2 && y === 63 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (x === 2 && (y === 64 || y === 65) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return { name: "water", boundingBox: "empty", position: { x, y, z } };
    });
    bot.pathfinder.goto.mockImplementation(async (goal: unknown) => {
      const value = goal as { x: number; y: number; z: number };
      bot.entity.position = { x: value.x + 0.5, y: value.y, z: value.z + 0.5 };
    });
    let waits = 0;
    bot.waitForTicks.mockImplementation(async () => {
      waits += 1;
      if (waits === 2) salmon.position = { x: 4.5, y: 63, z: 1.5 };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    await expect(
      adapter.approachFoodFish(17, new AbortController().signal),
    ).resolves.toBeUndefined();

    expect(bot.pathfinder.goto).toHaveBeenCalledWith(
      expect.objectContaining({ x: 2, y: 64, z: 0 }),
    );
    expect(bot.waitForTicks).toHaveBeenCalledTimes(2);
    expect(bot.waitForTicks).toHaveBeenCalledWith(10);
    expect(bot.entity.position).toEqual({ x: 2.5, y: 64, z: 0.5 });
  });

  it("bounds the dry staging wait when a food fish stays out of reach", async () => {
    const bot = new FakeBot();
    bot.entities["17"] = {
      id: 17,
      name: "cod",
      type: "water_creature",
      position: { x: 6.5, y: 63, z: 1.5 },
    };
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (x === 2 && y === 63 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (x === 2 && (y === 64 || y === 65) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return { name: "water", boundingBox: "empty", position: { x, y, z } };
    });
    bot.pathfinder.goto.mockImplementation(async (goal: unknown) => {
      const value = goal as { x: number; y: number; z: number };
      bot.entity.position = { x: value.x + 0.5, y: value.y, z: value.z + 0.5 };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    await expect(adapter.approachFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "out of reach after approach",
    );

    expect(bot.pathfinder.goto).toHaveBeenCalledWith(
      expect.objectContaining({ x: 2, y: 64, z: 0 }),
    );
    expect(bot.waitForTicks).toHaveBeenCalledTimes(20);
    expect(bot.attack).not.toHaveBeenCalled();
  });

  it("revalidates dry support before pathfinding when terrain changes after the snapshot", async () => {
    const bot = new FakeBot();
    bot.entities["17"] = {
      id: 17,
      name: "cod",
      type: "mob",
      position: { x: 4, y: 62, z: 0 },
    };
    let hasDryApproach = true;
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (hasDryApproach && x === 3 && y === 61 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (hasDryApproach && x === 3 && (y === 62 || y === 63) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return { name: "water", boundingBox: "empty", position: { x, y, z } };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");
    hasDryApproach = false;

    await expect(adapter.approachFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "no dry supported position",
    );
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
  });

  it("revalidates the original food-fish object and attack reach after approaching", async () => {
    const bot = new FakeBot();
    const cod = { id: 17, name: "cod", type: "mob", position: { x: 2.5, y: 63, z: 1.5 } };
    bot.entities["17"] = cod;
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (x === 2 && y === 63 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (x === 2 && (y === 64 || y === 65) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return null;
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    bot.pathfinder.goto.mockImplementationOnce(async (goal: unknown) => {
      const value = goal as { x: number; y: number; z: number };
      bot.entity.position = { x: value.x + 0.5, y: value.y, z: value.z + 0.5 };
      cod.position = { x: 10, y: 63, z: 10 };
    });
    await expect(adapter.approachFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "out of reach",
    );

    cod.position = { x: 2.5, y: 63, z: 1.5 };
    bot.entity.position = { x: 0, y: 64, z: 0 };
    bot.pathfinder.goto.mockImplementationOnce(async () => {
      bot.entity.position = { x: 2.5, y: 64, z: 0.5 };
      bot.entities["17"] = { ...cod };
    });
    await expect(adapter.approachFoodFish(17, new AbortController().signal)).rejects.toThrow(
      "no longer available",
    );
  });

  it("stops an in-flight fish approach on cancellation without accepting a late arrival", async () => {
    const bot = new FakeBot();
    const cod = { id: 17, name: "cod", type: "mob", position: { x: 2.5, y: 63, z: 1.5 } };
    const movement = deferred();
    bot.entities["17"] = cod;
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (x === 2 && y === 63 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (x === 2 && (y === 64 || y === 65) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return null;
    });
    bot.pathfinder.goto.mockReturnValueOnce(movement.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    const controller = new AbortController();
    const approaching = adapter.approachFoodFish(17, controller.signal);
    await vi.waitFor(() => expect(bot.pathfinder.goto).toHaveBeenCalledOnce());
    controller.abort();

    await expect(approaching).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.pathfinder.stop).toHaveBeenCalled();
    movement.resolve();
    await flush();
    expect(bot.attack).not.toHaveBeenCalled();
  });

  it("rejects an exact food-fish entityGone without confirmed death and cleans listeners", async () => {
    const bot = new FakeBot();
    const cod = { id: 17, name: "cod", type: "mob", position: { x: 2, y: 64, z: 0 } };
    const cooldown = deferred();
    bot.entities["17"] = cod;
    bot.waitForTicks.mockReturnValueOnce(cooldown.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    const baselineDeadListeners = bot.listenerCount("entityDead");
    const baselineGoneListeners = bot.listenerCount("entityGone");
    const attacking = adapter.attackFoodFish(17, new AbortController().signal);
    await vi.waitFor(() => expect(bot.attack).toHaveBeenCalledWith(cod));

    delete bot.entities["17"];
    bot.emit("entityGone", cod);
    cooldown.resolve();

    await expect(attacking).rejects.toThrow("food fish disappeared without confirmed death");
    expect(bot.listenerCount("entityDead")).toBe(baselineDeadListeners);
    expect(bot.listenerCount("entityGone")).toBe(baselineGoneListeners);
    await flush();
    expect(bot.attack).toHaveBeenCalledOnce();
  });

  it.each([
    {
      kind: "hostile" as const,
      entity: { id: 7, name: "zombie", type: "hostile", position: { x: 2, y: 64, z: 2 } },
      expectedReason: "hostile survived attack limit",
    },
    {
      kind: "food fish" as const,
      entity: { id: 17, name: "cod", type: "mob", position: { x: 2, y: 64, z: 0 } },
      expectedReason: "food fish survived attack limit",
    },
  ])("fails closed after 64 $kind attack attempts and cleans listeners", async (testCase) => {
    const bot = new FakeBot();
    bot.entities[String(testCase.entity.id)] = testCase.entity;
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    const baselineDeadListeners = bot.listenerCount("entityDead");
    const baselineGoneListeners = bot.listenerCount("entityGone");
    const controller = new AbortController();
    bot.attack.mockImplementation(() => {
      if (bot.attack.mock.calls.length === 65) controller.abort();
    });
    const attacking =
      testCase.kind === "hostile"
        ? adapter.attackHostile(testCase.entity.id, controller.signal)
        : adapter.attackFoodFish(testCase.entity.id, controller.signal);

    await expect(attacking).rejects.toThrow(testCase.expectedReason);
    expect(bot.attack).toHaveBeenCalledTimes(64);
    expect(bot.waitForTicks).toHaveBeenCalledTimes(64);
    expect(bot.listenerCount("entityDead")).toBe(baselineDeadListeners);
    expect(bot.listenerCount("entityGone")).toBe(baselineGoneListeners);
  });

  it("aborts food-fish attack cooldown without a late second attack", async () => {
    const bot = new FakeBot();
    const cod = { id: 17, name: "cod", type: "mob", position: { x: 2, y: 64, z: 0 } };
    const tick = deferred();
    bot.entities["17"] = cod;
    bot.waitForTicks.mockReturnValueOnce(tick.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");

    const baselineDeadListeners = bot.listenerCount("entityDead");
    const baselineGoneListeners = bot.listenerCount("entityGone");
    const controller = new AbortController();
    const attacking = adapter.attackFoodFish(17, controller.signal);
    await vi.waitFor(() => expect(bot.attack).toHaveBeenCalledWith(cod));
    const listenersAttached =
      bot.listenerCount("entityDead") === baselineDeadListeners + 1 &&
      bot.listenerCount("entityGone") === baselineGoneListeners + 1;
    controller.abort();

    await expect(attacking).rejects.toMatchObject({ name: "AbortError" });
    expect(listenersAttached).toBe(true);
    expect(bot.listenerCount("entityDead")).toBe(baselineDeadListeners);
    expect(bot.listenerCount("entityGone")).toBe(baselineGoneListeners);
    tick.resolve();
    await flush();
    expect(bot.attack).toHaveBeenCalledOnce();
  });

  it("rejects an ID-reused hostile that was not present in the latest snapshot", async () => {
    const bot = new FakeBot();
    const zombie = { id: 7, name: "zombie", type: "hostile", position: { x: 2, y: 64, z: 2 } };
    bot.entities["7"] = zombie;
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");
    bot.entities["7"] = {
      id: 7,
      name: "husk",
      type: "hostile",
      position: { x: 3, y: 64, z: 3 },
    };

    await expect(adapter.attackHostile(7, new AbortController().signal)).rejects.toThrow(
      "no longer available",
    );
    expect(bot.attack).not.toHaveBeenCalled();
  });

  it("clears snapshot entity authorizations across a disconnect and reconnect", async () => {
    vi.useFakeTimers();
    const first = new FakeBot();
    first.entities["7"] = {
      id: 7,
      name: "zombie",
      type: "hostile",
      position: { x: 1, y: 64, z: 1 },
    };
    first.entities["8"] = {
      id: 8,
      name: "cod",
      type: "mob",
      position: { x: 2, y: 64, z: 0 },
    };
    const second = new FakeBot();
    createBot.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    first.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");
    first.emit("end", "lost");
    await vi.advanceTimersByTimeAsync(1_000);
    second.emit("spawn");
    await flush();

    await expect(adapter.attackHostile(7, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    await expect(adapter.attackFoodFish(8, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    await expect(adapter.approachFoodFish(8, new AbortController().signal)).rejects.toThrow(
      "snapshot",
    );
    vi.useRealTimers();
  });

  it("rejects the initial connect promise after the fifth retry and never starts a seventh bot", async () => {
    vi.useFakeTimers();
    const bots = Array.from({ length: 6 }, () => new FakeBot());
    for (const bot of bots) createBot.mockReturnValueOnce(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      bots[attempt]?.emit("end", "lost");
      const delay = [1000, 2000, 4000, 8000, 15000][attempt] ?? 0;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(createBot).toHaveBeenCalledTimes(attempt + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(createBot).toHaveBeenCalledTimes(attempt + 2);
    }
    bots[5]?.emit("end", "lost");

    await expect(connecting).rejects.toThrow("retries exhausted");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(createBot).toHaveBeenCalledTimes(6);
    vi.useRealTimers();
  });

  it("rejects a pre-spawn connect promise when explicitly disconnected", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();

    await adapter.disconnect();

    await expect(connecting).rejects.toMatchObject({ name: "AbortError" });
  });

  it("resolves an explicit connected disconnect despite stop, control, or end cleanup failures", async () => {
    const scenarios = [
      {
        name: "pathfinder stop",
        configure: (bot: FakeBot) =>
          bot.pathfinder.stop.mockImplementation(() => {
            throw new Error("stop failed");
          }),
      },
      {
        name: "control reset",
        configure: (bot: FakeBot) =>
          bot.clearControlStates.mockImplementation(() => {
            throw new Error("clear failed");
          }),
      },
      {
        name: "bot end",
        configure: (bot: FakeBot) =>
          bot.end.mockImplementation(() => {
            throw new Error("end failed");
          }),
      },
    ];

    for (const scenario of scenarios) {
      vi.useFakeTimers();
      createBot.mockReset();
      const bot = new FakeBot();
      scenario.configure(bot);
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const events: string[] = [];
      adapter.onEvent((event) => events.push(event.kind));
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      await expect(adapter.disconnect(), scenario.name).resolves.toBeUndefined();
      await expect(adapter.disconnect(), `${scenario.name} idempotent`).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(bot.clearControlStates, scenario.name).toHaveBeenCalled();
      expect(bot.end, scenario.name).toHaveBeenCalledOnce();
      expect(createBot, scenario.name).toHaveBeenCalledTimes(1);
      expect(events, scenario.name).toEqual(["connected", "disconnected"]);
      vi.useRealTimers();
    }
  });

  it("cleans partial bots and rejects after five retries when plugin setup always throws", async () => {
    vi.useFakeTimers();
    const bots = Array.from({ length: 6 }, () => new FakeBot());
    for (const bot of bots) {
      bot.loadPlugin.mockImplementation(() => {
        throw new Error("plugin setup failed");
      });
      bot.end.mockImplementation(() => {
        throw new Error("end also failed");
      });
      createBot.mockReturnValueOnce(bot);
    }
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    const rejected = expect(connecting).rejects.toThrow("retries exhausted");

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await vi.advanceTimersByTimeAsync([1000, 2000, 4000, 8000, 15000][attempt] ?? 0);
      expect(createBot).toHaveBeenCalledTimes(attempt + 2);
    }

    await rejected;
    for (const bot of bots) {
      expect(bot.end).toHaveBeenCalledOnce();
      expect(bot.eventNames()).toEqual(["error", "kicked"]);
      expect(() => bot.emit("error", new Error("late private stack"))).not.toThrow();
      expect(() => bot.emit("kicked", "late private rejection", false)).not.toThrow();
    }
    vi.useRealTimers();
  });

  it("detaches partial listeners after attach throws and lets the next attempt spawn", async () => {
    vi.useFakeTimers();
    const partial = new FakeBot();
    partial.throwOnEvent = "playerJoined";
    const succeeding = new FakeBot();
    createBot.mockReturnValueOnce(partial).mockReturnValueOnce(succeeding);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();

    expect(partial.listenerCount("chat")).toBe(0);
    expect(partial.listenerCount("playerJoined")).toBe(0);
    expect(partial.end).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    succeeding.emit("spawn");
    await expect(connecting).resolves.toBeUndefined();
    vi.useRealTimers();
  });

  it("shares recovery callers while the retry timer is pending and while its bot awaits spawn", async () => {
    vi.useFakeTimers();
    const first = new FakeBot();
    const retry = new FakeBot();
    createBot.mockReturnValueOnce(first).mockReturnValueOnce(retry);
    const adapter = createOwnedAdapter(config());
    const initial = adapter.connect();
    await flush();
    first.emit("spawn");
    await initial;
    first.emit("end", "lost");

    const waitingForTimer = adapter.connect();
    const sameTimerWait = adapter.connect();
    expect(createBot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(createBot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(createBot).toHaveBeenCalledTimes(2);

    const waitingForSpawn = adapter.connect();
    expect(createBot).toHaveBeenCalledTimes(2);
    retry.emit("spawn");

    await expect(Promise.all([waitingForTimer, sameTimerWait, waitingForSpawn])).resolves.toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    vi.useRealTimers();
  });

  it("rejects shared recovery waiters together on exhaustion or explicit disconnect", async () => {
    vi.useFakeTimers();
    const bots = Array.from({ length: 6 }, () => new FakeBot());
    for (const bot of bots) createBot.mockReturnValueOnce(bot);
    const adapter = createOwnedAdapter(config());
    const initial = adapter.connect();
    await flush();
    bots[0]?.emit("spawn");
    await initial;
    bots[0]?.emit("end", "lost");
    const firstWaiter = adapter.connect();
    const secondWaiter = adapter.connect();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await vi.advanceTimersByTimeAsync([1000, 2000, 4000, 8000, 15000][attempt] ?? 0);
      bots[attempt + 1]?.emit("end", "lost");
    }
    await expect(firstWaiter).rejects.toThrow("retries exhausted");
    await expect(secondWaiter).rejects.toThrow("retries exhausted");

    createBot.mockClear();
    const active = new FakeBot();
    createBot.mockReturnValue(active);
    const stopping = createOwnedAdapter(config());
    const started = stopping.connect();
    await flush();
    active.emit("spawn");
    await started;
    active.emit("end", "lost");
    const stoppingOne = stopping.connect();
    const stoppingTwo = stopping.connect();
    await stopping.disconnect();
    await expect(stoppingOne).rejects.toMatchObject({ name: "AbortError" });
    await expect(stoppingTwo).rejects.toMatchObject({ name: "AbortError" });
    vi.useRealTimers();
  });

  describe("approved ore digging", () => {
    async function fixture(held = "iron_pickaxe", name = "iron_ore") {
      const require = createRequire(import.meta.url);
      const registry = require("prismarine-registry")("1.21.5");
      const Item = require("prismarine-item")(registry);
      const Block = require("prismarine-block")(registry);
      const position = new Vec3(1, 65, 1);
      const ore = Block.fromStateId(registry.blocksByName[name].defaultState, 0);
      ore.position = position;
      const bot = new FakeBot();
      bot.entity.position = new Vec3(0, 64, 0);
      // Keep the real 1.21.5 selected-slot, heldItemChanged and dig packet behavior.
      const sdk: any = Object.assign(bot, {
        registry,
        version: "1.21.5",
        supportFeature: registry.supportFeature,
        swingArm: vi.fn(),
        _updateBlockState: () => bot.emit("blockUpdate:" + position, ore, { type: 0 }),
      });
      require("mineflayer/lib/plugins/inventory.js")(sdk, { hideErrors: true });
      require("mineflayer/lib/plugins/simple_inventory.js")(sdk);
      require("mineflayer/lib/plugins/digging.js")(sdk);
      sdk.digTime = () => 25;
      sdk.quickBarSlot = 0;
      sdk.inventory.updateSlot(36, new Item(registry.itemsByName[held].id, 1));
      sdk.inventory.updateSlot(37, new Item(registry.itemsByName.cooked_beef.id, 3));
      bot.blockAt.mockReturnValue(ore);
      bot.world.raycast.mockReturnValue(ore);
      inventoryEvidenceResponder(bot);
      const transport = bot._client.write;
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const packets = () =>
        transport.mock.calls.flatMap(([packet, body]) =>
          packet === "held_item_slot"
            ? ["hand:" + body.slotId]
            : packet === "block_dig"
              ? ["dig:" + body.status]
              : [],
        );
      const owner = new AbortController();
      const run = (approved?: string) =>
        adapter.getResourceEvidence().runAction(
          { kind: "dig_block", blockName: name, position },
          {
            taskLease: null,
            worldGeneration: 0,
            actionDeadlineAt: Date.now() + 5_000,
            isLive: () => true,
          },
          owner.signal,
          (signal) => adapter.digBlock(position, name, signal, approved),
        );
      return { bot, sdk, adapter, ore, run, packets, transport, owner };
    }

    // Translate the cave into two loaded 1.21.5 chunks. The right ore hides
    // the left one's center but leaves its front face exposed.
    async function obliqueVein() {
      const f = await fixture();
      const require = createRequire(import.meta.url);
      const World = require("prismarine-world")(f.sdk.registry);
      const Chunk = require("prismarine-chunk")(f.sdk.registry);
      const world = new World().sync;
      for (const z of [-1, 0])
        world.setColumn(0, z, new Chunk({ minY: -64, worldHeight: 384 }), false);
      const left = f.ore.position;
      const right = left.offset(1, 0, 0);
      for (const p of [left, right]) world.setBlockStateId(p, f.ore.stateId);
      const feet: Vec3 = left.offset(2.403, 0, -1.029);
      f.bot.entity.position = feet;
      f.bot.blockAt.mockImplementation((p) => world.getBlock(p));
      f.bot.world.raycast.mockImplementation(world.raycast.bind(world));
      const eyes = feet.offset(0, 1.62, 0);
      const firstHit = (point: Vec3) => {
        const delta = point.minus(eyes);
        return world.raycast(eyes, delta.scaled(1 / delta.norm()), delta.norm())?.position;
      };
      return { ...f, left, right, world, firstHit };
    }

    it("collects nearby loaded ore independently of the broad search page", async () => {
      const f = await obliqueVein();
      const calls = f.bot.blockAt.mock.calls.length;
      const ores = f.adapter.nearbyOreBlocks();
      expect(ores.map((b) => b.position)).toEqual([f.left, f.right]);
      expect(f.bot.blockAt.mock.calls.length - calls).toBeLessThan(1000);
      expect(f.packets()).toEqual([]);
    });

    it("only identifies the bot when the live SDK registry contains that exact player object", async () => {
      const { bot, adapter } = await fixture();
      const own = Object.assign(bot.entity, { id: 18, name: "player", type: "player" });
      expect(adapter.currentBotEntityId()).toBeUndefined();
      bot.entities["18"] = { ...own };
      expect(adapter.currentBotEntityId()).toBeUndefined();
      bot.entities["18"] = own;
      expect(adapter.currentBotEntityId()).toBe(18);
      expect((await adapter.snapshot("TestOwner")).nearbyEntities).toContainEqual({
        id: 18,
        kind: "player",
        position: own.position,
      });
      delete bot.entities["18"];
      expect(adapter.currentBotEntityId()).toBeUndefined();
    });

    it("targets an exposed ore face when the neighboring ore hides its center", async () => {
      const f = await obliqueVein();
      expect(f.firstHit(f.left.offset(0.5, 0.5, 0.5))).toEqual(f.right);
      expect(f.adapter.canSeeTarget(f.right)).toBe(true);
      expect(f.adapter.canSeeTarget(f.left)).toBe(true);
      await f.run("iron_pickaxe");
      expect(f.bot.lookAt).toHaveBeenCalledOnce();
      expect(f.firstHit(f.sdk.lookAt.mock.calls[0][0])).toEqual(f.left);
      expect(f.packets()).toEqual(["hand:0", "dig:0", "dig:2"]);
    });

    // Relative offsets of the visible top strip recorded at a natural deep gold vein.
    // Replay ray hits only. No world coordinates or saved chunks enter the suite.
    async function exposedGold() {
      const f = await fixture("iron_pickaxe", "deepslate_gold_ore");
      const target = f.ore.position as Vec3;
      f.bot.entity.position = target.offset(1.528, 1, 3.377);
      const blocker = { position: target.offset(1, 1, 2) };
      const corner = target.offset(0.1, 0.98, 0.9);
      const ray = (origin: Vec3, dir: Vec3, range: number) =>
        origin.plus(dir.scaled(range)).distanceTo(corner) < 1e-6 ? f.ore : blocker;
      f.sdk.world.raycast.mockImplementation(ray);
      return { ...f, target, corner, blocker };
    }

    it("uses a visible gold corner with bounded rays and rechecks the exact aim", async () => {
      const f = await exposedGold();
      expect(f.adapter.canSeeTarget(f.target)).toBe(true);
      expect(f.bot.world.raycast.mock.calls.length).toBeLessThanOrEqual(28);
      await f.run("iron_pickaxe");
      expect(f.sdk.lookAt.mock.calls[0][0].distanceTo(f.corner)).toBeLessThan(1e-6);
      expect(f.packets()).toEqual(["hand:0", "dig:0", "dig:2"]);
    });

    it("does not switch to another visible point after the approved corner is lost", async () => {
      const f = await exposedGold();
      f.bot.lookAt.mockImplementationOnce(async () => {
        f.sdk.world.raycast.mockImplementation((origin: Vec3, dir: Vec3, range: number) =>
          origin.plus(dir.scaled(range)).distanceTo(f.corner) < 1e-6 ? f.blocker : f.ore,
        );
      });
      await expect(f.run("iron_pickaxe")).rejects.toThrow("out of reach");
      expect(f.bot.lookAt).toHaveBeenCalledOnce();
      expect(f.packets()).toEqual([]);
    });

    it("rejects a corner hit across a missing cell between two legacy ray samples", async () => {
      const f = await exposedGold();
      const missing = f.target.offset(0, 2, 2);
      f.sdk.blockAt.mockImplementation((point: Vec3) => (point.equals(missing) ? null : f.ore));
      expect(f.adapter.canSeeTarget(f.target)).toBe(false);
      await expect(f.run("iron_pickaxe")).rejects.toThrow("out of reach");
      expect(f.packets()).toEqual([]);
    });

    it("bounds fully blocked probes and never samples a non-ore corner", async () => {
      const f = await exposedGold();
      f.bot.world.raycast.mockReturnValue(f.blocker);
      expect(f.adapter.canSeeTarget(f.target)).toBe(false);
      expect(f.bot.world.raycast.mock.calls.length).toBeLessThanOrEqual(28);
      f.bot.world.raycast.mockClear();
      f.bot.blockAt.mockReturnValue({ ...f.ore, name: "deepslate" });
      expect(f.adapter.canSeeTarget(f.target)).toBe(false);
      expect(f.bot.world.raycast).toHaveBeenCalledOnce();
    });

    it.each(["wall", "unknown", "range"] as const)(
      "does not target oblique ore through a %s boundary",
      async (reason) => {
        const f = await obliqueVein();
        if (reason === "wall")
          for (const offset of [
            [0, 0, -1],
            [0, 1, 0],
          ])
            f.world.setBlockStateId(
              f.left.offset(...offset),
              f.sdk.registry.blocksByName.stone.defaultState,
            );
        if (reason === "unknown")
          f.bot.blockAt.mockImplementation((p) =>
            (p as Vec3).z === 0 ? null : f.world.getBlock(p),
          );
        if (reason === "range") f.bot.entity.position = f.left.offset(0.5, 0, -4.5);
        expect(f.adapter.canSeeTarget(f.left)).toBe(false);
        await expect(f.run("iron_pickaxe")).rejects.toThrow("out of reach");
        expect(f.packets()).toEqual([]);
      },
    );

    it.each(["start", "swing"])(
      "handles a synchronous owner stop during the first %s callback",
      async (stage) => {
        const f = await fixture();
        if (stage === "swing") f.sdk.swingArm.mockImplementationOnce(() => f.owner.abort());
        else {
          const send = f.transport.getMockImplementation()!;
          f.transport.mockImplementation((name, body) => {
            if (name === "block_dig" && body.status === 0) f.owner.abort();
            return send(name, body);
          });
        }
        await expect(f.run("iron_pickaxe")).rejects.toThrow();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(f.packets()).toEqual(["hand:0", "dig:0", "dig:1"]);
        expect(f.bot.end).not.toHaveBeenCalled();
        expect(f.sdk.targetDigBlock).toBeNull();
      },
    );

    it.each([
      ["iron_pickaxe", "iron_ore", 750],
      ["iron_pickaxe", "deepslate_iron_ore", 1150],
      ["stone_pickaxe", "iron_ore", 1150],
      ["iron_pickaxe", "coal_ore", 750],
    ] as const)(
      "uses SDK mining speed for %s on %s without changing the world block",
      async (held, name, expected) => {
        const f = await fixture(held, name);
        const original = f.ore.material;
        const times: number[] = [];
        f.sdk.digTime = (block: typeof f.ore) => {
          const tool = f.sdk.heldItem.type;
          times.push(
            block.digTime(tool, false, false, false),
            block.digTime(tool, false, true, false),
          );
          return 25;
        };
        await f.run(held);
        expect(f.ore.material).toBe(original);
        expect(f.sdk.registry.blocksByName[name].material).toBe(original);
        expect(times[0]).toBe(expected);
        expect(times[1]).toBeGreaterThan(expected);
      },
    );

    it("stops a pending preview look without dropping the session or digging", async () => {
      const f = await fixture();
      const turn = deferred<void>();
      f.bot.lookAt.mockImplementationOnce(async () => {
        await turn.promise;
        return undefined;
      });
      const owner = new AbortController();
      const { yaw, pitch } = f.bot.entity;
      const pending = f.adapter.lookAt(f.ore.position, owner.signal);
      await vi.waitFor(() => expect(f.bot.lookAt).toHaveBeenCalledOnce());
      owner.abort();
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      turn.resolve();
      await flush();
      expect(f.bot.look).toHaveBeenCalledExactlyOnceWith(yaw, pitch, true);
      expect(f.bot.end).not.toHaveBeenCalled();
      expect(f.packets()).toEqual([]);
      expect(f.adapter.currentMainHand()).toBe("iron_pickaxe");
    });

    it("refuses ore without an approval even when the right pickaxe is already selected", async () => {
      const f = await fixture();
      await expect(f.run()).rejects.toThrow(ORE_CONFIRM_REQUIRED);
      expect(f.packets()).toEqual([]);
    });

    it.each([
      ["cooked_beef", "iron_ore", "iron_pickaxe"],
      ["cooked_beef", "coal_ore", "cooked_beef"],
      ["golden_pickaxe", "iron_ore", "golden_pickaxe"],
      ["stone_pickaxe", "deepslate_diamond_ore", "stone_pickaxe"],
      ["iron_pickaxe", "ancient_debris", "iron_pickaxe"],
      ["diamond_pickaxe", "iron_ore", "iron_pickaxe"],
    ])("rejects %s for %s when approved for %s", async (held, ore, approved) => {
      const f = await fixture(held, ore);
      await expect(f.run(approved)).rejects.toThrow(ORE_TOOL_REQUIRED);
      expect(f.packets()).toEqual([]);
    });

    it.each(["hand", "block", "visibility", "world"] as const)(
      "rechecks %s after the final look before sending any dig packet",
      async (change) => {
        const f = await fixture();
        f.bot.lookAt.mockImplementationOnce(async () => {
          if (change === "hand") f.bot._client.emit("held_item_slot", { slot: 1 });
          if (change === "block") f.bot.blockAt.mockReturnValue({ ...f.ore, name: "stone" });
          if (change === "visibility") f.bot.world.raycast.mockReturnValue(null);
          if (change === "world") f.bot.game.dimension = "the_nether";
        });
        await expect(f.run("iron_pickaxe")).rejects.toThrow();
        expect(f.bot.lookAt).toHaveBeenCalledOnce();
        expect(f.packets()).toEqual([]);
      },
    );

    it("reasserts the selected hotbar slot immediately before starting and only looks once", async () => {
      const f = await fixture("diamond_pickaxe", "ancient_debris");
      const listeners = f.bot.listenerCount("heldItemChanged");
      await f.run("diamond_pickaxe");
      expect(f.packets()).toEqual(["hand:0", "dig:0", "dig:2"]);
      expect(f.bot.lookAt).toHaveBeenCalledOnce();
      expect(f.bot.listenerCount("heldItemChanged")).toBe(listeners);
    });

    it("fails closed when the slot is corrected during the final selection write", async () => {
      const f = await fixture();
      const send = f.transport.getMockImplementation()!;
      f.transport.mockImplementation((name, body) => {
        if (name === "held_item_slot") f.bot._client.emit("held_item_slot", { slot: 1 });
        return send(name, body);
      });
      await expect(f.run("iron_pickaxe")).rejects.toThrow(ORE_TOOL_REQUIRED);
      expect(f.packets()).toEqual(["hand:0"]);
    });

    it("stops when the pickaxe disappears during the SDK's first synchronous swing", async () => {
      const f = await fixture();
      f.sdk.swingArm.mockImplementationOnce(() => f.sdk.inventory.updateSlot(36, null));
      await expect(f.run("iron_pickaxe")).rejects.toThrow(ORE_TOOL_REQUIRED);
      expect(f.adapter.currentMainHand()).toBeUndefined();
      expect(f.packets()).toEqual(["hand:0", "dig:0", "dig:1"]);
      expect(f.bot.end).not.toHaveBeenCalled();
    });

    it("does not interrupt a dig for an unrelated inventory update", async () => {
      const f = await fixture();
      f.sdk.swingArm.mockImplementationOnce(() => f.sdk._setSlot(37, null));
      await f.run("iron_pickaxe");
      expect(f.adapter.currentMainHand()).toBe("iron_pickaxe");
      expect(f.packets()).toEqual(["hand:0", "dig:0", "dig:2"]);
    });

    it("cancels instead of finishing after the server switches back to food mid-dig", async () => {
      const f = await fixture();
      const listeners = f.bot.listenerCount("heldItemChanged");
      f.sdk.swingArm.mockImplementationOnce(() =>
        queueMicrotask(() => f.bot._client.emit("held_item_slot", { slot: 1 })),
      );
      await expect(f.run("iron_pickaxe")).rejects.toThrow(ORE_TOOL_REQUIRED);
      expect(f.adapter.currentMainHand()).toBe("cooked_beef");
      expect(f.packets()).toEqual(["hand:0", "dig:0", "dig:1"]);
      expect(f.bot.listenerCount("heldItemChanged")).toBe(listeners);
      expect(f.bot.end).not.toHaveBeenCalled();
    });
  });

  it("rechecks a block name before digging and stops a running path when aborted", async () => {
    const bot = new FakeBot();
    let finishPath: (() => void) | undefined;
    bot.pathfinder.goto.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishPath = resolve;
        }),
    );
    bot.blockAt.mockReturnValue({ name: "dirt" });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal),
    ).rejects.toThrow("does not match");

    const controller = new AbortController();
    const moving = adapter.moveTo({ x: 10, y: 64, z: 10 }, controller.signal);
    await flush();
    controller.abort();
    finishPath?.();
    await expect(moving).rejects.toMatchObject({ name: "AbortError" });

    expect(bot.pathfinder.stop).toHaveBeenCalled();
    expect(bot.clearControlStates).toHaveBeenCalled();
  });

  it.each(["move", "follow"] as const)(
    "rejects a resolved empty %s path that stopped short and clears residual movement",
    async (kind) => {
      const bot = new FakeBot();
      const target = { x: 183, y: 63, z: 120 };
      bot.entity.position = { x: 561.5, y: 14, z: 173.5 };
      bot.players.TestOwner = {
        entity: { id: 1, name: "player", type: "player", position: target },
      };
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      // mineflayer-pathfinder resolves goto on empty paths, including noPath.
      const signal = new AbortController().signal;
      const travel =
        kind === "move"
          ? adapter.moveTo(target, signal)
          : adapter.followOwner("TestOwner", 2, signal);
      await expect(travel).rejects.toThrow("without a confirmed arrival");
      expect(bot.pathfinder.stop).toHaveBeenCalledOnce();
      expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null);
      expect(bot.clearControlStates).toHaveBeenCalledOnce();
      expect(bot.end).not.toHaveBeenCalled();
    },
  );

  describe("private dry exploration corridors", () => {
    const cell = (x: number, z = 0) => ({ x, y: 64, z });
    async function dryFixture() {
      const bot = new FakeBot();
      bot.blockAt.mockImplementation((v) => {
        const p = v as Vec3;
        return p.y === 63
          ? { name: "stone", type: 1, boundingBox: "block", position: p }
          : { name: "air", type: 0, boundingBox: "empty", position: p };
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      bot.pathfinder.setMovements.mockClear();
      const controller = new AbortController();
      return { bot, adapter, controller, signal: controller.signal };
    }
    describe("camp pickup stop", () => {
      async function pickupFixture(dx = 1, dz = 0) {
        const fixture = await dryFixture();
        const { bot, adapter, signal } = fixture;
        const controls = new Set<string>();
        bot.setControlState.mockImplementation((key: string, down: boolean) => {
          if (down) controls.add(key);
          else controls.delete(key);
        });
        bot.clearControlStates.mockImplementation(() => controls.clear());
        const configured = Object.assign(bot, {
          getControlState: (key: string) => controls.has(key),
          jumpQueued: false,
          physicsEnabled: true,
          physics: {
            movementSpeedAttribute: "speed",
            defaultSlipperiness: 0.6,
            sneakSpeed: 0.3,
            playerHalfWidth: 0.3,
          },
        });
        const speed = { value: 0.10000000149, modifiers: [] };
        const entity = Object.assign(bot.entity, {
          width: 0.6,
          yaw: Math.atan2(-dx, -dz),
          velocity: { x: 0, y: -0.0784, z: 0 },
          onGround: true,
          isCollidedHorizontally: false,
          isInWater: false,
          isInLava: false,
          effects: {},
          attributes: { speed },
        });
        const finder = Object.assign(bot.pathfinder, {
          goal: null as unknown,
          isMoving: () => false,
          isMining: () => false,
          isBuilding: () => false,
        });
        const target = cell(dx, dz);
        const feet = { x: 0.5 + dx * 0.82, y: 64, z: 0.5 + dz * 0.82 };
        const item = {
          x: feet.x + dx * 1.44 + dz * 0.6,
          y: 64,
          z: feet.z + dz * 1.44 + dx * 0.6,
        };
        const stop = {
          begin: vi.fn(() => performance.now() + 245),
          sample: vi.fn<() => typeof item | undefined>(() => item),
          applied: vi.fn(),
        };
        const walk = (mode = "ok") => {
          finder.goto.mockImplementationOnce(async (goal) => {
            entity.position = feet;
            finder.goal = goal;
            bot.emit("goal_reached", mode === "wrong" ? {} : goal);
            if (mode !== "busy") finder.goal = null;
          });
          return adapter.moveTo(target, signal, [cell(0), target], undefined, undefined, stop);
        };
        return { ...fixture, bot: configured, controls, speed, entity, feet, item, stop, walk };
      }

      it.each([
        "settled",
        "early",
        "revoke",
        "abort",
        "wall",
        "turn",
        "threshold",
        "exception",
        "lost-key",
        "invalid",
        "unsupported",
      ] as const)("holds the camp centre and clears the controls on %s", async (mode) => {
        const { bot, adapter, signal, controller, controls, entity } = await pickupFixture(0, 1);
        const c = cell(0);
        const origin = { x: 0.66, y: 64, z: 0.5 };
        entity.position = { ...origin };
        let safe = true;
        let wall = true;
        Object.assign(bot.physics, { negligeableVelocity: mode === "unsupported" ? 0.005 : 0.003 });
        bot.blockAt.mockImplementation((position) => {
          const p = position as Vec3;
          if (p.y === 63) return { name: "dirt", type: 1, boundingBox: "block", position: p };
          if (wall && p.z === 1)
            return { name: "oak_log", type: 4, boundingBox: "block", position: p };
          return { name: "air", type: 0, boundingBox: "empty", position: p };
        });
        const before = bot.listenerCount("physicsTick");
        const go = adapter.moveTo(
          c,
          signal,
          mode === "invalid" ? [c, cell(0, 1)] : [c],
          "camp_post",
          undefined,
          undefined,
          {
            origin,
            safe: () => {
              if (mode === "exception" && !safe) throw new Error("lost observation");
              return safe;
            },
          },
        );
        const outcome = go.then(
          () => "completed",
          () => "stopped",
        );
        await flush();
        if (mode === "invalid" || mode === "unsupported") {
          expect(await outcome).toBe("stopped");
          expect(bot.look).not.toHaveBeenCalled();
        } else {
          expect(bot.look).toHaveBeenCalledWith(Math.PI, 0, true);
          expect(controls).toEqual(new Set(["forward", "sneak"]));
          let velocity = 0;
          for (let tick = 1; tick <= 8; tick++) {
            if (mode === "settled") expect(controls.has("forward")).toBe(tick <= 3);
            if (tick === 2) {
              if (mode === "abort") controller.abort();
              if (mode === "revoke") safe = false;
              if (mode === "turn") entity.yaw = 0;
              if (mode === "wall") wall = false;
              if (mode === "threshold") Object.assign(bot.physics, { negligeableVelocity: 0.005 });
              if (mode === "exception") safe = false;
              if (mode === "lost-key") controls.delete("sneak");
            }
            if (velocity < 0.003) velocity = 0;
            if (mode !== "early" && controls.has("forward")) velocity += 0.0294;
            entity.position.z += velocity;
            entity.velocity.z = velocity *= 0.546;
            bot.emit("physicsTick");
            // The SDK can emit more physics ticks in this stack, before any promise cleanup.
            if (tick === 2 && mode !== "settled" && mode !== "early") {
              expect(controls.size).toBe(0);
              expect(bot.listenerCount("physicsTick")).toBe(before);
              bot.emit("physicsTick");
              expect(controls.size).toBe(0);
            }
            if (mode !== "settled" && controls.size === 0) break;
          }
          expect(await outcome).toBe(mode === "settled" ? "completed" : "stopped");
          if (mode === "settled") expect(entity.position.z).toBeCloseTo(0.68848, 4);
        }
        expect(controls.size).toBe(0);
        expect(bot.listenerCount("physicsTick")).toBe(before);
        expect(bot.pathfinder.goto).not.toHaveBeenCalled();
      });

      it.each([
        "entry",
        "plain",
        "turned",
        "speed",
        "moving",
        "changed",
        "reset_before",
        "reset_during",
        "busy",
        "aborted",
      ] as const)(
        "eases one SDK forward tick, without steering or repeating the move (%s)",
        async (mode) => {
          const { adapter, bot, signal, controller, controls, entity, speed } = await pickupFixture(
            0,
            -1,
          );
          const start = cell(0),
            to = cell(0, -1);
          entity.position = { x: 0.49, y: 64, z: 0.355 };
          if (mode === "turned") entity.yaw = Math.PI / 2;
          if (mode === "speed") speed.value = 0.14;
          if (mode === "moving") entity.velocity.z = -0.04;
          const live = vi.fn(() => true);
          const initial = bot.listenerCount("physicsTick");
          let first = false,
            second = false;
          bot.pathfinder.goto.mockImplementationOnce(async (goal) => {
            Object.assign(bot.pathfinder, { goal });
            bot.emit("goal_updated", goal, false);
            bot.emit("physicsTick");
            expect(controls.size).toBe(0);
            controls.add("forward");
            if (mode === "reset_before") bot.emit("path_reset", "block_updated");
            if (mode === "changed") Object.assign(bot.pathfinder, { goal: {} });
            if (mode === "busy") controls.add("jump");
            bot.emit("physicsTick");
            first = controls.has("sneak");
            if (mode === "reset_during") {
              bot.emit("path_reset", "block_updated");
              expect(controls.has("sneak")).toBe(false);
            }
            if (mode === "aborted") {
              controller.abort();
              return;
            }
            bot.emit("physicsTick");
            second = controls.has("sneak");
            expect(controls.has("forward")).toBe(true);
            entity.position = { x: 0.49, y: 64, z: -0.335 };
            Object.assign(bot.pathfinder, { goal: null });
          });
          const result = adapter.moveTo(
            to,
            signal,
            [start, to],
            mode === "plain" ? undefined : "camp_entry",
            live,
          );
          if (mode === "aborted") await expect(result).rejects.toThrow();
          else await result;
          expect(first).toBe(mode === "entry" || mode === "aborted" || mode === "reset_during");
          expect(second).toBe(false);
          expect(
            bot.setControlState.mock.calls.filter(([k, v]) => v === true && k !== "sneak"),
          ).toHaveLength(0);
          expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
          expect(bot.listenerCount("physicsTick")).toBe(initial);
          expect(controls.has("sneak")).toBe(false);
        },
      );

      it.each([
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const)("holds forward for one tick only along %i,%i", async (dx, dz) => {
        const { bot, controls, feet, stop, walk } = await pickupFixture(dx, dz);
        const listeners = ["move", "physicsTick", "goal_reached"].map((e) => bot.listenerCount(e));
        const moving = walk();
        await settleMicrotasks();
        expect([...controls]).toEqual(["sneak", "forward"]);
        bot.emit("move");
        expect(controls.has("sneak")).toBe(true);
        feet.x += dx * 0.0294;
        feet.z += dz * 0.0294;
        bot.emit("physicsTick");
        expect([...controls]).toEqual(["sneak"]);
        bot.emit("move");
        expect(controls.size).toBe(0);
        stop.sample.mockReturnValue(undefined);
        bot.emit("physicsTick");
        await moving;
        expect(stop.begin).toHaveBeenCalledOnce();
        expect(stop.applied).toHaveBeenCalledOnce();
        expect(stop.sample.mock.calls.length).toBeGreaterThanOrEqual(3);
        expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
        expect(["move", "physicsTick", "goal_reached"].map((e) => bot.listenerCount(e))).toEqual(
          listeners,
        );
      });

      it.each([
        "wrong",
        "busy",
        "yaw",
        "moving",
        "speed",
        "near",
        "far",
        "side",
        "center",
        "late",
        "gone",
      ])("skips unsupported arrival %s", async (mode) => {
        const { bot, feet, item, speed, entity, stop, walk } = await pickupFixture();
        if (mode === "yaw") entity.yaw = 0;
        if (mode === "moving") entity.velocity.z = 0.001;
        if (mode === "speed") speed.value = 0.11;
        if (mode === "near") item.x = feet.x + 1.424;
        if (mode === "far") item.x = feet.x + 1.446;
        if (mode === "side") item.z = feet.z + 1.391;
        if (mode === "center") {
          feet.x = 1.43;
          item.x = feet.x + 1.44;
        }
        if (mode === "late") stop.begin.mockImplementation(() => performance.now() + 40);
        if (mode === "gone") stop.sample.mockReturnValue(undefined);
        await walk(mode);
        expect(bot.setControlState).not.toHaveBeenCalled();
        expect(stop.applied).not.toHaveBeenCalled();
      });

      it("stops before the next physics step when the entry veto arrives after forward is set", async () => {
        const { bot, adapter, controls, entity, signal } = await pickupFixture(0, -1);
        const to = cell(0, -1);
        entity.position = { x: 0.49, y: 64, z: 0.355 };
        let safe = true;
        let held: boolean | undefined;
        bot.pathfinder.goto.mockImplementationOnce(async (goal) => {
          Object.assign(bot.pathfinder, { goal });
          bot.emit("goal_updated", goal, false);
          controls.add("forward");
          safe = false;
          bot.emit("physicsTick");
          held = controls.has("forward") || controls.has("sneak");
          safe = true;
        });
        await expect(
          adapter.moveTo(to, signal, [cell(0), to], "camp_entry", () => safe),
        ).rejects.toThrow();
        expect(held).toBe(false);
        expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null);
      });

      it.each([
        "plain",
        "missing",
        "modified",
        "ambiguous",
        "fallback",
        "version",
        "mining_only",
        "wrong_speed",
        "wrong_protocol",
      ])("checks the protocol and physics speed keys for 1.21.5 (%s)", async (mode) => {
        const { bot, entity, speed, controls, stop, walk } = await pickupFixture();
        const require = createRequire(import.meta.url);
        const data = require("minecraft-data")("1.21.5");
        const physics = require("prismarine-physics").Physics(data, {});
        const packet = data.protocol.play.toClient.types.packet_entity_update_attributes;
        const names = packet[1][1].type[1].type[1][0].type[1].mappings;
        // Verify a decoded wire ID, not the label that happens to say speed.
        const index = data.attributesArray.findIndex(
          (a: { resource: string }) => a.resource === "minecraft:movement_speed",
        );
        expect(index).toBe(21);
        expect(names[19]).toBe("generic.movement_speed");
        const key = names[index];
        expect(key).toBe("generic.scale");
        const decoder = require("minecraft-protocol").createDeserializer({
          state: "play",
          version: "1.21.5",
        });
        const update = decoder.parsePacketBuffer(
          Buffer.from("7c0101153fb99999a000000000", "hex"),
        ).data;
        expect(update.name).toBe("entity_update_attributes");
        expect(update.params.properties[0]).toMatchObject({
          key,
          value: Math.fround(0.1),
          modifiers: [],
        });
        expect(physics.movementSpeedAttribute).toBe("minecraft:movement_speed");
        if (mode === "fallback") physics.playerSpeed = 0.12;
        const registry = require("prismarine-registry")("1.21.5");
        Object.assign(bot, {
          version: mode === "version" ? "1.20" : "1.21.5",
          physics,
          registry:
            mode === "wrong_protocol" ? { ...registry, version: { version: 769 } } : registry,
        });
        Object.assign(entity, {
          attributes: {
            ...(mode === "mining_only" || mode === "wrong_speed"
              ? { [names[19]]: speed }
              : mode === "plain"
                ? { [names[19]]: { value: 0, modifiers: [] } }
                : {}),
            ...(mode === "missing" || mode === "mining_only"
              ? {}
              : {
                  [String(key)]:
                    mode === "modified"
                      ? { ...speed, modifiers: [{}] }
                      : mode === "wrong_speed"
                        ? { ...speed, value: 0.13 }
                        : speed,
                }),
            ...(mode === "ambiguous" ? { [physics.movementSpeedAttribute]: speed } : {}),
          },
        });
        const walking = walk();
        await settleMicrotasks();
        const active = [...controls];
        stop.sample.mockReturnValue(undefined);
        bot.emit("physicsTick");
        await walking;
        expect(active).toEqual(mode === "plain" ? ["sneak", "forward"] : []);
      });

      it("allows a small heading offset with room for all lateral glide", async () => {
        const { bot, entity, feet, stop, controls, walk } = await pickupFixture();
        feet.z -= 0.029906;
        entity.yaw = Math.atan2(-0.179197, -0.029906);
        const moving = walk();
        await settleMicrotasks();
        expect(controls.has("forward")).toBe(true);
        stop.sample.mockReturnValue(undefined);
        bot.emit("physicsTick");
        await moving;
        expect(stop.applied).toHaveBeenCalledOnce();
      });

      it("keeps sneak through the position event even if collection arrives on the first tick", async () => {
        const { bot, stop, feet, controls, walk } = await pickupFixture();
        const moving = walk();
        await settleMicrotasks();
        stop.sample.mockReturnValue(undefined);
        feet.x += 0.0294;
        bot.emit("physicsTick");
        const beforePacket = [...controls];
        bot.emit("move");
        await moving;
        expect(beforePacket).toEqual(["sneak"]);
        expect(controls.size).toBe(0);
        expect(stop.applied).toHaveBeenCalledOnce();
      });

      it("clears a stalled input at the shared deadline without claiming a tick", async () => {
        const { bot, stop, controls, walk } = await pickupFixture();
        vi.useFakeTimers();
        try {
          stop.begin.mockImplementation(() => performance.now() + 210);
          const moving = walk();
          await settleMicrotasks();
          expect(controls.has("forward")).toBe(true);
          await vi.advanceTimersByTimeAsync(210);
          await moving;
          bot.emit("physicsTick");
          expect(controls.size).toBe(0);
          expect(stop.applied).not.toHaveBeenCalled();
        } finally {
          vi.useRealTimers();
        }
      });

      it("does not count a navigation reset as a physical tick", async () => {
        const { bot, stop, controls, walk } = await pickupFixture();
        const moving = walk();
        await settleMicrotasks();
        bot.emit("goal_updated", {});
        expect(controls.size).toBe(0);
        expect(stop.applied).not.toHaveBeenCalled();
        await expect(moving).rejects.toThrow();
      });

      it("ignores the option on an approach or a longer corridor", async () => {
        const { bot, adapter, signal, stop } = await pickupFixture();
        for (const n of [1, 2]) {
          bot.entity.position = cell(0);
          bot.pathfinder.goto.mockImplementationOnce(async (goal) => {
            Object.assign(bot.pathfinder, { goal });
            bot.entity.position = { x: n + 0.32, y: 64, z: 0.5 };
            bot.emit("goal_reached", goal);
            Object.assign(bot.pathfinder, { goal: null });
          });
          const route = n === 1 ? [cell(0), cell(1)] : [cell(0), cell(1), cell(2)];
          await adapter.moveTo(
            cell(n),
            signal,
            route,
            undefined,
            n === 1 ? () => true : undefined,
            stop,
          );
        }
        expect(stop.begin).not.toHaveBeenCalled();
      });

      it.each(["abort", "unsafe"])("releases immediately on %s", async (reason) => {
        const { bot, controls, controller, stop, walk } = await pickupFixture();
        const moving = walk();
        await settleMicrotasks();
        expect(controls.has("forward")).toBe(true);
        if (reason === "abort") controller.abort();
        else {
          stop.sample.mockImplementation(() => {
            throw new Error("unsafe");
          });
          bot.emit("physicsTick");
        }
        expect(controls.size).toBe(0);
        await expect(moving).rejects.toThrow();
        bot.emit("physicsTick");
        expect(controls.size).toBe(0);
      });
    });

    it("revokes the pending terrain restart when the adapter loses the walk", async () => {
      const { bot, adapter, signal } = await dryFixture();
      const navigation = await import("../../src/minecraft/explorationNavigation.js");
      const notice = vi.spyOn(navigation, "noteCorridorReset");
      const reasons: unknown[] = [];
      bot.pathfinder.goto.mockImplementationOnce(async (goal) => {
        const finder = bot.pathfinder;
        const clearAfter = (change: () => void) => {
          bot.emit("path_reset", "block_updated");
          const index = notice.mock.calls.length;
          change();
          reasons.push(
            ...notice.mock.calls
              .slice(index)
              .filter(([walk]) => walk === goal)
              .map(([, reason]) => reason),
          );
        };
        clearAfter(() => bot.emit("goal_updated", goal));
        clearAfter(() => bot.emit("path_stop"));
        clearAfter(() => finder.setMovements(finder.movements));
        clearAfter(() => finder.stop());
        clearAfter(() => Reflect.apply(finder.getPathTo, finder, [finder.movements, {}]));
        bot.entity.position = cell(2);
      });
      try {
        await adapter.moveTo(cell(2), signal, [cell(0), cell(1), cell(2)]);
        expect(reasons).toEqual(["goal_updated", "path_stop", "reset", "reset", "reset"]);
        expect(notice.mock.calls.at(-1)?.[1]).toBe("released");
      } finally {
        notice.mockRestore();
      }
    });

    it("explains an empty re-search without copying private SDK properties", async () => {
      const { bot, adapter, signal } = await dryFixture();
      const route = [cell(0), cell(1, 1), cell(2, 1)];
      bot.pathfinder.goto.mockImplementationOnce(async (goal) => {
        const context = { goal };
        bot.emit("path_update", {
          status: "success",
          path: [cell(1, 1), cell(2, 1)],
          context,
          visitedNodes: 2,
          generatedNodes: 3,
        });
        bot.entity.position = cell(0, 1);
        bot.emit("path_reset", "chunk_loaded");
        bot.emit("path_update", {
          status: "noPath",
          path: [],
          context: { goal, privateString: "do-not-copy" },
          visitedNodes: 1,
          generatedNodes: 1,
        });
      });
      const error: unknown = await adapter
        .moveTo(cell(2, 1), signal, route)
        .catch((reason: unknown) => reason);
      expect(error).toMatchObject({ name: "NavigationArrivalNotConfirmed" });
      if (!(error instanceof Error) || typeof error.cause !== "string")
        throw new Error("missing corridor trace");
      expect(error.cause).not.toContain("do-not-copy");
      expect(JSON.parse(error.cause)).toMatchObject({
        updates: 2,
        searches: 2,
        first: { status: "success", feet: "start" },
        last: { status: "noPath", feet: "corner", visitedNodes: 1, generatedNodes: 1 },
        resets: { chunk_loaded: 1 },
        lastReset: { reason: "chunk_loaded", afterUpdates: 1, feet: "corner" },
      });
      expect(bot.listenerCount("path_reset")).toBe(0);
    });

    it("advances partial dry probes without resetting live navigation", async () => {
      const { bot, adapter, signal } = await dryFixture();
      bot.pathfinder.getPathFromTo.mockReturnValueOnce(
        (function* () {
          yield { result: { status: "partial", path: [] } };
          yield { result: { status: "success", path: [cell(1), cell(2)] } };
        })() as ReturnType<typeof bot.pathfinder.getPathFromTo>,
      );
      expect(await adapter.probeDryPath(cell(0), cell(2), signal)).toEqual([
        cell(0),
        cell(1),
        cell(2),
      ]);
      expect(bot.pathfinder.getPathFromTo).toHaveBeenCalledWith(
        expect.objectContaining({ canDig: false, scafoldingBlocks: [] }),
        expect.anything(),
        expect.any(GoalBlock),
        expect.objectContaining({ optimizePath: false, timeout: 200 }),
      );
      expect(bot.pathfinder.getPathTo).not.toHaveBeenCalled();
      expect(bot.pathfinder.setMovements).not.toHaveBeenCalled();
      expect(bot.pathfinder.goto).not.toHaveBeenCalled();
    });
    it("starts and confirms a dry leg on true path surfaces without rewriting raw feet", async () => {
      const { bot, adapter, signal } = await dryFixture();
      const read = bot.blockAt.getMockImplementation()!;
      bot.blockAt.mockImplementation((v) => {
        const p = v as Vec3;
        return p.y === 63
          ? {
              name: p.x === 15 ? "farmland" : "dirt_path",
              boundingBox: "block",
              position: p,
              shapes: [[0, 0, 0, 1, 15 / 16, 1]],
            }
          : read(v);
      });
      const start = { x: 15.87, y: 63.9375, z: 0.5 },
        end = { x: 16.32, y: 63.9375, z: 0.5 };
      Object.assign(bot.entity, { onGround: true, position: start });
      expect(adapter.dryFeetCell({ ...start })).toEqual(cell(15));
      expect(adapter.currentBotPosition()).toEqual(start);
      const route = [cell(15), cell(16)];
      bot.pathfinder.goto.mockImplementationOnce(async () => {
        bot.entity.position = end;
      });
      await expect(adapter.moveTo(cell(16), signal, route)).resolves.toBeUndefined();
      expect(adapter.currentBotPosition()).toEqual(end);
      expect(adapter.dryFeetCell({ ...end })).toEqual(cell(16));
    });
    it.each(["unknown", "water", "lava", "jump", "edit", "partial", "timeout", "noPath"] as const)(
      "rejects an unsafe %s probe",
      async (reason) => {
        const { bot, adapter, signal } = await dryFixture();
        const read = bot.blockAt.getMockImplementation()!;
        bot.blockAt.mockImplementation((v) => {
          const p = v as Vec3;
          if (p.x === 1 && p.y === 64) {
            if (reason === "unknown") return null;
            if (reason === "water" || reason === "lava")
              return { name: reason, type: 9, boundingBox: "empty", position: p };
          }
          return read(v);
        });
        const status = ["partial", "timeout", "noPath"].includes(reason) ? reason : "success";
        const path =
          reason === "jump"
            ? [cell(2)]
            : [{ ...cell(1), toBreak: reason === "edit" ? [cell(1)] : [] }, cell(2)];
        bot.pathfinder.getPathFromTo.mockReturnValueOnce(
          (function* () {
            yield { result: { status, path } };
          })() as ReturnType<typeof bot.pathfinder.getPathFromTo>,
        );
        const result = await adapter.probeDryPath(cell(0), cell(2), signal);
        if (["unknown", "partial", "timeout"].includes(reason)) expect(result).toBe("unknown");
        else expect(result).toBe("blocked");
        expect(bot.pathfinder.goto).not.toHaveBeenCalled();
      },
    );
    it("does not claim visibility across a wall or through unknown blocks", async () => {
      const { bot, adapter } = await dryFixture();
      const read = bot.blockAt.getMockImplementation()!;
      bot.blockAt.mockImplementation((v) =>
        (v as Vec3).x === 2
          ? { name: "iron_ore", type: 15, boundingBox: "block", position: v }
          : read(v),
      );
      // Keep the wall in place for all rays in the first visibility probe.
      bot.world.raycast.mockReturnValue({ position: cell(1) });
      expect(adapter.canSeeTarget(cell(2))).toBe(false);
      bot.world.raycast.mockReturnValue({ position: cell(2) });
      expect(adapter.canSeeTarget(cell(2))).toBe(true);
      bot.blockAt.mockReturnValue(null);
      expect(adapter.canSeeTarget(cell(2))).toBe(false);
    });
    it.each(["longer", "uphill", "no longer threatened", "safe"] as const)(
      "enforces the retreat contract at dispatch when the route is %s",
      async (kind) => {
        const { bot, adapter, signal } = await dryFixture();
        const route = [cell(0), cell(1), cell(2), cell(3), cell(4)];
        if (kind === "longer") route.push(cell(5));
        if (kind === "uphill") {
          route[2]!.y = 65;
          const read = bot.blockAt.getMockImplementation()!;
          bot.blockAt.mockImplementation((value) => {
            const point = value as Vec3;
            if (point.x === 2 && point.y === 64)
              return { name: "stone", type: 1, boundingBox: "block", position: point };
            return read(value);
          });
        }
        const position = cell(kind === "no longer threatened" ? -9 : -6);
        bot.entities["7"] = { id: 7, type: "hostile", name: "zombie", position };
        const target = route.at(-1)!;
        bot.pathfinder.goto.mockImplementationOnce(async () => {
          bot.entity.position = target;
        });

        const walk = adapter.moveTo(target, signal, route, "retreat");
        if (kind === "safe") {
          // It is fine to leave the radius as a result of the approved escape.
          await walk;
          expect(bot.entity.position).toEqual(cell(4));
        } else {
          await expect(walk).rejects.toThrow();
          expect(bot.pathfinder.goto).not.toHaveBeenCalled();
        }
      },
    );
    it("stops a retreat that would cross a hostile between the actual feet and the next cell centre", async () => {
      const { bot, adapter, signal } = await dryFixture();
      const route = [cell(0), cell(1), cell(2), cell(3), cell(4)];
      bot.entity.position = { ...cell(0.9), z: 0.5 };
      bot.entities["7"] = { id: 7, type: "hostile", name: "zombie", position: cell(1.1, 0.5) };
      bot.pathfinder.goto.mockImplementationOnce(async () => {
        bot.entity.position = cell(4);
      });

      await expect(adapter.moveTo(cell(4), signal, route, "retreat")).rejects.toThrow();
      expect(bot.pathfinder.goto).not.toHaveBeenCalled();
    });
    it("rechecks all retreat nodes just before pathfinding, even if the endpoint is safer", async () => {
      const { bot, adapter, signal } = await dryFixture();
      const route = [cell(0), cell(1), cell(2), cell(3), cell(4)];
      bot.entities["7"] = { id: 7, type: "hostile", name: "zombie", position: cell(1) };
      bot.pathfinder.goto.mockImplementationOnce(async () => {
        bot.entity.position = cell(4);
      });

      await expect(adapter.moveTo(cell(4), signal, route, "retreat")).rejects.toThrow();
      expect(bot.pathfinder.goto).not.toHaveBeenCalled();
      expect(bot.entity.position).toEqual(cell(0));
    });
    it("invalidates the remaining retreat as a tracked hostile moves ahead without entering proximity again", async () => {
      const { bot, adapter, signal } = await dryFixture();
      const route = [cell(0), cell(1), cell(2), cell(3), cell(4)];
      const enemy = { id: 7, type: "hostile", name: "zombie", position: cell(-2) };
      bot.entities["7"] = enemy;
      const allowed: boolean[] = [];
      bot.pathfinder.goto.mockImplementationOnce(async (goal) => {
        if (!(goal instanceof GoalBlock)) throw new Error("missing corridor");
        allowed.push(goal.isValid());
        bot.entity.position = cell(1);
        enemy.position = cell(-1);
        allowed.push(goal.isValid());
        enemy.position = cell(2);
        allowed.push(goal.isValid());
        if (allowed.at(-1)) bot.entity.position = cell(4);
      });

      await expect(adapter.moveTo(cell(4), signal, route, "retreat")).rejects.toThrow();
      expect(allowed).toEqual([true, true, false]);
      expect(bot.entity.position).toEqual(cell(1));
      expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null);
      expect(bot.clearControlStates).toHaveBeenCalled();
    });
    it.each(["partial", "empty", "foreign", "replaced", "complete", "other goal", "throw"])(
      "discards only our unfinished search before another physics tick (%s)",
      async (kind) => {
        const { bot, adapter, signal } = await dryFixture();
        const route = [cell(0), cell(1), cell(2)];
        const resets: unknown[] = [];
        let allowed = true;
        bot.pathfinder.goto.mockImplementationOnce(async (goal) => {
          if (!(goal instanceof GoalBlock)) throw new Error("missing corridor");
          const finder = Object.assign(bot.pathfinder, { goal: goal as unknown });
          bot.emit("goal_updated", goal);
          bot.emit("path_update", {
            status: kind === "complete" ? "success" : "partial",
            path: kind === "empty" ? [] : [cell(1)],
            context: { goal: kind === "foreign" ? {} : goal },
          });
          if (kind === "replaced") bot.emit("goal_updated", {});
          allowed = false;
          if (goal.isValid()) throw new Error("still walking");
          finder.goal = kind === "other goal" ? {} : null;
          // A 2.4.5 stop drops the goal before the event, but retains A*.
          // Observe synchronously, before the goto promise can release motion.
          const original = finder.setMovements;
          if (kind === "throw") {
            // The original method is wrapped during the walk. Change its mock only.
            reset.mockImplementationOnce(() => {
              throw new Error("reset failed");
            });
          }
          const start = reset.mock.calls.length;
          bot.emit("path_stop");
          bot.emit("path_stop");
          resets.push(...reset.mock.calls.slice(start).map((args) => (args as unknown[])[0]));
          if (finder.setMovements !== original) throw new Error("lost guard");
          throw Object.assign(new Error("path stopped"), { name: "PathStopped" });
        });
        const reset = bot.pathfinder.setMovements;
        await expect(
          adapter.moveTo(cell(2), signal, route, undefined, () => allowed),
        ).rejects.toMatchObject({ name: "PathStopped" });
        expect(resets).toEqual(
          ["partial", "empty", "throw"].includes(kind) ? [bot.pathfinder.movements] : [],
        );
        expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
        expect(bot.pathfinder.setMovements).toBe(reset);
      },
    );
    it("rejects an unsafe timber approach before goto", async () => {
      const { bot, adapter, signal } = await dryFixture();
      const route = [cell(0), cell(1), cell(2)];
      await expect(
        adapter.moveTo(cell(2), signal, route, undefined, () => false),
      ).rejects.toThrow();
      expect(bot.pathfinder.goto).not.toHaveBeenCalled();
    });
    it.each(["deny", "throw"])("latches timber veto on a goal tick (%s)", async (mode) => {
      const { bot, adapter, signal } = await dryFixture();
      const route = [cell(0), cell(1), cell(2)];
      const allowed: boolean[] = [];
      let danger = false;
      const safe = () => {
        if (danger && mode === "throw") throw new Error("lost observation");
        return !danger;
      };
      bot.pathfinder.goto.mockImplementationOnce(async (goal) => {
        if (!(goal instanceof GoalBlock)) throw new Error("missing corridor");
        allowed.push(goal.isValid());
        bot.entity.position = cell(1);
        danger = true;
        allowed.push(goal.isValid());
        danger = false;
        bot.entity.position = cell(2);
        allowed.push(goal.isValid());
      });
      await expect(adapter.moveTo(cell(2), signal, route, undefined, safe)).rejects.toThrow();
      expect(allowed).toEqual([true, false, false]);
      expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
      expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null);
      expect(bot.clearControlStates).toHaveBeenCalled();
    });
    it.each([true, false])("checks timber safety again at arrival (%s)", async (safeAtEnd) => {
      const { bot, adapter, signal } = await dryFixture();
      const route = [cell(0), cell(1), cell(2)];
      let safe = true;
      bot.pathfinder.goto.mockImplementationOnce(async () => {
        bot.entity.position = cell(2);
        safe = safeAtEnd;
      });
      const walk = adapter.moveTo(cell(2), signal, route, undefined, () => safe);
      if (safeAtEnd) await expect(walk).resolves.toBeUndefined();
      else await expect(walk).rejects.toThrow();
      expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    });
    it("keeps retreat independent of the approach veto", async () => {
      const { bot, adapter, signal } = await dryFixture();
      const route = [cell(0), cell(1), cell(2), cell(3), cell(4)];
      bot.entities["7"] = { id: 7, type: "hostile", name: "zombie", position: cell(-2) };
      const veto = vi.fn(() => false);
      bot.pathfinder.goto.mockImplementationOnce(async () => {
        bot.entity.position = cell(4);
      });
      await adapter.moveTo(cell(4), signal, route, "retreat", veto);
      expect(veto).not.toHaveBeenCalled();
    });
    it("uses a fixed dry corridor and refuses a fresh hazard before dispatch", async () => {
      const { bot, adapter, signal } = await dryFixture();
      const route = [cell(0), cell(1), cell(2)];
      const setPolicy = bot.pathfinder.setMovements;
      vi.spyOn(Movements.prototype, "getNeighbors").mockReturnValue([cell(1), cell(0, 1)]);
      bot.pathfinder.goto.mockImplementationOnce(async (goal) => {
        expect(goal).toBeInstanceOf(GoalBlock);
        const policy = setPolicy.mock.calls.at(-1)?.[0] as InstanceType<typeof Movements>;
        expect(policy.getNeighbors(cell(0))).toEqual([cell(1)]);
        bot.entity.position = cell(2);
      });
      await adapter.moveTo(cell(2), signal, route);
      bot.entity.position = cell(0);
      const read = bot.blockAt.getMockImplementation()!;
      bot.blockAt.mockImplementation((v) => ((v as Vec3).x === 1 ? null : read(v)));
      await expect(adapter.moveTo(cell(2), signal, route)).rejects.toThrow();
      expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    });
  });

  it("approaches a distant unloaded destination in one walk and resolves the real goal only after loading", async () => {
    const bot = new FakeBot();
    const target = { x: 369, y: 66, z: 0 };
    vi.spyOn(Movements.prototype, "getNeighbors").mockReturnValue([
      target,
      { ...target, z: 30 },
      { ...target, z: 45 },
      { ...target, x: 250 },
    ]);
    const destination = new Vec3(target.x, target.y, target.z);
    bot.blockAt.mockImplementation((point) => {
      const pos = point as Vec3;
      if (Math.abs(pos.x - bot.entity.position.x) > 32) return null;
      return { name: "air", boundingBox: "empty", position: pos };
    });
    bot.pathfinder.goto.mockImplementation(async (goal) => {
      if (goal instanceof pathfinderPackage.goals.GoalNearXZ) {
        bot.entity.position.x += 16;
      } else {
        expect(goal).toBeInstanceOf(GoalNear);
        expect(bot.blockAt(destination)).not.toBeNull();
        bot.entity.position = { ...target };
      }
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.moveTo(target, new AbortController().signal);
    expect(bot.pathfinder.goto.mock.calls.length).toBeGreaterThan(2);
    expect(bot.pathfinder.goto.mock.calls.at(-1)?.[0]).toMatchObject(target);
    expect(bot.entity.position).toEqual(target);
    // One initial non-mutating policy plus the long walk policy.
    expect(bot.pathfinder.setMovements).toHaveBeenCalledTimes(2);
    const movements = bot.pathfinder.setMovements.mock.calls.at(-1)?.[0] as InstanceType<
      typeof Movements
    >;
    expect(movements).toMatchObject({
      canDig: false,
      allowParkour: false,
      allow1by1towers: false,
      scafoldingBlocks: [],
    });
    expect(movements.getNeighbors(target)).toEqual([target, { ...target, z: 30 }]);
    expect(movements.blocksToAvoid.has(bot.registry.blocksByName.water.id)).toBe(true);
    expect(bot.dig).not.toHaveBeenCalled();
    expect(bot.placeBlock).not.toHaveBeenCalled();
  });

  it("rejects water, submerged plants and diagonal shortcuts over water on long walks", async () => {
    const bot = new FakeBot();
    const target = { x: 36, y: 63, z: 0 };
    const at = (x: number, z: number) => ({ x, y: 63, z });
    const dry = at(10, 0);
    // The diagonal to (10,1) would cut over the open water beside this ice block.
    vi.spyOn(Movements.prototype, "getNeighbors").mockReturnValue([
      dry,
      at(10, 1),
      at(9, 1),
      at(8, 0),
      at(8, -1),
    ]);
    bot.blockAt.mockImplementation((point) => {
      const { x, y, z } = point as Vec3;
      if (x === 9 && z === 1 && y === 62) return { name: "water", type: 9 };
      if (x === 8 && z === 0) return { name: "seagrass", type: 11 };
      if (x === 8 && z === -1) return { name: "bubble_column", type: 10 };
      return {
        name: y < 63 ? "ice" : "air",
        boundingBox: y < 63 ? "block" : "empty",
        type: y < 63 ? 79 : 0,
      };
    });
    bot.pathfinder.goto.mockImplementation(async () => {
      bot.entity.position = { ...target };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.moveTo(target, new AbortController().signal);
    const movements = bot.pathfinder.setMovements.mock.calls.at(-1)?.[0] as InstanceType<
      typeof Movements
    >;
    expect(movements.getNeighbors(at(9, 0))).toEqual([dry]);
    expect(movements).toMatchObject({
      allowSprinting: false,
      maxDropDown: 2,
      infiniteLiquidDropdownDistance: false,
    });
    for (const type of [9, 10, 11, 12, 13, 14])
      expect(movements.blocksToAvoid.has(type)).toBe(true);

    await adapter.moveTo(at(37, 0), new AbortController().signal);
    const short = bot.pathfinder.setMovements.mock.calls.at(-1)?.[0] as InstanceType<
      typeof Movements
    >;
    expect(short.blocksToAvoid.has(9)).toBe(false);
  });

  it("keeps distant follows dry while permitting a short follow back to shore", async () => {
    const bot = new FakeBot();
    const owner = { id: 1, name: "player", type: "player", position: { x: 48, y: 63, z: 0 } };
    bot.players.TestOwner = { entity: owner };
    bot.pathfinder.goto.mockImplementation(async () => {
      bot.entity.position = { ...owner.position, x: owner.position.x - 1 };
      Object.assign(bot.entity, { isInWater: false });
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const signal = new AbortController().signal;
    await adapter.followOwner("TestOwner", 2, signal);
    const distant = bot.pathfinder.setMovements.mock.calls.at(-1)?.[0] as InstanceType<
      typeof Movements
    >;
    expect(distant.blocksToAvoid.has(9)).toBe(true);
    owner.position.x = 52;
    Object.assign(bot.entity, { isInWater: true });
    await adapter.followOwner("TestOwner", 2, signal);
    const short = bot.pathfinder.setMovements.mock.calls.at(-1)?.[0] as InstanceType<
      typeof Movements
    >;
    expect(short.blocksToAvoid.has(9)).toBe(false);
    expect(bot.entity.position.x).toBe(51);
  });

  async function idleSwimmer() {
    const bot = new FakeBot();
    const entity = Object.assign(bot.entity, { isInWater: false, onGround: true });
    const path = Object.assign(bot.pathfinder, {
      goal: null as object | null,
      isMoving: () => false,
    });
    let jumping = false;
    Object.assign(bot, { getControlState: (key: string) => key === "jump" && jumping });
    bot.setControlState.mockImplementation((key, down) => {
      if (key === "jump") jumping = down;
    });
    bot.clearControlStates.mockImplementation(() => {
      jumping = false;
    });
    bot.blockAt.mockImplementation((position) => ({
      name: (position as { y: number }).y < 66 ? "water" : "air",
      boundingBox: "empty",
    }));
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    return { adapter, bot, entity, path, tick: () => bot.emit("physicsTick") };
  }

  it("floats after a failed path only in deep water, releasing jump at the surface", async () => {
    const { adapter, bot, entity, tick } = await idleSwimmer();
    tick();
    entity.isInWater = true;
    entity.position.y = 65;
    tick();
    expect(bot.setControlState).not.toHaveBeenCalled();
    entity.position.y = 64;
    bot.pathfinder.goto.mockRejectedValueOnce(new Error("no path"));
    await expect(
      adapter.moveTo({ x: 4, y: 64, z: 0 }, new AbortController().signal),
    ).rejects.toThrow("no path");
    tick();
    entity.onGround = false;
    entity.position.y = 65;
    tick();
    tick();
    expect(bot.setControlState.mock.calls).toEqual([["jump", true]]);
    entity.position.y = 65.3;
    tick();
    entity.position.y = 65;
    tick();
    expect(bot.setControlState.mock.calls).toEqual([
      ["jump", true],
      ["jump", false],
    ]);
    entity.position.y = 64;
    tick();
    entity.isInWater = false;
    tick();
    expect(bot.setControlState).toHaveBeenLastCalledWith("jump", false);
    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    await adapter.disconnect();
  });

  it("leaves running paths and manual jumps alone and releases float on death or disconnect", async () => {
    const { adapter, bot, entity, path, tick } = await idleSwimmer();
    entity.isInWater = true;
    path.goal = {};
    tick();
    path.goal = null;
    expect(bot.setControlState).not.toHaveBeenCalled();
    bot.waitForTicks.mockImplementationOnce(async () => {
      tick();
      entity.isInWater = false;
      tick();
      expect(bot.setControlState.mock.calls).toEqual([["jump", true]]);
    });
    await adapter.jump(new AbortController().signal);
    bot.setControlState.mockClear();
    entity.isInWater = true;
    tick();
    bot.emit("death");
    tick();
    expect(bot.setControlState.mock.calls).toEqual([
      ["jump", true],
      ["jump", false],
    ]);
    bot.emit("spawn");
    tick();
    expect(bot.setControlState).toHaveBeenLastCalledWith("jump", true);
    await adapter.disconnect();
    expect(bot.setControlState).toHaveBeenLastCalledWith("jump", false);
    expect(bot.listenerCount("physicsTick")).toBe(0);
    bot.setControlState.mockClear();
    tick();
    expect(bot.setControlState).not.toHaveBeenCalled();
  });

  it("reports an unavailable dry route without retrying through deep water", async () => {
    const bot = new FakeBot();
    bot.pathfinder.goto.mockRejectedValueOnce(
      Object.assign(new Error("No path to the goal!"), { name: "NoPath" }),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(
      adapter.moveTo({ x: 300, y: 63, z: 0 }, new AbortController().signal),
    ).rejects.toThrow("no dry walking route");
    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    expect(bot.pathfinder.stop).toHaveBeenCalledOnce();
    expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null);
  });

  it("invalidates the active long-distance goal on unexpected immersion", async () => {
    const bot = new FakeBot();
    bot.pathfinder.goto.mockImplementation(async (goal) => {
      expect(goal).toBeInstanceOf(pathfinderPackage.goals.GoalNearXZ);
      const leg = goal as InstanceType<typeof pathfinderPackage.goals.GoalNearXZ>;
      expect(leg.isValid()).toBe(true);
      bot.entity.position.x = 16;
      Object.assign(bot.entity, { isInWater: true });
      expect(leg.isValid()).toBe(false);
      throw Object.assign(new Error("Path stopped"), { name: "PathStopped" });
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(
      adapter.moveTo({ x: 350, y: 64, z: 0 }, new AbortController().signal),
    ).rejects.toThrow("entered water");
    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    expect(bot.pathfinder.stop).toHaveBeenCalledOnce();
  });

  it("does not turn intermediate progress into completion when the final chunk stays unloaded", async () => {
    const bot = new FakeBot();
    bot.pathfinder.goto.mockImplementation(async () => {
      bot.entity.position.x += 16;
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(
      adapter.moveTo({ x: 48, y: 70, z: 0 }, new AbortController().signal),
    ).rejects.toThrow("not loaded");
    expect(bot.pathfinder.goto.mock.calls.length).toBeLessThan(4);
    expect(bot.waitForTicks.mock.calls.length).toBeGreaterThan(0);
  });

  it("uses a real interaction goal when the final chunk arrives after the intermediate legs", async () => {
    const bot = new FakeBot();
    const position = new Vec3(-52, 65, 0);
    const furnace = { name: "furnace", boundingBox: "block", position };
    bot.blockAt.mockImplementation(() =>
      bot.waitForTicks.mock.calls.length >= 2 ? furnace : null,
    );
    bot.world.raycast.mockReturnValue(furnace);
    bot.pathfinder.goto.mockImplementation(async (goal) => {
      if (goal instanceof pathfinderPackage.goals.GoalNearXZ) {
        bot.entity.position.x -= 16;
      } else {
        expect(goal).toBeInstanceOf(GoalLookAtBlock);
        bot.entity.position = { x: -50.5, y: 65, z: 0.5 };
      }
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.moveTo(position, new AbortController().signal);
    expect(bot.waitForTicks).toHaveBeenCalledTimes(2);
    expect(bot.world.raycast).toHaveBeenCalled();
  });

  it("stops the entire distant walk on cancellation before the next leg", async () => {
    const bot = new FakeBot();
    const controller = new AbortController();
    bot.pathfinder.goto.mockImplementation(async () => {
      bot.entity.position.x = 16;
      controller.abort();
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(adapter.moveTo({ x: 400, y: 64, z: 0 }, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null);
  });

  it("stops pathfinding on a rejected partial path and preserves the original error", async () => {
    const bot = new FakeBot();
    const noPath = new Error("No path to the goal!");
    bot.pathfinder.goto.mockRejectedValueOnce(noPath);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const signal = new AbortController().signal;
    await expect(adapter.moveTo({ x: 400, y: 63, z: 0 }, signal)).rejects.toBe(noPath);
    expect(bot.pathfinder.stop).toHaveBeenCalledOnce();
    expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null);
    expect(bot.clearControlStates).toHaveBeenCalledOnce();
    await expect(adapter.moveTo({ x: 1, y: 64, z: 0 }, signal)).resolves.toBeUndefined();
  });

  it.each(["moved", "unloaded", "nearby"] as const)(
    "requires the live owner to be within follow range after pathfinding (%s)",
    async (state) => {
      const bot = new FakeBot();
      const owner = { id: 1, name: "player", type: "player", position: { x: 8, y: 64, z: 0 } };
      bot.players.TestOwner = { entity: owner };
      bot.pathfinder.goto.mockImplementation(async () => {
        bot.entity.position = { x: 6.5, y: 64, z: 0.5 };
        if (state === "moved") owner.position.x = 10;
        if (state === "unloaded") bot.players.TestOwner = {};
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const follow = adapter.followOwner("TestOwner", 2, new AbortController().signal);
      if (state === "nearby") {
        await expect(follow).resolves.toBeUndefined();
        // Even a successful goto may leave a path and pressed controls behind.
        expect(bot.pathfinder.stop).toHaveBeenCalledOnce();
        expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null);
      } else {
        await expect(follow).rejects.toThrow(/without a confirmed arrival|no longer visible/);
        expect(bot.pathfinder.setGoal).toHaveBeenCalledWith(null);
      }
    },
  );

  it("does not claim a solid target is reachable when its face is occluded", async () => {
    const bot = new FakeBot();
    const position = new Vec3(1, 64, 0);
    bot.blockAt.mockReturnValue({ name: "furnace", boundingBox: "block", position });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(adapter.moveTo(position, new AbortController().signal)).rejects.toThrow(
      "without a confirmed arrival",
    );
    expect(bot.world.raycast).toHaveBeenCalled();
  });

  it("accounts for partial-block footing without accepting an unreachable full-block step", async () => {
    const bot = new FakeBot();
    Object.assign(bot.entity, { onGround: true });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const target = { x: 1, y: 65, z: 0 };
    const signal = new AbortController().signal;
    await expect(adapter.moveTo(target, signal)).rejects.toThrow("without a confirmed arrival");
    bot.entity.position.y = 64.5;
    await expect(adapter.moveTo(target, signal)).resolves.toBeUndefined();
  });

  it("ignores a late failure from an aborted path after another walk begins", async () => {
    const bot = new FakeBot();
    const oldPath = deferred();
    const nextPath = deferred();
    const stop = bot.pathfinder.stop;
    bot.pathfinder.goto.mockReturnValueOnce(oldPath.promise).mockReturnValueOnce(nextPath.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const first = adapter.moveTo({ x: 100, y: 64, z: 10 }, controller.signal);
    await flush();
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    const second = adapter.moveTo({ x: 8, y: 64, z: 1 }, new AbortController().signal);
    await flush();
    oldPath.reject(new Error("late path failure"));
    await settleMicrotasks();
    // The next search guards the stop method while it owns the path.
    expect(stop).toHaveBeenCalledOnce();
    bot.entity.position = { x: 8.5, y: 64, z: 1.5 };
    nextPath.resolve();
    await expect(second).resolves.toBeUndefined();
  });

  it("prevents pathfinder from mining or pillaring on an ordinary walk", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    bot.entity.position = { x: 10.5, y: 64, z: 10.5 };
    await adapter.moveTo({ x: 10, y: 64, z: 10 }, new AbortController().signal);
    expect(bot.pathfinder.setMovements).toHaveBeenCalledWith(
      expect.objectContaining({
        canDig: false,
        allow1by1towers: false,
        scafoldingBlocks: [],
      }),
    );
  });

  it("uses GoalLookAtBlock for move_to targets that are solid blocks to interact with", async () => {
    const bot = new FakeBot();
    const furnaceBlock = {
      name: "furnace",
      boundingBox: "block",
      position: new Vec3(4, 64, 4),
    };
    bot.entity.position = { x: 2.5, y: 64, z: 4.5 };
    bot.world.raycast.mockReturnValue(furnaceBlock);
    bot.blockAt.mockReturnValue(furnaceBlock);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.moveTo({ x: 4, y: 64, z: 4 }, new AbortController().signal);

    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    const goal = bot.pathfinder.goto.mock.calls[0]?.[0] as {
      readonly pos: unknown;
      readonly world: unknown;
    };
    expect(goal).toBeInstanceOf(GoalLookAtBlock);
    expect(goal.pos).toEqual({ x: 4, y: 64, z: 4 });
    expect(goal.world).toBe(bot.world);
  });

  it("keeps GoalNear for move_to coordinates without a solid block to look at", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    bot.pathfinder.goto.mockImplementationOnce(async () => {
      bot.entity.position = { x: 9.5, y: 64, z: 10.5 };
    });
    await adapter.moveTo({ x: 10, y: 64, z: 10 }, new AbortController().signal);

    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    const goal = bot.pathfinder.goto.mock.calls[0]?.[0];
    expect(goal).toBeInstanceOf(GoalNear);
    expect(goal).toMatchObject({ rangeSq: 1 });
  });

  it.each(["move_to", "follow_owner", "collect_dropped"] as const)(
    "keeps %s navigation from mutating the world through pathfinder",
    async (kind) => {
      const bot = new FakeBot();
      const originalMovements = { canDig: true, scafoldingBlocks: [4] };
      let activeMovements = originalMovements;
      const pathfinderMutations: string[] = [];
      const owner = {
        id: 1,
        name: "player",
        type: "player",
        position: { x: 5, y: 64, z: 5 },
      };
      const drop = {
        id: 8,
        name: "item",
        type: "other",
        position: { x: 2, y: 64, z: 2 },
      };
      bot.players.TestOwner = { entity: owner };
      bot.entities["8"] = drop;
      bot.nearestEntity.mockImplementation((predicate: (entity: FakeEntity) => boolean) =>
        predicate(drop) ? drop : null,
      );
      bot.inventoryItems = [{ name: "cobblestone", count: 2, type: 4 }];
      (bot.pathfinder as { movements: unknown }).movements = originalMovements;
      bot.pathfinder.setMovements.mockImplementation((movements: unknown) => {
        activeMovements = movements as typeof originalMovements;
      });
      bot.pathfinder.goto.mockImplementation(async () => {
        if (activeMovements.canDig) pathfinderMutations.push("dig");
        const scaffoldingType = activeMovements.scafoldingBlocks[0];
        const scaffolding = bot.inventoryItems.find((item) => item.type === scaffoldingType);
        if (scaffolding) {
          scaffolding.count -= 1;
          pathfinderMutations.push("place");
        }
        bot.entity.position =
          kind === "move_to"
            ? { x: 10, y: 64, z: 10 }
            : kind === "follow_owner"
              ? { ...owner.position }
              : { ...drop.position };
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      switch (kind) {
        case "move_to":
          await adapter.moveTo({ x: 10, y: 64, z: 10 }, new AbortController().signal);
          break;
        case "follow_owner":
          await adapter.followOwner("TestOwner", 3, new AbortController().signal);
          break;
        case "collect_dropped":
          await adapter.snapshot("TestOwner");
          await adapter.collectDropped(8, new AbortController().signal);
          break;
      }

      expect(pathfinderMutations).toEqual([]);
      expect(bot.inventoryItems).toEqual([{ name: "cobblestone", count: 2, type: 4 }]);
    },
  );

  it("aborts dig before inspecting the world", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", AbortSignal.abort()),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.blockAt).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject"] as const)(
    "keeps an aborted dig pending until the cancellation fence when the original dig %s",
    async (originalOutcome) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      bot.blockAt.mockReturnValue({ name: "stone" });
      let settleDig: (() => void) | undefined;
      let acknowledgeStop: (() => void) | undefined;
      bot.dig.mockImplementation(
        () =>
          new Promise<void>((resolve, reject) => {
            settleDig = () =>
              originalOutcome === "resolve"
                ? resolve()
                : reject(new Error("stale original dig failure"));
          }),
      );
      bot.stopDigging.mockReturnValue(
        new Promise<void>((resolve) => {
          acknowledgeStop = resolve;
        }),
      );
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      const controller = new AbortController();
      const digging = adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
      await flush();
      let outcome = "pending";
      let settlements = 0;
      void digging.then(
        () => {
          outcome = "resolved";
          settlements += 1;
        },
        () => {
          outcome = "aborted";
          settlements += 1;
        },
      );

      controller.abort();
      settleDig?.();
      await flush();
      await flush();
      expect(outcome).toBe("pending");
      expect(bot.stopDigging).toHaveBeenCalledOnce();
      expect(bot.pathfinder.stop).toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(999);
      expect(outcome).toBe("pending");
      expect(bot.end).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await expect(digging).rejects.toMatchObject({ name: "AbortError" });
      expect(outcome).toBe("aborted");
      expect(settlements).toBe(1);
      expect(bot.end).toHaveBeenCalledOnce();

      acknowledgeStop?.();
      await flush();
      expect(settlements).toBe(1);
      vi.useRealTimers();
    },
  );

  it.each(["stop", "respawn", "known active target", "respawn with target"] as const)(
    "only acknowledges the real SDK stopDigging packet for the same active dig and world at %s",
    async (boundary) => {
      const bot = new FakeBot();
      inventoryEvidenceResponder(bot);
      const rawWrite = bot._client.write;
      const require = createRequire(import.meta.url);
      const { Vec3 } = require("vec3");
      const block = { name: "stone", position: new Vec3(1, 64, 1) };
      bot.blockAt.mockReturnValue(block);
      const sdkBot: any = Object.assign(new EventEmitter(), {
        _client: bot._client,
        swingArm: () => {},
      });
      require("mineflayer/lib/plugins/digging.js")(sdkBot);
      sdkBot.digTime = () => 60000; // external timing only; real stop clears both SDK timers.
      bot.stopDigging.mockImplementation(() => sdkBot.stopDigging());
      if (boundary === "known active target" || boundary === "respawn with target")
        Object.defineProperty(bot, "targetDigBlock", { get: () => sdkBot.targetDigBlock });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot._client.emit("login", { worldName: "minecraft:overworld" });
      bot.emit("spawn");
      await connecting;
      const executor = new ActionExecutor(
        adapter,
        { evaluate: () => ({ kind: "allow" }), evaluatePermanent: () => ({ kind: "allow" }) },
        new ConfirmationStore(),
        () => "TestOwner",
      );
      let stopInOwnedCallback = () => {};
      bot.dig.mockImplementation(() => {
        stopInOwnedCallback = captureWriterCallback(() => executor.stopAll());
        return sdkBot.dig(block, "ignore");
      });
      const digging = executor.execute(
        { kind: "dig_block", position: { x: 1, y: 64, z: 1 }, blockName: "stone" },
        { owner: { x: 0, y: 64, z: 0 } },
      );
      try {
        await vi.waitFor(() =>
          expect(
            rawWrite.mock.calls.filter(
              ([name, packet]) => name === "block_dig" && packet.status === 0,
            ),
          ).toHaveLength(1),
        );
        if (boundary === "known active target") executor.stopAll();
        else if (boundary === "stop") stopInOwnedCallback();
        else bot._client.emit("respawn", { worldName: "minecraft:overworld" });
        expect((await digging).status).toBe("cancelled");
        if (boundary === "known active target") {
          expect(
            rawWrite.mock.calls.filter(
              ([name, packet]) =>
                name === "block_dig" &&
                packet.status === 1 &&
                packet.location.equals(block.position),
            ),
          ).toHaveLength(1);
          expect(bot.end).not.toHaveBeenCalled();
          expect(
            await executor.execute(
              { kind: "wait", milliseconds: 5 },
              { owner: { x: 0, y: 64, z: 0 } },
            ),
          ).toEqual({ status: "completed" });
          return;
        }
        expect(
          rawWrite.mock.calls.filter(
            ([name, packet]) => name === "block_dig" && packet.status === 1,
          ),
        ).toHaveLength(0);
        expect(bot.end).toHaveBeenCalledOnce();
        expect(bot._client.listenerCount("custom_payload")).toBe(0);
        expect(bot._client.listenerCount("packet")).toBe(0);
      } finally {
        sdkBot.stopDigging();
        await adapter.disconnect();
      }
    },
  );

  it.each([
    ["oak_log", "cancel"],
    ["oak_log", "unsafe"],
    ["oak_log", "safe"],
    ["oak_leaves", "unsafe"],
    ["oak_leaves", "safe"],
    ["oak_leaves", "changed state"],
  ] as const)("checks the camp swing after the asynchronous look: %s %s", async (name, mode) => {
    const bot = new FakeBot();
    const position = new Vec3(1, 64, 1);
    const block = { name, type: 17, stateId: 42, position };
    Object.assign(bot.registry.blocksByName, { [name]: { id: 17, name } });
    bot.blockAt.mockReturnValue(block);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const looking = Promise.withResolvers<undefined>();
    bot.lookAt.mockImplementationOnce(() => looking.promise);
    const controller = new AbortController();
    let allowed = true;
    const safe = vi.fn(() => allowed);
    const work = adapter.digBlock(position, name, controller.signal, undefined, safe);
    const outcome = work.catch((error: unknown) => error);
    await flush();
    expect(bot.lookAt).toHaveBeenCalledWith(position.offset(0.5, 0.5, 0.5));
    expect(bot.dig).not.toHaveBeenCalled();
    expect(safe).not.toHaveBeenCalled();
    if (mode === "unsafe") allowed = false;
    if (mode === "changed state") bot.blockAt.mockReturnValue({ ...block, stateId: 43 });
    if (mode === "cancel") {
      controller.abort();
      await expect(outcome).resolves.toMatchObject({ name: "AbortError" });
      Object.assign(bot, { targetDigBlock: { position: new Vec3(2, 64, 1) } });
      bot.stopDigging.mockClear();
    }
    looking.resolve(undefined);
    await flush();
    if (mode === "safe") {
      await work;
      expect(bot.dig).toHaveBeenCalledExactlyOnceWith(block, "ignore");
    } else {
      await expect(outcome).resolves.toMatchObject({ name: "AbortError" });
      expect(bot.dig).not.toHaveBeenCalled();
      expect(bot.stopDigging).not.toHaveBeenCalled();
    }
    expect(safe).toHaveBeenCalledTimes(mode === "cancel" || mode === "changed state" ? 0 : 1);
  });

  it("accepts a resolved stopDigging thenable as the physical cancellation acknowledgement", async () => {
    const bot = new FakeBot();
    bot.blockAt.mockReturnValue({ name: "stone" });
    let resolveDig: (() => void) | undefined;
    bot.dig.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDig = resolve;
        }),
    );
    bot.stopDigging.mockReturnValue(Promise.resolve());
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const digging = adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
    await flush();

    controller.abort();

    await expect(digging).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.end).not.toHaveBeenCalled();
    resolveDig?.();
    await flush();
    expect(bot.end).not.toHaveBeenCalled();
  });

  it("handles a rejected stopDigging thenable and fences the stale dig without an unhandled rejection", async () => {
    const bot = new FakeBot();
    bot.blockAt.mockReturnValue({ name: "stone" });
    bot.dig.mockImplementation(() => new Promise<void>(() => undefined));
    bot.stopDigging.mockReturnValue(Promise.reject(new Error("stop acknowledgement failed")));
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const digging = adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
    await flush();

    controller.abort();

    await expect(digging).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.end).toHaveBeenCalledOnce();
  });

  it("times out a never-settling stopDigging thenable and fences the stale dig", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.blockAt.mockReturnValue({ name: "stone" });
    bot.dig.mockImplementation(() => new Promise<void>(() => undefined));
    bot.stopDigging.mockReturnValue(new Promise<void>(() => undefined));
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const digging = adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
    await flush();

    controller.abort();
    const rejected = expect(digging).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(999);
    expect(bot.end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    await rejected;
    expect(bot.end).toHaveBeenCalledOnce();
  });

  it("keeps the session connected when Mineflayer synchronously stops digging", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.blockAt.mockReturnValue({ name: "stone" });
    bot.dig.mockImplementation(() => new Promise<void>(() => undefined));
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const digging = adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
    await flush();
    let outcome = "pending";
    void digging.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "aborted";
      },
    );

    controller.abort();
    expect(bot.stopDigging).toHaveBeenCalledOnce();
    await flush();
    expect(outcome).toBe("aborted");
    expect(bot.end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(outcome).toBe("aborted");
    expect(bot.end).not.toHaveBeenCalled();
    await adapter.disconnect();
  });

  it("settles a dig once when disconnect races its physical cancellation", async () => {
    const bot = new FakeBot();
    bot.blockAt.mockReturnValue({ name: "stone" });
    let resolveDig: (() => void) | undefined;
    bot.dig.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDig = resolve;
        }),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const digging = adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
    await flush();
    let outcome = "pending";
    let settlements = 0;
    void digging.then(
      () => {
        outcome = "resolved";
        settlements += 1;
      },
      () => {
        outcome = "aborted";
        settlements += 1;
      },
    );

    controller.abort();
    await adapter.disconnect();
    await vi.waitFor(() => expect(outcome).toBe("aborted"), { timeout: 100 });
    expect(bot.stopDigging).toHaveBeenCalledOnce();
    expect(bot.end).toHaveBeenCalledOnce();
    expect(settlements).toBe(1);

    resolveDig?.();
    await flush();
    await flush();
    expect(outcome).toBe("aborted");
    expect(settlements).toBe(1);
  });

  it("stays fenced when stopDigging and fallback bot shutdown both throw", async () => {
    const bot = new FakeBot();
    bot.blockAt.mockReturnValue({ name: "stone" });
    bot.stopDigging.mockImplementation(() => {
      throw new Error("stop digging failed");
    });
    bot.end.mockImplementation(() => {
      throw new Error("bot shutdown failed");
    });
    let resolveDig: (() => void) | undefined;
    bot.dig.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDig = resolve;
        }),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const digging = adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
    await flush();
    let settlements = 0;
    void digging.then(
      () => {
        settlements += 1;
      },
      () => {
        settlements += 1;
      },
    );

    controller.abort();

    await expect(digging).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.stopDigging).toHaveBeenCalledOnce();
    expect(bot.end).toHaveBeenCalledOnce();
    expect(settlements).toBe(1);

    resolveDig?.();
    await flush();
    await flush();
    expect(bot.end).toHaveBeenCalledOnce();
    expect(settlements).toBe(1);
    await adapter.disconnect();
  });

  it("normalizes a deferred dig rejection after abort to AbortError", async () => {
    const bot = new FakeBot();
    bot.blockAt.mockReturnValue({ name: "stone" });
    let rejectDig: ((error: Error) => void) | undefined;
    bot.dig.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDig = reject;
        }),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const controller = new AbortController();
    const digging = adapter.digBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
    await flush();
    controller.abort();
    rejectDig?.(new Error("underlying dig failed"));

    await expect(digging).rejects.toMatchObject({ name: "AbortError" });
  });

  it("does not start a pathfinder operation when aborted before its microtask", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const moving = adapter.moveTo({ x: 10, y: 64, z: 10 }, controller.signal);
    controller.abort();

    await expect(moving).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
  });

  it.each(
    (["move", "follow", "collect"] as const).flatMap((kind) =>
      (["noPath", "timeout", "success"] as const).map((status) => ({ kind, status })),
    ),
  )(
    "rejects an unconfirmed $kind after the real SDK resolves an empty $status path",
    async ({ kind, status }) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      const require = createRequire(import.meta.url);
      const sdkGoto = require("mineflayer-pathfinder/lib/goto.js") as (
        bot: FakeBot,
        goal: unknown,
      ) => Promise<void>;
      let desiredGoal: unknown = null;
      let forward = true;
      bot.pathfinder.setGoal.mockImplementation((goal) => {
        desiredGoal = goal;
        bot.emit("goal_updated", goal);
      });
      bot.clearControlStates.mockImplementation(() => {
        forward = false;
      });
      bot.pathfinder.goto.mockImplementation((goal) => sdkGoto(bot, goal));
      bot.players.TestOwner = {
        entity: { id: 1, name: "player", type: "player", position: { x: 3, y: 64, z: 0 } },
      };
      bot.entities["8"] = { id: 8, name: "item", type: "other", position: { x: 3, y: 64, z: 0 } };
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      if (kind === "collect") await adapter.snapshot("TestOwner");
      const signal = new AbortController().signal;
      const moving =
        kind === "move"
          ? adapter.moveTo({ x: 3, y: 64, z: 0 }, signal)
          : kind === "follow"
            ? adapter.followOwner("TestOwner", 2, signal)
            : adapter.collectDropped(8, signal);
      const outcome = moving.then(
        () => ({ status: "resolved" }),
        (error: unknown) => ({ status: "rejected", error }),
      );
      await flush();
      bot.emit("path_update", { status, path: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(await outcome).toMatchObject({
        status: "rejected",
        error: {
          name: "NavigationArrivalNotConfirmed",
          message:
            "navigation completed without a confirmed arrival " +
            `(sdk_path_status=${status}; sdk_path_nodes=0)`,
        },
      });

      expect({ desiredGoal, forward }).toEqual({ desiredGoal: null, forward: false });
      expect(bot.listenerCount("path_update")).toBe(0);
      expect((await adapter.snapshot("TestOwner")).botPosition).toEqual({ x: 0, y: 64, z: 0 });
      expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
      expect(bot.end).not.toHaveBeenCalled();
    },
  );

  it("removes read-only path diagnostics immediately when a pending navigation is aborted", async () => {
    const bot = new FakeBot();
    let resolveGoto: (() => void) | undefined;
    bot.pathfinder.goto.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveGoto = resolve;
        }),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const controller = new AbortController();
    const moving = adapter.moveTo({ x: 3, y: 64, z: 0 }, controller.signal);
    const outcome = moving.then(
      () => ({ status: "resolved" }),
      (error: unknown) => ({ status: "rejected", error }),
    );
    await flush();
    expect(bot.listenerCount("path_update")).toBe(1);
    controller.abort();
    expect(bot.listenerCount("path_update")).toBe(0);
    await expect(outcome).resolves.toMatchObject({
      status: "rejected",
      error: { name: "AbortError" },
    });
    resolveGoto?.();
    await flush();
    expect(bot.listenerCount("path_update")).toBe(0);
  });

  it.each([
    { label: "no SDK event", emit: false, value: null, want: "unobserved; sdk_path_nodes=unknown" },
    {
      label: "unknown SDK text",
      emit: true,
      value: { status: "private-sdk-text", path: [] },
      want: "unknown; sdk_path_nodes=0",
    },
    {
      label: "non-array path",
      emit: true,
      value: { status: "partial", path: "private-path-text" },
      want: "partial; sdk_path_nodes=unknown",
    },
    {
      label: "throwing SDK getter",
      emit: true,
      value: {
        get status() {
          throw new Error("private-sdk-error");
        },
      },
      want: "unknown; sdk_path_nodes=unknown",
    },
  ])(
    "bounds arrival diagnostics for $label without retaining SDK text",
    async ({ emit, value, want }) => {
      const bot = new FakeBot();
      bot.pathfinder.goto.mockImplementation(async () => {
        if (emit) bot.emit("path_update", value);
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      await expect(
        adapter.moveTo({ x: 3, y: 64, z: 0 }, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "NavigationArrivalNotConfirmed",
        message: `navigation completed without a confirmed arrival (sdk_path_status=${want})`,
      });
      expect(bot.listenerCount("path_update")).toBe(0);
    },
  );

  it("keeps the original SDK rejection and removes its diagnostic observer", async () => {
    const bot = new FakeBot();
    const original = Object.assign(new Error("No path to the goal!"), { name: "NoPath" });
    bot.pathfinder.goto.mockImplementation(async () => {
      bot.emit("path_update", { status: "noPath", path: [{}] });
      throw original;
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(adapter.moveTo({ x: 3, y: 64, z: 0 }, new AbortController().signal)).rejects.toBe(
      original,
    );
    expect(bot.listenerCount("path_update")).toBe(0);
  });

  it("snapshots a path length once instead of leaking a changing array Proxy value", async () => {
    const bot = new FakeBot();
    let reads = 0;
    const path = new Proxy([], {
      get(target, key, receiver) {
        if (key === "length") return ++reads === 1 ? 0 : "private-sdk-position-text";
        return Reflect.get(target, key, receiver);
      },
    });
    bot.pathfinder.goto.mockImplementation(async () => {
      bot.emit("path_update", { status: "noPath", path });
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.moveTo({ x: 3, y: 64, z: 0 }, new AbortController().signal),
    ).rejects.toMatchObject({
      name: "NavigationArrivalNotConfirmed",
      message:
        "navigation completed without a confirmed arrival (sdk_path_status=noPath; sdk_path_nodes=0)",
    });
    expect(bot.listenerCount("path_update")).toBe(0);
  });

  it.each([
    -1,
    0.5,
    "0",
    NaN,
    Infinity,
    1_000_001,
    { valueOf: () => 0, toString: () => "private-sdk-text" },
  ])("refuses a non-integer or out-of-bounds SDK array length: %s", async (length) => {
    const bot = new FakeBot();
    const path = new Proxy([], {
      get: (target, key, receiver) =>
        key === "length" ? length : Reflect.get(target, key, receiver),
    });
    bot.pathfinder.goto.mockImplementation(async () => {
      bot.emit("path_update", { status: "noPath", path });
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(
      adapter.moveTo({ x: 3, y: 64, z: 0 }, new AbortController().signal),
    ).rejects.toMatchObject({
      name: "NavigationArrivalNotConfirmed",
      message:
        "navigation completed without a confirmed arrival (sdk_path_status=noPath; sdk_path_nodes=unknown)",
    });
  });

  it("counts path nodes without reading their private contents", async () => {
    const bot = new FakeBot();
    const readPosition = vi.fn(() => {
      throw new Error("private-sdk-position");
    });
    bot.pathfinder.goto.mockImplementation(async () => {
      bot.emit("path_update", {
        status: "partial",
        path: [
          {
            get position() {
              return readPosition();
            },
          },
        ],
      });
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(
      adapter.moveTo({ x: 3, y: 64, z: 0 }, new AbortController().signal),
    ).rejects.toMatchObject({
      name: "NavigationArrivalNotConfirmed",
      message:
        "navigation completed without a confirmed arrival (sdk_path_status=partial; sdk_path_nodes=1)",
    });
    expect(readPosition).not.toHaveBeenCalled();
  });

  it("does not start navigation or retain diagnostics after registration reenters abort", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const controller = new AbortController();
    bot.on("newListener", (event: string) => {
      if (event === "path_update") controller.abort();
    });
    const moving = adapter.moveTo({ x: 3, y: 64, z: 0 }, controller.signal);
    const outcome = moving.then(
      () => ({ status: "resolved" }),
      (error: unknown) => ({ status: "rejected", error }),
    );
    await expect(outcome).resolves.toMatchObject({
      status: "rejected",
      error: { name: "AbortError" },
    });
    await flush();
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
    expect(bot.listenerCount("path_update")).toBe(0);
  });

  it("detaches a late observer after registration reenters session end without stopping its replacement", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    const replacement = new FakeBot();
    createBot.mockReturnValueOnce(bot).mockReturnValue(replacement);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    bot.on("newListener", (event: string) => {
      if (event === "path_update") bot.emit("end", "registration session end");
    });
    const moving = adapter.moveTo({ x: 3, y: 64, z: 0 }, new AbortController().signal);
    await expect(moving).rejects.toMatchObject({ name: "AbortError" });
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
    expect(bot.listenerCount("path_update")).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    replacement.emit("spawn");
    await flush();
    await expect(adapter.snapshot("TestOwner")).resolves.toBeDefined();
    expect(replacement.pathfinder.goto).not.toHaveBeenCalled();
    expect(replacement.pathfinder.stop).not.toHaveBeenCalled();
    expect(replacement.clearControlStates).not.toHaveBeenCalled();
  });

  it("preserves an observer-registration error without starting SDK navigation", async () => {
    const bot = new FakeBot();
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const original = new Error("observer registration failed");
    bot.on("newListener", (event: string) => {
      if (event === "path_update") throw original;
    });
    await expect(adapter.moveTo({ x: 3, y: 64, z: 0 }, new AbortController().signal)).rejects.toBe(
      original,
    );
    expect(bot.pathfinder.goto).not.toHaveBeenCalled();
    expect(bot.listenerCount("path_update")).toBe(0);
  });

  it("fences an unremovable diagnostic observer and leaves its callback inert", async () => {
    const bot = new FakeBot();
    const original = Object.assign(new Error("No path to the goal!"), { name: "NoPath" });
    bot.pathfinder.goto.mockRejectedValue(original);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const remove = bot.removeListener;
    bot.removeListener = function (event, callback) {
      if (event === "path_update") throw new Error("diagnostic removal unavailable");
      return remove.call(this, event, callback);
    };
    await expect(adapter.moveTo({ x: 3, y: 64, z: 0 }, new AbortController().signal)).rejects.toBe(
      original,
    );
    expect(bot.end).toHaveBeenCalledOnce();
    await expect(adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
    const readStatus = vi.fn(() => "private-sdk-text");
    bot.emit("path_update", {
      get status() {
        return readStatus();
      },
    });
    expect(readStatus).not.toHaveBeenCalled();
  });

  it.each([
    { mode: "reject-remove-throws", errorName: "NoPath", closes: true },
    { mode: "success-remove-throws", errorName: "NavigationCleanupFailed", closes: true },
    { mode: "reject-remove-aborts", errorName: "NoPath", closes: false },
    {
      mode: "reject-remove-total-fence-failure",
      errorName: "MineflayerTransportFenceError",
      closes: true,
    },
    { mode: "arrival-remove-throws", errorName: "NavigationArrivalNotConfirmed", closes: true },
    { mode: "arrival-remove-aborts", errorName: "NavigationArrivalNotConfirmed", closes: false },
    { mode: "success-remove-aborts", errorName: "AbortError", closes: false },
  ])(
    "holds terminal navigation ownership during diagnostic cleanup: $mode",
    async ({ mode, errorName, closes }) => {
      const bot = new FakeBot();
      const controller = new AbortController();
      const original = Object.assign(new Error("No path to the goal!"), { name: "NoPath" });
      bot.pathfinder.goto.mockImplementation(async () => {
        if (mode.startsWith("success-")) bot.entity.position = { x: 3, y: 64, z: 0 };
        else if (mode.startsWith("reject-")) throw original;
      });
      if (mode === "reject-remove-total-fence-failure") {
        for (const close of [
          bot.end,
          bot._client.end,
          bot._client.socket.end,
          bot._client.socket.destroy,
        ]) {
          close.mockImplementation(() => {
            throw new Error("transport unavailable");
          });
        }
      }
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      bot.on("removeListener", (event: string) => {
        if (event !== "path_update") return;
        if (mode.endsWith("-aborts")) controller.abort();
        else throw new Error("diagnostic observer removal failed");
      });

      const moving = adapter.moveTo({ x: 3, y: 64, z: 0 }, controller.signal);
      const outcome = moving.then(
        () => null,
        (error: unknown) => error,
      );
      const error = await outcome;
      expect(error).toMatchObject({ name: errorName });
      if (errorName === "NoPath") expect(error).toBe(original);
      expect(bot.listenerCount("path_update")).toBe(0);
      if (closes) expect(bot.end).toHaveBeenCalledOnce();
      else expect(bot.end).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      label: "within the existing radius",
      current: { x: 0.5, y: 64, z: 0.5 },
      target: { x: 1.5, y: 64, z: 0.5 },
      grounded: true,
      arrived: true,
    },
    {
      label: "negative fractional cells outside the radius",
      current: { x: -0.1, y: 64, z: -0.1 },
      target: { x: 0.5, y: 64, z: 0.5 },
      grounded: true,
      arrived: false,
    },
    {
      label: "standing on a partial block",
      current: { x: 0.5, y: 64.5, z: 0.5 },
      target: { x: 1.5, y: 65, z: 0.5 },
      grounded: true,
      arrived: true,
    },
    {
      label: "a negative partial-block height",
      current: { x: 0.5, y: -0.5, z: 0.5 },
      target: { x: 1.5, y: 0, z: 0.5 },
      grounded: true,
      arrived: true,
    },
    {
      label: "a partial height still outside the radius",
      current: { x: 0.5, y: 64.5, z: 0.5 },
      target: { x: 2.5, y: 65, z: 0.5 },
      grounded: true,
      arrived: false,
    },
    {
      label: "an untrusted nonboolean ground flag",
      current: { x: 0.5, y: 64.5, z: 0.5 },
      target: { x: 1.5, y: 65, z: 0.5 },
      grounded: "true",
      arrived: false,
    },
    {
      label: "an airborne fractional height",
      current: { x: 0.5, y: 64.5, z: 0.5 },
      target: { x: 1.5, y: 65, z: 0.5 },
      grounded: false,
      arrived: false,
    },
    {
      label: "an integer height outside the goal sphere",
      current: { x: 0.5, y: 64, z: 0.5 },
      target: { x: 1.5, y: 65, z: 0.5 },
      grounded: true,
      arrived: false,
    },
    {
      label: "a nonfinite pose",
      current: { x: Number.NaN, y: 64, z: 0 },
      target: { x: 1, y: 64, z: 0 },
      grounded: true,
      arrived: false,
    },
  ])(
    "checks fresh arrival for $label without changing the goal radius",
    async ({ current, target, grounded, arrived }) => {
      const bot = new FakeBot();
      Object.assign(bot.entity, { position: current, onGround: grounded });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const moving = adapter.moveTo(target, new AbortController().signal);
      if (arrived) await expect(moving).resolves.toBeUndefined();
      else await expect(moving).rejects.toMatchObject({ name: "NavigationArrivalNotConfirmed" });
      expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    },
  );

  it("rejects an empty-path fish approach before accepting reach from the wrong standing block", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    const require = createRequire(import.meta.url);
    const sdkGoto = require("mineflayer-pathfinder/lib/goto.js") as (
      bot: FakeBot,
      goal: unknown,
    ) => Promise<void>;
    bot.entities["17"] = {
      id: 17,
      name: "salmon",
      type: "mob",
      position: { x: 2.5, y: 63, z: 0.5 },
    };
    bot.blockAt.mockImplementation((position: unknown) => {
      const { x, y, z } = position as { x: number; y: number; z: number };
      if (x === 2 && y === 63 && z === 0) {
        return { name: "stone", boundingBox: "block", position: { x, y, z } };
      }
      if (x === 2 && (y === 64 || y === 65) && z === 0) {
        return { name: "air", boundingBox: "empty", position: { x, y, z } };
      }
      return { name: "water", boundingBox: "empty", position: { x, y, z } };
    });
    let desiredGoal: unknown = null;
    bot.pathfinder.setGoal.mockImplementation((goal) => {
      desiredGoal = goal;
      bot.emit("goal_updated", goal);
    });
    bot.pathfinder.goto.mockImplementation((goal) => sdkGoto(bot, goal));
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");
    const outcome = adapter.approachFoodFish(17, new AbortController().signal).then(
      () => ({ status: "resolved" }),
      (error: unknown) => ({ status: "rejected", error }),
    );
    await flush();
    bot.emit("path_update", { status: "noPath", path: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toMatchObject({
      status: "rejected",
      error: { name: "NavigationArrivalNotConfirmed" },
    });
    expect(desiredGoal).toBeNull();
    expect(bot.pathfinder.setMovements).toHaveBeenLastCalledWith(bot.pathfinder.movements);
    expect(bot.entity.position).toEqual({ x: 0, y: 64, z: 0 });
    expect(bot.attack).not.toHaveBeenCalled();
  });

  it.each(["moved", "replaced"] as const)(
    "does not confirm follow against a %s owner target",
    async (change) => {
      const bot = new FakeBot();
      const owner = { id: 1, name: "player", type: "player", position: { x: 2, y: 64, z: 0 } };
      bot.players.TestOwner = { entity: owner };
      bot.pathfinder.goto.mockImplementation(async () => {
        if (change === "moved") owner.position = { x: 20, y: 64, z: 0 };
        else bot.players.TestOwner = { entity: { ...owner } };
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      await expect(
        adapter.followOwner("TestOwner", 2, new AbortController().signal),
      ).rejects.toMatchObject({ name: "NavigationArrivalNotConfirmed" });
    },
  );

  it("preserves cancellation raised during a fresh follow arrival observation", async () => {
    const bot = new FakeBot();
    const controller = new AbortController();
    const owner = { id: 1, name: "player", type: "player", position: { x: 2, y: 64, z: 0 } };
    bot.players.TestOwner = { entity: owner };
    bot.pathfinder.goto.mockImplementation(async () => {
      Object.defineProperty(owner, "position", {
        get: () => {
          controller.abort();
          return { x: 2, y: 64, z: 0 };
        },
      });
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(adapter.followOwner("TestOwner", 2, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("checks the captured movement destination rather than a mutated caller object", async () => {
    const bot = new FakeBot();
    const target = { x: 4, y: 64, z: 0 };
    bot.pathfinder.goto.mockImplementation(async () => {
      target.x = 40;
      bot.entity.position = { x: 4, y: 64, z: 0 };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(adapter.moveTo(target, new AbortController().signal)).resolves.toBeUndefined();
  });

  it("allows a despawned drop after reaching its captured navigation destination without proving pickup", async () => {
    const bot = new FakeBot();
    const drop = { id: 8, name: "item", type: "other", position: { x: 4, y: 64, z: 0 } };
    bot.entities["8"] = drop;
    bot.pathfinder.goto.mockImplementation(async () => {
      delete bot.entities["8"];
      drop.position = { x: 40, y: 64, z: 0 };
      bot.entity.position = { x: 4, y: 64, z: 0 };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await adapter.snapshot("TestOwner");
    await expect(adapter.collectDropped(8, new AbortController().signal)).resolves.toBeUndefined();
    expect(bot.inventoryItems).toEqual([{ name: "stick", count: 2, type: 2 }]);
  });

  it.each(["move", "follow", "collect"] as const)(
    "quiesces a %s after the real SDK goto rejects a retained timeout path",
    async (kind) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      const require = createRequire(import.meta.url);
      const sdkGoto = require("mineflayer-pathfinder/lib/goto.js") as (
        bot: FakeBot,
        goal: unknown,
      ) => Promise<void>;
      // Model the SDK's synchronous goal/path/control effects, not its goto promise.
      let desiredGoal: unknown = null;
      let retainedPath: unknown[] = [];
      let stopPending = false;
      let forward = false;
      bot.pathfinder.stop.mockImplementation(() => {
        stopPending = true;
      });
      bot.clearControlStates.mockImplementation(() => {
        forward = false;
      });
      bot.pathfinder.setGoal.mockImplementation((goal) => {
        desiredGoal = goal;
        bot.emit("goal_updated", goal);
        retainedPath = [];
        bot.clearControlStates();
        if (stopPending) {
          desiredGoal = null;
          stopPending = false;
          bot.emit("path_stop");
        }
      });
      bot.pathfinder.goto.mockImplementation((goal) => sdkGoto(bot, goal));
      bot.players.TestOwner = {
        entity: { id: 1, name: "player", type: "player", position: { x: 2, y: 64, z: 2 } },
      };
      bot.entities["8"] = { id: 8, name: "item", type: "other", position: { x: 3, y: 64, z: 3 } };
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      if (kind === "collect") await adapter.snapshot("TestOwner");
      const signal = new AbortController().signal;
      const moving =
        kind === "move"
          ? adapter.moveTo({ x: 10, y: 64, z: 10 }, signal)
          : kind === "follow"
            ? adapter.followOwner("TestOwner", 2, signal)
            : adapter.collectDropped(8, signal);
      const rejected = expect(moving).rejects.toMatchObject({
        name: "Timeout",
        message: "Took to long to decide path to goal!",
      });
      await flush();
      expect(desiredGoal).not.toBeNull();
      const partialPath = [{ x: 1, y: 64, z: 1 }];
      bot.emit("path_update", { status: "timeout", path: partialPath });
      // Real monitorMovement assigns the partial path AFTER path_update emission.
      retainedPath = partialPath;
      forward = true;
      await vi.advanceTimersByTimeAsync(0);
      await rejected;
      expect({ desiredGoal, retainedPath, stopPending, forward }).toEqual({
        desiredGoal: null,
        retainedPath: [],
        stopPending: false,
        forward: false,
      });
      expect((await adapter.snapshot("TestOwner")).botPosition).toEqual({ x: 0, y: 64, z: 0 });
      // The next target is far enough for a dry walk. Its chunk is loaded.
      bot.blockAt.mockReturnValue({ name: "air", position: new Vec3(20, 64, 20) });
      const next = adapter.moveTo({ x: 20, y: 64, z: 20 }, signal);
      await flush();
      expect(stopPending).toBe(false);
      expect(desiredGoal).not.toBeNull();
      bot.entity.position = { x: 20, y: 64, z: 20 };
      bot.emit("goal_reached");
      desiredGoal = null;
      await vi.advanceTimersByTimeAsync(0);
      await expect(next).resolves.toBeUndefined();
      expect(bot.end).not.toHaveBeenCalled();
    },
  );

  it.each(["stop", "setGoal", "controls"] as const)(
    "fences a failed motion when %s cleanup throws while preserving the original error",
    async (cleanup) => {
      const bot = new FakeBot();
      const failure = new Error("controlled planning failure");
      bot.pathfinder.goto.mockRejectedValue(failure);
      const cleanupMethod =
        cleanup === "controls" ? bot.clearControlStates : bot.pathfinder[cleanup];
      cleanupMethod.mockImplementation(() => {
        throw new Error("cleanup unavailable");
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      await expect(
        adapter.moveTo({ x: 10, y: 64, z: 10 }, new AbortController().signal),
      ).rejects.toBe(failure);
      await expect(adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
      expect(bot.end).toHaveBeenCalledOnce();
    },
  );

  it.each(["stop", "fence"] as const)(
    "preserves the owned motion failure when %s synchronously aborts during cleanup",
    async (cleanup) => {
      const bot = new FakeBot();
      const failure = new Error("original planning failure");
      bot.pathfinder.goto.mockRejectedValue(failure);
      const controller = new AbortController();
      if (cleanup === "stop") bot.pathfinder.stop.mockImplementation(() => controller.abort());
      else
        bot.pathfinder.setGoal.mockImplementation(() => {
          throw new Error("goal cleanup failed");
        });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      adapter.onEvent((event) => {
        if (event.kind === "disconnected") controller.abort();
      });
      const settlements: unknown[] = [];
      const moving = adapter.moveTo({ x: 10, y: 64, z: 10 }, controller.signal);
      void moving.then(
        () => settlements.push("success"),
        (error: unknown) => settlements.push(error),
      );
      await expect(moving).rejects.toBe(failure);
      await flush();
      expect(controller.signal.aborted).toBe(true);
      expect(settlements).toEqual([failure]);
      if (cleanup === "stop") {
        await expect(adapter.snapshot("TestOwner")).resolves.toBeDefined();
        expect(bot.end).not.toHaveBeenCalled();
      } else {
        await expect(adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
        expect(bot.end).toHaveBeenCalledOnce();
      }
    },
  );

  it("keeps an abort observed before a deferred motion failure as AbortError", async () => {
    const bot = new FakeBot();
    const pending = deferred();
    bot.pathfinder.goto.mockReturnValue(pending.promise);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const moving = adapter.moveTo({ x: 10, y: 64, z: 10 }, controller.signal);
    const aborted = expect(moving).rejects.toMatchObject({ name: "AbortError" });
    await flush();
    controller.abort();
    pending.reject(new Error("late path failure"));
    await aborted;
    await flush();
    await expect(adapter.snapshot("TestOwner")).resolves.toBeDefined();
    expect(bot.end).not.toHaveBeenCalled();
  });

  it("preserves a failed motion transport-fence error through synchronous stop reentry", async () => {
    const bot = new FakeBot();
    bot.pathfinder.goto.mockRejectedValue(new Error("planning failure"));
    bot.pathfinder.setGoal.mockImplementation(() => {
      throw new Error("goal cleanup failed");
    });
    for (const close of [
      bot.end,
      bot._client.end,
      bot._client.socket.end,
      bot._client.socket.destroy,
    ]) {
      close.mockImplementation(() => {
        throw new Error("transport unavailable");
      });
    }
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    adapter.onEvent((event) => {
      if (event.kind === "disconnected") controller.abort();
    });
    const settlements: string[] = [];
    const moving = adapter.moveTo({ x: 10, y: 64, z: 10 }, controller.signal);
    void moving.then(
      () => settlements.push("success"),
      (error: Error) => settlements.push(error.name),
    );
    await expect(moving).rejects.toMatchObject({ name: "MineflayerTransportFenceError" });
    await flush();
    expect(settlements).toEqual(["MineflayerTransportFenceError"]);
    await expect(adapter.jump(new AbortController().signal)).rejects.toThrow("not connected");
  });

  it.each(["reject", "resolve"] as const)(
    "ignores a late motion %s after replacement instead of stopping the new session",
    async (settlement) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      const pending = deferred();
      bot.pathfinder.goto.mockReturnValue(pending.promise);
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const moving = adapter.moveTo({ x: 10, y: 64, z: 10 }, new AbortController().signal);
      const aborted = expect(moving).rejects.toMatchObject({ name: "AbortError" });
      await flush();
      bot.emit("end", "connection lost");
      await aborted;
      const replacement = new FakeBot();
      createBot.mockReturnValue(replacement);
      await vi.advanceTimersByTimeAsync(1_000);
      replacement.emit("spawn");
      await flush();
      replacement.pathfinder.stop.mockClear();
      replacement.pathfinder.setGoal.mockClear();
      replacement.clearControlStates.mockClear();
      if (settlement === "reject") pending.reject(new Error("late planning failure"));
      else pending.resolve();
      await flush();
      await flush();
      expect((await adapter.snapshot("TestOwner")).botPosition).toEqual({ x: 0, y: 64, z: 0 });
      expect(replacement.pathfinder.stop).not.toHaveBeenCalled();
      expect(replacement.pathfinder.setGoal).not.toHaveBeenCalled();
      expect(replacement.clearControlStates).not.toHaveBeenCalled();
      expect(replacement.end).not.toHaveBeenCalled();
    },
  );

  it.each([
    { cleanup: "none", connected: true, errorName: "NavigationArrivalNotConfirmed" },
    { cleanup: "stop", connected: false, errorName: "NavigationArrivalNotConfirmed" },
    { cleanup: "setGoal", connected: false, errorName: "NavigationArrivalNotConfirmed" },
    { cleanup: "controls", connected: false, errorName: "NavigationArrivalNotConfirmed" },
    { cleanup: "stopAbort", connected: true, errorName: "NavigationArrivalNotConfirmed" },
    { cleanup: "fenceAbort", connected: false, errorName: "NavigationArrivalNotConfirmed" },
    { cleanup: "totalFence", connected: false, errorName: "MineflayerTransportFenceError" },
  ])(
    "retains arrival failure priority and exact-session cleanup for $cleanup",
    async ({ cleanup, connected, errorName }) => {
      const bot = new FakeBot();
      const controller = new AbortController();
      if (cleanup === "stopAbort") bot.pathfinder.stop.mockImplementation(() => controller.abort());
      const failedCleanup =
        cleanup === "controls"
          ? bot.clearControlStates
          : cleanup === "stop"
            ? bot.pathfinder.stop
            : bot.pathfinder.setGoal;
      if (!["none", "stopAbort"].includes(cleanup))
        failedCleanup.mockImplementation(() => {
          throw new Error("cleanup failed");
        });
      if (cleanup === "totalFence") {
        for (const close of [
          bot.end,
          bot._client.end,
          bot._client.socket.end,
          bot._client.socket.destroy,
        ]) {
          close.mockImplementation(() => {
            throw new Error("transport unavailable");
          });
        }
      }
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      adapter.onEvent((event) => {
        if (event.kind === "disconnected") controller.abort();
      });
      const settlements: string[] = [];
      const moving = adapter.moveTo({ x: 4, y: 64, z: 0 }, controller.signal);
      void moving.then(
        () => settlements.push("success"),
        (error: Error) => settlements.push(error.name),
      );
      await expect(moving).rejects.toMatchObject({ name: errorName });
      await flush();
      expect(settlements).toEqual([errorName]);
      if (connected) await expect(adapter.snapshot("TestOwner")).resolves.toBeDefined();
      else await expect(adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    "refuses a nonfinite or negative follow range %s",
    async (range) => {
      const bot = new FakeBot();
      bot.players.TestOwner = {
        entity: { id: 1, name: "player", type: "player", position: { x: 0, y: 64, z: 0 } },
      };
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      await expect(
        adapter.followOwner("TestOwner", range, new AbortController().signal),
      ).rejects.toMatchObject({ name: "NavigationArrivalNotConfirmed" });
    },
  );

  it.each(["resolve", "reject"] as const)(
    "fences a cancelled navigation when the SDK %s before cleanup is confirmed",
    async (settlement) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      const pending = deferred();
      bot.pathfinder.goto.mockReturnValue(pending.promise);
      bot.pathfinder.setGoal.mockImplementation(() => {
        throw new Error("goal cleanup unavailable");
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const controller = new AbortController();
      const moving = adapter.moveTo({ x: 4, y: 64, z: 0 }, controller.signal);
      const rejected = expect(moving).rejects.toMatchObject({ name: "AbortError" });
      await flush();
      controller.abort();
      if (settlement === "resolve") pending.resolve();
      else pending.reject(new Error("SDK cancellation acknowledgement"));
      await rejected;
      expect(bot.end).toHaveBeenCalledOnce();
      await expect(adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
    },
  );

  it.each(["end", "world"] as const)(
    "rejects navigation completion when %s cancels it during cleanup",
    async (change) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      const replacement = new FakeBot();
      createBot.mockReturnValueOnce(bot).mockReturnValue(replacement);
      const adapter = createOwnedAdapter(config());
      const controller = new AbortController();
      const lifecycle: string[] = [];
      adapter.onEvent((event) => {
        lifecycle.push(event.kind);
        // World changes keep the connection; the application cancels its action signal.
        if (event.kind === "world_changed") controller.abort();
      });
      const connecting = adapter.connect();
      await flush();
      bot._client.emit("login", { worldState: { name: "minecraft:overworld" } });
      bot.emit("spawn");
      await connecting;
      bot.pathfinder.stop.mockImplementationOnce(() => {
        if (change === "end") bot.emit("end", "connection lost during completion");
        else bot._client.emit("respawn", { worldState: { name: "custom:completion_world" } });
      });
      await expect(adapter.moveTo({ x: 1, y: 64, z: 0 }, controller.signal)).rejects.toMatchObject({
        name: "AbortError",
      });
      if (change === "end") {
        await vi.advanceTimersByTimeAsync(1_000);
        replacement.emit("spawn");
        await flush();
        expect((await adapter.snapshot("TestOwner")).botPosition).toEqual({ x: 0, y: 64, z: 0 });
        expect(replacement.pathfinder.stop).not.toHaveBeenCalled();
        expect(replacement.pathfinder.setGoal).not.toHaveBeenCalled();
        expect(replacement.clearControlStates).not.toHaveBeenCalled();
      } else {
        expect(lifecycle).toEqual(["connected", "world_changed"]);
        expect(controller.signal.aborted).toBe(true);
        await expect(adapter.snapshot("TestOwner")).resolves.toBeDefined();
        expect(createBot).toHaveBeenCalledOnce();
      }
    },
  );

  it("keeps the session connected when Mineflayer synchronously stops pathfinding", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.pathfinder.goto.mockImplementation(() => new Promise<void>(() => undefined));
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const moving = adapter.moveTo({ x: 10, y: 64, z: 10 }, controller.signal);
    await flush();
    let outcome = "pending";
    void moving.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "aborted";
      },
    );

    controller.abort();
    expect(bot.pathfinder.stop).toHaveBeenCalledOnce();
    await settleMicrotasks();

    expect(outcome).toBe("aborted");
    expect(bot.end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bot.end).not.toHaveBeenCalled();
    await adapter.disconnect();
  });

  it.each([
    { kind: "move", partial: false },
    { kind: "move", partial: true },
    { kind: "follow", partial: false },
    { kind: "collect", partial: false },
    { kind: "fish", partial: false },
  ] as const)(
    "quiesces a real SDK empty-success $kind before releasing a partial=$partial arrival",
    async ({ kind, partial }) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      const require = createRequire(import.meta.url);
      const sdkGoto = require("mineflayer-pathfinder/lib/goto.js") as (
        bot: FakeBot,
        goal: unknown,
      ) => Promise<void>;
      bot.players.TestOwner = {
        entity: { id: 1, name: "player", type: "player", position: { x: 1, y: 64, z: 0 } },
      };
      bot.entities["8"] = { id: 8, name: "item", type: "other", position: { x: 1, y: 64, z: 0 } };
      bot.entities["17"] = {
        id: 17,
        name: "salmon",
        type: "mob",
        position: { x: 2.5, y: 63, z: 0.5 },
      };
      if (partial)
        Object.assign(bot.entity, { position: { x: 0.5, y: 64.5, z: 0.5 }, onGround: true });
      if (kind === "fish") {
        bot.entity.position = { x: 2.5, y: 64, z: 0.5 };
        bot.blockAt.mockImplementation((position: unknown) => {
          const { x, y, z } = position as { x: number; y: number; z: number };
          if (x === 2 && y === 63 && z === 0)
            return { name: "stone", boundingBox: "block", position: { x, y, z } };
          if (x === 2 && (y === 64 || y === 65) && z === 0)
            return { name: "air", boundingBox: "empty", position: { x, y, z } };
          return { name: "water", boundingBox: "empty", position: { x, y, z } };
        });
      }
      let desiredGoal: unknown = null;
      let forward = false;
      let stopPending = false;
      bot.pathfinder.stop.mockImplementation(() => {
        stopPending = true;
      });
      bot.clearControlStates.mockImplementation(() => {
        forward = false;
      });
      bot.pathfinder.setGoal.mockImplementation((goal) => {
        desiredGoal = goal;
        bot.emit("goal_updated", goal);
        bot.clearControlStates();
        if (stopPending) {
          desiredGoal = null;
          stopPending = false;
          bot.emit("path_stop");
        }
      });
      bot.pathfinder.goto.mockImplementation((goal) => sdkGoto(bot, goal));
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      if (kind === "collect" || kind === "fish") await adapter.snapshot("TestOwner");
      const signal = new AbortController().signal;
      const moving =
        kind === "move"
          ? adapter.moveTo(partial ? { x: 1.5, y: 65, z: 0.5 } : { x: 1, y: 64, z: 0 }, signal)
          : kind === "follow"
            ? adapter.followOwner("TestOwner", 2, signal)
            : kind === "collect"
              ? adapter.collectDropped(8, signal)
              : adapter.approachFoodFish(17, signal);
      const outcome = moving.then(
        () => "completed",
        (error: Error) => error.name,
      );
      await flush();
      const controlsBefore = bot.clearControlStates.mock.calls.length;
      bot.emit("path_update", { status: "success", path: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(await outcome).toBe("completed");
      expect({ desiredGoal, forward, stopPending }).toEqual({
        desiredGoal: null,
        forward: false,
        stopPending: false,
      });
      expect(bot.clearControlStates.mock.calls.length).toBeGreaterThan(controlsBefore);
      bot.players.TestOwner.entity!.position = { x: 40, y: 64, z: 0 };
      await vi.advanceTimersByTimeAsync(50);
      expect(desiredGoal).toBeNull();
      expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
      expect(bot.end).not.toHaveBeenCalled();
    },
  );

  it.each([
    { cleanup: "stop", errorName: "NavigationCleanupFailed" },
    { cleanup: "setGoal", errorName: "NavigationCleanupFailed" },
    { cleanup: "controls", errorName: "NavigationCleanupFailed" },
    { cleanup: "stopAbort", errorName: "AbortError" },
    { cleanup: "abortAndFail", errorName: "NavigationCleanupFailed" },
    { cleanup: "fenceAbort", errorName: "NavigationCleanupFailed" },
    { cleanup: "totalFence", errorName: "MineflayerTransportFenceError" },
  ])(
    "keeps successful navigation owned through $cleanup completion cleanup",
    async ({ cleanup, errorName }) => {
      const bot = new FakeBot();
      const controller = new AbortController();
      if (["stopAbort", "abortAndFail"].includes(cleanup))
        bot.pathfinder.stop.mockImplementation(() => controller.abort());
      if (cleanup !== "stopAbort") {
        const method =
          cleanup === "controls" || cleanup === "abortAndFail"
            ? bot.clearControlStates
            : cleanup === "stop"
              ? bot.pathfinder.stop
              : bot.pathfinder.setGoal;
        method.mockImplementation(() => {
          throw new Error("completion cleanup unavailable");
        });
      }
      if (cleanup === "totalFence") {
        for (const close of [
          bot.end,
          bot._client.end,
          bot._client.socket.end,
          bot._client.socket.destroy,
        ])
          close.mockImplementation(() => {
            throw new Error("transport unavailable");
          });
      }
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      adapter.onEvent((event) => {
        if (event.kind === "disconnected") controller.abort();
      });
      const settlements: string[] = [];
      const moving = adapter.moveTo({ x: 1, y: 64, z: 0 }, controller.signal);
      void moving.then(
        () => settlements.push("completed"),
        (error: Error) => settlements.push(error.name),
      );
      await expect(moving).rejects.toMatchObject({ name: errorName });
      await flush();
      expect(settlements).toEqual([errorName]);
      if (cleanup === "stopAbort")
        await expect(adapter.snapshot("TestOwner")).resolves.toBeDefined();
      else await expect(adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
    },
  );

  it("clears Mineflayer's stop latch before starting the next movement", async () => {
    const bot = new FakeBot();
    bot.blockAt.mockReturnValue({ name: "air", boundingBox: "empty" });
    let stopPending = false;
    bot.pathfinder.stop.mockImplementation(() => {
      stopPending = true;
    });
    bot.pathfinder.setGoal.mockImplementation((goal) => {
      if (goal === null) stopPending = false;
    });
    bot.pathfinder.goto
      .mockImplementationOnce(() => new Promise<void>(() => undefined))
      .mockImplementation(async () => {
        if (stopPending) {
          const error = new Error("path was stopped before it could start");
          error.name = "PathStopped";
          throw error;
        }
        bot.entity.position = { x: 20, y: 64, z: 20 };
      });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const firstMove = adapter.moveTo({ x: 10, y: 64, z: 10 }, controller.signal);
    await flush();

    controller.abort();
    await expect(firstMove).rejects.toMatchObject({ name: "AbortError" });

    await expect(
      adapter.moveTo({ x: 20, y: 64, z: 20 }, new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(bot.end).not.toHaveBeenCalled();
    await adapter.disconnect();
  });

  it.each(["follow", "collect"] as const)(
    "keeps the session connected when Mineflayer synchronously stops a never-settling %s path",
    async (kind) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      bot.pathfinder.goto.mockImplementation(() => new Promise<void>(() => undefined));
      bot.players.TestOwner = {
        entity: {
          id: 1,
          name: "player",
          type: "player",
          position: { x: 2, y: 64, z: 2 },
        },
      };
      bot.entities["8"] = {
        id: 8,
        name: "item",
        type: "other",
        position: { x: 3, y: 64, z: 3 },
      };
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      if (kind === "collect") await adapter.snapshot("TestOwner");
      const controller = new AbortController();
      const operation =
        kind === "follow"
          ? adapter.followOwner("TestOwner", 2, controller.signal)
          : adapter.collectDropped(8, controller.signal);
      let outcome = "pending";
      void operation.then(
        () => {
          outcome = "resolved";
        },
        () => {
          outcome = "aborted";
        },
      );
      await flush();

      controller.abort();
      expect(bot.pathfinder.stop).toHaveBeenCalledOnce();
      await settleMicrotasks();
      expect(outcome).toBe("aborted");
      expect(bot.end).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(outcome).toBe("aborted");
      expect(bot.end).not.toHaveBeenCalled();
      await expect(operation).rejects.toMatchObject({ name: "AbortError" });
      await adapter.disconnect();
    },
  );

  it("reopens the ActionExecutor gate after a world change cancels a path without replacing the session", async () => {
    const bot = new FakeBot();
    bot.blockAt.mockReturnValue({ name: "air", boundingBox: "empty" });
    bot.pathfinder.goto
      .mockImplementationOnce(() => new Promise<void>(() => undefined))
      .mockImplementationOnce(async () => {
        bot.entity.position = { x: 20, y: 64, z: 20 };
      });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const lifecycle: string[] = [];
    let executor: ActionExecutor | undefined;
    adapter.onEvent((event) => {
      lifecycle.push(event.kind);
      if (event.kind === "world_changed") executor?.stopAll();
    });
    const connecting = adapter.connect();
    await flush();
    bot._client.emit("login", { worldState: { name: "minecraft:overworld" } });
    bot.emit("spawn");
    await connecting;
    const confirmations = new ConfirmationStore();
    executor = new ActionExecutor(
      adapter,
      {
        evaluate: () => ({ kind: "allow" }),
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      confirmations,
      () => "TestOwner",
    );
    const context = {
      spawn: { x: 0, y: 64, z: 0 },
      owner: { x: 0, y: 64, z: 0 },
    };
    const active = executor.execute(
      { kind: "move_to", position: { x: 10, y: 64, z: 10 } },
      context,
    );
    const queued = executor.execute({ kind: "jump" }, context);
    await flush();
    await flush();
    await flush();
    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();

    bot._client.emit("respawn", { worldState: { name: "custom:mirror_world" } });
    await flush();

    await expect(Promise.all([active, queued])).resolves.toEqual([
      { status: "cancelled" },
      { status: "cancelled" },
    ]);
    expect(bot.waitForTicks).not.toHaveBeenCalled();
    expect(bot.end).not.toHaveBeenCalled();
    expect(createBot).toHaveBeenCalledOnce();
    const subsequent = executor.execute(
      { kind: "move_to", position: { x: 20, y: 64, z: 20 } },
      context,
    );

    await expect(subsequent).resolves.toEqual({ status: "completed" });
    expect(lifecycle).toEqual(["connected", "world_changed"]);
    expect(bot.pathfinder.goto).toHaveBeenCalledTimes(2);
    await adapter.disconnect();
  });

  it("fails the active action and blocks all primitives after every transport fence fallback throws", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.pathfinder.goto.mockImplementation(() => new Promise<void>(() => undefined));
    bot.pathfinder.stop.mockImplementation(() => {
      throw new Error("pathfinder stop failed");
    });
    bot.end.mockImplementation(() => {
      throw new Error("bot end failed");
    });
    bot._client.end.mockImplementation(() => {
      throw new Error("client end failed");
    });
    Object.assign(bot._client, {
      socket: {
        end: vi.fn(() => {
          throw new Error("socket end failed");
        }),
        destroy: vi.fn(() => {
          throw new Error("socket destroy failed");
        }),
      },
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const events: unknown[] = [];
    adapter.onEvent((event) => events.push(event));
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const confirmations = new ConfirmationStore();
    const executor = new ActionExecutor(
      adapter,
      {
        evaluate: () => ({ kind: "allow" }),
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      confirmations,
      () => "TestOwner",
    );
    const context = {
      spawn: { x: 0, y: 64, z: 0 },
      owner: { x: 0, y: 64, z: 0 },
    };
    const active = executor.execute(
      { kind: "move_to", position: { x: 10, y: 64, z: 10 } },
      context,
    );
    const queued = executor.execute({ kind: "jump" }, context);
    await flush();
    await flush();
    await flush();
    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();

    executor.stopAll();
    const activeResult = expect(active).resolves.toMatchObject({
      status: "failed",
      reason: expect.stringContaining("physical transport fence failed"),
    });
    const queuedResult = expect(queued).resolves.toEqual({ status: "cancelled" });
    await vi.advanceTimersByTimeAsync(1_000);

    await activeResult;
    await queuedResult;
    await expect(adapter.connect()).rejects.toThrow("adapter is stopped");
    const subsequent = executor.execute(
      { kind: "move_to", position: { x: 20, y: 64, z: 20 } },
      context,
    );
    await expect(subsequent).resolves.toMatchObject({
      status: "failed",
      reason: expect.stringContaining("not connected"),
    });
    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    expect(bot.waitForTicks).not.toHaveBeenCalled();
    expect(
      events.filter((event) => (event as { kind?: string }).kind === "connection_failed"),
    ).toEqual([{ kind: "connection_failed", code: "MINECRAFT_TRANSPORT_FENCE_FAILED" }]);
  });

  it("rejects a fatal explicit disconnect while settling active and queued actions without new primitives", async () => {
    const bot = new FakeBot();
    bot.pathfinder.goto.mockImplementation(() => new Promise<void>(() => undefined));
    bot.end.mockImplementation(() => {
      throw new Error("bot end failed");
    });
    bot._client.socket.end.mockImplementation(() => {
      throw new Error("socket end failed");
    });
    bot._client.socket.destroy.mockImplementation(() => {
      throw new Error("socket destroy failed");
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const confirmations = new ConfirmationStore();
    const executor = new ActionExecutor(
      adapter,
      {
        evaluate: () => ({ kind: "allow" }),
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      confirmations,
      () => "TestOwner",
    );
    const context = {
      spawn: { x: 0, y: 64, z: 0 },
      owner: { x: 0, y: 64, z: 0 },
    };
    const results: string[] = [];
    executor.onResult((result) => results.push(result.status));
    const active = executor.execute(
      { kind: "move_to", position: { x: 10, y: 64, z: 10 } },
      context,
    );
    const queued = executor.execute({ kind: "jump" }, context);
    await flush();
    await flush();
    await flush();
    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();

    await expect(adapter.disconnect()).rejects.toThrow("physical transport fence failed");
    await expect(active).resolves.toEqual({ status: "cancelled" });
    await expect(queued).resolves.toMatchObject({
      status: "failed",
      reason: expect.stringContaining("not connected"),
    });
    const subsequent = executor.execute(
      { kind: "move_to", position: { x: 20, y: 64, z: 20 } },
      context,
    );
    await expect(subsequent).resolves.toMatchObject({
      status: "failed",
      reason: expect.stringContaining("not connected"),
    });

    expect(results).toEqual(["cancelled", "failed", "failed"]);
    expect(bot.pathfinder.goto).toHaveBeenCalledOnce();
    expect(bot.waitForTicks).not.toHaveBeenCalled();
    expect(bot._client.end).not.toHaveBeenCalled();
    expect(bot._client.socket.end).toHaveBeenCalledOnce();
    expect(bot._client.socket.destroy).toHaveBeenCalledOnce();
  });

  it.each(["disconnect", "outage"] as const)(
    "does not start a queued action after connection-driven %s cancellation",
    async (cancellationKind) => {
      vi.useFakeTimers();
      const bot = new FakeBot();
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const moving = adapter.moveTo({ x: 10, y: 64, z: 10 }, new AbortController().signal);
      const rejected = expect(moving).rejects.toMatchObject({ name: "AbortError" });

      if (cancellationKind === "disconnect") {
        await adapter.disconnect();
      } else {
        bot.emit("end", "socket closed");
      }

      await rejected;
      await flush();
      await flush();
      expect(bot.pathfinder.goto).not.toHaveBeenCalled();

      await adapter.disconnect();
      vi.useRealTimers();
    },
  );

  describe("approved house plank selection", () => {
    const target = { x: 1, y: 64, z: 1 };
    const plank = (slot: number, count = 1) => ({
      slot,
      count,
      type: 5,
      name: "oak_planks",
      metadata: 0,
      stackSize: 64,
      stackId: null,
      nbt: null,
      components: [],
      removedComponents: [],
      componentMap: new Map(),
    });

    async function setup(items: ReturnType<typeof plank>[]) {
      const bot = new FakeBot();
      const entry = { id: 5, name: "oak_planks" };
      Object.assign(bot.registry.itemsByName, { oak_planks: entry });
      Object.assign(bot.registry.blocksByName, { oak_planks: entry });
      bot.blockAt.mockImplementation((value) => {
        const at = value as typeof target;
        return at.x === 1 && at.y === 63 && at.z === 1
          ? { name: "dirt", position: at, boundingBox: "block" }
          : { name: "air", position: at, boundingBox: "empty" };
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const slots = Array<FakeItem | null>(46).fill(null);
      for (const item of items) slots[item.slot] = item;
      Object.assign(bot.inventory, {
        inventoryStart: 9,
        inventoryEnd: 45,
        hotbarStart: 36,
        selectedItem: null,
        slots,
      });
      Object.assign(bot, { version: "1.21.5", quickBarSlot: 2 });
      bot.inventoryItems = items;
      bot.heldItem = slots[38] ?? null;
      bot.equip.mockImplementation(async (value) => {
        const stack = value as ReturnType<typeof plank>;
        if (stack.slot < 36) {
          slots[stack.slot] = null;
          stack.slot = 36;
          slots[36] = stack;
        }
        Object.assign(bot, { quickBarSlot: stack.slot - 36 });
        bot.heldItem = stack;
      });
      const place = (scope?: "house") =>
        adapter.placeBlock(target, "oak_planks", new AbortController().signal, scope);
      return { bot, adapter, place, slots };
    }

    it.each([
      ["held", [plank(9, 64), plank(36), plank(38)], 2],
      ["hotbar", [plank(9, 64), plank(44)], 1],
      ["largest reserve", [plank(9), plank(35, 63)], 1],
    ] as const)("keeps one equip and one placement for %s", async (_, stacks, index) => {
      const { bot, adapter, place } = await setup([...stacks]);
      await place("house");
      expect(bot.equip).toHaveBeenCalledExactlyOnceWith(stacks[index], "hand");
      expect(bot.placeBlock).toHaveBeenCalledTimes(1);
      await adapter.disconnect();
    });

    it("keeps first-match selection for ordinary non-house actions", async () => {
      const first = plank(9);
      const { bot, adapter, place } = await setup([first, plank(38)]);
      await place();
      expect(bot.equip).toHaveBeenCalledExactlyOnceWith(first, "hand");
      await adapter.disconnect();
    });

    it.each([
      { customName: "Keepsake" },
      { stackId: 1 },
      { nbt: {} },
      { metadata: 1 },
      { components: [{}] },
      { removedComponents: [1] },
      { componentMap: new Map([["custom_name", 1]]) },
      { components: undefined },
      { type: 6 },
      { count: 0 },
    ])("skips nonstandard held planks %j", async (extra) => {
      const spare = plank(36);
      const special = Object.assign(plank(38), extra);
      const { bot, adapter, place } = await setup([spare, special]);
      await place("house");
      expect(bot.equip).toHaveBeenCalledExactlyOnceWith(spare, "hand");
      await adapter.disconnect();
    });

    it("uses an empty hotbar slot beside a named stack", async () => {
      const main = plank(9);
      const named = Object.assign(plank(38), { customName: "Keepsake" });
      const { bot, adapter, place, slots } = await setup([main, named]);
      await place("house");
      expect(bot.equip).toHaveBeenCalledExactlyOnceWith(main, "hand");
      expect(slots[38]).toBe(named);
      await adapter.disconnect();
    });

    it("does not report named planks as missing", async () => {
      const { bot, adapter, place } = await setup([
        Object.assign(plank(9), { customName: "Keepsake" }),
      ]);
      await expect(place("house")).rejects.toThrow("HOUSE_PLAIN_PLANKS_REQUIRED");
      expect(bot.equip).not.toHaveBeenCalled();
      await adapter.disconnect();
    });

    it("stops before an SDK reserve swap into a special full hotbar", async () => {
      const bar = Array.from({ length: 9 }, (_, index) =>
        Object.assign(plank(36 + index), { metadata: 1 }),
      );
      const { bot, adapter, place } = await setup([plank(9), ...bar]);
      await expect(place("house")).rejects.toThrow("HOUSE_FREE_SLOT_REQUIRED");
      expect(bot.equip).not.toHaveBeenCalled();
      expect(bot.placeBlock).not.toHaveBeenCalled();
      await adapter.disconnect();
    });

    it("rechecks the held stack after equip", async () => {
      const stack = plank(38);
      const { bot, adapter, place } = await setup([stack]);
      bot.equip.mockImplementationOnce(async () => {
        stack.componentMap.set("custom_name", 1);
      });
      await expect(place("house")).rejects.toThrow();
      expect(bot.placeBlock).not.toHaveBeenCalled();
      await adapter.disconnect();
    });
  });

  it.each([
    ["below", { x: 1, y: 63, z: 1 }, { x: 0, y: 1, z: 0 }],
    ["west", { x: 0, y: 64, z: 1 }, { x: 1, y: 0, z: 0 }],
    ["east", { x: 2, y: 64, z: 1 }, { x: -1, y: 0, z: 0 }],
    ["north", { x: 1, y: 64, z: 0 }, { x: 0, y: 0, z: 1 }],
    ["south", { x: 1, y: 64, z: 2 }, { x: 0, y: 0, z: -1 }],
    ["above", { x: 1, y: 65, z: 1 }, { x: 0, y: -1, z: 0 }],
  ] as const)(
    "places against the %s support with a face pointing to the requested target",
    async (_side, position, face) => {
      const bot = new FakeBot();
      const support = { name: "dirt", position, boundingBox: "block" };
      bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
      bot.blockAt.mockImplementation((value) => {
        const at = value as { x: number; y: number; z: number };
        return at.x === position.x && at.y === position.y && at.z === position.z
          ? support
          : { name: "air", position: at, boundingBox: "empty" };
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      await adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal);
      expect(bot.placeBlock).toHaveBeenCalledExactlyOnceWith(
        support,
        expect.objectContaining(face),
      );
      await adapter.disconnect();
    },
  );

  it.each(["initially", "while equipping"])("rejects a target occupied %s", async (when) => {
    const bot = new FakeBot();
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((position) => {
      const at = position as { y: number };
      if (at.y === 63) return { name: "dirt", position, boundingBox: "block" };
      const occupied = when === "initially" || bot.equip.mock.calls.length > 0;
      return {
        name: occupied ? "stone" : "air",
        position,
        boundingBox: occupied ? "block" : "empty",
      };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    await expect(
      adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal),
    ).rejects.toThrow("placement target is occupied");
    expect(bot.placeBlock).not.toHaveBeenCalled();
    if (when === "initially") expect(bot.equip).not.toHaveBeenCalled();
    await adapter.disconnect();
  });

  it("prefers the floor when several placement supports are available", async () => {
    const bot = new FakeBot();
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((position) => {
      const at = position as { x: number; y: number; z: number };
      if (at.x === 1 && at.y === 64 && at.z === 1)
        return { name: "air", position, boundingBox: "empty" };
      return { name: "dirt", position, boundingBox: "block" };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal);
    expect(bot.placeBlock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ position: expect.objectContaining({ x: 1, y: 63, z: 1 }) }),
      expect.objectContaining({ x: 0, y: 1, z: 0 }),
    );
    await adapter.disconnect();
  });

  it.each([null, "air", "water", "fire"])(
    "rejects placement with only %s neighbors before equipping or placing",
    async (name) => {
      const bot = new FakeBot();
      bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
      bot.blockAt.mockImplementation((position) =>
        name === null ? null : { name, position, boundingBox: "empty" },
      );
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      bot.blockAt.mockClear();

      await expect(
        adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal),
      ).rejects.toThrow("no supporting block at placement position");
      expect(bot.blockAt.mock.calls.map(([position]) => position)).toHaveLength(6);
      expect(bot.blockAt.mock.calls.map(([position]) => position)).toEqual(
        expect.arrayContaining([
          { x: 1, y: 63, z: 1 },
          { x: 0, y: 64, z: 1 },
          { x: 2, y: 64, z: 1 },
          { x: 1, y: 64, z: 0 },
          { x: 1, y: 64, z: 2 },
          { x: 1, y: 65, z: 1 },
        ]),
      );
      expect(bot.equip).not.toHaveBeenCalled();
      expect(bot.placeBlock).not.toHaveBeenCalled();
      await adapter.disconnect();
    },
  );

  it("rechecks placement support after equip before the SDK write", async () => {
    const bot = new FakeBot();
    let supportPresent = true;
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((value) => {
      const at = value as { x: number; y: number; z: number };
      return supportPresent && at.x === 1 && at.y === 63 && at.z === 1
        ? { name: "dirt", position: at, boundingBox: "block" }
        : { name: "air", position: at, boundingBox: "empty" };
    });
    bot.equip.mockImplementation(async () => {
      supportPresent = false;
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal),
    ).rejects.toThrow("no supporting block at placement position");
    expect(bot.placeBlock).not.toHaveBeenCalled();
    await adapter.disconnect();
  });

  it("accepts placement when the block update event times out after the target changed", async () => {
    const bot = new FakeBot();
    const support = { name: "dirt", position: { x: 1, y: 63, z: 1 }, boundingBox: "block" };
    const placed = { name: "stone", position: { x: 1, y: 64, z: 1 } };
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((position) =>
      (position as { y: number }).y === 63
        ? support
        : bot.placeBlock.mock.calls.length
          ? placed
          : { name: "air", position },
    );
    bot.placeBlock.mockRejectedValueOnce(
      new Error("Event blockUpdate:(1, 64, 1) did not fire within timeout of 5000ms"),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal),
    ).resolves.toBeUndefined();

    await adapter.disconnect();
  });

  it("preserves the block update timeout when the target did not change", async () => {
    const bot = new FakeBot();
    const support = { name: "dirt", position: { x: 1, y: 63, z: 1 }, boundingBox: "block" };
    const unchanged = { name: "water", position: { x: 1, y: 64, z: 1 } };
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((position) =>
      (position as { y: number }).y === 63 ? support : unchanged,
    );
    bot.placeBlock.mockRejectedValueOnce(
      new Error("Event blockUpdate:(1, 64, 1) did not fire within timeout of 5000ms"),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal),
    ).rejects.toThrow("Event blockUpdate:(1, 64, 1) did not fire within timeout of 5000ms");

    await adapter.disconnect();
  });

  it("waits for a late world update before confirming a timed-out placement", async () => {
    const bot = new FakeBot();
    const support = { name: "dirt", position: { x: 1, y: 63, z: 1 }, boundingBox: "block" };
    const placed = { name: "stone", position: { x: 1, y: 64, z: 1 } };
    let targetReads = 0;
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((value) => {
      const at = value as { x: number; y: number; z: number };
      if (at.x === 1 && at.y === 63 && at.z === 1) return support;
      if (at.x === 1 && at.y === 64 && at.z === 1) {
        if (!bot.placeBlock.mock.calls.length)
          return { name: "air", position: at, boundingBox: "empty" };
        targetReads += 1;
        return targetReads === 1 ? { name: "air", position: at, boundingBox: "empty" } : placed;
      }
      return { name: "air", position: at, boundingBox: "empty" };
    });
    bot.placeBlock.mockRejectedValueOnce(
      new Error("Event blockUpdate:(1, 64, 1) did not fire within timeout of 5000ms"),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(targetReads).toBe(2);

    await adapter.disconnect();
  });

  it("reports the unchanged target and neighbor names when a placement stays unconfirmed", async () => {
    const bot = new FakeBot();
    const neighborNames: Record<string, string> = {
      "0,-1,0": "dirt",
      "0,1,0": "glass",
      "0,0,-1": "air",
      "0,0,1": "oak_planks",
      "-1,0,0": "water",
      "1,0,0": "blue_bed",
    };
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((value) => {
      const at = value as { x: number; y: number; z: number };
      const offset = `${at.x - 1},${at.y - 64},${at.z - 1}`;
      if (offset === "0,0,0") return { name: "water", position: at };
      const name = neighborNames[offset] ?? "air";
      return {
        name,
        position: at,
        boundingBox: name === "dirt" ? "block" : "empty",
      };
    });
    bot.placeBlock.mockRejectedValueOnce(
      new Error("Event blockUpdate:(1, 64, 1) did not fire within timeout of 5000ms"),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal),
    ).rejects.toThrow(
      "Event blockUpdate:(1, 64, 1) did not fire within timeout of 5000ms; placement was not confirmed in the world within 1000ms: expected stone at (1, 64, 1) but found water; neighbors: down=dirt, up=glass, north=air, south=oak_planks, west=water, east=blue_bed",
    );
    expect(bot.blockAt.mock.calls.length).toBeGreaterThan(7);

    await adapter.disconnect();
  });

  it.each(["head", "foot"] as const)(
    "confirms a timed-out blue_bed placement when the target holds the bed %s",
    async (part) => {
      const bot = new FakeBot();
      const support = { name: "dirt", position: { x: 1, y: 63, z: 1 }, boundingBox: "block" };
      const bed = {
        name: "blue_bed",
        position: { x: 1, y: 64, z: 1 },
        getProperties: () => ({ part, facing: "east", occupied: false }),
      };
      bot.inventoryItems = [{ name: "blue_bed", type: 121, count: 1 }];
      bot.blockAt.mockImplementation((value) => {
        const at = value as { x: number; y: number; z: number };
        if (at.x === 1 && at.y === 63 && at.z === 1) return support;
        if (at.x === 1 && at.y === 64 && at.z === 1 && bot.placeBlock.mock.calls.length) return bed;
        return { name: "air", position: at, boundingBox: "empty" };
      });
      bot.placeBlock.mockRejectedValueOnce(
        new Error("Event blockUpdate:(1, 64, 1) did not fire within timeout of 5000ms"),
      );
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      await expect(
        adapter.placeBlock({ x: 1, y: 64, z: 1 }, "blue_bed", new AbortController().signal),
      ).resolves.toBeUndefined();

      await adapter.disconnect();
    },
  );

  it("does not accept a bed that appeared only next to the requested target", async () => {
    const bot = new FakeBot();
    bot.inventoryItems = [{ name: "blue_bed", type: 121, count: 1 }];
    bot.blockAt.mockImplementation((value) => {
      const at = value as { x: number; y: number; z: number };
      if (at.x === 1 && at.y === 63 && at.z === 1) {
        return { name: "dirt", position: at, boundingBox: "block" };
      }
      if (at.x === 2 && at.y === 64 && at.z === 1) {
        return {
          name: "blue_bed",
          position: at,
          getProperties: () => ({ part: "head", facing: "east", occupied: false }),
        };
      }
      return { name: "air", position: at, boundingBox: "empty" };
    });
    bot.placeBlock.mockRejectedValueOnce(
      new Error("Event blockUpdate:(1, 64, 1) did not fire within timeout of 5000ms"),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.placeBlock({ x: 1, y: 64, z: 1 }, "blue_bed", new AbortController().signal),
    ).rejects.toThrow(
      "placement was not confirmed in the world within 1000ms: expected blue_bed at (1, 64, 1) but found air; neighbors: down=dirt, up=air, north=air, south=air, west=air, east=blue_bed",
    );

    await adapter.disconnect();
  });

  it("does not confirm a placement failure that is not a missed block update", async () => {
    const bot = new FakeBot();
    const placed = { name: "stone", position: { x: 1, y: 64, z: 1 } };
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((value) => {
      const at = value as { x: number; y: number; z: number };
      if (at.x === 1 && at.y === 63 && at.z === 1) {
        return { name: "dirt", position: at, boundingBox: "block" };
      }
      return bot.placeBlock.mock.calls.length ? placed : { name: "air", position: at };
    });
    bot.placeBlock.mockRejectedValueOnce(
      new Error("No block has been placed : the block is still stone"),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await expect(
      adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", new AbortController().signal),
    ).rejects.toThrow("No block has been placed : the block is still stone");

    await adapter.disconnect();
  });

  it("stops waiting for placement confirmation when the action is aborted", async () => {
    const bot = new FakeBot();
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((value) => {
      const at = value as { x: number; y: number; z: number };
      if (at.x === 1 && at.y === 63 && at.z === 1) {
        return { name: "dirt", position: at, boundingBox: "block" };
      }
      return { name: "air", position: at, boundingBox: "empty" };
    });
    bot.placeBlock.mockRejectedValueOnce(
      new Error("Event blockUpdate:(1, 64, 1) did not fire within timeout of 5000ms"),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const placing = adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
    const rejection = expect(placing).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(bot.placeBlock).toHaveBeenCalledOnce(), { timeout: 500 });
    controller.abort();

    await rejection;

    await adapter.disconnect();
  });

  it("fences a deferred placement before stale equip completion can place", async () => {
    const bot = new FakeBot();
    bot.end.mockImplementation(() => {
      throw new Error("Mineflayer end failed");
    });
    bot.inventoryItems = [{ name: "stone", type: 1, count: 1 }];
    bot.blockAt.mockImplementation((position) =>
      (position as { y: number }).y === 63
        ? { name: "dirt", position, boundingBox: "block" }
        : { name: "air", position, boundingBox: "empty" },
    );
    let resolveEquip: (() => void) | undefined;
    bot.equip.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveEquip = resolve;
        }),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const placing = adapter.placeBlock({ x: 1, y: 64, z: 1 }, "stone", controller.signal);
    await flush();
    controller.abort();

    let outcome = "pending";
    void placing.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "aborted";
      },
    );
    await vi.waitFor(() => expect(outcome).toBe("aborted"), { timeout: 100 });
    expect(bot.end).toHaveBeenCalledOnce();
    expect(bot._client.end).not.toHaveBeenCalled();
    expect(bot._client.socket.end).toHaveBeenCalledOnce();
    expect(bot._client.socket.destroy).not.toHaveBeenCalled();
    await adapter.disconnect();
    resolveEquip?.();
    await expect(placing).rejects.toMatchObject({ name: "AbortError" });
    await flush();
    expect(bot.placeBlock).not.toHaveBeenCalled();
  });

  it("fences a deferred craft and ignores its stale completion after abort", async () => {
    const bot = new FakeBot();
    let resolveCraft: (() => void) | undefined;
    bot.craft.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveCraft = resolve;
        }),
    );
    (
      bot as unknown as {
        recipesFor: () => Array<{ result: { id: number; count: number } }>;
      }
    ).recipesFor = () => [{ result: { id: 2, count: 1 } }];
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    const controller = new AbortController();
    const crafting = adapter.craftItem("stick", 1, controller.signal);
    await flush();
    controller.abort();

    let outcome = "pending";
    void crafting.then(
      () => {
        outcome = "resolved";
      },
      () => {
        outcome = "aborted";
      },
    );
    await vi.waitFor(() => expect(outcome).toBe("aborted"), { timeout: 100 });
    expect(bot.end).toHaveBeenCalledOnce();
    await adapter.disconnect();
    resolveCraft?.();
    await expect(crafting).rejects.toMatchObject({ name: "AbortError" });
    await flush();
    expect(bot.end).toHaveBeenCalledOnce();
  });

  it("cleans up follow, jump, and wait when each is aborted while running", async () => {
    vi.useFakeTimers();
    const bot = new FakeBot();
    bot.players.TestOwner = {
      entity: { id: 1, name: "player", type: "player", position: { x: 2, y: 64, z: 2 } },
    };
    let finishFollow: (() => void) | undefined;
    let finishJump: (() => void) | undefined;
    bot.pathfinder.goto.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishFollow = resolve;
        }),
    );
    bot.waitForTicks.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishJump = resolve;
        }),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const followController = new AbortController();
    const following = adapter.followOwner("TestOwner", 2, followController.signal);
    await flush();
    followController.abort();
    finishFollow?.();
    await expect(following).rejects.toMatchObject({ name: "AbortError" });

    const jumpController = new AbortController();
    const jumping = adapter.jump(jumpController.signal);
    await flush();
    jumpController.abort();
    finishJump?.();
    await expect(jumping).rejects.toMatchObject({ name: "AbortError" });
    await flush();

    const waitController = new AbortController();
    const waiting = adapter.wait(60_000, waitController.signal);
    waitController.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(bot.pathfinder.stop).toHaveBeenCalled();
    expect(bot.clearControlStates).toHaveBeenCalled();
    expect(bot.setControlState).toHaveBeenCalledWith("jump", false);
    vi.useRealTimers();
  });

  it.each([
    "full",
    "partial",
    "stalled",
    "changed block",
    "changed output",
    "changed world",
  ] as const)(
    "seals long furnace waits without reloading inputs or fuel (%s)",
    async (scenario) => {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      const bot = new FakeBot();
      const bridge = inventoryEvidenceResponder(bot);
      const furnace = new FakeFurnace();
      const block = { name: "furnace", position: new Vec3(1, 64, 1) };
      bot.findBlock.mockReturnValue(block);
      bot.blockAt.mockReturnValue(block);
      bot.openFurnace.mockResolvedValue(furnace);
      const partial = scenario === "partial";
      const count = partial ? 16 : 64;
      if (partial) {
        furnace.input = { name: "iron_ore", type: 15, count: 2 };
        furnace.output = { name: "iron_ingot", type: 265, count: 2 };
        furnace.fuel = { name: "coal", type: 263, count: 1 };
      }
      bot.inventoryItems = [
        { name: "iron_ore", type: 15, count },
        { name: "coal", type: 263, count: 8 },
      ];
      furnace.putInput.mockImplementation(async (type, _metadata, amount) => {
        bot._client.write("window_click", {});
        furnace.input = { name: "iron_ore", type, count: (furnace.input?.count ?? 0) + amount };
      });
      furnace.putFuel.mockImplementation(async () => {
        bot._client.write("window_click", {});
        // A lit furnace can use its last unit while the fuel slot is empty.
        furnace.fuel = null;
      });
      furnace.close.mockImplementation(() => {
        bot._client.write("close_window", {});
        if (scenario === "changed block")
          bot.blockAt.mockReturnValue({ name: "air", position: block.position });
        if (scenario === "changed output" && furnace.output) furnace.output.name = "gold_ingot";
        if (scenario === "changed world") bot.game.dimension = "the_nether";
      });
      bot.waitForTicks.mockImplementation(async () => {
        // Advance one item's worth of server time per simulated wait.
        vi.setSystemTime(Date.now() + 10_000);
        if (scenario === "stalled" || !furnace.input) return;
        if (--furnace.input.count === 0) furnace.input = null;
        furnace.output = { name: "iron_ingot", type: 265, count: (furnace.output?.count ?? 0) + 1 };
      });
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;
      const executor = new ActionExecutor(
        adapter,
        { evaluate: () => ({ kind: "allow" }), evaluatePermanent: () => ({ kind: "allow" }) },
        new ConfirmationStore(),
        () => "TestOwner",
      );
      const result = await executor.execute(
        { kind: "smelt_item", itemName: "iron_ore", count },
        { owner: { x: 0, y: 64, z: 0 } },
      );
      const success = scenario === "full" || partial;
      expect(result.status).toBe(success ? "completed" : "failed");
      expect(furnace.putInput).toHaveBeenCalledExactlyOnceWith(15, null, partial ? 12 : 64);
      expect(furnace.putFuel).toHaveBeenCalledExactlyOnceWith(263, null, partial ? 1 : 8);
      expect(furnace.takeOutput).toHaveBeenCalledTimes(success ? 1 : 0);
      expect(bot.findBlock).toHaveBeenCalledOnce();
      const opens = success ? (partial ? 3 : 11) : scenario === "changed output" ? 2 : 1;
      expect(bot.openFurnace).toHaveBeenCalledTimes(opens);
      expect(furnace.close).toHaveBeenCalledTimes(opens);
      expect(bot.end).not.toHaveBeenCalled();
      if (success) {
        expect(bridge.requests.filter((r) => r.kind === "seal").map((r) => r.op)).toEqual(
          Array.from({ length: opens }, (_, i) => String(i + 1)),
        );
        expect(furnace.output?.count).toBe(count);
      }
    },
  );

  it("smelts the requested output with supported fuel and closes the furnace", async () => {
    const bot = new FakeBot();
    const furnace = new FakeFurnace();
    furnace.putFuel.mockImplementation(async (type, metadata, count) => {
      furnace.fuel = { name: "coal", type, count };
      furnace.output = { name: "iron_ingot", type: 265, count: 2 };
    });
    bot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 2 },
      { name: "coal", type: 263, count: 1 },
    ];
    bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    bot.openFurnace.mockResolvedValue(furnace);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.smeltItem("iron_ore", 2, new AbortController().signal);

    expect(furnace.putInput).toHaveBeenCalledWith(15, null, 2);
    expect(furnace.putFuel).toHaveBeenCalledWith(263, null, 1);
    expect(furnace.takeOutput).toHaveBeenCalledOnce();
    expect(furnace.close).toHaveBeenCalledOnce();
  });

  it("reports vanilla fuel yields for the supported fuels", () => {
    expect(fuelOutputCapacity("spruce_log")).toBe(1.5);
    expect(fuelOutputCapacity("stripped_spruce_log")).toBe(1.5);
    expect(fuelOutputCapacity("spruce_planks")).toBe(1.5);
    expect(fuelOutputCapacity("bamboo_block")).toBe(1.5);
    expect(fuelOutputCapacity("bamboo")).toBe(0.25);
    expect(fuelOutputCapacity("stick")).toBe(0.5);
    expect(fuelOutputCapacity("oak_sapling")).toBe(0.5);
    expect(fuelOutputCapacity("coal")).toBe(8);
    expect(fuelOutputCapacity("charcoal")).toBe(8);
    expect(fuelOutputCapacity("coal_block")).toBe(80);
    expect(fuelOutputCapacity("diamond")).toBe(0);
  });

  it.each([
    ["spruce_log", 17, 5, 3, 2],
    ["bamboo", 18, 6, 1, 4],
    ["stick", 2, 2, 1, 2],
    ["coal_block", 264, 1, 3, 1],
  ] as const)(
    "smelts iron ore using the required count of %s",
    async (fuelName, fuelType, fuelStock, count, expectedFuel) => {
      const bot = new FakeBot();
      const furnace = new FakeFurnace();
      furnace.putFuel.mockImplementation(async (type, _metadata, fuelCount) => {
        furnace.fuel = { name: fuelName, type, count: fuelCount };
        furnace.output = { name: "iron_ingot", type: 265, count };
      });
      bot.inventoryItems = [
        { name: "iron_ore", type: 15, count },
        { name: fuelName, type: fuelType, count: fuelStock },
      ];
      bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
      bot.openFurnace.mockResolvedValue(furnace);
      createBot.mockReturnValue(bot);
      const adapter = createOwnedAdapter(config());
      const connecting = adapter.connect();
      await flush();
      bot.emit("spawn");
      await connecting;

      await adapter.smeltItem("iron_ore", count, new AbortController().signal);

      expect(furnace.putFuel).toHaveBeenCalledWith(fuelType, null, expectedFuel);
      expect(furnace.takeOutput).toHaveBeenCalledOnce();
      expect(furnace.close).toHaveBeenCalledOnce();
    },
  );

  it("tops up an existing but insufficient furnace fuel with only the missing fuel", async () => {
    const bot = new FakeBot();
    const furnace = new FakeFurnace();
    furnace.fuel = { name: "stick", type: 2, count: 2 };
    furnace.putFuel.mockImplementation(async (type, _metadata, fuelCount) => {
      furnace.fuel = { name: "coal", type, count: fuelCount };
      furnace.output = { name: "iron_ingot", type: 265, count: 5 };
    });
    bot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 5 },
      { name: "coal", type: 263, count: 2 },
    ];
    bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    bot.openFurnace.mockResolvedValue(furnace);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.smeltItem("iron_ore", 5, new AbortController().signal);

    expect(furnace.putInput).toHaveBeenCalledWith(15, null, 5);
    expect(furnace.putFuel).toHaveBeenCalledWith(263, null, 1);
    expect(furnace.takeOutput).toHaveBeenCalledOnce();
    expect(furnace.close).toHaveBeenCalledOnce();
  });

  it.each([
    "oak_planks",
    "spruce_planks",
    "birch_planks",
    "jungle_planks",
    "acacia_planks",
    "dark_oak_planks",
    "mangrove_planks",
    "cherry_planks",
    "pale_oak_planks",
    "bamboo_planks",
  ])("smelts one requested output with burnable %s", async (fuelName) => {
    const bot = new FakeBot();
    const furnace = new FakeFurnace();
    furnace.putFuel.mockImplementation(async (type, metadata, count) => {
      furnace.fuel = { name: fuelName, type, count };
      furnace.output = { name: "iron_ingot", type: 265, count: 1 };
    });
    bot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 1 },
      { name: fuelName, type: 5, count: 1 },
    ];
    bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    bot.openFurnace.mockResolvedValue(furnace);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.smeltItem("iron_ore", 1, new AbortController().signal);

    expect(furnace.putInput).toHaveBeenCalledWith(15, null, 1);
    expect(furnace.putFuel).toHaveBeenCalledWith(5, null, 1);
    expect(furnace.takeOutput).toHaveBeenCalledOnce();
    expect(furnace.close).toHaveBeenCalledOnce();
  });

  it("adds no fuel when the existing furnace fuel already covers the request", async () => {
    const bot = new FakeBot();
    const furnace = new FakeFurnace();
    furnace.fuel = { name: "coal", type: 263, count: 1 };
    furnace.input = { name: "iron_ore", type: 15, count: 5 };
    bot.inventoryItems = [{ name: "iron_ore", type: 15, count: 5 }];
    let ticks = 0;
    bot.waitForTicks.mockImplementation(async () => {
      if (ticks++ === 0) furnace.output = { name: "iron_ingot", type: 265, count: 5 };
    });
    bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    bot.openFurnace.mockResolvedValue(furnace);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.smeltItem("iron_ore", 5, new AbortController().signal);

    expect(furnace.putInput).not.toHaveBeenCalled();
    expect(furnace.putFuel).not.toHaveBeenCalled();
    expect(furnace.takeOutput).toHaveBeenCalledOnce();
    expect(furnace.close).toHaveBeenCalledOnce();
  });

  it("scales the smelt wait window with the requested count", () => {
    expect(smeltWaitTicks(1)).toBe(1_200);
    expect(smeltWaitTicks(4)).toBe(1_200);
    expect(smeltWaitTicks(5)).toBe(1_400);
    expect(smeltWaitTicks(8)).toBe(2_000);
    expect(smeltWaitTicks(64)).toBe(13_200);
    expect(smeltWaitTicks(65)).toBe(13_200);
  });

  it("finishes an eight-item smelt that takes longer than the old 1200-tick ceiling", async () => {
    const bot = new FakeBot();
    const furnace = new FakeFurnace();
    bot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 8 },
      { name: "coal", type: 263, count: 1 },
    ];
    bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    bot.openFurnace.mockResolvedValue(furnace);
    let ticks = 0;
    bot.waitForTicks.mockImplementation(async () => {
      ticks += 1;
      if (ticks === 1_600) furnace.output = { name: "iron_ingot", type: 265, count: 8 };
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    await adapter.smeltItem("iron_ore", 8, new AbortController().signal);

    expect(ticks).toBe(1_600);
    expect(furnace.putInput).toHaveBeenCalledWith(15, null, 8);
    expect(furnace.putFuel).toHaveBeenCalledWith(263, null, 1);
    expect(furnace.takeOutput).toHaveBeenCalledOnce();
    expect(furnace.close).toHaveBeenCalledOnce();
  });

  it("reports furnace slots, progress, and wait length when smelting times out", async () => {
    const bot = new FakeBot();
    const furnace = new FakeFurnace();
    furnace.input = { name: "iron_ore", type: 15, count: 7 };
    furnace.fuel = { name: "coal", type: 263, count: 1 };
    bot.inventoryItems = [{ name: "iron_ore", type: 15, count: 7 }];
    bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    bot.openFurnace.mockResolvedValue(furnace);
    let ticks = 0;
    bot.waitForTicks.mockImplementation(async () => {
      ticks += 1;
      if (ticks === 500) furnace.output = { name: "iron_ingot", type: 265, count: 3 };
      if (ticks === 800) furnace.progress = 0.5;
    });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    let message = "";
    await adapter.smeltItem("iron_ore", 7, new AbortController().signal).catch((error: unknown) => {
      message = error instanceof Error ? error.message : String(error);
    });

    expect(ticks).toBe(1_800);
    expect(message).toContain("smelting timed out after 1800 ticks");
    expect(message).toContain("want=7");
    expect(message).toContain("input=iron_orex7");
    expect(message).toContain("fuel=coalx1");
    expect(message).toContain("output=iron_ingotx3");
    expect(message).toContain("progress=0.5");
    expect(message).toContain("put=none");
    expect(furnace.takeOutput).not.toHaveBeenCalled();
    expect(furnace.close).toHaveBeenCalledOnce();
  });

  it("closes a furnace and does not continue writes after an abort during opening or input", async () => {
    const bot = new FakeBot();
    const openingFurnace = new FakeFurnace();
    let resolveOpen: ((furnace: FakeFurnace) => void) | undefined;
    bot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 1 },
      { name: "coal", type: 263, count: 1 },
    ];
    bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    bot.openFurnace.mockImplementation(
      () =>
        new Promise<FakeFurnace>((resolve) => {
          resolveOpen = resolve;
        }),
    );
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const openingController = new AbortController();
    const opening = adapter.smeltItem("iron_ore", 1, openingController.signal);
    await flush();
    openingController.abort();
    resolveOpen?.(openingFurnace);
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    await flush();
    expect(openingFurnace.close).toHaveBeenCalled();
    expect(openingFurnace.putInput).not.toHaveBeenCalled();
    await adapter.disconnect();

    const inputBot = new FakeBot();
    inputBot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 1 },
      { name: "coal", type: 263, count: 1 },
    ];
    inputBot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    const inputFurnace = new FakeFurnace();
    let resolveInput: (() => void) | undefined;
    inputFurnace.putInput.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInput = resolve;
        }),
    );
    inputBot.openFurnace.mockResolvedValue(inputFurnace);
    createBot.mockReturnValue(inputBot);
    const inputAdapter = createOwnedAdapter(config());
    const inputConnecting = inputAdapter.connect();
    await flush();
    inputBot.emit("spawn");
    await inputConnecting;
    const inputController = new AbortController();
    const inputting = inputAdapter.smeltItem("iron_ore", 1, inputController.signal);
    await flush();
    await flush();
    await flush();
    inputController.abort();
    expect(inputFurnace.close).toHaveBeenCalled();
    resolveInput?.();
    await expect(inputting).rejects.toMatchObject({ name: "AbortError" });
    await flush();
    expect(inputFurnace.putFuel).not.toHaveBeenCalled();
    await inputAdapter.disconnect();
  });

  it("closes a furnace during fuel and output-wait aborts", async () => {
    const bot = new FakeBot();
    bot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 1 },
      { name: "coal", type: 263, count: 1 },
    ];
    bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;

    const fuelFurnace = new FakeFurnace();
    let resolveFuel: (() => void) | undefined;
    fuelFurnace.putFuel.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveFuel = resolve;
        }),
    );
    bot.openFurnace.mockResolvedValue(fuelFurnace);
    const fuelController = new AbortController();
    const fueling = adapter.smeltItem("iron_ore", 1, fuelController.signal);
    await flush();
    await flush();
    await flush();
    fuelController.abort();
    expect(fuelFurnace.close).toHaveBeenCalled();
    resolveFuel?.();
    await expect(fueling).rejects.toMatchObject({ name: "AbortError" });
    await flush();
    await adapter.disconnect();

    const waitingBot = new FakeBot();
    waitingBot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 1 },
      { name: "coal", type: 263, count: 1 },
    ];
    waitingBot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    const waitingFurnace = new FakeFurnace();
    let resolveTick: (() => void) | undefined;
    waitingBot.waitForTicks.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveTick = resolve;
        }),
    );
    waitingBot.openFurnace.mockResolvedValue(waitingFurnace);
    createBot.mockReturnValue(waitingBot);
    const waitingAdapter = createOwnedAdapter(config());
    const waitingConnecting = waitingAdapter.connect();
    await flush();
    waitingBot.emit("spawn");
    await waitingConnecting;
    const waitingController = new AbortController();
    const smelting = waitingAdapter.smeltItem("iron_ore", 1, waitingController.signal);
    await flush();
    await flush();
    await flush();
    waitingController.abort();
    expect(waitingFurnace.close).toHaveBeenCalled();
    resolveTick?.();
    await expect(smelting).rejects.toMatchObject({ name: "AbortError" });
    await waitingAdapter.disconnect();
  });

  it("settles a disconnected primitive once even when its abort cleanup throws", async () => {
    const bot = new FakeBot();
    const diagnosticEndOrigins: string[] = [];
    bot.end.mockImplementation(() => {
      diagnosticEndOrigins.push(new Error("synthetic bot end origin").stack ?? "unknown");
    });
    bot.inventoryItems = [
      { name: "iron_ore", type: 15, count: 1 },
      { name: "coal", type: 263, count: 1 },
    ];
    bot.findBlock.mockReturnValue({ position: { x: 1, y: 64, z: 1 } });
    const furnace = new FakeFurnace();
    furnace.close.mockImplementation(() => {
      throw new Error("window cleanup failed");
    });
    let resolveInput: (() => void) | undefined;
    furnace.putInput.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInput = resolve;
        }),
    );
    bot.openFurnace.mockResolvedValue(furnace);
    createBot.mockReturnValue(bot);
    const adapter = createOwnedAdapter(config());
    const connecting = adapter.connect();
    await flush();
    bot.emit("spawn");
    await connecting;
    // Cross the first retry deadline so an earlier test's orphan retry cannot
    // silently reuse this test's global createBot mock and transport.
    await new Promise<void>((resolve) => setTimeout(resolve, 1_100));
    const smelting = adapter.smeltItem("iron_ore", 1, new AbortController().signal);
    await vi.waitFor(() => expect(resolveInput).toBeTypeOf("function"));
    let outcome = "pending";
    let settlements = 0;
    void smelting.then(
      () => {
        outcome = "resolved";
        settlements += 1;
      },
      () => {
        outcome = "aborted";
        settlements += 1;
      },
    );

    await adapter.disconnect();
    await vi.waitFor(() => expect(outcome).toBe("aborted"), { timeout: 100 });
    expect(furnace.close).toHaveBeenCalledOnce();
    expect(bot.end, diagnosticEndOrigins.join("\n")).toHaveBeenCalledOnce();
    expect(settlements).toBe(1);

    resolveInput?.();
    await expect(smelting).rejects.toMatchObject({ name: "AbortError" });
    await flush();
    expect(furnace.close).toHaveBeenCalledOnce();
    expect(settlements).toBe(1);
  });

  it("retries exactly five times at capped delays and disconnect cancels a pending retry", async () => {
    vi.useFakeTimers();
    const bots = Array.from({ length: 6 }, () => new FakeBot());
    for (const bot of bots) createBot.mockReturnValueOnce(bot);
    const adapter = createOwnedAdapter(config());
    const events: string[] = [];
    adapter.onEvent((event) => events.push(event.kind));
    const connected = adapter.connect();
    await flush();
    bots[0]?.emit("spawn");
    await connected;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      bots[attempt]?.emit("end", "lost");
      await vi.advanceTimersByTimeAsync([1000, 2000, 4000, 8000, 15000][attempt] ?? 0);
    }
    bots[5]?.emit("end", "lost");
    await vi.advanceTimersByTimeAsync(60_000);

    expect(createBot).toHaveBeenCalledTimes(6);
    expect(events.filter((event) => event === "disconnected")).toHaveLength(1);

    createBot.mockClear();
    const cancellingBot = new FakeBot();
    createBot.mockReturnValue(cancellingBot);
    const cancelling = createOwnedAdapter(config());
    const cancelled = cancelling.connect();
    await flush();
    cancellingBot.emit("end", "lost");
    await cancelling.disconnect();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(createBot).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("pinned Mineflayer loader logging boundary", () => {
  it("does not call console.log for an owned bot error when logErrors is false", async () => {
    const mineflayer = await vi.importActual<typeof import("mineflayer")>("mineflayer");
    const client = Object.assign(new EventEmitter(), {
      wait_connect: true,
      end: vi.fn(),
    });
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const bot = mineflayer.createBot({
        username: "WhiteLily",
        auth: "offline",
        client: client as never,
        loadInternalPlugins: false,
        hideErrors: false,
        logErrors: false,
      });
      const ownedError = vi.fn();
      bot.on("error", ownedError);

      expect(() => client.emit("error", new Error("private stack"))).not.toThrow();

      expect(ownedError).toHaveBeenCalledOnce();
      expect(consoleLog).not.toHaveBeenCalled();
    } finally {
      consoleLog.mockRestore();
    }
  });
});
