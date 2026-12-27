import type { Vec3 } from "../domain/types.js";
import type { TaskLimits } from "../safety/taskBudget.js";
import type { EffectScope } from "../resources/pendingEffectGuard.js";

export interface SurvivalScope extends EffectScope {
  worldId: string;
  plantingAuthorized: boolean;
}
export interface Grant {
  scope: SurvivalScope;
  valid: () => boolean;
  level: "eat" | "bread" | "farm" | null;
  plot: Vec3 | null;
  retreat: boolean;
}

export function parseSurvivalCommand(text: string, source: "desktop" | "game") {
  const input = text.trim();
  const basic = /^!survival (eat|bread|retreat|off|status)$/u.exec(input);
  if (basic) return { kind: basic[1] as "eat" | "bread" | "retreat" | "off" | "status" };
  if (source !== "desktop") return null;
  if (input === "!survival review") return { kind: "status" as const };
  const review = /^!survival review ([0-9a-f-]{36})$/u.exec(input);
  if (review) return { kind: "review" as const, id: review[1]! };
  const plot = /^!survival farm (-?\d{1,8}) (-?\d{1,4}) (-?\d{1,8})$/u.exec(input);
  if (!plot) return null;
  const position = { x: Number(plot[1]), y: Number(plot[2]), z: Number(plot[3]) };
  if (
    Math.abs(position.x) > 29999984 ||
    Math.abs(position.z) > 29999984 ||
    position.y < -64 ||
    position.y >= 320
  )
    return null;
  return { kind: "farm" as const, position };
}

export function survivalDisclosure(grant: Grant, retreat: boolean, limits: Partial<TaskLimits>) {
  const farm = !retreat && grant.level === "farm";
  return {
    goal: retreat ? "短程避险" : "检查食物和补给",
    goalMode: "normal_harvest" as const,
    stopCondition: "遇险、主人接管、未核实或本轮操作完成",
    expectedActions: retreat
      ? ["get_state", "inspect_block", "move_to"]
      : [
          "get_inventory",
          "get_state",
          "consume_item",
          ...(grant.level !== "eat" ? ["craft_item", "find_block", "get_crafting_plan"] : []),
          ...(farm
            ? [
                "search_resources",
                "inspect_resource",
                "inspect_block",
                "harvest_crop",
                "plant_crop",
                "wait",
              ]
            : []),
        ],
    limits: {
      maxToolCalls: Math.min(32, limits.maxToolCalls ?? 32),
      maxDurationMs: Math.min(120000, limits.maxDurationMs ?? 120000),
      maxBlockChanges: farm ? Math.min(6, limits.maxBlockChanges ?? 6) : 0,
      maxHorizontalTravel: retreat ? Math.min(4, limits.maxHorizontalTravel ?? 4) : 0,
      maxDangerousOperations: 0,
    },
  };
}
