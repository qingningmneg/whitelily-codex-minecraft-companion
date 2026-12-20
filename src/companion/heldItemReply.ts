import { resolveBackpackItem } from "../runtime/itemGuide.js";
import { seesReadyFood } from "../autonomy/survival.js";
import type { WorldSnapshot } from "../domain/types.js";
import { publicItemLabel, publicItemMentions } from "./publicQueryReport.js";
import type { RecentDialogueLine } from "./recentDialogue.js";

// An ordinal refers to the order in the question, never to the order of
// inventory slots. These two labels are hints for the full decision only.
export function heldChoicePair(world: WorldSnapshot, recent: readonly RecentDialogueLine[]) {
  const last = recent.at(-1);
  if (last?.role !== "companion" || !/[?？]/u.test(last.text)) return;
  let question = last.text;
  let items = publicItemMentions(question);
  if (items.length === 1) {
    // A single-item follow-up may narrow the preceding choice. Do not look
    // through another topic or an arbitrary number of older questions.
    const prior = recent.at(-3);
    if (
      prior?.role !== "companion" ||
      recent.at(-2)?.role !== "owner" ||
      !/[?？]/u.test(prior.text)
    )
      return;
    question = prior.text;
    const pair = publicItemMentions(question);
    if (!pair.includes(items[0]!)) return;
    items = pair;
  }
  if (
    items.length !== 2 ||
    items[0] === items[1] ||
    !/(?:还是|或者|选|哪个|哪件|哪种|哪样|[\/／])/u.test(question)
  )
    return;
  for (const label of items) {
    if (
      !world.inventorySummary.some(
        (row) =>
          Number.isSafeInteger(row?.count) && row.count > 0 && publicItemLabel(row.name) === label,
      )
    )
      return;
  }
  return { 前一个: items[0]!, 后一个: items[1]! };
}

type ChoiceReference = { label: string; replaced?: string };

// These hints name public options only. Neither a word nor a position can
// create a task. A switch requires one currently focused, named alternative.
export function heldChoiceReference(
  pair: NonNullable<ReturnType<typeof heldChoicePair>>,
  text: string,
  last?: RecentDialogueLine,
): ChoiceReference | undefined {
  if (
    !last ||
    last.role !== "companion" ||
    /[?？吗]|别选|不要|不用|别再|不查|转述|[他她人]说|假设|如果|“|”/u.test(text)
  )
    return;
  const first = /最先|前头|前[面边]?那?一|第一/u.test(text);
  const second = /最后(?:说|提|那|一)|后[面边]?那?一|第二/u.test(text);
  if (first !== second) return { label: first ? pair.前一个 : pair.后一个 };
  if (first || !/(?:换|改)(?:成|为|查|看|数|选)?另一[个项种样件栏份]/u.test(text)) return;
  const names = publicItemMentions(last.text);
  const replaced = names[0];
  if (names.length !== 1 || !replaced || (replaced !== pair.前一个 && replaced !== pair.后一个))
    return;
  const label = replaced === pair.前一个 ? pair.后一个 : pair.前一个;
  if (text.includes(label)) return;
  return { label, replaced };
}

export function changedQuantityReply(
  ref: ChoiceReference,
  world: WorldSnapshot,
  last?: RecentDialogueLine,
) {
  if (
    !ref.replaced ||
    last?.role !== "companion" ||
    !/(?:清点|核对|报数|数数|还剩多少)/u.test(last.text) ||
    !last.text.includes(ref.replaced) ||
    /你的|主人|[他她]的|别人|玩家|[“”]/u.test(last.text)
  )
    return;
  return observedQuantity(ref.label, world);
}

const categories = new Set(["鱼", "鳕鱼", "鲑鱼", "镐", "锄", "木板"]);
const handoffLimit = "我现在没法把东西递给你";

// A model reply cannot stand in for the local receipt. Reject direct claims about
// physical items on the way out, never quotations coming from the owner.
export function claimsItemHandoff(text: string): boolean {
  // Require a whole item name. A recipe, nickname or story can also contain "鱼".
  const amount =
    /^(?:一些|一点儿?|一半|些|点|(?:[一二两三四五六七八九十几]|[0-9]{1,3})[个条份块根把颗])/u;
  const physical = (value: string) =>
    value.split(/和|、|以及|还有|跟|或/u).every((item) => {
      const name = item
        .replace(/^(?:我的?)?(?:(?:背包里|包里|手上|手里)的?)?(?:这|那)?/u, "")
        .replace(amount, "")
        .replace(/^(?:刚?(?:烤|煮|做)好的|新鲜的|多余的)/u, "");
      return (
        /^(?:物品|食物|吃的|东西|煤|[生熟烤]?(?:三文|鳕|鲑)?鱼肉?)$/u.test(name) ||
        publicItemMentions(name)[0] === name ||
        resolveBackpackItem(name) !== undefined
      );
    });
  const plain = text
    .normalize("NFKC")
    .replace(/“[^”]*”|‘[^’]*’|"[^"]*"|'[^']*'|「[^」]*」|『[^』]*』/gu, "…");
  for (const raw of plain.split(/(?<=[。!?~;\n])/u)) {
    const sentence = raw.trim().replace(/[。!~;]$/u, "");
    if (
      /[?吗]|打个比方|比喻|故事[里中]|很久以前|从前|假设|假如|(?:他说|她说|村民说|你说|说[道过])[:,]/u.test(
        sentence,
      )
    )
      continue;
    let stock = false;
    for (const part of sentence.split(",")) {
      const clause = part.replace(/[ \t]/gu, "").replace(/(?:了哦|[了啦哦吧呀啊])$/u, "");
      const promise = clause.replace(
        /^我?(?:会|已(?:经)?|刚(?:刚)?|这就|马上|现在就?|立刻|可以|能|来|先)?/u,
        "",
      );
      const offer = promise.replace(/(?:吃|尝尝|垫垫肚子)$/u, "");
      // With no named item, holding it in hand still implies a physical object.
      // Require the whole offer so showing an item (给你看) stays distinct.
      if (
        /^(?:把.{1,30})?(?:放|存)(?:到|入|进)(?:了)?(?:离我)?(?:最近的)?(?:普通)?箱子?(?:里|里面)?$/u.test(
          offer,
        ) &&
        /^(?:我)?(?:已|刚|这就|马上|现在|立刻)/u.test(clause)
      )
        return true;
      if (
        /^(?:你|您)(?:已经|刚刚|刚)?(?:捡到|收到了).{1,24}$/u.test(clause) &&
        physical(clause.replace(/^(?:你|您)(?:已经|刚刚|刚)?(?:捡到|收到了)了?/u, ""))
      )
        return true;
      if (
        /^(?:[你您](?:可以)?)?(?:想吃什么)?(?:伸手|直接)(?:就能|就可以)?拿(?:走|去)?(?:就行|就好|就可以)?$/u.test(
          clause,
        ) ||
        /^(?:[你您]想吃哪种)?我(?:马上|现在就|这就)(?:递|丢|扔)给[你您]$/u.test(clause)
      )
        return true;
      const inHand = /^(?:把(.{1,30}?))?拿在手[上里]给[你您]$/u.exec(offer);
      if (inHand && (!inHand[1] || physical(inHand[1]))) return true;
      const item =
        /^把(.{1,30}?)(?:(?:递|送|交|丢|扔|抛|分)?给[你您]|放(?:到|进)[你您]的?背包)$/u.exec(
          offer,
        )?.[1];
      if (item && physical(item)) return true;
      const gift = /^(?:分给?|送给?|递给|交给|丢给|扔给|抛给|给)[你您](.{0,30})$/u.exec(offer)?.[1];
      // A promise to share a portion for eating implies a physical object,
      // even if the preceding food has no known inventory label.
      if (
        gift !== undefined &&
        (physical(gift) || ((stock || promise !== offer) && gift.replace(amount, "") === ""))
      )
        return true;
      // Otherwise, infer an omitted object only from the immediately preceding clause.
      const held =
        /^(?:我(?:的)?(?:这里|这儿|这边|身上|背包里|包里|手上|手里)?)?还?有(.{1,30})$/u.exec(
          clause,
        )?.[1];
      stock = !!held && physical(held);
    }
  }
  return false;
}

const stockQuestion = (item: string) => `你想要${item}呀。要我只核对一下自己背包里还有多少吗？`;

/** Use the current observation, never an old number or an unverified subject in public speech. */
export function heldQuantityReply(
  subject: string,
  world: WorldSnapshot,
  recent: readonly RecentDialogueLine[],
): string | undefined {
  const last = recent.at(-1);
  if (!subject || last?.role !== "companion" || last.text !== stockQuestion(subject)) return;
  return observedQuantity(subject, world) ?? "我刚看了下背包，没看到刚才说的那样东西。";
}

function observedQuantity(subject: string, world: WorldSnapshot): string | undefined {
  // A capped observation can omit another stack of the same item.
  if (world.inventorySummary.length >= 36) return "我现在还不能确认具体数量。";
  let total = 0;
  let observed: string | undefined;
  for (const row of world.inventorySummary) {
    const label = publicItemLabel(row?.name);
    if (label !== subject) continue;
    if (
      !Number.isSafeInteger(row.count) ||
      row.count <= 0 ||
      !Number.isSafeInteger(total + row.count)
    )
      return "我现在还不能确认具体数量。";
    total += row.count;
    observed = label;
  }
  return observed ? `我背包里现在有 ${total} 份${observed}。` : undefined;
}

const stockReply = (items: string) => `我背包里有${items}，但${handoffLimit}。`;
const mealSuggestion = (item: string) =>
  `我推荐${item}，能直接吃，不需要再加工。想知道它的做法也可以问我。`;

function matches(label: string, subject: string) {
  return (
    label === subject ||
    (categories.has(subject) && label.endsWith(subject)) ||
    label.replace(/[鲑鳕]鱼$/u, "鱼") === subject
  );
}

const readyLabels = ["面包", "熟鳕鱼", "熟鲑鱼"] as const;

// These short answers refer only to one of our own complete food suggestions.
// A guessed item from the model is not evidence. Always re-read the current bag.
export function mealFollowUp(
  message: string,
  world: WorldSnapshot,
  recent: readonly RecentDialogueLine[],
  acknowledgement: boolean,
): string | undefined {
  const last = recent.at(-1);
  if (last?.role !== "companion") return;
  const normalize = message.normalize("NFKC").replace(/[\s。!.,~]+/gu, "");
  for (const label of readyLabels) {
    // An independent offer to inspect the bag must still go through the
    // read-only plan and permission checks. This shortcut belongs only to
    // the preceding food recommendation.
    const prior = recent.at(-3);
    if (
      last.text === stockQuestion(label) &&
      acknowledgement &&
      prior?.role === "companion" &&
      (prior.text === stockReply(label) || prior.text === mealSuggestion(label))
    )
      return heldQuantityReply(label, world, recent);
    if (last.text !== stockReply(label) && last.text !== mealSuggestion(label)) continue;
    const available = world.inventorySummary.some(
      (row) =>
        row?.count > 0 &&
        Number.isSafeInteger(row.count) &&
        publicItemLabel(row.name) === label &&
        seesReadyFood({ ...world, inventorySummary: [row] }),
    );
    if (acknowledgement && /随便|都行|都可以|你(?:来)?(?:选|挑|决定|定)/u.test(normalize)) {
      if (!available)
        return heldItemReply("食物", world, recent) ?? "我刚看了背包，没找到能直接吃的食物。";
      return last.text === stockReply(label) ? mealSuggestion(label) : stockQuestion(label);
    }
    const choice = /^(?:就|选|那就|那我要|我要)?(\p{Script=Han}{1,6}?)(?:吧|呀|啦|啊|好了)?$/u.exec(
      normalize,
    )?.[1];
    if (choice && matches(label, choice.replace(/三文鱼$/u, "鲑鱼")))
      return available ? stockQuestion(label) : "我刚看了背包，没看到刚才说的那样东西。";
  }
  return;
}

/** A model's item hint can select public labels, never supply speech or authorize actions. */
export function heldItemReply(
  subject: string,
  world: WorldSnapshot,
  recent: readonly RecentDialogueLine[],
): string | undefined {
  if (typeof subject !== "string") return undefined;
  const choice = subject.trim().replace(/三文鱼$/u, "鲑鱼");
  const anyMeal = ["食物", "吃的", "东西吃"].includes(choice);
  const options = new Set<string>();
  for (const row of world.inventorySummary) {
    if (!row || !Number.isSafeInteger(row.count) || row.count <= 0) continue;
    const label = publicItemLabel(row.name);
    if (!label) continue;
    if (anyMeal) {
      if (!seesReadyFood({ ...world, inventorySummary: [row] })) continue;
      options.add(label);
      break;
    }
    if (matches(label, choice)) options.add(label);
  }
  if (!options.size) return undefined;

  const last = recent.at(-1);
  const previous = last?.role === "companion" ? last.text : undefined;
  // Match a whole positive reply against current options, never a name inside a quote or a list.
  const suggested = [...options].find(
    (item) =>
      previous === stockReply(item) ||
      previous === mealSuggestion(item) ||
      previous === `我推荐${item}。`,
  );
  const items = suggested ?? [...options].join("、");
  const reply = stockReply(items);
  if (anyMeal) return previous === reply ? mealSuggestion(items) : reply;

  const explained = recent.some(
    (line) => line.role === "companion" && line.text.includes(handoffLimit),
  );
  if (explained) {
    // A different remaining item is not a selection just because it is now the only option.
    if (!suggested && options.size === 1 && !options.has(choice)) return reply;
    const question =
      options.size > 1 && !suggested ? `我包里有${items}。你指的是哪一种？` : stockQuestion(items);
    if (previous !== question) return question;
  }
  return reply;
}
