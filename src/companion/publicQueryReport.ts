import { recipeQueryResultSchema } from "../resources/resourceTypes.js";
import { craftingPlanResultSchema } from "../resources/craftingPlan.js";
import { SUPPORTED_SMELTING_FUEL_NAMES } from "../minecraft/smeltingFuel.js";

/** Only local, allowlisted wording may leave the execution thread as a query report. */
export interface PublicQueryFact {
  readonly key: string;
  readonly text: string;
  /** Allowlisted display labels, only for completed, non-truncated empty lookups. */
  readonly emptyNearby?: readonly string[];
  /** Local page evidence only; not a cursor, candidate reference or cumulative total. */
  readonly loadedSearch?: { readonly hasFindings: boolean; readonly continuation: boolean };
}

export const publicItemLabels: Readonly<Record<string, string>> = Object.freeze({
  wheat: "小麦",
  wheat_seeds: "小麦种子",
  bread: "面包",
  apple: "苹果",
  carrot: "胡萝卜",
  baked_potato: "烤马铃薯",
  salmon: "生鲑鱼",
  cooked_salmon: "熟鲑鱼",
  cod: "生鳕鱼",
  cooked_cod: "熟鳕鱼",
  egg: "鸡蛋",
  wooden_hoe: "木锄",
  stone_hoe: "石锄",
  iron_hoe: "铁锄",
  diamond_hoe: "钻石锄",
  wooden_pickaxe: "木镐",
  stone_pickaxe: "石镐",
  iron_pickaxe: "铁镐",
  diamond_pickaxe: "钻石镐",
  netherite_pickaxe: "下界合金镐",
  iron_ore: "铁矿石",
  deepslate_iron_ore: "深层铁矿石",
  coal_ore: "煤矿石",
  deepslate_coal_ore: "深层煤矿石",
  coal: "煤炭",
  charcoal: "木炭",
  raw_iron: "粗铁",
  iron_ingot: "铁锭",
  cobblestone: "圆石",
  stone: "石头",
  dirt: "泥土",
  grass_block: "草方块",
  farmland: "耕地",
  snow: "雪层",
  snow_block: "雪块",
  ice: "冰",
  packed_ice: "浮冰",
  blue_ice: "蓝冰",
  water: "水",
  air: "空气",
  crafting_table: "工作台",
  furnace: "熔炉",
  oak_log: "橡木原木",
  oak_planks: "橡木木板",
  spruce_planks: "云杉木板",
  birch_planks: "白桦木板",
  jungle_planks: "丛林木板",
  acacia_planks: "金合欢木板",
  dark_oak_planks: "深色橡木木板",
  mangrove_planks: "红树木板",
  cherry_planks: "樱花木板",
  pale_oak_planks: "苍白橡木木板",
  bamboo_planks: "竹板",
  stick: "木棍",
  torch: "火把",
  fishing_rod: "钓鱼竿",
});
const labels = publicItemLabels;
// Match the longest approved name first. This keeps a seed, ore or cooked
// food from also becoming a second option through a shorter substring.
const itemMentions = new RegExp(
  Object.values(labels)
    .sort((a, b) => b.length - a.length)
    .join("|") + "|煤(?!矿)",
  "gu",
);
export function publicItemMentions(text: string): string[] {
  return (text.match(itemMentions) ?? []).map((label) => (label === "煤" ? "煤炭" : label));
}

const groups: Readonly<Record<string, string>> = Object.freeze({
  wheat: "小麦",
  mature_wheat: "成熟小麦",
  iron_ore: "铁矿石",
  coal_ore: "煤矿石",
  water: "水",
  bed: "床",
});
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function knownLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const name = value.startsWith("minecraft:") ? value.slice(10) : value;
  return Object.hasOwn(labels, name) ? labels[name]! : fallback;
}
export function publicItemLabel(value: unknown): string | undefined {
  return knownLabel(value, "") || undefined;
}
function rows(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length > 128) return undefined;
  const counts = new Map<string, number>();
  for (const item of value) {
    const row = record(item);
    if (!row || !Number.isSafeInteger(row.count) || (row.count as number) <= 0) return undefined;
    const label = displayItemLabel(row.name);
    const total = (counts.get(label) ?? 0) + (row.count as number);
    if (!Number.isSafeInteger(total)) return undefined;
    counts.set(label, total);
  }
  return [...counts].map(([label, count]) => `${label}×${count}`).join("、") || "空";
}
// These display labels never add candidates to delivery, item interpretation
// or block targeting. Some coloured blocks have no matching item and vice versa.
const blockLabels = new Map<string, string>([
  ["lapis_block", "青金石块"],
  ["lapis_ore", "青金石矿石"],
  ["short_grass", "矮草丛"],
  ["tall_grass", "高草丛"],
  ["short_dry_grass", "矮枯草丛"],
  ["tall_dry_grass", "高枯草丛"],
  ["coarse_dirt", "砂土"],
  ["rooted_dirt", "缠根泥土"],
  ["dirt_path", "土径"],
]);
const itemLabels = new Map(blockLabels);
for (const [dye, colour] of Object.entries({
  white: "白色",
  light_gray: "淡灰色",
  gray: "灰色",
  black: "黑色",
  brown: "棕色",
  red: "红色",
  orange: "橙色",
  yellow: "黄色",
  lime: "黄绿色",
  green: "绿色",
  cyan: "青色",
  light_blue: "淡蓝色",
  blue: "蓝色",
  purple: "紫色",
  magenta: "品红色",
  pink: "粉红色",
})) {
  for (const [kind, label] of Object.entries({
    wool: "羊毛",
    concrete: "混凝土",
    concrete_powder: "混凝土粉末",
    stained_glass: "染色玻璃",
    stained_glass_pane: "染色玻璃板",
    terracotta: "陶瓦",
    glazed_terracotta: "带釉陶瓦",
    carpet: "地毯",
    shulker_box: "潜影盒",
    bed: "床",
    banner: "旗帜",
    candle: "蜡烛",
  })) {
    blockLabels.set(dye + "_" + kind, colour + label);
    itemLabels.set(dye + "_" + kind, colour + label);
  }
  blockLabels.set(dye + "_wall_banner", colour + "墙上旗帜");
  blockLabels.set(dye + "_candle_cake", colour + "蜡烛蛋糕");
  itemLabels.set(dye + "_dye", colour + "染料");
  itemLabels.set(dye + "_bundle", colour + "收纳袋");
}
function displayItemLabel(name: unknown) {
  return typeof name === "string"
    ? (itemLabels.get(name.replace(/^minecraft:/u, "")) ?? knownLabel(name, "其他物品"))
    : "其他物品";
}
export function blockLabel(name: unknown, fallback = "目标方块") {
  return typeof name === "string"
    ? (blockLabels.get(name.replace(/^minecraft:/u, "")) ?? knownLabel(name, fallback))
    : fallback;
}

// A negative check only, after a model proposed a pure lookup. Both texts
// must name exactly the same complete local label. An unknown qualifier,
// second material or alternative leaves normal multi-query planning intact.
const exactBlockNames = new Map<string, string>();
for (const [name, label] of blockLabels) exactBlockNames.set(label, name);
for (const name of ["grass_block", "dirt", "stone", "cobblestone", "crafting_table", "furnace"]) {
  exactBlockNames.set(labels[name]!, name);
}
function singleLookupLabel(text: string) {
  const label = text
    .replace(/白百合|本次|这次|只读|附近|周围|周边|半径|范围|[0-9]+\s*格|以内|之内|内|的/gu, "")
    .replace(
      /(?:不用|不要|别|不)(?:去|进行)?(?:挖掘|挖|采集|采)|是否有|有没有|有|查询|查看|寻找|告诉我|结果|情况|就好|一下/gu,
      "",
    )
    .replace(/[\s，。！？：,.!?:]|帮我|请|那|你|再|也|只|仅|看|查|找|吗|呢/gu, "");
  return exactBlockNames.has(label) && text.includes(label) ? label : undefined;
}

export function singleBlockLookup(
  owner: string,
  plan: {
    goal: string;
    allowedActions: readonly string[];
    resourceGoal?: unknown;
    goalMode?: unknown;
  },
) {
  if (
    plan.resourceGoal ||
    plan.goalMode ||
    !plan.allowedActions.some((kind) => kind === "find_blocks" || kind === "find_block") ||
    !plan.allowedActions.every((kind) => ["get_state", "find_block", "find_blocks"].includes(kind))
  )
    return;
  const label = singleLookupLabel(owner);
  if (label && singleLookupLabel(plan.goal) === label)
    return { name: exactBlockNames.get(label)!, label };
}

const placementUnknown = "方块本身不能说明是谁放的。";

// A combined search can reach its limit on a single kind. Report what the
// validated page actually returned, not a count for every requested name.
function blockBreakdown(names: unknown[], blocks: unknown[], truncated: boolean) {
  const targets = new Set(names.slice(0, 8).map((name) => blockLabel(name)));
  if (targets.size < 2 || !blocks.length || blocks.length > 32) return;
  const counts = new Map<string, number>();
  for (const block of blocks) {
    const name = blockLabel(record(block)?.name);
    if (!targets.has(name)) return;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const hits = [...counts].map(([name, n]) => name + n + "处").join("、");
  const missing = [...targets].filter((name) => !counts.has(name));
  return (
    "附近本次找到" +
    hits +
    "。" +
    (missing.length ? "这批结果里没有" + missing.join("、") + "。" : "") +
    (truncated ? "结果有截断，不能断言已找全。" : "仅限本次查询范围，尚未确认可安全取得。") +
    placementUnknown
  );
}

function searchLabel(input: Record<string, unknown>): string {
  const selector = record(input.selector) ?? input;
  const group = selector.group ?? selector.tag;
  if (typeof group === "string" && Object.hasOwn(groups, group)) return groups[group]!;
  if (Array.isArray(selector.names))
    return [...new Set(selector.names.slice(0, 8).map((name) => blockLabel(name)))].join("、");
  return "目标方块";
}

/** Called only for successful, validated query results at the current tool boundary.
 * Never interpolate raw identifiers, property strings, cursors or model prose. */
export function publicQueryFact(
  tool: string,
  input: unknown,
  result: unknown,
): PublicQueryFact | undefined {
  const data = record(result);
  const args = record(input);
  if (!data || !args) return undefined;
  if (tool === "minecraft_get_crafting_plan") {
    const parsed = craftingPlanResultSchema.safeParse(result);
    if (!parsed.success) return undefined;
    const plan = parsed.data;
    const label = knownLabel(args.itemName, "目标物品");
    const key = `crafting-plan:${label}`;
    if (plan.status !== "planned" || plan.additionalOutputRequired === null)
      return {
        key,
        text: `${label}合成规划信息不完整或暂时不可用，不能确认材料是否充足。行动前需重新观察。`,
      };
    if (plan.additionalOutputRequired === 0)
      return { key, text: `${label}本次查询无需新增合成。行动前需重新观察。` };
    const materials = rows(plan.missing.slice(0, 8));
    if (materials === undefined) return undefined;
    const provenance = plan.steps.some((step) => !step.serverVerified)
      ? "参考配方，尚未核实服务器接受。"
      : "规划仅为建议，尚未执行。";
    const table = plan.steps.some((step) => step.requiresTable) ? "需工作台" : "无需工作台";
    const omitted = plan.missing.length > 8 ? "另有信息省略，不能据此认定已列全。" : "";
    return {
      key,
      text: `${label}合成规划：${provenance}还需新制${plan.additionalOutputRequired}份，${plan.steps.length}个合成步骤，${table}。原料缺口：${materials}。${omitted}行动前需重新观察。`,
    };
  }
  if (tool === "minecraft_get_recipe") {
    const parsed = recipeQueryResultSchema.safeParse(result);
    if (!parsed.success) return undefined;
    const query = parsed.data;
    const option = query.options[0];
    const label = knownLabel(option?.resultName ?? args.itemName, "目标物品");
    const key = `recipe:${label}`;
    if (query.status !== "ready" || !option || option.ingredients.length === 0)
      return { key, text: `${label}配方信息不完整或暂时不可用，不能确认当前材料是否充足。` };
    if (
      ![option.outputPerCraft, option.craftCount].every(Number.isSafeInteger) ||
      option.ingredients.some(
        (row) => ![row.required, row.available, row.missing].every(Number.isSafeInteger),
      )
    )
      return undefined;
    const materials = option.ingredients
      .slice(0, 8)
      .map(
        (row) =>
          `${knownLabel(row.name, "其他物品")}需${row.required}/有${row.available}/缺${row.missing}`,
      )
      .join("、");
    const omitted =
      query.truncated || option.ingredients.length > 8 ? "另有信息省略，不能据此认定已列全。" : "";
    return {
      key,
      text: `${label}配方（仅列一个方案）：${option.serverVerified ? "服务器已确认此配方。" : "参考配方，尚未核实服务器接受。"}每次产出${option.outputPerCraft}份，制作${option.craftCount}次，${option.requiresTable ? "需工作台" : "无需工作台"}；材料：${materials}。${omitted}`,
    };
  }
  if (tool === "minecraft_get_state") {
    const key = "tracked-food-fish";
    if (data.nearbyEntities === undefined)
      return { key, text: "本次未取得食用鱼实体信息，不能确认有无。" };
    if (!Array.isArray(data.nearbyEntities) || data.nearbyEntities.length > 128) return undefined;
    const entities = new Map<number, string>();
    for (const value of data.nearbyEntities) {
      const entity = record(value);
      if (!entity || !Number.isSafeInteger(entity.id) || typeof entity.kind !== "string")
        return undefined;
      const id = entity.id as number;
      if (entities.has(id) && entities.get(id) !== entity.kind) return undefined;
      entities.set(id, entity.kind);
    }
    const kinds = [...entities.values()];
    const cod = kinds.filter((kind) => kind === "cod").length;
    const salmon = kinds.filter((kind) => kind === "salmon").length;
    return {
      key,
      text:
        cod + salmon === 0
          ? "本次未跟踪到鳕鱼或鲑鱼；不代表已加载区块或整个世界没有。"
          : `本次跟踪食用鱼：鳕鱼×${cod}、鲑鱼×${salmon}；仅限实体观测，未确认可安全取得。`,
    };
  }
  if (tool === "minecraft_get_inventory") {
    const inventory = rows(data.items);
    const equipment = rows(data.equipment);
    if (inventory === undefined || equipment === undefined || typeof data.complete !== "boolean")
      return undefined;
    const fuel = rows(
      (data.items as unknown[]).filter((value) => {
        const item = record(value);
        return (
          typeof item?.name === "string" &&
          SUPPORTED_SMELTING_FUEL_NAMES.includes(item.name.replace(/^minecraft:/u, ""))
        );
      }),
    );
    if (fuel === undefined) return undefined;
    return {
      key: "inventory",
      text: data.complete
        ? `背包：${inventory}；装备：${equipment}；支持燃料：${fuel}（仅限已支持种类）。`
        : "背包状态不完整，不能确认材料数量或缺失；燃料也不能确认。",
    };
  }
  if (tool === "minecraft_find_block" && typeof args.blockName === "string") {
    const position = record(data.position);
    if (
      data.position !== null &&
      (!position || ![position.x, position.y, position.z].every(Number.isSafeInteger))
    )
      return;
    const label = blockLabel(args.blockName);
    return {
      key: "nearby:one:" + label,
      ...(!position && { emptyNearby: [label] }),
      text: position
        ? "附近本次找到一处" + label + "，尚未核实其他位置。" + placementUnknown
        : "附近" + label + "未找到，仅限本次已加载的查询范围。",
    };
  }
  if (
    tool === "minecraft_find_blocks" &&
    Array.isArray(data.blocks) &&
    typeof data.truncated === "boolean"
  ) {
    const label = searchLabel(args);
    const count = data.blocks.length;
    if (Array.isArray(args.names) && args.names.length > 1 && count) {
      const detail = blockBreakdown(args.names, data.blocks, data.truncated);
      if (detail) return { key: "nearby:" + label, text: detail };
      if (new Set(args.names.map((name) => blockLabel(name))).size > 1) return undefined;
    }
    return {
      ...(!data.truncated && count === 0 && { emptyNearby: label.split("、") }),
      key: `nearby:${label}`,
      text: data.truncated
        ? count
          ? `附近${label}：已找到${count}处，结果有截断，不能断言已找全。` + placementUnknown
          : `附近${label}：本页未返回匹配项，结果有截断，暂时无法确认有无。`
        : count === 0
          ? `附近${label}未找到；仅限本次查询范围，不代表整个世界没有。`
          : `附近${label}：本次找到${count}处，尚未据此确认可安全取得。` + placementUnknown,
    };
  }
  if (tool === "minecraft_search_resources" && Array.isArray(data.candidates)) {
    const label = searchLabel(args);
    const complete = record(data.coverage)?.complete === true && data.status === "ready";
    const available = data.status === "ready" || data.status === "partial";
    return {
      key: `loaded:${label}`,
      ...(available
        ? {
            loadedSearch: {
              hasFindings: data.candidates.length > 0,
              continuation: typeof args.cursor === "string",
            },
          }
        : {}),
      text: !available
        ? `已加载区块${label}：查询暂时不可用或已过期，不能确认位置或缺失。`
        : !complete
          ? `已加载区块${label}：已找到${data.candidates.length}处，查询尚未覆盖全部范围，不能断言没有。`
          : `已加载区块${label}：本页找到${data.candidates.length}处；仅限本次查询范围，尚未确认可安全取得。`,
    };
  }
  if (tool === "minecraft_inspect_block" && (data.block === null || record(data.block))) {
    const block = record(data.block);
    const label = block ? blockLabel(block.name, "其他方块") : "未取得方块信息";
    const decorated =
      block &&
      typeof block.name === "string" &&
      blockLabels.has(block.name.replace(/^minecraft:/u, ""));
    return {
      key: `inspection:${label}`,
      text: decorated
        ? "抽查到" + label + "。" + placementUnknown
        : `抽查方块：${label}；未据此确认可直接翻耕或播种。`,
    };
  }
  return undefined;
}
