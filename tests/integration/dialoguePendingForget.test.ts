import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";
import {
  createCompanionHarness,
  outcome,
  teardownCompanionHarnesses,
} from "../support/companionHarness.js";

it.each(["owner", "proactive", "recovery"])(
  "does not publish or replay a forgotten name while a %s reply is waiting to save a place",
  async (source) => {
    const proactive = source === "proactive";
    const recovery = source === "recovery";
    const execution = proactive || recovery;
    const storageDirectory = await mkdtemp(join(tmpdir(), "lily-pending-forget-"));
    const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
    const saved = await store.applyPreference(
      { ownerKey: "testowner", sourceTurn: 1, key: "address", value: "小柠", scope: "global" },
      0,
    );
    const answer = JSON.stringify({
      ...(proactive ? { task: null, proactiveKind: "chat" } : { kind: "chat" }),
      reply: "小柠，我记得。",
      memoryCandidates: [{ category: "place", summary: "河边有座小桥", importance: 4 }],
    });
    const h = await createCompanionHarness({
      storageDirectory,
      scopedMemories: store,
      ...(recovery
        ? {
            persistedState: {
              lastMode: "friend",
              paused: true,
              unfinishedTaskSummary: JSON.stringify({ goal: "帮小柠看看河边" }),
            },
          }
        : {}),
      deferredIntentTurns: execution ? [] : [0],
      deferredTurns: execution ? [0] : [],
      executionResponses: recovery
        ? [
            outcome({
              reply: "小柠，我记得。",
              memoryCandidates: [{ category: "place", summary: "河边有座小桥", importance: 4 }],
            }),
            outcome(),
          ]
        : proactive
          ? [answer]
          : [],
      intentResponses: [
        ...(execution ? [] : [answer]),
        JSON.stringify({ kind: "chat", reply: "我在。", memoryCandidates: [] }),
      ],
    });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      await h.start();
      let idle: Promise<void> | undefined;
      const role = execution ? "execution" : "intent";
      if (recovery) {
        expect(h.service.requestDesktopRecovery()).toBe(true);
        await h.untilCodexTurns(1);
      } else if (proactive) {
        await h.ownerSays("!mode balanced");
        idle = h.service.requestAutonomousTurn("balanced_idle");
        await h.untilCodexTurns(1);
      } else await h.emitOwnerText("河边有座小桥，你还记得吗？");
      const old = h.codex.turnsFor(role)[0]!;
      expect(old.text).toContain("小柠");
      // Hold the desktop deletion at commit so the reply's real addBatch queues behind it.
      const rename = nodeAtomicJsonFileIo.rename;
      vi.spyOn(nodeAtomicJsonFileIo, "rename").mockImplementation(async (source, destination) => {
        if (destination.endsWith("scope.json")) {
          entered.resolve();
          await release.promise;
        }
        await rename(source, destination);
      });
      const add = vi.spyOn(store, "addBatch");
      const deletion = store.forgetAtRevision(
        saved.envelope.revision,
        saved.record!.id,
        saved.record!.revision,
      );
      try {
        await entered.promise;
        h.codex.releaseTurnResultFor(role);
        await vi.waitFor(() => expect(add).toHaveBeenCalledOnce());
      } finally {
        release.resolve();
        await deletion;
      }
      await idle;
      await h.untilTurnSettled();
      if (recovery) {
        expect.soft((await store.export()).records).toEqual([]);
        expect(h.mode.snapshot().paused).toBe(true);
        expect(h.service.requestDesktopRecovery()).toBe(true);
        await h.untilExecutionSettled();
        expect(h.codex.turnsFor("execution")[1]?.text).not.toContain("小柠");
      }
      await h.ownerSays("刚才你说了什么？");
      const next = h.codex.turnsFor("intent").at(-1)!;
      if (!execution) expect(next.threadId).not.toBe(old.threadId);
      expect.soft(h.minecraft.chatLog.join("")).not.toContain("小柠");
      expect(next.text).not.toContain("小柠");
      expect((await store.export()).records).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      await teardownCompanionHarnesses([h]);
    }
  },
);

it("retires an interrupted task instead of forwarding or replanning its forgotten name", async () => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "lily-forget-task-"));
  const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
  const saved = await store.applyPreference(
    { ownerKey: "testowner", sourceTurn: 1, key: "address", value: "小柠", scope: "global" },
    0,
  );
  const goal = "替小柠确认天气";
  const h = await createCompanionHarness({
    storageDirectory,
    scopedMemories: store,
    deferredTurns: [0],
    intentResponses: [
      JSON.stringify({
        kind: "start_task",
        naturalReply: null,
        task: { goal, allowedActions: ["get_state"], requestedLimits: {} },
        memoryCandidates: [],
      }),
      JSON.stringify({ kind: "chat", reply: "我在。", memoryCandidates: [] }),
    ],
    executionResponses: [
      JSON.stringify({ reply: "已确认。", status: "completed", memoryCandidates: [] }),
    ],
  });
  try {
    await h.start();
    await h.emitOwnerText("看看天气");
    await h.untilCodexTurns(1);
    expect(h.taskController.current()?.disclosure.goal).toBe(goal);
    await store.forgetAtRevision(saved.envelope.revision, saved.record!.id, saved.record!.revision);
    await h.untilExecutionSettled();
    expect.soft(h.taskController.current()).toBeNull();
    await h.ownerSays("在吗");
    const [first, next] = h.codex.turnsFor("intent");
    expect(next!.threadId).not.toBe(first!.threadId);
    expect.soft(next!.text).not.toContain("小柠");
    expect.soft(h.codex.turnsFor("execution")).toHaveLength(1);
    expect(h.taskController.current()).toBeNull();
  } finally {
    await teardownCompanionHarnesses([h]);
  }
});

it("retires an already published owner question when its address is forgotten", async () => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "lily-forget-question-"));
  const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
  const saved = await store.applyPreference(
    { ownerKey: "testowner", sourceTurn: 1, key: "address", value: "小柠", scope: "global" },
    0,
  );
  const h = await createCompanionHarness({
    storageDirectory,
    scopedMemories: store,
    deferredTurns: [0],
    intentResponses: [
      JSON.stringify({
        kind: "start_task",
        naturalReply: null,
        task: {
          goal: "找附近的小麦",
          allowedActions: ["get_state", "ask_owner"],
          requestedLimits: {},
        },
        memoryCandidates: [],
      }),
      JSON.stringify({ kind: "chat", reply: "我在。", memoryCandidates: [] }),
    ],
  });
  try {
    await h.start();
    await h.emitOwnerText("找找附近的小麦");
    await h.untilCodexTurns(1);
    const question = "小柠，庄稼在哪边？";
    const result = await h.executeRawTool("minecraft_ask_owner", {
      turnLease: h.budgetLeases[0],
      purpose: "location_hint",
      question,
    });
    expect(JSON.parse(result.text)).toEqual({ status: "waiting_owner" });
    await h.untilExecutionSettled();
    expect(h.minecraft.chatLog).toContain(question);
    await store.forgetAtRevision(saved.envelope.revision, saved.record!.id, saved.record!.revision);
    await h.emitOwnerText("在吗");
    await h.untilChat("我在。");
    const [first, next] = h.codex.turnsFor("intent");
    expect(next!.threadId).not.toBe(first!.threadId);
    const context = /\nCONTEXT\n([^\n]+)\nEND_CONTEXT\n/u.exec(next!.text);
    expect(JSON.parse(context![1]!).ownerQuestion).toBeNull();
    expect(next!.text).not.toContain("小柠");
    expect(h.taskController.current()).toBeNull();
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
  } finally {
    await teardownCompanionHarnesses([h]);
  }
});
