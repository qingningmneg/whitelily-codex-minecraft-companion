import { describe, expect, it, vi } from "vitest";
import { LoadedResourceQuery } from "../../src/resources/loadedResourceQuery.js";
import type { ResourceReadPort, ResourceSearchPage } from "../../src/resources/resourceTypes.js";
import { loadedResourceFixture } from "../support/loadedResourceFixture.js";
import { createToolRegistry, MINECRAFT_TOOL_NAMES } from "../../src/mcp/toolRegistry.js";
import { ORE_CONFIRM_REQUIRED } from "../../src/minecraft/oreGuard.js";
import type { ActionSafety } from "../../src/actions/actionExecutor.js";
import { QueuedActionRunner } from "../../src/actions/queuedActionRunner.js";
import type { GameAction, WorldSnapshot } from "../../src/domain/types.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { TaskControllerBudget } from "../../src/safety/taskBudget.js";
import { createToolRegistryHarness } from "../support/toolRegistryHarness.js";

function leased<T extends Record<string, unknown> = Record<never, never>>(
  harness: ReturnType<typeof createToolRegistryHarness>,
  input?: T,
): T & { turnLease: string } {
  return { ...input, turnLease: harness.turnLease } as T & { turnLease: string };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((fulfill, dismiss) => {
    resolve = fulfill;
    reject = dismiss;
  });
  return { promise, resolve, reject };
}

function landmarkSearchFixture() {
  const h = createToolRegistryHarness();
  h.setWorldGeneration(7);
  const source = loadedResourceFixture();
  source.put({ x: 3, y: 0, z: 0 });
  const query = new LoadedResourceQuery(source.source);
  const unused = (): never => {
    throw new Error("unexpected resource query");
  };
  const reader: ResourceReadPort = {
    bindTurn: () => undefined,
    searchResources: (input, signal) => query.searchResources(input, signal),
    assertSearchPage: (page) => query.assertSearchPage(page),
    inspectCandidate: (id, signal) => query.inspectCandidate(id, signal),
    invalidate: () => query.invalidate(),
    close: () => query.close(),
    inventory: unused,
    recipes: unused,
    craftingPlan: unused,
    assessResources: unused,
  };
  h.minecraft.resourceReader = reader;
  const search = leased(h, {
    selector: { group: "iron_ore" },
    scope: "loaded",
    radius: null,
    maxResults: 32,
    cursor: null,
  });
  return { h, source, reader, search };
}

describe("resource landmark observation boundary", () => {
  it("marks candidate batches so the same search is not processed as an independent block inspection", async () => {
    const { h, search } = landmarkSearchFixture();
    const observeResourceBlocks = vi.fn(async () => undefined);
    const tools = createToolRegistry({ ...h.dependencies, observeResourceBlocks });
    const position = { x: 1, y: 64, z: 1 };
    h.minecraft.inspectBlockResult = { name: "air", position, properties: {} };
    await tools.minecraft_search_resources.execute(search);
    await tools.minecraft_inspect_block.execute(leased(h, position));
    expect(observeResourceBlocks).toHaveBeenCalledTimes(2);
    expect(observeResourceBlocks).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ fromResourcePage: true }),
    );
    expect(observeResourceBlocks).toHaveBeenNthCalledWith(
      2,
      expect.not.objectContaining({ fromResourcePage: true }),
    );
  });

  it.each(["ready", "partial"] as const)(
    "publishes an independent %s page only after the adapter verifies the candidates",
    async (status) => {
      const { h, search } = landmarkSearchFixture();
      const onResourcePage = vi.fn();
      const tools = createToolRegistry({ ...h.dependencies, onResourcePage });
      const result = await tools.minecraft_search_resources.execute({
        ...search,
        maxResults: status === "partial" ? 1 : 32,
      });
      const page = JSON.parse(result.text);
      expect(page).toMatchObject({
        status,
        candidates: [{ blockName: "iron_ore", position: { x: 3, y: 0, z: 0 } }],
      });
      expect(onResourcePage).toHaveBeenCalledExactlyOnceWith({ page, worldGeneration: 7 });
      expect(h.budget.snapshot().totalCalls).toBe(1);
      await tools.minecraft_get_state.execute(leased(h));
      expect(onResourcePage).toHaveBeenCalledOnce();
      expect(h.actionQueue.snapshot().items).toEqual([]);
    },
  );

  it.each(["world", "turn", "reader", "stale", "tampered", "malformed"] as const)(
    "excludes a resource page when the %s boundary fails",
    async (boundary) => {
      const { h, source, reader, search } = landmarkSearchFixture();
      if (boundary === "stale") source.disconnect();
      if (boundary === "tampered" || boundary === "malformed") {
        const read = reader.searchResources;
        reader.searchResources = async (...args) => {
          const page = await read(...args);
          if (boundary === "malformed") page.coverage.scannedBlocks = -1;
          else page.candidates[0]!.position.x++;
          return page;
        };
      }
      const onResourcePage = vi.fn();
      const tools = createToolRegistry({
        ...h.dependencies,
        onResourcePage,
        onQueryFact: () => {
          if (boundary === "world") h.setWorldGeneration(8);
          if (boundary === "turn") h.budget.end();
          if (boundary === "reader") reader.invalidate();
        },
      });
      const result = await tools.minecraft_search_resources.execute(search);
      if (boundary === "tampered" || boundary === "malformed") expect(result.isError).toBe(true);
      if (boundary === "stale") expect(JSON.parse(result.text).status).toBe("stale");
      expect(onResourcePage).not.toHaveBeenCalled();
    },
  );

  it.each(["throw", "reject"] as const)(
    "protects live tool results from landmark observer %s and mutation",
    async (failure) => {
      const { h, search } = landmarkSearchFixture();
      const onResourcePage = vi.fn(({ page }: { page: ResourceSearchPage }) => {
        page.candidates[0]!.position.x = 999;
        if (failure === "throw") throw new Error("bad cache");
        return Promise.reject(new Error("bad cache"));
      });
      const tools = createToolRegistry({ ...h.dependencies, onResourcePage });
      const result = await tools.minecraft_search_resources.execute(search);
      expect(onResourcePage).toHaveBeenCalledOnce();
      expect(JSON.parse(result.text)).toMatchObject({
        status: "ready",
        candidates: [{ position: { x: 3 } }],
      });
      expect(h.budget.snapshot().totalCalls).toBe(1);
    },
  );
});

describe("Minecraft MCP tools", () => {
  it("rejects oversized action batches before expanding per-item validation errors", () => {
    const harness = createToolRegistryHarness();
    const tool = createToolRegistry(harness.dependencies).minecraft_enqueue_actions;
    const parsed = tool.schema.safeParse(
      leased(harness, {
        actions: Array.from({ length: 65 }, () => null),
      }),
    );
    expect(parsed.success).toBe(false);
    if (parsed.success) throw new Error("Oversized queue unexpectedly accepted");
    expect(parsed.error.issues).toHaveLength(1);
    expect(parsed.error.issues[0]).toMatchObject({ code: "too_big", path: ["actions"] });
    expect(harness.budget.snapshot().totalCalls).toBe(0);
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it.each(["minecraft_move_to", "minecraft_enqueue_actions"] as const)(
    "describes block-cell arrival rather than exact travel for %s",
    (name) => {
      const harness = createToolRegistryHarness();
      const description = createToolRegistry(harness.dependencies)[name].description;

      expect(description).toContain("radius-1 block-cell goal");
      expect(description).toContain("not an exact endpoint");
      expect(description).toContain("not proof of actual displacement");
      expect(description).toContain("re-observe position and interaction prerequisites");
      expect(description).not.toContain("to exact coordinates");
    },
  );

  it.each([
    ["minecraft_move_to", "好，我知道了。"],
    ["The queue has two pending actions.", "好，我知道了。"],
    [
      "I can say hello, jump for joy and wait nearby.",
      "I can say hello, jump for joy and wait nearby.",
    ],
  ])("projects model speech without a service observer: %s", async (message, expected) => {
    const h = createToolRegistryHarness();
    const tools = createToolRegistry(h.dependencies);
    const result = await tools.minecraft_say.execute(leased(h, { message }));
    expect(result).toEqual({ text: '{"status":"completed"}' });
    expect(h.minecraft.chatLog).toEqual([expected]);
    expect(h.budget.snapshot().totalCalls).toBe(1);
  });

  it("does not turn completed public speech into a retryable error when its observer throws", async () => {
    const h = createToolRegistryHarness();
    const tools = createToolRegistry({
      ...h.dependencies,
      preparePublicSpeech: () => ({
        isLive: () => true,
        onSent: () => {
          throw new Error("observer failed");
        },
      }),
    });
    const result = await tools.minecraft_say.execute(leased(h, { message: "Hello." }));
    expect(result).toEqual({ text: '{"status":"completed"}' });
    expect(h.minecraft.chatLog).toEqual(["Hello."]);
    expect(h.budget.snapshot().totalCalls).toBe(1);
  });

  it("keeps completed speech successful if its post-send observer liveness check throws", async () => {
    const h = createToolRegistryHarness();
    let sent = false;
    h.minecraft.say = async (message) => {
      h.minecraft.chatLog.push(message);
      sent = true;
    };
    const tools = createToolRegistry({
      ...h.dependencies,
      preparePublicSpeech: () => ({
        isLive: () => {
          if (sent) throw new Error("observer unavailable");
          return true;
        },
        onSent: () => undefined,
      }),
    });
    const result = await tools.minecraft_say.execute(leased(h, { message: "Hello." }));
    expect(h.minecraft.chatLog).toEqual(["Hello."]);
    expect(result).toEqual({ text: '{"status":"completed"}' });
  });
  it("rejects a future-dependent same-plot harvest and replant batch before reserving its two changes", async () => {
    const h = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskBudget.begin({ maxBlockChanges: 2 }), {
      allowedActions: ["get_state", "harvest_crop", "plant_crop"],
    });
    h.minecraft.world.inventorySummary = [{ name: "wheat_seeds", count: 4 }];
    h.minecraft.world.nearbyBlocks = [
      { name: "wheat", position: { x: 0, y: 65, z: 0 } },
      { name: "farmland", position: { x: 0, y: 64, z: 0 } },
    ];
    const tools = createToolRegistry({
      ...h.dependencies,
      budget,
      safetyContextProvider: async () => ({
        owner: { x: 0, y: 64, z: 0 },
        spawn: { x: -100, y: 64, z: -100 },
        wheatFarmingAllowed: true,
      }),
    });
    await tools.minecraft_get_state.execute({ turnLease });
    const result = await tools.minecraft_enqueue_actions.execute({
      turnLease,
      actions: [
        { kind: "harvest_crop", x: 0, y: 65, z: 0, cropName: "wheat", summary: "收获" },
        {
          kind: "plant_crop",
          x: 0,
          y: 64,
          z: 0,
          seedName: "wheat_seeds",
          summary: "等待前一动作后补种",
        },
      ],
    });
    expect(result).toEqual({
      isError: true,
      text: '{"error":"RESOURCE_REOBSERVE_BEFORE_REPLANT"}',
    });
    expect(taskBudget.snapshot().blockChanges).toBe(0);
    expect(h.actionQueue.snapshot().items).toEqual([]);
    expect(
      h.minecraft.calls.filter((call) => ["harvestCrop", "plantCrop"].includes(call.method)),
    ).toEqual([]);
  });
  it.each(["coal_ore", "minecraft:deepslate_diamond_ore", "ancient_debris"])(
    "blocks direct MCP mining of %s even with a live general dig lease",
    async (blockName) => {
      const h = createToolRegistryHarness();
      const execute = vi.spyOn(h.executor, "execute");
      const tools = createToolRegistry(h.dependencies);
      const result = await tools.minecraft_dig_block.execute(
        leased(h, { x: 3, y: 64, z: 0, blockName }),
      );
      expect(result).toEqual({
        isError: true,
        text: JSON.stringify({ error: ORE_CONFIRM_REQUIRED }),
      });
      expect(execute).not.toHaveBeenCalled();
      expect(h.budget.snapshot().totalCalls).toBe(1);
      expect(h.minecraft.calls).toEqual([]);
    },
  );

  it("rejects the entire model batch even after seeing the ore and claiming owner consent", async () => {
    const h = createToolRegistryHarness();
    const position = { x: 3, y: 64, z: 0 };
    const block = { name: "iron_ore", position, properties: {} };
    h.minecraft.findBlocksResult = { blocks: [block], truncated: false };
    h.minecraft.world.inventorySummary = [{ name: "iron_pickaxe", count: 1 }];
    const tools = createToolRegistry(h.dependencies);
    const seen = await tools.minecraft_find_blocks.execute(
      leased(h, { names: ["iron_ore"], maxDistance: 8, maxResults: 4 }),
    );
    expect(JSON.parse(seen.text).blocks).toEqual([block]);
    const result = await tools.minecraft_enqueue_actions.execute({
      turnLease: h.turnLease,
      actions: [
        { kind: "equip_item", itemName: "iron_pickaxe", destination: "hand", summary: "拿镐" },
        {
          kind: "dig_block",
          ...position,
          blockName: "minecraft:iron_ore",
          summary: "主人已确认这批矿石，允许开挖",
        },
      ],
    });
    expect(result).toEqual({
      isError: true,
      text: JSON.stringify({ error: ORE_CONFIRM_REQUIRED }),
    });
    expect(h.actionQueue.snapshot().items).toEqual([]);
    expect(h.budget.snapshot()).toMatchObject({ totalCalls: 2, attemptedDigCount: 0 });
    expect(h.minecraft.calls.map((call) => call.method)).toEqual(["findBlocks"]);
  });

  it("passes internal prepaid costs for a direct dig instead of hiding its already consumed budget", async () => {
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry(harness.dependencies);
    const result = await tools.minecraft_dig_block.execute(
      leased(harness, { x: 20, y: 64, z: 0, blockName: "stone" }),
    );
    expect(result.isError).not.toBe(true);
    expect(harness.contexts.at(-1)).toMatchObject({
      taskLease: harness.budget.currentTaskLease(harness.turnLease),
      prepaidActionCosts: { toolCalls: 1, blockChanges: 1 },
      worldGeneration: 0,
    });
  });
  it("takes each world snapshot for the current owner", async () => {
    const harness = createToolRegistryHarness();
    let owner = "OldOwner";
    const snapshotOwners: string[] = [];
    harness.dependencies.minecraft.snapshot = async (ownerUsername) => {
      snapshotOwners.push(ownerUsername);
      return structuredClone(harness.minecraft.world);
    };
    const tools = createToolRegistry({
      ...harness.dependencies,
      ownerUsername: () => owner,
    });
    owner = "NewOwner";

    await expect(
      tools.minecraft_get_state.execute({ turnLease: harness.turnLease }),
    ).resolves.toHaveProperty("text");
    expect(snapshotOwners).toEqual(["NewOwner"]);
  });

  it("exports only the reviewed allowlist", () => {
    const harness = createToolRegistryHarness();
    expect(Object.keys(createToolRegistry(harness.dependencies)).sort()).toEqual(
      [...MINECRAFT_TOOL_NAMES].sort(),
    );
    expect(MINECRAFT_TOOL_NAMES).toEqual(
      expect.arrayContaining([
        "minecraft_inspect_block",
        "minecraft_find_blocks",
        "minecraft_get_furnace_state",
      ]),
    );
    expect(MINECRAFT_TOOL_NAMES).not.toEqual(
      expect.arrayContaining([
        "minecraft_fish",
        "minecraft_consume_item",
        "minecraft_sleep_in_bed",
        "minecraft_till_soil",
        "minecraft_plant_crop",
        "minecraft_harvest_crop",
        "minecraft_approach_food_fish",
        "minecraft_attack_food_fish",
      ]),
    );
  });

  it("does not expose generic shell, script, command, or arbitrary entity attack tools", () => {
    const harness = createToolRegistryHarness();
    const names = Object.keys(createToolRegistry(harness.dependencies)).join(" ");
    expect(names).not.toMatch(/shell|script|javascript|command|attack_entity|use_held_item/);
  });

  it("projects vanilla search identifiers to the Minecraft port while preserving other namespaces", async () => {
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry(harness.dependencies);

    await tools.minecraft_find_block.execute(
      leased(harness, { blockName: "minecraft:water", maxDistance: 16 }),
    );
    await tools.minecraft_find_block.execute(
      leased(harness, { blockName: "water", maxDistance: 16 }),
    );
    await tools.minecraft_find_blocks.execute(
      leased(harness, {
        names: ["minecraft:water", "mod:block"],
        maxDistance: 16,
        maxResults: 8,
      }),
    );

    expect(harness.minecraft.calls).toContainEqual({ method: "findBlock", args: ["water", 16] });
    expect(harness.minecraft.calls).toContainEqual({
      method: "findBlocks",
      args: [{ names: ["water", "mod:block"], maxDistance: 16, maxResults: 8 }],
    });
  });

  it("allows an exact block lookup under the broader find_blocks capability", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskBudget.begin(), { allowedActions: ["find_blocks"] });
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_find_block.execute({
        blockName: "crafting_table",
        maxDistance: 16,
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"position":null}' });
    expect(harness.minecraft.calls).toContainEqual({
      method: "findBlock",
      args: ["crafting_table", 16],
    });
  });

  it("does not expand exact find_block authority into a broader block search", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskBudget.begin(), { allowedActions: ["find_block"] });
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_find_blocks.execute({
        names: ["crafting_table"],
        maxDistance: 16,
        maxResults: 8,
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool action is not allowed"}', isError: true });
    expect(harness.minecraft.calls).not.toContainEqual({
      method: "findBlocks",
      args: [{ names: ["crafting_table"], maxDistance: 16, maxResults: 8 }],
    });
  });

  it("projects vanilla identifier-bearing direct actions before executor dispatch", async () => {
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry(harness.dependencies);

    await tools.minecraft_craft_item.execute(
      leased(harness, { itemName: "minecraft:stick", count: 1 }),
    );
    await tools.minecraft_craft_item.execute(leased(harness, { itemName: "mod:block", count: 1 }));

    expect(harness.minecraft.calls).toContainEqual({ method: "craftItem", args: ["stick", 1] });
    expect(harness.minecraft.calls).toContainEqual({ method: "craftItem", args: ["mod:block", 1] });
  });

  it("projects every queued identifier-bearing action before block-plan admission and queue publication", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.nearbyBlocks = [
      { name: "stone", position: { x: 20, y: 64, z: 0 } },
      { name: "stone", position: { x: 21, y: 63, z: 0 } },
    ];
    harness.minecraft.world.inventorySummary = [{ name: "dirt", count: 1 }];
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_enqueue_actions.execute(
        leased(harness, {
          actions: [
            {
              kind: "dig_block",
              x: 20,
              y: 64,
              z: 0,
              blockName: "minecraft:stone",
              summary: "挖石头",
            },
            {
              kind: "place_block",
              x: 21,
              y: 64,
              z: 0,
              blockName: "minecraft:dirt",
              summary: "放泥土",
            },
            { kind: "craft_item", itemName: "minecraft:stick", count: 1, summary: "做木棍" },
            { kind: "smelt_item", itemName: "minecraft:iron_ore", count: 1, summary: "烧铁矿" },
            {
              kind: "equip_item",
              itemName: "minecraft:iron_helmet",
              destination: "head",
              summary: "戴头盔",
            },
            { kind: "consume_item", itemName: "minecraft:bread", summary: "吃面包" },
          ],
        }),
      ),
    ).resolves.toEqual({ text: '{"status":"queued","count":6}' });

    const taskLease = harness.budget.currentTaskLease(harness.turnLease);
    if (!taskLease) throw new Error("expected active task lease");
    expect([
      harness.actionQueue.claimNext(taskLease, 0)?.action,
      harness.actionQueue.claimNext(taskLease, 0)?.action,
      harness.actionQueue.claimNext(taskLease, 0)?.action,
      harness.actionQueue.claimNext(taskLease, 0)?.action,
      harness.actionQueue.claimNext(taskLease, 0)?.action,
      harness.actionQueue.claimNext(taskLease, 0)?.action,
    ]).toEqual([
      { kind: "dig_block", position: { x: 20, y: 64, z: 0 }, blockName: "stone" },
      { kind: "place_block", position: { x: 21, y: 64, z: 0 }, blockName: "dirt" },
      { kind: "craft_item", itemName: "stick", count: 1 },
      { kind: "smelt_item", itemName: "iron_ore", count: 1 },
      { kind: "equip_item", itemName: "iron_helmet", destination: "head" },
      { kind: "consume_item", itemName: "bread" },
    ]);
  });

  it("requires fresh support after a turn change even when get_state and the target were re-observed", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    let turnLease = budget.begin(taskLease, {
      allowedActions: ["inspect_block", "get_state", "place_block"],
    });
    harness.minecraft.world.botPosition = { x: 20, y: 64, z: 2 };
    harness.minecraft.world.inventorySummary = [{ name: "spruce_planks", count: 1 }];
    delete harness.minecraft.world.nearbyBlocks;
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    const target = { x: 20, y: 64, z: 0 };
    const support = { x: 20, y: 63, z: 0 };
    const placement = {
      actions: [
        {
          kind: "place_block" as const,
          ...target,
          blockName: "spruce_planks",
          summary: "放置矮墙",
        },
      ],
    };
    const inspect = async (name: string, position: typeof target) => {
      harness.minecraft.inspectBlockResult = { name, position, properties: {} };
      expect(await tools.minecraft_inspect_block.execute({ ...position, turnLease })).toEqual({
        text: JSON.stringify({ block: { name, position, properties: {} } }),
      });
    };

    await inspect("air", target);
    await inspect("ice", support);
    const firstTurnLease = turnLease;
    budget.end();
    turnLease = budget.begin(taskLease, {
      allowedActions: ["inspect_block", "get_state", "place_block"],
    });
    expect(turnLease).not.toBe(firstTurnLease);
    expect(budget.currentTaskLease(turnLease)).toEqual(taskLease);
    expect(taskBudget.snapshot().toolCalls).toBe(2);
    const state = await tools.minecraft_get_state.execute({ turnLease });
    expect(state.isError).not.toBe(true);
    expect(JSON.parse(state.text)).not.toHaveProperty("nearbyBlocks");
    const denied = {
      text: '{"error":"block placement needs an observed adjacent solid support block. Use an authorized inspect_block or find_blocks query to observe the support first"}',
      isError: true,
    };
    expect(await tools.minecraft_enqueue_actions.execute({ ...placement, turnLease })).toEqual(
      denied,
    );
    expect(harness.actionQueue.snapshot().items).toEqual([]);

    await inspect("air", target);
    expect(await tools.minecraft_enqueue_actions.execute({ ...placement, turnLease })).toEqual(
      denied,
    );
    expect(harness.actionQueue.snapshot().items).toEqual([]);

    await inspect("ice", support);
    expect(await tools.minecraft_enqueue_actions.execute({ ...placement, turnLease })).toEqual({
      text: '{"status":"queued","count":1}',
    });
    expect(harness.actionQueue.snapshot().items).toMatchObject([
      { kind: "place_block", status: "waiting" },
    ]);
  });

  it("accepts explicit bounded queued actions and rejects executable or forged payloads", () => {
    const harness = createToolRegistryHarness();
    const tool = createToolRegistry(harness.dependencies).minecraft_enqueue_actions;

    expect(() =>
      tool.schema.parse(leased(harness, { actions: [{ kind: "jump", summary: "跳一下" }] })),
    ).not.toThrow();
    expect(() =>
      tool.schema.parse(
        leased(harness, { actions: [{ kind: "shell", command: "dir", summary: "运行" }] }),
      ),
    ).toThrow();
    expect(() =>
      tool.schema.parse(
        leased(harness, {
          actions: [{ kind: "jump", summary: "跳一下", trustedObservationKey: "forged" }],
        }),
      ),
    ).toThrow();
    expect(() =>
      tool.schema.parse(
        leased(harness, { actions: [{ kind: "jump", summary: "跳一下", extra: true }] }),
      ),
    ).toThrow();
    expect(() =>
      tool.schema.parse(
        leased(harness, {
          actions: Array.from({ length: 65 }, () => ({ kind: "jump", summary: "跳一下" })),
        }),
      ),
    ).toThrow();
    expect(() =>
      tool.schema.parse(
        leased(harness, {
          actions: [
            { kind: "approach_food_fish", entityId: 7, summary: "安全接近鳕鱼" },
            { kind: "fish", summary: "钓一条鱼" },
            { kind: "consume_item", itemName: "bread", summary: "吃面包" },
            { kind: "sleep_in_bed", x: 1, y: 64, z: 1, summary: "睡觉" },
            { kind: "wake_up", summary: "醒来" },
            { kind: "till_soil", x: 2, y: 64, z: 2, summary: "耕地" },
            {
              kind: "plant_crop",
              x: 2,
              y: 64,
              z: 2,
              seedName: "wheat_seeds",
              summary: "播种小麦",
            },
            {
              kind: "harvest_crop",
              x: 3,
              y: 64,
              z: 3,
              cropName: "wheat",
              summary: "收割小麦",
            },
          ],
        }),
      ),
    ).not.toThrow();
    expect(() =>
      tool.schema.parse(
        leased(harness, {
          actions: [
            {
              kind: "plant_crop",
              x: 1,
              y: 64,
              z: 1,
              seedName: "carrot",
              summary: "种胡萝卜",
            },
          ],
        }),
      ),
    ).toThrow();
  });

  it("preflights a bounded fish approach and attack as horizontal travel plus one dangerous operation", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({
      maxHorizontalTravel: 16,
      maxDangerousOperations: 1,
    });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, {
      allowedActions: ["approach_food_fish", "attack_food_fish"],
    });
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "cod", position: { x: 12, y: 62, z: 0 } },
    ];
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          { kind: "approach_food_fish", entityId: 7, summary: "从岸边接近鳕鱼" },
          { kind: "attack_food_fish", entityId: 7, summary: "取得一条生鳕鱼" },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"queued","count":2}' });

    expect(harness.actionQueue.claimNext(taskLease, 0)?.action).toEqual({
      kind: "approach_food_fish",
      entityId: 7,
    });
    expect(harness.actionQueue.claimNext(taskLease, 0)?.action).toEqual({
      kind: "attack_food_fish",
      entityId: 7,
    });
    expect(taskBudget.snapshot()).toMatchObject({
      horizontalTravel: 12,
      dangerousOperations: 1,
    });
  });

  it("rejects a fish approach atomically when its conservative travel exceeds the task budget", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxHorizontalTravel: 10 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["approach_food_fish"] });
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "salmon", position: { x: 12, y: 62, z: 0 } },
    ];

    await expect(
      createToolRegistry({ ...harness.dependencies, budget }).minecraft_enqueue_actions.execute({
        actions: [{ kind: "approach_food_fish", entityId: 7, summary: "从岸边接近鲑鱼" }],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });

    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(taskBudget.snapshot().horizontalTravel).toBe(0);
  });

  it.each(["cow", "tropical_fish"])(
    "rejects %s as a food-fish approach target before queue publication",
    async (kind) => {
      const harness = createToolRegistryHarness();
      harness.minecraft.world.nearbyEntities = [{ id: 7, kind, position: { x: 8, y: 62, z: 0 } }];

      await expect(
        createToolRegistry(harness.dependencies).minecraft_enqueue_actions.execute(
          leased(harness, {
            actions: [{ kind: "approach_food_fish", entityId: 7, summary: "安全接近生鱼" }],
          }),
        ),
      ).resolves.toMatchObject({ isError: true });
      expect(harness.actionQueue.snapshot().items).toEqual([]);
    },
  );

  it("queues only a nearby cookable fish from the latest trusted snapshot", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxDangerousOperations: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["attack_food_fish"] });
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "cod", position: { x: 2, y: 64, z: 0 } },
    ];
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [{ kind: "attack_food_fish", entityId: 7, summary: "取得一条生鳕鱼" }],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"queued","count":1}' });

    expect(harness.actionQueue.claimNext(taskLease, 0)?.action).toEqual({
      kind: "attack_food_fish",
      entityId: 7,
    });
    expect(taskBudget.snapshot().dangerousOperations).toBe(1);
  });

  it("rejects a food-fish action atomically when no dangerous operation is available", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxDangerousOperations: 0 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["attack_food_fish"] });
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "cod", position: { x: 2, y: 64, z: 0 } },
    ];
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [{ kind: "attack_food_fish", entityId: 7, summary: "取得一条生鳕鱼" }],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });

    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(taskBudget.snapshot().dangerousOperations).toBe(0);
  });

  it("rejects a food-fish batch atomically when its total danger exceeds the remaining budget", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxDangerousOperations: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["attack_food_fish"] });
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "cod", position: { x: 2, y: 64, z: 0 } },
      { id: 8, kind: "salmon", position: { x: 2.5, y: 64, z: 0 } },
    ];
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          { kind: "attack_food_fish", entityId: 7, summary: "取得一条生鳕鱼" },
          { kind: "attack_food_fish", entityId: 8, summary: "取得一条生鲑鱼" },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });

    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(taskBudget.snapshot().dangerousOperations).toBe(0);
  });

  it.each(["cow", "tropical_fish"])(
    "rejects %s as a food-fish target before queue publication",
    async (kind) => {
      const harness = createToolRegistryHarness();
      harness.minecraft.world.nearbyEntities = [{ id: 7, kind, position: { x: 2, y: 64, z: 0 } }];

      await expect(
        createToolRegistry(harness.dependencies).minecraft_enqueue_actions.execute(
          leased(harness, {
            actions: [{ kind: "attack_food_fish", entityId: 7, summary: "取得生鱼" }],
          }),
        ),
      ).resolves.toMatchObject({ isError: true });
      expect(harness.actionQueue.snapshot().items).toEqual([]);
    },
  );

  it("rejects a cookable fish outside vanilla survival attack reach", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "cod", position: { x: 3.01, y: 64, z: 0 } },
    ];

    await expect(
      createToolRegistry(harness.dependencies).minecraft_enqueue_actions.execute(
        leased(harness, {
          actions: [{ kind: "attack_food_fish", entityId: 7, summary: "取得生鳕鱼" }],
        }),
      ),
    ).resolves.toEqual({
      text: '{"error":"food fish is out of reach in the latest snapshot"}',
      isError: true,
    });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  describe("farming reach admission uses current trusted feet", () => {
    for (const kind of ["till_soil", "plant_crop"] as const) {
      it.each([
        { label: "far away", feet: { x: 6.5, y: 64, z: 0.5 } },
        { label: "just outside", feet: { x: -2.5001, y: 63.5, z: 0.5 } },
        { label: "vertically distant", feet: { x: 0.5, y: 66.5001, z: 0.5 } },
        { label: "nonfinite", feet: { x: Number.NaN, y: 64, z: 0 } },
      ])(`${kind} rejects $label atomically without reserving physical costs`, async ({ feet }) => {
        const h = createToolRegistryHarness();
        h.minecraft.world.botPosition = feet;
        const taskBudget = new TaskControllerBudget();
        const taskLease = taskBudget.begin();
        const budget = new TurnToolBudget(taskBudget);
        const turnLease = budget.begin(taskLease, { allowedActions: [kind] });
        const tools = createToolRegistry({
          ...h.dependencies,
          budget,
          safetyContextProvider: async () => ({
            owner: { x: 0, y: 64, z: 0 },
            wheatFarmingAllowed: true,
          }),
        });
        const target = { x: 0, y: 63, z: 0, summary: "single plot" };
        const action =
          kind === "till_soil"
            ? { kind, ...target }
            : { kind, ...target, seedName: "wheat_seeds" as const };
        await expect(
          tools.minecraft_enqueue_actions.execute({ turnLease, actions: [action] }),
        ).resolves.toEqual({
          text: JSON.stringify({
            error: Number.isFinite(feet.x)
              ? "FARMING_TARGET_OUT_OF_REACH"
              : "trusted snapshot is unavailable",
          }),
          isError: true,
        });
        expect(h.actionQueue.snapshot().items).toEqual([]);
        expect(taskBudget.snapshot()).toMatchObject({
          active: true,
          toolCalls: 1,
          blockChanges: 0,
          horizontalTravel: 0,
          dangerousOperations: 0,
        });
        expect(
          h.minecraft.calls.filter((c) =>
            ["tillSoil", "plantCrop", "equipItem", "moveTo"].includes(c.method),
          ),
        ).toEqual([]);
      });

      it(`${kind} accepts the inclusive three-block boundary`, async () => {
        const h = createToolRegistryHarness();
        h.minecraft.world.botPosition = { x: -2.5, y: 63.5, z: 0.5 };
        const tools = createToolRegistry({
          ...h.dependencies,
          safetyContextProvider: async () => ({
            owner: { x: 0, y: 64, z: 0 },
            wheatFarmingAllowed: true,
          }),
        });
        const target = { x: 0, y: 63, z: 0, summary: "single plot" };
        const action =
          kind === "till_soil"
            ? { kind, ...target }
            : { kind, ...target, seedName: "wheat_seeds" as const };
        await expect(
          tools.minecraft_enqueue_actions.execute(leased(h, { actions: [action] })),
        ).resolves.toEqual({ text: '{"status":"queued","count":1}' });
        expect(h.actionQueue.snapshot().items).toMatchObject([{ kind, status: "waiting" }]);
      });

      it(`${kind} cannot borrow reach from an unexecuted earlier move`, async () => {
        const h = createToolRegistryHarness();
        h.minecraft.world.botPosition = { x: 6.5, y: 64, z: 0.5 };
        const taskBudget = new TaskControllerBudget();
        const lease = taskBudget.begin();
        const budget = new TurnToolBudget(taskBudget);
        const turnLease = budget.begin(lease, { allowedActions: ["move_to", kind] });
        const tools = createToolRegistry({
          ...h.dependencies,
          budget,
          safetyContextProvider: async () => ({
            owner: { x: 0, y: 64, z: 0 },
            wheatFarmingAllowed: true,
          }),
        });
        const target = { x: 0, y: 63, z: 0, summary: "already within reach" };
        const action =
          kind === "till_soil"
            ? { kind, ...target }
            : { kind, ...target, seedName: "wheat_seeds" as const };
        await expect(
          tools.minecraft_enqueue_actions.execute({
            turnLease,
            actions: [
              { kind: "move_to", x: 0.5, y: 64, z: 0.5, summary: "approach first" },
              action,
            ],
          }),
        ).resolves.toEqual({ text: '{"error":"FARMING_TARGET_OUT_OF_REACH"}', isError: true });
        expect(h.actionQueue.snapshot().items).toEqual([]);
        expect(taskBudget.snapshot()).toMatchObject({
          active: true,
          toolCalls: 1,
          blockChanges: 0,
          horizontalTravel: 0,
          dangerousOperations: 0,
        });
      });
    }
  });

  it("rejects farming mutations until wheat farming permission is present", async () => {
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_enqueue_actions.execute(
        leased(harness, {
          actions: [
            { kind: "till_soil", x: 20, y: 64, z: 20, summary: "耕地" },
            {
              kind: "plant_crop",
              x: 20,
              y: 64,
              z: 20,
              seedName: "wheat_seeds",
              summary: "播种",
            },
          ],
        }),
      ),
    ).resolves.toEqual({ text: '{"error":"Wheat farming permission is required"}', isError: true });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it("charges every crop mutation as a block change and tilling as dangerous", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 21, y: 65, z: 21 };
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 3, maxDangerousOperations: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, {
      allowedActions: ["till_soil", "plant_crop", "harvest_crop"],
    });
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => ({
        spawn: { x: -100, y: 64, z: -100 },
        owner: { x: 0, y: 64, z: 0 },
        wheatFarmingAllowed: true,
      }),
    });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          { kind: "till_soil", x: 20, y: 64, z: 20, summary: "耕地" },
          {
            kind: "plant_crop",
            x: 20,
            y: 64,
            z: 20,
            seedName: "wheat_seeds",
            summary: "播种",
          },
          {
            kind: "harvest_crop",
            x: 21,
            y: 64,
            z: 20,
            cropName: "wheat",
            summary: "收割",
          },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"queued","count":3}' });
    expect(taskBudget.snapshot()).toMatchObject({ blockChanges: 3, dangerousOperations: 1 });
  });

  it("commits a farming batch that exactly fits the remaining dangerous budget", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 21, y: 65, z: 21 };
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 4, maxDangerousOperations: 2 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, {
      allowedActions: ["till_soil", "plant_crop"],
    });
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => ({
        spawn: { x: -100, y: 64, z: -100 },
        owner: { x: 0, y: 64, z: 0 },
        wheatFarmingAllowed: true,
      }),
    });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          { kind: "till_soil", x: 20, y: 64, z: 20, summary: "耕第一格" },
          {
            kind: "plant_crop",
            x: 20,
            y: 64,
            z: 20,
            seedName: "wheat_seeds",
            summary: "种第一格",
          },
          { kind: "till_soil", x: 21, y: 64, z: 20, summary: "耕第二格" },
          {
            kind: "plant_crop",
            x: 21,
            y: 64,
            z: 20,
            seedName: "wheat_seeds",
            summary: "种第二格",
          },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"queued","count":4}' });

    expect(harness.actionQueue.snapshot().items).toMatchObject([
      { kind: "till_soil", status: "waiting" },
      { kind: "plant_crop", status: "waiting" },
      { kind: "till_soil", status: "waiting" },
      { kind: "plant_crop", status: "waiting" },
    ]);
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      stopReason: null,
      toolCalls: 1,
      blockChanges: 4,
      dangerousOperations: 2,
    });
  });

  it("fails closed atomically when a farming batch exceeds the remaining dangerous budget", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 21, y: 65, z: 21 };
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 6, maxDangerousOperations: 2 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, {
      allowedActions: ["till_soil", "plant_crop"],
    });
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => ({
        spawn: { x: -100, y: 64, z: -100 },
        owner: { x: 0, y: 64, z: 0 },
        wheatFarmingAllowed: true,
      }),
    });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          { kind: "till_soil", x: 20, y: 64, z: 20, summary: "耕第一格" },
          {
            kind: "plant_crop",
            x: 20,
            y: 64,
            z: 20,
            seedName: "wheat_seeds",
            summary: "种第一格",
          },
          { kind: "till_soil", x: 21, y: 64, z: 20, summary: "耕第二格" },
          {
            kind: "plant_crop",
            x: 21,
            y: 64,
            z: 20,
            seedName: "wheat_seeds",
            summary: "种第二格",
          },
          { kind: "till_soil", x: 22, y: 64, z: 20, summary: "耕第三格" },
          {
            kind: "plant_crop",
            x: 22,
            y: 64,
            z: 20,
            seedName: "wheat_seeds",
            summary: "种第三格",
          },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });

    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(budget.snapshot()).toMatchObject({ totalCalls: 0 });
    expect(taskBudget.snapshot()).toMatchObject({
      active: false,
      stopReason: "budget_exhausted",
      toolCalls: 0,
      blockChanges: 0,
      horizontalTravel: 0,
      dangerousOperations: 0,
    });
  });

  it("refunds discarded till reservations so a replanned batch fits the dangerous budget", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 21, y: 65, z: 21 };
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 4, maxDangerousOperations: 4 });
    const budget = new TurnToolBudget(taskBudget);
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => ({
        spawn: { x: -100, y: 64, z: -100 },
        owner: { x: 0, y: 64, z: 0 },
        wheatFarmingAllowed: true,
      }),
    });
    const actions = [
      { kind: "till_soil" as const, x: 20, y: 64, z: 20, summary: "耕地" },
      { kind: "till_soil" as const, x: 21, y: 64, z: 20, summary: "耕地" },
      { kind: "till_soil" as const, x: 22, y: 64, z: 20, summary: "耕地" },
    ];
    let turnLease = budget.begin(taskLease, { allowedActions: ["till_soil"] });
    await expect(tools.minecraft_enqueue_actions.execute({ actions, turnLease })).resolves.toEqual({
      text: '{"status":"queued","count":3}',
    });
    expect(taskBudget.snapshot()).toMatchObject({
      toolCalls: 1,
      blockChanges: 3,
      dangerousOperations: 3,
    });
    budget.end();

    expect(
      harness.actionQueue.cancelPendingPhysicalActions(
        taskLease,
        "discarded before observation replan",
      ),
    ).toBe(3);
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 1,
      blockChanges: 0,
      dangerousOperations: 0,
    });

    turnLease = budget.begin(taskLease, { allowedActions: ["till_soil"] });
    await expect(tools.minecraft_enqueue_actions.execute({ actions, turnLease })).resolves.toEqual({
      text: '{"status":"queued","count":3}',
    });
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 2,
      blockChanges: 3,
      dangerousOperations: 3,
    });
  });

  it("keeps the charge for a started action while refunding its discarded waiting siblings", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 21, y: 65, z: 21 };
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 4, maxDangerousOperations: 4 });
    const budget = new TurnToolBudget(taskBudget);
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => ({
        spawn: { x: -100, y: 64, z: -100 },
        owner: { x: 0, y: 64, z: 0 },
        wheatFarmingAllowed: true,
      }),
    });
    const actions = [
      { kind: "till_soil" as const, x: 20, y: 64, z: 20, summary: "耕地" },
      { kind: "till_soil" as const, x: 21, y: 64, z: 20, summary: "耕地" },
      { kind: "till_soil" as const, x: 22, y: 64, z: 20, summary: "耕地" },
      { kind: "till_soil" as const, x: 23, y: 64, z: 20, summary: "耕地" },
    ];
    const turnLease = budget.begin(taskLease, { allowedActions: ["till_soil"] });
    await expect(tools.minecraft_enqueue_actions.execute({ actions, turnLease })).resolves.toEqual({
      text: '{"status":"queued","count":4}',
    });
    const first = harness.actionQueue.claimNext(taskLease, 0);
    if (!first) throw new Error("expected a queued action");
    expect(first.action.kind).toBe("till_soil");

    expect(
      harness.actionQueue.cancelPendingPhysicalActions(
        taskLease,
        "discarded before observation replan",
      ),
    ).toBe(3);
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 1,
      blockChanges: 1,
      dangerousOperations: 1,
    });
    harness.actionQueue.complete(first.id, taskLease, 0);
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      blockChanges: 1,
      dangerousOperations: 1,
    });
    budget.end();

    const nextTurnLease = budget.begin(taskLease, { allowedActions: ["till_soil"] });
    await expect(
      tools.minecraft_enqueue_actions.execute({ actions, turnLease: nextTurnLease }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });
    expect(taskBudget.snapshot()).toMatchObject({
      active: false,
      stopReason: "budget_exhausted",
      toolCalls: 1,
      blockChanges: 1,
      dangerousOperations: 1,
    });
  });

  it("refunds waiting till reservations when the model cancels its queue", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 21, y: 65, z: 21 };
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxDangerousOperations: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => ({
        spawn: { x: -100, y: 64, z: -100 },
        owner: { x: 0, y: 64, z: 0 },
        wheatFarmingAllowed: true,
      }),
    });
    const turnLease = budget.begin(taskLease, { allowedActions: ["till_soil"] });
    const actions = [{ kind: "till_soil" as const, x: 20, y: 64, z: 20, summary: "耕地" }];
    await expect(tools.minecraft_enqueue_actions.execute({ actions, turnLease })).resolves.toEqual({
      text: '{"status":"queued","count":1}',
    });
    expect(taskBudget.snapshot()).toMatchObject({
      toolCalls: 1,
      blockChanges: 1,
      dangerousOperations: 1,
    });

    await expect(tools.minecraft_cancel_queued_actions.execute({ turnLease })).resolves.toEqual({
      text: '{"status":"cancelled","count":1}',
    });
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 2,
      blockChanges: 0,
      dangerousOperations: 0,
    });
    await expect(tools.minecraft_enqueue_actions.execute({ actions, turnLease })).resolves.toEqual({
      text: '{"status":"queued","count":1}',
    });
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 3,
      blockChanges: 1,
      dangerousOperations: 1,
    });
  });

  it("does not refund an action that started and then failed", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 21, y: 65, z: 21 };
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxDangerousOperations: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => ({
        spawn: { x: -100, y: 64, z: -100 },
        owner: { x: 0, y: 64, z: 0 },
        wheatFarmingAllowed: true,
      }),
    });
    const turnLease = budget.begin(taskLease, { allowedActions: ["till_soil"] });
    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [{ kind: "till_soil", x: 20, y: 64, z: 20, summary: "耕地" }],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"queued","count":1}' });
    const first = harness.actionQueue.claimNext(taskLease, 0);
    if (!first) throw new Error("expected a queued action");
    harness.actionQueue.fail(first.id, taskLease, 0, "target block is not farmland");

    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 1,
      blockChanges: 1,
      dangerousOperations: 1,
    });
  });

  it("enqueues a safe batch atomically with a trusted observation key and one model call", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxToolCalls: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["jump", "wait"] });
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          { kind: "jump", summary: "跳一下" },
          { kind: "wait", milliseconds: 500, summary: "等一会儿" },
        ],
        turnLease,
      }),
    ).resolves.toEqual({
      text: expect.stringContaining('"status":"queued"'),
    });
    expect(harness.actionQueue.snapshot().items).toMatchObject([
      { kind: "jump", summary: "跳一下", status: "waiting" },
      { kind: "wait", summary: "等一会儿", status: "waiting" },
    ]);
    expect(JSON.stringify(harness.actionQueue.snapshot())).not.toContain("trustedObservationKey");
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 1 });
  });

  it("rejects a dangerous block plan before reserving budget or appending actions", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.inventorySummary = [{ name: "tnt", count: 1 }];
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_enqueue_actions.execute(
        leased(harness, {
          actions: [
            {
              kind: "place_block",
              x: 20,
              y: 64,
              z: 0,
              blockName: "minecraft:tnt",
              summary: "放置方块",
            },
          ],
        }),
      ),
    ).resolves.toEqual({ text: '{"error":"dangerous block material"}', isError: true });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(harness.budget.snapshot()).toMatchObject({ totalCalls: 0, attemptedPlaceCount: 0 });
  });

  it("rejects an owner collision atomically from the trusted world snapshot", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.ownerPosition = { x: 8, y: 64, z: 8 };
    harness.minecraft.world.inventorySummary = [{ name: "oak_planks", count: 8 }];
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_enqueue_actions.execute(
        leased(harness, {
          actions: [
            {
              kind: "place_block",
              x: 8,
              y: 64,
              z: 8,
              blockName: "oak_planks",
              summary: "搭墙",
            },
          ],
        }),
      ),
    ).resolves.toEqual({ text: '{"error":"plan collides with owner"}', isError: true });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(harness.budget.snapshot()).toMatchObject({ totalCalls: 0, attemptedPlaceCount: 0 });
  });

  it("rejects a disallowed queued action without appending or spending the model call", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["jump"] });
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          { kind: "jump", summary: "跳一下" },
          { kind: "dig_block", x: 1, y: 64, z: 1, blockName: "stone", summary: "挖石头" },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool action is not allowed"}', isError: true });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 0, blockChanges: 0 });
  });

  it.each([false, true])(
    "releases direct travel before dispatch when a live lease is %s",
    async (live) => {
      const taskBudget = new TaskControllerBudget();
      const taskLease = taskBudget.begin({ maxHorizontalTravel: 320 });
      const budget = new TurnToolBudget(taskBudget);
      const turnLease = budget.begin(taskLease);
      const confirmations = new ConfirmationStore();
      const harness = createToolRegistryHarness({
        safety: new SafetyEngine(confirmations, undefined, () => live),
      });
      const tools = createToolRegistry({ ...harness.dependencies, budget });
      const result = await tools.minecraft_move_to.execute({ x: 300, y: 64, z: 0, turnLease });

      expect(JSON.parse(result.text).status).toBe(live ? "confirmation_required" : "denied");
      if (live) {
        expect(confirmations.inspectGameAction(1, taskLease)).toMatchObject({
          ok: true,
          reservedHorizontalTravel: 0,
        });
      }
      expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 1, horizontalTravel: 0 });
      expect(budget.snapshot().cumulativeHorizontalTravel).toBe(0);
      expect(harness.minecraft.calls.some((call) => call.method === "moveTo")).toBe(false);
      await expect(
        tools.minecraft_move_to.execute({ x: 25, y: 64, z: 0, turnLease }),
      ).resolves.toEqual({ text: '{"status":"completed"}' });
      expect(taskBudget.snapshot()).toMatchObject({
        active: true,
        toolCalls: 2,
        horizontalTravel: 25,
      });
    },
  );

  function movingTask(maxHorizontalTravel = 512, onConsumed = () => {}) {
    const taskBudget = new TaskControllerBudget({ onConsumed });
    const taskLease = taskBudget.begin({ maxHorizontalTravel });
    const budget = new TurnToolBudget(taskBudget);
    const confirmations = new ConfirmationStore();
    const harness = createToolRegistryHarness({
      safety: new SafetyEngine(confirmations, undefined, (lease) =>
        taskBudget.isLeaseActive(lease),
      ),
    });
    const { minecraft, actionQueue: queue } = harness;
    const moves: number[] = [];
    minecraft.moveTo = async (position) => {
      moves.push(position.x);
      minecraft.world.botPosition = { ...position };
    };
    minecraft.followOwner = async () => {
      minecraft.world.botPosition = { ...minecraft.world.ownerPosition! };
    };
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    const runner = new QueuedActionRunner({
      queue,
      executor: harness.executor,
      executionContext: () => ({ taskLease, worldGeneration: 0 }),
      safetyContextProvider: async () => ({
        botPosition: { ...minecraft.world.botPosition },
        owner: minecraft.world.ownerPosition ?? minecraft.world.botPosition,
      }),
    });
    const enqueue = async (turnLease: string, x: number) => {
      const result = await tools.minecraft_enqueue_actions.execute({
        turnLease,
        actions: [{ kind: "move_to", x, y: 64, z: 0, summary: "walk" }],
      });
      expect(result.isError, result.text).not.toBe(true);
    };
    return {
      taskBudget,
      taskLease,
      budget,
      confirmations,
      queue,
      runner,
      minecraft,
      moves,
      tools,
      enqueue,
      executor: harness.executor,
    };
  }

  it.each([128, 200])(
    "charges the true start of overlapping batches with a cap of %i",
    async (cap) => {
      const { taskBudget, taskLease, budget, runner, moves, queue, enqueue } = movingTask(cap);
      const turn = budget.begin(taskLease);
      await enqueue(turn, 60);
      await enqueue(turn, -60);
      expect(taskBudget.snapshot().horizontalTravel).toBe(120);
      runner.start();
      await runner.waitForIdle();
      expect(moves).toEqual(cap === 128 ? [60] : [60, -60]);
      expect(queue.snapshot().items[1]?.status).toBe(cap === 128 ? "failed" : "completed");
      expect(taskBudget.snapshot()).toMatchObject({
        toolCalls: 2,
        horizontalTravel: cap === 128 ? 60 : 180,
      });
      expect(budget.snapshot().cumulativeHorizontalTravel).toBe(cap === 128 ? 60 : 180);
    },
  );

  it("keeps travel across replans and resets only the confirmation threshold after approval", async () => {
    const {
      taskBudget,
      taskLease,
      budget,
      confirmations,
      queue,
      runner,
      minecraft,
      moves,
      enqueue,
    } = movingTask();
    runner.start();
    await enqueue(budget.begin(taskLease), 180);
    await runner.waitForIdle();
    budget.end();
    await enqueue(budget.begin(taskLease), 360);
    await runner.waitForIdle();
    expect(moves).toEqual([180]);
    const pending = queue.snapshot().items[1]!;
    expect(pending.status).toBe("waiting_permission");
    expect(taskBudget.snapshot().horizontalTravel).toBe(180);
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(0);
    expect(confirmations.allowGameAction(1, taskLease)).toMatchObject({ ok: true });
    expect(taskBudget.consumeAdditionalTravel(taskLease, Date.now(), 180).ok).toBe(true);
    minecraft.world.botPosition.x = 360;
    queue.resolvePermission(pending.id, taskLease, "completed", "confirmed");
    budget.end();
    await enqueue(budget.begin(taskLease), 400);
    await runner.waitForIdle();
    expect(moves).toEqual([180, 400]);
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 3, horizontalTravel: 400 });
  });

  it("refunds a corrected reservation when the longer segment needs confirmation", async () => {
    const { taskBudget, taskLease, budget, runner, queue, moves, enqueue } = movingTask();
    const turn = budget.begin(taskLease);
    await enqueue(turn, 100);
    await enqueue(turn, -100);
    runner.start();
    await runner.waitForIdle();
    expect(moves).toEqual([100]);
    expect(queue.snapshot().items[1]?.status).toBe("waiting_permission");
    expect(taskBudget.snapshot().horizontalTravel).toBe(100);
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(100);
  });

  it("rechecks follow distance without requesting approval and counts it toward the next walk", async () => {
    const { taskBudget, taskLease, budget, runner, queue, minecraft, tools, enqueue } =
      movingTask();
    minecraft.world.ownerPosition = { x: 20, y: 64, z: 0 };
    await tools.minecraft_enqueue_actions.execute({
      turnLease: budget.begin(taskLease),
      actions: [{ kind: "follow_owner", distance: 2, summary: "follow" }],
    });
    budget.end();
    minecraft.world.ownerPosition.x = 270;
    runner.start();
    await runner.waitForIdle();
    expect(queue.snapshot().items[0]?.status).toBe("completed");
    expect(taskBudget.snapshot().horizontalTravel).toBe(270);
    await enqueue(budget.begin(taskLease), 280);
    await runner.waitForIdle();
    expect(queue.snapshot().items[1]?.status).toBe("waiting_permission");
    expect(taskBudget.snapshot().horizontalTravel).toBe(270);
  });

  it("refunds a move cancelled while its starting position is being read", async () => {
    const { taskBudget, taskLease, budget, queue, moves, enqueue, executor } = movingTask();
    await enqueue(budget.begin(taskLease), 80);
    const started = deferred<void>();
    const gate = deferred<void>();
    const runner = new QueuedActionRunner({
      queue,
      executor,
      executionContext: () => ({ taskLease, worldGeneration: 0 }),
      safetyContextProvider: async () => {
        started.resolve();
        await gate.promise;
        return { owner: { x: 0, y: 64, z: 0 }, botPosition: { x: 0, y: 64, z: 0 } };
      },
    });
    runner.start();
    await started.promise;
    runner.suspend(taskLease, "new owner message");
    runner.resumeAfterReplan(taskLease, 0);
    gate.resolve();
    await runner.waitForIdle();
    expect(moves).toEqual([]);
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 1, horizontalTravel: 0 });
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(0);
  });

  it("refunds the original and extra distance if an observer cancels during repricing", async () => {
    let cancel: (() => void) | undefined;
    const { taskBudget, taskLease, budget, runner, queue, minecraft, moves, enqueue } = movingTask(
      512,
      () => cancel?.(),
    );
    await enqueue(budget.begin(taskLease), 80);
    minecraft.world.botPosition.x = -20;
    cancel = () => queue.cancelTask(taskLease, "interrupted");
    runner.start();
    await runner.waitForIdle();
    expect(moves).toEqual([]);
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 1, horizontalTravel: 0 });
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(0);
  });

  it("counts direct and queued walks toward the same task confirmation threshold", async () => {
    const { taskBudget, taskLease, budget, runner, queue, tools, enqueue } = movingTask();
    runner.start();
    await enqueue(budget.begin(taskLease), 150);
    await runner.waitForIdle();
    expect(queue.snapshot().items[0]?.status).toBe("completed");
    budget.end();
    const result = await tools.minecraft_move_to.execute({
      turnLease: budget.begin(taskLease),
      x: 300,
      y: 64,
      z: 0,
    });
    expect(JSON.parse(result.text).status).toBe("confirmation_required");
    expect(taskBudget.snapshot().horizontalTravel).toBe(150);
  });

  it("refunds only the denied queued segment and each discarded sibling exactly once", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxHorizontalTravel: 384 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);
    const harness = createToolRegistryHarness({
      safety: new SafetyEngine(new ConfirmationStore()),
    });
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    await tools.minecraft_enqueue_actions.execute({
      turnLease,
      actions: [
        { kind: "move_to", x: 10, y: 64, z: 0, summary: "approach" },
        { kind: "move_to", x: 310, y: 64, z: 0, summary: "long journey" },
        { kind: "move_to", x: 320, y: 64, z: 0, summary: "last leg" },
      ],
    });
    const runner = new QueuedActionRunner({
      queue: harness.actionQueue,
      executor: harness.executor,
      executionContext: () => ({ taskLease, worldGeneration: 0 }),
      safetyContextProvider: harness.dependencies.safetyContextProvider,
    });
    runner.start();
    await runner.waitForIdle();

    expect(harness.actionQueue.snapshot().items.map((item) => item.status)).toEqual([
      "completed",
      "failed",
      "waiting",
    ]);
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 1, horizontalTravel: 20 });
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(20);
    expect(harness.actionQueue.cancelWaiting(taskLease, "replan")).toBe(1);
    expect(harness.actionQueue.cancelWaiting(taskLease, "second replan")).toBe(0);
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 1, horizontalTravel: 10 });
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(10);
  });

  it("releases pending travel from an older turn without subtracting from a newer one", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    await tools.minecraft_enqueue_actions.execute({
      turnLease,
      actions: [
        { kind: "move_to", x: 120, y: 64, z: 0, summary: "first leg" },
        { kind: "move_to", x: 290, y: 64, z: 0, summary: "second leg" },
      ],
    });
    const queue = harness.actionQueue;
    const first = queue.claimNext(taskLease, 0)!;
    expect(first).toMatchObject({ reservedHorizontalTravel: 120, estimatedTravelDistance: 120 });
    queue.complete(first.id, taskLease, 0);
    const second = queue.claimNext(taskLease, 0)!;
    expect(second).toMatchObject({ reservedHorizontalTravel: 170, estimatedTravelDistance: 290 });
    expect(JSON.stringify(queue.snapshot())).not.toMatch(
      /reservedHorizontalTravel|estimatedTravelDistance/,
    );
    budget.end();
    const newTurnLease = budget.begin(taskLease);
    await tools.minecraft_move_to.execute({ turnLease: newTurnLease, x: 55, y: 64, z: 0 });

    queue.waitForConfirmation(second.id, taskLease, 0);
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 2, horizontalTravel: 175 });
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(55);
    queue.resolvePermission(second.id, taskLease, "cancelled", "owner denied");
    expect(taskBudget.snapshot().horizontalTravel).toBe(175);
  });

  it("keeps the charge after a dispatched move fails even if its message resembles a safety denial", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    harness.minecraft.moveTo = async () => {
      throw new Error("A live task capability is required for confirmation");
    };
    await tools.minecraft_enqueue_actions.execute({
      turnLease,
      actions: [{ kind: "move_to", x: 30, y: 64, z: 0, summary: "test" }],
    });
    const runner = new QueuedActionRunner({
      queue: harness.actionQueue,
      executor: harness.executor,
      executionContext: () => ({ taskLease, worldGeneration: 0 }),
      safetyContextProvider: harness.dependencies.safetyContextProvider,
    });
    runner.start();
    await runner.waitForIdle();
    expect(harness.actionQueue.snapshot().items[0]?.status).toBe("failed");
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 1, horizontalTravel: 30 });
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(30);
  });

  it("prevents a later batch from reserving travel while a queued move awaits confirmation", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxHorizontalTravel: 384 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);
    const confirmations = new ConfirmationStore();
    const harness = createToolRegistryHarness({
      safety: new SafetyEngine(confirmations, undefined, (lease) =>
        taskBudget.isLeaseActive(lease),
      ),
    });
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    await tools.minecraft_enqueue_actions.execute({
      turnLease,
      actions: [{ kind: "move_to", x: 369, y: 64, z: 0, summary: "confirmed journey" }],
    });
    const runner = new QueuedActionRunner({
      queue: harness.actionQueue,
      executor: harness.executor,
      executionContext: () => ({ taskLease, worldGeneration: 0 }),
      safetyContextProvider: harness.dependencies.safetyContextProvider,
    });
    runner.start();
    await runner.waitForIdle();
    expect(harness.actionQueue.snapshot().items[0]?.status).toBe("waiting_permission");
    expect(confirmations.inspectGameAction(1, taskLease)).toMatchObject({
      ok: true,
      reservedHorizontalTravel: 0,
    });
    await expect(
      tools.minecraft_enqueue_actions.execute({
        turnLease,
        actions: [{ kind: "move_to", x: 512, y: 64, z: 0, summary: "stale replan" }],
      }),
    ).resolves.toMatchObject({ isError: true, text: expect.stringContaining("confirmation") });
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 2,
      horizontalTravel: 0,
    });
    expect(harness.actionQueue.snapshot().items).toHaveLength(1);
  });

  it("registers reservations before a synchronous observer can cancel newly admitted work", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);
    const harness = createToolRegistryHarness();
    harness.actionQueue.subscribe(({ item }) => {
      if (item.status === "waiting") harness.actionQueue.cancelWaiting(taskLease, "replan");
    });
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    await tools.minecraft_enqueue_actions.execute({
      turnLease,
      actions: [{ kind: "move_to", x: 300, y: 64, z: 0, summary: "cancelled" }],
    });
    expect(harness.actionQueue.snapshot().items[0]?.status).toBe("cancelled");
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 1, horizontalTravel: 0 });
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(0);
  });

  it("releases reservations if trusted observation fails after the batch was charged", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      observeSnapshot: () => {
        throw new Error("observation failed");
      },
    });
    await expect(
      tools.minecraft_enqueue_actions.execute({
        turnLease,
        actions: [{ kind: "move_to", x: 300, y: 64, z: 0, summary: "test" }],
      }),
    ).resolves.toMatchObject({ isError: true });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(taskBudget.snapshot()).toMatchObject({ toolCalls: 1, horizontalTravel: 0 });
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(0);
  });

  it("reserves aggregate block and trusted travel budgets for a queued batch", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 1, maxHorizontalTravel: 5 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["move_to", "dig_block"] });
    const harness = createToolRegistryHarness();
    harness.minecraft.world.nearbyBlocks = [{ name: "stone", position: { x: 3, y: 64, z: 4 } }];
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          { kind: "move_to", x: 3, y: 64, z: 4, summary: "前往石头" },
          { kind: "dig_block", x: 3, y: 64, z: 4, blockName: "stone", summary: "挖石头" },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"queued","count":2}' });
    expect(taskBudget.snapshot()).toMatchObject({
      toolCalls: 1,
      blockChanges: 1,
      horizontalTravel: 5,
    });
  });

  it("rejects a physical budget overflow without appending a partial batch", async () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["dig_block"] });
    const harness = createToolRegistryHarness();
    harness.minecraft.world.nearbyBlocks = [
      { name: "stone", position: { x: 1, y: 64, z: 1 } },
      { name: "stone", position: { x: 2, y: 64, z: 1 } },
    ];
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          { kind: "dig_block", x: 1, y: 64, z: 1, blockName: "stone", summary: "挖一" },
          { kind: "dig_block", x: 2, y: 64, z: 1, blockName: "stone", summary: "挖二" },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(taskBudget.snapshot()).toMatchObject({
      active: false,
      stopReason: "budget_exhausted",
      toolCalls: 0,
      blockChanges: 0,
    });
  });

  it("returns a redacted queue projection and cancels only its task waiting actions", async () => {
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry(harness.dependencies);
    await tools.minecraft_enqueue_actions.execute(
      leased(harness, {
        actions: [
          { kind: "jump", summary: "password=hunter2" },
          { kind: "wait", milliseconds: 500, summary: "等待" },
        ],
      }),
    );

    const projection = await tools.minecraft_get_action_queue.execute(leased(harness));
    expect(projection.text).not.toContain("hunter2");
    expect(projection.text).not.toContain("turnLease");
    await expect(tools.minecraft_cancel_queued_actions.execute(leased(harness))).resolves.toEqual({
      text: '{"status":"cancelled","count":2}',
    });
    expect(harness.actionQueue.snapshot().items.map((item) => item.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
  });

  it("rejects an invalid queue lease before reading snapshots or changing the queue", async () => {
    const harness = createToolRegistryHarness();
    let snapshotReads = 0;
    const tools = createToolRegistry({
      ...harness.dependencies,
      latestSnapshot: () => {
        snapshotReads += 1;
        return harness.minecraft.world;
      },
    });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [{ kind: "jump", summary: "跳一下" }],
        turnLease: "x".repeat(43),
      }),
    ).resolves.toMatchObject({ isError: true });
    expect(snapshotReads).toBe(0);
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it("allows two same-failure retries, rejects the third, and resets on real changes", async () => {
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry(harness.dependencies);
    const input = leased(harness, {
      actions: [{ kind: "move_to" as const, x: 2, y: 64, z: 3, summary: "前往目标" }],
    });
    const taskLease = harness.budget.currentTaskLease(harness.turnLease);
    if (!taskLease) throw new Error("expected active task lease");
    for (const reason of [" Block   missing ", "block missing", "BLOCK MISSING"]) {
      await tools.minecraft_enqueue_actions.execute(input);
      const item = harness.actionQueue.claimNext(taskLease, 0);
      if (!item) throw new Error("expected queued action");
      harness.actionQueue.fail(item.id, taskLease, 0, reason);
    }

    await expect(tools.minecraft_enqueue_actions.execute(input)).resolves.toEqual({
      text: '{"error":"semantic action retry exhausted"}',
      isError: true,
    });
    harness.minecraft.world.health -= 1;
    await expect(tools.minecraft_enqueue_actions.execute(input)).resolves.toEqual({
      text: '{"status":"queued","count":1}',
    });
    await expect(
      tools.minecraft_enqueue_actions.execute(
        leased(harness, {
          actions: [{ kind: "move_to", x: 3, y: 64, z: 3, summary: "前往新目标" }],
        }),
      ),
    ).resolves.toEqual({ text: '{"status":"queued","count":1}' });
  });

  it("consumes before safety context or Minecraft reads and reports unavailable turn as an error", async () => {
    const harness = createToolRegistryHarness({ begun: false });
    const result = await createToolRegistry(harness.dependencies).minecraft_get_state.execute(
      leased(harness),
    );

    expect(result).toMatchObject({ isError: true });
    expect(harness.minecraft.calls).toEqual([]);
  });

  it("rejects command-like chat before it reaches Minecraft", async () => {
    const harness = createToolRegistryHarness();
    const tool = createToolRegistry(harness.dependencies).minecraft_say;

    expect(() => tool.schema.parse(leased(harness, { message: "  /op WhiteLily" }))).toThrow();
    expect(() => tool.schema.parse(leased(harness, { message: "hello\nthere" }))).toThrow();
    expect(tool.schema.parse(leased(harness, { message: "a".repeat(240) }))).toEqual(
      leased(harness, { message: "a".repeat(240) }),
    );
    expect(() => tool.schema.parse(leased(harness, { message: "a".repeat(241) }))).toThrow();
    expect(harness.minecraft.chatLog).toEqual([]);
  });

  it("keeps every schema strict and applies every bounded scalar boundary", () => {
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry(harness.dependencies);
    const strictSchemas: Array<{
      schema: { safeParse(input: unknown): { success: boolean } };
      input: Record<string, unknown>;
    }> = [
      { schema: tools.minecraft_get_state.schema, input: leased(harness) },
      {
        schema: tools.minecraft_find_block.schema,
        input: leased(harness, { blockName: "stone", maxDistance: 1 }),
      },
      {
        schema: tools.minecraft_inspect_block.schema,
        input: leased(harness, { x: 1, y: 2, z: 3 }),
      },
      {
        schema: tools.minecraft_find_blocks.schema,
        input: leased(harness, { names: ["stone"], maxDistance: 1, maxResults: 1 }),
      },
      {
        schema: tools.minecraft_get_furnace_state.schema,
        input: leased(harness, { x: 1, y: 2, z: 3 }),
      },
      { schema: tools.minecraft_say.schema, input: leased(harness, { message: "safe" }) },
      {
        schema: tools.minecraft_move_to.schema,
        input: leased(harness, { x: 1, y: 2, z: 3 }),
      },
      {
        schema: tools.minecraft_follow_owner.schema,
        input: leased(harness, { distance: 2 }),
      },
      {
        schema: tools.minecraft_look_at.schema,
        input: leased(harness, { x: 1, y: 2, z: 3 }),
      },
      { schema: tools.minecraft_jump.schema, input: leased(harness) },
      {
        schema: tools.minecraft_dig_block.schema,
        input: leased(harness, { x: 1, y: 2, z: 3, blockName: "stone" }),
      },
      {
        schema: tools.minecraft_place_block.schema,
        input: leased(harness, { x: 1, y: 2, z: 3, blockName: "stone" }),
      },
      {
        schema: tools.minecraft_craft_item.schema,
        input: leased(harness, { itemName: "stick", count: 1 }),
      },
      {
        schema: tools.minecraft_smelt_item.schema,
        input: leased(harness, { itemName: "iron_ore", count: 1 }),
      },
      {
        schema: tools.minecraft_collect_dropped.schema,
        input: leased(harness, { entityId: 1 }),
      },
      {
        schema: tools.minecraft_equip_item.schema,
        input: leased(harness, { itemName: "stick", destination: "hand" }),
      },
      {
        schema: tools.minecraft_attack_hostile.schema,
        input: leased(harness, { entityId: 1 }),
      },
      {
        schema: tools.minecraft_wait.schema,
        input: leased(harness, { milliseconds: 100 }),
      },
    ];
    for (const { schema, input } of strictSchemas) {
      expect(schema.safeParse({ ...input, unexpected: true }).success).toBe(false);
    }
    expect(() =>
      tools.minecraft_move_to.schema.parse(leased(harness, { x: Infinity, y: 64, z: 0 })),
    ).toThrow();
    expect(() =>
      tools.minecraft_dig_block.schema.parse(
        leased(harness, { x: 1, y: 2, z: 3, blockName: "Stone" }),
      ),
    ).toThrow();
    expect(() =>
      tools.minecraft_dig_block.schema.parse(
        leased(harness, { x: 1, y: 2, z: 3, blockName: "a".repeat(65) }),
      ),
    ).toThrow();
    expect(() =>
      tools.minecraft_craft_item.schema.parse(leased(harness, { itemName: "stick", count: 0 })),
    ).toThrow();
    expect(() =>
      tools.minecraft_craft_item.schema.parse(leased(harness, { itemName: "stick", count: 65 })),
    ).toThrow();
    expect(() =>
      tools.minecraft_collect_dropped.schema.parse(leased(harness, { entityId: 0 })),
    ).toThrow();
    expect(() =>
      tools.minecraft_attack_hostile.schema.parse(
        leased(harness, { entityId: Number.MAX_SAFE_INTEGER + 1 }),
      ),
    ).toThrow();
    expect(tools.minecraft_follow_owner.schema.parse(leased(harness, { distance: 2 }))).toEqual(
      leased(harness, { distance: 2 }),
    );
    expect(tools.minecraft_follow_owner.schema.parse(leased(harness, { distance: 16 }))).toEqual(
      leased(harness, { distance: 16 }),
    );
    expect(() =>
      tools.minecraft_follow_owner.schema.parse(leased(harness, { distance: 1 })),
    ).toThrow();
    expect(
      tools.minecraft_find_block.schema.parse(
        leased(harness, { blockName: "minecraft:stone", maxDistance: 64 }),
      ),
    ).toEqual(leased(harness, { blockName: "minecraft:stone", maxDistance: 64 }));
    expect(() =>
      tools.minecraft_find_block.schema.parse(
        leased(harness, { blockName: "stone", maxDistance: 65 }),
      ),
    ).toThrow();
    expect(() =>
      tools.minecraft_find_blocks.schema.parse(
        leased(harness, { tag: "lava", maxDistance: 16, maxResults: 8 }),
      ),
    ).toThrow();
    expect(() =>
      tools.minecraft_find_blocks.schema.parse(
        leased(harness, {
          names: Array.from({ length: 9 }, () => "stone"),
          maxDistance: 16,
          maxResults: 8,
        }),
      ),
    ).toThrow();
    expect(() =>
      tools.minecraft_find_blocks.schema.parse(
        leased(harness, { names: ["stone"], maxDistance: 65, maxResults: 8 }),
      ),
    ).toThrow();
    expect(() =>
      tools.minecraft_find_blocks.schema.parse(
        leased(harness, { names: ["stone"], maxDistance: 16, maxResults: 33 }),
      ),
    ).toThrow();
    expect(tools.minecraft_wait.schema.parse(leased(harness, { milliseconds: 100 }))).toEqual(
      leased(harness, { milliseconds: 100 }),
    );
    expect(tools.minecraft_wait.schema.parse(leased(harness, { milliseconds: 10_000 }))).toEqual(
      leased(harness, { milliseconds: 10_000 }),
    );
    expect(() =>
      tools.minecraft_wait.schema.parse(leased(harness, { milliseconds: 99 })),
    ).toThrow();
    expect(() =>
      tools.minecraft_equip_item.schema.parse(
        leased(harness, { itemName: "iron_helmet", destination: "belt" }),
      ),
    ).toThrow();
    expect(() =>
      tools.minecraft_say.schema.parse(leased(harness, { message: "safe", extra: true })),
    ).toThrow();
    expect(() => tools.minecraft_say.schema.parse({ message: "safe" })).toThrow();
    expect(() =>
      tools.minecraft_say.schema.parse({ message: "safe", turnLease: "short" }),
    ).toThrow();
  });

  it("returns structured errors for a failed safety context without touching Minecraft", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskBudget.begin({ maxToolCalls: 2 }));
    const dependencies = {
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => {
        throw new Error("context unavailable");
      },
    };
    const tools = createToolRegistry(dependencies);

    await expect(tools.minecraft_say.execute({ message: "safe", turnLease })).resolves.toEqual({
      text: '{"error":"context unavailable"}',
      isError: true,
    });
    await expect(
      tools.minecraft_collect_dropped.execute({ entityId: 1, turnLease }),
    ).resolves.toEqual({
      text: '{"error":"context unavailable"}',
      isError: true,
    });
    await expect(tools.minecraft_say.execute({ message: "overflow", turnLease })).resolves.toEqual({
      text: '{"error":"tool call budget exhausted"}',
      isError: true,
    });
    expect(taskBudget.snapshot()).toMatchObject({
      active: false,
      stopReason: "budget_exhausted",
      toolCalls: 2,
    });
    expect(harness.minecraft.chatLog).toEqual([]);
  });

  it("rejects a direct wait when world generation changes during safety-context acquisition", async () => {
    const harness = createToolRegistryHarness();
    const safetyContextEntered = deferred<void>();
    const releaseSafetyContext = deferred<{
      spawn: { x: number; y: number; z: number };
      owner: { x: number; y: number; z: number };
    }>();
    const tools = createToolRegistry({
      ...harness.dependencies,
      safetyContextProvider: async () => {
        safetyContextEntered.resolve(undefined);
        return releaseSafetyContext.promise;
      },
    });

    const directWait = tools.minecraft_wait.execute(leased(harness, { milliseconds: 100 }));
    await safetyContextEntered.promise;
    harness.setWorldGeneration(1);
    releaseSafetyContext.resolve({
      spawn: { x: -100, y: 64, z: -100 },
      owner: { x: 0, y: 64, z: 0 },
    });

    await expect(directWait).resolves.toEqual({
      text: '{"error":"world changed during direct action admission"}',
      isError: true,
    });
    expect(harness.budget.snapshot().totalCalls).toBe(0);
    expect(harness.executor.pendingCount()).toBe(0);
    expect(harness.minecraft.calls.filter((call) => call.method === "wait")).toEqual([]);
  });

  it("revalidates dropped-item collection admission after a world change", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "item", position: { x: 1, y: 64, z: 0 } },
    ];
    const safetyContextEntered = deferred<void>();
    const releaseSafetyContext = deferred<{
      spawn: { x: number; y: number; z: number };
      owner: { x: number; y: number; z: number };
    }>();
    const consume = vi.spyOn(harness.budget, "consume");
    const execute = vi.spyOn(harness.executor, "execute");
    const tools = createToolRegistry({
      ...harness.dependencies,
      safetyContextProvider: async () => {
        safetyContextEntered.resolve(undefined);
        return releaseSafetyContext.promise;
      },
    });

    const collection = tools.minecraft_collect_dropped.execute(leased(harness, { entityId: 7 }));
    await safetyContextEntered.promise;
    harness.setWorldGeneration(1);
    releaseSafetyContext.resolve({
      spawn: { x: -100, y: 64, z: -100 },
      owner: { x: 0, y: 64, z: 0 },
    });

    const result = await collection;
    expect.soft(result).toEqual({
      text: '{"error":"world changed during direct action admission"}',
      isError: true,
    });
    expect.soft(consume).toHaveBeenCalledTimes(0);
    expect.soft(harness.budget.snapshot().totalCalls).toBe(0);
    expect.soft(execute).toHaveBeenCalledTimes(0);
    expect.soft(harness.executor.pendingCount()).toBe(0);
    expect
      .soft(harness.minecraft.calls.filter((call) => call.method === "collectDropped"))
      .toEqual([]);
  });

  it("revalidates dropped-item collection admission before reporting a rejected context", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "item", position: { x: 1, y: 64, z: 0 } },
    ];
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["collect_dropped"] });
    const safetyContextEntered = deferred<void>();
    const releaseSafetyContext = deferred<{
      spawn: { x: number; y: number; z: number };
      owner: { x: number; y: number; z: number };
    }>();
    const consume = vi.spyOn(budget, "consume");
    const execute = vi.spyOn(harness.executor, "execute");
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => {
        safetyContextEntered.resolve(undefined);
        return releaseSafetyContext.promise;
      },
    });

    const collection = tools.minecraft_collect_dropped.execute({ entityId: 7, turnLease });
    await safetyContextEntered.promise;
    taskBudget.invalidate("owner_stop");
    releaseSafetyContext.reject(new Error("context unavailable"));

    const result = await collection;
    expect.soft(result).toEqual({
      text: '{"error":"tool turn lease is invalid"}',
      isError: true,
    });
    expect.soft(consume).toHaveBeenCalledTimes(0);
    expect.soft(budget.snapshot().totalCalls).toBe(0);
    expect.soft(taskBudget.snapshot().toolCalls).toBe(0);
    expect.soft(execute).toHaveBeenCalledTimes(0);
    expect.soft(harness.executor.pendingCount()).toBe(0);
    expect
      .soft(harness.minecraft.calls.filter((call) => call.method === "collectDropped"))
      .toEqual([]);
  });

  it("preserves unchanged dropped-item collection admission failure accounting", async () => {
    const harness = createToolRegistryHarness();
    const consume = vi.spyOn(harness.budget, "consume");
    const execute = vi.spyOn(harness.executor, "execute");
    const tools = createToolRegistry({
      ...harness.dependencies,
      safetyContextProvider: async () => {
        throw new Error("context unavailable");
      },
    });

    const result = await tools.minecraft_collect_dropped.execute(leased(harness, { entityId: 7 }));

    expect.soft(result).toEqual({
      text: '{"error":"context unavailable"}',
      isError: true,
    });
    expect.soft(consume).toHaveBeenCalledTimes(1);
    expect.soft(harness.budget.snapshot().totalCalls).toBe(1);
    expect.soft(execute).toHaveBeenCalledTimes(0);
    expect.soft(harness.executor.pendingCount()).toBe(0);
    expect
      .soft(harness.minecraft.calls.filter((call) => call.method === "collectDropped"))
      .toEqual([]);
  });

  it("prefers fresh admission denial over missing follow-owner position after a trusted snapshot", async () => {
    const harness = createToolRegistryHarness();
    const snapshotEntered = deferred<void>();
    const releaseSnapshot = deferred<WorldSnapshot>();
    let farmingPermissionDenied = false;
    harness.minecraft.snapshot = async () => {
      snapshotEntered.resolve(undefined);
      return releaseSnapshot.promise;
    };
    const tools = createToolRegistry({
      ...harness.dependencies,
      isDirectActionAllowedForFarmingPermission: () => !farmingPermissionDenied,
    });

    const followOwner = tools.minecraft_follow_owner.execute(leased(harness, { distance: 2 }));
    await snapshotEntered.promise;
    farmingPermissionDenied = true;
    releaseSnapshot.resolve(structuredClone(harness.minecraft.world));

    await expect(followOwner).resolves.toEqual({
      text: '{"error":"action is not permitted during farming permission flow"}',
      isError: true,
    });
    expect(harness.budget.snapshot()).toMatchObject({
      totalCalls: 0,
      cumulativeHorizontalTravel: 0,
    });
    expect(harness.executor.pendingCount()).toBe(0);
    expect(harness.minecraft.calls.filter((call) => call.method === "followOwner")).toEqual([]);
  });

  it("charges an unchanged-admission missing follow-owner position once", async () => {
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_follow_owner.execute(leased(harness, { distance: 2 })),
    ).resolves.toEqual({
      text: '{"error":"trusted movement distance is unavailable"}',
      isError: true,
    });
    expect(harness.budget.snapshot()).toMatchObject({
      totalCalls: 1,
      cumulativeHorizontalTravel: 0,
    });
    expect(harness.executor.pendingCount()).toBe(0);
    expect(harness.minecraft.calls.filter((call) => call.method === "followOwner")).toEqual([]);
  });

  it("rejects invalid turn leases before context, snapshot, or Minecraft side effects", async () => {
    const harness = createToolRegistryHarness();
    let contextReads = 0;
    let sharedSnapshotReads = 0;
    const tools = createToolRegistry({
      ...harness.dependencies,
      safetyContextProvider: async () => {
        contextReads += 1;
        return {
          spawn: { x: 0, y: 64, z: 0 },
          owner: { x: 0, y: 64, z: 0 },
        };
      },
      latestSnapshot: () => {
        sharedSnapshotReads += 1;
        return harness.minecraft.world;
      },
    });
    const invalidLease = harness.turnLease === "b".repeat(43) ? "c".repeat(43) : "b".repeat(43);

    await expect(
      tools.minecraft_get_state.execute({ turnLease: invalidLease }),
    ).resolves.toMatchObject({ isError: true });
    await expect(
      tools.minecraft_find_block.execute({
        blockName: "stone",
        maxDistance: 8,
        turnLease: invalidLease,
      }),
    ).resolves.toMatchObject({ isError: true });
    await expect(
      tools.minecraft_inspect_block.execute({
        x: 1,
        y: 64,
        z: 1,
        turnLease: invalidLease,
      }),
    ).resolves.toMatchObject({ isError: true });
    await expect(
      tools.minecraft_find_blocks.execute({
        names: ["stone"],
        maxDistance: 8,
        maxResults: 4,
        turnLease: invalidLease,
      }),
    ).resolves.toMatchObject({ isError: true });
    await expect(
      tools.minecraft_get_furnace_state.execute({
        x: 1,
        y: 64,
        z: 1,
        turnLease: invalidLease,
      }),
    ).resolves.toMatchObject({ isError: true });
    await expect(
      tools.minecraft_move_to.execute({ x: 1, y: 64, z: 0, turnLease: invalidLease }),
    ).resolves.toMatchObject({ isError: true });
    await expect(
      tools.minecraft_collect_dropped.execute({ entityId: 1, turnLease: invalidLease }),
    ).resolves.toMatchObject({ isError: true });

    expect(contextReads).toBe(0);
    expect(sharedSnapshotReads).toBe(0);
    expect(harness.minecraft.calls).toEqual([]);
    expect(harness.budget.snapshot().totalCalls).toBe(0);
  });

  it("fails closed when read tools are not authorized for the turn", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskBudget.begin(), { allowedActions: ["get_state"] });
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_inspect_block.execute({ x: 1, y: 64, z: 1, turnLease }),
    ).resolves.toEqual({ text: '{"error":"tool action is not allowed"}', isError: true });
    await expect(
      tools.minecraft_find_blocks.execute({
        tag: "water",
        maxDistance: 16,
        maxResults: 4,
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool action is not allowed"}', isError: true });
    await expect(
      tools.minecraft_get_furnace_state.execute({ x: 2, y: 64, z: 2, turnLease }),
    ).resolves.toEqual({ text: '{"error":"tool action is not allowed"}', isError: true });
    expect(harness.minecraft.calls).toEqual([]);
    expect(taskBudget.snapshot().toolCalls).toBe(0);
  });

  it("preserves an empty truncated local search as incomplete data without queuing actions", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.findBlocksResult = { blocks: [], truncated: true };
    const tools = createToolRegistry(harness.dependencies);

    const result = await tools.minecraft_find_blocks.execute(
      leased(harness, { names: ["furnace"], maxDistance: 16, maxResults: 1 }),
    );

    expect(result).toEqual({ text: '{"blocks":[],"truncated":true}' });
    expect(harness.budget.snapshot().totalCalls).toBe(1);
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it("carries a trusted exact block lookup into bounded furnace observation", async () => {
    const harness = createToolRegistryHarness();
    const furnacePosition = { x: 2, y: 64, z: 2 };
    harness.minecraft.world.nearbyBlocks = [];
    vi.spyOn(harness.minecraft, "findBlock").mockResolvedValue(furnacePosition);
    harness.minecraft.furnaceSnapshotResult = {
      position: furnacePosition,
      input: { name: "salmon", count: 1 },
      fuel: { name: "oak_planks", count: 1 },
      output: null,
      progress: 0,
    };
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_find_block.execute(leased(harness, { blockName: "furnace", maxDistance: 8 })),
    ).resolves.toEqual({ text: JSON.stringify({ position: furnacePosition }) });
    await expect(
      tools.minecraft_get_furnace_state.execute(leased(harness, furnacePosition)),
    ).resolves.toEqual({
      text: JSON.stringify({
        furnace: harness.minecraft.furnaceSnapshotResult,
        supportedInventoryFuel: [],
      }),
    });
  });

  it("distinguishes an empty furnace fuel slot from supported fuel in trusted inventory", async () => {
    const harness = createToolRegistryHarness();
    const furnacePosition = { x: 2, y: 64, z: 2 };
    harness.minecraft.world.nearbyBlocks = [];
    harness.minecraft.world.inventorySummary = [
      { name: "salmon", count: 1 },
      { name: "oak_planks", count: 3 },
      { name: "stick", count: 2 },
    ];
    vi.spyOn(harness.minecraft, "findBlock").mockResolvedValue(furnacePosition);
    harness.minecraft.furnaceSnapshotResult = {
      position: furnacePosition,
      input: { name: "salmon", count: 1 },
      fuel: null,
      output: null,
      progress: 0,
    };
    const tools = createToolRegistry(harness.dependencies);

    await tools.minecraft_find_block.execute(
      leased(harness, { blockName: "furnace", maxDistance: 8 }),
    );

    await expect(
      tools.minecraft_get_furnace_state.execute(leased(harness, furnacePosition)),
    ).resolves.toEqual({
      text: JSON.stringify({
        furnace: harness.minecraft.furnaceSnapshotResult,
        supportedInventoryFuel: [{ name: "oak_planks", count: 3 }],
      }),
    });
  });

  it("rejects an exact block lookup result outside its requested distance", async () => {
    const harness = createToolRegistryHarness();
    const outOfRangePosition = { x: 9, y: 64, z: 0 };
    harness.minecraft.world.nearbyBlocks = [];
    vi.spyOn(harness.minecraft, "findBlock").mockResolvedValue(outOfRangePosition);
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_find_block.execute(leased(harness, { blockName: "furnace", maxDistance: 8 })),
    ).resolves.toEqual({
      text: '{"error":"trusted block search is unavailable"}',
      isError: true,
    });
    await expect(
      tools.minecraft_get_furnace_state.execute(leased(harness, outOfRangePosition)),
    ).resolves.toEqual({ text: '{"error":"block position was not observed"}', isError: true });
    expect(harness.minecraft.calls).not.toContainEqual(
      expect.objectContaining({ method: "furnaceSnapshot" }),
    );
  });

  it("rejects an exact block lookup that resolves after the world changes", async () => {
    const harness = createToolRegistryHarness();
    const furnacePosition = { x: 2, y: 64, z: 2 };
    harness.minecraft.world.nearbyBlocks = [];
    const pendingSearch = deferred<typeof furnacePosition | null>();
    let searchCalls = 0;
    harness.minecraft.findBlock = async () => {
      searchCalls += 1;
      return pendingSearch.promise;
    };
    const tools = createToolRegistry(harness.dependencies);

    const search = tools.minecraft_find_block.execute(
      leased(harness, { blockName: "furnace", maxDistance: 8 }),
    );
    await vi.waitFor(() => expect(searchCalls).toBe(1));
    harness.setWorldGeneration(1);
    pendingSearch.resolve(furnacePosition);

    await expect(search).resolves.toEqual({
      text: '{"error":"world changed during block observation"}',
      isError: true,
    });
  });

  it("keeps bounded read tools within trusted or explicitly local coordinates", async () => {
    const harness = createToolRegistryHarness();
    const wheat = {
      name: "wheat",
      position: { x: 1, y: 64, z: 1 },
      properties: { age: 7 },
    } as const;
    const furnacePosition = { x: 2, y: 64, z: 2 };
    harness.minecraft.world.nearbyBlocks = [
      { name: "wheat", position: wheat.position },
      { name: "furnace", position: furnacePosition },
    ];
    harness.minecraft.inspectBlockResult = wheat;
    harness.minecraft.findBlocksResult = { blocks: [wheat], truncated: false };
    harness.minecraft.furnaceSnapshotResult = {
      position: furnacePosition,
      input: { name: "raw_cod", count: 1 },
      fuel: { name: "coal", count: 1 },
      output: null,
      progress: 0.25,
    };
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_inspect_block.execute(leased(harness, wheat.position)),
    ).resolves.toEqual({ text: JSON.stringify({ block: wheat }) });
    await expect(
      tools.minecraft_find_blocks.execute(
        leased(harness, { tag: "mature_wheat", maxDistance: 16, maxResults: 8 }),
      ),
    ).resolves.toEqual({ text: JSON.stringify({ blocks: [wheat], truncated: false }) });
    await expect(
      tools.minecraft_get_furnace_state.execute(leased(harness, furnacePosition)),
    ).resolves.toEqual({
      text: JSON.stringify({
        furnace: harness.minecraft.furnaceSnapshotResult,
        supportedInventoryFuel: [],
      }),
    });

    await expect(
      tools.minecraft_inspect_block.execute(leased(harness, { x: 30, y: 64, z: 30 })),
    ).resolves.toEqual({
      text: '{"error":"block position is outside local inspection range"}',
      isError: true,
    });
    await expect(
      tools.minecraft_get_furnace_state.execute(leased(harness, { x: 31, y: 64, z: 31 })),
    ).resolves.toEqual({ text: '{"error":"block position was not observed"}', isError: true });
    expect(harness.minecraft.calls).not.toContainEqual(
      expect.objectContaining({ method: "inspectBlock", args: [{ x: 30, y: 64, z: 30 }] }),
    );
    expect(harness.minecraft.calls).not.toContainEqual(
      expect.objectContaining({ method: "furnaceSnapshot", args: [{ x: 31, y: 64, z: 31 }] }),
    );
  });

  it("inspects an unobserved clearance block only within the local topology radius", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 0.5, y: 64, z: 0.5 };
    const adjacent = {
      name: "short_grass",
      position: { x: 2, y: 65, z: -2 },
      properties: {},
    } as const;
    harness.minecraft.inspectBlockResult = adjacent;
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_inspect_block.execute(leased(harness, adjacent.position)),
    ).resolves.toEqual({ text: JSON.stringify({ block: adjacent }) });
    expect(harness.minecraft.calls).toContainEqual({
      method: "inspectBlock",
      args: [adjacent.position],
    });

    const outside = { x: 9, y: 64, z: 0 };
    await expect(tools.minecraft_inspect_block.execute(leased(harness, outside))).resolves.toEqual({
      text: '{"error":"block position is outside local inspection range"}',
      isError: true,
    });
    expect(harness.minecraft.calls).not.toContainEqual({ method: "inspectBlock", args: [outside] });
  });

  it("accepts canonical string wheat age at the mature tag boundary", async () => {
    const harness = createToolRegistryHarness();
    const wheat = {
      name: "wheat",
      position: { x: 1, y: 64, z: 1 },
      properties: { age: "7" },
    } as const;
    harness.minecraft.world.nearbyBlocks = [];
    harness.minecraft.findBlocksResult = { blocks: [wheat], truncated: false };
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_find_blocks.execute(
        leased(harness, { tag: "mature_wheat", maxDistance: 16, maxResults: 8 }),
      ),
    ).resolves.toEqual({ text: JSON.stringify({ blocks: [wheat], truncated: false }) });
  });

  it("schedules canonical string immature wheat from an exact-name search", async () => {
    const harness = createToolRegistryHarness();
    const immature = {
      name: "wheat",
      position: { x: 1, y: 64, z: 1 },
      properties: { age: "6" },
    } as const;
    harness.minecraft.world.nearbyBlocks = [];
    harness.minecraft.findBlocksResult = { blocks: [immature], truncated: false };
    const onImmatureWheatObserved = vi.fn();
    const tools = createToolRegistry({
      ...harness.dependencies,
      onImmatureWheatObserved,
    });

    const result = await tools.minecraft_find_blocks.execute(
      leased(harness, { names: ["wheat"], maxDistance: 16, maxResults: 8 }),
    );

    expect(JSON.parse(result.text)).toEqual({
      blocks: [immature],
      truncated: false,
      farmObservationScheduled: true,
    });
    expect(onImmatureWheatObserved).toHaveBeenCalledOnce();
    expect(onImmatureWheatObserved).toHaveBeenCalledWith(immature.position);
  });

  it("schedules every trusted immature wheat returned by a bounded search", async () => {
    const harness = createToolRegistryHarness();
    const immature = [
      { name: "wheat", position: { x: 1, y: 64, z: 1 }, properties: { age: 2 } },
      { name: "minecraft:wheat", position: { x: 2, y: 64, z: 1 }, properties: { age: 6 } },
    ] as const;
    const mature = {
      name: "wheat",
      position: { x: 3, y: 64, z: 1 },
      properties: { age: 7 },
    } as const;
    harness.minecraft.world.nearbyBlocks = [];
    harness.minecraft.findBlocksResult = {
      blocks: [...immature, mature],
      truncated: false,
    };
    const onImmatureWheatObserved = vi.fn();
    const tools = createToolRegistry({
      ...harness.dependencies,
      onImmatureWheatObserved,
    });

    const result = await tools.minecraft_find_blocks.execute(
      leased(harness, { names: ["wheat"], maxDistance: 16, maxResults: 8 }),
    );

    expect(JSON.parse(result.text)).toEqual({
      blocks: [...immature, mature],
      truncated: false,
      farmObservationScheduled: true,
    });
    expect(onImmatureWheatObserved.mock.calls).toEqual([
      [immature[0].position],
      [immature[1].position],
    ]);
  });

  it("schedules a trusted immature wheat returned by exact inspection", async () => {
    const harness = createToolRegistryHarness();
    const immature = {
      name: "wheat",
      position: { x: 1, y: 64, z: 1 },
      properties: { age: 4 },
    } as const;
    harness.minecraft.world.nearbyBlocks = [{ name: immature.name, position: immature.position }];
    harness.minecraft.inspectBlockResult = immature;
    const onImmatureWheatObserved = vi.fn();
    const tools = createToolRegistry({
      ...harness.dependencies,
      onImmatureWheatObserved,
    });

    const result = await tools.minecraft_inspect_block.execute(leased(harness, immature.position));

    expect(JSON.parse(result.text)).toEqual({
      block: immature,
      farmObservationScheduled: true,
    });
    expect(onImmatureWheatObserved.mock.calls).toEqual([[immature.position]]);
  });

  it.each([
    ["mature wheat", { name: "wheat", properties: { age: 7 } }],
    ["mature wheat with canonical string age", { name: "wheat", properties: { age: "7" } }],
    ["fractional wheat age", { name: "wheat", properties: { age: 6.5 } }],
    ["unsafe wheat age", { name: "wheat", properties: { age: Number.MAX_SAFE_INTEGER + 1 } }],
    ["negative wheat age", { name: "wheat", properties: { age: -1 } }],
    ["out-of-range wheat age", { name: "wheat", properties: { age: 8 } }],
    ["whitespace-padded wheat age", { name: "wheat", properties: { age: " 6" } }],
    ["non-canonical wheat age", { name: "wheat", properties: { age: "06" } }],
    ["unrelated wheat age", { name: "wheat", properties: { age: "young" } }],
    ["another crop", { name: "carrots", properties: { age: 2 } }],
  ] as const)("does not schedule %s returned by a bounded search", async (_case, blockInput) => {
    const harness = createToolRegistryHarness();
    const block = {
      ...blockInput,
      position: { x: 1, y: 64, z: 1 },
    };
    harness.minecraft.world.nearbyBlocks = [];
    harness.minecraft.findBlocksResult = { blocks: [block], truncated: false };
    const onImmatureWheatObserved = vi.fn();
    const tools = createToolRegistry({
      ...harness.dependencies,
      onImmatureWheatObserved,
    });

    const result = await tools.minecraft_find_blocks.execute(
      leased(harness, { names: [block.name], maxDistance: 16, maxResults: 8 }),
    );

    expect(JSON.parse(result.text)).toEqual({ blocks: [block], truncated: false });
    expect(onImmatureWheatObserved).not.toHaveBeenCalled();
  });

  it("does not reuse an old-world block observation after the world generation changes", async () => {
    const harness = createToolRegistryHarness();
    const observed = {
      ...structuredClone(harness.minecraft.world),
      nearbyBlocks: [{ name: "furnace", position: { x: 2, y: 64, z: 2 } }],
    };
    const fresh = { ...structuredClone(harness.minecraft.world), nearbyBlocks: [] };
    let liveSnapshot = observed;
    harness.minecraft.snapshot = async () => structuredClone(liveSnapshot);
    harness.minecraft.furnaceSnapshotResult = {
      position: { x: 2, y: 64, z: 2 },
      input: null,
      fuel: null,
      output: null,
      progress: 0,
    };
    const tools = createToolRegistry({
      ...harness.dependencies,
      latestSnapshot: () => structuredClone(observed),
    });

    await expect(
      tools.minecraft_get_furnace_state.execute(leased(harness, { x: 2, y: 64, z: 2 })),
    ).resolves.toEqual({
      text: JSON.stringify({
        furnace: harness.minecraft.furnaceSnapshotResult,
        supportedInventoryFuel: [],
      }),
    });
    liveSnapshot = fresh;
    harness.setWorldGeneration(1);
    await expect(
      tools.minecraft_get_furnace_state.execute(leased(harness, { x: 2, y: 64, z: 2 })),
    ).resolves.toEqual({ text: '{"error":"block position was not observed"}', isError: true });
    expect(
      harness.minecraft.calls.filter((call) => call.method === "furnaceSnapshot"),
    ).toHaveLength(1);
  });

  it.each([
    ["invalid", () => Number.NaN, "trusted world generation is unavailable"],
    [
      "throwing",
      () => {
        throw new Error("world generation read failed");
      },
      "world generation read failed",
    ],
  ] as const)(
    "returns a bounded tool error when %s world generation cannot be captured",
    async (_case, worldGeneration, reason) => {
      const harness = createToolRegistryHarness();
      const tools = createToolRegistry({ ...harness.dependencies, worldGeneration });

      await expect(tools.minecraft_get_state.execute(leased(harness))).resolves.toEqual({
        text: JSON.stringify({ error: reason }),
        isError: true,
      });
      expect(harness.minecraft.calls).toEqual([]);
    },
  );

  it("does not reuse a same-world block observation after a new execution turn begins", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const firstTurnLease = budget.begin(taskLease, { allowedActions: ["get_state"] });
    harness.minecraft.world.nearbyBlocks = [{ name: "stone", position: { x: 3, y: 64, z: 4 } }];
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_get_state.execute({ turnLease: firstTurnLease }),
    ).resolves.toHaveProperty("text");
    budget.end();
    harness.minecraft.world.nearbyBlocks = [];
    const nextTurnLease = budget.begin(taskLease, { allowedActions: ["dig_block"] });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          {
            kind: "dig_block",
            x: 3,
            y: 64,
            z: 4,
            blockName: "stone",
            summary: "挖掉旧观察中的石头",
          },
        ],
        turnLease: nextTurnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"dig target was not observed"}', isError: true });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it("rejects a prior-turn snapshot that resolves after the next turn observes the world", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const firstTurnLease = budget.begin(taskLease, { allowedActions: ["get_state"] });
    const stalePosition = { x: 3, y: 64, z: 4 };
    const staleSnapshot = {
      ...structuredClone(harness.minecraft.world),
      nearbyBlocks: [{ name: "stone", position: stalePosition }],
    };
    harness.minecraft.world.nearbyBlocks = [];
    const pendingSnapshot = deferred<WorldSnapshot>();
    let snapshotCalls = 0;
    harness.minecraft.snapshot = async () => {
      snapshotCalls += 1;
      if (snapshotCalls === 1) return pendingSnapshot.promise;
      return structuredClone(harness.minecraft.world);
    };
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    const lateFirstTurn = tools.minecraft_get_state.execute({ turnLease: firstTurnLease });
    await vi.waitFor(() => expect(snapshotCalls).toBe(1));
    budget.end();
    const nextTurnLease = budget.begin(taskLease, {
      allowedActions: ["get_state", "dig_block"],
    });
    await expect(tools.minecraft_get_state.execute({ turnLease: nextTurnLease })).resolves.toEqual({
      text: expect.any(String),
    });

    pendingSnapshot.resolve(staleSnapshot);
    const lateFirstTurnResult = await lateFirstTurn;
    const admission = await tools.minecraft_enqueue_actions.execute({
      actions: [
        {
          kind: "dig_block",
          x: stalePosition.x,
          y: stalePosition.y,
          z: stalePosition.z,
          blockName: "stone",
          summary: "不挖旧回合才看到的石头",
        },
      ],
      turnLease: nextTurnLease,
    });

    expect.soft(lateFirstTurnResult).toEqual({
      text: '{"error":"trusted observation expired"}',
      isError: true,
    });
    expect.soft(admission).toEqual({
      text: '{"error":"dig target was not observed"}',
      isError: true,
    });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it("rejects prior-turn block search results that resolve after the next turn begins", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const firstTurnLease = budget.begin(taskLease, { allowedActions: ["find_blocks"] });
    const stalePosition = { x: 3, y: 64, z: 4 };
    harness.minecraft.world.nearbyBlocks = [];
    const pendingSearch = deferred<typeof harness.minecraft.findBlocksResult>();
    let searchCalls = 0;
    harness.minecraft.findBlocks = async () => {
      searchCalls += 1;
      return pendingSearch.promise;
    };
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    const lateFirstTurn = tools.minecraft_find_blocks.execute({
      names: ["stone"],
      maxDistance: 16,
      maxResults: 8,
      turnLease: firstTurnLease,
    });
    await vi.waitFor(() => expect(searchCalls).toBe(1));
    budget.end();
    const nextTurnLease = budget.begin(taskLease, {
      allowedActions: ["get_state", "dig_block"],
    });
    await expect(tools.minecraft_get_state.execute({ turnLease: nextTurnLease })).resolves.toEqual({
      text: expect.any(String),
    });

    pendingSearch.resolve({
      blocks: [{ name: "stone", position: stalePosition, properties: {} }],
      truncated: false,
    });
    const lateFirstTurnResult = await lateFirstTurn;
    const admission = await tools.minecraft_enqueue_actions.execute({
      actions: [
        {
          kind: "dig_block",
          x: stalePosition.x,
          y: stalePosition.y,
          z: stalePosition.z,
          blockName: "stone",
          summary: "不挖旧搜索才找到的石头",
        },
      ],
      turnLease: nextTurnLease,
    });

    expect.soft(lateFirstTurnResult).toEqual({
      text: '{"error":"trusted observation expired"}',
      isError: true,
    });
    expect.soft(admission).toEqual({
      text: '{"error":"dig target was not observed"}',
      isError: true,
    });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it("does not rotate a pending observation when a different live lease rejects a disallowed action", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const firstTurnLease = budget.begin(taskLease, { allowedActions: ["get_state"] });
    const pendingSnapshot = deferred<WorldSnapshot>();
    let snapshotCalls = 0;
    let contextReads = 0;
    harness.minecraft.snapshot = async () => {
      snapshotCalls += 1;
      return pendingSnapshot.promise;
    };
    const tools = createToolRegistry({
      ...harness.dependencies,
      budget,
      safetyContextProvider: async () => {
        contextReads += 1;
        return { owner: { x: 0, y: 64, z: 0 } };
      },
    });

    const pendingFirstTurn = tools.minecraft_get_state.execute({ turnLease: firstTurnLease });
    await vi.waitFor(() => expect(snapshotCalls).toBe(1));
    budget.end();
    const nextTurnLease = budget.begin(taskLease, { allowedActions: ["get_state"] });
    await expect(
      tools.minecraft_say.execute({ message: "not authorized", turnLease: nextTurnLease }),
    ).resolves.toEqual({ text: '{"error":"tool action is not allowed"}', isError: true });

    const snapshot = structuredClone(harness.minecraft.world);
    pendingSnapshot.resolve(snapshot);
    await expect(pendingFirstTurn).resolves.toEqual({ text: JSON.stringify(snapshot) });
    expect(contextReads).toBe(0);
    expect(budget.snapshot().totalCalls).toBe(0);
  });

  it("does not rotate a pending observation when a different live lease rejects an empty batch", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const firstTurnLease = budget.begin(taskLease, { allowedActions: ["get_state"] });
    const pendingSnapshot = deferred<WorldSnapshot>();
    let snapshotCalls = 0;
    harness.minecraft.snapshot = async () => {
      snapshotCalls += 1;
      if (snapshotCalls === 1) return pendingSnapshot.promise;
      return structuredClone(harness.minecraft.world);
    };
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    const pendingFirstTurn = tools.minecraft_get_state.execute({ turnLease: firstTurnLease });
    await vi.waitFor(() => expect(snapshotCalls).toBe(1));
    budget.end();
    const nextTurnLease = budget.begin(taskLease, { allowedActions: ["jump"] });
    const rejected = await tools.minecraft_enqueue_actions.execute({
      actions: [],
      turnLease: nextTurnLease,
    });
    expect(snapshotCalls).toBe(1);
    const snapshot = structuredClone(harness.minecraft.world);
    pendingSnapshot.resolve(snapshot);
    const firstTurnResult = await pendingFirstTurn;

    expect.soft(rejected).toEqual({
      text: '{"error":"tool action is not allowed"}',
      isError: true,
    });
    expect.soft(firstTurnResult).toEqual({ text: JSON.stringify(snapshot) });
    expect.soft(budget.snapshot().totalCalls).toBe(0);
    expect.soft(taskBudget.snapshot()).toMatchObject({ active: true, toolCalls: 1 });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it("does not rotate a pending observation when a different live lease lacks aggregate block budget", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const firstTurnLease = budget.begin(taskLease, { allowedActions: ["get_state"] });
    const pendingSnapshot = deferred<WorldSnapshot>();
    const firstPosition = { x: 3, y: 64, z: 4 };
    const secondPosition = { x: 4, y: 64, z: 4 };
    harness.minecraft.world.nearbyBlocks = [
      { name: "stone", position: firstPosition },
      { name: "stone", position: secondPosition },
    ];
    let snapshotCalls = 0;
    harness.minecraft.snapshot = async () => {
      snapshotCalls += 1;
      if (snapshotCalls === 1) return pendingSnapshot.promise;
      return structuredClone(harness.minecraft.world);
    };
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    const pendingFirstTurn = tools.minecraft_get_state.execute({ turnLease: firstTurnLease });
    await vi.waitFor(() => expect(snapshotCalls).toBe(1));
    budget.end();
    const nextTurnLease = budget.begin(taskLease, { allowedActions: ["dig_block"] });
    const rejected = await tools.minecraft_enqueue_actions.execute({
      actions: [
        {
          kind: "dig_block",
          x: firstPosition.x,
          y: firstPosition.y,
          z: firstPosition.z,
          blockName: "stone",
          summary: "预算不足时不挖第一块石头",
        },
        {
          kind: "dig_block",
          x: secondPosition.x,
          y: secondPosition.y,
          z: secondPosition.z,
          blockName: "stone",
          summary: "预算不足时不挖第二块石头",
        },
      ],
      turnLease: nextTurnLease,
    });
    expect(snapshotCalls).toBe(1);
    const snapshot = structuredClone(harness.minecraft.world);
    pendingSnapshot.resolve(snapshot);
    const firstTurnResult = await pendingFirstTurn;

    expect.soft(rejected).toEqual({
      text: '{"error":"tool call budget exhausted"}',
      isError: true,
    });
    expect.soft(firstTurnResult).toEqual({ text: JSON.stringify(snapshot) });
    expect.soft(budget.snapshot().totalCalls).toBe(0);
    expect.soft(taskBudget.snapshot()).toMatchObject({
      active: false,
      stopReason: "budget_exhausted",
      toolCalls: 1,
      blockChanges: 0,
    });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it("accumulates multiple trusted block searches within one live turn for one admission", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["find_blocks", "dig_block"] });
    const stone = { name: "stone", position: { x: 3, y: 64, z: 4 }, properties: {} };
    const dirt = { name: "dirt", position: { x: 4, y: 64, z: 4 }, properties: {} };
    harness.minecraft.world.nearbyBlocks = [];
    let searchCalls = 0;
    harness.minecraft.findBlocks = async () => {
      searchCalls += 1;
      return { blocks: [searchCalls === 1 ? stone : dirt], truncated: false };
    };
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_find_blocks.execute({
        names: ["stone"],
        maxDistance: 16,
        maxResults: 8,
        turnLease,
      }),
    ).resolves.toEqual({ text: JSON.stringify({ blocks: [stone], truncated: false }) });
    await expect(
      tools.minecraft_find_blocks.execute({
        names: ["dirt"],
        maxDistance: 16,
        maxResults: 8,
        turnLease,
      }),
    ).resolves.toEqual({ text: JSON.stringify({ blocks: [dirt], truncated: false }) });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          {
            kind: "dig_block",
            x: stone.position.x,
            y: stone.position.y,
            z: stone.position.z,
            blockName: stone.name,
            summary: "挖石头",
          },
          {
            kind: "dig_block",
            x: dirt.position.x,
            y: dirt.position.y,
            z: dirt.position.z,
            blockName: dirt.name,
            summary: "挖泥土",
          },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"queued","count":2}' });
  });

  it("admits digging snow and snow_layer once observed in the current turn", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["find_blocks", "dig_block"] });
    const snow = { name: "snow", position: { x: 3, y: 64, z: 4 }, properties: {} };
    const snowLayer = { name: "snow_layer", position: { x: 4, y: 64, z: 4 }, properties: {} };
    harness.minecraft.world.nearbyBlocks = [];
    harness.minecraft.findBlocksResult = { blocks: [snow], truncated: false };
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    // Before any observation, snow is rejected by the trusted-observation gate, not a
    // snow-specific material list.
    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          {
            kind: "dig_block",
            x: snow.position.x,
            y: snow.position.y,
            z: snow.position.z,
            blockName: "snow",
            summary: "挖未观察的雪",
          },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"dig target was not observed"}', isError: true });
    expect(harness.actionQueue.snapshot().items).toEqual([]);

    await expect(
      tools.minecraft_find_blocks.execute({
        names: ["snow"],
        maxDistance: 16,
        maxResults: 8,
        turnLease,
      }),
    ).resolves.toEqual({ text: JSON.stringify({ blocks: [snow], truncated: false }) });
    harness.minecraft.findBlocksResult = { blocks: [snowLayer], truncated: false };
    await expect(
      tools.minecraft_find_blocks.execute({
        names: ["snow_layer"],
        maxDistance: 16,
        maxResults: 8,
        turnLease,
      }),
    ).resolves.toEqual({ text: JSON.stringify({ blocks: [snowLayer], truncated: false }) });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          {
            kind: "dig_block",
            x: snow.position.x,
            y: snow.position.y,
            z: snow.position.z,
            blockName: "snow",
            summary: "挖雪",
          },
          {
            kind: "dig_block",
            x: snowLayer.position.x,
            y: snowLayer.position.y,
            z: snowLayer.position.z,
            blockName: "snow_layer",
            summary: "挖薄雪层",
          },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"queued","count":2}' });
  });

  it("keeps current observations after invalid and disallowed lease attempts", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["get_state", "dig_block"] });
    const position = { x: 3, y: 64, z: 4 };
    harness.minecraft.world.nearbyBlocks = [{ name: "stone", position }];
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(tools.minecraft_get_state.execute({ turnLease })).resolves.toEqual({
      text: expect.any(String),
    });
    harness.minecraft.world.nearbyBlocks = [];
    const invalidLease = turnLease === "x".repeat(43) ? "y".repeat(43) : "x".repeat(43);
    await expect(tools.minecraft_get_state.execute({ turnLease: invalidLease })).resolves.toEqual({
      text: '{"error":"tool turn lease is invalid"}',
      isError: true,
    });
    await expect(
      tools.minecraft_find_blocks.execute({
        names: ["stone"],
        maxDistance: 16,
        maxResults: 8,
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool action is not allowed"}', isError: true });

    await expect(
      tools.minecraft_enqueue_actions.execute({
        actions: [
          {
            kind: "dig_block",
            x: position.x,
            y: position.y,
            z: position.z,
            blockName: "stone",
            summary: "挖仍受信任的石头",
          },
        ],
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"queued","count":1}' });
  });

  it("rejects read results when the world changes while the adapter call is pending", async () => {
    const harness = createToolRegistryHarness();
    const blockPosition = { x: 1, y: 64, z: 1 };
    const furnacePosition = { x: 2, y: 64, z: 2 };
    harness.minecraft.world.nearbyBlocks = [
      { name: "wheat", position: blockPosition },
      { name: "furnace", position: furnacePosition },
    ];
    const tools = createToolRegistry(harness.dependencies);

    let resolveInspect!: (value: typeof harness.minecraft.inspectBlockResult) => void;
    harness.minecraft.inspectBlock = async () =>
      new Promise((resolve) => {
        resolveInspect = resolve;
      });
    const inspect = tools.minecraft_inspect_block.execute(leased(harness, blockPosition));
    await vi.waitFor(() => expect(resolveInspect).toBeTypeOf("function"));
    harness.setWorldGeneration(1);
    resolveInspect({ name: "wheat", position: blockPosition, properties: { age: 7 } });
    await expect(inspect).resolves.toEqual({
      text: '{"error":"world changed during block observation"}',
      isError: true,
    });

    let resolveSearch!: (value: typeof harness.minecraft.findBlocksResult) => void;
    harness.minecraft.findBlocks = async () =>
      new Promise((resolve) => {
        resolveSearch = resolve;
      });
    const search = tools.minecraft_find_blocks.execute(
      leased(harness, { names: ["wheat"], maxDistance: 16, maxResults: 8 }),
    );
    await vi.waitFor(() => expect(resolveSearch).toBeTypeOf("function"));
    harness.setWorldGeneration(2);
    resolveSearch({
      blocks: [{ name: "wheat", position: blockPosition, properties: { age: 7 } }],
      truncated: false,
    });
    await expect(search).resolves.toEqual({
      text: '{"error":"world changed during block observation"}',
      isError: true,
    });

    let resolveFurnace!: (value: typeof harness.minecraft.furnaceSnapshotResult) => void;
    harness.minecraft.furnaceSnapshot = async () =>
      new Promise((resolve) => {
        resolveFurnace = resolve;
      });
    const furnace = tools.minecraft_get_furnace_state.execute(leased(harness, furnacePosition));
    await vi.waitFor(() => expect(resolveFurnace).toBeTypeOf("function"));
    harness.setWorldGeneration(3);
    resolveFurnace({
      position: furnacePosition,
      input: null,
      fuel: null,
      output: null,
      progress: 0,
    });
    await expect(furnace).resolves.toEqual({
      text: '{"error":"world changed during block observation"}',
      isError: true,
    });
  });

  it("rejects read results with unknown or oversized output fields", async () => {
    const harness = createToolRegistryHarness();
    const position = { x: 1, y: 64, z: 1 };
    harness.minecraft.world.nearbyBlocks = [
      { name: "wheat", position },
      { name: "furnace", position: { x: 2, y: 64, z: 2 } },
    ];
    const tools = createToolRegistry(harness.dependencies);

    harness.minecraft.inspectBlockResult = {
      name: "wheat",
      position,
      properties: { age: 7 },
      secret: "must not be serialized",
    } as unknown as typeof harness.minecraft.inspectBlockResult;
    await expect(tools.minecraft_inspect_block.execute(leased(harness, position))).resolves.toEqual(
      {
        text: '{"error":"trusted block inspection is unavailable"}',
        isError: true,
      },
    );

    harness.minecraft.findBlocksResult = {
      blocks: [
        {
          name: "wheat",
          position: { ...position, secret: "hidden" },
          properties: { age: 7 },
        },
      ],
      truncated: false,
    } as unknown as typeof harness.minecraft.findBlocksResult;
    await expect(
      tools.minecraft_find_blocks.execute(
        leased(harness, { names: ["wheat"], maxDistance: 16, maxResults: 8 }),
      ),
    ).resolves.toEqual({ text: '{"error":"trusted block search is unavailable"}', isError: true });

    harness.minecraft.furnaceSnapshotResult = {
      position: { x: 2, y: 64, z: 2 },
      input: { name: "raw_cod", count: 1, secret: "hidden" },
      fuel: null,
      output: null,
      progress: 0,
    } as unknown as typeof harness.minecraft.furnaceSnapshotResult;
    await expect(
      tools.minecraft_get_furnace_state.execute(leased(harness, { x: 2, y: 64, z: 2 })),
    ).resolves.toEqual({
      text: '{"error":"trusted furnace state is unavailable"}',
      isError: true,
    });

    harness.minecraft.inspectBlockResult = {
      name: "wheat",
      position,
      properties: { note: "x".repeat(65) },
    };
    await expect(tools.minecraft_inspect_block.execute(leased(harness, position))).resolves.toEqual(
      {
        text: '{"error":"trusted block inspection is unavailable"}',
        isError: true,
      },
    );
  });

  it("binds inspected blocks and furnace state to the requested coordinate", async () => {
    const harness = createToolRegistryHarness();
    const requested = { x: 1, y: 64, z: 1 };
    harness.minecraft.world.nearbyBlocks = [
      { name: "wheat", position: requested },
      { name: "furnace", position: { x: 2, y: 64, z: 2 } },
    ];
    harness.minecraft.inspectBlockResult = {
      name: "wheat",
      position: { x: 30, y: 64, z: 30 },
      properties: { age: 7 },
    };
    harness.minecraft.furnaceSnapshotResult = {
      position: { x: 31, y: 64, z: 31 },
      input: null,
      fuel: null,
      output: null,
      progress: 0,
    };
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_inspect_block.execute(leased(harness, requested)),
    ).resolves.toEqual({
      text: '{"error":"trusted block inspection is unavailable"}',
      isError: true,
    });
    await expect(
      tools.minecraft_get_furnace_state.execute(leased(harness, { x: 2, y: 64, z: 2 })),
    ).resolves.toEqual({
      text: '{"error":"trusted furnace state is unavailable"}',
      isError: true,
    });
  });

  it("binds block search results to exact names, tags, and the requested radius", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 0, y: 64, z: 0 };
    const tools = createToolRegistry(harness.dependencies);

    harness.minecraft.findBlocksResult = {
      blocks: [{ name: "dirt", position: { x: 1, y: 64, z: 0 }, properties: {} }],
      truncated: false,
    };
    await expect(
      tools.minecraft_find_blocks.execute(
        leased(harness, { names: ["stone"], maxDistance: 16, maxResults: 8 }),
      ),
    ).resolves.toEqual({ text: '{"error":"trusted block search is unavailable"}', isError: true });

    harness.minecraft.findBlocksResult = {
      blocks: [{ name: "stone", position: { x: 17, y: 64, z: 0 }, properties: {} }],
      truncated: false,
    };
    await expect(
      tools.minecraft_find_blocks.execute(
        leased(harness, { names: ["stone"], maxDistance: 16, maxResults: 8 }),
      ),
    ).resolves.toEqual({ text: '{"error":"trusted block search is unavailable"}', isError: true });

    harness.minecraft.findBlocksResult = {
      blocks: [{ name: "wheat", position: { x: 1, y: 64, z: 0 }, properties: { age: 6 } }],
      truncated: false,
    };
    await expect(
      tools.minecraft_find_blocks.execute(
        leased(harness, { tag: "mature_wheat", maxDistance: 16, maxResults: 8 }),
      ),
    ).resolves.toEqual({ text: '{"error":"trusted block search is unavailable"}', isError: true });
  });

  it.each([
    ["a non-wheat block", { name: "carrots", properties: { age: "7" } }],
    ["an immature numeric age", { name: "wheat", properties: { age: 6 } }],
    ["an immature canonical string age", { name: "wheat", properties: { age: "6" } }],
    ["a fractional age", { name: "wheat", properties: { age: 7.5 } }],
    ["an unsafe age", { name: "wheat", properties: { age: Number.MAX_SAFE_INTEGER + 1 } }],
    ["a negative age", { name: "wheat", properties: { age: -1 } }],
    ["an out-of-range age", { name: "wheat", properties: { age: 8 } }],
    ["a whitespace-padded age", { name: "wheat", properties: { age: "7 " } }],
    ["a non-canonical decimal age", { name: "wheat", properties: { age: "07" } }],
    ["an unrelated string age", { name: "wheat", properties: { age: "mature" } }],
  ] as const)("rejects mature wheat tag verification for %s", async (_case, blockInput) => {
    const harness = createToolRegistryHarness();
    const block = {
      ...blockInput,
      position: { x: 1, y: 64, z: 0 },
    };
    harness.minecraft.world.nearbyBlocks = [];
    harness.minecraft.findBlocksResult = { blocks: [block], truncated: false };
    const tools = createToolRegistry(harness.dependencies);

    await expect(
      tools.minecraft_find_blocks.execute(
        leased(harness, { tag: "mature_wheat", maxDistance: 16, maxResults: 8 }),
      ),
    ).resolves.toEqual({ text: '{"error":"trusted block search is unavailable"}', isError: true });
  });

  it("validates the search radius from the exact bot position on both sides of a block boundary", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.botPosition = { x: 183.315, y: 63, z: 128.5 };
    const tools = createToolRegistry(harness.dependencies);
    // Inside the exact sphere but outside the floored one.
    const inside = {
      name: "farmland",
      position: { x: 188, y: 63, z: 129 },
      properties: {},
    };
    // On the floored boundary but outside the exact sphere.
    const beyondBoundary = {
      name: "farmland",
      position: { x: 178, y: 63, z: 128 },
      properties: {},
    };

    harness.minecraft.findBlocksResult = { blocks: [inside], truncated: false };
    await expect(
      tools.minecraft_find_blocks.execute(
        leased(harness, { names: ["wheat", "farmland", "dirt"], maxDistance: 5, maxResults: 8 }),
      ),
    ).resolves.toEqual({
      text: JSON.stringify({ blocks: [inside], truncated: false }),
    });

    harness.minecraft.findBlocksResult = { blocks: [beyondBoundary], truncated: false };
    await expect(
      tools.minecraft_find_blocks.execute(
        leased(harness, { names: ["wheat", "farmland", "dirt"], maxDistance: 5, maxResults: 8 }),
      ),
    ).resolves.toEqual({ text: '{"error":"trusted block search is unavailable"}', isError: true });
  });

  it("consumes classifier-derived dangerous operations through the trusted task budget", async () => {
    const harness = createToolRegistryHarness({
      safety: new SafetyEngine(new ConfirmationStore()),
    });
    const taskBudget = new TaskControllerBudget();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskBudget.begin());
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_place_block.execute({
        x: 20,
        y: 64,
        z: 0,
        blockName: "minecraft:tnt",
        turnLease,
      }),
    ).resolves.toEqual({
      text: '{"status":"denied","reason":"TNT is permanently forbidden"}',
      isError: true,
    });
    expect(taskBudget.snapshot().dangerousOperations).toBe(1);
  });

  it("fails closed before executor or Minecraft dispatch when the dangerous budget is exhausted", async () => {
    const evaluatedActions: GameAction[] = [];
    const safety: ActionSafety = {
      evaluate: (action) => {
        evaluatedActions.push(action);
        return { kind: "allow" };
      },
      evaluatePermanent: () => ({ kind: "allow" }),
    };
    const harness = createToolRegistryHarness({ safety });
    const taskBudget = new TaskControllerBudget();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskBudget.begin({ maxDangerousOperations: 0 }));
    const tools = createToolRegistry({ ...harness.dependencies, budget });

    await expect(
      tools.minecraft_place_block.execute({
        x: 20,
        y: 64,
        z: 0,
        blockName: "minecraft:tnt",
        turnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });
    expect(evaluatedActions).toEqual([]);
    expect(harness.minecraft.calls).toEqual([]);
  });

  it("charges block changes cumulatively across repair turns before executor dispatch", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    const firstTurnLease = budget.begin(taskLease);

    await expect(
      tools.minecraft_dig_block.execute({
        x: 20,
        y: 64,
        z: 0,
        blockName: "stone",
        turnLease: firstTurnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"completed"}' });
    budget.end();
    const repairTurnLease = budget.begin(taskLease);

    await expect(
      tools.minecraft_place_block.execute({
        x: 21,
        y: 64,
        z: 0,
        blockName: "stone",
        turnLease: repairTurnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });

    expect(taskBudget.snapshot().blockChanges).toBe(1);
    expect(harness.minecraft.calls).toContainEqual({
      method: "digBlock",
      args: [{ x: 20, y: 64, z: 0 }, "stone"],
    });
    expect(harness.minecraft.calls).not.toContainEqual(
      expect.objectContaining({ method: "placeBlock" }),
    );
  });

  it("charges trusted move distance at the exact task boundary and rejects overflow", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxHorizontalTravel: 5 });
    const budget = new TurnToolBudget(taskBudget);
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    const firstTurnLease = budget.begin(taskLease);

    await expect(
      tools.minecraft_move_to.execute({
        x: 3,
        y: 64,
        z: 4,
        turnLease: firstTurnLease,
      }),
    ).resolves.toEqual({ text: '{"status":"completed"}' });
    budget.end();
    harness.minecraft.world.botPosition = { x: 3, y: 64, z: 4 };
    const repairTurnLease = budget.begin(taskLease);

    await expect(
      tools.minecraft_move_to.execute({
        x: 4,
        y: 64,
        z: 4,
        turnLease: repairTurnLease,
      }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });

    expect(taskBudget.snapshot().horizontalTravel).toBe(5);
    expect(
      harness.minecraft.calls.filter((call) => call.method === "moveTo").map((call) => call.args),
    ).toEqual([[{ x: 3, y: 64, z: 4 }]]);
  });

  it("charges trusted bot-to-owner distance for follow instead of model-supplied distance", async () => {
    const harness = createToolRegistryHarness();
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxHorizontalTravel: 5 });
    const budget = new TurnToolBudget(taskBudget);
    const tools = createToolRegistry({ ...harness.dependencies, budget });
    harness.minecraft.world.ownerPosition = { x: 3, y: 64, z: 4 };
    const firstTurnLease = budget.begin(taskLease);

    await expect(
      tools.minecraft_follow_owner.execute({ distance: 2, turnLease: firstTurnLease }),
    ).resolves.toEqual({ text: '{"status":"completed"}' });
    budget.end();
    harness.minecraft.world.botPosition = { x: 3, y: 64, z: 4 };
    harness.minecraft.world.ownerPosition = { x: 4, y: 64, z: 4 };
    const repairTurnLease = budget.begin(taskLease);

    await expect(
      tools.minecraft_follow_owner.execute({ distance: 16, turnLease: repairTurnLease }),
    ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });

    expect(taskBudget.snapshot().horizontalTravel).toBe(5);
    expect(
      harness.minecraft.calls
        .filter((call) => call.method === "followOwner")
        .map((call) => call.args),
    ).toEqual([["TestOwner", 2]]);
  });

  it.each([
    [
      "move_to with a malformed bot position",
      "minecraft_move_to" as const,
      { x: 1, y: 64, z: 0 },
      (snapshot: WorldSnapshot) => {
        snapshot.botPosition.x = Number.NaN;
      },
      "moveTo",
    ],
    [
      "follow_owner without an owner position",
      "minecraft_follow_owner" as const,
      { distance: 2 },
      (snapshot: WorldSnapshot) => {
        delete snapshot.ownerPosition;
      },
      "followOwner",
    ],
  ])(
    "fails closed for %s before executor dispatch",
    async (_label, toolName, input, mutateSnapshot, primitive) => {
      const harness = createToolRegistryHarness();
      mutateSnapshot(harness.minecraft.world);
      const tool = createToolRegistry(harness.dependencies)[toolName] as {
        execute(input: Record<string, unknown>): Promise<{ text: string; isError?: boolean }>;
      };

      await expect(tool.execute(leased(harness, input))).resolves.toMatchObject({ isError: true });
      expect(harness.minecraft.calls).not.toContainEqual(
        expect.objectContaining({ method: primitive }),
      );
    },
  );

  it.each([
    {
      label: "a thrown snapshot",
      snapshot: async (): Promise<WorldSnapshot> => {
        throw new Error("snapshot unavailable");
      },
    },
    {
      label: "a null snapshot",
      snapshot: async (): Promise<WorldSnapshot> => null as unknown as WorldSnapshot,
    },
    {
      label: "a primitive snapshot",
      snapshot: async (): Promise<WorldSnapshot> => 7 as unknown as WorldSnapshot,
    },
    {
      label: "a partial snapshot",
      snapshot: async (): Promise<WorldSnapshot> =>
        ({ botPosition: { x: 0, y: 64, z: 0 } }) as WorldSnapshot,
    },
    {
      label: "a non-finite snapshot",
      snapshot: async (): Promise<WorldSnapshot> =>
        ({
          botPosition: { x: Number.NaN, y: 64, z: 0 },
          ownerPosition: { x: 0, y: 64, z: 0 },
        }) as WorldSnapshot,
    },
    {
      label: "a failed safety context",
      snapshot: undefined,
      safetyContextProvider: async (): Promise<never> => {
        throw new Error("context unavailable");
      },
    },
  ])(
    "charges each failed movement attempt exactly once for $label and exhausts the 129th",
    async ({ snapshot, safetyContextProvider }) => {
      const harness = createToolRegistryHarness();
      if (snapshot) harness.minecraft.snapshot = snapshot;
      const taskBudget = new TaskControllerBudget();
      const taskLease = taskBudget.begin();
      const budget = new TurnToolBudget(taskBudget);
      const turnLease = budget.begin(taskLease);
      const tools = createToolRegistry({
        ...harness.dependencies,
        budget,
        ...(safetyContextProvider ? { safetyContextProvider } : {}),
      });

      for (let attempt = 0; attempt < 128; attempt += 1) {
        await expect(
          tools.minecraft_move_to.execute({ x: 1, y: 64, z: 0, turnLease }),
        ).resolves.toMatchObject({ isError: true });
      }

      await expect(
        tools.minecraft_move_to.execute({ x: 1, y: 64, z: 0, turnLease }),
      ).resolves.toEqual({ text: '{"error":"tool call budget exhausted"}', isError: true });
      expect(taskBudget.snapshot()).toMatchObject({
        active: false,
        stopReason: "budget_exhausted",
        toolCalls: 128,
        horizontalTravel: 0,
      });
      expect(harness.minecraft.calls).not.toContainEqual(
        expect.objectContaining({ method: "moveTo" }),
      );
    },
  );

  it("does not touch Minecraft before begin or after end", async () => {
    const harness = createToolRegistryHarness({ begun: false });
    harness.minecraft.snapshot = async () => {
      harness.minecraft.calls.push({ method: "snapshot", args: [] });
      return harness.minecraft.world;
    };
    const tools = createToolRegistry(harness.dependencies);

    await expect(tools.minecraft_get_state.execute(leased(harness))).resolves.toMatchObject({
      isError: true,
    });
    harness.beginTurn();
    harness.budget.end();
    await expect(tools.minecraft_get_state.execute(leased(harness))).resolves.toMatchObject({
      isError: true,
    });
    expect(harness.minecraft.calls).toEqual([]);
  });

  it("feeds cumulative edits only to their matching action", async () => {
    const harness = createToolRegistryHarness();
    const tools = createToolRegistry(harness.dependencies);
    for (let call = 0; call < 33; call += 1) {
      await tools.minecraft_dig_block.execute(
        leased(harness, { x: 20, y: 64, z: 0, blockName: "stone" }),
      );
    }
    const say = await tools.minecraft_say.execute(leased(harness, { message: "still safe" }));

    expect(say).toEqual({ text: '{"status":"completed"}' });
    expect(harness.minecraft.chatLog).toEqual(["still safe"]);
  });

  it("derives travel from the trusted snapshot and adds it before safety evaluation", async () => {
    const harness = createToolRegistryHarness();
    const result = await createToolRegistry(harness.dependencies).minecraft_move_to.execute(
      leased(harness, {
        x: 300,
        y: 64,
        z: 0,
      }),
    );

    expect(result).toEqual({ text: '{"status":"completed"}' });
    expect(harness.budget.snapshot().cumulativeHorizontalTravel).toBe(300);
    expect(harness.contexts.at(-1)).toMatchObject({
      estimatedTravelDistance: 300,
      reservedHorizontalTravel: 0,
      taskLease: {
        id: expect.any(String),
        startedAt: expect.any(Number),
      },
    });
  });

  it("reads a fresh actual position for each movement segment", async () => {
    const harness = createToolRegistryHarness();
    const snapshots = [
      { ...harness.minecraft.world, botPosition: { x: 0, y: 64, z: 0 } },
      { ...harness.minecraft.world, botPosition: { x: 100, y: 64, z: 0 } },
    ];
    harness.minecraft.snapshot = async () => {
      const snapshot = snapshots.shift();
      if (!snapshot) throw new Error("unexpected snapshot");
      return snapshot;
    };
    const tools = createToolRegistry(harness.dependencies);

    await tools.minecraft_move_to.execute(leased(harness, { x: 100, y: 64, z: 0 }));
    await tools.minecraft_move_to.execute(leased(harness, { x: 200, y: 64, z: 0 }));

    expect(harness.budget.snapshot().cumulativeHorizontalTravel).toBe(200);
    expect(harness.contexts.at(-1)).toMatchObject({ estimatedTravelDistance: 200 });
  });

  it("fails closed on an extreme trusted movement without calling moveTo", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.snapshot = async () => ({
      ...harness.minecraft.world,
      botPosition: { x: -Number.MAX_VALUE, y: 64, z: 0 },
    });

    await expect(
      createToolRegistry(harness.dependencies).minecraft_move_to.execute({
        x: Number.MAX_VALUE,
        y: 64,
        z: 0,
        turnLease: harness.turnLease,
      }),
    ).resolves.toEqual({
      isError: true,
      text: '{"error":"trusted movement distance is unavailable"}',
    });
    expect(harness.budget.snapshot().cumulativeHorizontalTravel).toBe(0);
    expect(harness.minecraft.calls).not.toContainEqual(
      expect.objectContaining({ method: "moveTo" }),
    );
  });

  it("returns an error without spending travel when the fresh snapshot fails", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.snapshot = async () => {
      throw new Error("snapshot unavailable");
    };

    await expect(
      createToolRegistry(harness.dependencies).minecraft_move_to.execute(
        leased(harness, { x: 1, y: 64, z: 0 }),
      ),
    ).resolves.toEqual({ text: '{"error":"snapshot unavailable"}', isError: true });
    expect(harness.budget.snapshot().cumulativeHorizontalTravel).toBe(0);
    expect(harness.minecraft.calls).not.toContainEqual(
      expect.objectContaining({ method: "moveTo" }),
    );
  });

  it("reports a cancelled game action as an MCP tool error", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.jump = () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    };

    await expect(
      createToolRegistry(harness.dependencies).minecraft_jump.execute(leased(harness)),
    ).resolves.toEqual({
      text: '{"status":"cancelled"}',
      isError: true,
    });
  });

  it("uses get_state as the bounded source for dropped-entity authorization", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "item", position: { x: 1, y: 64, z: 0 } },
    ];
    const dependencies = { ...harness.dependencies, latestSnapshot: () => undefined };
    const tools = createToolRegistry(dependencies);

    await expect(tools.minecraft_get_state.execute(leased(harness))).resolves.toEqual({
      text: expect.any(String),
    });
    await expect(
      tools.minecraft_collect_dropped.execute(leased(harness, { entityId: 7 })),
    ).resolves.toEqual({
      text: '{"status":"completed"}',
    });
    await expect(
      tools.minecraft_collect_dropped.execute(leased(harness, { entityId: 8 })),
    ).resolves.toMatchObject({
      isError: true,
    });
    expect(harness.minecraft.calls).toContainEqual({ method: "collectDropped", args: [7] });
  });

  it("publishes defensive snapshots across registries and replaces stale entity authorization", async () => {
    const harness = createToolRegistryHarness();
    let latest: WorldSnapshot | undefined;
    const dependencies = {
      ...harness.dependencies,
      latestSnapshot: () => (latest === undefined ? undefined : structuredClone(latest)),
      observeSnapshot: (snapshot: WorldSnapshot) => {
        latest = structuredClone(snapshot);
      },
    };
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "item", position: { x: 1, y: 64, z: 0 } },
    ];

    const earlierRegistry = createToolRegistry(dependencies);
    await earlierRegistry.minecraft_get_state.execute(leased(harness));
    harness.minecraft.world.nearbyEntities[0]!.id = 99;
    await expect(
      createToolRegistry(dependencies).minecraft_collect_dropped.execute(
        leased(harness, { entityId: 7 }),
      ),
    ).resolves.toEqual({ text: '{"status":"completed"}' });

    harness.minecraft.world.nearbyEntities = [];
    await createToolRegistry(dependencies).minecraft_get_state.execute(leased(harness));
    await expect(
      earlierRegistry.minecraft_collect_dropped.execute(leased(harness, { entityId: 7 })),
    ).resolves.toMatchObject({ isError: true });
  });

  it("does not replace the last trusted shared snapshot when a newer snapshot fails", async () => {
    const harness = createToolRegistryHarness();
    let latest: WorldSnapshot | undefined;
    const dependencies = {
      ...harness.dependencies,
      latestSnapshot: () => (latest === undefined ? undefined : structuredClone(latest)),
      observeSnapshot: (snapshot: WorldSnapshot) => {
        latest = structuredClone(snapshot);
      },
    };
    harness.minecraft.world.nearbyEntities = [
      { id: 7, kind: "item", position: { x: 1, y: 64, z: 0 } },
    ];
    await createToolRegistry(dependencies).minecraft_get_state.execute(leased(harness));
    harness.minecraft.snapshot = async () => {
      throw new Error("snapshot unavailable");
    };

    await expect(
      createToolRegistry(dependencies).minecraft_get_state.execute(leased(harness)),
    ).resolves.toMatchObject({ isError: true });
    await expect(
      createToolRegistry(dependencies).minecraft_collect_dropped.execute(
        leased(harness, { entityId: 7 }),
      ),
    ).resolves.toEqual({ text: '{"status":"completed"}' });
  });

  it("defensively clones the shared snapshot at publish and read boundaries", async () => {
    const module = await import("../../src/mcp/toolRegistry.js");
    const createStore = (
      module as typeof module & {
        createTrustedSnapshotStore?: () => {
          publish(snapshot: WorldSnapshot): void;
          latest(): WorldSnapshot | undefined;
        };
      }
    ).createTrustedSnapshotStore;
    expect(createStore).toBeTypeOf("function");
    if (!createStore) throw new Error("missing trusted snapshot store");
    const store = createStore();
    const harness = createToolRegistryHarness();
    const published = structuredClone(harness.minecraft.world);
    published.nearbyEntities = [{ id: 7, kind: "item", position: { x: 1, y: 64, z: 0 } }];
    store.publish(published);
    published.nearbyEntities[0]!.id = 88;
    const first = store.latest()!;
    first.nearbyEntities![0]!.id = 99;

    expect(store.latest()?.nearbyEntities?.[0]?.id).toBe(7);
  });
});
