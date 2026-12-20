import { it, expect } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
const task = JSON.stringify({
  kind: "start_task",
  naturalReply: null,
  task: { goal: "查看周围", allowedActions: ["get_state"], requestedLimits: {} },
  memoryCandidates: [],
});
it.each([
  "对，我得想办法换回来。",
  "我刚才说反了，和我去车站的是我姐。",
  "把画的东西写进一句话里吧。",
  "这下说清楚了。",
])(
  "rejects action proposals for a personal statement or writing request across providers: %s",
  async (text) => {
    const h = await createCompanionHarness({ intentResponses: [task] });
    try {
      await h.start();
      await h.ownerSays(text);
      expect(h.codex.turnsFor("intent")).toHaveLength(1);
      expect(h.codex.turnsFor("execution")).toHaveLength(0);
      expect(h.taskAuditEvents).not.toContain("task_started");
    } finally {
      await teardownCompanionHarnesses([h]);
    }
  },
);
