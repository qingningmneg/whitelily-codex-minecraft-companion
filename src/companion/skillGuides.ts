import type { ToolActionKind } from "../mcp/toolBudget.js";
import { resourceGoalSchema, type ResourceGoal } from "../resources/resourceTypes.js";

export interface SkillGuide {
  id: "acquire_materials" | "craft_materials" | "harvest_restore_wheat" | "smelt_food";
  version: number;
  requiredTools: readonly ToolActionKind[];
  text: string;
}

const guides: readonly SkillGuide[] = [
  {
    id: "harvest_restore_wheat",
    version: 1,
    requiredTools: ["get_inventory", "inspect_block", "harvest_crop", "plant_crop"],
    text: "普通小麦收获需要当前明确的补种许可，并为收获和恢复预留预算。先用 minecraft_get_inventory 确认实际种子，用 minecraft_inspect_block 核对成熟作物、基底和光照。最多保留一格尚未恢复的土地。无种子起步最多三次，每次开始前须验证上一格已恢复。通过现有队列单独提交 harvest_crop，完成后重新观察实际掉落、背包、空位、farmland 和光照，再单独提交已授权的 plant_crop。实际幼苗出现并关闭维护记录后，该格才算恢复。种子不足、许可撤销、土地被替换、维护信息不可用或预算不足时，结束本回合并保留未完成义务。全部收获与维护结果须由真实后置条件确认。",
  },
  {
    id: "smelt_food",
    version: 1,
    requiredTools: ["get_inventory", "get_furnace_state", "smelt_item"],
    text: "熟鳕鱼或熟鲑鱼的持有目标使用 minecraft_get_inventory 核对当前熟鱼、生鱼和燃料。持有数量已满足时验证目标结果。有缺口时，用 minecraft_get_furnace_state 观察当前炉子、输入、燃料和产物槽，仅在当前材料、可交互炉子及原预算均满足时通过队列提交 smelt_item。缺少材料时，先依据新观察选择另行授权的获取动作。每次队列结束后重新查询炉子和服务器背包，确认实际熟鱼产物及持有数量。停止或世界失效时结束当前回合。任务与世界仍有效时，炉子变化、原料不足或动作失败需要重新观察并调整计划，恢复始终沿用原任务成本及截止时间。",
  },
  {
    id: "craft_materials",
    version: 1,
    requiredTools: ["get_inventory", "get_crafting_plan", "craft_item"],
    text: "合成材料决策先用 minecraft_get_inventory 取得可信背包，再用 minecraft_get_crafting_plan 展开当前目标。have 核对最终持有数量，self_craft 同时核对本目标内服务器确认的制作数量与最终持有数量。按返回的配方来源、缺口、工作台要求、批量余料和不确定原因评估方案。原料缺口先由另行授权的动作满足，并重新观察背包和工作台。只有当前一步的全部前置条件成立时才通过队列提交 craft_item。每步完成后验证服务器确认的实际产物，再规划后续步骤。partial、材料变化或制作失败时重新查询，所有重规划沿用原预算和截止时间。",
  },
  {
    id: "acquire_materials",
    version: 1,
    requiredTools: ["get_inventory", "search_resources", "assess_resources"],
    text: "取得材料前先用 minecraft_get_inventory 核对当前可用库存与目标缺口。minecraft_search_resources 查询服务器已发送、已加载区块中的方块，涵盖屏幕外和地下方块。搜索应选择实际材料的方块名称或已支持资源组。成品和鱼类实体需要先明确其原料或使用另行授权的实体观察能力。用 minecraft_assess_resources 比较候选的路径、工具、危险和获取成本，再按当前条件决定。partial 和 unknown 保留观察范围与不确定性，分页为后续动作预留原任务预算。实际获取仍需现有独立动作权限及即时前置条件。失败码提示引用过期时重新查询，最终以服务器背包和实际世界变化确认获得材料。",
  },
];

const recoveryGuides = new Map<string, SkillGuide["id"]>([
  ["RESOURCE_REFERENCE_STALE", "acquire_materials"],
  ["RESOURCE_QUERY_UNAVAILABLE", "acquire_materials"],
  ["RESOURCE_CRAFT_ORIGIN_UNVERIFIED", "craft_materials"],
  ["RESOURCE_CRAFT_OUTPUT_SHORT", "craft_materials"],
  ["RESOURCE_REPLANT_PERMISSION_REQUIRED", "harvest_restore_wheat"],
  ["RESOURCE_RESTORATION_OUTSTANDING", "harvest_restore_wheat"],
  ["RESOURCE_BOOTSTRAP_LIMIT", "harvest_restore_wheat"],
]);

export function selectSkillGuides(input: {
  resourceGoal: ResourceGoal | null;
  allowedActions: readonly ToolActionKind[];
  failureCode?: string;
}): readonly SkillGuide[] {
  const parsed = resourceGoalSchema.safeParse(input.resourceGoal);
  if (!parsed.success) return [];
  const goal = parsed.data;
  const itemName = goal.itemName.replace(/^minecraft:/, "");
  const applicable = new Set<SkillGuide["id"]>(["acquire_materials", "craft_materials"]);
  if (goal.maintenance === "restore_crop") applicable.add("harvest_restore_wheat");
  if (goal.origin === "have" && ["cooked_cod", "cooked_salmon"].includes(itemName)) {
    applicable.add("smelt_food");
  }
  const allowedActions = new Set(input.allowedActions);
  const eligible = guides.filter(
    (guide) =>
      applicable.has(guide.id) && guide.requiredTools.every((tool) => allowedActions.has(tool)),
  );
  const recoveryGuide = recoveryGuides.get(input.failureCode ?? "");
  const ordered = eligible
    .filter((guide) => guide.id === recoveryGuide)
    .concat(eligible.filter((guide) => guide.id !== recoveryGuide));
  const selected: SkillGuide[] = [];
  let characters = 0;
  for (const guide of ordered) {
    if (selected.length === 3) break;
    if (characters + guide.text.length > 2400) continue;
    selected.push({ ...guide, requiredTools: [...guide.requiredTools] });
    characters += guide.text.length;
  }
  return selected;
}
