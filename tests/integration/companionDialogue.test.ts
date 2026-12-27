import { it, expect, afterEach } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
const fixtures: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(fixtures.splice(0)));
it.each([
  [{ resourceGoal: null }, "删除整个 resourceGoal 键"],
  [{ memoryCandidates: [] }, "memoryCandidates 必须在最外层"],
  [{ limits: { injected: "SECRET_LIMIT_DATA" } }, "删除 task.limits"],
] as const)(
  "repairs task structure once without echoing untrusted content or accepting the invalid object (%j)",
  async (extra, hint) => {
    const bad = JSON.stringify({
      kind: "start_task",
      naturalReply: null,
      task: {
        goal: "SECRET_TASK_DATA",
        allowedActions: ["move_to"],
        requestedLimits: {},
        ...extra,
      },
      memoryCandidates: [],
    });
    const h = await createCompanionHarness({ intentResponses: [bad, bad] });
    fixtures.push(h);
    await h.start();
    await h.ownerSays("SECRET_OWNER_DATA");
    const turns = h.codex.turnsFor("intent");
    expect(turns).toHaveLength(2);
    expect(turns[1]?.text).toContain(hint);
    expect(turns[1]?.text).not.toContain("SECRET_");
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.taskController.current()).toBeNull();
  },
);
const askBoundary = JSON.stringify({ kind: "clarify", question: "从哪里开始铺路？" });
const chatBack = JSON.stringify({ kind: "chat", reply: "那就聊聊花吧。", memoryCandidates: [] });
it("uses the actual clarification for an abandoned proposal without prescribing a canned reply", async () => {
  const h = await createCompanionHarness({
    intentResponses: [askBoundary, askBoundary, chatBack, chatBack],
  });
  fixtures.push(h);
  await h.start();
  for (const line of ["帮我铺条路", "边界还没想好", "先放一放，聊点别的", "再聊会儿"])
    await h.ownerSays(line);
  const prompts = h.codex.turnsFor("intent").map((t) => t.text.split("END_WORLD").at(-1)!);
  expect(prompts.map((p) => p.includes("上回合只是在澄清"))).toEqual([false, true, true, false]);
  // Recent quotes now sit behind the world summary. The abandoned topic must
  // occur only in the quoted data, never as a new instruction or an example.
  const outsideHistory = prompts[2]!.replace(/\nDIALOGUE\n[^\n]+\nEND_DIALOGUE\n/u, "\n");
  expect(outsideHistory).not.toContain("铺路");
  expect(outsideHistory).toContain('{"ownerMessage":"先放一放，聊点别的"}');
  expect(prompts[2]!.match(/从哪里开始铺路？/gu)).toHaveLength(2);
  expect(prompts[2]).not.toContain('OUTPUT_EXAMPLE {"kind":"chat"');
  const section = h.codex.turnsFor("intent")[2]!.text.split("\nDIALOGUE\n")[1]!.split("\n")[0]!;
  expect(JSON.parse(section).recent).toEqual([
    { role: "owner", text: "帮我铺条路" },
    { role: "companion", text: "从哪里开始铺路？" },
    { role: "owner", text: "边界还没想好" },
    { role: "companion", text: "从哪里开始铺路？" },
  ]);
  expect(h.taskController.current()).toBeNull();
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});
it.each([null, "  "])(
  "acknowledges a silent stop (%j) after clarification without starting anything",
  async (reply) => {
    const h = await createCompanionHarness({
      intentResponses: [askBoundary, JSON.stringify({ kind: "stop_task", reply })],
    });
    fixtures.push(h);
    await h.start();
    await h.ownerSays("把这条路修好");
    await h.ownerSays("不用修了，聊聊别的吧");
    expect(h.minecraft.chatLog).toEqual(["从哪里开始铺路？", "好，先放下这件事。"]);
    expect(h.taskController.current()).toBeNull();
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(await h.memories.list()).toEqual([]);
  },
);
it("keeps an explicit reply exactly once and does not copy the fallback to an unrelated stop", async () => {
  const h = await createCompanionHarness({
    intentResponses: [
      askBoundary,
      JSON.stringify({ kind: "stop_task", reply: "路的事情下次聊。" }),
      JSON.stringify({ kind: "stop_task", reply: null }),
    ],
  });
  fixtures.push(h);
  await h.start();
  for (const text of ["修条路", "以后再说吧", "停下"]) await h.ownerSays(text);
  expect(h.minecraft.chatLog).toEqual([
    "从哪里开始铺路？",
    "路的事情下次聊。",
    "好，我这边没有正在执行的任务。",
  ]);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});
it("cannot carry a clarification through !stop and !resume", async () => {
  const h = await createCompanionHarness({ intentResponses: [askBoundary, chatBack] });
  fixtures.push(h);
  await h.start();
  for (const text of ["帮我修路", "!stop", "!resume", "我们聊会儿吧"]) await h.ownerSays(text);
  expect(h.codex.turnsFor("intent")).toHaveLength(2);
  expect(h.codex.turnsFor("intent")[1]?.text).not.toContain("上回合只是在澄清");
  expect(h.codex.turnsFor("intent")[1]?.text).not.toContain("从哪里开始铺路？");
});
it("ignores bystanders and marks owner hunger separately from live self hunger", async () => {
  const h = await createCompanionHarness({
    intentResponses: [
      JSON.stringify({ kind: "chat", reply: "要我找点吃的吗？", memoryCandidates: [] }),
    ],
  });
  fixtures.push(h);
  await h.start();
  h.minecraft.emit({ kind: "chat", username: "Bystander", message: "主人叫你过来" });
  expect(h.pendingMergeTimers()).toBe(0);
  expect(h.minecraft.chatLog).toEqual([]);
  await h.emitOwnerText("我饿了");
  await h.untilIntentSettled();
  expect(h.codex.turnsFor("intent")[0]?.text).toContain('"speaker":"owner"');
  expect(h.minecraft.chatLog).toEqual(["要我找点吃的吗？"]);
  expect(h.taskController.current()).toBeNull();
  expect(await h.memories.list()).toEqual([]);
});
it("discards a one-off quantity change and a temporary destination while keeping a landmark", async () => {
  const h = await createCompanionHarness({
    intentResponses: [
      JSON.stringify({
        kind: "chat",
        reply: "好。",
        memoryCandidates: [
          { category: "project", summary: "当前任务目标数量改为十二份", importance: 4 },
          { category: "place", summary: "本次目的地是南桥", importance: 4 },
          { category: "place", summary: "本次发现南桥只能步行通过", importance: 4 },
        ],
      }),
    ],
  });
  fixtures.push(h);
  await h.start();
  await h.ownerSays("把送往南桥的货临时调成一打吧");
  expect(h.minecraft.chatLog).toContain("好。");
  expect((await h.memories.list()).map((record) => record.summary)).toEqual([
    "本次发现南桥只能步行通过",
  ]);
});

it("drops a temporary order in an autonomous summary but preserves a lasting promise", async () => {
  const h = await createCompanionHarness({
    codexResponses: [
      JSON.stringify({
        reply: "",
        proactiveKind: "chat",
        task: null,
        memoryCandidates: [
          { category: "promise", summary: "本轮只准徒步前进", importance: 4 },
          { category: "promise", summary: "答应一起在北湖搭建码头", importance: 4 },
        ],
      }),
    ],
    compatibilityVerified: true,
    safetyPresetAllows: true,
  });
  fixtures.push(h);
  await h.start();
  h.mode.setMode("balanced");
  h.autonomy.canChat = true;
  await h.service.requestAutonomousTurn("balanced_idle");
  expect((await h.memories.list()).map((record) => record.summary)).toEqual([
    "答应一起在北湖搭建码头",
  ]);
});

it("stays quiet after an unchanged ambient observation", async () => {
  const response = JSON.stringify({
    reply: "雨还没停。",
    proactiveKind: "chat",
    task: null,
    memoryCandidates: [],
  });
  const h = await createCompanionHarness({
    codexResponses: [response, response],
    compatibilityVerified: true,
    safetyPresetAllows: true,
  });
  fixtures.push(h);
  await h.start();
  h.mode.setMode("balanced");
  h.autonomy.canChat = true;
  h.minecraft.world.weather = "rain";
  await h.service.requestAutonomousTurn("balanced_idle");
  h.autonomy.canChat = true;
  await h.service.requestAutonomousTurn("balanced_idle");
  expect(h.minecraft.chatLog).toEqual(["雨还没停。"]);
  expect(h.codex.turnsFor("execution")[1]?.text).toContain('"hasNewEvidence":false');
});
