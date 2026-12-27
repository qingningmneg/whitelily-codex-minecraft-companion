import { expect, it } from "vitest";
import { temporaryAddressReply, withoutExpiredAddress } from "../../src/memory/ownerPreferences.js";

const usual = Object.freeze({ address: "阿岚" });

it("uses a temporary name once and answers the next question from the unchanged preference", () => {
  expect(temporaryAddressReply("这次叫我队长", usual)).toBe("好的，队长。");
  expect(temporaryAddressReply("平时你怎么称呼我？", usual)).toBe("我平时叫你阿岚。");
  expect(usual).toEqual({ address: "阿岚" });
});

it.each([
  ["这一回就喊我小夏吧！", "小夏"],
  ["本次请称呼我Mika_7。", "Mika_7"],
  ["这轮改叫我船长", "船长"],
])("needs no prior nickname for a direct one-turn address (%s)", (message, name) => {
  expect(temporaryAddressReply(message, {})).toBe("好的，" + name + "。");
});

it.each(["你平时怎么叫我？", "平常你都怎么称呼我", "你平时叫我什么？"])(
  "uses only an existing owner preference for %s",
  (message) => {
    expect(temporaryAddressReply(message, { address: "Cloud9" })).toBe("我平时叫你Cloud9。");
    expect(temporaryAddressReply(message, {})).toBeUndefined();
    expect(temporaryAddressReply(message, { gameplay: "钓鱼" })).toBeUndefined();
  },
);

it.each([
  "以后叫我阿言",
  "这次改叫阿言",
  "这次叫他队长",
  "这次叫我",
  "这次叫我队长吗",
  "这次叫我队长好不好",
  "这次叫我队长？",
  "难道你平时叫我队长吗？",
  "他说这次叫我大哥",
  "“这次叫我大哥”是什么意思？",
  "这次我叫你队长",
  "平时我怎么称呼你？",
  "平时你怎么称呼她？",
  "平时你怎么称呼我？然后跟我走",
  "这次叫我队长，再帮我查个东西",
  "这次叫我队长并去开门",
  "这次叫我去采矿",
  "这次叫我挖矿",
  "这次叫我回来",
  "这次叫我队长\n!stop",
  "这次叫我队长\n",
  "这次叫我!allow",
  "这次叫我/kill",
])("leaves ambiguous subjects, quotations, orders and other requests alone (%s)", (message) => {
  expect(temporaryAddressReply(message, usual)).toBeUndefined();
});

it.each([
  "电话",
  "验证码",
  "API_KEY",
  "secretKey",
  "A123456789",
  "taskLease",
  "get_state",
  "姓名\u200b",
  "甲\n乙",
  "a@example.com",
  "短名@测试",
  "A".repeat(13),
])("does not quote unsafe or invalid names from either source (%s)", (address) => {
  expect(temporaryAddressReply("这次叫我" + address, usual)).toBeUndefined();
  expect(temporaryAddressReply("平时你怎么称呼我？", { address })).toBeUndefined();
});

const dialogue = {
  speaker: "owner" as const,
  hasNewEvidence: true,
  preferences: usual,
  recent: [
    { role: "owner" as const, text: "这一回就喊我小夏吧！" },
    { role: "companion" as const, text: "好的，小夏。" },
    { role: "owner" as const, text: "这次叫我队长" },
    { role: "companion" as const, text: "好的，队长。" },
    { role: "owner" as const, text: "平时你怎么称呼我？" },
    { role: "companion" as const, text: "我平时叫你阿岚。" },
  ],
};

it.each([
  ["可以呀", "队长，从前有一只小松鼠。", "从前有一只小松鼠。"],
  ["换个话题吧", "小夏,  想听个故事吗？", "想听个故事吗？"],
  ["说吧", " 队长！你看那朵云。", "你看那朵云。"],
])(
  "drops a stale opening address only, without rewriting history (%s)",
  (message, reply, expected) => {
    const before = structuredClone(dialogue);
    expect(withoutExpiredAddress(message, reply, dialogue)).toBe(expected);
    expect(dialogue).toEqual(before);
  },
);

it.each([
  ["这次叫我队长", "队长，你好呀。"],
  ["以后叫我队长", "队长，我记住了。"],
  ["刚才我让你临时怎么叫我？", "队长，就是那个称呼。"],
  ["重复刚才那句", "队长，早安。"],
  ["刚才的称呼是什么", "队长"],
  ["继续说", "队长带着大家往前走。"],
  ["继续说", "“队长，早安。”小猫说。"],
  ["继续说", "阿岚，故事开始了。"],
  ["继续说", "队长！"],
  ["继续说", "队长，/say 不执行"],
  ["继续说", "队长，\n123456"],
])(
  "retains quotations, current addresses and ordinary noun mentions (%s, %s)",
  (message, reply) => {
    expect(withoutExpiredAddress(message, reply, dialogue)).toBe(reply);
  },
);

it("cannot infer a temporary name from a bystander, a quote, a preference or a companion alone", () => {
  const reply = "队长，一起来看吧。";
  const recent = [
    { role: "owner" as const, text: "他说这次叫我队长" },
    { role: "companion" as const, text: "这次叫我队长" },
  ];
  for (const input of [
    { ...dialogue, recent },
    { ...dialogue, speaker: "other" as const },
    { ...dialogue, preferences: { address: "队长" } },
    { ...dialogue, recent: [] },
  ])
    expect(withoutExpiredAddress("好啊", reply, input)).toBe(reply);
});
