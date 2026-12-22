import { afterEach, expect, it } from "vitest";
import {
  createCompanionHarness,
  teardownCompanionHarnesses,
  type CompanionHarnessOptions,
} from "../support/companionHarness.js";

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));

async function setup(
  executionResponses: NonNullable<CompanionHarnessOptions["executionResponses"]>,
) {
  const errors: Array<{ event: string; code: unknown }> = [];
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    executionResponses,
    logger: {
      error: async (event, fields) => {
        errors.push({ event, code: fields?.code });
      },
    },
  });
  active.push(h);
  await h.start();
  h.mode.setMode("autonomous");
  return { h, errors };
}

it("keeps a rejected idle model turn in diagnostics and out of game and desktop chat", async () => {
  const { h, errors } = await setup([new Error("temporary request failure")]);
  const transcript = h.service.recentTranscript();
  await h.service.requestAutonomousTurn("autonomous_idle");

  expect(h.codex.turnsFor("intent")).toHaveLength(0);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
  expect(h.taskAuditEvents).toEqual(["task_started", "task_stopped:failed"]);
  expect(h.taskAuditPayloads[0]?.data).toMatchObject({
    expectedActionCategoryCount: 6,
    limits: { maxToolCalls: 8, maxBlockChanges: 0, maxDurationMs: 60_000 },
  });
  expect(h.taskController.current()).toBeNull();
  expect(h.budget.snapshot().active).toBe(false);
  expect(h.mode.snapshot().paused).toBe(false);
  expect(errors).toContainEqual({ event: "codex_task_failed", code: "Error" });
  expect(h.autonomy.proactiveMarks).toBe(0);
  expect(h.minecraft.chatLog).toEqual([]);
  expect(h.service.recentTranscript()).toEqual(transcript);
});

it("still tells the owner when an explicitly requested task fails", async () => {
  const { h } = await setup([new Error("temporary request failure")]);
  await h.ownerSays("帮我检查附近的地形");
  expect(h.codex.turnsFor("intent")).toHaveLength(1);
  expect(h.taskTerminalReasons).toEqual(["failed"]);
  expect(h.minecraft.chatLog).toEqual([
    "ChatGPT 没有返回可用的答复。请在软件的模型设置里检查连接。没有收到可核实的查询结果。请指定要查的物品或区域。",
  ]);
  expect(h.mode.snapshot().paused).toBe(false);
});

it("still reports service loss during an unsolicited turn and pauses the companion", async () => {
  const { h, errors } = await setup([new Error("Codex app server exited")]);
  await h.service.requestAutonomousTurn("autonomous_idle");
  expect(errors).toContainEqual({ event: "codex_unavailable", code: "Error" });
  expect(h.mode.snapshot().paused).toBe(true);
  expect(h.taskTerminalReasons).toEqual(["model_unavailable"]);
  expect(h.minecraft.chatLog).toEqual([expect.stringContaining("我已安全暂停")]);
});

it("keeps isolated idle transport errors private but still warns on repeated connection loss", async () => {
  const { h, errors } = await setup(Array.from({ length: 3 }, () => new Error("transport failed")));
  for (let attempt = 0; attempt < 2; attempt++) {
    await h.service.requestAutonomousTurn("autonomous_idle");
    expect(h.minecraft.chatLog).toEqual([]);
    expect(h.mode.snapshot().paused).toBe(false);
  }
  await h.service.requestAutonomousTurn("autonomous_idle");
  expect(h.mode.snapshot().paused).toBe(true);
  expect(h.taskTerminalReasons).toEqual(["failed", "failed", "model_unavailable"]);
  expect(errors.map(({ event }) => event)).toEqual([
    "codex_task_failed",
    "codex_task_failed",
    "codex_unavailable",
  ]);
  expect(h.minecraft.chatLog).toEqual([expect.stringContaining("我已安全暂停")]);
});
