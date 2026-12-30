import { ChatCompletionClient } from "../../src/codex/chatCompletionClient.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";
import { it, expect, vi } from "vitest";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import type { OwnerIntentContext } from "../../src/companion/intentRouter.js";
const defaults: Omit<OwnerIntentContext, "dialogue" | "ownerMessage"> = {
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
  activeTask: null,
  memories: [],
};
const text = "你还记得我睡前最喜欢听什么吗？";
it("preserves real dialogue but does not suggest an old transfer as the next social reply", async () => {
  const input: OwnerIntentContext = {
    ...defaults,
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
  ...defaults,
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
it.each(["花园的配色真舒服。", "今天钓鱼真放松。"])(
  "retains both speakers when rewriting an echo about %s",
  async (ownerMessage) => {
    const recent = Array.from({ length: 7 }, (_, i) => [
      { role: "owner" as const, text: "细节 " + i },
      { role: "companion" as const, text: "回应 " + i },
    ]).flat();
    const route = buildLocalFollowUp(
      { ...input, ownerMessage, dialogue: { ...input.dialogue!, recent } },
      "initial prompt",
    )!;
    const prompts: string[] = [];
    const result = JSON.parse(
      await route(async (prompt) => {
        prompts.push(prompt);
        return JSON.stringify(
          prompts.length === 1
            ? { kind: "chat", reply: ownerMessage }
            : { reply: "听着就很惬意。" },
        );
      }),
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain(JSON.stringify(recent.slice(-12)));
    expect(prompts[1]).not.toContain("细节 0");
    expect(prompts[1]).toContain(JSON.stringify(ownerMessage));
    expect(result).toEqual({ kind: "chat", reply: "听着就很惬意。", memoryCandidates: [] });
  },
);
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

const ending = "在入口旁边留出两排小灯笼，夜里沿着小路走到水池就能认清方向。";
const prior = "河堤旁的花园适合散步。" + ending;
function conversation(ownerMessage: string) {
  const context: OwnerIntentContext = {
    ownerMessage,
    ...defaults,
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: [
        { role: "owner", text: "河堤附近可以设计什么景观？" },
        { role: "companion", text: prior },
      ],
    },
  };
  return buildLocalFollowUp(context, "route-only-marker")!;
}
const topic = "用方块给天文馆设计一个展台。";
const stale = { kind: "chat", reply: "天文馆的布局有很多选择。" + ending, memoryCandidates: [] };
const fresh = "星空投影可以展示春季和秋季的星座变化。";
const classify = (type: string) =>
  JSON.stringify({ type, proposal: "", subject: "天文馆", request: "讨论展品" });

it.each([
  [{ reply: fresh }, true],
  [{ reply: fresh, memoryCandidates: [{}] }, false],
  [{ kind: "start_task", task: { goal: "Make an exhibit" } }, false],
  [{ reply: prior }, false],
  [{ reply: "我马上面向石桥。" }, false],
] as const)("limits copied-tail repair to fresh speech %j", async (revision, valid) => {
  const complete = vi.fn(async () => JSON.stringify(stale)).mockResolvedValueOnce(classify("work"));
  const repair = vi.fn(async (_prompt: string) => JSON.stringify(revision));
  const answer = JSON.parse(await conversation(topic)(complete, repair));
  expect(complete).toHaveBeenCalledTimes(2);
  expect(repair).toHaveBeenCalledOnce();
  const prompt = repair.mock.calls[0]![0];
  expect(prompt).toContain(topic);
  expect(prompt).toContain(prior);
  expect(prompt).not.toContain(stale.reply);
  expect(prompt).not.toContain("route-only-marker");
  expect(answer).toEqual(valid ? { ...stale, reply: fresh } : stale);
});

it.each([
  ["请复述你刚刚说的原话。", stale],
  [topic, { ...stale, memoryCandidates: [{ type: "preference" }] }],
  [topic, { kind: "clarify", question: ending }],
  [topic, { ...stale, reply: "看星星也很有趣。" }],
] as const)(
  "does not rewrite intentional quotes, data or short replies %s",
  async (message, decision) => {
    const complete = vi
      .fn(async () => JSON.stringify(decision))
      .mockResolvedValueOnce(classify("work"));
    const repair = vi.fn(async () => JSON.stringify({ reply: fresh }));
    expect(JSON.parse(await conversation(message)(complete, repair))).toEqual(decision);
    expect(repair).not.toHaveBeenCalled();
  },
);

it.each([
  [2034, "尚未到来"],
  [2035, "是今年"],
  [2036, "已经过去"],
] as const)("uses the runtime year %i only in the speech prompt", async (year, relation) => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(year, 4, 2));
    const prompts: string[] = [];
    const reply = "展馆的开幕日期还要查公告。";
    const answer = await conversation("有人说展馆要到2035年才开幕。")(async (prompt) => {
      prompts.push(prompt);
      return prompt.startsWith("你在审阅") ? classify("talk") : JSON.stringify({ reply });
    });
    expect(prompts.at(-1)).toContain("2035年" + relation);
    if (prompts.length > 1) expect(prompts[0]).not.toContain("当前公历年份");
    expect(JSON.parse(answer)).toEqual({ kind: "chat", reply, memoryCandidates: [] });
  } finally {
    vi.useRealTimers();
  }
});
it("does not treat a collection size as a date", async () => {
  const prompts: string[] = [];
  await conversation("展馆的相册里收了2035张照片。")(async (prompt) => {
    prompts.push(prompt);
    return prompt.startsWith("你在审阅")
      ? classify("talk")
      : JSON.stringify({ reply: "可以按星座给照片分组。" });
  });
  expect(prompts.join(" ")).not.toContain("当前公历年份");
});
