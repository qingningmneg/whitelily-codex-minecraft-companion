import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MaintenanceRepository } from "../../src/resources/maintenanceRepository.js";
import { MaintenanceCoordinator } from "../../src/resources/maintenanceCoordinator.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";
import { ResourceEvidenceCoordinator } from "../../src/minecraft/resourceEvidenceCoordinator.js";
import { ResourceEvidenceClient } from "../../src/minecraft/resourceEvidenceClient.js";
import { ResourceEvidenceLedger } from "../../src/resources/resourceEvidenceLedger.js";
import { OperationWriterFence } from "../../src/minecraft/operationWriterFence.js";
import { ServerInventoryMirror } from "../../src/minecraft/serverInventoryMirror.js";
import {
  MineflayerResourceReader,
  type ResourceReaderBot,
} from "../../src/minecraft/mineflayerResourceReader.js";
import {
  decodeEvidenceRequest,
  encodeEvidenceResponse,
  type EvidenceRequest,
} from "../../src/minecraft/resourceEvidenceProtocol.js";
import { createInventoryView } from "../../src/resources/recipeQuery.js";
import type { Bot } from "mineflayer";
import type {
  InventoryView,
  ResourceGoal,
  ResourceReadPort,
} from "../../src/resources/resourceTypes.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

const harnesses: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
const evidenceCleanups: (() => void)[] = [];
const legacyRoots: string[] = [];
afterEach(async () => {
  await teardownCompanionHarnesses(harnesses.splice(0));
  for (const cleanup of evidenceCleanups.splice(0)) cleanup();
  for (const root of legacyRoots.splice(0)) await rm(root, { recursive: true, force: true });
  vi.useRealTimers();
});

const resourceGoal: ResourceGoal = {
  itemName: "bread",
  count: 3,
  origin: "have",
  maintenance: "restore_crop",
};
const craftActions = [
  "get_inventory",
  "get_state",
  "find_blocks",
  "move_to",
  "dig_block",
  "place_block",
  "collect_dropped",
  "craft_item",
];
const task = (goal: ResourceGoal = resourceGoal) => ({
  goal: "取得三块面包",
  resourceGoal: goal,
  allowedActions: craftActions,
  requestedLimits: {},
});
const decision = (kind: string, nextTask: unknown = task()) =>
  JSON.stringify({ kind, naturalReply: null, task: nextTask, memoryCandidates: [] });
const completed = JSON.stringify({
  reply: "全部完成了",
  status: "completed",
  memoryCandidates: [],
});
const readyMaintenance = {
  invalidateActiveActions: () => undefined,
  view: async () => ({
    status: "ready" as const,
    outstandingPlots: 0,
    restoredPlots: 0,
    needsInspection: 0,
    reasonCodes: [],
  }),
};
const freshInventory = (): InventoryView => ({
  items: [{ name: "bread", count: 3 }],
  equipment: [],
  complete: true,
  observedAt: new Date().toISOString(),
});
function inventoryReader(inventory: ResourceReadPort["inventory"]): ResourceReadPort {
  const unavailable = async (): Promise<never> => {
    throw new Error("RESOURCE_QUERY_UNAVAILABLE");
  };
  return {
    bindTurn: () => undefined,
    assertSearchPage: () => undefined,
    searchResources: unavailable,
    inspectCandidate: unavailable,
    assessResources: unavailable,
    recipes: unavailable,
    craftingPlan: unavailable,
    inventory,
    invalidate: () => undefined,
    close: () => undefined,
  };
}

/** Real client/writer/mirror/reader/coordinator; only the remote server and SDK are controlled. */
function serverEvidence(held: number, made = 3) {
  let current = true;
  let seq = 0;
  const requests: EvidenceRequest[] = [];
  const transport = Object.assign(new EventEmitter(), {
    write(name: string, packet: any) {
      if (name !== "custom_payload") return;
      const request = decodeEvidenceRequest(packet.data);
      requests.push(request);
      const inventory = {
        slots: Array.from({ length: 41 }, (_, slot) =>
          slot === 10 && held > 0 ? { name: "minecraft:bread", count: held } : null,
        ),
        menu: "inventory" as const,
        grid: [null, null, null, null],
        cursor: null,
        complete: true,
      };
      transport.emit("custom_payload", {
        channel: packet.channel,
        data: encodeEvidenceResponse({
          v: 1,
          rid: request.rid,
          kind: request.kind,
          seq: String(++seq),
          status: "ready",
          epoch: {
            session: "11111111-1111-4111-8111-111111111111",
            world: "22222222-2222-4222-8222-222222222222",
          },
          ...(request.op ? { op: request.op } : {}),
          ...(request.kind === "hello"
            ? { capabilities: { inventory: true, craftPickup: true } }
            : {}),
          ...(request.kind === "snapshot" ? { inventory } : {}),
          ...(request.kind === "seal"
            ? {
                inventory,
                craft: {
                  verified: true,
                  takes: [{ takeId: "1", itemName: "minecraft:bread", usableCount: made }],
                },
              }
            : {}),
        }),
      });
    },
  });
  const writers = new OperationWriterFence(transport, {
    now: Date.now,
    isSessionCurrent: () => current,
    onRejectedWrite: () => {},
  });
  const client = new ResourceEvidenceClient(transport, {
    now: Date.now,
    isCurrent: () => current,
    revision: () => writers.revision(),
  });
  const coordinator = new ResourceEvidenceCoordinator({
    client,
    writers,
    ledger: new ResourceEvidenceLedger({ client, now: Date.now }),
    isSessionCurrent: () => current,
    now: Date.now,
  });
  const bot = Object.assign(new EventEmitter(), {
    _client: transport,
    world: new EventEmitter(),
    registry: createRequire(import.meta.url)("minecraft-data")("1.21.5"),
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: {},
  }) as unknown as ResourceReaderBot;
  const mirror = new ServerInventoryMirror(bot, writers, client);
  const reader = new MineflayerResourceReader(bot, () => current, mirror, client);
  evidenceCleanups.push(() => {
    current = false;
    reader.close();
    mirror.close();
    client.close();
    writers.close();
  });
  return {
    coordinator,
    reader,
    requests,
    setInventoryAndYield(inventoryCount: number, crafted: number) {
      held = inventoryCount;
      made = crafted;
    },
    craft: async () => {
      transport.write("window_click", {});
    },
  };
}

describe("production resource completion boundaries (automated)", () => {
  it.each(["stale", "indeterminate"] as const)(
    "does not confirm completion from a released cache after %s reinstatement without any preview on the new task",
    async (outcome) => {
      const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-legacy-completion-"));
      legacyRoots.push(rootDirectory);
      const scope = "save-v1:11111111-1111-8111-8111-111111111111:minecraft:overworld";
      await writeFile(
        join(rootDirectory, "crop-maintenance.json"),
        JSON.stringify({
          schemaVersion: 1,
          revision: 1,
          updatedAt: "2026-10-19T00:00:00.000Z",
          value: [
            {
              id: "synthetic-old-row",
              worldId: "synthetic-old-world",
              plot: { x: 0, y: 64, z: 0 },
              sourceGoalId: "old-synthetic-goal",
              status: "needs_replant",
              revision: 1,
              updatedAt: "2026-10-19T00:00:00.000Z",
            },
          ],
        }),
      );
      let armed = false;
      let epoch = 0;
      const repository = new MaintenanceRepository({
        rootDirectory,
        fileIo: {
          ...nodeAtomicJsonFileIo,
          rename: async (source, destination) => {
            await nodeAtomicJsonFileIo.rename(source, destination);
            if (!armed || !destination.endsWith("crop-maintenance-v2.json")) return;
            if (outcome === "indeterminate")
              throw new Error("synthetic lost publication acknowledgement");
            epoch++;
          },
        },
      });
      const coordinator = new MaintenanceCoordinator({
        store: repository,
        legacyRepository: repository,
        isWorldCurrent: () => true,
        legacyReviewAuthority: () => {
          const captured = epoch;
          return {
            currentScope: scope,
            ownerRevision: 1,
            assertCurrent: () => {
              if (captured !== epoch) throw new Error("synthetic authority retired");
            },
          };
        },
      });
      await coordinator.refreshMaintenanceView(() => undefined);
      const port = coordinator.legacyReview();
      const unresolved = await port.preview({});
      if (unresolved.status !== "ready") throw new Error("fixture needs legacy row");
      expect(
        (
          await port.commit({
            previewId: unresolved.previewId,
            rowToken: unresolved.rows[0]!.rowToken,
            decision: "release_legacy",
            acknowledgement: "released_is_not_restored",
          })
        ).status,
      ).toBe("applied");
      expect(coordinator.snapshot(scope).status).toBe("ready");
      const released = await port.preview({});
      if (released.status !== "ready") throw new Error("fixture needs released row");
      armed = true;
      expect(
        (
          await port.commit({
            previewId: released.previewId,
            rowToken: released.rows[0]!.rowToken,
            decision: "reinstate_blocking",
            acknowledgement: "blocking_will_return",
          })
        ).status,
      ).toBe(outcome === "stale" ? "committed_stale" : "indeterminate");
      expect(coordinator.snapshot(scope).status).toBe("unavailable");
      // Exercise the real model-summary and final-verification consumers with the
      // real coordinator's dirty latch, not a hard-coded unavailable view.
      const h = await createCompanionHarness({
        intentResponses: [decision("start_task")],
        executionResponses: [completed],
        deferredTurns: [0],
        resourceMaintenance: {
          invalidateActiveActions: () => coordinator.invalidateActiveActions(),
          view: async () => coordinator.snapshot(scope),
        },
      });
      harnesses.push(h);
      h.minecraft.resourceReader = inventoryReader(async () => freshInventory());
      await h.start();
      await h.emitOwnerText("取得三块面包");
      await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
      h.codex.releaseTurnResultFor("execution", 0);
      await h.untilExecutionSettled();
      expect(h.autonomy.goalsCompleted).toBe(0);
      expect(h.taskTerminalReasons).toContain("failed");
      expect(h.minecraft.chatLog).toContain(
        "材料已经取得，但维护状态暂时无法核实，不能确认全部完成。",
      );
      expect(JSON.parse((await h.state.load()).unfinishedTaskSummary!).verification).toMatchObject({
        status: "partial",
        itemGoalMet: true,
        maintenanceGoalMet: false,
      });
      await coordinator.refreshMaintenanceView(() => undefined);
      expect(coordinator.snapshot(scope)).toMatchObject({
        status: "unavailable",
        reasonCodes: ["RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED"],
      });
      expect(h.minecraft.calls.some((call) => call.method === "harvestCrop")).toBe(false);
    },
  );
  it.each([
    { made: 3, requested: 3, origin: "self_craft" as const, held: 3, debt: 0, completed: true },
    { made: 3, requested: 3, origin: "self_craft" as const, held: 2, debt: 0, completed: false },
    { made: 3, requested: 3, origin: "self_craft" as const, held: 3, debt: 1, completed: false },
    { made: 1, requested: 1, origin: "self_craft" as const, held: 3, debt: 0, completed: false },
    { made: 1, requested: 1, origin: "have" as const, held: 3, debt: 0, completed: true },
  ])(
    "consumes exact server-attributed output but keeps fresh holdings/restoration independent %#",
    async (input) => {
      const evidence = serverEvidence(input.held, input.made);
      const bind = vi.spyOn(evidence.coordinator, "bindGoal");
      const h = await createCompanionHarness({
        resourceEvidence: evidence.coordinator,
        intentResponses: [decision("start_task", task({ ...resourceGoal, origin: input.origin }))],
        executionResponses: [completed],
        deferredTurns: [0],
        resourceMaintenance: {
          ...readyMaintenance,
          view: async () => ({
            status: "ready",
            outstandingPlots: input.debt,
            restoredPlots: 0,
            needsInspection: 0,
            reasonCodes: [],
          }),
        },
      });
      harnesses.push(h);
      h.minecraft.resourceReader = evidence.reader;
      h.minecraft.craftItem = evidence.craft;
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
              { kind: "craft_item", itemName: "bread", count: input.requested, summary: "制作" },
            ],
          })
        ).isError,
      ).not.toBe(true);
      await h.actionRunner.waitForIdle();
      expect(evidence.requests.filter((request) => request.kind === "seal")).toHaveLength(1);
      expect(evidence.coordinator.confirmedCraftCount(bind.mock.results[0]!.value, "bread")).toBe(
        input.made,
      );
      h.codex.releaseTurnResultFor("execution", 0);
      await h.untilExecutionSettled();
      expect(h.autonomy.goalsCompleted).toBe(input.completed ? 1 : 0);
      expect(evidence.requests.some((request) => request.kind === "snapshot")).toBe(true);
      expect(h.minecraft.chatLog.includes("已确认完成材料目标，相关维护也已核实。")).toBe(
        input.completed,
      );
    },
  );

  it.each([false, true])(
    "carries only the original craft receipts through a quantity edit (migration rejected: %s)",
    async (rejectMigration) => {
      const evidence = serverEvidence(2, 2);
      const bind = vi.spyOn(evidence.coordinator, "bindGoal");
      const revise = vi.spyOn(evidence.coordinator, "reviseGoalQuantity");
      if (rejectMigration)
        revise.mockImplementationOnce(() => {
          throw new Error("RESOURCE_EVIDENCE_STALE");
        });
      const old = {
        ...task({ ...resourceGoal, count: 6, origin: "self_craft" }),
        goal: "亲手做六块面包",
      };
      const revised = task({ ...resourceGoal, origin: "self_craft" });
      const h = await createCompanionHarness({
        resourceEvidence: evidence.coordinator,
        intentResponses: [decision("start_task", old), decision("continue_task", revised)],
        deferredTurns: [0, 1, 2],
        resourceMaintenance: readyMaintenance,
      });
      harnesses.push(h);
      h.minecraft.resourceReader = evidence.reader;
      h.minecraft.craftItem = evidence.craft;
      await h.start();
      const make = async (index: number, count: number) => {
        const turnLease = h.budgetLeases[index];
        await h.executeRawTool("minecraft_get_state", { turnLease });
        const result = await h.executeRawTool("minecraft_enqueue_actions", {
          turnLease,
          actions: [{ kind: "craft_item", itemName: "bread", count, summary: "制作面包" }],
        });
        expect(result.isError).not.toBe(true);
        await h.actionRunner.waitForIdle();
      };
      await h.emitOwnerText("亲手做六块面包");
      await h.untilCodexTurns(1);
      await make(0, 2);
      const original = h.service.resourceExecutionContext()!;
      const scope = bind.mock.results[0]!.value;
      expect(evidence.coordinator.confirmedCraftCount(scope, "bread")).toBe(2);

      await h.emitOwnerText("改成总共三块");
      await h.untilIntentSettled();
      expect(revise).toHaveBeenCalledOnce();
      expect(evidence.coordinator.isCurrentGoal(scope)).toBe(false);
      if (rejectMigration) {
        expect(h.taskController.current()).toBeNull();
        expect(h.codex.turnsFor("execution")).toHaveLength(1);
        await h.untilChat("我无法核实改数量前的制作记录，先停下了，避免重复制作。");
        expect(evidence.requests.filter((r) => r.kind === "seal")).toHaveLength(1);
        return;
      }
      await h.untilCodexTurns(2);
      const next = revise.mock.results[0]!.value;
      expect(next).not.toBe(scope);
      const after = h.service.resourceExecutionContext()!;
      expect(after.taskLease).toEqual(original.taskLease);
      expect(after.deadlineAt).toBe(original.deadlineAt);
      expect(after.remainingBudget.toolCalls).toBeLessThanOrEqual(
        original.remainingBudget.toolCalls,
      );
      expect(h.codex.turnsFor("execution")[1]!.text).toContain("还需 1");
      expect(evidence.coordinator.confirmedCraftCount(next, "bread")).toBe(2);
      evidence.setInventoryAndYield(3, 1);
      await make(1, 1);
      // The owner amendment suspended the runner. Only the accepted replan may
      // resume it, then completion triggers another turn to check the outcome.
      h.codex.releaseTurnResultFor(
        "execution",
        1,
        JSON.stringify({ status: "active", reply: "", memoryCandidates: [] }),
      );
      await h.untilCodexTurns(3);
      expect(evidence.coordinator.confirmedCraftCount(next, "bread")).toBe(3);
      h.codex.releaseTurnResultFor("execution", 2, completed);
      await h.untilExecutionSettled();
      expect(evidence.requests.filter((r) => r.kind === "seal")).toHaveLength(2);
      expect(h.autonomy.goalsCompleted).toBe(1);
      expect(evidence.coordinator.isCurrentGoal(next)).toBe(false);
    },
  );

  it("preserves server craft credit, original deadline and cumulative budget across same-goal model turns", async () => {
    const evidence = serverEvidence(3);
    const bind = vi.spyOn(evidence.coordinator, "bindGoal");
    const selfTask = task({ ...resourceGoal, origin: "self_craft" });
    const h = await createCompanionHarness({
      resourceEvidence: evidence.coordinator,
      intentResponses: [decision("start_task", selfTask), decision("continue_task", selfTask)],
      executionResponses: [
        JSON.stringify({ reply: "", status: "active", memoryCandidates: [] }),
        completed,
      ],
      deferredTurns: [0, 1],
      resourceMaintenance: readyMaintenance,
    });
    harnesses.push(h);
    h.minecraft.resourceReader = evidence.reader;
    h.minecraft.craftItem = evidence.craft;
    await h.start();
    await h.emitOwnerText("亲自制作三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    const turnLease = h.budgetLeases[0];
    await h.executeRawTool("minecraft_get_state", { turnLease });
    expect(
      (
        await h.executeRawTool("minecraft_enqueue_actions", {
          turnLease,
          actions: [{ kind: "craft_item", itemName: "bread", count: 3, summary: "制作" }],
        })
      ).isError,
    ).not.toBe(true);
    await h.actionRunner.waitForIdle();
    const original = h.service.resourceExecutionContext()!;
    const taskBefore = h.taskController.current()!;
    expect(original.deadlineAt).toBe(
      taskBefore.lease.startedAt + taskBefore.disclosure.limits.maxDurationMs,
    );
    await h.emitOwnerText("继续原任务并核对完成情况");
    await h.untilIntentSettled();
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(2));
    const after = h.service.resourceExecutionContext()!;
    expect(after.taskLease).toEqual(original.taskLease);
    expect(after.deadlineAt).toBe(original.deadlineAt);
    expect(after.remainingBudget.toolCalls).toBeLessThanOrEqual(original.remainingBudget.toolCalls);
    expect(evidence.coordinator.confirmedCraftCount(bind.mock.results[0]!.value, "bread")).toBe(3);
    // FakeCodex consumes configured responses at release, not at send; turn0
    // was superseded without consuming its active result.
    h.codex.releaseTurnResultFor("execution", 1, completed);
    await h.untilExecutionSettled();
    expect(evidence.requests.filter((request) => request.kind === "seal")).toHaveLength(1);
    expect(h.autonomy.goalsCompleted).toBe(1);
    expect(h.minecraft.chatLog).toContain("已确认完成材料目标，相关维护也已核实。");
    expect(evidence.coordinator.confirmedCraftCount(bind.mock.results[0]!.value, "bread")).toBe(0);
  });

  it("preserves attributed output across trusted owner question/answer without renewing task time or calls", async () => {
    const evidence = serverEvidence(3);
    const bind = vi.spyOn(evidence.coordinator, "bindGoal");
    const selfTask = {
      ...task({ ...resourceGoal, origin: "self_craft" }),
      allowedActions: [...craftActions, "ask_owner"],
    };
    const h = await createCompanionHarness({
      resourceEvidence: evidence.coordinator,
      intentResponses: [
        decision("start_task", selfTask),
        JSON.stringify({ kind: "answer_question", reply: null }),
      ],
      executionResponses: [
        JSON.stringify({ reply: "", status: "waiting_owner", memoryCandidates: [] }),
        completed,
      ],
      deferredTurns: [0, 1],
      resourceMaintenance: readyMaintenance,
    });
    harnesses.push(h);
    h.minecraft.resourceReader = evidence.reader;
    h.minecraft.craftItem = evidence.craft;
    await h.start();
    await h.emitOwnerText("亲自制作三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    const turnLease = h.budgetLeases[0];
    await h.executeRawTool("minecraft_get_state", { turnLease });
    await h.executeRawTool("minecraft_enqueue_actions", {
      turnLease,
      actions: [{ kind: "craft_item", itemName: "bread", count: 3, summary: "制作" }],
    });
    await h.actionRunner.waitForIdle();
    const before = h.service.resourceExecutionContext()!;
    const scope = bind.mock.results[0]!.value;
    expect(
      (
        await h.executeRawTool("minecraft_ask_owner", {
          turnLease,
          purpose: "material_help",
          question: "还需要其他材料吗？",
        })
      ).isError,
    ).not.toBe(true);
    expect(evidence.coordinator.confirmedCraftCount(scope, "bread")).toBe(3);
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    await h.emitOwnerText("不需要了，核对原任务就好");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(2));
    const after = h.service.resourceExecutionContext()!;
    expect(after.taskLease).toEqual(before.taskLease);
    expect(after.deadlineAt).toBe(before.deadlineAt);
    expect(after.remainingBudget.toolCalls).toBeLessThan(before.remainingBudget.toolCalls);
    expect(evidence.coordinator.confirmedCraftCount(scope, "bread")).toBe(3);
    h.codex.releaseTurnResultFor("execution", 1);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(1);
  });

  it.each(["stop", "world", "owner", "disconnect", "restart"] as const)(
    "retires real goal credit on production %s lifecycle without persisting it",
    async (boundary) => {
      const evidence = serverEvidence(3);
      const bind = vi.spyOn(evidence.coordinator, "bindGoal");
      const h = await createCompanionHarness({
        resourceEvidence: evidence.coordinator,
        intentResponses: [decision("start_task", task({ ...resourceGoal, origin: "self_craft" }))],
        executionResponses: [JSON.stringify({ reply: "", status: "active", memoryCandidates: [] })],
        deferredTurns: [0],
        resourceMaintenance: readyMaintenance,
      });
      harnesses.push(h);
      h.minecraft.resourceReader = evidence.reader;
      h.minecraft.craftItem = evidence.craft;
      await h.start();
      await h.emitOwnerText("亲自制作三块面包");
      await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
      const turnLease = h.budgetLeases[0];
      await h.executeRawTool("minecraft_get_state", { turnLease });
      await h.executeRawTool("minecraft_enqueue_actions", {
        turnLease,
        actions: [{ kind: "craft_item", itemName: "bread", count: 3, summary: "制作" }],
      });
      await h.actionRunner.waitForIdle();
      const scope = bind.mock.results[0]!.value;
      expect(evidence.coordinator.confirmedCraftCount(scope, "bread")).toBe(3);
      if (boundary === "stop") h.executor.stopAll();
      else if (boundary === "restart") await h.restart();
      else if (boundary === "owner")
        h.service.ownerIdentityChanged({
          revision: 2,
          ownerUsername: "TestOwner",
          configured: true,
          presence: "online",
        });
      else h.minecraft.emit({ kind: boundary === "world" ? "world_changed" : "disconnected" });
      await vi.waitFor(() => expect(h.taskController.current()).toBeNull());
      expect(evidence.coordinator.confirmedCraftCount(scope, "bread")).toBe(0);
      h.codex.releaseTurnResultFor("execution", 0);
      expect(h.autonomy.goalsCompleted).toBe(0);
      expect(JSON.stringify(await h.state.load())).not.toMatch(
        /confirmedCraftCount|operationId|takeId/,
      );
    },
  );
  it("does not revive A's origin credit after production help B completes and A is replanned", async () => {
    const evidence = serverEvidence(3);
    const bind = vi.spyOn(evidence.coordinator, "bindGoal");
    const h = await createCompanionHarness({
      resourceEvidence: evidence.coordinator,
      intentResponses: [
        decision("start_task", task({ ...resourceGoal, origin: "self_craft" })),
        decision("priority_task", {
          goal: "优先查看状态",
          allowedActions: ["get_state"],
          requestedLimits: {},
        }),
      ],
      executionResponses: [],
      deferredTurns: [0, 1, 2],
      resourceMaintenance: readyMaintenance,
    });
    harnesses.push(h);
    h.minecraft.resourceReader = evidence.reader;
    h.minecraft.craftItem = evidence.craft;
    await h.start();
    await h.emitOwnerText("亲自制作三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    const turnLease = h.budgetLeases[0];
    await h.executeRawTool("minecraft_get_state", { turnLease });
    await h.executeRawTool("minecraft_enqueue_actions", {
      turnLease,
      actions: [{ kind: "craft_item", itemName: "bread", count: 3, summary: "制作" }],
    });
    await h.actionRunner.waitForIdle();
    const firstScope = bind.mock.results[0]!.value;
    expect(evidence.coordinator.confirmedCraftCount(firstScope, "bread")).toBe(3);
    await h.emitOwnerText("先帮我查看状态再回来继续");
    await h.untilIntentSettled();
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(2));
    expect(evidence.coordinator.confirmedCraftCount(firstScope, "bread")).toBe(0);
    h.codex.releaseTurnResultFor("execution", 1, completed);
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(3));
    const resumedScope = bind.mock.results[1]!.value;
    expect(resumedScope).not.toBe(firstScope);
    expect(evidence.coordinator.confirmedCraftCount(resumedScope, "bread")).toBe(0);
    h.codex.releaseTurnResultFor("execution", 2, completed);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(1); // Help only; the replanned self-craft A is unverified.
    expect(h.minecraft.chatLog).toContain("当前已有材料，但尚未核实本次亲自制作完成。");
  });

  it("does not count SDK-predicted crafting output as actual self-crafted server quantity", async () => {
    const require = createRequire(import.meta.url);
    const registry = require("minecraft-data")("1.21.5");
    const Item = require("prismarine-item")("1.21.5");
    const inventory = require("prismarine-windows")("1.21.5").createWindow(
      0,
      "minecraft:inventory",
      "craft-fixture",
    ) as Bot["inventory"];
    inventory.updateSlot(9, new Item(registry.itemsByName.oak_log.id, 1));
    inventory.updateSlot(10, new Item(registry.itemsByName.oak_planks.id, 2));
    let predictedOutput = 0;
    const sdkBot = {
      registry,
      inventory,
      clickWindow: async (slot: number, mouseButton: number, mode: number) => {
        inventory.acceptClick({ slot, mouseButton, mode }, 0);
      },
      putSelectedItemRange: async () => {
        expect(inventory.selectedItem).toBeNull();
      },
      putAway: async (slot: number) => {
        expect(slot).toBe(0);
        predictedOutput = inventory.slots[0]!.count;
        // Controlled server result differs from the unverified SDK registry: 1 produced,
        // plus 2 pre-existing/gifted. Real SDK craft.js has already predicted 4 in slot0.
        inventory.updateSlot(0, Item.fromNotch(Item.toNotch(null)));
        inventory.updateSlot(10, new Item(registry.itemsByName.oak_planks.id, 3));
      },
    } as unknown as Bot;
    require("mineflayer/lib/plugins/craft.js")(sdkBot);
    const recipe = sdkBot.recipesAll(registry.itemsByName.oak_planks.id, null, null)[0]!;
    expect(recipe.result.count).toBe(4);
    const h = await createCompanionHarness({
      intentResponses: [
        decision(
          "start_task",
          task({ itemName: "oak_planks", count: 3, origin: "self_craft", maintenance: "none" }),
        ),
      ],
      executionResponses: [completed],
      deferredTurns: [0],
      resourceMaintenance: readyMaintenance,
    });
    harnesses.push(h);
    h.minecraft.resourceReader = inventoryReader(async () => createInventoryView(inventory));
    h.minecraft.craftItem = async (_name, requested, signal) => {
      signal.throwIfAborted();
      await sdkBot.craft(recipe, Math.ceil(requested / recipe.result.count));
    };
    await h.start();
    await h.emitOwnerText("亲自制作三块木板");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    const turnLease = h.budgetLeases[0];
    await h.executeRawTool("minecraft_get_state", { turnLease });
    const queued = await h.executeRawTool("minecraft_enqueue_actions", {
      turnLease,
      actions: [{ kind: "craft_item", itemName: "oak_planks", count: 3, summary: "制作" }],
    });
    expect(queued.isError).not.toBe(true);
    await h.actionRunner.waitForIdle();
    expect(predictedOutput).toBe(4);
    expect(createInventoryView(inventory).items).toContainEqual({ name: "oak_planks", count: 3 });
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(0);
    expect(h.minecraft.chatLog).toContain("当前已有材料，但尚未核实本次亲自制作完成。");
  });
  it("enforces the original elapsed deadline before its delayed timer callback runs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createCompanionHarness({
      intentResponses: [
        // Leave a second for model admission in addition to the mandatory settlement reserve.
        decision("start_task", { ...task(), requestedLimits: { maxDurationMs: 2000 } }),
      ],
      executionResponses: [completed],
      deferredTurns: [0],
      resourceMaintenance: readyMaintenance,
    });
    harnesses.push(h);
    h.minecraft.resourceReader = inventoryReader(async () => {
      const current = h.taskController.current()!;
      vi.setSystemTime(current.lease.startedAt + current.disclosure.limits.maxDurationMs);
      return freshInventory();
    });
    await h.start();
    await h.emitOwnerText("取得三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(0);
    expect(h.minecraft.chatLog).not.toContain("已确认完成材料目标，相关维护也已核实。");
    expect(h.taskTerminalReasons).toContain("timeout");
  });
  it.each([
    { held: 0, debt: 0 },
    { held: 3, debt: 1 },
    { held: 3, debt: 0 },
  ])(
    "does not persist model-origin completion claims as verified resource facts %#",
    async ({ held, debt }) => {
      const h = await createCompanionHarness({
        intentResponses: [decision("start_task")],
        executionResponses: [
          JSON.stringify({
            reply: "全部完成了",
            status: "completed",
            memoryCandidates: [
              {
                category: "experience",
                summary: "这次烘焙任务已达成且农田恢复完毕",
                importance: 4,
              },
            ],
          }),
        ],
        deferredTurns: [0],
        resourceMaintenance: {
          invalidateActiveActions: () => undefined,
          view: async () => ({
            status: "ready",
            outstandingPlots: debt,
            restoredPlots: 0,
            needsInspection: 0,
            reasonCodes: [],
          }),
        },
      });
      harnesses.push(h);
      h.minecraft.resourceReader = inventoryReader(async () => ({
        ...freshInventory(),
        items: held === 0 ? [] : [{ name: "bread", count: held }],
      }));
      await h.start();
      await h.emitOwnerText("取得三块面包");
      await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
      h.codex.releaseTurnResultFor("execution", 0);
      await h.untilExecutionSettled();
      expect(h.autonomy.goalsCompleted).toBe(held === 3 && debt === 0 ? 1 : 0);
      expect(await h.memories.list()).toEqual([]);
      expect(h.minecraft.chatLog).not.toContain("全部完成了");
    },
  );
  it("fences a task terminal in the final verifier-return microtask gap", async () => {
    let verifying = false;
    const h = await createCompanionHarness({
      intentResponses: [decision("start_task")],
      executionResponses: [completed],
      deferredTurns: [0],
      resourceMaintenance: {
        invalidateActiveActions: () => undefined,
        view: async () => {
          if (verifying)
            queueMicrotask(() => queueMicrotask(() => h.taskController.stop("failed")));
          return {
            status: "ready",
            outstandingPlots: 0,
            restoredPlots: 0,
            needsInspection: 0,
            reasonCodes: [],
          };
        },
      },
    });
    harnesses.push(h);
    h.minecraft.resourceReader = inventoryReader(async () => freshInventory());
    await h.start();
    await h.emitOwnerText("取得三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    verifying = true;
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(0);
    expect(h.minecraft.chatLog).not.toContain("已确认完成材料目标，相关维护也已核实。");
  });
  it("does not revive a partial summary when the task terminates during persistence", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision("start_task")],
      executionResponses: [completed],
      deferredTurns: [0],
      resourceMaintenance: {
        invalidateActiveActions: () => undefined,
        view: async () => ({
          status: "ready",
          outstandingPlots: 1,
          restoredPlots: 0,
          needsInspection: 0,
          reasonCodes: [],
        }),
      },
      gatedStateSaves: [0],
    });
    harnesses.push(h);
    h.minecraft.resourceReader = inventoryReader(async () => freshInventory());
    await h.start();
    await h.emitOwnerText("取得三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilStateSave(0);
    h.taskController.stop("failed");
    h.releaseStateSave(0);
    await h.untilExecutionSettled();
    expect((await h.state.load()).unfinishedTaskSummary).toBeNull();
    expect(h.autonomy.goalsCompleted).toBe(0);
  });
  it("does not invent SDK craft receipts for the current or subsequent goal", async () => {
    const selfCraftTask = task({ ...resourceGoal, origin: "self_craft" });
    const h = await createCompanionHarness({
      intentResponses: [
        decision("start_task", selfCraftTask),
        decision("start_task", selfCraftTask),
      ],
      executionResponses: [completed, completed],
      deferredTurns: [0, 1],
      resourceMaintenance: readyMaintenance,
    });
    harnesses.push(h);
    h.minecraft.resourceReader = inventoryReader(async () => freshInventory());
    await h.start();
    await h.emitOwnerText("親自制作三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    const firstTask = h.taskController.current()!.id;
    const turnLease = h.budgetLeases[0];
    await h.executeRawTool("minecraft_get_state", { turnLease });
    expect(
      (
        await h.executeRawTool("minecraft_enqueue_actions", {
          turnLease,
          actions: [{ kind: "craft_item", itemName: "bread", count: 3, summary: "制作" }],
        })
      ).isError,
    ).not.toBe(true);
    await h.actionRunner.waitForIdle();
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(0);
    await h.emitOwnerText("再親自制作三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(2));
    expect(h.taskController.current()!.id).not.toBe(firstTask);
    h.codex.releaseTurnResultFor("execution", 1);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(0);
    expect(h.minecraft.chatLog).toContain("当前已有材料，但尚未核实本次亲自制作完成。");
  });
  it("does not notify goal completion when the task terminates during outcome persistence", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision("start_task")],
      executionResponses: [completed],
      deferredTurns: [0],
      resourceMaintenance: readyMaintenance,
      gatedStateSaves: [0],
    });
    harnesses.push(h);
    h.minecraft.resourceReader = inventoryReader(async () => freshInventory());
    await h.start();
    await h.emitOwnerText("取得三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilStateSave(0);
    h.taskController.stop("failed");
    h.releaseStateSave(0);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(0);
    expect(h.taskTerminalReasons).toEqual(["failed"]);
  });
  it.each(["world", "owner", "stop", "deadline"] as const)(
    "does not report completion after %s changes during the fresh inventory read",
    async (boundary) => {
      let release!: () => void;
      let reached!: () => void;
      const entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const h = await createCompanionHarness({
        intentResponses: [decision("start_task")],
        executionResponses: [completed],
        deferredTurns: [0],
        resourceMaintenance: readyMaintenance,
        ownerIdentitySnapshot: {
          revision: 1,
          ownerUsername: "TestOwner",
          configured: true,
          presence: "online",
        },
      });
      harnesses.push(h);
      h.minecraft.resourceReader = inventoryReader(async () => {
        reached();
        await barrier;
        return freshInventory();
      });
      await h.start();
      await h.emitOwnerText("取得三块面包");
      await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
      h.codex.releaseTurnResultFor("execution", 0);
      await entered;
      if (boundary === "world") h.minecraft.emit({ kind: "world_changed" });
      else if (boundary === "owner")
        h.setOwnerIdentitySnapshot({
          revision: 2,
          ownerUsername: "OtherOwner",
          configured: true,
          presence: "online",
        });
      else if (boundary === "stop") h.taskController.stop("owner_stop");
      else h.fireTaskDeadline();
      release();
      await h.untilExecutionSettled();
      expect(h.autonomy.goalsCompleted).toBe(0);
      expect(h.minecraft.chatLog).not.toContain("全部完成了");
      expect(h.minecraft.chatLog).not.toContain("已确认完成材料目标，相关维护也已核实。");
    },
  );

  it.each(["unavailable", "stale", "incomplete"] as const)(
    "keeps %s postcondition evidence unverified or partial",
    async (condition) => {
      const h = await createCompanionHarness({
        intentResponses: [decision("start_task")],
        executionResponses: [completed],
        deferredTurns: [0],
        resourceMaintenance:
          condition === "unavailable"
            ? {
                invalidateActiveActions: () => undefined,
                view: async () => ({
                  status: "unavailable",
                  outstandingPlots: 0,
                  restoredPlots: 0,
                  needsInspection: 0,
                  reasonCodes: ["RESOURCE_MAINTENANCE_UNAVAILABLE"],
                }),
              }
            : readyMaintenance,
      });
      harnesses.push(h);
      h.minecraft.resourceReader = inventoryReader(async () => ({
        ...freshInventory(),
        ...(condition === "stale" ? { observedAt: new Date(0).toISOString() } : {}),
        complete: condition !== "incomplete",
      }));
      await h.start();
      await h.emitOwnerText("取得三块面包");
      await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
      h.codex.releaseTurnResultFor("execution", 0);
      await h.untilExecutionSettled();
      expect(h.autonomy.goalsCompleted).toBe(0);
      expect(h.taskTerminalReasons).toContain("failed");
      const summary = JSON.parse((await h.state.load()).unfinishedTaskSummary!);
      expect(summary.verification).toMatchObject({
        status: condition === "unavailable" ? "partial" : "unverified",
        maintenanceGoalMet:
          condition !== "unavailable" && condition !== "stale" && condition !== "incomplete",
      });
      if (condition === "unavailable")
        expect(h.minecraft.chatLog).toContain(
          "材料已经取得，但维护状态暂时无法核实，不能确认全部完成。",
        );
    },
  );

  it.each([
    { itemName: "oak_planks", count: 3 },
    { itemName: "bread", count: 2 },
  ])(
    "does not credit a different or insufficient craft to the requested goal %#",
    async (craft) => {
      const h = await createCompanionHarness({
        intentResponses: [decision("start_task", task({ ...resourceGoal, origin: "self_craft" }))],
        executionResponses: [completed],
        deferredTurns: [0],
        resourceMaintenance: readyMaintenance,
      });
      harnesses.push(h);
      h.minecraft.resourceReader = inventoryReader(async () => freshInventory());
      await h.start();
      await h.emitOwnerText("亲自制作三块面包");
      await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
      const turnLease = h.budgetLeases[0];
      await h.executeRawTool("minecraft_get_state", { turnLease });
      const result = await h.executeRawTool("minecraft_enqueue_actions", {
        turnLease,
        actions: [{ kind: "craft_item", ...craft, summary: "制作" }],
      });
      expect(result.isError).not.toBe(true);
      await h.actionRunner.waitForIdle();
      h.codex.releaseTurnResultFor("execution", 0);
      await h.untilExecutionSettled();
      expect(h.autonomy.goalsCompleted).toBe(0);
      expect(h.minecraft.chatLog).toContain("当前已有材料，但尚未核实本次亲自制作完成。");
    },
  );

  it.each([
    undefined,
    { ...resourceGoal, count: 2 },
    { ...resourceGoal, origin: "self_craft" as const },
    { ...resourceGoal, maintenance: "none" as const },
  ])(
    "inherits an omitted resource goal but rejects explicit continuation changes %#",
    async (nextGoal) => {
      const { resourceGoal: _oldGoal, ...continued } = task();
      const h = await createCompanionHarness({
        intentResponses: [
          decision("start_task"),
          decision("continue_task", {
            ...continued,
            ...(nextGoal ? { resourceGoal: nextGoal } : {}),
          }),
        ],
        executionResponses: [
          JSON.stringify({ reply: "", status: "active", memoryCandidates: [] }),
          completed,
        ],
        deferredTurns: [0, 1],
        resourceMaintenance: readyMaintenance,
      });
      harnesses.push(h);
      h.minecraft.resourceReader = inventoryReader(async () => freshInventory());
      await h.start();
      await h.emitOwnerText("取得三块面包");
      await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
      const original = h.taskController.current()!;
      await h.emitOwnerText("继续原任务");
      await h.untilIntentSettled();
      if (nextGoal === undefined) {
        await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(2));
        expect(h.taskController.current()?.disclosure.resourceGoal).toEqual(resourceGoal);
        h.codex.releaseTurnResultFor("execution", 1, completed);
        await h.untilExecutionSettled();
        expect(h.autonomy.goalsCompleted).toBe(1);
      } else {
        expect(h.codex.turnsFor("execution")).toHaveLength(1);
        expect(h.taskController.current()?.id).toBe(original.id);
        expect(h.taskController.current()?.disclosure.resourceGoal).toEqual(resourceGoal);
      }
    },
  );

  it("preserves unverified high-level evidence across restart without replaying actions or invented craft receipts", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision("start_task", task({ ...resourceGoal, origin: "self_craft" }))],
      executionResponses: [completed],
      deferredTurns: [0],
      resourceMaintenance: {
        invalidateActiveActions: () => undefined,
        view: async () => ({
          status: "ready",
          outstandingPlots: 1,
          restoredPlots: 0,
          needsInspection: 0,
          reasonCodes: [],
        }),
      },
    });
    harnesses.push(h);
    h.minecraft.resourceReader = inventoryReader(async () => freshInventory());
    await h.start();
    await h.emitOwnerText("亲自制作三块面包");
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(1));
    const turnLease = h.budgetLeases[0];
    await h.executeRawTool("minecraft_get_state", { turnLease });
    expect(
      (
        await h.executeRawTool("minecraft_enqueue_actions", {
          turnLease,
          actions: [{ kind: "craft_item", itemName: "bread", count: 3, summary: "制作" }],
        })
      ).isError,
    ).not.toBe(true);
    await h.actionRunner.waitForIdle();
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    const summary = (await h.state.load()).unfinishedTaskSummary!;
    expect(JSON.parse(summary)).toEqual({
      goal: "取得三块面包",
      resourceGoal: { ...resourceGoal, origin: "self_craft" },
      verification: { status: "unverified", itemGoalMet: false, maintenanceGoalMet: false },
    });
    expect(summary).not.toMatch(/lease|confirmedCraft|candidateId|position/);
    const crafts = h.minecraft.calls.filter((call) => call.method === "craftItem").length;
    await h.restart();
    expect(h.taskController.current()).toBeNull();
    expect(h.service.queueExecutionContext()).toBeNull();
    expect(h.minecraft.calls.filter((call) => call.method === "craftItem")).toHaveLength(crafts);
    expect(h.autonomy.goalsCompleted).toBe(0);
    expect((await h.state.load()).unfinishedTaskSummary).toBe(summary);
  });
  it("reports the same restoration snapshot used for the partial verdict", async () => {
    let verifying = false;
    let verificationReads = 0;
    const h = await createCompanionHarness({
      intentResponses: [
        JSON.stringify({
          kind: "start_task",
          naturalReply: null,
          task: {
            goal: "取得三块面包",
            resourceGoal: {
              itemName: "bread",
              count: 3,
              origin: "have",
              maintenance: "restore_crop",
            },
            allowedActions: ["get_inventory"],
            requestedLimits: {},
          },
          memoryCandidates: [],
        }),
      ],
      executionResponses: [
        JSON.stringify({ reply: "全部完成了", status: "completed", memoryCandidates: [] }),
      ],
      deferredTurns: [0],
      resourceMaintenance: {
        invalidateActiveActions: () => undefined,
        view: async () => ({
          status: "ready",
          outstandingPlots: verifying && verificationReads++ === 0 ? 1 : 0,
          restoredPlots: 0,
          needsInspection: 0,
          reasonCodes: [],
        }),
      },
    });
    harnesses.push(h);
    const unavailable = async (): Promise<never> => {
      throw new Error("RESOURCE_QUERY_UNAVAILABLE");
    };
    h.minecraft.resourceReader = {
      bindTurn: () => undefined,
      assertSearchPage: () => undefined,
      searchResources: unavailable,
      inspectCandidate: unavailable,
      assessResources: unavailable,
      recipes: unavailable,
      craftingPlan: unavailable,
      inventory: async () => ({
        items: [{ name: "bread", count: 3 }],
        equipment: [],
        complete: true,
        observedAt: new Date().toISOString(),
      }),
      invalidate: () => undefined,
      close: () => undefined,
    } satisfies ResourceReadPort;
    await h.start();
    await h.emitOwnerText("取得三块面包");
    await h.untilCodexTurns(1);
    verifying = true;
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(0);
    expect(h.minecraft.chatLog).toContain("材料已经取得，但还有1处补种或复查事项，尚未全部完成。");
    expect(h.minecraft.chatLog).not.toContain(
      "材料已经取得，但还有0处补种或复查事项，尚未全部完成。",
    );
  });
  it.each([
    {
      origin: "have",
      held: 0,
      debt: 0,
      craft: false,
      completed: false,
      reply: "还没有核实取得所需材料，不能确认完成。",
    },
    {
      origin: "have",
      held: 3,
      debt: 1,
      craft: false,
      completed: false,
      reply: "材料已经取得，但还有1处补种或复查事项，尚未全部完成。",
    },
    {
      origin: "self_craft",
      held: 3,
      debt: 0,
      craft: false,
      completed: false,
      reply: "当前已有材料，但尚未核实本次亲自制作完成。",
    },
    {
      origin: "self_craft",
      held: 0,
      debt: 0,
      craft: false,
      completed: false,
      reply: "还没有核实取得所需材料，不能确认完成。",
    },
    {
      origin: "self_craft",
      held: 2,
      debt: 0,
      craft: false,
      completed: false,
      reply: "还没有核实取得所需材料，不能确认完成。",
    },
    {
      origin: "self_craft",
      held: 3,
      debt: 0,
      craft: true,
      completed: false,
      reply: "当前已有材料，但尚未核实本次亲自制作完成。",
    },
    {
      origin: "have",
      held: 3,
      debt: 0,
      craft: false,
      completed: true,
      reply: "已确认完成材料目标，相关维护也已核实。",
    },
  ])("checks holdings/source/restoration instead of trusting model completed %#", async (input) => {
    const actions =
      input.origin === "self_craft"
        ? [
            "get_inventory",
            "get_state",
            "find_blocks",
            "move_to",
            "dig_block",
            "place_block",
            "collect_dropped",
            "craft_item",
          ]
        : ["get_inventory"];
    const h = await createCompanionHarness({
      intentResponses: [
        JSON.stringify({
          kind: "start_task",
          naturalReply: null,
          task: {
            goal: "取得三块面包",
            resourceGoal: {
              itemName: "bread",
              count: 3,
              origin: input.origin,
              maintenance: "restore_crop",
            },
            allowedActions: actions,
            requestedLimits: {},
          },
          memoryCandidates: [],
        }),
      ],
      executionResponses: [
        JSON.stringify({ reply: "全部完成了", status: "completed", memoryCandidates: [] }),
      ],
      deferredTurns: [0],
      resourceMaintenance: {
        invalidateActiveActions: () => undefined,
        view: async () => ({
          status: "ready",
          outstandingPlots: input.debt,
          restoredPlots: 0,
          needsInspection: 0,
          reasonCodes: [],
        }),
      },
    });
    harnesses.push(h);
    const unavailable = async (): Promise<never> => {
      throw new Error("RESOURCE_QUERY_UNAVAILABLE");
    };
    h.minecraft.resourceReader = {
      bindTurn: () => undefined,
      assertSearchPage: () => undefined,
      searchResources: unavailable,
      inspectCandidate: unavailable,
      assessResources: unavailable,
      recipes: unavailable,
      craftingPlan: unavailable,
      inventory: async () => ({
        items: input.held > 0 ? [{ name: "bread", count: input.held }] : [],
        equipment: [],
        complete: true,
        observedAt: new Date().toISOString(),
      }),
      invalidate: () => undefined,
      close: () => undefined,
    } satisfies ResourceReadPort;
    await h.start();
    await h.emitOwnerText("取得三块面包");
    await h.untilCodexTurns(1);
    if (input.craft) {
      const turnLease = h.budgetLeases[0];
      await h.executeRawTool("minecraft_get_state", { turnLease });
      const queued = await h.executeRawTool("minecraft_enqueue_actions", {
        turnLease,
        actions: [{ kind: "craft_item", itemName: "bread", count: 3, summary: "制作" }],
      });
      expect(queued.isError).not.toBe(true);
      await h.actionRunner.waitForIdle();
    }
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    expect(h.autonomy.goalsCompleted).toBe(input.completed ? 1 : 0);
    expect(h.minecraft.chatLog).toContain(input.reply);
    expect(h.minecraft.chatLog).not.toContain("全部完成了");
    expect(h.taskTerminalReasons).toContain(input.completed ? "completed" : "failed");
  });
});
