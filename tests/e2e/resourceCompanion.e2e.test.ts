import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createResourceScenario, scenarioOutcome } from "../support/resourceScenarioFixtures.js";
import { teardownCompanionHarnesses } from "../support/companionHarness.js";

const fixtures: Awaited<ReturnType<typeof createResourceScenario>>[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(async () => {
  try {
    await teardownCompanionHarnesses(
      fixtures.splice(0).map((f) => ({ stop: () => f.h.stop(), cleanup: f.cleanup })),
    );
  } finally {
    vi.useRealTimers();
  }
});
async function begin(options: Parameters<typeof createResourceScenario>[0] = {}) {
  const f = await createResourceScenario(options);
  fixtures.push(f);
  const enqueue = f.enqueue;
  f.enqueue = (actions) => {
    // Explicit simulated elapsed time between model decisions; do not disable RPC quotas.
    vi.setSystemTime(Date.now() + 1001);
    return enqueue(actions);
  };
  await f.h.start();
  await f.h.emitOwnerText("亲自制作一块面包并补种，缺材料可以问我");
  await vi.waitFor(() => expect(f.h.codex.turnsFor("execution")).toHaveLength(1));
  await f.h.executeRawTool("minecraft_get_state", { turnLease: f.h.budgetLeases[0] });
  return f;
}
describe("adaptive resources composed production boundaries (automated, no live AI/game)", () => {
  it("retains harvest debt and refuses replant when raw updates cannot certify post-write inventory", async () => {
    const f = await begin();
    await f.enqueue([
      { kind: "move_to", position: { x: 21, y: 65, z: 1 }, summary: "明确靠近田地" },
    ]);
    await f.query("mature_wheat");
    const original = f.h.minecraft.harvestCrop.bind(f.h.minecraft);
    f.h.minecraft.harvestCrop = async (...args) => {
      f.sendHarvestWrite();
      await original(...args);
    };
    await f.enqueue([
      { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "采收" },
    ]);
    expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(1);
    f.evidence.setComplete(false);
    await f.enqueue([{ kind: "collect_dropped", entityId: 1000, summary: "拾取" }]);
    const inventory = await f.h.executeRawTool("minecraft_get_inventory", {
      turnLease: f.h.budgetLeases[0],
    });
    expect(JSON.parse(inventory.text).complete).toBe(false);
    expect(JSON.parse(inventory.text).items).toContainEqual({ name: "wheat_seeds", count: 5 });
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
        summary: "不能假设库存已确认",
      },
    ]);
    expect(f.h.minecraft.calls.filter((c) => c.method === "plantCrop")).toEqual([]);
    expect(
      f.h.actionQueue.snapshot().items.find((item) => item.kind === "plant_crop"),
    ).toMatchObject({ status: "failed", reason: "RESOURCE_SEEDS_UNAVAILABLE" });
    expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(1);
    f.h.codex.releaseTurnResultFor("execution", 0);
    await f.h.untilExecutionSettled();
    expect(f.h.autonomy.goalsCompleted).toBe(0);
  });
  it("queries underground loaded data beyond screen/64 without any physical action", async () => {
    const f = await begin();
    const page = await f.query("iron_ore");
    expect(page.coverage.complete).toBe(true);
    expect(page.candidates.map((c) => c.position)).toEqual([{ x: 80, y: 52, z: 0 }]);
    expect(
      f.h.minecraft.calls.filter((c) =>
        ["moveTo", "digBlock", "harvestCrop", "plantCrop", "craftItem"].includes(c.method),
      ),
    ).toEqual([]);
  });
  it("exposes different acquisition conditions without forcing the closest candidate", async () => {
    const f = await begin();
    f.put({ x: 16, y: 52, z: 0 }, "iron_ore");
    f.put({ x: 24, y: 65, z: 0 }, "iron_ore");
    const page = await f.query("iron_ore");
    const refs = page.candidates.filter((c) => c.position.x < 30);
    const result = await f.h.executeRawTool("minecraft_assess_resources", {
      turnLease: f.h.budgetLeases[0],
      candidateIds: refs.map((c) => c.candidateId),
    });
    expect(result.isError).not.toBe(true);
    const assessments = JSON.parse(result.text) as Array<{
      candidateId: string;
      reachability: string;
      additionalBlockChanges: number | null;
    }>;
    expect(
      assessments.find((a) => a.candidateId === refs.find((c) => c.position.x === 16)!.candidateId)
        ?.reachability,
    ).toBe("unknown");
    expect(
      assessments.find((a) => a.candidateId === refs.find((c) => c.position.x === 24)!.candidateId),
    ).toMatchObject({ reachability: "yes", additionalBlockChanges: 0 });
    expect(f.h.minecraft.calls.filter((c) => c.method === "moveTo")).toEqual([]);
  });
  it("refuses a harvested-by-owner candidate and performs no stale crop action", async () => {
    const f = await begin();
    const page = await f.query("mature_wheat");
    const crop = page.candidates[0]!;
    f.put(crop.position, "air");
    const assessment = await f.h.executeRawTool("minecraft_assess_resources", {
      turnLease: f.h.budgetLeases[0],
      candidateIds: [crop.candidateId],
    });
    expect(assessment.isError).toBe(true);
    await f.enqueue([
      { kind: "harvest_crop", position: crop.position, cropName: "wheat", summary: "采收旧候选" },
    ]);
    expect(f.h.minecraft.calls.filter((c) => c.method === "harvestCrop")).toEqual([]);
    expect(await f.store.load()).toEqual([]);
  });
  it.each(["have", "self_craft"] as const)(
    "uses server-frame seeds and three explicit restorations but never invents %s craft origin",
    async (goalOrigin) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const f = await begin({ goalOrigin, deferredTurns: [0, 1] });
      await f.enqueue([
        { kind: "move_to", position: { x: 21, y: 65, z: 1 }, summary: "明确靠近田地" },
      ]);
      const inventory = await f.h.executeRawTool("minecraft_get_inventory", {
        turnLease: f.h.budgetLeases[0],
      });
      expect(JSON.parse(inventory.text).items).toContainEqual({ name: "wheat_seeds", count: 4 });
      const recipe = await f.h.executeRawTool("minecraft_get_recipe", {
        turnLease: f.h.budgetLeases[0],
        itemName: "bread",
        requestedOutput: 1,
      });
      expect(JSON.parse(recipe.text).options[0]).toMatchObject({
        source: "sdk_registry",
        serverVerified: false,
        ingredients: [{ name: "wheat", required: 3, available: 0, missing: 3 }],
      });
      expect(f.h.minecraft.calls.filter((c) => c.method === "craftItem")).toEqual([]);
      for (const crop of f.crops) {
        await f.query("mature_wheat");
        expect(
          (
            await f.enqueue([
              { kind: "harvest_crop", position: crop, cropName: "wheat", summary: "采收" },
            ])
          ).isError,
        ).not.toBe(true);
        expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(
          1,
        );
        await f.enqueue([{ kind: "collect_dropped", entityId: 1000, summary: "拾取真实掉落" }]);
        vi.setSystemTime(Date.now() + 1);
        const soil = { ...crop, y: 64 };
        await f.h.executeRawTool("minecraft_inspect_block", {
          turnLease: f.h.budgetLeases[0],
          position: soil,
        });
        await f.h.executeRawTool("minecraft_get_inventory", { turnLease: f.h.budgetLeases[0] });
        expect(
          (
            await f.enqueue([
              { kind: "plant_crop", position: soil, seedName: "wheat_seeds", summary: "补种" },
            ])
          ).isError,
        ).not.toBe(true);
        expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(
          0,
        );
      }
      await f.enqueue([
        { kind: "craft_item", itemName: "bread", count: 1, summary: "使用取得的材料制作" },
      ]);
      expect(f.held("bread")).toBe(1);
      // This controlled non-SDK craft has no attributed pickup proof. The real
      // action failure interrupts turn0 and owns an observation/replan turn.
      await vi.waitFor(() => expect(f.h.codex.turnsFor("execution")).toHaveLength(2));
      f.h.codex.releaseTurnResultFor("execution", 1, scenarioOutcome("completed"));
      await f.h.untilExecutionSettled();
      expect(f.h.diagnostics).toEqual([]);
      expect(f.h.autonomy.goalsCompleted).toBe(goalOrigin === "have" ? 1 : 0);
      if (goalOrigin === "self_craft")
        expect(f.h.minecraft.chatLog).toContain("当前已有材料，但尚未核实本次亲自制作完成。");
      expect(f.h.taskController.budgetSnapshot().blockChanges).toBe(6);
    },
  );
  it("with zero seeds stops harvest expansion and cannot call debt all-completed", async () => {
    const f = await begin({ seeds: 0, seedDrop: 0, deferredTurns: [0, 1] });
    await f.query("mature_wheat");
    await f.enqueue([
      { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "单格种子起步" },
    ]);
    await f.query("mature_wheat");
    await f.enqueue([
      { kind: "harvest_crop", position: f.crops[1], cropName: "wheat", summary: "禁止扩大" },
    ]);
    expect(f.h.minecraft.calls.filter((c) => c.method === "harvestCrop")).toHaveLength(1);
    expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(1);
    f.setSlot(21, "bread", 1);
    await vi.waitFor(() => expect(f.h.codex.turnsFor("execution")).toHaveLength(2));
    f.h.codex.releaseTurnResultFor("execution", 1, scenarioOutcome("completed"));
    await f.h.untilExecutionSettled();
    expect(f.h.diagnostics).toEqual([]);
    expect(f.h.autonomy.goalsCompleted).toBe(0);
    expect(f.h.minecraft.calls.filter((c) => c.method === "craftItem")).toEqual([]);
  });
  it("reports partial for server-frame bread holdings while a harvested plot remains unrestored", async () => {
    const f = await begin({ seeds: 0, seedDrop: 0, goalOrigin: "have", deferredTurns: [0, 1] });
    await f.query("mature_wheat");
    await f.enqueue([
      { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "单格采收" },
    ]);
    expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(1);
    f.setSlot(20, "wheat", 3);
    await f.h.executeRawTool("minecraft_get_inventory", { turnLease: f.h.budgetLeases[0] });
    await f.enqueue([
      { kind: "craft_item", itemName: "bread", count: 1, summary: "用确认材料制作" },
    ]);
    expect(f.held("bread")).toBe(1);
    await vi.waitFor(() => expect(f.h.codex.turnsFor("execution")).toHaveLength(2));
    f.h.codex.releaseTurnResultFor("execution", 1, scenarioOutcome("completed"));
    await f.h.untilExecutionSettled();
    expect(f.h.autonomy.goalsCompleted).toBe(0);
    expect(JSON.parse((await f.h.state.load()).unfinishedTaskSummary!).verification).toEqual({
      status: "partial",
      itemGoalMet: true,
      maintenanceGoalMet: false,
    });
    expect(f.h.minecraft.chatLog).toContain(
      "材料已经取得，但还有1处补种或复查事项，尚未全部完成。",
    );
    expect(f.h.minecraft.calls.filter((c) => c.method === "plantCrop")).toEqual([]);
  });
  it.each(["stop", "revoke", "restart"] as const)(
    "retains harvest debt but performs no replant after %s",
    async (boundary) => {
      const f = await begin();
      await f.query("mature_wheat");
      await f.enqueue([
        { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "采收" },
      ]);
      expect(f.maintenance.snapshot("automated-fixture-world:overworld").outstandingPlots).toBe(1);
      if (boundary === "restart") await f.h.restart();
      else if (boundary === "stop") f.h.taskController.stop("owner_stop");
      else {
        f.h.codex.queueResponseForThread(
          "intent",
          JSON.stringify({ kind: "revoke_farming_permission", reply: "已撤销" }),
        );
        await f.h.emitOwnerText("撤销种植许可");
        await f.h.untilIntentSettled();
      }
      const result = await f.enqueue([
        {
          kind: "plant_crop",
          position: { ...f.crops[0]!, y: 64 },
          seedName: "wheat_seeds",
          summary: "旧补种不得重放",
        },
      ]);
      expect(result.isError).toBe(true);
      expect(f.h.minecraft.calls.filter((c) => c.method === "plantCrop")).toEqual([]);
      expect((await f.store.load())[0]?.status).toBe("needs_replant");
    },
  );
  it.each(["stop", "revoke", "service_restart"] as const)(
    "cancels an already admitted replant during retained preparation at %s",
    async (boundary) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const f = await begin();
      await f.enqueue([
        { kind: "move_to", position: { x: 21, y: 65, z: 1 }, summary: "明确靠近田地" },
      ]);
      await f.query("mature_wheat");
      await f.enqueue([
        { kind: "harvest_crop", position: f.crops[0], cropName: "wheat", summary: "采收" },
      ]);
      vi.setSystemTime(Date.now() + 1);
      const soil = { ...f.crops[0]!, y: 64 };
      await f.h.executeRawTool("minecraft_inspect_block", {
        turnLease: f.h.budgetLeases[0],
        position: soil,
      });
      let reached!: () => void, release!: () => void;
      const entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const prepare = f.guard().prepare.bind(f.guard());
      f.guard().prepare = async (...args) => {
        const result = await prepare(...args);
        if (args[0].kind === "plant_crop" && result.allowed) {
          reached();
          await barrier;
        }
        return result;
      };
      const planting = f.enqueue([
        { kind: "plant_crop", position: soil, seedName: "wheat_seeds", summary: "当前授权补种" },
      ]);
      await entered;
      expect(
        f.h.actionQueue
          .snapshot()
          .items.some((item) => item.kind === "plant_crop" && item.status === "running"),
      ).toBe(true);
      try {
        if (boundary === "service_restart") await f.h.restart();
        else if (boundary === "stop") f.h.taskController.stop("owner_stop");
        else {
          f.h.codex.queueResponseForThread(
            "intent",
            JSON.stringify({ kind: "revoke_farming_permission", reply: "已撤销" }),
          );
          await f.h.emitOwnerText("撤销种植许可");
          await f.h.untilIntentSettled();
        }
      } finally {
        release();
      }
      await planting;
      await f.h.executor.waitForIdle();
      if (boundary === "revoke") expect(f.h.currentFarmingPreferenceStatus()).toBe("denied");
      else expect(f.h.taskController.current()).toBeNull();
      expect(f.h.minecraft.calls.filter((c) => c.method === "plantCrop")).toEqual([]);
      expect(
        f.h.actionQueue
          .snapshot()
          .items.filter((item) => item.kind === "plant_crop")
          .every((item) => item.status === "cancelled"),
      ).toBe(true);
      expect((await f.store.load())[0]?.status).toBe("needs_replant");
    },
  );
  it("reloads durable harvest debt into a fresh runtime without replaying any old physical action", async () => {
    const first = await begin();
    await first.query("mature_wheat");
    await first.enqueue([
      { kind: "harvest_crop", position: first.crops[0], cropName: "wheat", summary: "采收" },
    ]);
    await first.h.stop();
    first.reader.close();
    const second = await createResourceScenario({ storageDirectory: first.h.directory });
    fixtures.push(second);
    second.put(first.crops[0]!, "air");
    await second.h.start();
    await second.maintenance.initialize();
    expect(second.maintenance).not.toBe(first.maintenance);
    expect(second.maintenance.snapshot("automated-fixture-world:overworld")).toMatchObject({
      status: "ready",
      outstandingPlots: 1,
      restoredPlots: 0,
    });
    expect(second.h.taskController.current()).toBeNull();
    expect(second.h.service.queueExecutionContext()).toBeNull();
    expect(
      second.h.minecraft.calls.filter((c) =>
        ["craftItem", "harvestCrop", "plantCrop"].includes(c.method),
      ),
    ).toEqual([]);
    await second.h.stop();
  });
  it("uses a trusted material answer only as a clue and freshly rejects a promise without items", async () => {
    const f = await begin({
      executionResponses: [scenarioOutcome("waiting_owner"), scenarioOutcome("completed")],
      deferredTurns: [0, 1],
    });
    const task = f.h.taskController.current()!;
    const asked = await f.h.executeRawTool("minecraft_ask_owner", {
      turnLease: f.h.budgetLeases[0],
      purpose: "material_help",
      question: "能提供一些小麦吗？",
    });
    expect(asked.isError).not.toBe(true);
    f.h.codex.releaseTurnResultFor("execution", 0);
    await f.h.untilExecutionSettled();
    f.h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "answer_question", reply: null }),
    );
    await f.h.emitOwnerText("会给你的");
    await vi.waitFor(() => expect(f.h.codex.turnsFor("execution")).toHaveLength(2));
    expect(f.h.taskController.current()?.id).toBe(task.id);
    expect(f.h.taskController.budgetSnapshot().toolCalls).toBeGreaterThanOrEqual(2);
    const recipe = await f.h.executeRawTool("minecraft_get_recipe", {
      turnLease: f.h.budgetLeases[1],
      itemName: "bread",
      requestedOutput: 1,
    });
    expect(JSON.parse(recipe.text).options[0].ingredients[0].missing).toBe(3);
    f.h.codex.releaseTurnResultFor("execution", 1);
    await f.h.untilExecutionSettled();
    expect(f.h.autonomy.goalsCompleted).toBe(0);
    expect(f.h.minecraft.calls.filter((c) => c.method === "craftItem")).toEqual([]);
  });
  it.each(["question_expired", "task_expired", "stopped"] as const)(
    "cannot revive a resource goal from an answer after the question is %s",
    async (boundary) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(1000000);
      const f = await begin({
        executionResponses: [scenarioOutcome("waiting_owner")],
        deferredTurns: [0],
      });
      const asked = await f.h.executeRawTool("minecraft_ask_owner", {
        turnLease: f.h.budgetLeases[0],
        purpose: "material_help",
        question: "可以提供小麦吗？",
      });
      expect(asked.isError).not.toBe(true);
      f.h.codex.releaseTurnResultFor("execution", 0);
      await f.h.untilExecutionSettled();
      if (boundary === "question_expired") {
        expect(f.h.taskController.current()?.disclosure.limits.maxDurationMs).toBe(1200000);
        const coordinator = (
          f.h.service as unknown as {
            questions: {
              snapshot(): { openedAt: number; expiresAt: number; status: string } | null;
            };
          }
        ).questions;
        const question = coordinator.snapshot()!;
        expect(question.expiresAt).toBe(question.openedAt + 300000);
        expect(question.expiresAt).toBeLessThan(
          f.h.taskController.current()!.lease.startedAt + 1200000,
        );
        vi.setSystemTime(question.openedAt + 300000);
      } else if (boundary === "task_expired") f.h.fireTaskDeadline();
      else f.h.taskController.stop("owner_stop");
      f.h.codex.queueResponseForThread(
        "intent",
        JSON.stringify({ kind: "answer_question", reply: null }),
      );
      await f.h.emitOwnerText("材料已经给你了，继续吧");
      await f.h.untilIntentSettled();
      expect(f.h.taskController.current()).toBeNull();
      expect(f.h.codex.turnsFor("execution")).toHaveLength(1);
      expect(
        f.h.minecraft.calls.filter((c) =>
          ["craftItem", "harvestCrop", "plantCrop"].includes(c.method),
        ),
      ).toEqual([]);
      expect(f.h.autonomy.goalsCompleted).toBe(0);
    },
  );
});
