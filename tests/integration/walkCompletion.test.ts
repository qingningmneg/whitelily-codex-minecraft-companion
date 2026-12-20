import { afterEach, expect, it, vi } from "vitest";
import {
  createCompanionHarness,
  teardownCompanionHarnesses,
  type CompanionHarnessOptions,
} from "../support/companionHarness.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const active: Harness[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));
const destination = { x: -13, y: 64, z: 7 };
const instruction = "只走到 -13 64 7，别挖";
const unconfirmed = "还没确认走到目标地点，我先停下了。";
const plan = (naturalReply: string | null = null) =>
  JSON.stringify({
    kind: "start_task",
    naturalReply,
    task: {
      goal: "走到目的地",
      allowedActions: ["get_state", "move_to", "say"],
      requestedLimits: { maxHorizontalTravel: 512 },
    },
    memoryCandidates: [],
  });
const result = (status = "completed") =>
  JSON.stringify({ status, reply: "我已经到了。", memoryCandidates: [] });
async function open(options: CompanionHarnessOptions = {}) {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    intentResponses: [plan()],
    executionResponses: [result()],
    ...options,
  });
  active.push(h);
  await h.start();
  return h;
}
async function begin(h: Harness, text = instruction) {
  await h.emitOwnerText(text);
  await h.untilCodexTurns(1);
}
async function move(h: Harness, target = destination) {
  const response = await h.executeRawTool("minecraft_enqueue_actions", {
    turnLease: h.budgetLeases[0],
    actions: [{ kind: "move_to", ...target, summary: "步行" }],
  });
  expect(response.isError, response.text).not.toBe(true);
  await h.actionRunner.waitForIdle();
}
it.each([
  instruction,
  "不要传送，步行到 2 64 1",
  "徒步到坐标（－１３，６４，７），不许收割",
  "走到 x=-13, y=64, z=7，别采",
])("rejects a fabricated walking completion for %s", async (text) => {
  const h = await open({
    intentResponses: [plan("我已经到了。")],
    executionResponses: [
      JSON.stringify({
        status: "completed",
        reply: "到了",
        memoryCandidates: [
          { category: "experience", summary: "我已经走到了目的地", importance: 4 },
        ],
      }),
    ],
  });
  const save = vi.spyOn(h.memories, "addBatch");
  await h.ownerSays(text);
  expect(h.taskTerminalReasons).toEqual(["failed"]);
  expect(h.autonomy.goalsCompleted).toBe(0);
  expect(save).not.toHaveBeenCalled();
  expect(h.minecraft.chatLog).not.toContain("我已经到了。");
  expect(h.minecraft.chatLog.at(-1)).toBe(unconfirmed);
  expect(h.minecraft.calls.some((call) => call.method === "moveTo")).toBe(false);
});
it("binds the private move template to the owner coordinates even when the model invents a different goal", async () => {
  const wrong = JSON.parse(plan());
  wrong.task.goal = "走到另一处 8 60 9";
  const h = await open({ intentResponses: [JSON.stringify(wrong)] });
  await h.ownerSays("只走到 -13.5 -60 7，别采");
  const text = h.codex.turnsFor("execution")[0]!.text;
  expect(text).toContain('{"kind":"move_to","x":-13.5,"y":-60,"z":7,"summary":"步行到指定位置"}');
  expect(text).not.toContain('"kind":"move_to","x":8');
  expect(h.minecraft.chatLog.join("")).not.toContain("-13.5");
});
it("omits the walk template without move authorization", async () => {
  const observe = JSON.parse(plan());
  observe.task.allowedActions = ["get_state"];
  const h = await open({ intentResponses: [JSON.stringify(observe)] });
  await h.ownerSays(instruction);
  expect(h.codex.turnsFor("execution")[0]?.text).not.toContain("步行到指定位置");
});
it("does not close a motionless active reply as a successful walk", async () => {
  const h = await open({ executionResponses: [result("active")] });
  await h.ownerSays(instruction);
  expect(h.taskTerminalReasons).toEqual(["failed"]);
  expect(h.autonomy.goalsCompleted).toBe(0);
  expect(h.minecraft.chatLog.at(-1)).toBe(unconfirmed);
});
it.each([true, false])(
  "checks an idle walking replan with a stale active reply, at destination %s",
  async (arrived) => {
    const h = await open({ deferredTurns: [0, 1] });
    await begin(h);
    await move(h);
    h.codex.releaseTurnResult(0, result("active"));
    await h.untilCodexTurns(2);
    expect(h.taskTerminalReasons).toEqual([]);
    if (arrived) h.minecraft.world.botPosition = { ...destination };
    h.codex.releaseTurnResult(1, result("active"));
    await h.untilExecutionSettled();
    expect(h.taskTerminalReasons).toEqual([arrived ? "completed" : "failed"]);
    expect(h.autonomy.goalsCompleted).toBe(arrived ? 1 : 0);
    expect(h.taskController.current()).toBeNull();
    expect(h.minecraft.chatLog).toEqual(arrived ? [] : [unconfirmed]);
  },
);
it.each([true, false])(
  "settles an idle walk independently of a pending memory decision, arrived %s",
  async (arrived) => {
    const h = await open({ deferredTurns: [0] });
    await begin(h);
    await h.ownerSays("!memory clear");
    if (arrived) h.minecraft.world.botPosition = { ...destination };
    h.codex.releaseTurnResult(0, result("active"));
    await h.untilExecutionSettled();
    expect(h.taskTerminalReasons).toEqual([arrived ? "completed" : "failed"]);
    expect(h.autonomy.goalsCompleted).toBe(arrived ? 1 : 0);
    expect(h.taskController.current()).toBeNull();
    expect(h.mode.snapshot().taskId).toBeNull();
    expect((await h.state.load()).unfinishedTaskSummary).toBeNull();
    expect(h.confirmations.get(1)?.operation.kind).toBe("memory_clear");
    await h.ownerSays("!deny 1");
    expect(h.codex.turns).toHaveLength(1);
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(0);
  },
);
async function restoredParent() {
  const child = JSON.stringify({
    kind: "priority_task",
    naturalReply: null,
    task: { goal: "跳一下", allowedActions: ["jump"], requestedLimits: {} },
    memoryCandidates: [],
  });
  const h = await open({ deferredTurns: [0, 1, 2, 3, 4], intentResponses: [plan(), child] });
  await begin(h);
  const parent = h.taskController.current()!;
  await h.emitOwnerText("先跳一下");
  await h.untilCodexTurns(2);
  const response = await h.executeRawTool("minecraft_enqueue_actions", {
    turnLease: h.budgetLeases[1],
    actions: [{ kind: "jump", summary: "跳一下" }],
  });
  expect(response.isError, response.text).not.toBe(true);
  await h.actionRunner.waitForIdle();
  h.codex.releaseTurnResult(1, result("active"));
  await h.untilCodexTurns(3);
  h.codex.releaseTurnResult(2, result());
  await h.untilCodexTurns(4);
  expect(h.taskController.current()?.constraints?.goalId).toBe(parent.constraints?.goalId);
  return h;
}
it.each([
  ["active", true],
  ["active", false],
  ["completed", false],
] as const)(
  "settles a restored walk %s after the child queue replan, arrived %s",
  async (status, arrived) => {
    const h = await restoredParent();
    if (arrived) h.minecraft.world.botPosition = { ...destination };
    h.codex.releaseTurnResult(3, result(status));
    await h.untilExecutionSettled();
    expect(h.taskTerminalReasons).toEqual([
      "owner_stop",
      "completed",
      arrived ? "completed" : "failed",
    ]);
    expect(h.taskController.current()).toBeNull();
    expect(h.mode.snapshot().taskId).toBeNull();
    expect((await h.state.load()).unfinishedTaskSummary).toBeNull();
    expect(h.autonomy.goalsCompleted).toBe(arrived ? 2 : 1);
    expect(h.codex.turns).toHaveLength(4);
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(0);
  },
);
it.each([true, false])(
  "does not count the finishing approval as a future walk replan, arrived %s",
  async (arrived) => {
    const h = await open({ deferredTurns: [0, 1] });
    const long = { ...destination, x: -369 };
    await begin(h, "只走到 -369 64 7，别挖");
    await move(h, long);
    h.codex.releaseTurnResult(0, result("active"));
    await h.untilExecutionSettled();
    expect(h.taskTerminalReasons).toEqual([]);
    expect(h.service.submitDesktopConfirmation("!allow 1")).toBe(true);
    await h.untilCodexTurns(2);
    if (arrived) h.minecraft.world.botPosition = { ...long };
    h.codex.releaseTurnResult(1, result("active"));
    await h.untilExecutionSettled();
    expect(h.taskTerminalReasons).toEqual([arrived ? "completed" : "failed"]);
    expect(h.autonomy.goalsCompleted).toBe(arrived ? 1 : 0);
    expect(h.mode.snapshot().taskId).toBeNull();
    expect(h.taskController.current()).toBeNull();
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(1);
  },
);
it("keeps a real new walk leg running after the child's replan restored its parent", async () => {
  const h = await restoredParent();
  const step = await h.executeRawTool("minecraft_enqueue_actions", {
    turnLease: h.budgetLeases[3],
    actions: [{ kind: "move_to", x: -4, y: 64, z: 2, summary: "第一段" }],
  });
  expect(step.isError, step.text).not.toBe(true);
  await h.actionRunner.waitForIdle();
  h.minecraft.world.botPosition = { x: -4, y: 64, z: 2 };
  h.codex.releaseTurnResult(3, result("active"));
  await vi.waitFor(() =>
    expect(h.codex.turns.length === 5 || h.taskTerminalReasons.length > 2).toBe(true),
  );
  expect(h.taskTerminalReasons).toEqual(["owner_stop", "completed"]);
  expect(h.codex.turns).toHaveLength(5);
  h.minecraft.world.botPosition = { ...destination };
  h.codex.releaseTurnResult(4, result("active"));
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual(["owner_stop", "completed", "completed"]);
  expect(h.taskController.current()).toBeNull();
});
const far = { ...destination, x: -369 };
async function pendingDirect(xs = [far.x], releaseTurn = true) {
  const h = await open({ deferredTurns: [0], intentResponses: [plan().replace("512", "1024")] });
  await begin(h, "只走到 -369 64 7，别挖");
  for (const x of xs) {
    const response = await h.executeRawTool("minecraft_move_to", {
      turnLease: h.budgetLeases[0],
      ...far,
      x,
    });
    expect(JSON.parse(response.text)).toMatchObject({ status: "confirmation_required" });
  }
  if (releaseTurn) {
    h.codex.releaseTurnResult(0, result("active"));
    await h.untilExecutionSettled();
  }
  expect(h.taskTerminalReasons).toEqual([]);
  return h;
}
function afterDirectMove(h: Harness, after: (p: typeof far) => void) {
  const walk = h.minecraft.moveTo.bind(h.minecraft);
  h.minecraft.moveTo = async (target, signal) => {
    await walk(target, signal);
    after(target);
  };
}
it.each(["motionless", "wrong waypoint", "snapshot failed", "arrived"])(
  "checks the owner's endpoint after direct approval, %s",
  async (outcome) => {
    const h = await pendingDirect([outcome === "wrong waypoint" ? -300 : far.x]);
    afterDirectMove(h, (target) => {
      if (outcome !== "motionless") h.minecraft.world.botPosition = { ...target };
      if (outcome === "snapshot failed")
        vi.spyOn(h.minecraft, "snapshot").mockRejectedValueOnce(new Error("unavailable"));
    });
    await h.ownerSays("!allow 1");
    const arrived = outcome === "arrived";
    expect(h.taskTerminalReasons).toEqual([arrived ? "completed" : "failed"]);
    expect(h.autonomy.goalsCompleted).toBe(arrived ? 1 : 0);
    expect(h.mode.snapshot().taskId).toBeNull();
    expect((await h.state.load()).unfinishedTaskSummary).toBeNull();
    expect(h.minecraft.chatLog).toEqual([arrived ? "已执行确认动作。" : unconfirmed]);
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(1);
    expect(h.codex.turns).toHaveLength(1);
  },
);
it.each(["arrive", "fall short", "deny first"])(
  "checks only the last direct approval and preserves prior denial, %s",
  async (outcome) => {
    const h = await pendingDirect([-300, far.x]);
    afterDirectMove(h, (target) => {
      if (target.x !== far.x || outcome !== "fall short")
        h.minecraft.world.botPosition = { ...target };
    });
    await h.ownerSays(outcome === "deny first" ? "!deny 1" : "!allow 1");
    expect(h.taskTerminalReasons).toEqual([]);
    expect(h.minecraft.chatLog).not.toContain(unconfirmed);
    expect(h.confirmations.get(2)).toBeDefined();
    await h.ownerSays("!allow 2");
    expect(h.taskTerminalReasons).toEqual([
      outcome === "arrive" ? "completed" : outcome === "deny first" ? "owner_stop" : "failed",
    ]);
    expect(h.autonomy.goalsCompleted).toBe(outcome === "arrive" ? 1 : 0);
    expect(h.minecraft.chatLog.at(-1)).toBe(
      outcome === "fall short" ? unconfirmed : "已执行确认动作。",
    );
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(
      outcome === "deny first" ? 1 : 2,
    );
    expect(h.codex.turns).toHaveLength(1);
  },
);
it.each(["stop", "deadline", "late reply", "stalled"])(
  "bounds a direct arrival observation and discards stale replies, %s",
  async (event) => {
    const h = await pendingDirect([far.x], event !== "late reply");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const observed = vi.fn(async () => {
      await gate;
      return { ...h.minecraft.world, botPosition: { ...far } };
    });
    afterDirectMove(h, () => {
      vi.spyOn(h.minecraft, "snapshot").mockImplementationOnce(observed);
    });
    try {
      expect(h.service.submitDesktopConfirmation("!allow 1")).toBe(true);
      const tail = (h.service as unknown as { confirmationTail: Promise<void> }).confirmationTail;
      let settled = false;
      void tail.then(() => {
        settled = true;
      });
      await vi.waitFor(() => expect(observed.mock.calls.length || settled).toBeTruthy());
      expect(observed).toHaveBeenCalledOnce();
      if (event === "stop") await h.ownerSays("!stop");
      if (event === "deadline") h.fireTaskDeadline();
      if (event === "late reply") {
        h.codex.releaseTurnResult(0, result());
        await h.untilExecutionSettled();
        expect(h.taskTerminalReasons).toEqual([]);
        release();
      }
      await vi.waitFor(() => expect(settled).toBe(true), {
        timeout: event === "stalled" ? 3500 : 800,
      });
    } finally {
      release();
    }
    expect(h.taskTerminalReasons).toEqual([
      event === "stop"
        ? "owner_stop"
        : event === "deadline"
          ? "timeout"
          : event === "late reply"
            ? "completed"
            : "failed",
    ]);
    expect(h.autonomy.goalsCompleted).toBe(event === "late reply" ? 1 : 0);
    expect(h.minecraft.chatLog.includes(unconfirmed)).toBe(event === "stalled");
    expect(h.minecraft.chatLog.includes("已执行确认动作。")).toBe(event === "late reply");
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(1);
    expect(h.codex.turns).toHaveLength(1);
  },
);
it("leaves an unconsumed direct move confirmation live for either owner decision", async () => {
  const h = await open({ deferredTurns: [0] });
  const long = { ...destination, x: -369 };
  await begin(h, "只走到 -369 64 7，别挖");
  const response = await h.executeRawTool("minecraft_move_to", {
    turnLease: h.budgetLeases[0],
    ...long,
  });
  expect(JSON.parse(response.text)).toMatchObject({ status: "confirmation_required" });
  h.codex.releaseTurnResult(0, result());
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual([]);
  expect(h.service.submitDesktopConfirmation("!deny 1")).toBe(true);
  await vi.waitFor(() => expect(h.taskController.current()).toBeNull());
  expect(h.taskTerminalReasons).toEqual(["owner_stop"]);
  expect(h.autonomy.goalsCompleted).toBe(0);
});
it("does not consume a future leg's queue replan as the current owner continuation", async () => {
  const same = JSON.stringify({
    kind: "continue_task",
    naturalReply: null,
    task: { goal: "走到目的地", allowedActions: ["get_state", "move_to"], requestedLimits: {} },
    memoryCandidates: [],
  });
  const h = await open({ deferredTurns: [0, 1, 2], intentResponses: [plan(), same] });
  await begin(h);
  await h.emitOwnerText("别挖");
  await h.untilCodexTurns(2);
  const response = await h.executeRawTool("minecraft_enqueue_actions", {
    turnLease: h.budgetLeases[1],
    actions: [{ kind: "move_to", x: -4, y: 64, z: 2, summary: "第一段" }],
  });
  expect(response.isError, response.text).not.toBe(true);
  await h.actionRunner.waitForIdle();
  h.minecraft.world.botPosition = { x: -4, y: 64, z: 2 };
  h.codex.releaseTurnResult(1, result("active"));
  await vi.waitFor(() =>
    expect(h.codex.turns.length === 3 || h.taskTerminalReasons.length > 0).toBe(true),
  );
  expect(h.taskTerminalReasons).toEqual([]);
  expect(h.codex.turns).toHaveLength(3);
  h.minecraft.world.botPosition = { ...destination };
  h.codex.releaseTurnResult(2, result("active"));
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual(["completed"]);
});
it.each([false, true])(
  "waits for direct movement and respects interruption, stop %s",
  async (stop) => {
    const h = await open({ deferredTurns: [0] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispatch = vi.spyOn(h.minecraft, "moveTo").mockImplementationOnce(async (pos, signal) => {
      await gate;
      signal.throwIfAborted();
      h.minecraft.world.botPosition = { ...pos };
    });
    await begin(h);
    const settled = vi.spyOn(h.executor, "waitForIdle");
    const movement = h.executeRawTool("minecraft_move_to", {
      turnLease: h.budgetLeases[0],
      ...destination,
    });
    try {
      await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());
      h.codex.releaseTurnResult(0, result("active"));
      await vi.waitFor(() =>
        expect(settled.mock.calls.length > 0 || h.taskTerminalReasons.length > 0).toBe(true),
      );
      expect(h.taskTerminalReasons).toEqual([]);
      if (stop) await h.ownerSays("!stop");
    } finally {
      release();
      await movement;
      await h.untilExecutionSettled();
    }
    expect(h.taskTerminalReasons).toEqual([stop ? "owner_stop" : "completed"]);
    expect(h.autonomy.goalsCompleted).toBe(stop ? 0 : 1);
    expect(h.minecraft.chatLog).not.toContain(unconfirmed);
  },
);
it("does not treat an already resolved farming permission as pending work for an idle walk", async () => {
  const h = await open({
    farmingPreferenceStatus: "allowed",
    executionResponses: [
      JSON.stringify({
        status: "active",
        reply: "",
        memoryCandidates: [],
        farmingPermissionRequest: { plotSummary: "一小片地" },
      }),
    ],
  });
  await begin(h);
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual(["failed"]);
  expect(h.mode.snapshot().taskId).toBeNull();
  expect(h.minecraft.chatLog).toEqual([unconfirmed]);
});
it("allows a fresh position in the destination block without moving", async () => {
  const h = await open();
  h.minecraft.world.botPosition = { x: -12.5, y: 64, z: 7.5 };
  await h.ownerSays(instruction);
  expect(h.taskTerminalReasons).toEqual(["completed"]);
  expect(h.autonomy.goalsCompleted).toBe(1);
  expect(h.minecraft.chatLog).toEqual([]);
});
it("does not trust the position from planning or a previous successful move after leaving", async () => {
  const h = await open({ deferredTurns: [0] });
  h.minecraft.world.botPosition = { ...destination };
  await begin(h);
  await move(h);
  // The batch handoff sees the destination, but the settlement check must read again.
  const observe = h.minecraft.snapshot.bind(h.minecraft);
  const reads = vi.spyOn(h.minecraft, "snapshot").mockImplementationOnce(async (...args) => {
    const seen = await observe(...args);
    h.minecraft.world.botPosition = { x: 14, y: 64, z: 7 };
    return { ...seen, botPosition: { ...destination } };
  });
  h.codex.releaseTurnResult(0, result("active"));
  await h.untilExecutionSettled();
  expect(reads).toHaveBeenCalledTimes(2);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
  expect(h.autonomy.goalsCompleted).toBe(0);
  expect(h.taskTerminalReasons).toEqual(["failed"]);
  expect(h.minecraft.chatLog.at(-1)).toBe(unconfirmed);
});
it.each(["move first", "model first"])(
  "settles the final queued walk locally without a second tool turn, %s",
  async (order) => {
    const h = await open({ deferredTurns: [0], executionResponses: [result("stopped")] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const walk = h.minecraft.moveTo.bind(h.minecraft);
    h.minecraft.moveTo = async (target, signal) => {
      await walk(target, signal);
      if (order === "model first") await gate;
      signal.throwIfAborted();
      h.minecraft.world.botPosition = { ...destination, x: destination.x + 1 };
    };
    await begin(h);
    const queued = await h.executeRawTool("minecraft_enqueue_actions", {
      turnLease: h.budgetLeases[0],
      actions: [{ kind: "move_to", ...destination, summary: "步行" }],
    });
    try {
      expect(queued.isError).not.toBe(true);
      await vi.waitFor(() =>
        expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(1),
      );
      if (order === "move first") await h.actionRunner.waitForIdle();
      h.codex.releaseTurnResult(0, result("active"));
      if (order === "model first") {
        await h.untilExecutionSettled();
        expect(h.taskTerminalReasons).toEqual([]);
      }
    } finally {
      release();
    }
    await h.actionRunner.waitForIdle();
    await vi.waitFor(() => expect(h.taskTerminalReasons).toEqual(["completed"]));
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
    expect(h.budgetLeases).toHaveLength(1);
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(1);
    expect(h.autonomy.goalsCompleted).toBe(1);
    expect(h.taskController.current()).toBeNull();
    expect((await h.state.load()).unfinishedTaskSummary).toBeNull();
    expect(h.minecraft.chatLog).toEqual([]);
  },
);
it("keeps the destination across a queue replan and allows verified arrival", async () => {
  const h = await open({ deferredTurns: [0] });
  await begin(h);
  await move(h);
  h.minecraft.world.botPosition = { ...destination, x: destination.x + 1 };
  const reads = vi.spyOn(h.minecraft, "snapshot");
  h.codex.releaseTurnResult(0, result("active"));
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual(["completed"]);
  expect(h.autonomy.goalsCompleted).toBe(1);
  expect(h.minecraft.chatLog).toEqual([]);
  expect(reads).toHaveBeenCalledTimes(2);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
  expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(1);
});
it.each([
  ["!pause", "owner_stop"],
  ["!stop", "owner_stop"],
  ["new owner", "owner_changed"],
  ["world", "world_changed"],
  ["deadline", "timeout"],
] as const)("discards a late arrival observation after %s", async (event, reason) => {
  const h = await open({ deferredTurns: [0] });
  await begin(h);
  await move(h);
  h.minecraft.world.botPosition = { ...destination };
  const observe = h.minecraft.snapshot.bind(h.minecraft);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reads = vi
    .spyOn(h.minecraft, "snapshot")
    .mockImplementationOnce(observe)
    .mockImplementationOnce(async (...args) => {
      await gate;
      return observe(...args);
    });
  try {
    h.codex.releaseTurnResult(0, result("active"));
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
    if (event === "new owner")
      h.service.ownerIdentityChanged({
        ownerUsername: "OtherOwner",
        revision: 2,
        presence: "online",
        configured: true,
      });
    else if (event === "world") h.minecraft.emit({ kind: "world_changed" });
    else if (event === "deadline") h.fireTaskDeadline();
    else await h.ownerSays(event);
    await h.untilExecutionSettled();
  } finally {
    release();
  }
  expect(h.taskTerminalReasons).toEqual([reason]);
  expect(h.autonomy.goalsCompleted).toBe(0);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
  expect(h.minecraft.chatLog).not.toContain(unconfirmed);
  expect(h.minecraft.chatLog).not.toContain("我已经到了。");
});

it("does not publish an arrival once a newer owner message has arrived", async () => {
  const h = await open({ deferredTurns: [0] });
  await begin(h);
  await move(h);
  h.minecraft.world.botPosition = { ...destination };
  const observe = h.minecraft.snapshot.bind(h.minecraft);
  let received = false;
  vi.spyOn(h.minecraft, "snapshot")
    .mockImplementationOnce(observe)
    .mockImplementationOnce(async (...args) => {
      const seen = await observe(...args);
      received = h.service.submitOwnerMessage("别再继续往前走了");
      return seen;
    });
  h.codex.releaseTurnResult(0, result("active"));
  await h.untilExecutionSettled();
  expect(received).toBe(true);
  expect(h.taskTerminalReasons).not.toContain("completed");
  expect(h.autonomy.goalsCompleted).toBe(0);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
  await h.ownerSays("!stop");
});
it.each(["multi-step", "resource"])(
  "retains the next execution turn for a %s goal",
  async (kind) => {
    const proposed = JSON.parse(plan());
    if (kind === "resource") {
      proposed.task.resourceGoal = {
        itemName: "raw_iron",
        count: 2,
        origin: "have",
        maintenance: "none",
      };
      proposed.task.allowedActions.push("get_inventory");
    }
    const h = await open({ deferredTurns: [0, 1], intentResponses: [JSON.stringify(proposed)] });
    await begin(h, kind === "resource" ? instruction : "先走到 -13 64 7 再回来");
    await move(h);
    h.minecraft.world.botPosition = { ...destination };
    h.codex.releaseTurnResult(0, result("active"));
    await vi.waitFor(() => expect(h.codex.turnsFor("execution")).toHaveLength(2));
    expect(h.taskTerminalReasons).toEqual([]);
    expect(h.autonomy.goalsCompleted).toBe(0);
    await h.ownerSays("!stop");
    h.codex.releaseTurnResult(1, result());
    await h.untilExecutionSettled();
    expect(h.taskTerminalReasons).toEqual(["owner_stop"]);
  },
);
it("leaves a long move pending until the owner approves and the new position is visible", async () => {
  const h = await open({ deferredTurns: [0] });
  const long = { ...destination, x: -369 };
  const walk = h.minecraft.moveTo.bind(h.minecraft);
  h.minecraft.moveTo = async (target, signal) => {
    await walk(target, signal);
    h.minecraft.world.botPosition = { ...target };
  };
  await begin(h, "只走到 -369 64 7，别挖");
  await move(h, long);
  h.codex.releaseTurnResult(0, result());
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual([]);
  expect(h.service.submitDesktopConfirmation("!allow 1")).toBe(true);
  await vi.waitFor(() => expect(h.taskController.current()).toBeNull());
  expect(h.taskTerminalReasons).toEqual(["completed"]);
  expect(h.autonomy.goalsCompleted).toBe(1);
});
it.each(["看看背包", "如果走到 -13 64 7 会怎样？", "先走到 -13 64 7，再回来", "不要走到 -13 64 7"])(
  "does not infer an endpoint from %s",
  async (text) => {
    const h = await open();
    await h.ownerSays(text);
    expect(h.codex.turnsFor("execution")[0]?.text).not.toContain("步行到指定位置");
    expect(h.taskTerminalReasons).toEqual(["completed"]);
    expect(h.minecraft.chatLog).toEqual([]);
  },
);
it("retains the original lease, budget and endpoint when the owner only narrows harvesting", async () => {
  const followUp = JSON.stringify({
    kind: "continue_task",
    naturalReply: null,
    task: { goal: "走到目的地", allowedActions: ["get_state", "move_to"], requestedLimits: {} },
    memoryCandidates: [],
  });
  const h = await open({ deferredTurns: [0, 1], intentResponses: [plan(), followUp] });
  await begin(h, "只走到 -13 64 7");
  const original = h.taskController.current()!;
  const read = await h.executeRawTool("minecraft_get_state", { turnLease: h.budgetLeases[0] });
  expect(read.isError, read.text).not.toBe(true);
  const charged = h.taskController.budgetSnapshot().toolCalls;
  expect(charged).toBeGreaterThan(0);
  await h.emitOwnerText("别挖");
  await h.untilCodexTurns(2);
  expect(h.taskController.current()).toMatchObject({
    lease: original.lease,
    constraints: {
      walkDestination: destination,
      walkOnly: true,
      noHarvest: true,
      expiresAt: original.constraints!.expiresAt,
    },
  });
  expect(h.taskController.budgetSnapshot().toolCalls).toBe(charged);
  h.codex.releaseTurnResult(1, result());
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual(["failed"]);
  expect(h.autonomy.goalsCompleted).toBe(0);
});
it("keeps the original endpoint and restrictions while suspending for a separate query", async () => {
  const priority = JSON.stringify({
    kind: "priority_task",
    naturalReply: null,
    task: { goal: "看背包", allowedActions: ["get_inventory"], requestedLimits: {} },
    memoryCandidates: [],
  });
  const h = await open({ deferredTurns: [0, 1, 2], intentResponses: [plan(), priority] });
  await begin(h);
  const original = h.taskController.current()!;
  await h.emitOwnerText("先看下背包");
  await h.untilCodexTurns(2);
  expect(h.taskController.current()?.constraints?.walkDestination).toBeUndefined();
  h.codex.releaseTurnResult(1, result());
  await h.untilCodexTurns(3);
  const turns = h.codex.turnsFor("execution");
  expect(turns[1]?.text).not.toContain("步行到指定位置");
  expect(turns[2]?.text).toContain(
    '{"kind":"move_to","x":-13,"y":64,"z":7,"summary":"步行到指定位置"}',
  );
  expect(h.taskController.current()?.constraints).toMatchObject({
    walkDestination: destination,
    walkOnly: true,
    noHarvest: true,
    expiresAt: original.constraints!.expiresAt,
  });
  h.codex.releaseTurnResult(2, result());
  await h.untilExecutionSettled();
  expect(h.autonomy.goalsCompleted).toBe(1);
  expect(h.taskTerminalReasons.at(-1)).toBe("failed");
});
it("allows a statement of intent but rejects a premature arrival announcement through say", async () => {
  const h = await open({ deferredTurns: [0], intentResponses: [plan("收到了，我会走到那里。")] });
  await begin(h);
  expect(h.minecraft.chatLog).toEqual(["收到了，我会走到那里。"]);
  const announce = await h.executeRawTool("minecraft_say", {
    turnLease: h.budgetLeases[0],
    message: "我到了。",
  });
  expect(announce.isError).toBe(true);
  expect(h.minecraft.chatLog).not.toContain("我到了。");
  h.codex.releaseTurnResult(0, result("stopped"));
  await h.untilExecutionSettled();
  expect(h.minecraft.chatLog).not.toContain(unconfirmed);
  expect(h.taskTerminalReasons).toEqual(["failed"]);
});
it("does not complete when a fresh observation fails despite an earlier matching position", async () => {
  const h = await open({ deferredTurns: [0] });
  h.minecraft.world.botPosition = { ...destination };
  await begin(h);
  vi.spyOn(h.minecraft, "snapshot").mockRejectedValueOnce(new Error("unavailable"));
  h.codex.releaseTurnResult(0, result());
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual(["failed"]);
  expect(h.autonomy.goalsCompleted).toBe(0);
  expect(h.minecraft.chatLog.at(-1)).toBe(unconfirmed);
});
it("awaits the pending replan when a completed first leg stops short", async () => {
  const h = await open({ deferredTurns: [0, 1] });
  await begin(h);
  await move(h, { x: -4, y: 64, z: 2 });
  h.minecraft.world.botPosition = { x: -4, y: 64, z: 2 };
  h.codex.releaseTurnResult(0, result());
  await h.untilCodexTurns(2);
  expect(h.taskTerminalReasons).toEqual([]);
  expect(h.minecraft.chatLog).toEqual([]);
  h.minecraft.world.botPosition = { ...destination };
  h.codex.releaseTurnResult(1, result());
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual(["completed"]);
});
it("drops a stale arrival result after emergency stop", async () => {
  const h = await open({ deferredTurns: [0] });
  await begin(h);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const snapshot = vi.spyOn(h.minecraft, "snapshot").mockImplementationOnce(async () => {
    await gate;
    return { ...h.minecraft.world, botPosition: { ...destination } };
  });
  try {
    h.codex.releaseTurnResult(0, result());
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalled(), { timeout: 400 });
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "!stop" });
  } finally {
    release();
  }
  await h.untilExecutionSettled();
  expect(h.autonomy.goalsCompleted).toBe(0);
  expect(h.taskTerminalReasons).not.toContain("completed");
  expect(h.minecraft.chatLog).not.toContain(unconfirmed);
});

const arrivalQuestion = "刚才让你走的地方，到了吗？";
const chatResponse = (reply: string) =>
  JSON.stringify({ kind: "chat", reply, memoryCandidates: [] });
const confirmedHere = "我现在就在刚才指定的地点附近。";
const unknownHere = "我现在还不能确认是否到达。";
const claim = "我到了！有什么需要我帮忙的吗？";
async function finishedWalk(...replies: string[]) {
  const h = await open({
    deferredTurns: [0],
    intentResponses: [plan(), ...replies.map(chatResponse)],
  });
  await begin(h);
  await move(h);
  h.minecraft.world.botPosition = { ...destination };
  h.codex.releaseTurnResult(0, result("active"));
  await h.untilExecutionSettled();
  expect(h.taskTerminalReasons).toEqual(["completed"]);
  expect(h.minecraft.chatLog).toEqual([]);
  return h;
}
it("walk follow-up rechecks after the intent reply and does not reuse a successful answer", async () => {
  const h = await finishedWalk(claim, claim);
  h.minecraft.emit({ kind: "chat", username: "OtherPlayer", message: "到了吗？" });
  await h.ownerSays("到了吗？");
  expect(h.minecraft.chatLog).toEqual([confirmedHere]);
  const read = h.minecraft.snapshot.bind(h.minecraft);
  const observe = vi.spyOn(h.minecraft, "snapshot").mockImplementationOnce(async (...args) => {
    const seen = await read(...args);
    h.minecraft.world.botPosition = { ...destination, x: destination.x + 3 };
    return seen;
  });
  await h.ownerSays(arrivalQuestion);
  expect(observe).toHaveBeenCalledTimes(2);
  expect(h.minecraft.chatLog).toEqual([confirmedHere, unknownHere]);
  expect(h.codex.turnsFor("intent")).toHaveLength(3);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
  expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(1);
  expect(h.taskTerminalReasons).toEqual(["completed"]);
  expect(h.autonomy.goalsCompleted).toBe(1);
});
it("walk follow-up suppresses a false positive after the bot left the endpoint", async () => {
  const h = await finishedWalk(claim);
  h.minecraft.world.botPosition = { ...destination, z: destination.z + 2 };
  await h.ownerSays("你走到了吗？");
  expect(h.minecraft.chatLog).toEqual([unknownHere]);
  expect(h.taskController.current()).toBeNull();
});
it("walk follow-up with a failed final observation cannot publish a claim", async () => {
  const h = await finishedWalk(claim);
  const read = h.minecraft.snapshot.bind(h.minecraft);
  vi.spyOn(h.minecraft, "snapshot")
    .mockImplementationOnce(read)
    .mockRejectedValueOnce(new Error("missing"));
  await h.ownerSays("到了吗？");
  expect(h.minecraft.chatLog).toEqual([unknownHere]);
});
it("walk follow-up cannot upgrade a failed walk even at matching coordinates", async () => {
  const h = await open({ intentResponses: [plan(), chatResponse(claim)] });
  await h.ownerSays(instruction);
  expect(h.taskTerminalReasons).toEqual(["failed"]);
  h.minecraft.world.botPosition = { ...destination };
  await h.ownerSays(arrivalQuestion);
  expect(h.minecraft.chatLog).toEqual([unconfirmed, unknownHere]);
});
it.each(["clear", "stop", "restart", "world", "owner", "expiry", "other topic"])(
  "walk follow-up retires evidence on %s",
  async (event) => {
    const h = await finishedWalk(...(event === "other topic" ? ["天气不错。", claim] : [claim]));
    if (event === "clear") {
      await h.ownerSays("!memory clear");
      await h.ownerSays("!allow 1");
    } else if (event === "stop") {
      await h.ownerSays("!stop");
      await h.ownerSays("!resume");
    } else if (event === "restart") await h.restart();
    else if (event === "world") {
      h.minecraft.emit({ kind: "world_changed" });
      await h.ownerSays("!resume");
    } else if (event === "owner") {
      const identity = {
        configured: true,
        ownerUsername: "TestOwner",
        presence: "online" as const,
        revision: 2,
      };
      h.setOwnerIdentitySnapshot(identity);
      h.service.ownerIdentityChanged(identity);
      await h.ownerSays("!resume");
    } else if (event === "expiry") {
      const later = Date.now() + 60_000;
      vi.spyOn(Date, "now").mockReturnValue(later);
    } else await h.ownerSays("聊聊天气吧。");
    await h.ownerSays("到了吗？");
    expect(h.minecraft.chatLog.at(-1)).toBe(unknownHere);
    expect(h.taskController.current()).toBeNull();
  },
);
it.each([
  ["你到家了吗？", "我到家了，晚安。"],
  ["接着讲故事吧。", "我到了！小船在岸边大喊。"],
  ["如果我问你‘到了吗？’，你会怎么答？", "我到了，这是故事里的台词。"],
])("walk follow-up leaves unrelated chat untouched for %s", async (text, reply) => {
  const h = await finishedWalk(reply);
  const read = vi.spyOn(h.minecraft, "snapshot");
  await h.ownerSays(text);
  expect(h.minecraft.chatLog).toEqual([reply]);
  expect(read).toHaveBeenCalledTimes(1);
});

it("walk follow-up discards a late observation after an emergency stop", async () => {
  const h = await finishedWalk(claim);
  const read = h.minecraft.snapshot.bind(h.minecraft);
  const spy = vi
    .spyOn(h.minecraft, "snapshot")
    .mockImplementationOnce(read)
    .mockImplementationOnce(async (...args) => {
      const seen = await read(...args);
      await h.ownerSays("!stop");
      return seen;
    });
  await h.ownerSays("到了吗？");
  expect(spy).toHaveBeenCalledTimes(2);
  expect(h.minecraft.chatLog).toEqual(["已停止当前任务和所有动作。"]);
});
it("walk follow-up does not replay an expired handoff after idle revocation", async () => {
  const h = await finishedWalk(claim);
  h.taskController.stop("owner_stop");
  await h.ownerSays("到了吗？");
  expect(h.minecraft.chatLog).toEqual([unknownHere]);
});
it("walk follow-up leaves a request for clarification unchanged without a destination", async () => {
  const reply = "你说的是哪里？";
  const h = await open({ intentResponses: [chatResponse(reply)] });
  await h.ownerSays("到了吗？");
  expect(h.minecraft.chatLog).toEqual([reply]);
});

it("walk follow-up handles repeated owner messages in one merge with one fresh check", async () => {
  const h = await finishedWalk(claim, claim);
  const read = vi.spyOn(h.minecraft, "snapshot");
  h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "到了吗？" });
  await h.ownerSays("到了吗？");
  expect(h.minecraft.chatLog).toEqual([confirmedHere]);
  expect(read).toHaveBeenCalledTimes(2);
  h.minecraft.world.botPosition = { ...destination, y: destination.y + 2 };
  await h.ownerSays("走到刚才指定的位置了吗？");
  expect(h.minecraft.chatLog).toEqual([confirmedHere, unknownHere]);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
});
it("walk follow-up does not renew its lifetime just because the owner asked again", async () => {
  const h = await finishedWalk(claim, claim);
  const now = Date.now();
  const time = vi.spyOn(Date, "now").mockReturnValue(now + 50_000);
  await h.ownerSays("到了吗？");
  time.mockReturnValue(now + 60_000);
  await h.ownerSays("到了吗？");
  expect(h.minecraft.chatLog).toEqual([confirmedHere, unknownHere]);
});

it("walk follow-up never treats mixed owner messages as a closed question", async () => {
  const h = await finishedWalk("好，继续说小船的故事。");
  h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "到了吗？" });
  await h.ownerSays("先别回答，接着讲故事。");
  expect(h.minecraft.chatLog).toEqual(["好，继续说小船的故事。"]);
});
