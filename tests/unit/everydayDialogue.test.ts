import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

function scene(ownerMessage: string, topic = "今天下班碰到个挺尴尬的事。"): OwnerIntentContext {
  return {
    ownerMessage,
    mode: "friend",
    profile: createDefaultCompanionProfile("00000000-0000-4000-8000-000000000001"),
    world: {
      botPosition: { x: 0, y: 64, z: 0 },
      health: 20,
      food: 20,
      timeOfDay: 1300,
      weather: "clear",
      inventorySummary: [{ name: "bread", count: 4 }],
      nearbyHostiles: [],
    },
    memories: [],
    activeTask: null,
    dialogue: {
      speaker: "owner",
      hasNewEvidence: true,
      preferences: {},
      recent: [
        { role: "owner", text: topic },
        { role: "companion", text: "嗯，我在听。" },
      ],
    },
  };
}
const staleAnalysis = JSON.stringify({
  proposal: "交付物品",
  request: "主人想让我交给他",
  subject: "面包",
  type: "give",
});
it.each([
  ["要不用纸牌吧。", "目前的候选是纸牌和玻璃球。"],
  ["名字够怪的吧，帮我带上它写个观察笔记的标题。", "我管这段录音叫汽水瓶。"],
  ["我要用倒影，帮我带上它写个新标题。", "画面里有一棵树。"],
  ["先各管一边好了。", "两盏灯，暖色那盏归我还是她？"],
  ["先各做一份吧。", "我和同事要分工写两份报告。"],
  ["开会时请它做个香味报告怎么样？", "阳台上的蔬菜要开会。"],
  ["招牌，雨鞋，垃圾桶。", "先找三样蓝色的东西吧。"],
  ["大巴、纸巾、长椅。", "说说你看到的三样东西。"],
  ["门口两把黑伞长得一模一样，我顺手拿错了。", "今天下班碰到个挺尴尬的事。"],
  ["要拿个蛋糕坐地铁，方盒子得抱一路。", "能说件事吗？"],
  ["要分两盏灯，暖色那盏归我还是她？", "她喜欢亮堂，我更喜欢暖光。"],
  ["我表姐做手工，我写东西。", "我跟表姐合租了一套房子。"],
  ["刚才说反了，带路的人其实是我姐。", "我跟姐姐在火车站碰上了。"],
  ["我这次没唱错，心里却有点堵。", "我第一次参加合唱演出。"],
  ["我的是弯柄，拿回来这把是直柄。", "今天下班碰到个挺尴尬的事。"],
  ["对，我得想办法换回来。", "我顺手拿错了伞。"],
  ["我背包里就一件黄雨衣和一把蓝伞。", "我在等渡船。"],
  ["量错了，高是十八，底边没变。", "蛋糕坐地铁得抱一路。"],
  ["带上刚纠正的名字，写一句就好。", "我把同学名说反了。"],
  ["我读一遍试试。", "我想给他写条短信。"],
  ["我选补发。", "店员说可以退钱或补发。"],
  ["给盆上写个俏皮的标签。", "家里新种的小花。"],
  ["只在岸边观景台拍。", "我们约了拍照。"],
  ["请给我一个三秒内看懂的开头。", "我打算写篇短文。"],
  ["买回家的是古董铅笔盒。", "我看中了两样礼物。"],
  ["我决定抱着箱子看风景。", "得付多少钱？"],
  ["得付多少？", "我打算坐火车。"],
  ["要不用脚步声吧。", "纠结两个选项，脚步声和背景音乐。"],
  ["要不用木头牌吧。", "我挑了两种方案，木头牌和纸牌。"],
  ["算了，还是改用兔子。", "最早的想法是绣一顶礼帽。"],
  ["我重新选了图案，想要一辆车。", "我在设计装饰。"],
  ["我看中的是后者。", "银色的便宜，黑色的带微距镜头。"],
  ["两块电池，一块原装一块副厂。", "你捡到了两块面包。"],
  ["我想拿它拍雨后的月季。", "我在买相机。"],
  ["我拿这个当参考。", "想谢谢他。"],
  ["好，就这两个限制，给我一个版本。", "帮我拟条短信。"],
  ["给乐队加条只能轻轻敲的规定怎么样？", "我在家敲鼓。"],
  ["把我选的署名放在信的末尾，只给我落款。", "署名用笔名。"],
  ["我有没调味的肉和白菜。", "在想怎么救这锅汤。"],
  ["搬椅子和调电视方向哪个方便？", "想在我家放电影。"],
  ["打算给各自的收纳盒也贴上对应的颜色。", "我用蓝色便签，她用黄色的。"],
  ["把画的东西写进一句话里吧。", "我在给朋友做卡片。"],
  ["有没有不用碰它也能验证的办法？", "拐角有根排气管漏风。"],
  ["按我刚说的习惯，那张应该是什么颜色？", "我用蓝色便签，她用黄色的。"],
  ["所以给她穿的那件是什么颜色？", "我带了外套。"],
  ["我准备去超市买些橘子。", "我快下班了。"],
  ["这下能安心去买杯热的了吧？", "我还在等车。"],
  ["等车的地方帮我再念一遍。", "搞错了，我在十二号站台。"],
  ["路条上该写哪儿？", "散步团的集合地点调整了。"],
  ["帮我拟条带他名字的短消息吧，不用发。", "失主大概是楼上的小周。"],
  ["赌一顿早餐怎么样？", "楼下听见奇怪的声音。"],
  ["这东西摸着凉凉的，有点像玻璃。", "我在逛夜市。"],
  ["用一句话带上耳机这个办法吧。", "我和室友想好好商量。"],
  ["只记时间、天气和声音方向。", "我们商量好做观察笔记。"],
  ["就站旁边记有没有风，这个靠谱。", "我们商量好做观察笔记。"],
])(
  "answers personal accounts without giving an unrelated handoff or starting a planner: %s",
  async (ownerMessage, topic) => {
    const input = scene(ownerMessage, topic);
    const route = buildLocalFollowUp(input, buildOwnerIntentTurn(input))!;
    const response = await route(async (p) =>
      p.startsWith("你在审阅")
        ? staleAnalysis
        : p.includes("只输出一个包含 reply")
          ? JSON.stringify({ reply: "我在听，你接着说。" })
          : JSON.stringify({ kind: "start_task" }),
    );
    expect(JSON.parse(response)).toEqual({
      kind: "chat",
      reply: "我在听，你接着说。",
      memoryCandidates: [],
    });
  },
);
it("never promotes structured task output inside a speech-only reply", async () => {
  const input = scene("门口两把黑伞长得一模一样，我顺手拿错了。");
  const route = buildLocalFollowUp(input, buildOwnerIntentTurn(input))!;
  const d = JSON.parse(
    await route(async () =>
      JSON.stringify({ kind: "start_task", task: { allowedActions: ["dig_block"] } }),
    ),
  );
  expect(d.kind).toBe("clarify");
});
it("does not turn a conversational acknowledgement into an action after clarification", async () => {
  const input = { ...scene("这下说清楚了。", "我们聊的是公园散步。"), followsClarification: true };
  const route = buildLocalFollowUp(input, buildOwnerIntentTurn(input))!;
  const answer = await route(async (p) =>
    p.includes("只输出一个包含 reply")
      ? JSON.stringify({ reply: "嗯，这样就很明白。" })
      : staleAnalysis,
  );
  expect(JSON.parse(answer).reply).toBe("嗯，这样就很明白。");
});
it("keeps earlier owner facts distinct from model guesses when recalling a fact", async () => {
  const input = scene("之前那次展览定在哪天？");
  const fact = "展览定在周末。";
  const route = buildLocalFollowUp(
    { ...input, dialogue: { ...input.dialogue!, recalled: [{ role: "owner", text: fact }] } },
    buildOwnerIntentTurn(input),
  )!;
  const prompts: string[] = [];
  await route(async (p) => {
    prompts.push(p);
    return JSON.stringify({ reply: "周末。" });
  });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(fact);
  expect(prompts[0]).toContain("不要反问");
});
it.each([
  "白百合，把面包拿出来。",
  "我刚才没说清，往前走三步。",
  "我下班了，能帮忙挖点铁吗？",
  "我今天没吃早饭，弄点吃的给我吧。",
  "先不聊工作了，带我回家。",
  "聊完下班的事了，帮我跳一下。",
  "今天我很累，替我把面包拿到手上。",
  "我姐姐来了，你去钓鱼。",
  "把沙子放进熔炉。",
  "我下班啦，过来跟着我。",
  "对，我得让你把鱼放到炉子里。",
  "先不聊了，你往前走三步。",
  "我想让你帮我找一点木材。",
  "我背包里面有什么东西？",
  "你愿意帮我砍树吗？",
  "你现在在哪儿呢？",
  "我希望你去挖矿。",
  "我看中的是后者，去给我拿回来。",
  "改用铁镐挖矿吧。",
  "要不用钓鱼竿吧。",
  "把两块面包放进箱子，给我一个版本。",
  "你能帮我把木头拿出来吗？",
  "白百合你能面朝我吗？",
  "你能离我远一点吗？",
  "我身边有没有动物？",
  "我下班了，向我走两步。",
  "我下班了，能不能在原地等我？",
  "我今天要挖矿，麻烦你守着我。",
  "我累了，你能跟在我后面吗？",
  "我昨天问过，你自己吃点东西吧。",
  "我想去附近的村庄，你给带个路吧。",
  "能帮我修座桥吗？",
  "我的铁镐还有多少耐久？",
  "今天帮我写一段话，然后去替我建房子。",
])("keeps explicit actions on the normal route: %s", async (ownerMessage) => {
  const input = scene(ownerMessage);
  const prompt = buildOwnerIntentTurn(input);
  const route = buildLocalFollowUp(input, prompt)!;
  const d = JSON.parse(
    await route(async (p) =>
      p.startsWith("你在审阅")
        ? JSON.stringify({ proposal: "", request: "执行游戏操作", subject: "", type: "work" })
        : p.includes(prompt)
          ? JSON.stringify({ kind: "clarify", question: "具体要什么？" })
          : JSON.stringify({ reply: "继续聊天" }),
    ),
  );
  expect(d).toEqual({ kind: "clarify", question: "具体要什么？" });
});
it.each([
  ["我们干脆提早一班。", "我不想拿末班车赌。"],
  ["背包我来拿。", "琴盒重九公斤，背包三公斤。"],
  ["只在岸边观景台拍。", "潮水涨上来了。"],
  ["行，那情书就用手写吧。", "我最后买了铅笔盒。"],
  ["能不能换摆放位置？", "烤箱不能单独调上下火。"],
  ["先投明信片，再去坐车。", "车票已经买好。"],
  ["要是先退房就得背包过去。", "我还得去赶车。"],
  ["那就缩一点。", "我给音乐会写了一大段开场白。"],
  ["先不剪，拿在旁边比一下。", "花枝是瓶高的两倍。"],
  ["送给开咖啡店的朋友。", "考虑买盆花。"],
  ["来接我的舅舅把车停在地下二层。", "落地取行李。"],
  ["我说的是别把面包扔给我，听明白了吗？", "先别放。"],
  ["我想请他自己试握。", "这支笔是买给弟弟的。"],
  ["先去换票，然后再回酒店。", "我们订了酒店。"],
  ["我来负责行李。", "明早坐火车。"],
  ["干脆补成金色吧。", "颜色不一样会不会更显眼？"],
  ["哪个要跟着我走？", "袜子留着换，纪念杯打包寄。"],
  ["我想给营地带盏灯。", "我们周末露营。"],
  ["给他留两只原味。", "有个朋友讨厌果干。"],
  ["我想先喝汤，拿哪个颜色的？", "打包了米粉和两份小菜。"],
  ["我也正好馋了。", "原定烤鱼，后来换成小馄饨。"],
  ["招牌，雨鞋，垃圾桶。", "先找三样蓝色的东西吧。"],
])(
  "does not authorize the classifier to act on a social clarification: %s",
  async (ownerMessage, topic) => {
    const input = { ...scene(ownerMessage, topic), followsClarification: true };
    const prompt = buildOwnerIntentTurn(input);
    const route = buildLocalFollowUp(input, prompt)!;
    const d = JSON.parse(
      await route(async (p) =>
        p.startsWith("你在审阅")
          ? JSON.stringify({ type: "work", proposal: "整理", request: "移动", subject: "主人" })
          : p.includes(prompt)
            ? JSON.stringify({ kind: "start_task" })
            : JSON.stringify({ reply: "听明白了。" }),
      ),
    );
    expect(d.kind).toBe("chat");
    expect(d.memoryCandidates).toEqual([]);
  },
);
