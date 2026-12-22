import { setTimeout as delay } from "node:timers/promises";
import { survivalPriority } from "../autonomy/survival.js";
import type { WorldSnapshot } from "../domain/types.js";
import { runDelivery, type DeliveryAccess } from "./ownerDeliveryController.js";
import type { ScoutContext } from "./resourceExploration.js";

export const fishingActions = ["get_state", "equip_item", "fish"] as const;
export const fishingDeliveryActions = [
  ...fishingActions,
  "get_inventory",
  "move_to",
  "look_at",
  "transfer_item",
] as const;
export function fishingFailureReply(reason: string): string | undefined {
  if (reason.includes("unsupported fishing bobber"))
    return "当前游戏版本无法识别鱼漂，没法判断咬钩。我已停止钓鱼。";
  if (reason.includes("no suitable nearby water for fishing"))
    return "鱼竿已经装备好了，但附近没找到能下竿的开阔水面。换到水边再试吧。";
  if (reason.includes("fishing bobber landed on dry ground"))
    return "鱼竿已经装备好了，但鱼漂落在了岸上或冰面上。我先收竿了，换个位置再试吧。";
  if (reason.includes("bobber was destroyed") || reason.includes("Fishing cancelled"))
    return "鱼漂在咬钩前消失了，可能落在岸边。这次没确认到鱼获。";
  if (reason.includes("no catch reached the inventory"))
    return "已经收竿，但等了一会儿仍没确认到鱼获。";
  if (reason.includes("timed out") || reason.includes("timeout"))
    return "这次钓鱼超时了，没能确认鱼获。我不会自动重复下竿。";
  if (reason.includes("fishing rod is not equipped")) return "鱼竿不在手上，没能顺利下竿。";
}

const catches = { cod: "鳕鱼", salmon: "鲑鱼", pufferfish: "河豚", tropical_fish: "热带鱼" };
function inventory(world: WorldSnapshot) {
  const stock = new Map<string, number>();
  for (const row of world.inventorySummary) {
    if (!Number.isSafeInteger(row.count) || row.count <= 0 || row.count > 64 || !row.name) return;
    const name = row.name.replace(/^minecraft:/u, "");
    stock.set(name, (stock.get(name) ?? 0) + row.count);
  }
  return stock;
}
const stopped = (reply: string) => ({ status: "stopped" as const, reply });
const interrupted = "钓鱼任务或存档已经变化，无法继续核对这次鱼获。";
const busy = "上一项游戏操作还没结束，我没有下竿。";
const noCall = "这次没有剩余操作次数核对背包，我没有下竿。";
const beforeRead = "下竿前没能读取游戏里的背包，无法核实鱼竿和材料。我没有下竿。";
const afterRead = "收竿后没能核对背包变化，无法确认鱼获。我没有丢出物品。";
const tooFew = "这次的操作次数不够核对背包、装备鱼竿、下竿和确认鱼获。至少需要 4 次。";
const missing = "背包里没找到鱼竿，暂时钓不了鱼。";
function rodSupplies(stock: ReadonlyMap<string, number>) {
  const sticks = stock.get("stick") ?? 0;
  const threads = stock.get("string") ?? 0;
  const short = [];
  if (sticks < 3) short.push(3 - sticks + " 根木棍");
  if (threads < 2) short.push(2 - threads + " 根线");
  const have = `现在有 ${sticks} 根木棍和 ${threads} 根线。`;
  return (
    missing +
    have +
    (short.length
      ? `还缺 ${short.join("和 ")}。`
      : "材料够了，用工作台就能合成鱼竿。我还没动这些材料。")
  );
}
const noDelivery = "无法核对当前存档或交付权限，我不会丢出物品。";
const badInventory = "背包数量异常，无法确认新鱼获，已停止。";

// A normal delivery may select any plain stack. A catch can only be handed off
// when it is the sole item of its kind, including at the last pre-write check.
async function handoff(ctx: ScoutContext, access: DeliveryAccess, itemName: string, label: string) {
  let changed = false;
  const { ledger } = access;
  const progress = { itemName, attempted: 0, dropped: 0, received: 0 };
  const result = await runDelivery(
    { destination: "owner", itemName, count: 1 },
    ctx,
    {
      scope: () => access.scope(),
      ledger: {
        pending: (scope) => ledger.pending(scope),
        settleEffect: (id, result) => ledger.settleEffect(id, result),
        beginEffect: (effect) => {
          if (effect.before.count !== 1) {
            changed = true;
            throw new Error("FISHING_STOCK_CHANGED");
          }
          return ledger.beginEffect(effect);
        },
      },
    },
    progress,
  );
  if (changed) return stopped("可用鱼的数量变了，分不清哪条是刚钓到的，我没丢。");
  return {
    status: result.completed ? ("completed" as const) : ("stopped" as const),
    reply: "钓到了一条" + label + "。" + result.reply,
    ...(result.completed && progress.received === 1
      ? { pickup: { itemName, count: progress.received } }
      : {}),
  };
}

/** A single cast. The adapter can also resolve on a dropped entity, so verify
 * a fresh inventory gain before claiming that a fish was actually obtained. */
export async function runOwnerFishing(
  ctx: ScoutContext & { delivery?: DeliveryAccess | undefined; onHandoff?: () => void },
  recipient: "bag" | "owner" = "bag",
) {
  const { minecraft, taskController, taskLease, budget, executor } = ctx;
  const task = taskController.current();
  const give = recipient === "owner";
  const required = give ? fishingDeliveryActions : fishingActions;
  if (!task || ctx.signal.aborted || !ctx.isCurrent() || !taskController.isLeaseLive(taskLease))
    return stopped(interrupted);
  if (budget.snapshot().active || executor.isBusy()) return stopped(busy);
  if (
    !required.every(
      (kind) =>
        task.disclosure.expectedActions.includes(kind) &&
        taskController.allowsTaskAction(taskLease, kind),
    )
  )
    return stopped(give ? noDelivery : "当前任务没有完整的装备和钓鱼权限，我没有下竿。");
  const b = taskController.budgetSnapshot();
  if (give && b.toolCalls + 8 > b.limits.maxToolCalls)
    return stopped(
      "钓鱼并当面交付至少需要 8 次操作，走到你身边还要另计。这次次数不够，我没有下竿。",
    );
  if (b.toolCalls + 4 > b.limits.maxToolCalls) return stopped(tooFew);
  const lease = budget.begin(taskLease, { allowedActions: fishingActions });
  let failure = noDelivery;
  try {
    const delivery = give ? ctx.delivery : undefined;
    const scope = delivery?.scope();
    if (scope && scope.owner !== ctx.ownerUsername) return stopped(noDelivery);
    const origin = scope && { ...scope };
    const current = () => {
      if (ctx.signal.aborted || !ctx.isCurrent() || !taskController.isLeaseLive(taskLease))
        return false;
      if (!origin) return true;
      const now = delivery?.scope();
      return (
        now?.saveId === origin.saveId &&
        now.owner === origin.owner &&
        now.dimension === origin.dimension &&
        now.character === origin.character
      );
    };
    const live = () => current() && budget.checkLease(lease).ok;
    if (!live()) return stopped(interrupted);
    if (!budget.consume("get_state", lease).ok) return stopped(noCall);
    failure = beforeRead;
    const before = await minecraft.snapshot(ctx.ownerUsername);
    if (!live()) return stopped(interrupted);
    if (!(before.health > 0) || survivalPriority(before) === "nearby_threat")
      return stopped("附近有危险，我先不下竿。");
    if (survivalPriority(before) === "low_health")
      return stopped("我现在血量太低，先不在水边钓鱼。");
    const prior = inventory(before);
    if (!prior) return stopped(badInventory);
    if (!prior.has("fishing_rod")) return stopped(rodSupplies(prior));
    if (give && (!origin || !minecraft.deliveryCount || !minecraft.dropOneForOwner))
      return stopped(noDelivery);
    for (const action of [
      { kind: "equip_item", itemName: "fishing_rod", destination: "hand" },
      { kind: "fish" },
    ] as const) {
      const equip = action.kind === "equip_item";
      const step = equip ? "装备鱼竿" : "下竿";
      failure = step + "前没能读取安全设置，我没有下竿。";
      const context = await ctx.safetyContextProvider();
      if (!live()) return stopped(interrupted);
      if (!budget.consume(action.kind, lease).ok)
        return stopped(step + "前已达到操作上限，我没有下竿。");
      failure = equip
        ? "没能确认鱼竿装备成功，我没有下竿。"
        : "没有收到完整的下竿或收竿结果，无法确认鱼获。我不会重复下竿。";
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
      if (!live()) return stopped(interrupted);
      if (result.status !== "completed") {
        const reason = "reason" in result ? result.reason : "";
        if (reason.includes("missing fishing_rod")) return stopped(missing);
        if (result.status === "denied") return stopped(step + "被安全检查拦下了，我没有下竿。");
        if (result.status === "cancelled") return stopped(step + "时操作被取消了。" + failure);
        if (equip && (reason.includes("timed out") || reason.includes("timeout")))
          return stopped("装备鱼竿超时，我没有下竿。请检查手中物品是否已更新。");
        return stopped(equip ? failure : (fishingFailureReply(reason) ?? failure));
      }
    }
    // A detected item entity may still be travelling to the player. Allow
    // pickup and the subsequent inventory packet before our last budgeted read.
    failure = afterRead;
    await delay(1200, undefined, { signal: ctx.signal });
    if (!live()) return stopped(interrupted);
    if (!budget.consume("get_state", lease).ok)
      return stopped("收竿后已达到操作上限，无法再核对背包。我没有丢出物品。");
    const after = await minecraft.snapshot(ctx.ownerUsername);
    if (!live()) return stopped(interrupted);
    const stock = inventory(after);
    if (!stock) return stopped(badInventory);
    const gains = [...stock].filter(([name, n]) => n > (prior.get(name) ?? 0));
    const caught = Object.entries(catches).find(([name]) => gains.some(([id]) => id === name));
    if (!caught) return stopped("已经收竿，但背包里没确认到新的鱼获。");
    const [name, label] = caught;
    if (!give)
      return { status: "completed" as const, reply: "钓到了一条" + label + "，已经在背包里了。" };
    if (!delivery) return stopped(noDelivery);
    if (!(after.health > 0) || survivalPriority(after) === "nearby_threat")
      return stopped("收竿后附近出现危险，我先不交付鱼获。");
    if (survivalPriority(after) === "low_health")
      return stopped("收竿后血量太低，我先不交付鱼获。");
    if (name === "pufferfish") return stopped("钓到了河豚，吃了会中毒。我把它留在背包里了。");
    if (prior.has(name)) return stopped("新钓的" + label + "和原有的同种鱼无法区分，我没有丢出。");
    if (gains.length !== 1 || stock.get(name) !== 1)
      return stopped("背包同时增加了多件物品，无法确认本次鱼获，我没有丢出。");
    // The delivery controller owns its own prepaid turn, on this same task budget.
    budget.end();
    if (!current() || budget.snapshot().active || executor.isBusy()) return stopped(noDelivery);
    failure = "已核实背包里多了一条" + label + "，但交付时没能确认谁捡到了。我不会重复丢出。";
    ctx.onHandoff?.();
    return await handoff({ ...ctx, isCurrent: current }, delivery, name, label);
  } catch {
    return stopped(ctx.signal.aborted ? interrupted : failure);
  } finally {
    if (budget.checkLease(lease).ok) budget.end();
  }
}
