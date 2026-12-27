import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createResourceScenario } from "../support/resourceScenarioFixtures.js";
import { teardownCompanionHarnesses } from "../support/companionHarness.js";
import { createCompanionHarness } from "../support/companionHarness.js";
import { createPickupBreadFixture } from "../support/serverEvidenceFixture.js";
import { MineflayerResourceReader } from "../../src/minecraft/mineflayerResourceReader.js";
import { scenarioDecision, scenarioOutcome } from "../support/resourceScenarioFixtures.js";
import type { ActionResult } from "../../src/actions/actionExecutor.js";

const fixtures: Awaited<ReturnType<typeof createResourceScenario>>[] = [];
const sdkCleanups: (() => Promise<void>)[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(async () => {
  await teardownCompanionHarnesses(
    fixtures
      .splice(0)
      .map((fixture) => ({ stop: () => fixture.h.stop(), cleanup: fixture.cleanup })),
  );
  for (const cleanup of sdkCleanups.splice(0)) await cleanup();
  vi.useRealTimers();
});
async function begin(options: Parameters<typeof createResourceScenario>[0] = {}) {
  const fixture = await createResourceScenario(options);
  fixtures.push(fixture);
  const enqueue = fixture.enqueue;
  fixture.enqueue = (actions) => {
    vi.setSystemTime(Date.now() + 1001);
    return enqueue(actions);
  };
  await fixture.h.start();
  await fixture.h.emitOwnerText("采收后明确补种并制作面包");
  await vi.waitFor(() => expect(fixture.h.codex.turnsFor("execution")).toHaveLength(1));
  await fixture.h.executeRawTool("minecraft_get_state", { turnLease: fixture.h.budgetLeases[0] });
  return fixture;
}
async function preparedCraft() {
  const sdk = createPickupBreadFixture(9);
  const bind = vi.spyOn(sdk.evidence.coordinator, "bindGoal");
  const disclosed = JSON.parse(scenarioDecision());
  disclosed.task.resourceGoal.count = 3;
  const h = await createCompanionHarness({
    resourceEvidence: sdk.evidence.coordinator,
    intentResponses: [JSON.stringify(disclosed)],
    executionResponses: [scenarioOutcome("completed")],
    deferredTurns: [0, 1, 2],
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
  sdkCleanups.push(async () => {
    await h.stop();
    reader.close();
    sdk.close();
    await h.cleanup();
  });
  await h.start();
  await h.emitOwnerText("亲自制作三块面包");
  await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
  await h.executeRawTool("minecraft_get_state", { turnLease: h.budgetLeases[0] });
  return { h, sdk, scope: bind.mock.results[0]!.value };
}
describe("server-backed resource workflows (controlled automation, not live game)", () => {
  it("times out a genuinely lost post-harvest snapshot and ignores its late reply without clearing pending or debt", async () => {
    const f = await begin();
    await f.query("mature_wheat");
    await f.enqueue([
      {
        kind: "harvest_crop",
        position: f.crops[0],
        cropName: "wheat",
        summary: "实际写后库存待核实",
      },
    ]);
    await f.enqueue([{ kind: "collect_dropped", entityId: 1000, summary: "收到种子但不是ACK" }]);
    expect(f.held("wheat_seeds")).toBe(5);
    expect(() => f.evidence.mirror.view()).toThrow("RESOURCE_EVIDENCE_STALE");
    f.evidence.hold("snapshot");
    const now = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const read = f.reader.inventory(new AbortController().signal);
    const rejected = expect(read).rejects.toThrow("RESOURCE_EVIDENCE_TIMEOUT");
    await vi.advanceTimersByTimeAsync(2000);
    await rejected;
    f.evidence.release("snapshot");
    expect(() => f.evidence.mirror.view()).toThrow("RESOURCE_EVIDENCE_STALE");
    expect(f.h.minecraft.calls.filter((call) => call.method === "plantCrop")).toEqual([]);
    expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(1);
  });
  it.each([
    ...(["pending", "published"] as const).flatMap((phase) =>
      (["stop", "world", "respawn", "deadline", "owner"] as const).map((boundary) => ({
        phase,
        boundary,
      })),
    ),
    ...(["revoke", "help", "disconnect", "restart"] as const).map((boundary) => ({
      phase: "pending" as const,
      boundary,
    })),
  ])(
    "rejects actual SDK's three-output seal at $phase/$boundary rather than completing or crediting it",
    async ({ phase, boundary }) => {
      const { h, sdk, scope } = await preparedCraft();
      const original = h.taskController.current()!;
      const deadline = h.service.resourceExecutionContext()!.deadlineAt;
      const results: Readonly<ActionResult>[] = [];
      h.executor.onResult((result) => results.push(result));
      const synchronousBoundary = () => {
        if (boundary === "stop") h.taskController.stop("owner_stop");
        else if (boundary === "world") h.minecraft.emit({ kind: "world_changed" });
        else if (boundary === "respawn") sdk.evidence.respawn();
        else if (boundary === "deadline") vi.setSystemTime(deadline);
        else if (boundary === "owner")
          h.service.ownerIdentityChanged({
            revision: 2,
            ownerUsername: "TestOwner",
            configured: true,
            presence: "online",
          });
      };
      if (phase === "published") sdk.evidence.afterPublish("seal", synchronousBoundary);
      else sdk.evidence.hold("seal");
      await h.executeRawTool("minecraft_enqueue_actions", {
        turnLease: h.budgetLeases[0],
        actions: [{ kind: "craft_item", itemName: "bread", count: 3, summary: "实际制作" }],
      });
      if (phase === "pending") {
        await vi.waitFor(() =>
          expect(sdk.evidence.requests.some((request) => request.kind === "seal")).toBe(true),
        );
        expect(sdk.held("bread")).toBe(3);
        expect(sdk.evidence.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
        try {
          if (boundary === "revoke") {
            h.codex.queueResponseForThread(
              "intent",
              JSON.stringify({ kind: "revoke_farming_permission", reply: "撤销" }),
            );
            await h.emitOwnerText("撤销种植许可");
            await h.untilIntentSettled();
          } else if (boundary === "help") {
            const help = JSON.parse(scenarioDecision("priority_task"));
            delete help.task.resourceGoal;
            help.task.goal = "帮助主人查看状态";
            help.task.allowedActions = ["get_state"];
            h.codex.queueResponseForThread("intent", JSON.stringify(help));
            await h.emitOwnerText("先帮我查看状态");
            await h.untilIntentSettled();
            expect(h.taskController.current()?.id).not.toBe(original.id);
          } else if (boundary === "disconnect") h.minecraft.emit({ kind: "disconnected" });
          else if (boundary === "restart") await h.restart();
          else synchronousBoundary();
        } finally {
          sdk.evidence.release("seal");
        }
      }
      await h.actionRunner.waitForIdle();
      expect(sdk.held("wheat")).toBe(0);
      expect(sdk.held("bread")).toBe(3); // Never pretend to roll back real controlled effects.
      expect(results).toHaveLength(1);
      expect(results[0]!.status).not.toBe("completed");
      expect(sdk.evidence.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
      expect(h.autonomy.goalsCompleted).toBe(0);
    },
  );
  it.each(
    (["begin", "seal", "snapshot"] as const).flatMap((kind) =>
      (["stop", "world", "respawn", "deadline", "owner"] as const).map((boundary) => ({
        kind,
        boundary,
      })),
    ),
  )(
    "rechecks $boundary after $kind reply publication before its await consumer can continue",
    async ({ kind, boundary }) => {
      const f = await begin({ deferredTurns: [0, 1] });
      const deadline = f.h.service.resourceExecutionContext()!.deadlineAt;
      const results: Readonly<ActionResult>[] = [];
      f.h.executor.onResult((result) => results.push(result));
      await f.query("mature_wheat");
      let published = false;
      f.evidence.afterPublish(kind, () => {
        published = true;
        if (boundary === "stop") f.h.taskController.stop("owner_stop");
        else if (boundary === "world") f.h.minecraft.emit({ kind: "world_changed" });
        else if (boundary === "respawn") f.evidence.respawn();
        else if (boundary === "deadline") vi.setSystemTime(deadline);
        else
          f.h.service.ownerIdentityChanged({
            revision: 2,
            ownerUsername: "TestOwner",
            configured: true,
            presence: "online",
          });
      });
      await f.enqueue([
        { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "回包后仍重验" },
      ]);
      expect(published).toBe(true);
      expect(results.length).toBeGreaterThanOrEqual(1);
      expect(results.length).toBeLessThanOrEqual(kind === "seal" ? 1 : 2);
      expect(results.every((result) => result.status !== "completed")).toBe(true);
      if (results.length === 2)
        expect(results[0]).toMatchObject({ status: "failed", worldMutated: false });
      expect(f.h.minecraft.calls.filter((call) => call.method === "harvestCrop")).toHaveLength(
        kind === "seal" ? 1 : 0,
      );
      expect(f.h.minecraft.calls.filter((call) => call.method === "plantCrop")).toEqual([]);
      expect(f.h.autonomy.goalsCompleted).toBe(0);
    },
  );
  it("allows three zero-seed bootstrap harvests only after each previous plot is really restored, never a fourth", async () => {
    const f = await begin({ seeds: 0, seedDrop: 1, deferredTurns: [0, 1] });
    await f.enqueue([
      { kind: "move_to", position: { x: 21, y: 65, z: 1 }, summary: "明确靠近田地" },
    ]);
    for (const crop of f.crops) {
      await f.query("mature_wheat");
      await f.enqueue([
        { kind: "harvest_crop", position: crop, cropName: "wheat", summary: "单格起步" },
      ]);
      expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(1);
      await f.enqueue([{ kind: "collect_dropped", entityId: 1000, summary: "收取种子" }]);
      const soil = { ...crop, y: 64 };
      await f.h.executeRawTool("minecraft_inspect_block", {
        turnLease: f.h.budgetLeases[0],
        position: soil,
      });
      await f.enqueue([
        { kind: "plant_crop", position: soil, seedName: "wheat_seeds", summary: "恢复上一格" },
      ]);
      expect(f.held("wheat_seeds")).toBe(0);
      expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(0);
    }
    const fourth = { x: 23, y: 65, z: 0 };
    f.put(fourth, "wheat", 7);
    f.put({ ...fourth, y: 64 }, "farmland");
    await f.query("mature_wheat");
    await f.enqueue([
      { kind: "harvest_crop", position: fourth, cropName: "wheat", summary: "不得第四次起步" },
    ]);
    expect(f.h.minecraft.calls.filter((call) => call.method === "harvestCrop")).toHaveLength(3);
    expect(f.h.minecraft.calls.filter((call) => call.method === "plantCrop")).toHaveLength(3);
    expect(f.h.actionQueue.snapshot().items.at(-1)).toMatchObject({
      status: "failed",
      reason: "RESOURCE_BOOTSTRAP_LIMIT",
    });
    expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(0);
  });
  it("does not begin evidence or harvest when durable maintenance persistence fails", async () => {
    const f = await begin();
    await f.query("mature_wheat");
    vi.spyOn(f.store, "save").mockRejectedValue(new Error("controlled persistence failure"));
    await f.enqueue([
      { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "先持久化" },
    ]);
    expect(f.h.minecraft.calls.filter((call) => call.method === "harvestCrop")).toEqual([]);
    expect(f.evidence.requests.filter((request) => request.kind === "begin")).toEqual([]);
    expect(await f.store.load()).toEqual([]);
  });
  it("rejects material removed after a successful query instead of inventing bread or provenance", async () => {
    const f = await begin({ deferredTurns: [0, 1] });
    f.setSlot(20, "wheat", 3);
    const recipe = await f.h.executeRawTool("minecraft_get_recipe", {
      turnLease: f.h.budgetLeases[0],
      itemName: "bread",
      requestedOutput: 1,
    });
    expect(JSON.parse(recipe.text).options[0].ingredients[0].missing).toBe(0);
    f.setSlot(20, "wheat", 0);
    await f.enqueue([
      { kind: "craft_item", itemName: "bread", count: 1, summary: "查询不是库存锁" },
    ]);
    expect(f.held("bread")).toBe(0);
    expect(f.h.actionQueue.snapshot().items.at(-1)?.status).toBe("failed");
    expect(f.h.autonomy.goalsCompleted).toBe(0);
  });
  it("keeps harvested debt and refuses planting when the Bridge cannot supply a fresh inventory snapshot", async () => {
    const f = await begin({ deferredTurns: [0, 1] });
    await f.query("mature_wheat");
    await f.enqueue([
      { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "采收" },
    ]);
    await f.enqueue([{ kind: "collect_dropped", entityId: 1000, summary: "实际收到种子" }]);
    expect(f.held("wheat_seeds")).toBe(5);
    f.evidence.setSupported(false);
    const inventory = await f.h.executeRawTool("minecraft_get_inventory", {
      turnLease: f.h.budgetLeases[0],
    });
    expect(inventory.isError).toBe(true);
    const soil = { ...f.crops[0]!, y: 64 };
    await f.h.executeRawTool("minecraft_inspect_block", {
      turnLease: f.h.budgetLeases[0],
      position: soil,
    });
    await f.enqueue([
      {
        kind: "plant_crop",
        position: soil,
        seedName: "wheat_seeds",
        summary: "缺新鲜快照不得补种",
      },
    ]);
    expect(f.h.minecraft.calls.filter((call) => call.method === "plantCrop")).toEqual([]);
    expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(1);
  });
  it("enforces the actual client quota without dispatching physical work or resetting the task deadline", async () => {
    const f = await begin({ deferredTurns: [0, 1] });
    const deadline = f.h.service.resourceExecutionContext()!.deadlineAt;
    const signal = new AbortController().signal;
    await f.reader.inventory(signal); // negotiate once, then explicitly start a new simulated second
    vi.setSystemTime(Date.now() + 1001);
    for (let index = 0; index < 16; index++)
      expect((await f.reader.inventory(signal)).complete).toBe(true);
    await expect(f.reader.inventory(signal)).rejects.toThrow("RESOURCE_EVIDENCE_LIMIT");
    expect(f.h.service.resourceExecutionContext()!.deadlineAt).toBe(deadline);
    expect(
      f.h.minecraft.calls.filter((call) =>
        ["craftItem", "harvestCrop", "plantCrop"].includes(call.method),
      ),
    ).toEqual([]);
  });
  it("keeps loaded resource queries available but refuses unverified inventory on an old or absent Bridge", async () => {
    const f = await begin({ deferredTurns: [0, 1] });
    f.evidence.setSupported(false);
    expect((await f.query("iron_ore")).candidates).toHaveLength(1);
    const inventory = await f.h.executeRawTool("minecraft_get_inventory", {
      turnLease: f.h.budgetLeases[0],
    });
    expect(inventory.isError).toBe(true);
    await f.query("mature_wheat");
    await f.enqueue([
      {
        kind: "harvest_crop",
        position: f.crops[0],
        cropName: "wheat",
        summary: "旧组件不能伪造库存",
      },
    ]);
    expect(f.h.minecraft.calls.filter((call) => call.method === "harvestCrop")).toEqual([]);
    expect(await f.store.load()).toEqual([]);
  });
  it.each(
    (["begin", "seal", "snapshot"] as const).flatMap((kind) =>
      (
        [
          "stop",
          "revoke",
          "help",
          "world",
          "respawn",
          "deadline",
          "disconnect",
          "restart",
          "owner",
        ] as const
      ).map((boundary) => ({ kind, boundary })),
    ),
  )(
    "refuses late $kind evidence after $boundary without continuing physical work",
    async ({ kind, boundary }) => {
      const f = await begin({ deferredTurns: [0, 1, 2] });
      const original = f.h.taskController.current()!;
      const deadline = f.h.service.resourceExecutionContext()!.deadlineAt;
      const results: Readonly<ActionResult>[] = [];
      f.h.executor.onResult((result) => results.push(result));
      await f.query("mature_wheat");
      f.evidence.hold(kind);
      const pending = f.enqueue([
        { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "受控单格采收" },
      ]);
      await vi.waitFor(() =>
        expect(f.evidence.requests.some((request) => request.kind === kind)).toBe(true),
      );
      expect(f.h.minecraft.calls.filter((call) => call.method === "harvestCrop")).toHaveLength(
        kind === "seal" ? 1 : 0,
      );
      try {
        if (boundary === "stop") f.h.taskController.stop("owner_stop");
        else if (boundary === "revoke") {
          f.h.codex.queueResponseForThread(
            "intent",
            JSON.stringify({ kind: "revoke_farming_permission", reply: "撤销" }),
          );
          await f.h.emitOwnerText("撤销种植许可");
          await f.h.untilIntentSettled();
          expect(f.h.currentFarmingPreferenceStatus()).toBe("denied");
        } else if (boundary === "help") {
          const help = JSON.parse(scenarioDecision("priority_task"));
          delete help.task.resourceGoal;
          help.task.goal = "先帮主人查看状态";
          help.task.allowedActions = ["get_state"];
          f.h.codex.queueResponseForThread("intent", JSON.stringify(help));
          await f.h.emitOwnerText("先帮我查看状态");
          await f.h.untilIntentSettled();
          expect(f.h.taskController.current()?.id).not.toBe(original.id);
        } else if (boundary === "world" || boundary === "disconnect") {
          f.h.minecraft.emit({ kind: boundary === "world" ? "world_changed" : "disconnected" });
        } else if (boundary === "owner") {
          f.h.service.ownerIdentityChanged({
            revision: 2,
            ownerUsername: "TestOwner",
            configured: true,
            presence: "online",
          });
        } else if (boundary === "respawn") f.evidence.respawn();
        else if (boundary === "restart") await f.h.restart();
        else vi.setSystemTime(deadline); // original elapsed deadline, even before its timer callback
      } finally {
        f.evidence.release(kind);
      }
      await pending;
      await f.h.executor.waitForIdle();
      expect(results.length).toBeGreaterThanOrEqual(1);
      expect(results.length).toBeLessThanOrEqual(kind === "seal" ? 1 : 2);
      expect(results.every((result) => result.status !== "completed")).toBe(true);
      if (results.length === 2)
        expect(results[0]).toMatchObject({ status: "failed", worldMutated: false });
      expect(f.h.minecraft.calls.filter((call) => call.method === "harvestCrop")).toHaveLength(
        kind === "seal" ? 1 : 0,
      );
      expect(f.h.minecraft.calls.filter((call) => call.method === "plantCrop")).toEqual([]);
      expect(f.h.autonomy.goalsCompleted).toBe(0);
      expect(f.evidence.requests.filter((request) => request.kind === "begin")).toHaveLength(
        kind === "snapshot" ? 0 : 1,
      );
    },
  );
  it.each([
    { wheat: 9, gifted: 0, requested: 3, origin: "self_craft", completed: true },
    { wheat: 3, gifted: 2, requested: 1, origin: "self_craft", completed: false },
    { wheat: 3, gifted: 2, requested: 1, origin: "have", completed: true },
  ] as const)(
    "actual SDK PICKUP independently verifies holdings and origin %#",
    async ({ wheat, gifted, requested, origin, completed }) => {
      const sdk = createPickupBreadFixture(wheat, gifted);
      const bind = vi.spyOn(sdk.evidence.coordinator, "bindGoal");
      const disclosed = JSON.parse(scenarioDecision());
      disclosed.task.resourceGoal.count = 3;
      disclosed.task.resourceGoal.origin = origin;
      const h = await createCompanionHarness({
        resourceEvidence: sdk.evidence.coordinator,
        intentResponses: [JSON.stringify(disclosed)],
        executionResponses: [scenarioOutcome("completed")],
        deferredTurns: [0],
        farmingPreferenceStatus: "allowed",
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
      const reader = new MineflayerResourceReader(
        sdk.bot,
        () => true,
        sdk.evidence.mirror,
        sdk.evidence.client,
      );
      h.minecraft.resourceReader = reader;
      h.minecraft.craftItem = async (name, count, signal) => {
        signal.throwIfAborted();
        expect(name).toBe("bread");
        await sdk.craft(count);
        signal.throwIfAborted();
      };
      try {
        await h.start();
        await h.emitOwnerText("亲自制作三块面包");
        await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
        const turnLease = h.budgetLeases[0];
        await h.executeRawTool("minecraft_get_state", { turnLease });
        expect(
          (
            await h.executeRawTool("minecraft_enqueue_actions", {
              turnLease,
              actions: [
                { kind: "craft_item", itemName: "bread", count: requested, summary: "逐次制作" },
              ],
            })
          ).isError,
        ).not.toBe(true);
        await h.actionRunner.waitForIdle();
        expect(h.actionQueue.snapshot().items.at(-1)?.reason).toBeUndefined();
        expect(h.actionQueue.snapshot().items.at(-1)).toMatchObject({ status: "completed" });
        expect(sdk.held("wheat")).toBe(0);
        expect(sdk.held("bread")).toBe(3);
        expect(sdk.clicks().filter((click) => click.slot === 0)).toHaveLength(requested);
        expect(
          sdk.evidence.coordinator.confirmedCraftCount(bind.mock.results[0]!.value, "bread"),
        ).toBe(requested);
        expect(sdk.evidence.rejected).toEqual([]);
        expect(h.actionQueue.snapshot().items.at(-1)?.status).toBe("completed");
        h.codex.releaseTurnResultFor("execution", 0);
        await h.untilExecutionSettled();
        expect(h.diagnostics).toEqual([]);
        expect(h.autonomy.goalsCompleted).toBe(completed ? 1 : 0);
        expect(h.minecraft.chatLog).toContain(
          completed
            ? "已确认完成材料目标，相关维护也已核实。"
            : "当前已有材料，但尚未核实本次亲自制作完成。",
        );
      } finally {
        await h.stop();
        reader.close();
        sdk.close();
        await h.cleanup();
      }
    },
  );
  it.each([true, false])(
    "authoritative post-harvest snapshot unlocks explicit replant; young wheat=%s alone clears debt",
    async (youngWheat) => {
      const f = await begin();
      await f.enqueue([
        { kind: "move_to", position: { x: 21, y: 65, z: 1 }, summary: "明确靠近田地" },
      ]);
      await f.query("mature_wheat");
      const revision = f.evidence.writers.revision();
      await f.enqueue([
        { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "采收一格" },
      ]);
      expect(f.evidence.writers.revision()).toBeGreaterThan(revision);
      expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(1);
      await f.enqueue([{ kind: "collect_dropped", entityId: 1000, summary: "拾取掉落" }]);
      const inventory = await f.h.executeRawTool("minecraft_get_inventory", {
        turnLease: f.h.budgetLeases[0],
      });
      expect(inventory.isError).not.toBe(true);
      expect(JSON.parse(inventory.text)).toMatchObject({
        complete: true,
        items: expect.arrayContaining([{ name: "wheat_seeds", count: 5 }]),
      });
      if (!youngWheat) {
        const plant = f.h.minecraft.plantCrop.bind(f.h.minecraft);
        f.h.minecraft.plantCrop = async (...args) => {
          await plant(...args);
          f.put(f.crops[0]!, "air");
        };
      }
      const soil = { ...f.crops[0]!, y: 64 };
      await f.h.executeRawTool("minecraft_inspect_block", {
        turnLease: f.h.budgetLeases[0],
        position: soil,
      });
      await f.enqueue([
        { kind: "plant_crop", position: soil, seedName: "wheat_seeds", summary: "明确补种" },
      ]);
      expect(f.h.minecraft.calls.filter((call) => call.method === "plantCrop")).toHaveLength(1);
      expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(
        youngWheat ? 0 : 1,
      );
    },
  );
});
