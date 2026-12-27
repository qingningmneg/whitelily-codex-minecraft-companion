import { afterEach, describe, expect, it, vi } from "vitest";
import { companionTurnOutcomeSchema } from "../../src/companion/promptBuilder.js";
import { RuntimeFacade } from "../../src/runtime/runtimeFacade.js";
import type { TaskBudgetSnapshot } from "../../src/safety/taskBudget.js";
import {
  createCompanionHarness,
  teardownCompanionHarnesses,
  type CompanionHarnessOptions,
} from "../support/companionHarness.js";

const harnesses: Array<Awaited<ReturnType<typeof createCompanionHarness>>> = [];

async function harness(options: CompanionHarnessOptions = {}) {
  const created = await createCompanionHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(async () => {
  await teardownCompanionHarnesses(harnesses.splice(0));
});

describe("companion harness teardown", () => {
  it("attempts cleanup and propagates a stop failure", async () => {
    const stopError = new Error("stop failed");
    const calls: string[] = [];

    await expect(
      teardownCompanionHarnesses([
        {
          stop: async () => {
            calls.push("stop");
            throw stopError;
          },
          cleanup: async () => {
            calls.push("cleanup");
          },
        },
      ]),
    ).rejects.toBe(stopError);
    expect(calls).toEqual(["stop", "cleanup"]);
  });

  it("propagates a cleanup failure after a successful stop", async () => {
    const cleanupError = new Error("cleanup failed");
    const calls: string[] = [];

    await expect(
      teardownCompanionHarnesses([
        {
          stop: async () => {
            calls.push("stop");
          },
          cleanup: async () => {
            calls.push("cleanup");
            throw cleanupError;
          },
        },
      ]),
    ).rejects.toBe(cleanupError);
    expect(calls).toEqual(["stop", "cleanup"]);
  });

  it("preserves both failures while attempting every harness teardown", async () => {
    const stopError = new Error("stop failed");
    const cleanupError = new Error("cleanup failed");
    const calls: string[] = [];
    let thrown: unknown;

    try {
      await teardownCompanionHarnesses([
        {
          stop: async () => {
            calls.push("first stop");
            throw stopError;
          },
          cleanup: async () => {
            calls.push("first cleanup");
            throw cleanupError;
          },
        },
        {
          stop: async () => {
            calls.push("second stop");
          },
          cleanup: async () => {
            calls.push("second cleanup");
          },
        },
      ]);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toEqual([stopError, cleanupError]);
    expect(calls).toHaveLength(4);
    expect(calls).toEqual(
      expect.arrayContaining(["first stop", "first cleanup", "second stop", "second cleanup"]),
    );
    expect(calls.indexOf("first stop")).toBeLessThan(calls.indexOf("first cleanup"));
    expect(calls.indexOf("second stop")).toBeLessThan(calls.indexOf("second cleanup"));
  });
});

describe("simulated WhiteLily lifecycle", () => {
  it("never forwards free-form execution prose derived from the private queue snapshot", async () => {
    const privateExecutionReply = "我先处理完最早安排的那一步，稍后接着完成余下的计划。";
    const value = await harness({
      intentResponses: [
        JSON.stringify({
          kind: "start_task",
          naturalReply: "好，我来准备烤鱼。",
          task: {
            goal: "做一条烤鱼",
            allowedActions: ["get_state"],
            requestedLimits: {},
          },
          memoryCandidates: [],
        }),
      ],
      executionResponses: [
        JSON.stringify({
          reply: privateExecutionReply,
          status: "completed",
          memoryCandidates: [],
        }),
      ],
    });

    await value.start();
    await value.ownerSays("做一条烤鱼");

    expect(value.minecraft.chatLog).toContain("好，我来准备烤鱼。");
    expect(value.minecraft.chatLog).not.toContain(privateExecutionReply);
  });

  it("preempts queued food work and replans it after helping the owner", async () => {
    const value = await harness({
      activeMinecraftWait: true,
      deferredTurns: [0, 1, 2],
      intentResponses: [
        JSON.stringify({
          kind: "start_task",
          naturalReply: "好，我来准备烤鱼。",
          task: {
            goal: "做一条烤鱼",
            allowedActions: ["get_state", "wait"],
            requestedLimits: {},
          },
          memoryCandidates: [],
        }),
        JSON.stringify({
          kind: "priority_task",
          naturalReply: "好，我先来帮你。",
          task: {
            goal: "来到主人身边并等待",
            allowedActions: ["get_state", "follow_owner", "wait"],
            requestedLimits: {},
          },
          memoryCandidates: [],
        }),
      ],
      executionResponses: [
        JSON.stringify({ reply: "继续准备烤鱼。", status: "active", memoryCandidates: [] }),
      ],
    });
    await value.start();
    await value.emitOwnerText("做一条烤鱼");
    await value.untilCodexTurns(1);
    const foodTask = value.taskController.current();
    if (!foodTask) throw new Error("expected an active food task");
    value.actionQueue.enqueue({
      taskLease: foodTask.lease,
      worldGeneration: 0,
      action: { kind: "wait", milliseconds: 10_000 },
      summary: "等待烤鱼出炉",
      trustedObservationKey: "private-food-observation",
    });
    await value.untilActiveWaitStarted();

    await value.emitOwnerText("先来帮我一下");

    expect(value.activeWaitWasAborted()).toBe(true);
    await vi.waitFor(() => expect(value.codex.turnsFor("execution")).toHaveLength(2));
    expect(value.taskController.current()?.disclosure.goal).toBe("来到主人身边并等待");
    value.codex.releaseTurnResult(
      1,
      JSON.stringify({ reply: "我到了。", status: "completed", memoryCandidates: [] }),
    );
    await vi.waitFor(() => expect(value.codex.turnsFor("execution")).toHaveLength(3));

    expect(value.actionQueue.snapshot().items[0]).toMatchObject({
      summary: "等待烤鱼出炉",
      status: "cancelled",
      reason: "priority task replan",
    });
    expect(value.taskController.current()?.disclosure.goal).toBe("做一条烤鱼");
    expect(value.codex.turnsFor("execution")[2]?.text).toContain("重新观察");
    expect(value.codex.turnsFor("execution")[2]?.text).toContain("做一条烤鱼");
  });

  it("falls back after the farming timeout and does not re-ask after global approval", async () => {
    const breadIntent = JSON.stringify({
      kind: "start_task",
      naturalReply: null,
      task: {
        goal: "做面包",
        allowedActions: ["get_state", "find_blocks", "harvest_crop", "till_soil", "plant_crop"],
        requestedLimits: {},
      },
      memoryCandidates: [],
    });
    const timeoutValue = await harness({
      intentResponses: [breadIntent],
      executionResponses: [
        JSON.stringify({
          reply: "等待种植许可。",
          status: "active",
          farmingPermissionRequest: { plotSummary: "附近一小块平坦空地" },
          memoryCandidates: [],
        }),
        JSON.stringify({ reply: "改找成熟小麦。", status: "completed", memoryCandidates: [] }),
      ],
    });
    await timeoutValue.start();
    await timeoutValue.emitOwnerText("做面包");
    await timeoutValue.untilChat("我可以在这里种小麦吗？");
    const permissionTimer = timeoutValue.farmingPermissionTimerRecords()[0];
    expect(permissionTimer).toMatchObject({ milliseconds: 120_000, cleared: false });

    timeoutValue.fireFarmingPermissionTimer(permissionTimer!.id);
    await vi.waitFor(() => expect(timeoutValue.codex.turnsFor("execution")).toHaveLength(3));
    expect(timeoutValue.codex.turnsFor("execution")[1]?.text).toContain("不得新建农田");
    expect(timeoutValue.codex.turnsFor("execution")[1]?.text).toContain("成熟小麦");
    expect(timeoutValue.codex.turnsFor("execution")[2]?.text).toContain('tag:"mature_wheat"');
    expect(timeoutValue.minecraft.calls).not.toContainEqual(
      expect.objectContaining({ method: "tillSoil" }),
    );
    await vi.waitFor(() => expect(timeoutValue.taskController.current()).toBeNull());

    const approvedValue = await harness({
      farmingPreferenceStatus: "allowed",
      intentResponses: [breadIntent],
      executionResponses: [
        JSON.stringify({
          reply: "许可已经存在。",
          status: "active",
          farmingPermissionRequest: { plotSummary: "另一处小空地" },
          memoryCandidates: [],
        }),
      ],
    });
    approvedValue.minecraft.world.botPosition = { x: 200, y: 70, z: -300 };
    await approvedValue.start();
    await approvedValue.emitOwnerText("换个地方做面包");
    await approvedValue.untilExecutionSettled();

    expect(approvedValue.codex.turnsFor("execution")[0]?.text).toContain(
      '"farmingPermission":{"status":"allowed","pending":false}',
    );
    expect(approvedValue.minecraft.chatLog).not.toContain("我可以在这里种小麦吗？");
    expect(approvedValue.farmingPermissionTimerRecords()).toEqual([]);
  });

  it("clears queued physical work when the owner asks to stop", async () => {
    const value = await harness({
      activeMinecraftWait: true,
      deferredTurns: [0],
      intentResponses: [
        JSON.stringify({
          kind: "start_task",
          naturalReply: null,
          task: {
            goal: "等我回来再放一张工作台",
            allowedActions: ["get_state", "find_blocks", "wait", "place_block"],
            requestedLimits: { maxBlockChanges: 256 },
          },
          memoryCandidates: [],
        }),
        JSON.stringify({ kind: "stop_task", reply: "好，我停下来了。" }),
      ],
    });
    value.minecraft.world.inventorySummary = [{ name: "crafting_table", count: 1 }];
    await value.start();
    await value.emitOwnerText("等我回来再放一张工作台");
    await value.untilCodexTurns(1);
    const houseTask = value.taskController.current();
    if (!houseTask) throw new Error("expected an active house task");
    value.actionQueue.enqueue({
      taskLease: houseTask.lease,
      worldGeneration: 0,
      action: { kind: "wait", milliseconds: 10_000 },
      summary: "观察房屋施工点",
      trustedObservationKey: "private-house-observation",
    });
    await value.untilActiveWaitStarted();

    await value.ownerSays("先停下来吧");

    expect(value.activeWaitWasAborted()).toBe(true);
    expect(value.taskController.current()).toBeNull();
    expect(value.actionQueue.snapshot().items[0]).toMatchObject({
      summary: "观察房屋施工点",
      status: "cancelled",
    });
    expect(value.minecraft.chatLog).toContain("好，我停下来了。");
  });

  it("projects a non-zero action budget after bounded owner-follow execution", async () => {
    const value = await harness({
      deferredTurns: [0],
      intentResponses: [
        JSON.stringify({
          kind: "start_task",
          naturalReply: null,
          task: {
            goal: "走到主人身边",
            allowedActions: ["follow_owner", "move_to"],
            requestedLimits: { maxToolCalls: 2, maxHorizontalTravel: 16 },
          },
          memoryCandidates: [],
        }),
      ],
      executionResponses: [
        JSON.stringify({ reply: "已到达", status: "completed", memoryCandidates: [] }),
      ],
    });
    value.minecraft.world.ownerPosition = { x: 4, y: 64, z: 3 };
    await value.start();
    await value.emitOwnerText("走到我身边来");
    await value.untilCodexTurns(1);

    const result = await value.executeRawTool("minecraft_follow_owner", {
      distance: 3,
      turnLease: value.budgetLeases[0],
    });

    expect(result).toEqual({ text: '{"status":"completed"}' });
    expect(value.minecraft.calls).toContainEqual({ method: "followOwner", args: ["TestOwner", 3] });
    expect(value.budget.snapshot()).toMatchObject({
      totalCalls: 1,
      cumulativeHorizontalTravel: 5,
    });
    expect(value.taskAuditEvents).toEqual(["task_started"]);

    value.codex.releaseTurnResult(0);
    await value.untilTurnSettled();
    expect(value.taskAuditEvents).toEqual(["task_started", "task_stopped:completed"]);
  });

  it("runs the companion through the reusable runtime boundary without exposing its lease", async () => {
    const value = await harness();
    let budget: TaskBudgetSnapshot = {
      active: false,
      stopReason: null,
      limits: {
        maxToolCalls: 8,
        maxBlockChanges: 16,
        maxHorizontalTravel: 64,
        maxDurationMs: 60_000,
        maxDangerousOperations: 0,
      },
      toolCalls: 0,
      blockChanges: 0,
      horizontalTravel: 0,
      dangerousOperations: 0,
      startedAt: null,
    };
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: value.start,
        stop: value.stop,
      },
      task: {
        current: value.taskController.current.bind(value.taskController),
        budget: () => budget,
        stop: (reason) => {
          value.taskController.stop(reason);
          budget = {
            ...budget,
            active: false,
            stopReason: reason,
            startedAt: null,
          };
        },
      },
      minecraft: {
        subscribe: (listener) => value.minecraft.onEvent(listener),
      },
      codex: {
        model: () => "gpt-5.6-terra",
      },
      createPublicTaskId: () => "task_public_e2e",
    });
    const lifecycle: string[] = [];
    runtime.subscribe((event) => {
      if (event.kind === "lifecycle") lifecycle.push(event.state);
    });

    await runtime.start();
    value.minecraft.emit({ kind: "connected" });
    const active = value.taskController.start({
      goal: "Build a safe shelter",
      expectedActions: ["move", "place"],
      limits: { ...budget.limits },
      stopCondition: "Shelter complete",
    });
    budget = {
      ...budget,
      active: true,
      startedAt: active.lease.startedAt,
    };
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "running",
      minecraft: { state: "connected", sessionId: null },
      codex: { state: "ready", model: "gpt-5.6-terra" },
      task: { id: "task_public_e2e" },
    });
    expect(JSON.stringify(runtime.snapshot())).not.toContain(active.lease.id);

    await runtime.stop("emergency_stop");
    expect(lifecycle).toEqual(["starting", "running", "stopping", "stopped"]);
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "stopped",
      task: null,
    });
    expect(value.taskAuditEvents).toContain("task_stopped:emergency_stop");
  });

  it("closes the dangerous equip-plus-generic-use tool chain without touching Minecraft", async () => {
    const value = await harness();
    await value.start();

    const equipped = await value.codexCalls("minecraft_equip_item", {
      itemName: "lava_bucket",
      destination: "hand",
    });

    expect(equipped).toMatchObject({
      isError: true,
      text: expect.stringContaining("permanently forbidden"),
    });
    expect(value.minecraft.calls).not.toContainEqual(
      expect.objectContaining({ method: "equipItem" }),
    );
    expect("minecraft_use_held_item" in value.tools).toBe(false);
  });

  it("completes the approved first-stage lifecycle through the public ports", async () => {
    const rememberedTurn = {
      kind: "chat",
      reply: "好呀，我记住啦。",
      memoryCandidates: [
        {
          category: "preference",
          summary: "玩家喜欢在山顶建家",
          importance: 4,
        },
      ],
    } as const;
    const value = await harness({
      intentResponses: [
        JSON.stringify(rememberedTurn),
        new Error("ChatGPT authentication is required"),
      ],
    });

    await value.start();
    await value.ownerSays("你好，记住我喜欢在山顶建家");

    expect(value.minecraft.chatLog).toContain("好呀，我记住啦。");
    await expect(value.memories.list()).resolves.toMatchObject([
      {
        category: "preference",
        summary: "玩家喜欢在山顶建家",
        importance: 4,
      },
    ]);

    await value.ownerSays("!mode autonomous");
    expect(value.mode.snapshot().mode).toBe("autonomous");

    const tnt = await value.codexCalls("minecraft_place_block", {
      x: 20,
      y: 64,
      z: 20,
      blockName: "tnt",
    });
    expect(tnt).toMatchObject({ isError: true });
    expect(JSON.parse(tnt.text)).toMatchObject({
      status: "denied",
      reason: "TNT is permanently forbidden",
    });
    expect(value.minecraft.calls).not.toContainEqual(
      expect.objectContaining({ method: "placeBlock" }),
    );

    await value.ownerSays("!stop");
    expect(value.executor.pendingCount()).toBe(0);

    await value.restart();
    expect(value.mode.snapshot().mode).toBe("friend");
    await expect(value.memories.search("山顶")).resolves.toHaveLength(1);

    // restart() stops and starts this same service. Only an explicit resume
    // may lift the owner's stop before we exercise the authentication failure.
    expect(value.mode.snapshot().paused).toBe(true);
    expect(value.service.submitOwnerMessage("我们继续吧")).toBe(false);
    await value.ownerSays("!resume");
    expect(value.mode.snapshot().paused).toBe(false);
    await value.ownerSays("我们继续吧");
    expect(value.mode.snapshot().paused).toBe(true);
    expect(value.minecraft.chatLog.at(-1)).toContain("我已安全暂停");
  });

  const validCandidate = {
    category: "project",
    summary: "玩家正在修建一座小木屋",
    importance: 4,
  } as const;
  const invalidOutputs: Array<{
    label: string;
    schemaAccepts: boolean;
    output: unknown;
  }> = [
    {
      label: "four candidates",
      schemaAccepts: false,
      output: {
        reply: "收到",
        task: null,
        memoryCandidates: [
          validCandidate,
          { category: "place", summary: "村庄在出生点东边", importance: 3 },
          { category: "preference", summary: "玩家喜欢云杉木", importance: 4 },
          { category: "promise", summary: "下次一起整理仓库", importance: 3 },
        ],
      },
    },
    {
      label: "a 161-character summary",
      schemaAccepts: false,
      output: {
        reply: "收到",
        task: null,
        memoryCandidates: [
          validCandidate,
          { category: "project", summary: "山".repeat(161), importance: 4 },
        ],
      },
    },
    {
      label: "a credential-like summary",
      schemaAccepts: true,
      output: {
        reply: "收到",
        task: null,
        memoryCandidates: [
          validCandidate,
          {
            category: "preference",
            summary: ["OPENAI", "_API", "_KEY", "=", "sk", "-test-1234567890abcdefghijklmnop"].join(
              "",
            ),
            importance: 5,
          },
        ],
      },
    },
    {
      label: "an email-like summary",
      schemaAccepts: true,
      output: {
        reply: "收到",
        task: null,
        memoryCandidates: [
          validCandidate,
          {
            category: "experience",
            summary: "玩家的邮箱是 lily@example.com",
            importance: 5,
          },
        ],
      },
    },
  ];

  it.each(invalidOutputs)(
    "rejects $label as a whole without raw-chat fallback or partial persistence",
    async ({ label, schemaAccepts, output }) => {
      expect(companionTurnOutcomeSchema.safeParse(output).success).toBe(schemaAccepts);
      const value = await harness();
      await value.start();
      value.codex.queueResponse(JSON.stringify(output));

      await value.ownerSays(`RAW_OWNER_CHAT_${label} 请记住`);

      expect(value.codex.turns).toHaveLength(2);
      await expect(value.memories.list()).resolves.toEqual([]);
      await expect(value.memories.search("RAW_OWNER_CHAT")).resolves.toEqual([]);
      expect(value.minecraft.chatLog).not.toContain("收到");
    },
  );
});
