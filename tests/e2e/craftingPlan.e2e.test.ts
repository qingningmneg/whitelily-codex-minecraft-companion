import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCompanionHarness } from "../support/companionHarness.js";
import {
  createPickupBreadFixture,
  createServerEvidenceFixture,
} from "../support/serverEvidenceFixture.js";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { Vec3 } from "vec3";
import type { ResourceReaderBot } from "../../src/minecraft/mineflayerResourceReader.js";
import type { EvidenceCraft } from "../../src/minecraft/resourceEvidenceProtocol.js";
import type { CraftingPlanResult } from "../../src/resources/craftingPlan.js";
import { scenarioDecision, scenarioOutcome } from "../support/resourceScenarioFixtures.js";
import { MineflayerResourceReader } from "../../src/minecraft/mineflayerResourceReader.js";

const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  } finally {
    vi.useRealTimers();
  }
});

async function begin() {
  const sdk = createPickupBreadFixture(9);
  const bind = vi.spyOn(sdk.evidence.coordinator, "bindGoal");
  const decision = JSON.parse(scenarioDecision());
  decision.task.resourceGoal.count = 3;
  decision.task.allowedActions = decision.task.allowedActions.map((kind: string) =>
    kind === "get_recipe" ? "get_crafting_plan" : kind,
  );
  const h = await createCompanionHarness({
    resourceEvidence: sdk.evidence.coordinator,
    intentResponses: [JSON.stringify(decision)],
    executionResponses: [scenarioOutcome("active")],
    deferredTurns: [0, 1, 2],
  });
  const reader = new MineflayerResourceReader(
    sdk.bot,
    () => true,
    sdk.evidence.mirror,
    sdk.evidence.client,
  );
  h.minecraft.resourceReader = reader;
  h.minecraft.craftItem = async (_name, count, signal) => {
    signal.throwIfAborted();
    await sdk.craft(count);
    signal.throwIfAborted();
  };
  cleanups.push(async () => {
    await h.stop();
    reader.close();
    sdk.close();
    await h.cleanup();
  });
  await h.start();
  await h.emitOwnerText("亲自制作三块面包");
  await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
  const plan = (args = { itemName: "bread", count: 3, origin: "self_craft" }, turn = 0) =>
    h.executeRawTool("minecraft_get_crafting_plan", { turnLease: h.budgetLeases[turn], ...args });
  return { h, sdk, reader, bind, scope: bind.mock.results[0]!.value, plan };
}

describe("crafting plans through production service and SDK evidence (automated)", () => {
  it("reobserves each multi-level pickaxe step, changed materials and stop through the queue", async () => {
    const require = createRequire(import.meta.url);
    const registry = require("minecraft-data")("1.21.5");
    const Recipe = require("prismarine-recipe")("1.21.5").Recipe;
    const stock = new Map<string, number>([["dark_oak_log", 1]]);
    let takes: EvidenceCraft["takes"] = [];
    // Only remote inventory and craft events are controlled here. Planning,
    // service, queue, evidence ownership and publication use production code.
    const bot = Object.assign(new EventEmitter(), {
      _client: Object.assign(new EventEmitter(), {
        write: (_name: string, _packet: unknown) => {},
      }),
      world: new EventEmitter(),
      registry,
      game: {},
      entity: { position: new Vec3(0, 64, 0) },
      blockAt: () => null,
      recipesAll: (id: number) => Recipe.find(id, null),
    }) as unknown as ResourceReaderBot & {
      _client: EventEmitter & { write(name: string, packet: unknown): void };
    };
    const evidence = createServerEvidenceFixture(bot, {
      inventory: () => ({
        slots: Array.from({ length: 41 }, (_, index) => {
          const entry = [...stock].filter(([, count]) => count > 0)[index];
          return entry ? { name: `minecraft:${entry[0]}`, count: entry[1] } : null;
        }),
        menu: "inventory",
        grid: [null, null, null, null],
        cursor: null,
        complete: true,
      }),
      begin: () => {
        takes = [];
      },
      craft: () => ({ verified: true, takes }),
    });
    const decision = JSON.parse(scenarioDecision());
    decision.task.resourceGoal = {
      itemName: "wooden_pickaxe",
      count: 1,
      origin: "self_craft",
      maintenance: "none",
    };
    decision.task.allowedActions = [
      "get_state",
      "find_blocks",
      "move_to",
      "dig_block",
      "place_block",
      "collect_dropped",
      "craft_item",
      "get_inventory",
      "get_crafting_plan",
    ];
    const h = await createCompanionHarness({
      resourceEvidence: evidence.coordinator,
      intentResponses: [JSON.stringify(decision)],
      executionResponses: [scenarioOutcome("active")],
      deferredTurns: [0, 1],
    });
    const reader = new MineflayerResourceReader(bot, () => true, evidence.mirror, evidence.client);
    h.minecraft.resourceReader = reader;
    const dispatched: string[] = [];
    const recipes: Record<string, { output: number; inputs: Record<string, number> }> = {
      dark_oak_planks: { output: 4, inputs: { dark_oak_log: 1 } },
      stick: { output: 4, inputs: { dark_oak_planks: 2 } },
      wooden_pickaxe: { output: 1, inputs: { dark_oak_planks: 3, stick: 2 } },
    };
    h.minecraft.craftItem = async (name, count, signal) => {
      signal.throwIfAborted();
      const recipe = recipes[name]!;
      expect(recipe).toBeDefined();
      const batches = Math.ceil(count / recipe.output);
      for (const [ingredient, amount] of Object.entries(recipe.inputs)) {
        expect(stock.get(ingredient) ?? 0).toBeGreaterThanOrEqual(amount * batches);
        stock.set(ingredient, stock.get(ingredient)! - amount * batches);
      }
      bot._client.write("window_click", {});
      stock.set(name, (stock.get(name) ?? 0) + batches * recipe.output);
      takes = [
        { takeId: "1", itemName: `minecraft:${name}`, usableCount: batches * recipe.output },
      ];
      dispatched.push(name);
    };
    cleanups.push(async () => {
      await h.stop();
      reader.close();
      evidence.close();
      await h.cleanup();
    });
    await h.start();
    await h.emitOwnerText("亲自制作一把木镐");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    const plan = async () => {
      const response = await h.executeRawTool("minecraft_get_crafting_plan", {
        turnLease: h.budgetLeases[0],
        itemName: "wooden_pickaxe",
        count: 1,
        origin: "self_craft",
      });
      expect(response.isError).not.toBe(true);
      return JSON.parse(response.text) as CraftingPlanResult;
    };
    const first = await plan();
    expect(first.missing.reduce((total, item) => total + item.count, 0)).toBe(1);
    expect(h.actionQueue.snapshot().items).toEqual([]);
    stock.set("dark_oak_log", 2);
    let current = await plan();
    expect(current.missing).toEqual([]);
    stock.set("dark_oak_log", 1); // Another actor removes material after an earlier query.
    expect((await plan()).missing.reduce((total, item) => total + item.count, 0)).toBe(1);
    expect(dispatched).toEqual([]);
    stock.set("dark_oak_log", 2);
    current = await plan();
    const deadline = h.service.resourceExecutionContext()!.deadlineAt;
    for (let stepCount = 0; stepCount < 5 && current.additionalOutputRequired; stepCount++) {
      vi.setSystemTime(Date.now() + 1001);
      await h.executeRawTool("minecraft_get_state", { turnLease: h.budgetLeases[0] });
      const next = current.steps[0]!;
      expect(next).toBeDefined();
      expect(current.missing).toEqual([]);
      const enqueued = await h.executeRawTool("minecraft_enqueue_actions", {
        turnLease: h.budgetLeases[0],
        actions: [
          {
            kind: "craft_item",
            itemName: next.itemName,
            count: next.producedCount,
            summary: "执行当前满足材料的步骤",
          },
        ],
      });
      expect(enqueued.isError).not.toBe(true);
      await h.actionRunner.waitForIdle();
      current = await plan();
    }
    expect(current.additionalOutputRequired).toBe(0);
    expect(stock.get("wooden_pickaxe")).toBe(1);
    expect(dispatched.at(-1)).toBe("wooden_pickaxe");
    expect(dispatched).toContain("stick");
    expect(h.service.resourceExecutionContext()!.deadlineAt).toBe(deadline);
    const count = dispatched.length;
    h.taskController.stop("owner_stop");
    expect(
      (
        await h.executeRawTool("minecraft_enqueue_actions", {
          turnLease: h.budgetLeases[0],
          actions: [
            { kind: "craft_item", itemName: "wooden_pickaxe", count: 1, summary: "停止后的旧步骤" },
          ],
        })
      ).isError,
    ).toBe(true);
    expect(dispatched).toHaveLength(count);
  });

  it("preserves confirmed production, costs and deadline across an owner answer", async () => {
    const f = await begin();
    const task = f.h.taskController.current()!;
    const deadline = f.h.service.resourceExecutionContext()!.deadlineAt;
    await f.h.executeRawTool("minecraft_get_state", { turnLease: f.h.budgetLeases[0] });
    await f.h.executeRawTool("minecraft_enqueue_actions", {
      turnLease: f.h.budgetLeases[0],
      actions: [{ kind: "craft_item", itemName: "bread", count: 1, summary: "制作一块" }],
    });
    await f.h.actionRunner.waitForIdle();
    expect(JSON.parse((await f.plan()).text).additionalOutputRequired).toBe(2);
    const before = f.h.taskController.budgetSnapshot().toolCalls;
    expect(
      (
        await f.h.executeRawTool("minecraft_ask_owner", {
          turnLease: f.h.budgetLeases[0],
          purpose: "target_clarification",
          question: "余下两块做好后交给你吗？",
        })
      ).isError,
    ).not.toBe(true);
    f.h.codex.releaseTurnResultFor("execution", 0, scenarioOutcome("waiting_owner"));
    await f.h.untilExecutionSettled();
    f.h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "answer_question", reply: null }),
    );
    await f.h.emitOwnerText("是的");
    await vi.waitFor(() => expect(f.h.codex.turnsFor("execution")).toHaveLength(2));
    expect(JSON.parse((await f.plan(undefined, 1)).text).additionalOutputRequired).toBe(2);
    expect(f.h.taskController.current()?.id).toBe(task.id);
    expect(f.h.taskController.budgetSnapshot().toolCalls).toBeGreaterThan(before);
    expect(f.h.service.resourceExecutionContext()!.deadlineAt).toBe(deadline);
    expect(f.bind).toHaveBeenCalledTimes(1);
  });
  it("deducts only confirmed current-task production and preserves the original budget", async () => {
    const f = await begin();
    const before = f.h.service.resourceExecutionContext()!;
    expect(JSON.parse((await f.plan()).text).additionalOutputRequired).toBe(3);
    await f.h.executeRawTool("minecraft_get_state", { turnLease: f.h.budgetLeases[0] });
    await f.h.executeRawTool("minecraft_enqueue_actions", {
      turnLease: f.h.budgetLeases[0],
      actions: [{ kind: "craft_item", itemName: "bread", count: 1, summary: "制作一块" }],
    });
    await f.h.actionRunner.waitForIdle();
    expect(f.sdk.evidence.coordinator.confirmedCraftCount(f.scope, "bread")).toBe(1);
    const result = await f.plan();
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(result.text)).toMatchObject({
      status: "planned",
      additionalOutputRequired: 2,
      missing: [],
    });
    expect(f.h.service.resourceExecutionContext()!.deadlineAt).toBe(before.deadlineAt);
    expect(f.bind).toHaveBeenCalledTimes(1);
  });

  it.each([
    { itemName: "wheat", count: 3, origin: "self_craft" },
    { itemName: "bread", count: 2, origin: "self_craft" },
  ])("refuses progress from another goal $itemName/$count", async (request) => {
    const f = await begin();
    const result = await f.plan(request);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("RESOURCE_PLAN_GOAL_MISMATCH");
    expect(f.bind).toHaveBeenCalledTimes(1);
  });

  it("keeps a revoked evidence scope unknown instead of treating its zero count as fresh", async () => {
    const f = await begin();
    f.sdk.evidence.coordinator.invalidateGoal(f.scope);
    expect(f.sdk.evidence.coordinator.confirmedCraftCount(f.scope, "bread")).toBe(0);
    const result = await f.plan();
    expect(JSON.parse(result.text)).toMatchObject({
      status: "partial",
      additionalOutputRequired: null,
      reasons: ["RESOURCE_PLAN_PROGRESS_UNAVAILABLE"],
    });
    expect(f.bind).toHaveBeenCalledTimes(1);
  });

  it.each(["stop", "world", "owner", "deadline"] as const)(
    "rejects a plan when %s changes immediately after its server snapshot",
    async (boundary) => {
      const f = await begin();
      const deadline = f.h.service.resourceExecutionContext()!.deadlineAt;
      f.sdk.evidence.afterPublish("snapshot", () => {
        if (boundary === "stop") f.h.taskController.stop("owner_stop");
        else if (boundary === "world") f.h.minecraft.emit({ kind: "world_changed" });
        else if (boundary === "deadline") vi.setSystemTime(deadline);
        else
          f.h.service.ownerIdentityChanged({
            revision: 2,
            ownerUsername: "TestOwner",
            configured: true,
            presence: "online",
          });
      });
      expect((await f.plan()).isError).toBe(true);
      expect(f.sdk.held("bread")).toBe(0);
    },
  );
});
