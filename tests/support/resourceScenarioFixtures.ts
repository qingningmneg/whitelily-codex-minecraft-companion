import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Vec3 as MinecraftVec3 } from "vec3";
import type { Vec3 } from "../../src/domain/types.js";
import type { Bot } from "mineflayer";
import {
  MineflayerResourceReader,
  type ResourceReaderBot,
} from "../../src/minecraft/mineflayerResourceReader.js";
import { createInspectedBlock } from "../../src/minecraft/mineflayerObservation.js";
import { MaintenanceCoordinator } from "../../src/resources/maintenanceCoordinator.js";
import { MaintenanceStore } from "../../src/resources/maintenanceStore.js";
import { ResourceActionGuard } from "../../src/resources/resourceActionGuard.js";
import type { ResourceGroup, ResourceSearchPage } from "../../src/resources/resourceTypes.js";
import { createCompanionHarness, type CompanionHarnessOptions } from "./companionHarness.js";
import type { ToolResult } from "../../src/mcp/toolRegistry.js";
import { createServerEvidenceFixture } from "./serverEvidenceFixture.js";
import type { EvidenceStack } from "../../src/minecraft/resourceEvidenceProtocol.js";

export interface ResourceScenario {
  h: Awaited<ReturnType<typeof createCompanionHarness>>;
  reader: MineflayerResourceReader;
  maintenance: MaintenanceCoordinator;
  store: MaintenanceStore;
  crops: Vec3[];
  put(position: Vec3, name: string, age?: number): void;
  setSlot(slot: number, name: string, count: number): void;
  held(name: string): number;
  query(group: ResourceGroup): Promise<ResourceSearchPage>;
  enqueue(actions: unknown[]): Promise<ToolResult>;
  world: Bot["world"];
  evidence: ReturnType<typeof createServerEvidenceFixture>;
  guard(): ResourceActionGuard;
  /** Model a real outgoing harvest write and subsequent selective server updates. */
  sendHarvestWrite(): void;
  cleanup(): Promise<void>;
}

const require = createRequire(import.meta.url);
export const scenarioOutcome = (status: string) =>
  JSON.stringify({ reply: "", status, memoryCandidates: [] });
export const resourceScenarioActions = [
  "get_state",
  "find_blocks",
  "move_to",
  "dig_block",
  "place_block",
  "collect_dropped",
  "craft_item",
  "harvest_crop",
  "plant_crop",
  "search_resources",
  "assess_resources",
  "get_inventory",
  "get_recipe",
  "ask_owner",
];
export const scenarioDecision = (
  kind = "start_task",
  origin: "have" | "self_craft" = "self_craft",
) =>
  JSON.stringify({
    kind,
    naturalReply: null,
    task: {
      goal: "亲自制作一块面包并维护田地",
      resourceGoal: {
        itemName: "bread",
        count: 1,
        origin,
        maintenance: "restore_crop",
      },
      allowedActions: resourceScenarioActions,
      requestedLimits: {},
    },
    memoryCandidates: [],
  });

/** SDK world/inventory fixtures, real local query/policy/queue/service. No live game or model. */
export async function createResourceScenario(
  options: CompanionHarnessOptions & {
    seeds?: number;
    seedDrop?: number;
    goalOrigin?: "have" | "self_craft";
  } = {},
): Promise<ResourceScenario> {
  const registry = require("minecraft-data")("1.21.5") as ResourceReaderBot["registry"];
  const Chunk = require("prismarine-chunk")("1.21.5");
  const World = require("prismarine-world")("1.21.5");
  const world = new World().sync as Bot["world"];
  for (let x = 0; x <= 5; x++)
    world.setColumn(x, 0, new Chunk({ minY: 48, worldHeight: 32 }), false);
  const put = (position: Vec3, name: string, age = 0) => {
    const definition = registry.blocksByName[name];
    if (!definition) throw new Error(`unknown fixture block ${name}`);
    world.setBlockStateId(
      new MinecraftVec3(position.x, position.y, position.z),
      name === "wheat" ? definition.minStateId + age : definition.defaultState,
    );
  };
  for (let x = 0; x < 96; x++) for (let z = 0; z < 16; z++) put({ x, y: 64, z }, "stone");
  const crops = [20, 21, 22].map((x) => ({ x, y: 65, z: 0 }));
  for (const crop of crops) {
    put(crop, "wheat", 7);
    put({ ...crop, y: 64 }, "farmland");
  }
  put({ x: 80, y: 52, z: 0 }, "iron_ore");
  const player = require("prismarine-windows")("1.21.5").createWindow(
    0,
    "minecraft:inventory",
    "fixture",
  ) as Bot["inventory"];
  const Item = require("prismarine-item")("1.21.5");
  const Recipe = require("prismarine-recipe")("1.21.5").Recipe;
  let serverSlot: ((slot: number) => void) | undefined;
  // Remote facts are independent copies, never SDK inventory predictions.
  const serverSlots: (EvidenceStack | null)[] = Array.from({ length: 41 }, () => null);
  const setSlot = (slot: number, name: string, count: number) => {
    const internal =
      slot >= 36 && slot <= 44
        ? slot - 36
        : slot >= 9 && slot <= 35
          ? slot
          : slot >= 5 && slot <= 8
            ? 44 - slot
            : slot === 45
              ? 40
              : -1;
    if (internal < 0) throw new Error("fixture requires an actual player inventory slot");
    serverSlots[internal] = count > 0 ? { name: `minecraft:${name}`, count } : null;
    player.updateSlot(slot, count > 0 ? new Item(registry.itemsByName[name]!.id, count) : null);
    serverSlot?.(slot);
  };
  for (const [index, name] of [
    "stone",
    "dirt",
    "cobblestone",
    "sand",
    "gravel",
    "oak_log",
    "oak_planks",
    "coal",
    "iron_ingot",
    "stick",
  ].entries())
    setSlot(9 + index, name, 1);
  setSlot(19, "wheat_seeds", options.seeds ?? 4);
  const bot = Object.assign(new EventEmitter(), {
    _client: Object.assign(new EventEmitter(), {
      write: (_name: string, _packet: unknown) => undefined,
    }),
    registry,
    world,
    game: { minY: 48, height: 32 },
    entity: { position: new MinecraftVec3(0, 65, 0) },
    blockAt: (position: MinecraftVec3) => world.getBlock(position),
    inventory: player,
    currentWindow: null,
    recipesAll: ((id: number) => Recipe.find(id, null)) as Bot["recipesAll"],
  });
  let h: Awaited<ReturnType<typeof createCompanionHarness>>;
  let maintenance: MaintenanceCoordinator;
  let guard: ResourceActionGuard;
  const worldId = "automated-fixture-world:overworld";
  const evidence = createServerEvidenceFixture(bot, {
    inventory: () => ({
      slots: serverSlots,
      menu: "inventory",
      grid: [null, null, null, null],
      cursor: null,
      complete: true,
    }),
  });
  const reader = new MineflayerResourceReader(bot, () => true, evidence.mirror, evidence.client);
  // Explicit synthetic SERVER frames; local prismarine slots alone are not evidence.
  // Physical SDK side effects below remain controlled fixtures, not live transport ACKs.
  let stateId = 0;
  bot._client.emit(
    "packet",
    {
      windowId: 0,
      stateId,
      items: player.slots.map((item) => Item.toNotch(item)),
      carriedItem: Item.toNotch(null),
    },
    { name: "window_items", state: "play" },
  );
  serverSlot = (slot) =>
    bot._client.emit(
      "packet",
      { windowId: 0, stateId: ++stateId, slot, item: Item.toNotch(player.slots[slot]) },
      { name: "set_slot", state: "play" },
    );
  h = await createCompanionHarness({
    intentResponses: [scenarioDecision("start_task", options.goalOrigin)],
    executionResponses: [scenarioOutcome("completed")],
    deferredTurns: [0],
    farmingPreferenceStatus: "allowed",
    ...options,
    resourceEvidence: evidence.coordinator,
    resourceMaintenance: {
      invalidateActiveActions: () => maintenance?.invalidateActiveActions(),
      view: async () => {
        await maintenance.initialize();
        return maintenance.snapshot(worldId);
      },
    },
    dispatchLifecycleFactory: () => ({ prepare: (...args) => guard.prepare(...args) }),
  });
  const store = new MaintenanceStore({ rootDirectory: join(h.directory, "resource-obligations") });
  maintenance = new MaintenanceCoordinator({
    store,
    isWorldCurrent: (id, generation) =>
      id === worldId && generation === h.service.resourceWorldGeneration(),
  });
  guard = new ResourceActionGuard({
    minecraft: h.minecraft,
    coordinator: maintenance,
    inventory: (signal) => reader.inventory(signal),
    context: () => {
      const context = h.service.resourceExecutionContext();
      return context
        ? {
            ...context,
            worldId,
            ownerRevision: 1,
            plantingAuthorized: h.currentFarmingPreferenceStatus() === "allowed",
          }
        : null;
    },
  });
  h.minecraft.resourceReader = reader;
  h.minecraft.world.botPosition = { x: 0, y: 65, z: 0 };
  h.minecraft.inspectBlock = async (position) => {
    const block = bot.blockAt(new MinecraftVec3(position.x, position.y, position.z));
    return block ? createInspectedBlock(block) : null;
  };
  let pendingWheat = 0,
    pendingSeeds = 0;
  const held = (name: string) =>
    player
      .items()
      .filter((item) => item.name === name)
      .reduce((count, item) => count + item.count, 0);
  const harvest = h.minecraft.harvestCrop.bind(h.minecraft);
  h.minecraft.harvestCrop = async (position, name, signal) => {
    bot._client.write("block_dig", { status: 2, sequence: 0 });
    await harvest(position, name, signal);
    put(position, "air");
    pendingWheat++;
    pendingSeeds += options.seedDrop ?? 1;
    h.minecraft.world.nearbyEntities = [{ id: 1000, kind: "item", position: { ...position } }];
  };
  const collect = h.minecraft.collectDropped.bind(h.minecraft);
  h.minecraft.collectDropped = async (...args) => {
    await collect(...args);
    setSlot(20, "wheat", held("wheat") + pendingWheat);
    setSlot(19, "wheat_seeds", held("wheat_seeds") + pendingSeeds);
    pendingWheat = 0;
    pendingSeeds = 0;
    h.minecraft.world.nearbyEntities = [];
  };
  const plant = h.minecraft.plantCrop.bind(h.minecraft);
  h.minecraft.plantCrop = async (position, name, signal) => {
    bot._client.write("block_place", {});
    await plant(position, name, signal);
    setSlot(19, "wheat_seeds", held("wheat_seeds") - 1);
    put({ ...position, y: position.y + 1 }, "wheat", 0);
  };
  const craft = h.minecraft.craftItem.bind(h.minecraft);
  h.minecraft.craftItem = async (name, count, signal) => {
    if (name !== "bread" || held("wheat") < count * 3)
      throw new Error("fixture missing craft materials");
    bot._client.write("window_click", {});
    await craft(name, count, signal);
    setSlot(20, "wheat", held("wheat") - count * 3);
    setSlot(21, "bread", held("bread") + count);
  };
  const move = h.minecraft.moveTo.bind(h.minecraft);
  h.minecraft.moveTo = async (position, signal) => {
    await move(position, signal);
    bot.entity.position = new MinecraftVec3(position.x, position.y, position.z);
    h.minecraft.world.botPosition = { ...position };
  };
  const query = async (group: ResourceGroup): Promise<ResourceSearchPage> => {
    let cursor: string | null = null;
    const candidates: ResourceSearchPage["candidates"][number][] = [];
    let page!: ResourceSearchPage;
    do {
      const result = await h.executeRawTool("minecraft_search_resources", {
        turnLease: h.budgetLeases.at(-1),
        selector: { group },
        scope: "loaded",
        radius: null,
        maxResults: 32,
        cursor,
      });
      if (result.isError) throw new Error(result.text);
      page = JSON.parse(result.text) as ResourceSearchPage;
      candidates.push(...page.candidates);
      cursor = page.nextCursor;
    } while (cursor);
    return { ...page, candidates };
  };
  const enqueue = async (actions: unknown[]) => {
    const specs = actions.map((raw) => {
      const { position, ...action } = raw as { position?: Vec3 } & Record<string, unknown>;
      return position ? { ...action, x: position.x, y: position.y, z: position.z } : action;
    });
    const input = h.tools.minecraft_enqueue_actions.schema.parse({
      turnLease: h.budgetLeases.at(-1),
      actions: specs,
    });
    const result = await h.tools.minecraft_enqueue_actions.execute(input);
    await h.actionRunner.waitForIdle();
    return result;
  };
  return {
    h,
    reader,
    maintenance,
    store,
    crops,
    put,
    setSlot,
    held,
    query,
    enqueue,
    world,
    evidence,
    guard: () => guard,
    sendHarvestWrite: () => bot._client.write("block_dig", { status: 2, sequence: 0 }),
    cleanup: async () => {
      reader.close();
      await h.cleanup();
      evidence.close();
    },
  };
}
