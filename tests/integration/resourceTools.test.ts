import { describe, expect, it } from "vitest";
import { createMinecraftDynamicTools } from "../../src/codex/minecraftDynamicTools.js";
import { TurnToolBudget, type ToolActionKind } from "../../src/mcp/toolBudget.js";
import { LoadedResourceQuery } from "../../src/resources/loadedResourceQuery.js";
import type { ResourceReadPort } from "../../src/resources/resourceTypes.js";
import { loadedResourceFixture } from "../support/loadedResourceFixture.js";
import { createToolRegistryHarness } from "../support/toolRegistryHarness.js";
import type { ToolRegistryDependencies } from "../../src/mcp/toolRegistry.js";
import { startMcpServer } from "../../src/mcp/mcpServer.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { planCrafting } from "../../src/resources/craftingPlan.js";

function fixture(
  actions: readonly ToolActionKind[] = [
    "search_resources",
    "assess_resources",
    "get_inventory",
    "get_recipe",
    "get_crafting_plan",
    "inspect_block",
  ],
  observations: Pick<ToolRegistryDependencies, "observeResourceBlocks" | "craftingProgress"> = {},
) {
  const h = createToolRegistryHarness();
  const budget = new TurnToolBudget();
  const lease = budget.begin(undefined, { allowedActions: actions });
  const f = loadedResourceFixture();
  f.columns.splice(0, 1, { x: 5, z: 0, minY: 64, height: 1, identity: {} });
  f.put({ x: 80, y: 64, z: 0 });
  const query = new LoadedResourceQuery(f.source);
  let boundTurn: string | undefined;
  const reader: ResourceReadPort = {
    bindTurn: (turnLease) => {
      if (boundTurn !== turnLease) {
        boundTurn = turnLease;
        query.invalidate();
      }
    },
    assertSearchPage: (page) => query.assertSearchPage(page),
    searchResources: (input, signal) => query.searchResources(input, signal),
    inspectCandidate: (id, signal) => query.inspectCandidate(id, signal),
    assessResources: async (ids, signal) => {
      for (const id of ids) await query.inspectCandidate(id, signal);
      return [];
    },
    inventory: async () => ({
      items: [{ name: "wheat_seeds", count: 4 }],
      equipment: [],
      complete: true,
      observedAt: "2026-10-15T00:00:00.000Z",
    }),
    recipes: async () => ({ status: "unavailable", options: [], truncated: false }),
    craftingPlan: async (request, progress, signal) =>
      planCrafting(
        request,
        await reader.inventory(signal),
        {
          itemByName: () => undefined,
          itemName: () => undefined,
          recipesAll: () => [],
        },
        progress,
        signal,
      ),
    invalidate: () => query.invalidate(),
    close: () => query.close(),
  };
  h.minecraft.resourceReader = reader;
  const tools = createMinecraftDynamicTools({ ...h.dependencies, budget, ...observations });
  const call = (tool: string, args: Record<string, unknown> = {}) =>
    tools.call({
      threadId: "fixture",
      turnId: "turn",
      callId: "call",
      namespace: null,
      tool,
      arguments: { ...args, turnLease: lease } as never,
    });
  const search = {
    selector: { group: "iron_ore" },
    scope: "loaded",
    radius: null,
    maxResults: 32,
    cursor: null,
  };
  return { h, f, reader, budget, lease, tools, call, search };
}
describe("resource tools production registration", () => {
  it("publishes a bounded crafting plan and charges its original turn exactly once", async () => {
    const f = fixture();
    const result = await f.call("minecraft_get_crafting_plan", {
      itemName: "wheat_seeds",
      count: 4,
      origin: "have",
    });
    expect(result.success).toBe(true);
    expect(JSON.parse((result.contentItems[0] as { text: string }).text)).toMatchObject({
      status: "planned",
      additionalOutputRequired: 0,
      steps: [],
      missing: [],
    });
    expect(f.budget.snapshot().totalCalls).toBe(1);
    expect(f.h.minecraft.calls).toEqual([]);
    expect(
      (
        await f.call("minecraft_enqueue_actions", {
          actions: [{ kind: "craft_item", itemName: "bread", count: 1, summary: "not authorized" }],
        })
      ).success,
    ).toBe(false);
  });

  it("rejects model progress injection, missing capability and stale turn leases", async () => {
    const f = fixture();
    const args = { itemName: "bread", count: 1, origin: "self_craft" };
    expect(
      (await f.call("minecraft_get_crafting_plan", { ...args, confirmedCraftCount: 1 })).success,
    ).toBe(false);
    expect(f.budget.snapshot().totalCalls).toBe(0);
    const narrow = fixture(["get_recipe"]);
    expect((await narrow.call("minecraft_get_crafting_plan", args)).success).toBe(false);
    f.budget.end();
    expect((await f.call("minecraft_get_crafting_plan", args)).success).toBe(false);
  });

  it.each(["world", "turn", "progress"] as const)(
    "rejects a plan invalidated after the last reader await by %s",
    async (boundary) => {
      let confirmedCraftCount = 0;
      const f = fixture(undefined, { craftingProgress: () => ({ confirmedCraftCount }) });
      const original = f.reader.craftingPlan;
      f.reader.craftingPlan = async (...args) => {
        const result = await original(...args);
        queueMicrotask(() => {
          if (boundary === "world") f.h.setWorldGeneration(1);
          else if (boundary === "turn") f.budget.end();
          else confirmedCraftCount++;
        });
        return result;
      };
      expect(
        (
          await f.call("minecraft_get_crafting_plan", {
            itemName: "bread",
            count: 1,
            origin: "self_craft",
          })
        ).success,
      ).toBe(false);
      expect(f.h.minecraft.calls).toEqual([]);
    },
  );

  it("cancels a pending crafting read when the owning turn ends", async () => {
    const f = fixture();
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.reader.craftingPlan = async (_request, _progress, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        entered();
      });
    const pending = f.call("minecraft_get_crafting_plan", {
      itemName: "bread",
      count: 1,
      origin: "have",
    });
    await started;
    f.budget.end();
    expect((await pending).success).toBe(false);
    expect(f.h.minecraft.calls).toEqual([]);
  });

  it("keeps unavailable internal progress partial and never invents confirmed production", async () => {
    const f = fixture();
    const result = await f.call("minecraft_get_crafting_plan", {
      itemName: "bread",
      count: 1,
      origin: "self_craft",
    });
    expect(result.success).toBe(true);
    expect(JSON.parse((result.contentItems[0] as { text: string }).text)).toMatchObject({
      status: "partial",
      additionalOutputRequired: null,
      reasons: ["RESOURCE_PLAN_PROGRESS_UNAVAILABLE"],
    });
  });
  it("publishes the block-only and optional-paging contract on the actual dynamic tool", () => {
    const f = fixture();
    const search = f.tools.specs.find((spec) => spec.name === "minecraft_search_resources");
    expect(search?.description).toContain("block resources only, not entities");
    expect(search?.description).toContain("get_state for currently tracked cod/salmon");
    expect(search?.description).toContain("nextCursor is optional continuation");
    expect(search!.description.length).toBeLessThanOrEqual(4096);
    const state = f.tools.specs.find((spec) => spec.name === "minecraft_get_state");
    expect(state?.description).toContain("currently tracked entities");
  });

  it("sends current loaded candidates and exact inspections to maintenance with their original observation time", async () => {
    const received: Array<{
      blocks: readonly { name: string }[];
      observedAt: number;
      worldGeneration: number;
    }> = [];
    const f = fixture(undefined, {
      observeResourceBlocks: async (input) => {
        received.push(input);
      },
    });
    const before = Date.now();
    expect((await f.call("minecraft_search_resources", f.search)).success).toBe(true);
    expect(received[0]).toMatchObject({
      blocks: [{ name: "iron_ore", position: { x: 80, y: 64, z: 0 } }],
      worldGeneration: 0,
    });
    expect(received[0]!.observedAt).toBeGreaterThanOrEqual(before);
    f.h.minecraft.inspectBlockResult = {
      name: "wheat",
      position: { x: 80, y: 64, z: 0 },
      properties: { age: "0" },
    };
    expect((await f.call("minecraft_inspect_block", { x: 80, y: 64, z: 0 })).success).toBe(true);
    expect(received[1]).toMatchObject({
      blocks: [{ name: "wheat", properties: { age: "0" } }],
      worldGeneration: 0,
    });
    expect(
      f.h.minecraft.calls.filter((call) => ["digBlock", "plantCrop"].includes(call.method)),
    ).toEqual([]);
  });
  it("revalidates a loaded query after asynchronous maintenance observation before registering targets", async () => {
    let entered!: () => void;
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = fixture(undefined, {
      observeResourceBlocks: async () => {
        entered();
        await gate;
      },
    });
    const pending = f.call("minecraft_search_resources", f.search);
    await reached;
    f.h.setWorldGeneration(1);
    release();
    expect((await pending).success).toBe(false);
    expect((await f.call("minecraft_inspect_block", { x: 80, y: 64, z: 0 })).success).toBe(false);
  });
  it("keeps page cursors and observed targets across actual stateless MCP requests", async () => {
    const f = fixture();
    f.f.columns[0]!.height = 384;
    const server = await startMcpServer({
      host: "127.0.0.1",
      port: 0,
      dependencies: { ...f.h.dependencies, budget: f.budget },
    });
    const client = new Client({ name: "resource-fixture", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL(server.url));
    try {
      // @ts-expect-error upstream exactOptionalPropertyTypes transport mismatch
      await client.connect(transport);
      const first = await client.callTool({
        name: "minecraft_search_resources",
        arguments: { ...f.search, turnLease: f.lease },
      });
      expect(first.isError).toBe(false);
      const page = JSON.parse((first.content as { text: string }[])[0]!.text);
      expect(page.nextCursor).toBeTypeOf("string");
      const second = await client.callTool({
        name: "minecraft_search_resources",
        arguments: { ...f.search, cursor: page.nextCursor, turnLease: f.lease },
      });
      expect(second.isError).toBe(false);
      expect(JSON.parse((second.content as { text: string }[])[0]!.text).status).toBe("ready");
      f.h.minecraft.inspectBlockResult = {
        name: "iron_ore",
        position: { x: 80, y: 64, z: 0 },
        properties: {},
      };
      expect(
        await client.callTool({
          name: "minecraft_inspect_block",
          arguments: { x: 80, y: 64, z: 0, turnLease: f.lease },
        }),
      ).toMatchObject({ isError: false });
    } finally {
      await client.close();
      await transport.close();
      await server.stop();
    }
  });
  it("rechecks page freshness after the final async read boundary before publishing", async () => {
    const f = fixture();
    const original = f.reader.inspectCandidate;
    f.reader.inspectCandidate = async (id, signal) => {
      const result = await original(id, signal);
      queueMicrotask(() => queueMicrotask(() => f.reader.invalidate()));
      return result;
    };
    expect((await f.call("minecraft_search_resources", f.search)).success).toBe(false);
    expect((await f.call("minecraft_inspect_block", { x: 80, y: 64, z: 0 })).success).toBe(false);
  });
  it("rejects a completed empty search invalidated before registration", async () => {
    const f = fixture();
    f.f.blocks.clear();
    const original = f.reader.searchResources;
    f.reader.searchResources = async (input, signal) => {
      const page = await original(input, signal);
      f.reader.invalidate();
      return page;
    };
    expect((await f.call("minecraft_search_resources", f.search)).success).toBe(false);
  });
  it("rejects assessment rows that do not correspond to requested references", async () => {
    const f = fixture();
    f.reader.assessResources = async () => [
      {
        candidateId: "different",
        reachability: "unknown",
        reasonCode: "PATH_BOUND",
        estimatedHorizontalTravel: null,
        additionalBlockChanges: null,
        requiredTool: null,
        dangers: [],
        hazardsKnown: "unknown",
      },
    ];
    expect(
      (await f.call("minecraft_assess_resources", { candidateIds: ["requested"] })).success,
    ).toBe(false);
  });
  it("reports only trusted mature searches, not an unfinished empty page", async () => {
    const f = fixture();
    let matureSearches = 0;
    const tools = createMinecraftDynamicTools({
      ...f.h.dependencies,
      budget: f.budget,
      onMatureWheatSearch: () => {
        matureSearches++;
      },
    });
    const call = () =>
      tools.call({
        threadId: "fixture",
        turnId: "turn",
        callId: "call",
        namespace: null,
        tool: "minecraft_search_resources",
        arguments: {
          ...f.search,
          selector: { group: "mature_wheat" },
          turnLease: f.lease,
        } as never,
      });
    f.f.columns[0]!.height = 384;
    expect((await call()).success).toBe(true);
    expect(matureSearches).toBe(0);
    f.reader.invalidate();
    f.f.columns[0]!.height = 1;
    f.f.put({ x: 80, y: 64, z: 0 }, "wheat", { age: 7 });
    expect((await call()).success).toBe(true);
    expect(matureSearches).toBe(1);
  });
  it("exposes separately authorized resources without expanding old find_blocks", async () => {
    const f = fixture(["find_blocks"]);
    expect((await f.call("minecraft_search_resources", f.search)).success).toBe(false);
    expect(f.f.reads()).toBe(0);
    const authorized = fixture();
    expect((await authorized.call("minecraft_search_resources", authorized.search)).success).toBe(
      true,
    );
    expect(authorized.h.minecraft.calls).toEqual([]);
    expect(
      authorized.tools.specs.every(
        (spec) => spec.type === "function" && spec.description.length <= 4096,
      ),
    ).toBe(true);
  });
  it("counts every accepted readonly call once without echoing the lease", async () => {
    const f = fixture();
    for (const [tool, args] of [
      ["minecraft_search_resources", f.search],
      ["minecraft_get_inventory", {}],
      ["minecraft_get_recipe", { itemName: "bread", requestedOutput: 2 }],
    ] as const) {
      const before = f.budget.snapshot().totalCalls;
      const result = await f.call(tool, args);
      expect(result.success).toBe(true);
      expect(f.budget.snapshot().totalCalls - before).toBe(1);
      expect(JSON.stringify(result)).not.toContain(f.lease);
    }
  });
  it("rejects extra fields and fabricated candidate references", async () => {
    const f = fixture();
    expect(
      (await f.call("minecraft_search_resources", { ...f.search, command: "unsafe" })).success,
    ).toBe(false);
    expect(f.budget.snapshot().totalCalls).toBe(0);
    expect(
      (await f.call("minecraft_assess_resources", { candidateIds: ["invented"] })).success,
    ).toBe(false);
  });
  it("registers search targets in the existing trusted observed-block boundary", async () => {
    const f = fixture();
    expect((await f.call("minecraft_search_resources", f.search)).success).toBe(true);
    f.h.minecraft.inspectBlockResult = {
      name: "iron_ore",
      position: { x: 80, y: 64, z: 0 },
      properties: {},
    };
    expect((await f.call("minecraft_inspect_block", { x: 80, y: 64, z: 0 })).success).toBe(true);
  });
  it("does not register a result returned after a world change", async () => {
    const f = fixture();
    const original = f.reader.searchResources;
    let release!: () => void;
    f.reader.searchResources = async (input, signal) => {
      const page = await original(input, signal);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return page;
    };
    const pending = f.call("minecraft_search_resources", f.search);
    for (let step = 0; step < 20 && !release; step++) await Promise.resolve();
    expect(release).toBeTypeOf("function");
    f.h.setWorldGeneration(1);
    release();
    expect((await pending).success).toBe(false);
    expect((await f.call("minecraft_inspect_block", { x: 80, y: 64, z: 0 })).success).toBe(false);
  });
  it("cancels a pending readonly scan when its tool turn ends", async () => {
    const f = fixture();
    let signal: AbortSignal | undefined;
    f.reader.searchResources = async (_input, captured) => {
      signal = captured;
      await new Promise<void>((_resolve, reject) =>
        captured.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }),
      );
      throw new Error("unreachable");
    };
    const pending = f.call("minecraft_search_resources", f.search);
    for (let step = 0; step < 20 && !signal; step++) await Promise.resolve();
    expect(signal).toBeDefined();
    f.budget.end();
    expect(signal!.aborted).toBe(true);
    expect((await pending).success).toBe(false);
  });
});
