import { it, expect, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
const chat = JSON.stringify({ kind: "chat", reply: "在听呢。", memoryCandidates: [] });
it("drops earlier session facts before handling a privacy request and later recall", async () => {
  const h = await createCompanionHarness({ intentResponses: [chat, chat, chat] });
  try {
    await h.start();
    await h.ownerSays("我家猫叫糖球。");
    await h.ownerSays("请忘掉刚才说的名字。");
    await h.ownerSays("之前我家猫叫什么？");
    const [first, privacy, recall] = h.codex.turnsFor("intent");
    expect(privacy!.text).not.toContain("糖球");
    expect(recall!.text).not.toContain("糖球");
    expect(privacy!.threadId).not.toBe(first!.threadId);
  } finally {
    await teardownCompanionHarnesses([h]);
  }
});
it.each(["附近有没有小麦？", "过来"])(
  "retires an offer after %s while preserving a prior personal fact for explicit recall",
  async (message) => {
    const offer = "要我去采小麦吗？";
    const h = await createCompanionHarness({
      compatibilityVerified: true,
      safetyPresetAllows: true,
      intentResponses: [chat, JSON.stringify({ kind: "clarify", question: offer }), chat, chat],
    });
    h.minecraft.ownerOnline = true;
    Object.assign(h.minecraft, { teleportToOwner: async () => {} });
    try {
      await h.start();
      await h.ownerSays("我家猫叫糖球。");
      await h.ownerSays("有点想吃面包。");
      expect(h.minecraft.chatLog.at(-1)).toBe(offer);
      expect(h.service.submitOwnerMessage(message)).toBe(true);
      h.fireMergeTimers();
      await vi.waitFor(() => expect(h.service.recentTranscript().at(-1)?.role).toBe("companion"));
      await h.ownerSays("好呀");
      const answer = h.codex.turnsFor("intent").at(-1)!.text;
      expect(answer).not.toContain(offer);
      expect(answer).not.toContain("糖球");
      await h.ownerSays("之前我家猫叫什么？");
      const recall = h.codex.turnsFor("intent").at(-1)!.text;
      expect(recall).toContain("糖球");
      expect(recall).not.toContain(offer);
      expect(h.taskAuditEvents).not.toContain("task_started");
      expect(h.codex.turnsFor("execution")).toHaveLength(0);
    } finally {
      await teardownCompanionHarnesses([h]);
    }
  },
);
it("uses earlier owner statements only for a matching question and never as task authority", async () => {
  const h = await createCompanionHarness({
    intentResponses: [
      ...Array(9).fill(chat),
      JSON.stringify({
        kind: "start_task",
        naturalReply: null,
        task: { goal: "检查当前状态", allowedActions: ["get_state"], requestedLimits: {} },
        memoryCandidates: [],
      }),
      chat,
    ],
  });
  try {
    await h.start();
    await h.ownerSays("我们小组给这篇随笔定的标题是《江南雨》。");
    for (let i = 0; i < 8; i++)
      await h.ownerSays("想再听一段关于花园的趣事，第" + (i + 1) + "段。");
    expect(h.codex.turnsFor("intent").at(-1)!.text).not.toContain("江南雨");
    await h.ownerSays("你还记得之前那篇随笔的标题吗？");
    const question = h.codex.turnsFor("intent").at(-1)!.text;
    expect(question).toContain("江南雨");
    expect(h.taskAuditEvents).not.toContain("task_started");
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    await h.ownerSays("再聊聊花园里的故事。");
    expect(h.codex.turnsFor("intent").at(-1)!.text).not.toContain("江南雨");
  } finally {
    await teardownCompanionHarnesses([h]);
  }
});
