import {
  labelForBackpackItem,
  resolveBackpackItem,
  backpackItemIds,
} from "../runtime/itemGuide.js";
import { publicItemLabels } from "./publicQueryReport.js";

type Destination =
  "owner" | "chest" | "frontChest" | "furnace" | "frontFurnace" | "barrel" | "frontBarrel";
export function containerLabel(destination: Exclude<Destination, "owner">) {
  switch (destination) {
    case "chest":
      return "最近的箱子";
    case "frontChest":
      return "面前的箱子";
    case "furnace":
      return "最近的熔炉";
    case "frontFurnace":
      return "面前的熔炉";
    case "barrel":
      return "最近的木桶";
    case "frontBarrel":
      return "面前的木桶";
  }
}
export const isFurnace = (dest: Destination) => dest === "furnace" || dest === "frontFurnace";
export interface DeliveryRequest {
  destination: Destination;
  itemName: string;
  count: number;
}
export interface DeliveryReceipt {
  dropped: number;
  ownerPicked: number;
  otherPicked: number;
  selfPicked: number;
  unresolved: number;
}
export interface DeliveryProgress {
  itemName: string;
  attempted: number;
  dropped: number;
  received: number;
}
export type DeliveryDecision =
  | { kind: "amend"; progress: DeliveryProgress; total: number }
  | { kind: "none" | "cancel" | "receipt" }
  | { kind: "unsupported"; container: string }
  | { kind: "locate"; destination: Exclude<Destination, "owner"> }
  | { kind: "meal"; choice?: string; delegated?: boolean }
  | { kind: "select"; destination: Destination; name: string; count: number | "all" | null }
  | { kind: "clarify"; destination: Destination; itemName?: string; reply: string }
  | ({ kind: "request"; confirm?: boolean } & DeliveryRequest);
export type DeliveryOffer = {
  destination: Destination;
  itemName?: string;
  count?: number;
  meal?: boolean;
};
type Bag = readonly { name: string; count: number }[];
const labels: Readonly<Record<string, string>> = {
  ...publicItemLabels,
  gold_ingot: "金锭",
  copper_ingot: "铜锭",
  diamond: "钻石",
  emerald: "绿宝石",
  redstone: "红石粉",
  sand: "沙子",
  gravel: "沙砾",
  chest: "箱子",
  oak_sapling: "橡树树苗",
  cooked_beef: "牛排",
  cooked_chicken: "熟鸡肉",
  cooked_porkchop: "熟猪排",
  potato: "马铃薯",
  sugar_cane: "甘蔗",
  pumpkin: "南瓜",
  melon_slice: "西瓜片",
  bone: "骨头",
  rotten_flesh: "腐肉",
  leather: "皮革",
  string: "线",
  feather: "羽毛",
  arrow: "箭",
  beef: "生牛肉",
  glass: "玻璃",
  paper: "纸",
  iron_sword: "铁剑",
  iron_axe: "铁斧",
  iron_shovel: "铁锹",
  bread: "面包",
};
export const labelForDelivery = (id: string) => labels[id] ?? labelForBackpackItem(id) ?? id;
export function deliveryUnit(id: string) {
  if (/^(?:cooked_)?(?:cod|salmon)$|^(?:pufferfish|tropical_fish)$/u.test(id)) return "条";
  if (/_(?:pickaxe|axe|shovel|hoe|sword)$|^(?:bow|crossbow|shears)$/u.test(id)) return "把";
  if (/_(?:log|stem)$|^(?:stick|torch|sugar_cane)$/u.test(id)) return "根";
  if (/_(?:ingot|planks|block|wool)$|^(?:dirt|stone|bread|cobblestone)$/u.test(id)) return "块";
  if (/^(?:apple|egg|chest|potato|pumpkin)$/u.test(id)) return "个";
  return "份";
}
const byName = new Map<string, string>(
  Object.entries(labels).flatMap(
    ([id, cn]) =>
      [
        [cn, id],
        [id, id],
      ] as [string, string][],
  ),
);
for (const [cn, id] of [
  ["熟三文鱼", "cooked_salmon"],
  ["三文鱼", "cooked_salmon"],
  ["鲑鱼", "cooked_salmon"],
  ["鳕鱼", "cooked_cod"],
  ["煤", "coal"],
  ["种子", "wheat_seeds"],
  ["土", "dirt"],
  ["土块", "dirt"],
  ["橡木", "oak_log"],
  ["石块", "stone"],
  ["烤鱼", "鱼"],
  ["熟鱼", "鱼"],
  ["鱼", "鱼"],
  ["木头", "原木"],
  ["原木", "原木"],
  ["木板", "木板"],
  ["吃的", "食物"],
  ["食物", "食物"],
  ["物品", ""],
  ["所有物品", ""],
  ["背包里的物品", ""],
  ["这件物品", ""],
  ["东西", ""],
  ["它", ""],
  ["这个", ""],
  ["这些", ""],
] as const)
  byName.set(cn, id);
const units = "(?:个|份|条|块|颗|根|把|张|枚|片|支|只|件|瓶|桶|本|双|朵)?";
const amount =
  "([1-9][0-9]?|[一二两三四五六七八九]|[一二三四五六]?十[一二三四五六七八九]?|所有|全部|全都)";
const selection = new RegExp(
  "^" + amount + "?" + units + "(?:的)?([a-z_][a-z0-9_]*|[\\u4e00-\\u9fff]+)$",
  "u",
);
const onlyAmount = new RegExp("^" + amount + units + "$", "u");
export const deliveryCancelled = "好，已停止，不再转移物品。";

/** A late answer cannot reopen a cancelled offer or authorize another action. */
export function lateDeliveryReply(
  text: string,
  previous: { role: string; text: string } | undefined,
) {
  if (previous?.role !== "companion" || previous.text !== deliveryCancelled) return;
  const value = text
    .trim()
    .replace(/[!！。]$/u, "")
    .replace(/(?:就好|就行|吧)$/u, "");
  if (!onlyAmount.test(value)) return;
  return `听到你说“${value}”了。刚才的物品转移已取消，我没有动背包。要重新转移，请说清物品、数量和去向。`;
}

// Only a live follow-up can omit the destination. Keep the full remainder
// anchored so that a quoted request, a question or a second clause cannot act.
function quantityReply(part: string, storing: boolean): [string, string?] {
  const reply = part.replace(/就(?:行|好|够|可以)(?:了)?$/u, "");
  const quantity = (s: string) => (storing ? s.replace(/^只?(?:放|存)/u, "") : s);
  const pair = /^([^，,]+)[，,]([^，,]+)$/u.exec(reply);
  if (pair) return [pair[1]!, quantity(pair[2]!)];
  const value = quantity(reply);
  return [onlyAmount.test(value) || selection.exec(value)?.[1] ? value : part];
}
export function amendDelivery(
  text: string,
  progress: DeliveryProgress | undefined,
): DeliveryDecision | undefined {
  if (!progress || /[\r\n]/u.test(text)) return;
  const revised =
    /^(?:(?:改成|改为)(?:总共|一共)?|总共|一共|只要|只给我)(.+?)(?:就行|就好|吧)?[。！!]?$/u.exec(
      text.trim(),
    );
  if (!revised) return;
  const amount = onlyAmount.exec(revised[1]!);
  if (!amount) return;
  const total = numberOf(amount[1]);
  if (typeof total === "number" && total >= 1 && total <= 64)
    return { kind: "amend", progress, total };
}
function numberOf(raw: string | undefined): number | "all" | null {
  if (!raw) return null;
  if (/^(?:所有|全部|全都)$/u.test(raw)) return "all";
  if (/^\d+$/u.test(raw)) return Number(raw);
  const digit = (d: string) => "零一二三四五六七八九".indexOf(d.replace("两", "二"));
  const [a, b] = raw.split("十");
  return b === undefined ? digit(raw) : (a ? digit(a) : 1) * 10 + (b ? digit(b) : 0);
}
const container =
  "(?:离|距离)?(?:你自己|你|自己|白百合|她|它)?(最近|旁边|附近|身边|面前|前面|眼前|正前方|前方)?的?(?:一个|那个|这个)?(?:普通)?(木?箱子?|熔炉|炉子|木桶|陷阱箱子?|末影箱子?|高炉|烟熏炉|潜影盒)(?:里面|里边|里|内|中)?(?:去)?";
const deposit = new RegExp(
  "^(?:把|将)?(.+?)(?:放入|放进|放到|放在|放|存放进|存放到|存进|存入|存到|存放在|装进|装入|放置到)" +
    container +
    "(?:[，,](.+))?$",
  "u",
);
const storeFirst = new RegExp("^(?:存|放|储存)(.+?)(?:进|到|在|入)" + container + "$", "u");
function containerDestination(
  type: string,
  relation?: string,
): Exclude<Destination, "owner"> | undefined {
  const front = /^(?:面前|前面|眼前|正前方|前方)$/u.test(relation ?? "");
  if (/^木?箱子?$/u.test(type)) return front ? "frontChest" : "chest";
  if (type === "炉子" || type === "熔炉") return front ? "frontFurnace" : "furnace";
  if (type === "木桶") return front ? "frontBarrel" : "barrel";
}
function locationQuestion(s: string): DeliveryDecision | undefined {
  const q = s.replace(/[?？]$/u, "");
  const match =
    /^(?:请你?|帮我)?(?:找一下|找找|找一找|找|看看)(?:离?你)?(最近|旁边|附近|身边|面前|前面|眼前|正前方|前方)?的?(?:普通)?(箱子?|熔炉|炉子|木桶)$/u.exec(
      q,
    ) ??
    /^(?:你)?(旁边|附近|身边|面前|前面|眼前|正前方|前方)(?:不是就有|有没有|有)(?:普通)?(箱子?|熔炉|炉子|木桶)(?:吗|么)?$/u.exec(
      q,
    ) ??
    /^(?:离你)?(最近|旁边|附近|身边|面前|前面|眼前|正前方|前方)的?(?:普通)?(箱子?|熔炉|炉子|木桶)在哪(?:儿|里)?$/u.exec(
      q,
    );
  if (!match) return;
  const destination = containerDestination(match[2]!, match[1]);
  if (destination) return { kind: "locate", destination };
}
const rawFood = new Map([
  ["羊肉", "mutton"],
  ["鸡肉", "chicken"],
  ["猪肉", "porkchop"],
  ["猪排", "porkchop"],
  ["牛肉", "beef"],
  ["兔肉", "rabbit"],
  ["鳕鱼", "cod"],
  ["三文鱼", "salmon"],
  ["鲑鱼", "salmon"],
  ["生鱼", "鱼"],
  ["土豆", "potato"],
]);
const none = { kind: "none" } as const;
const clarify = (destination: Destination, reply: string, itemName?: string): DeliveryDecision => ({
  kind: "clarify",
  destination,
  reply,
  ...(itemName ? { itemName } : {}),
});
/** Only direct, complete owner utterances can authorize a write. No substring or model-proposed action. */
export function interpretDelivery(text: string, offer: DeliveryOffer | null): DeliveryDecision {
  if (text.length > 120 || /[\r\n\p{Cc}]/u.test(text)) return none;
  const s = text
    .trim()
    .replace(/ +/gu, "")
    .replace(/[！!。]$/u, "")
    .replace(/(?:吧|呀|啦|呗)$/u, "");
  // An explicit question about a past pickup is never a new transfer.
  const question = s
    .replace(/[?？,，]?(?:只(?:需要)?回答(?:问题)?|告诉我)(?:就好|就行|即可)$/u, "")
    .replace(/[?？]$/u, "")
    .replace(/[?？,，](?:一共)?有多少(?:个|件|条|块)?$/u, "");
  if (
    /^(?:(?:我刚[才刚]?|刚[才刚]我?)捡到(?:了)?|(?:你刚[才刚]?|刚[才刚]你?)给(?:了)?我)(?:什么|啥|多少|几[件条个块根把份])(?:东西|物品)?(?:呀|呢|啊)?$/u.test(
      question,
    )
  )
    return { kind: "receipt" };
  if (
    /^(?:算了|停下|别丢了|不要了|不要给了|别扔了|别放了|取消|取消交付|先别给了)$/u.test(s) ||
    (offer &&
      /^(?:不用了|(?:算了吧?[，,]?)?先?(?:别(?:放|存|丢|扔|给)了?|不(?:放|存|丢|扔|给)了))$/u.test(
        s,
      ))
  )
    return { kind: "cancel" };
  if (
    offer?.itemName &&
    offer.count &&
    /^(?:可以|嗯|好|好的|行|同意|确认|是的|对|给我|没问题)$/u.test(s)
  )
    return {
      kind: "request",
      destination: offer.destination,
      itemName: offer.itemName,
      count: offer.count,
    };
  if (
    /^(?:干嘛干嘛[，,]?)?(?:我)?(?:就是|有点|好|肚子)?饿(?:了)?(?:耶|哎|呢)?(?:[，,]?(?:你)?(?:帮我)?(?:去)?(?:找|弄|整|拿|收集)(?:点|一些)(?:吃的|东西吃))?$/u.test(
      s,
    )
  )
    return { kind: "meal" };
  if (
    /^(?:你)?(?:之前|刚才|刚刚)说(?:要)?(?:给我|帮我)(?:找|弄|整)(?:点|一些)?(?:吃的|东西吃)$/u.test(
      s,
    )
  )
    return { kind: "meal" };
  // An assent with a food choice is a confirmation only for this exact meal.
  const fish =
    /^(?:(可以呀?|好(?:的|呀)?|行呀?)[，,]?)?(?:给我|帮我)?(?:整|弄|来)(?:一?点|些)(?:熟|烤)?鱼(?:吃)?$/u.exec(
      s,
    );
  if (fish) {
    if (
      fish[1] &&
      offer?.meal &&
      offer.destination === "owner" &&
      offer.count === 1 &&
      (offer.itemName === "cooked_cod" || offer.itemName === "cooked_salmon")
    )
      return { kind: "request", destination: "owner", itemName: offer.itemName, count: 1 };
    return { kind: "meal", choice: "鱼" };
  }
  if (offer?.meal && /^(?:随便|随便吧?[，,]?我都可以|都行|都可以|你选|你决定|随你)$/u.test(s))
    return { kind: "meal", delegated: true };
  const direct = s
    .replace(/^(?:我(?:有点)?饿了[，,]?|我肚子饿了[，,]?)?/u, "")
    .replace(/^(?:麻烦你?|请你|请|你)?(?:帮我|替我)?(?:再)?/u, "")
    .replace(/(?:吧|呀|啦|呗)?[，,]谢谢你?$/u, "");
  const location = locationQuestion(direct);
  if (location) return location;
  const box = deposit.exec(direct) ?? storeFirst.exec(direct);
  const give =
    /^(?:(?:丢|扔|递|送|交|分|拿)?给我(.+?)(?:吃)?|(?:把|将)?(.+?)(?:丢|扔|递|送|交|分|拿)给我|给我丢(.+))$/u.exec(
      direct,
    );
  const cmd = /^!(give|store)\s+([a-z_][a-z0-9_]*)\s+([1-9]\d?)$/iu.exec(text.trim());
  if (!box && !give && !offer && !cmd) return none;
  let destination: Destination;
  if (box) {
    const place = containerDestination(box[3]!, box[2]);
    if (!place) return { kind: "unsupported", container: box[3]! };
    destination = place;
  } else if (cmd?.[1]?.toLowerCase() === "store") destination = "chest";
  else destination = give || cmd ? "owner" : offer!.destination;
  let part = cmd ? cmd[3]! + cmd[2]! : (box?.[1] ?? give?.[1] ?? give?.[2] ?? give?.[3] ?? s);
  part = part
    .replace(
      /^(?:你(?:的)?(?:背包|包)里(?:面)?的|背包里(?:面)?的|你手里(?:面)?的|你手上的|你有的)/u,
      "",
    )
    .replace(/^(?:扔|丢|拿|递)(?=[一二两三四五六七八九十\d])/u, "");
  // 三文鱼 and 三叉戟 start with a numeral, but neither denotes three items.
  const lookup = (label: string) =>
    (isFurnace(destination) ? rawFood.get(label) : undefined) ??
    byName.get(label) ??
    resolveBackpackItem(label);
  let trailing = box?.[4];
  if (offer && !offer.count && !box && !cmd && (!give || offer.destination === "owner"))
    [part, trailing] = quantityReply(part, destination !== "owner");
  if (trailing !== undefined) {
    const amount = onlyAmount.exec(trailing);
    if (!amount) return none;
    // Keep the two arguments separate. Joining "3" and "2块面包" would send 32.
    const name = lookup(part);
    if (name !== undefined)
      return { kind: "select", destination, name, count: numberOf(amount[1]) };
    const first = selection.exec(part);
    if (onlyAmount.test(part) || (first?.[1] && lookup(first[2]!) !== undefined))
      return clarify(destination, "我看到了两个数量。请重新告诉我物品和一个确定的数量。");
    return none;
  }
  if (!box && !give && !cmd && offer?.itemName) {
    const n = onlyAmount.exec(part.replace(/^(?:改成|改为|总共|就要|就|只要|要)/u, ""));
    if (n) return { kind: "select", destination, name: offer.itemName, count: numberOf(n[1]) };
  }
  if ((box || give) && /(?:全部|全都|都|全)$/u.test(part))
    part = "全部" + part.replace(/(?:全部|全都|都|全)$/u, "");
  if (offer?.itemName && give && !box && offer.destination === "owner") {
    const n = onlyAmount.exec(part);
    if (n) return { kind: "select", destination, name: offer.itemName, count: numberOf(n[1]) };
  }
  const exact = lookup(part);
  if (exact !== undefined) {
    if (offer?.meal && !give && !box && !cmd && exact) return { kind: "meal", choice: exact };
    return { kind: "select", destination, name: exact, count: null };
  }
  const m = selection.exec(part);
  if (!m) return none;
  const label = m[2]!;
  const name = lookup(label) ?? (labelForBackpackItem(label) ? label : undefined);
  if (name === undefined) return none;
  if (offer?.meal && !give && !box && !cmd && !m[1] && name) return { kind: "meal", choice: name };
  return { kind: "select", destination, name, count: numberOf(m[1]) };
}
export function resolveDelivery(decision: DeliveryDecision, bag: Bag): DeliveryDecision {
  if (decision.kind !== "select") return decision;
  const { destination, name, count } = decision;
  const ask = destination === "owner" ? "丢给你" : "放进" + containerLabel(destination);
  if (!name) return clarify(destination, "你想让我把哪种物品" + ask + "？请告诉我物品和数量。");
  const choices: readonly string[] =
    name === "鱼"
      ? isFurnace(destination)
        ? ["cod", "salmon"]
        : ["cooked_cod", "cooked_salmon"]
      : name === "食物"
        ? ["cooked_cod", "cooked_salmon", "bread", "apple"]
        : name === "木板" || name === "原木"
          ? backpackItemIds.filter((k) => k.endsWith(name === "木板" ? "_planks" : "_log"))
          : [name];
  const possible = choices.filter((id) =>
    bag.some((i) => i.name.replace(/^minecraft:/u, "") === id && i.count > 0),
  );
  if (possible.length > 1)
    return clarify(
      destination,
      "你指的是" + possible.map(labelForDelivery).join("还是") + "？请一起告诉我数量。",
    );
  const itemName = possible[0] ?? choices[0]!;
  if (
    /^(?:lava_bucket|tnt|tnt_minecart|fire_charge|flint_and_steel|end_crystal|respawn_anchor|command_block|structure_block|debug_stick|barrier)$/u.test(
      itemName,
    )
  )
    return clarify(destination, "这类物品不能自动交付。请换一种普通物品。");
  if (!possible.length && choices.length > 1)
    return clarify(destination, "我没找到合适的" + name + "，换一种吗？");
  const available = bag.reduce(
    (sum, s) => (s.name.replace(/^minecraft:/u, "") === itemName ? sum + s.count : sum),
    0,
  );
  if (!count && !isFurnace(destination))
    return clarify(
      destination,
      "你要我把多少" + deliveryUnit(itemName) + labelForDelivery(itemName) + ask + "？",
      itemName,
    );
  const n = count === "all" ? available : (count ?? 1);
  if (!Number.isSafeInteger(n) || n < 1 || n > 64)
    return clarify(destination, "请指定 1 到 64 之间的数量。", itemName);
  return {
    kind: "request",
    destination,
    itemName,
    count: n,
    ...(count === "all" ||
    /^(?:diamond|emerald|netherite|ancient_debris|elytra|trident|mace|bow|crossbow|totem_of_undying|shield|shears|enchanted_|beacon|dragon_egg|heart_of_the_sea|nether_star|gold_block|golden_apple)|_(?:pickaxe|axe|shovel|sword|hoe|rod|helmet|chestplate|leggings|boots|shulker_box)$/u.test(
      itemName,
    )
      ? { confirm: true }
      : {}),
  };
}
export function proposeMeal(bag: Bag, choice?: string): DeliveryOffer | null {
  const foods = [
    "cooked_cod",
    "cooked_salmon",
    "bread",
    "apple",
    "cooked_beef",
    "baked_potato",
    "cooked_porkchop",
    "cooked_chicken",
    "carrot",
  ];
  const itemName = foods.find(
    (food) =>
      (!choice ||
        choice === "食物" ||
        food === choice ||
        (choice === "鱼" && ["cooked_cod", "cooked_salmon"].includes(food))) &&
      bag.some((i) => i.name.replace(/^minecraft:/u, "") === food && i.count > 0),
  );
  return itemName ? { destination: "owner", itemName, count: 1, meal: true } : null;
}
export function deliveryReply(r: DeliveryRequest, o: DeliveryReceipt): string {
  const name = labelForDelivery(r.itemName);
  const unit = " " + deliveryUnit(r.itemName);
  if (o.ownerPicked === r.count) return "你捡到了 " + r.count + unit + name + "。";
  const first = "我丢出了 " + o.dropped + unit + name + "，";
  const left = o.otherPicked
    ? "有物品被别人捡走了。"
    : o.selfPicked
      ? "有物品被我自己捡回来了。"
      : "还没确认你全部捡到。";
  return (
    (o.dropped ? first : "这次有没有丢出去还不确定，") +
    (o.ownerPicked ? "确认你捡到了 " + o.ownerPicked + unit + "。" : "") +
    left +
    "我先不重复丢。"
  );
}
