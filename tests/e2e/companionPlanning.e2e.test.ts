import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VerifiedExperienceStore } from "../../src/memory/verifiedExperienceStore.js";
import { MineflayerResourceReader } from "../../src/minecraft/mineflayerResourceReader.js";
import { decodeEvidenceResponse } from "../../src/minecraft/resourceEvidenceProtocol.js";
import { createCompanionHarness } from "../support/companionHarness.js";
import { scenarioDecision, scenarioOutcome } from "../support/resourceScenarioFixtures.js";
import { createPickupBreadFixture } from "../support/serverEvidenceFixture.js";

const cleanups: (() => Promise<void>)[] = [];
const goal = { itemName: "bread", count: 3, origin: "self_craft", maintenance: "none" } as const;
const query = { goal, gameVersion: "1.21.5", skillVersion: 1 };
beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    vi.useRealTimers();
  }
});

async function begin(maxToolCalls = 128, seedMethod = false) {
  const directory = await mkdtemp(join(tmpdir(), "whitelily-planning-composed-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new VerifiedExperienceStore(join(directory, "verified.json"));
  if (seedMethod) {
    await store.commitVerified({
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
      steps: [{ kind: "craft_item", itemName: "bread", count: 3 }],
      resultChain: { taskId: "automated-earlier-task", complete: true, completedActionCount: 1 },
    });
  }
  const sdk = createPickupBreadFixture(9);
  const bind = vi.spyOn(sdk.evidence.coordinator, "bindGoal");
  const decision = JSON.parse(scenarioDecision());
  decision.task.resourceGoal = goal;
  decision.task.requestedLimits = { maxToolCalls };
  decision.task.allowedActions = decision.task.allowedActions.map((kind: string) =>
    kind === "get_recipe" ? "get_crafting_plan" : kind,
  );
  const h = await createCompanionHarness({
    verifiedExperiences: store,
    verifiedGameVersion: () => "1.21.5",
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
    executionResponses: [scenarioOutcome("completed"), scenarioOutcome("active")],
    deferredTurns: [0, 1],
  });
  const reader = new MineflayerResourceReader(
    sdk.bot,
    () => true,
    sdk.evidence.mirror,
    sdk.evidence.client,
  );
  h.minecraft.resourceReader = reader;
  let physicalCrafts = 0;
  h.minecraft.craftItem = async (_name, count, signal) => {
    signal.throwIfAborted();
    physicalCrafts++;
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
  const plan = (turn = 0, itemName = "bread", count = 3) =>
    h.executeRawTool("minecraft_get_crafting_plan", {
      turnLease: h.budgetLeases[turn],
      itemName,
      count,
      origin: "self_craft",
    });
  const enqueue = () =>
    h.executeRawTool("minecraft_enqueue_actions", {
      turnLease: h.budgetLeases[0],
      actions: [{ kind: "craft_item", itemName: "bread", count: 3, summary: "制作三块面包" }],
    });
  return { h, sdk, bind, store, decision, plan, enqueue, physicalCrafts: () => physicalCrafts };
}

describe("companion planning combinations (automated, controlled remote facts)", () => {
  // Removing the turn fence must expose the pending old result after replacement.
  it("rejects a pending old crafting plan after actual owner goal replacement and observes fresh inventory", async () => {
    const f = await begin();
    const oldTask = f.h.taskController.current()!;
    const oldScope = f.bind.mock.results[0]!.value;
    f.sdk.evidence.hold("snapshot");
    const pending = f.plan();
    await vi.waitFor(() =>
      expect(f.sdk.evidence.requests.some((r) => r.kind === "snapshot")).toBe(true),
    );
    const replacement = {
      ...f.decision,
      kind: "replace_task",
      task: {
        ...f.decision.task,
        resourceGoal: { ...goal, itemName: "hay_block", count: 1 },
      },
    };
    f.h.codex.queueResponseForThread("intent", JSON.stringify(replacement));
    await f.h.emitOwnerText("改为亲自制作一个干草块");
    await vi.waitFor(() => expect(f.h.codex.turnsFor("execution")).toHaveLength(2));
    f.sdk.setWheatCount(0);
    f.sdk.evidence.release("snapshot");
    expect((await pending).isError).toBe(true);
    expect(f.h.taskController.current()!.id).not.toBe(oldTask.id);
    expect(f.bind.mock.results[1]!.value).not.toBe(oldScope);
    expect(f.sdk.evidence.coordinator.isCurrentGoal(oldScope)).toBe(false);
    expect((await f.enqueue()).isError).toBe(true);
    f.h.codex.releaseTurnResultFor(
      "execution",
      0,
      JSON.stringify({
        reply: "stale old completion",
        status: "completed",
        memoryCandidates: [],
      }),
    );
    const fresh = await f.plan(1, "hay_block", 1);
    expect(fresh.isError).not.toBe(true);
    expect(JSON.parse(fresh.text)).toMatchObject({
      additionalOutputRequired: 1,
      missing: [{ name: "wheat", count: 9 }],
    });
    expect(f.sdk.evidence.requests.filter((r) => r.kind === "snapshot")).toHaveLength(2);
    expect(f.h.minecraft.chatLog).not.toContain("stale old completion");
    expect(f.h.actionQueue.snapshot().items).toEqual([]);
    expect(f.physicalCrafts()).toBe(0);
    expect(await f.store.query(query)).toEqual([]);
    expect(f.h.taskTerminalReasons).toEqual(["owner_stop"]);
  });

  // Bypassing enqueue admission or renewing the task budget must fail this case.
  it("rejects enqueue after planning consumes the original final tool call with one terminal transition", async () => {
    const f = await begin(2);
    const task = f.h.taskController.current()!;
    const context = f.h.service.resourceExecutionContext()!;
    await f.h.executeRawTool("minecraft_get_state", { turnLease: f.h.budgetLeases[0] });
    expect(f.h.taskController.budgetSnapshot().toolCalls).toBe(1);
    expect((await f.plan()).isError).not.toBe(true);
    expect(f.h.taskController.budgetSnapshot().toolCalls).toBe(2);
    expect(f.h.taskController.current()!.id).toBe(task.id);
    expect(f.h.service.resourceExecutionContext()!.deadlineAt).toBe(context.deadlineAt);
    const result = await f.enqueue();
    expect(result.isError).toBe(true);
    expect(result.text).toContain("tool call budget exhausted");
    f.h.codex.releaseTurnResultFor("execution", 0);
    await f.h.untilExecutionSettled();
    expect(f.h.taskTerminalReasons).toEqual(["budget_exhausted"]);
    expect(f.h.taskController.budgetSnapshot().toolCalls).toBe(2);
    expect(f.h.taskController.isLeaseLive(task.lease)).toBe(false);
    expect(f.h.actionQueue.snapshot().items).toEqual([]);
    expect(f.physicalCrafts()).toBe(0);
    expect(await f.store.query(query)).toEqual([]);
  });

  // Accepting an already consumed RPC response must not duplicate production or experience.
  it("counts replayed server response bytes once across replanning, completion and experience persistence", async () => {
    const f = await begin(128, true);
    const prior = (await f.store.query(query))[0]!;
    const packets: { channel: string; data: Buffer }[] = [];
    const capture = (packet: { channel: string; data: Buffer }) => {
      if (
        packet.channel === "whitelily:resource_evidence_v1" &&
        decodeEvidenceResponse(packet.data).kind === "seal"
      ) {
        packets.push({ channel: packet.channel, data: Buffer.from(packet.data) });
      }
    };
    f.sdk.bot._client.on("custom_payload", capture);
    await f.h.executeRawTool("minecraft_get_state", { turnLease: f.h.budgetLeases[0] });
    expect((await f.enqueue()).isError).not.toBe(true);
    await f.h.actionRunner.waitForIdle();
    f.sdk.bot._client.off("custom_payload", capture);
    expect(packets).toHaveLength(1);
    const scope = f.bind.mock.results[0]!.value;
    expect(f.sdk.evidence.coordinator.confirmedCraftCount(scope, "bread")).toBe(3);
    const clicks = f.sdk.clicks().length;
    expect(clicks).toBeGreaterThan(0);
    f.sdk.bot._client.emit("custom_payload", packets[0]);
    f.sdk.bot._client.emit("custom_payload", packets[0]);
    expect(f.sdk.evidence.coordinator.confirmedCraftCount(scope, "bread")).toBe(3);
    expect(JSON.parse((await f.plan()).text)).toMatchObject({
      additionalOutputRequired: 0,
      steps: [],
    });
    expect(f.sdk.held("bread")).toBe(3);
    f.h.codex.releaseTurnResultFor("execution", 0);
    await f.h.untilExecutionSettled();
    await vi.waitFor(async () => {
      const saved = await f.store.query(query);
      expect(saved).toHaveLength(2);
      expect(saved.find((r) => r.id === prior.id)!.successCount).toBe(2);
    });
    const records = await f.store.query(query);
    expect(records.find((r) => r.id === prior.id)!.successCount).toBe(2);
    expect(records.find((r) => r.id !== prior.id)!.successCount).toBe(1);
    expect(f.h.taskTerminalReasons).toEqual(["completed"]);
    const chats = [...f.h.minecraft.chatLog];
    expect(chats.filter((text) => text.includes("完成"))).toHaveLength(1);
    f.sdk.bot._client.emit("custom_payload", packets[0]);
    await Promise.resolve();
    expect(f.h.minecraft.chatLog).toEqual(chats);
    expect(await f.store.query(query)).toEqual(records);
    expect(f.physicalCrafts()).toBe(1);
    expect(f.sdk.clicks()).toHaveLength(clicks);
  });
});
