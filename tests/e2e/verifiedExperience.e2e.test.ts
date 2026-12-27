import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VerifiedExperienceStore,
  type VerifiedExperienceInput,
} from "../../src/memory/verifiedExperienceStore.js";
import { MineflayerResourceReader } from "../../src/minecraft/mineflayerResourceReader.js";
import { createCompanionHarness } from "../support/companionHarness.js";
import { createPickupBreadFixture } from "../support/serverEvidenceFixture.js";
import {
  createResourceScenario,
  scenarioDecision,
  scenarioOutcome,
} from "../support/resourceScenarioFixtures.js";

const cleanups: (() => Promise<void>)[] = [];
const goal = { itemName: "bread", count: 1, origin: "self_craft", maintenance: "none" } as const;
const query = { goal, gameVersion: "1.21.5", skillVersion: 1 };
const seedInput = (): VerifiedExperienceInput => ({
  taskId: "automated-earlier-task",
  resourceGoal: goal,
  gameVersion: "1.21.5",
  skillVersion: 1,
  verification: {
    status: "completed",
    itemGoalMet: true,
    maintenanceGoalMet: true,
    reasonCodes: [],
  },
  resultChain: { taskId: "automated-earlier-task", complete: true, completedActionCount: 1 },
  steps: [{ kind: "craft_item", itemName: "bread", count: 1 }],
});
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    vi.useRealTimers();
  }
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "whitelily-experience-service-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "verified.json");
  return { path, store: new VerifiedExperienceStore(path) };
}
async function begin(
  store: VerifiedExperienceStore,
  options: {
    origin?: "have" | "self_craft";
    gifted?: number;
    version?: string;
    denyCraft?: boolean;
    logger?: NonNullable<Parameters<typeof createCompanionHarness>[0]>["logger"];
  } = {},
) {
  const sdk = createPickupBreadFixture(9, options.gifted ?? 0);
  const decision = JSON.parse(scenarioDecision());
  decision.task.resourceGoal = { ...goal, origin: options.origin ?? "self_craft" };
  decision.task.allowedActions = decision.task.allowedActions
    .map((kind: string) => (kind === "get_recipe" ? "get_crafting_plan" : kind))
    .filter((kind: string) => !options.denyCraft || kind !== "craft_item");
  const h = await createCompanionHarness({
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    verifiedExperiences: store,
    verifiedGameVersion: () => options.version ?? "1.21.5",
    resourceEvidence: sdk.evidence.coordinator,
    resourceMaintenance: {
      view: async () => ({
        status: "ready",
        outstandingPlots: 0,
        restoredPlots: 0,
        needsInspection: 0,
        reasonCodes: [],
      }),
      invalidateActiveActions: () => {},
    },
    intentResponses: [JSON.stringify(decision)],
    executionResponses: [scenarioOutcome("completed")],
    deferredTurns: [0],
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
  await h.emitOwnerText("亲自制作一块面包");
  await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
  const craft = async () => {
    await h.executeRawTool("minecraft_get_state", { turnLease: h.budgetLeases[0] });
    const result = await h.executeRawTool("minecraft_enqueue_actions", {
      turnLease: h.budgetLeases[0],
      actions: [{ kind: "craft_item", itemName: "bread", count: 1, summary: "制作当前材料目标" }],
    });
    await h.actionRunner.waitForIdle();
    return result;
  };
  const finish = async () => {
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
  };
  return { h, sdk, reader, craft, finish };
}

describe("verified experience through production service (automated, controlled remote evidence)", () => {
  it("stores an actual completed craft chain and reads it in a new service without replay", async () => {
    const { store, path } = await fixture();
    const f = await begin(store);
    expect((await f.craft()).isError).not.toBe(true);
    await f.finish();
    await vi.waitFor(async () => expect(await store.query(query)).toHaveLength(1));
    expect(f.h.taskTerminalReasons).toEqual(["completed"]);
    const record = (await store.query(query))[0]!;
    expect(record.steps).toEqual([{ kind: "craft_item", itemName: "bread", count: 1 }]);
    await f.h.stop();
    const next = await begin(new VerifiedExperienceStore(path));
    expect(next.h.codex.turnsFor("execution")[0]!.text).toContain(record.id);
    expect(next.h.actionQueue.snapshot().items).toEqual([]);
    expect(next.h.minecraft.calls.filter((call) => call.method === "craftItem")).toEqual([]);
    const persisted = await readFile(path, "utf8");
    expect(persisted).not.toMatch(/turnLease|position|queue|wheat_farming/);
  });

  it("rejects model claims and pre-existing holdings without a related completed method", async () => {
    const { store } = await fixture();
    const f = await begin(store, { origin: "have", gifted: 1 });
    await f.finish();
    expect(f.h.taskTerminalReasons).toEqual(["completed"]);
    expect(await store.query({ ...query, goal: { ...goal, origin: "have" } })).toEqual([]);
    const next = await begin(store, { gifted: 1 });
    await next.finish();
    expect(next.h.taskTerminalReasons).toEqual(["failed"]);
    expect(await store.query(query)).toEqual([]);
  });

  it.each(["owner_stop", "world_changed"] as const)(
    "does not store a successful action after %s",
    async (reason) => {
      const { store } = await fixture();
      const f = await begin(store);
      await f.craft();
      if (reason === "world_changed") f.h.minecraft.emit({ kind: "world_changed" });
      else f.h.taskController.stop(reason);
      await f.finish();
      expect(await store.query(query)).toEqual([]);
    },
  );

  it("projects a reference while missing craft permission still prevents admission", async () => {
    const { store } = await fixture();
    const haveQuery = { ...query, goal: { ...goal, origin: "have" as const } };
    await store.commitVerified({ ...seedInput(), resourceGoal: haveQuery.goal });
    const record = (await store.query(haveQuery))[0]!;
    const f = await begin(store, { denyCraft: true, origin: "have" });
    expect(f.h.codex.turnsFor("execution")[0]!.text.includes(record.id)).toBe(true);
    expect((await f.craft()).isError).toBe(true);
    expect(f.h.actionQueue.snapshot().items).toEqual([]);
    expect((await store.query(haveQuery))[0]!.successCount).toBe(1);
  });

  it("isolates corrupt experience reads and failed writes from ordinary memories and completion", async () => {
    const { path, store } = await fixture();
    await writeFile(path, "broken", "utf8");
    const f = await begin(store);
    expect(f.h.codex.turnsFor("execution")[0]!.text.includes("VERIFIED_EXPERIENCES")).toBe(true);
    expect((await f.craft()).isError).not.toBe(true);
    await f.finish();
    expect(f.h.taskTerminalReasons).toEqual(["completed"]);
    await vi.waitFor(() =>
      expect(
        f.h.diagnostics.some((entry) => entry.event === "verified_experience_write_failed"),
      ).toBe(true),
    );
    expect(await readFile(path, "utf8")).toBe("broken");
  });

  it("counts one matched method success and filters an incompatible game version", async () => {
    const { store } = await fixture();
    await store.commitVerified(seedInput());
    const original = (await store.query(query))[0]!;
    const f = await begin(store);
    await f.craft();
    await f.finish();
    await vi.waitFor(async () =>
      expect(
        (await store.query(query)).find((record) => record.id === original.id)?.successCount,
      ).toBe(2),
    );
    const next = await begin(store, { version: "1.21.6" });
    expect(next.h.codex.turnsFor("execution")[0]!.text).not.toContain(original.id);
  });

  it("does not learn from an SDK success plus existing holdings without attributed output", async () => {
    const { store } = await fixture();
    const f = await begin(store, { origin: "have", gifted: 1 });
    f.h.minecraft.craftItem = async () => {};
    // Model a legacy SDK-only success at the port boundary. The real coordinator
    // already rejects a missing receipt with RESOURCE_CRAFT_OUTPUT_SHORT.
    vi.spyOn(f.sdk.evidence.coordinator, "runAction").mockImplementation(
      async (_action, _authority, signal, dispatch) => dispatch(signal),
    );
    expect((await f.craft()).isError).not.toBe(true);
    await f.finish();
    await f.h.stop();
    expect(f.h.taskTerminalReasons).toEqual(["completed"]);
    expect(await store.query({ ...query, goal: { ...goal, origin: "have" } })).toEqual([]);
  });

  it.each(["sync", "async"] as const)(
    "isolates %s diagnostic failure when experience storage is also unavailable",
    async (mode) => {
      const { path, store } = await fixture();
      await writeFile(path, "broken", "utf8");
      const logger = {
        error: () => {
          if (mode === "sync") throw new Error("injected diagnostic failure");
          return Promise.reject(new Error("injected diagnostic failure"));
        },
      };
      const f = await begin(store, { logger });
      expect((await f.craft()).isError).not.toBe(true);
      await f.finish();
      await f.h.stop();
      expect(f.h.taskTerminalReasons).toEqual(["completed"]);
    },
  );

  it.each([
    ["no craftable recipe for bread", 1],
    ["RESOURCE_EVIDENCE_UNAVAILABLE", 0],
  ] as const)(
    "classifies %s without treating every action failure as a bad method",
    async (message, failureCount) => {
      const { store, path } = await fixture();
      await store.commitVerified(seedInput());
      const f = await begin(store);
      f.h.minecraft.craftItem = async () => {
        throw new Error(message);
      };
      await f.craft();
      f.h.taskController.stop("failed");
      await f.finish();
      await f.h.stop();
      expect((await store.query(query))[0]).toMatchObject({ successCount: 1, failureCount });
      const document = JSON.parse(await readFile(path, "utf8"));
      expect(document.value.records[0].uses).toHaveLength(1);
      expect(f.h.actionQueue.snapshot().items[0]?.status).toBe("failed");
    },
  );

  it("does not call a cancelled queued remainder a complete method", async () => {
    const { store } = await fixture();
    const f = await begin(store);
    await f.craft();
    const task = f.h.taskController.current()!;
    f.h.actionRunner.suspend(task.lease, "automated pending remainder");
    f.h.actionQueue.enqueue({
      taskLease: task.lease,
      worldGeneration: f.h.service.queueExecutionContext()!.worldGeneration,
      action: { kind: "craft_item", itemName: "bread", count: 1 },
      summary: "pending fixture step",
      trustedObservationKey: "fixture-observation",
    });
    await f.finish();
    await f.h.stop();
    expect(f.h.taskTerminalReasons).toEqual(["completed"]);
    expect(f.h.actionQueue.snapshot().items.map((item) => item.status)).toEqual([
      "completed",
      "cancelled",
    ]);
    expect(await store.query(query)).toEqual([]);
  });

  it("invalidates a previously verified method when another action overflows its trace", async () => {
    const { store } = await fixture();
    const f = await begin(store);
    const task = f.h.taskController.current()!;
    const context = {
      owner: { x: 0, y: 64, z: 0 },
      taskLease: task.lease,
      worldGeneration: f.h.service.queueExecutionContext()!.worldGeneration,
    };
    for (let index = 0; index < 127; index++)
      expect(await f.h.executor.execute({ kind: "jump" }, context)).toEqual({
        status: "completed",
      });
    await f.craft();
    const say = f.h.minecraft.say.bind(f.h.minecraft);
    let injected = false;
    f.h.minecraft.say = async (message) => {
      if (!injected) {
        injected = true;
        expect(await f.h.executor.execute({ kind: "jump" }, context)).toEqual({
          status: "completed",
        });
      }
      await say(message);
    };
    await f.finish();
    await f.h.stop();
    expect(injected).toBe(true);
    expect(await store.query(query)).toEqual([]);
  });

  it("updates only one of overlapping methods and keeps owner stop neutral", async () => {
    const { store, path } = await fixture();
    await store.commitVerified(seedInput());
    await store.commitVerified({
      ...seedInput(),
      taskId: "second-fixture",
      resultChain: { taskId: "second-fixture", complete: true, completedActionCount: 1 },
    });
    const f = await begin(store);
    await f.craft();
    f.h.taskController.stop("owner_stop");
    await f.finish();
    await f.h.stop();
    expect(
      (await store.query(query)).map((record) => [record.successCount, record.failureCount]),
    ).toEqual([
      [1, 0],
      [1, 0],
    ]);
    const document = JSON.parse(await readFile(path, "utf8"));
    expect(
      document.value.records.reduce(
        (sum: number, record: { uses: unknown[] }) => sum + record.uses.length,
        0,
      ),
    ).toBe(1);
  });

  it("replans from changed server inventory even when a matching method was retrieved", async () => {
    const { store } = await fixture();
    await store.commitVerified(seedInput());
    const f = await begin(store);
    const plan = async () => {
      const result = await f.h.executeRawTool("minecraft_get_crafting_plan", {
        turnLease: f.h.budgetLeases[0],
        itemName: "bread",
        count: 1,
        origin: "self_craft",
      });
      expect(result.isError).not.toBe(true);
      return JSON.parse(result.text);
    };
    expect((await plan()).missing).toEqual([]);
    f.sdk.setWheatCount(0); // Controlled remote inventory update from another actor.
    expect((await plan()).missing).toEqual([{ name: "wheat", count: 3 }]);
    expect(f.h.actionQueue.snapshot().items).toEqual([]);
    await f.finish();
    expect(f.h.taskTerminalReasons).toEqual(["failed"]);
    expect((await store.query(query))[0]!.successCount).toBe(1);
  });

  it("keeps a missing workstation visible after method retrieval and ends without replaying steps", async () => {
    const { store } = await fixture();
    await store.commitVerified(seedInput());
    const f = await begin(store);
    const plan = await f.h.executeRawTool("minecraft_get_crafting_plan", {
      turnLease: f.h.budgetLeases[0],
      itemName: "bread",
      count: 1,
      origin: "self_craft",
    });
    expect(JSON.parse(plan.text).steps[0].requiresTable).toBe(true);
    f.h.minecraft.findBlocksResult = { blocks: [], truncated: false };
    const tables = await f.h.executeRawTool("minecraft_find_blocks", {
      turnLease: f.h.budgetLeases[0],
      names: ["crafting_table"],
      maxDistance: 4,
      maxResults: 4,
    });
    expect(tables.isError).not.toBe(true);
    expect(JSON.parse(tables.text).blocks).toEqual([]);
    f.h.codex.releaseTurnResultFor("execution", 0, scenarioOutcome("stopped"));
    await f.h.untilExecutionSettled();
    expect(f.h.taskTerminalReasons).toEqual(["failed"]);
    expect(f.h.actionQueue.snapshot().items).toEqual([]);
    expect((await store.query(query))[0]!.successCount).toBe(1);
  });

  it("honors actual owner revocation after retrieving a planting method", async () => {
    const { store } = await fixture();
    const input = seedInput();
    input.resourceGoal = { ...goal, maintenance: "restore_crop" };
    input.steps = [{ kind: "plant_crop" }, { kind: "craft_item", itemName: "bread", count: 1 }];
    input.resultChain.completedActionCount = 2;
    await store.commitVerified(input);
    const record = (await store.query({ ...query, goal: input.resourceGoal }))[0]!;
    const f = await createResourceScenario({
      verifiedExperiences: store,
      verifiedGameVersion: () => "1.21.5",
      deferredTurns: [0],
    });
    cleanups.push(async () => {
      await f.h.stop();
      await f.cleanup();
    });
    await f.h.start();
    await f.h.emitOwnerText("亲自制作一块面包并补种");
    await vi.waitFor(() => expect(f.h.codex.turnsFor("execution")).toHaveLength(1));
    expect(f.h.codex.turnsFor("execution")[0]!.text.includes(record.id)).toBe(true);
    f.h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "revoke_farming_permission", reply: "已撤销" }),
    );
    await f.h.emitOwnerText("撤销种植许可");
    await vi.waitFor(() => expect(f.h.currentFarmingPreferenceStatus()).toBe("denied"));
    const denied = await f.h.executeRawTool("minecraft_enqueue_actions", {
      turnLease: f.h.budgetLeases[0],
      actions: [
        {
          kind: "plant_crop",
          position: { ...f.crops[0]!, y: 64 },
          seedName: "wheat_seeds",
          summary: "旧方法不能恢复许可",
        },
      ],
    });
    expect(denied.isError).toBe(true);
    expect(f.h.minecraft.calls.filter((call) => call.method === "plantCrop")).toEqual([]);
    expect((await store.query({ ...query, goal: input.resourceGoal }))[0]!.successCount).toBe(1);
  });

  it.each(["owner_stop", "world_changed"] as const)(
    "drops a prepared experience when %s happens before the terminal event",
    async (reason) => {
      const { store } = await fixture();
      const f = await begin(store);
      await f.craft();
      let interrupted = false;
      f.h.minecraft.say = async () => {
        if (interrupted) return;
        interrupted = true;
        if (reason === "world_changed") f.h.minecraft.emit({ kind: "world_changed" });
        else f.h.taskController.stop(reason);
      };
      await f.finish();
      await f.h.stop();
      expect(interrupted).toBe(true);
      expect(await store.query(query)).toEqual([]);
    },
  );
});
