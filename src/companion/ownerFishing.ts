import { setTimeout as delay } from "node:timers/promises";
import { survivalPriority } from "../autonomy/survival.js";
import type { WorldSnapshot } from "../domain/types.js";
import type { ScoutContext } from "./resourceExploration.js";

export const fishingActions = ["get_state", "equip_item", "fish"] as const;
export function requestsFishing(text: string) {
  return (
    text.length <= 60 &&
    !/[\r\n]/u.test(text) &&
    /^(?:白百合[,，]?)?(?:那就?|请你?|你)?(?:帮我|给我)?(?:去)?钓(?:一条|条|点|些)?鱼(?:吧|呗|呀)?[。!！]*$/u.test(
      text.trim().replace(/[ \t]/gu, ""),
    )
  );
}

export function fishingFailureReply(reason: string): string | undefined {
  if (reason.includes("no suitable nearby water for fishing"))
    return "鱼竿已经装备好了，但附近没找到能下竿的开阔水面。换到水边再试吧。";
  if (reason.includes("fishing bobber landed on dry ground"))
    return "鱼竿已经装备好了，但鱼漂落在了岸上或冰面上。我先收竿了，换个位置再试吧。";
}

const catches = { cod: "鳕鱼", salmon: "鲑鱼", pufferfish: "河豚", tropical_fish: "热带鱼" };
function count(world: WorldSnapshot, name: string) {
  return world.inventorySummary.reduce(
    (n, row) =>
      row.name.replace(/^minecraft:/u, "") === name &&
      Number.isSafeInteger(row.count) &&
      row.count > 0
        ? n + row.count
        : n,
    0,
  );
}
const stopped = (reply: string) => ({ status: "stopped" as const, reply });
const unavailable = "钓鱼任务已停止，我没有确认到新的鱼获。";
const tooFew = "这次的操作次数不够核对背包、装备鱼竿、下竿和确认鱼获。至少需要 4 次。";
const missing = "背包里没找到鱼竿，暂时钓不了鱼。";

/** A single cast. The adapter can also resolve on a dropped entity, so verify
 * a fresh inventory gain before claiming that a fish was actually obtained. */
export async function runOwnerFishing(ctx: ScoutContext) {
  const { minecraft, taskController, taskLease, budget, executor } = ctx;
  const task = taskController.current();
  if (
    !task ||
    !ctx.isCurrent() ||
    !taskController.isLeaseLive(taskLease) ||
    budget.snapshot().active ||
    executor.isBusy() ||
    !fishingActions.every(
      (kind) =>
        task.disclosure.expectedActions.includes(kind) &&
        taskController.allowsTaskAction(taskLease, kind),
    )
  )
    return stopped(unavailable);
  const b = taskController.budgetSnapshot();
  if (b.toolCalls + 4 > b.limits.maxToolCalls) return stopped(tooFew);
  const lease = budget.begin(taskLease, { allowedActions: fishingActions });
  const live = () =>
    !ctx.signal.aborted &&
    ctx.isCurrent() &&
    taskController.isLeaseLive(taskLease) &&
    budget.checkLease(lease).ok;
  try {
    if (!live() || !budget.consume("get_state", lease).ok) return stopped(unavailable);
    const before = await minecraft.snapshot(ctx.ownerUsername);
    if (!live()) return stopped(unavailable);
    if (!(before.health > 0) || survivalPriority(before) === "nearby_threat")
      return stopped("附近有危险，我先不下竿。");
    if (!count(before, "fishing_rod")) return stopped(missing);
    for (const action of [
      { kind: "equip_item", itemName: "fishing_rod", destination: "hand" },
      { kind: "fish" },
    ] as const) {
      const context = await ctx.safetyContextProvider();
      if (!live() || !budget.consume(action.kind, lease).ok) return stopped(unavailable);
      const result = await executor.execute(
        action,
        {
          ...context,
          taskLease,
          worldGeneration: ctx.worldGeneration,
          prepaidActionCosts: { toolCalls: 1, blockChanges: 0 },
        },
        { isLive: live },
      );
      if (!live()) return stopped(unavailable);
      if (result.status !== "completed") {
        const reason = "reason" in result ? result.reason : "";
        if (reason.includes("missing fishing_rod")) return stopped(missing);
        return stopped(
          fishingFailureReply(reason) ??
            (action.kind === "equip_item" ? "没能装备鱼竿，我还没有下竿。" : unavailable),
        );
      }
    }
    // A detected item entity may still be travelling to the player. Allow
    // pickup and the subsequent inventory packet before our last budgeted read.
    await delay(1200, undefined, { signal: ctx.signal });
    if (!live() || !budget.consume("get_state", lease).ok) return stopped(unavailable);
    const after = await minecraft.snapshot(ctx.ownerUsername);
    if (!live()) return stopped(unavailable);
    for (const [name, label] of Object.entries(catches)) {
      if (count(after, name) > count(before, name))
        return { status: "completed" as const, reply: "钓到了一条" + label + "，已经在背包里了。" };
    }
    return stopped("已经收竿，但背包里没确认到新的鱼获。");
  } catch {
    return stopped(unavailable);
  } finally {
    if (budget.checkLease(lease).ok) budget.end();
  }
}
