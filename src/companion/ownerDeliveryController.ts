import { setTimeout as delay } from "node:timers/promises";
import { survivalPriority } from "../autonomy/survival.js";
import type { Vec3, WorldSnapshot } from "../domain/types.js";
import type { ToolActionKind } from "../mcp/toolBudget.js";
import {
  floorCell,
  pathCharge,
  sameCell,
  splitPath,
  walkingCell,
} from "../resources/explorationRoute.js";
import type { EffectIdentity, PendingEffects } from "../resources/pendingEffects.js";
import { effectiveTaskLimits, type TaskLimits } from "../safety/taskBudget.js";
import type { TaskDisclosure } from "./taskController.js";
import type { ScoutContext } from "./resourceExploration.js";
import {
  containerLabel,
  isFurnace,
  deliveryReply,
  labelForDelivery,
  deliveryUnit,
  type DeliveryProgress,
  type DeliveryReceipt,
  type DeliveryRequest,
} from "./ownerDelivery.js";
import type { DropOutcome } from "../minecraft/ownerDrop.js";
import { furnaceSlot, type FurnaceDepositResult } from "../minecraft/nearestChest.js";

export interface DeliveryAccess {
  ledger: Pick<PendingEffects, "beginEffect" | "settleEffect" | "pending">;
  scope: () => EffectIdentity | null;
}
const actions: ToolActionKind[] = [
  "get_state",
  "get_inventory",
  "find_block",
  "move_to",
  "look_at",
  "transfer_item",
];
export function deliveryDisclosure(
  r: DeliveryRequest,
  requested?: Partial<TaskLimits>,
): TaskDisclosure {
  const limits = effectiveTaskLimits(requested);
  return {
    goal:
      (r.destination === "owner" ? "当面丢给主人" : "存进" + containerLabel(r.destination)) +
      r.count +
      deliveryUnit(r.itemName) +
      labelForDelivery(r.itemName),
    expectedActions: [...actions],
    limits: {
      ...limits,
      maxHorizontalTravel: Math.min(64, limits.maxHorizontalTravel),
      maxDurationMs: Math.min(180000, limits.maxDurationMs),
      maxBlockChanges: 0,
      maxDangerousOperations: 0,
    },
    stopCondition: "交付完成、目标变化、结果不明或主人叫停时停止。",
  };
}

function inReach(at: Vec3, target: Vec3, chest: boolean) {
  if (chest)
    return Math.hypot(at.x - target.x - 0.5, at.y - target.y - 0.5, at.z - target.z - 0.5) <= 4;
  const d = Math.hypot(at.x - target.x, at.z - target.z);
  return d >= 0.8 && d <= 3.2 && Math.abs(at.y - target.y) < 0.5;
}
function stands(at: Vec3, target: Vec3, chest: boolean) {
  const center = floorCell(target);
  const points: Vec3[] = [];
  for (const dy of chest ? [0, 1, -1] : [0]) {
    for (const [x, z] of [
      [2, 0],
      [-2, 0],
      [0, 2],
      [0, -2],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const p = { x: center.x + x, y: center.y + dy, z: center.z + z };
      if (!sameCell(p, at) && inReach({ ...p, x: p.x + 0.5, z: p.z + 0.5 }, target, chest))
        points.push(p);
    }
  }
  // After a recall the players overlap. Leave enough room for the owner
  // to be the first player in pickup range once the delay expires.
  const short = (p: Vec3) =>
    !chest && Math.hypot(p.x + 0.5 - target.x, p.z + 0.5 - target.z) < 1.7 ? 5 : 0;
  return points.sort(
    (a, b) =>
      short(a) -
      short(b) +
      Math.hypot(a.x - at.x, a.z - at.z) +
      Math.abs(a.y - at.y) -
      Math.hypot(b.x - at.x, b.z - at.z) -
      Math.abs(b.y - at.y),
  );
}
export const reviewHint =
  "物品变动还没核实，我先不重复操作。请核对背包，在桌面用 !survival review 查看记录。";

export function containerTarget(
  mc: ScoutContext["minecraft"],
  destination: DeliveryRequest["destination"],
) {
  const furnace = isFurnace(destination);
  const barrel = destination === "barrel" || destination === "frontBarrel";
  const locate = furnace ? mc.nearestFurnace : barrel ? mc.nearestBarrel : mc.nearestChest;
  const front =
    destination === "frontChest" || destination === "frontFurnace" || destination === "frontBarrel";
  const label = destination === "owner" ? "" : containerLabel(destination);
  const missing =
    (front ? "我面前 32 格内没找到看得见的" : "我身边 32 格已加载区域里没找到") +
    (furnace ? "普通熔炉。" : barrel ? "木桶。" : "普通箱子。");
  return {
    furnace,
    barrel,
    label,
    missing,
    locate: destination === "owner" ? undefined : locate?.bind(mc, front),
  };
}

export async function runDelivery(
  r: DeliveryRequest,
  ctx: ScoutContext,
  access: DeliveryAccess,
  progress: DeliveryProgress,
) {
  const { minecraft: mc, budget, taskLease, executor, worldGeneration } = ctx;
  const { ledger } = access;
  const initial = access.scope();
  const fail = (reply: string) => ({ completed: false, reply });
  const unavailable = "当前无法核对存档、主人或背包，这次没有交付。";
  const container = r.destination !== "owner";
  const { furnace, barrel, label, missing, locate } = containerTarget(mc, r.destination);
  const store = barrel ? mc.depositIntoBarrel : mc.depositIntoChest;
  const slot = furnace ? furnaceSlot(r.itemName) : undefined;
  if (furnace && !slot)
    return fail("我不能确认" + labelForDelivery(r.itemName) + "能用作熔炉原料或燃料，没放进去。");
  if (
    !initial ||
    initial.owner !== ctx.ownerUsername ||
    !mc.deliveryCount ||
    (container ? !locate || !(furnace ? mc.depositIntoFurnace : store) : !mc.dropOneForOwner)
  )
    return fail(unavailable);
  const { saveId, owner, dimension, character } = initial;
  const token = budget.begin(taskLease, { allowedActions: actions });
  const live = () => {
    const scope = access.scope();
    return (
      !ctx.signal.aborted &&
      ctx.isCurrent() &&
      ctx.taskController.isLeaseLive(taskLease) &&
      budget.checkLease(token).ok &&
      scope?.saveId === saveId &&
      scope.owner === owner &&
      scope.dimension === dimension &&
      scope.character === character
    );
  };
  const check = () => {
    if (!live()) throw new DOMException("Delivery revoked", "AbortError");
  };
  function charge(kind: ToolActionKind, distance = 0) {
    check();
    if (!budget.consume(kind, token, { horizontalTravel: distance }).ok)
      throw new Error("DELIVERY_BUDGET");
    if (distance > 0) budget.recordHorizontalTravel(distance);
  }
  async function snapshot() {
    charge("get_state");
    const w = await mc.snapshot(owner);
    check();
    if (!(w.health > 0) || survivalPriority(w) === "nearby_threat")
      throw new Error("DELIVERY_UNSAFE");
    return w;
  }
  async function safety() {
    const context = await ctx.safetyContextProvider();
    check();
    return {
      ...context,
      taskLease,
      worldGeneration,
      prepaidActionCosts: { toolCalls: 1, blockChanges: 0 as const },
    };
  }
  async function approach(world: WorldSnapshot, target: Vec3) {
    if (inReach(world.botPosition, target, container)) return world;
    const at = walkingCell(mc, world.botPosition);
    if (!mc.probeDryPath || Math.hypot(at.x - target.x, at.z - target.z) > 35) return null;
    for (const stand of stands(at, target, container)) {
      check();
      const path = await mc.probeDryPath(at, stand, ctx.signal);
      if (
        typeof path === "string" ||
        !path.length ||
        !sameCell(path[0]!, at) ||
        !sameCell(path.at(-1)!, stand) ||
        pathCharge(path) > 64
      )
        continue;
      for (const corridor of splitPath(path)) {
        const position = corridor.at(-1)!;
        const distance = pathCharge(corridor);
        const before = await safety();
        if (!sameCell(walkingCell(mc, before.botPosition ?? world.botPosition), corridor[0]!))
          return null;
        charge("move_to", distance);
        const result = await executor.execute(
          { kind: "move_to", position },
          {
            ...before,
            botPosition: corridor[0]!,
            estimatedTravelDistance: distance,
            reservedHorizontalTravel: distance,
          },
          { isLive: live, corridor },
        );
        if (result.status !== "completed") return null;
        world = await snapshot();
        if (!sameCell(walkingCell(mc, world.botPosition), position)) return null;
      }
      return world;
    }
    return null;
  }
  const receipt: DeliveryReceipt = {
    dropped: 0,
    ownerPicked: 0,
    otherPicked: 0,
    selfPicked: 0,
    unresolved: 0,
  };
  let unsettled = false;
  const stopped = (why: string) => fail(receipt.dropped ? deliveryReply(r, receipt) + why : why);
  try {
    check();
    if ((await ledger.pending(initial)).length) return fail(reviewHint);
    charge("get_inventory");
    const stock = await mc.deliveryCount(r.itemName, ctx.signal);
    if (stock === null) return fail(unavailable);
    if (stock < r.count)
      return fail(
        "可交付的" +
          labelForDelivery(r.itemName) +
          "只有 " +
          stock +
          " " +
          deliveryUnit(r.itemName) +
          "，数量不够。手持工具、装备和特殊物品会保留。",
      );
    const world = await snapshot();
    if (container) charge("find_block");
    const box = locate?.() ?? null;
    const target = container ? box : world.ownerPosition;
    if (!target) return fail(container ? missing : "现在看不到你，等你来到我身边再丢吧。");
    const arrived = await approach(world, target);
    if (!arrived)
      return fail(
        container
          ? "到" + label + "没有核实过的安全路线，物品还在背包里。"
          : "我没找到安全路线，物品还在包里。你可以说“过来”让我传送到你身边，再告诉我要什么。",
      );
    if (!container) {
      const p = arrived.ownerPosition;
      if (!p || !inReach(arrived.botPosition, p, false))
        return fail("请在我身边两格左右站好，我再丢给你。");
      charge("look_at");
      const look = await executor.execute(
        { kind: "look_at", position: { ...p, y: p.y + 1 } },
        await safety(),
        { isLive: live },
      );
      if (look.status !== "completed") return fail("我没能对准你，先不丢了。");
      await delay(120, undefined, { signal: ctx.signal });
    }
    for (let index = 0; index < (box ? 1 : r.count); index++) {
      if (index > 0) {
        const latest = await mc.snapshot(owner);
        check();
        if (
          !(latest.health > 0) ||
          !latest.ownerPosition ||
          !inReach(latest.botPosition, latest.ownerPosition, false) ||
          survivalPriority(latest) === "nearby_threat"
        )
          return stopped("位置或周围情况变了，已停止。");
      }
      const quantity = box ? r.count : 1;
      const outcome: { deposit?: FurnaceDepositResult; drop?: DropOutcome } = {};
      const context = await safety();
      charge("transfer_item");
      const result = await executor.execute(
        {
          kind: "transfer_item",
          itemName: r.itemName,
          count: quantity,
          ...(box ? (furnace ? { furnace: box } : barrel ? { barrel: box } : { chest: box }) : {}),
        },
        { ...context, ownerTransfer: true },
        {
          isLive: live,
          ownerTransfer: async (signal) => {
            const assert = () => {
              signal.throwIfAborted();
              check();
            };
            assert();
            const id = await ledger.beginEffect({
              saveId,
              owner,
              dimension,
              character,
              kind: "transfer_item",
              target: [
                r.itemName,
                quantity,
                ...(slot ? ["furnace", slot] : barrel ? ["barrel"] : []),
                ...(box ? [box.x, box.y, box.z] : ["owner"]),
              ].join("/"),
              before: { count: stock - index },
              autonomous: false,
            });
            unsettled = true;
            let settlement: "verified" | "not_applied" | "unknown" = "not_applied";
            try {
              assert();
              settlement = "unknown";
              if (box) {
                outcome.deposit = slot
                  ? await mc.depositIntoFurnace!(
                      r.itemName,
                      quantity,
                      box,
                      signal,
                      assert,
                      stock - index,
                      slot,
                    )
                  : await store!.call(mc, r.itemName, quantity, box, signal, assert, stock - index);
                if (outcome.deposit === "deposited") settlement = "verified";
                else if (outcome.deposit !== "uncertain") settlement = "not_applied";
              } else {
                progress.attempted++;
                outcome.drop = await mc.dropOneForOwner!(
                  r.itemName,
                  owner,
                  signal,
                  assert,
                  stock - index,
                );
                if (!outcome.drop.sent) {
                  progress.attempted--;
                  settlement = "not_applied";
                } else if (outcome.drop.removed === 1) {
                  progress.dropped++;
                  if (outcome.drop.picked === "owner") progress.received++;
                  settlement = "verified";
                }
              }
            } finally {
              await ledger.settleEffect(id, settlement);
              unsettled = settlement === "unknown";
            }
            // The executor also publishes an action result. A refused or
            // unconfirmed write must not appear there as a completed deposit.
            if (box && outcome.deposit !== "deposited") throw new Error("DEPOSIT_NOT_VERIFIED");
          },
        },
      );
      check();
      if (unsettled) return stopped(reviewHint);
      if (box) {
        if (outcome.deposit === "deposited" && result.status === "completed")
          return {
            completed: true,
            reply:
              "已把 " +
              r.count +
              " " +
              deliveryUnit(r.itemName) +
              labelForDelivery(r.itemName) +
              "存入" +
              label +
              (slot === "input" ? "的原料格" : slot === "fuel" ? "的燃料格" : "") +
              "，核对过" +
              (furnace ? "熔炉" : barrel ? "木桶" : "箱子") +
              "和背包了。",
          };
        if (outcome.deposit === "lid_blocked")
          return fail(label + "上方有方块挡住箱盖，我没放进去。请先清出箱盖上方的空间。");
        if (outcome.deposit === "out_of_sight")
          return fail("我从这里看不到" + label + "，没有放进去。请检查中间的遮挡和区块加载情况。");
        return fail(
          outcome.deposit === "no_space"
            ? label + "空间不够，我没放进去。"
            : outcome.deposit === "incompatible"
              ? "熔炉里的物品和这次操作有冲突，我没改动炉子。"
              : outcome.deposit === "insufficient"
                ? "背包里的可用数量变了，我没放进去。"
                : "没能确认" + label + "可以使用，已停止。",
        );
      }
      const drop = outcome.drop;
      if (!drop?.sent) return stopped("没能安全丢出物品，请在我面前两格左右的平地上再试。");
      if (drop.removed === 1) receipt.dropped++;
      if (result.status === "completed" && drop.picked === "owner" && drop.removed === 1)
        receipt.ownerPicked++;
      else if (drop.picked === "self") receipt.selfPicked++;
      else if (drop.picked === "other") receipt.otherPicked++;
      else receipt.unresolved++;
      if (drop.picked !== "owner" || drop.removed !== 1 || result.status !== "completed") break;
    }
    return { completed: receipt.ownerPicked === r.count, reply: deliveryReply(r, receipt) };
  } catch {
    return stopped(unsettled ? reviewHint : "这次无法继续核实安全条件，已停止交付。");
  } finally {
    if (budget.checkLease(token).ok) budget.end();
  }
}
