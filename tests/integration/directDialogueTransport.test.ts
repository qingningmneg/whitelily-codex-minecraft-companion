import { expect, it } from "vitest";
import { ChatCompletionClient } from "../../src/codex/chatCompletionClient.js";
import { createMinecraftDynamicTools } from "../../src/codex/minecraftDynamicTools.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

type Body = {
  model: string;
  messages: { role: string; content: string }[];
  tools?: unknown[];
};

const hungry = "有点饿了,你去找点东西吃呗";
const question = "想吃点什么？";
const noPreference = "随便吧,我都可以";
const offer = "有熟鳕鱼、烤三文鱼和面包，想选哪种？";
const confirm = "选熟鳕鱼，可以吗？";
const task = {
  kind: "start_task",
  naturalReply: null,
  task: { goal: "说出食物选项", allowedActions: ["say"], requestedLimits: {} },
  memoryCandidates: [],
};

it.each(["deepseek-chat", "deepseek-reasoner", "qwen3:8b"])(
  "sends only the visible exchange across %s intent and execution requests, then forgets on world change",
  async (model) => {
    const reasoning = model === "deepseek-reasoner";
    const local = model === "qwen3:8b";
    const h = await createCompanionHarness({
      runtimeReasoningEffort: reasoning ? "medium" : "low",
    });
    const requests: Body[] = [];
    const classifications: Body[] = [];
    const intents = [
      { kind: "clarify", question },
      task,
      // The next user turn must quote the single line actually sent to Minecraft.
      { kind: "clarify", question: "选熟鳕鱼，\r\n可以吗？" },
      task,
      { kind: "chat", reply: "新世界见。", memoryCandidates: [] },
    ];
    const spoken = [offer, "就选熟鳕鱼。"];
    const client = new ChatCompletionClient(local ? "local" : "deepseek", {
      async start() {},
      async stop() {},
      async complete(body) {
        const request: Body = JSON.parse(body);
        const assistant = { role: "assistant", reasoning_content: "private-reasoning" };
        if (request.messages[0]?.content.startsWith("你在审阅两个人的历史对话。")) {
          classifications.push(request);
          const answer = {
            proposal: "讨论选择",
            request: "主人回应提议",
            type: "work",
            subject: "私有分析",
          };
          return {
            choices: [
              { finish_reason: "stop", message: { ...assistant, content: JSON.stringify(answer) } },
            ],
          };
        }
        requests.push(request);
        if (request.tools && request.messages.length === 1) {
          const args = { message: spoken.shift(), turnLease: h.budgetLeases.at(-1) };
          const call = {
            id: "private-call",
            type: "function",
            function: { name: "minecraft_say", arguments: JSON.stringify(args) },
          };
          const message = { ...assistant, content: null, tool_calls: [call] };
          return { choices: [{ finish_reason: "tool_calls", message }] };
        }
        const answer = request.tools
          ? { status: "completed", reply: "private-summary", memoryCandidates: [] }
          : intents.shift();
        const message = { ...assistant, content: JSON.stringify(answer) };
        return { choices: [{ finish_reason: "stop", message }] };
      },
    });
    client.configureDynamicTools(
      createMinecraftDynamicTools({
        ...h,
        preparePublicSpeech: (input) => h.service.preparePublicSpeech(input),
        ownerUsername: () => "TestOwner",
        worldGeneration: () => h.service.queueExecutionContext()?.worldGeneration ?? 0,
        safetyContextProvider: async () => ({
          spawn: { x: 0, y: 64, z: 0 },
          owner: { x: 0, y: 64, z: 0 },
        }),
      }),
    );
    h.codex.startThread = client.startThread.bind(client);
    h.codex.closeThread = client.closeThread.bind(client);
    h.codex.interrupt = client.interrupt.bind(client);
    h.codex.sendTurn = client.sendTurn.bind(client);
    const ask = async (text: string, reply: string) => {
      const index = requests.length;
      if (text === "鱼吧") h.minecraft.emit({ kind: "chat", username: "TestOwner", message: text });
      else expect(h.service.submitOwnerMessage(text)).toBe(true);
      h.fireMergeTimers();
      await h.untilChat(reply);
      await h.untilTurnSettled();
      return requests.slice(index);
    };
    try {
      await client.start();
      await h.service.start(model);
      await ask(hungry, question);
      const first = await ask(noPreference, offer);
      expect(first.at(-1)?.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
      const [pick] = await ask("鱼吧", confirm);
      const [yes, execution] = await ask("可以呀", "就选熟鳕鱼。");
      expect(h.minecraft.chatLog).toEqual([question, offer, confirm, "就选熟鳕鱼。"]);
      h.minecraft.emit({ kind: "world_changed" });
      await h.ownerSays("!resume");
      const [fresh] = await ask("新存档你好", "新世界见。");
      expect(classifications).toHaveLength(local ? 3 : 0);
      for (const [i, request] of classifications.entries()) {
        expect(request.tools).toBeUndefined();
        expect(request.messages).toHaveLength(1);
        const prompt = request.messages[0]!.content;
        expect(prompt).toContain(
          "【最新要分类的消息】主人说：" + JSON.stringify([noPreference, "鱼吧", "可以呀"][i]),
        );
        expect(prompt).toContain("白百合说：" + JSON.stringify([question, offer, confirm][i]));
        expect(prompt).not.toMatch(/private-|私有分析|turnLease|taskLease/u);
      }
      expect(JSON.stringify(requests)).not.toContain("私有分析");
      const owner = (text: string) => ({ role: "owner", text });
      const lily = (text: string) => ({ role: "companion", text });
      const choices = [owner(hungry), lily(question), owner(noPreference), lily(offer)];
      const pending = [...choices, owner("鱼吧"), lily(confirm)];
      for (const [request, current, recent] of [
        [pick!, "鱼吧", choices],
        [yes!, "可以呀", pending],
        [execution!, "可以呀", pending],
        [fresh!, "新存档你好", []],
      ] as const) {
        expect(request.model).toBe(local ? model : "deepseek-flash");
        if (!local)
          expect(request).toMatchObject({ thinking: { type: reasoning ? "enabled" : "disabled" } });
        expect(!!request.tools).toBe(request === execution);
        expect(request.messages).toEqual([{ role: "user", content: expect.any(String) }]);
        const prompt = request.messages[0]!.content;
        expect(prompt.split(current)).toHaveLength(2);
        const section = /\nDIALOGUE\n([^\n]+)\nEND_DIALOGUE\n/u.exec(prompt)![1]!;
        expect(JSON.parse(section).recent ?? []).toEqual(recent);
        expect(JSON.stringify(request)).not.toMatch(/private-(?:reasoning|call|summary)/u);
        expect(JSON.stringify(request)).not.toContain(h.budgetLeases[0]);
      }
      for (const text of [hungry, offer, confirm, "鱼吧", "可以呀"]) {
        expect(JSON.stringify(fresh)).not.toContain(text);
      }
    } finally {
      await teardownCompanionHarnesses([h]);
      await client.stop();
    }
  },
);
