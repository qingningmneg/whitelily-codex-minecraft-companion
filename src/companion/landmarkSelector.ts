import type { ResourceSelector } from "../resources/resourceTypes.js";

// A hint filter only. It cannot grant a search, travel or harvest action.
export function landmarkSelector(goal: string, item?: string): ResourceSelector | undefined {
  const target = item?.replace(/^minecraft:/u, "");
  if (target) {
    if (["wheat", "wheat_seeds", "bread", "hay_block"].includes(target)) return { group: "wheat" };
    if (["iron_ingot", "raw_iron", "iron_ore"].includes(target)) return { group: "iron_ore" };
    if (target === "coal" || target === "coal_ore") return { group: "coal_ore" };
    if (target.endsWith("_log") || target.endsWith("_planks"))
      return { names: [target.replace(/_planks$/u, "_log")] };
    if (
      ["diamond", "redstone", "emerald", "lapis_lazuli", "raw_gold", "raw_copper"].includes(target)
    ) {
      const name = target.replace(/^raw_/u, "").replace("lapis_lazuli", "lapis") + "_ore";
      return { names: [name, "deepslate_" + name] };
    }
  }
  if (/小麦|麦田|面包|\bwheat\b|\bbread\b/iu.test(goal)) return { group: "wheat" };
  if (/铁矿|铁锭|\biron\b/iu.test(goal)) return { group: "iron_ore" };
  if (/煤矿|煤炭|\bcoal\b/iu.test(goal)) return { group: "coal_ore" };
  if (/钻石|\bdiamond\b/iu.test(goal)) return { names: ["diamond_ore", "deepslate_diamond_ore"] };
  return undefined;
}
