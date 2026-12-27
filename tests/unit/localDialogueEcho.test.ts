import { ChatCompletionClient } from "../../src/codex/chatCompletionClient.js";
import { it, expect } from "vitest";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import type { OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";
const contextDefaults: Omit<OwnerIntentContext, "ownerMessage" | "dialogue"> = {
  mode: "friend",
  profile: createDefaultCompanionProfile("00000000-0000-4000-8000-000000000001"),
  world: {
    botPosition: { x: 0, y: 64, z: 0 },
    health: 20,
    food: 20,
    timeOfDay: 1000,
    weather: "clear",
    inventorySummary: [],
    nearbyHostiles: [],
  },
  memories: [],
  activeTask: null,
};
const text = "你还记得我睡前最喜欢听什么吗？";
it("preserves real dialogue but does not suggest an old transfer as the next social reply", async () => {
  const input: OwnerIntentContext = {
    ...contextDefaults,
    ownerMessage: "我有两节电池，一节原装的。",
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: [
        { role: "owner", text: "我在淘二手相机。" },
        { role: "companion", text: "打算拍什么？" },
        { role: "owner", text: "请给我两个苹果。" },
        { role: "companion", text: "我先核对 2 个苹果，再当面丢给你。" },
        { role: "companion", text: "你捡到了 2 个苹果。" },
      ],
    },
  };
  const route = buildLocalFollowUp(input, "full")!;
  const calls: string[] = [];
  await route(async (p) => {
    calls.push(p);
    return JSON.stringify({ reply: "原装电池还好用吗？" });
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("二手相机");
  expect(calls[0]).toContain("打算拍什么");
  expect(calls[0]).not.toContain("苹果");
});
const input: OwnerIntentContext = {
  ...contextDefaults,
  ownerMessage: text,
  dialogue: {
    speaker: "owner",
    preferences: {},
    hasNewEvidence: true,
    recent: [
      { role: "owner", text: "我睡前最喜欢听的是风铃。" },
      { role: "companion", text: "风铃很动听。" },
      { role: "owner", text: "不对，我睡前最喜欢听的是雨打芭蕉。" },
    ],
  },
};
it.each([false, true])(
  "repairs echoed questions once, without tools or a new intent pass (%s)",
  async (repeated) => {
    const route = buildLocalFollowUp(input, "ordinary router")!;
    const prompts: string[] = [];
    const value = JSON.parse(
      await route(async (p) => {
        if (p.startsWith("你在审阅"))
          return JSON.stringify({
            type: "talk",
            proposal: "",
            request: "询问之前偏好",
            subject: "声音",
          });
        prompts.push(p);
        return JSON.stringify({ reply: prompts.length === 1 || repeated ? text : "雨打芭蕉。" });
      }),
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("雨打芭蕉");
    expect(prompts[1]).not.toContain("ordinary router");
    expect(value.kind).toBe("chat");
    expect(value.reply).toMatch(repeated ? /不确定|没把握|没能.*确认答案/u : /雨打芭蕉/u);
    expect(value.reply).not.toBe(text);
    expect(value.memoryCandidates).toEqual([]);
  },
);
it("actually repairs a question after classification and speech through the real two-call client", async () => {
  const ownerMessage = "现在得去哪儿碰头？";
  const context = {
    ...input,
    ownerMessage,
    dialogue: {
      ...input.dialogue!,
      recent: [{ role: "owner" as const, text: "地点调整，改成操场。" }],
    },
  };
  const follow = buildLocalFollowUp(context, "full")!;
  const responses = [
    { type: "topic", request: "询问地点", proposal: "", subject: "地点" },
    { reply: ownerMessage },
    { reply: "操场。" },
  ];
  const client = new ChatCompletionClient("local", {
    start: async () => {},
    stop: async () => {},
    complete: async (body) => {
      const b = JSON.parse(body);
      expect(b.tools).toBeUndefined();
      return {
        choices: [
          { finish_reason: "stop", message: { content: JSON.stringify(responses.shift()) } },
        ],
      };
    },
  });
  await client.start();
  try {
    const thread = await client.startThread({
      cwd: ".",
      model: "qwen3:8b",
      reasoningEffort: "low",
    });
    const outcome = await client.sendTurn(thread, "full", undefined, follow);
    expect(JSON.parse(outcome.text).reply).toBe("操场。");
    expect(responses).toHaveLength(0);
  } finally {
    await client.stop();
  }
});
it("asks for a direct answer when a recalled name is echoed back as a guess", async () => {
  const value = {
    ...input,
    ownerMessage: "我给昨天的日记取了个什么名字？",
    dialogue: {
      ...input.dialogue!,
      recalled: [{ role: "owner" as const, text: "我给昨天的日记取名《远航》。" }],
    },
  };
  const follow = buildLocalFollowUp(value, "full")!;
  const replies = ["是《远航》吗？", "远航"];
  const reply = JSON.parse(
    await follow(async (p) =>
      p.startsWith("你在审阅")
        ? JSON.stringify({ type: "talk", proposal: "", request: "询问", subject: "名字" })
        : JSON.stringify({ reply: replies.shift() }),
    ),
  );
  expect(reply.reply).toBe("远航");
});
