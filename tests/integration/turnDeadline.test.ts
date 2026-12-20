import { afterEach, describe, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const fixtures: Harness[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await teardownCompanionHarnesses(fixtures.splice(0));
});
describe("model-only wait deadlines", () => {
  it("ends a silent autonomous attempt once before the 60 second task expires and fences late replies", async () => {
    const h = await createCompanionHarness({
      compatibilityVerified: true,
      safetyPresetAllows: true,
      deferredTurns: [0],
    });
    fixtures.push(h);
    await h.start();
    await h.ownerSays("!mode autonomous");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const turn = h.service.requestAutonomousTurn("autonomous_idle");
    await h.untilCodexTurns(1);
    await vi.advanceTimersByTimeAsync(44999);
    expect(h.taskTerminalReasons).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.taskTerminalReasons).toEqual(["timeout"]);
    await turn;
    h.codex.releaseTurnResult(
      0,
      JSON.stringify({ reply: "迟到回复", task: null, memoryCandidates: [] }),
    );
    await h.untilTurnSettled();
    expect(h.minecraft.chatLog.join("")).not.toContain("迟到回复");
    expect(h.budget.snapshot().active).toBe(false);
    expect(h.codex.interruptions).toHaveLength(1);
    expect(h.service.submitOwnerMessage("!find wheat")).toBe(true);
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect(h.codex.turns).toHaveLength(1);
  });
  it("does not issue an execution request when only the settlement reserve remains", async () => {
    const h = await createCompanionHarness({
      intentResponses: [
        JSON.stringify({
          kind: "start_task",
          naturalReply: null,
          memoryCandidates: [],
          task: {
            goal: "核对附近环境",
            allowedActions: ["get_state"],
            requestedLimits: { maxDurationMs: 1000 },
          },
        }),
      ],
    });
    fixtures.push(h);
    await h.start();
    await h.emitOwnerText("核对附近环境");
    await h.untilTurnSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.taskTerminalReasons).toEqual(["timeout"]);
    expect(h.taskController.budgetSnapshot().toolCalls).toBe(0);
    expect(h.budget.snapshot().active).toBe(false);
  });
  it("interrupts a slow intent without pausing chat or repeating it", async () => {
    const h = await createCompanionHarness({ deferredIntentTurns: [0] });
    fixtures.push(h);
    await h.start();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await h.emitOwnerText("看看我的房子");
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.codex.interruptions).toHaveLength(1);
    await h.untilTurnSettled();
    expect(h.codex.turnsFor("intent")).toHaveLength(1);
    expect(h.mode.snapshot().paused).toBe(false);
    expect(h.minecraft.chatLog.at(-1)).toContain("超时");
  });
});

describe("admitted work and terminal phases", () => {
  const scope = async (actions: string[], deferredStart = false) => {
    const info = vi.fn(async (_event: string, _fields?: Record<string, unknown>) => {});
    const logger = { info, error: vi.fn(async () => {}) };
    const h = await createCompanionHarness({
      logger,
      deferredStarts: deferredStart ? [0] : [],
      deferredTurns: [0],
      intentResponses: [
        JSON.stringify({
          kind: "start_task",
          naturalReply: null,
          memoryCandidates: [],
          task: {
            goal: "核对附近环境",
            allowedActions: actions,
            requestedLimits: { maxDurationMs: 300000 },
          },
        }),
      ],
      executionResponses: [
        JSON.stringify({ reply: "", status: "waiting_owner", memoryCandidates: [] }),
      ],
    });
    fixtures.push(h);
    await h.start();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await h.emitOwnerText("帮我核对附近环境");
    await h.untilCodexTurns(1);
    info.mockClear();
    return { h, info, turnLease: h.budgetLeases[0] };
  };
  it("does not renew the model wait for a denied action or malformed resource call", async () => {
    const { h, turnLease } = await scope(["get_state", "search_resources"]);
    await vi.advanceTimersByTimeAsync(44000);
    expect(
      (
        await h.executeRawTool("minecraft_find_block", {
          turnLease,
          blockName: "stone",
          maxDistance: 8,
        })
      ).isError,
    ).toBe(true);
    expect((await h.executeRawTool("minecraft_search_resources", { turnLease })).isError).toBe(
      true,
    );
    expect(
      (
        await h.executeRawTool("minecraft_enqueue_actions", {
          turnLease,
          actions: [{ kind: "jump", summary: "跳" }],
        })
      ).isError,
    ).toBe(true);
    expect(h.taskController.budgetSnapshot().toolCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.taskTerminalReasons).toEqual(["timeout"]);
  });
  it("preserves a question and its lease if the model never acknowledges the tool result", async () => {
    const { h, turnLease } = await scope(["get_state", "ask_owner"]);
    const prior = h.taskController.current()!;
    expect(
      (
        await h.executeRawTool("minecraft_ask_owner", {
          turnLease,
          purpose: "location_hint",
          question: "要核对哪一边？",
        })
      ).isError,
    ).not.toBe(true);
    expect(h.budget.snapshot().active).toBe(false);
    await vi.advanceTimersByTimeAsync(46000);
    expect(h.taskTerminalReasons).toEqual([]);
    expect(h.taskController.current()?.lease).toEqual(prior.lease);
    expect(h.minecraft.chatLog.join("")).not.toContain("等待模型超时");
    h.codex.releaseTurnResult(0);
    await h.untilExecutionSettled();
    expect(h.taskController.current()?.lease).toEqual(prior.lease);
  });
  it("attributes cancellation under a pending tool to the tool phase, once, without message contents", async () => {
    const { h, turnLease, info } = await scope(["get_state"]);
    let resume!: () => void;
    vi.spyOn(h.minecraft, "snapshot").mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
      return h.minecraft.world;
    });
    await vi.advanceTimersByTimeAsync(1200);
    const pending = h.executeRawTool("minecraft_get_state", { turnLease });
    await vi.advanceTimersByTimeAsync(61000);
    expect(h.taskTerminalReasons).toEqual([]);
    h.taskController.stop("timeout");
    await h.untilExecutionSettled();
    resume();
    await pending;
    expect(info.mock.calls.filter(([event]) => event === "turn_timing")).toHaveLength(1);
    expect(info).toHaveBeenCalledWith("turn_timing", {
      provider: "openai",
      role: "execution",
      phase: "tool",
      queuedMs: 0,
      modelWaitMs: 1200,
      toolMs: 61000,
    });
    expect(JSON.stringify(info.mock.calls)).not.toContain("核对");
  });
  it.each([
    [{ kind: "move_to", position: { x: 240, y: 64, z: 0 } }, 120000],
    [{ kind: "fish" }, 60000],
    [{ kind: "smelt_item", itemName: "iron_ingot", count: 6 }, 60000],
  ] as const)(
    "leaves the model timer suspended throughout a legitimate %s operation",
    async (action, ms) => {
      const { h, info } = await scope(["get_state", action.kind]);
      const wait = () => new Promise<void>((resolve) => setTimeout(resolve, ms));
      vi.spyOn(h.minecraft, "moveTo").mockImplementation(wait);
      vi.spyOn(h.minecraft, "fish").mockImplementation(async () => {
        await wait();
        return { added: [], removed: [] };
      });
      vi.spyOn(h.minecraft, "smeltItem").mockImplementation(wait);
      const origin = { x: 0, y: 64, z: 0 };
      const pending = h.executor.execute(action, {
        owner: origin,
        botPosition: origin,
        taskLease: h.taskController.current()!.lease,
      });
      await vi.advanceTimersByTimeAsync(ms);
      expect(await pending).toMatchObject({ status: "completed" });
      expect(h.taskTerminalReasons).toEqual([]);
      await vi.advanceTimersByTimeAsync(45000);
      expect(h.taskTerminalReasons).toEqual(["timeout"]);
      expect(info).toHaveBeenCalledWith("turn_timing", {
        provider: "openai",
        role: "execution",
        phase: "model",
        queuedMs: 0,
        modelWaitMs: 45000,
        toolMs: ms,
      });
    },
  );
  it("reports provider-start delay separately and fences a late start", async () => {
    const { h, info } = await scope(["get_state"], true);
    await vi.advanceTimersByTimeAsync(45000);
    expect(info).toHaveBeenCalledWith("turn_timing", {
      provider: "openai",
      role: "execution",
      phase: "queue",
      queuedMs: 45000,
      toolMs: 0,
      modelWaitMs: 0,
    });
    h.codex.releaseTurnStart(0);
    expect(h.codex.interruptions).toHaveLength(1);
  });
  it("records a validation phase for malformed completed output without logging the response", async () => {
    const { h, info } = await scope(["get_state"]);
    await vi.advanceTimersByTimeAsync(50);
    h.codex.releaseTurnResult(0, "PRIVATE invalid answer");
    await h.untilExecutionSettled();
    expect(info).toHaveBeenCalledWith("turn_timing", {
      provider: "openai",
      role: "execution",
      phase: "validation",
      queuedMs: 0,
      modelWaitMs: 50,
      toolMs: 0,
    });
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/PRIVATE|核对/);
  });
});
