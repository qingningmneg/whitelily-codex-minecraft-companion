import { setTimeout as delay } from "node:timers/promises";
import { RETREAT_RADIUS, survivalPriority } from "../autonomy/survival.js";
import type { Vec3, WorldSnapshot } from "../domain/types.js";
import { sameCell, walkingCell } from "../resources/explorationRoute.js";
import { horizontalFacing } from "./intentRouter.js";
import { dryStand, up, type Terrain } from "./journeyRoute.js";
import type { ScoutContext } from "./resourceExploration.js";

/** The origin and heading come from the snapshot shown to the model. */
export type RelativeStep = {
  direction: "right" | "left" | "forward" | "back";
  distance: number;
  start: Vec3;
  yaw: number;
};

const actions = ["get_state", "move_to"] as const;
const labels = { right: "右", left: "左", forward: "前", back: "后" };
const stop = (reply: string) => ({ status: "stopped" as const, reply });
const revoked = "这一步的任务已取消或已过期，我已停下。";
const absent = "当前世界里无法核实你的位置，我先停下。";
const limit = "剩余操作次数或步行距离不足以走完并核实这段路。";
const danger = "附近有怪物靠近，我先停下。";
const shifted = "我的位置或朝向已经变了，请按现在的方向再告诉我往哪走。";
const blocked = "这个方向没有同高度的安全直路，我不会绕路或拆方块。";
const unconfirmed = "没能确认我已站稳在指定的格子，我已停下，不会再多走一步。";

// Use the same eight headings as the decision prompt. Diagonals cannot
// identify a unique face-adjacent cell, so never round those to an axis.
export function relativeOffset(facing: string | undefined, direction: RelativeStep["direction"]) {
  const dx = facing === "东" ? 1 : facing === "西" ? -1 : 0;
  const dz = facing === "南" ? 1 : facing === "北" ? -1 : 0;
  if (!dx && !dz) return;
  switch (direction) {
    case "forward":
      return { x: dx, z: dz };
    case "back":
      return { x: -dx, z: -dz };
    case "right":
      return { x: -dz, z: dx };
    case "left":
      return { x: dz, z: -dx };
  }
}

function occupied(target: Vec3, p: Vec3) {
  return (
    Math.abs(p.y - target.y) < 1.8 &&
    Math.abs(p.x - target.x - 0.5) < 0.8 &&
    Math.abs(p.z - target.z - 0.5) < 0.8
  );
}

export async function runRelativeStep(
  ctx: ScoutContext,
  step: RelativeStep | undefined,
): Promise<{ status: "completed" | "stopped"; reply: string }> {
  if (!step) return stop("还没确定从我的哪个方向走一格。请告诉我前后左右中的一个方向。");
  const { direction, yaw, distance } = step;
  if (!Number.isSafeInteger(distance) || distance < 1 || distance > 8)
    return stop("没能核实这段直路要走几格，我还没移动。");
  const start = { ...step.start };
  const facing = horizontalFacing(yaw);
  const delta = relativeOffset(facing, direction);
  if (!delta) return stop("我现在的朝向无法确定唯一的相邻格，请用东南西北指明方向。");
  const { minecraft: mc, executor, budget, taskController: tasks, taskLease, ownerUsername } = ctx;
  const task = tasks.current();
  if (
    !ctx.isCurrent() ||
    ctx.signal.aborted ||
    !tasks.isLeaseLive(taskLease) ||
    !task?.constraints?.walkOnly ||
    task.constraints.walkDestination ||
    task.disclosure.resourceGoal ||
    task.disclosure.goalMode ||
    task.disclosure.expectedActions.length !== actions.length ||
    !actions.every(
      (k) => task.disclosure.expectedActions.includes(k) && tasks.allowsTaskAction(taskLease, k),
    )
  )
    return stop("当前任务没有授权单独步行，我先不动。");
  if (budget.snapshot().active || executor.isBusy())
    return stop("还有别的操作没结束，我先不移动。");
  if (!mc.probeDryPath || !mc.followPositions || !mc.journeyCell || !mc.currentBotEntityId)
    return stop("当前连接无法核实沿途地面和玩家位置，我先不移动。");
  const lease = budget.begin(taskLease, { allowedActions: actions });
  const cancel = new AbortController();
  const off = budget.onInvalidated(() => cancel.abort());
  const signal = AbortSignal.any([ctx.signal, cancel.signal]);
  const live = () =>
    !signal.aborted &&
    ctx.isCurrent() &&
    tasks.isLeaseLive(taskLease) &&
    budget.checkLease(lease).ok;
  let moving = false;
  const interrupt = () => {
    if (moving && tasks.isLeaseLive(taskLease)) executor.stopAll({ preserveTask: true });
  };
  const available = (calls: number, distance: number) => {
    const b = tasks.budgetSnapshot();
    return (
      b.active &&
      b.toolCalls + calls <= b.limits.maxToolCalls &&
      b.horizontalTravel + distance <= b.limits.maxHorizontalTravel
    );
  };
  let reason = revoked;
  let unsubscribe: (() => void) | undefined;
  let failure = "没能读取当前世界的玩家或地面信息，我先停下。";
  try {
    signal.addEventListener("abort", interrupt, { once: true });
    const self = mc.currentBotEntityId();
    if (self === undefined || !(await mc.isOwnerOnline(ownerUsername))) return stop(absent);
    if (!live()) return stop(revoked);
    if (!available(4, distance) || budget.unconfirmedTravel() !== 0) return stop(limit);
    const from = walkingCell(mc, start);
    const corridor = Array.from({ length: distance + 1 }, (_, n) => ({
      x: from.x + delta.x * n,
      y: from.y,
      z: from.z + delta.z * n,
    }));
    const to = corridor.at(-1)!;
    const destinations = corridor.slice(1);
    const read: Terrain = (p) => mc.journeyCell?.(p);
    const level = (cell: Vec3) => {
      const floor = read(up(cell, -1));
      if (!floor || floor.name.endsWith("ice") || !dryStand(read, cell)) return false;
      return start.y === cell.y - (floor.name === "dirt_path" ? 1 / 16 : 0);
    };
    const at = (p: Vec3, cell: Vec3) => p.y === start.y && sameCell(walkingCell(mc, p), cell);
    const near = (p: Vec3) =>
      corridor.some(
        (cell) =>
          Math.hypot(p.x - cell.x - 0.5, p.y - cell.y, p.z - cell.z - 0.5) <= RETREAT_RADIUS,
      );
    unsubscribe = mc.onEvent((event) => {
      if (
        (event.kind === "hostile_close" || event.kind === "hostile_nearby") &&
        near(event.position)
      )
        reason = danger;
      else if (event.kind === "owner_offline" && event.username === ownerUsername) reason = absent;
      else if (event.kind === "death") reason = "我已死亡，原来的起点失效了。";
      else if (event.kind === "world_changed" || event.kind === "disconnected")
        reason = "原来的世界连接已断开，不能继续这一步。";
      else return;
      cancel.abort();
    });
    const verify = (world: WorldSnapshot, arrived = false) => {
      if (!live()) return reason;
      if (
        !world.ownerPosition ||
        !mc.followPositions?.(ownerUsername) ||
        mc.currentBotEntityId?.() !== self
      )
        return absent;
      if (!(world.health > 8)) return "我的生命值太低，先停下恢复。";
      if (
        survivalPriority(world) === "nearby_threat" ||
        world.nearbyHostiles.some((e) => near(e.position))
      )
        return danger;
      if (arrived) return at(world.botPosition, to) && level(to) ? undefined : unconfirmed;
      if (!at(world.botPosition, from) || horizontalFacing(world.botYaw) !== facing) return shifted;
      if (!corridor.every(level)) return blocked;
      const owner = world.ownerPosition;
      if (
        destinations.some(
          (p) =>
            occupied(p, owner) ||
            world.nearbyEntities?.some((e) => e.id !== self && occupied(p, e.position)),
        )
      )
        return "这条路上有格子被占了，我先不挤过去。";
    };
    const observe = async (arrived = false) => {
      if (!live()) return reason;
      if (!available(1, 0) || !budget.consume("get_state", lease).ok) return limit;
      return verify(await mc.snapshot(ownerUsername), arrived);
    };
    const before = await observe();
    if (before) return stop(before);
    failure = "没能读取沿途的通路，我先不动。";
    const path = await mc.probeDryPath(from, to, signal);
    if (!live()) return stop(reason);
    if (path === "unknown") return stop(failure);
    if (
      path === "blocked" ||
      path.length !== corridor.length ||
      !corridor.every((p, i) => sameCell(path[i]!, p))
    )
      return stop(blocked);
    failure = "没能复核当前世界的移动权限和朝向，我先不动。";
    const safety = await ctx.safetyContextProvider();
    const changed = await observe();
    if (changed) return stop(changed);
    if (!live() || executor.isBusy()) return stop(revoked);
    if (
      !available(2, distance) ||
      !budget.consume("move_to", lease, { horizontalTravel: distance }).ok
    )
      return stop(limit);
    budget.recordHorizontalTravel(distance);
    // This guard runs again after asynchronous Bridge preparation. The
    // adapter then enforces only from -> to using GoalBlock, never GoalNear.
    const ready = () => {
      const pair = mc.followPositions?.(ownerUsername);
      return (
        !!pair &&
        mc.currentBotEntityId?.() === self &&
        at(pair.bot, from) &&
        !destinations.some((p) => occupied(p, pair.owner)) &&
        corridor.every(level)
      );
    };
    failure = "游戏中断了这一步，没能确认落点，我不会自动重走。";
    moving = true;
    const result = await executor.execute(
      { kind: "move_to", position: to },
      {
        ...safety,
        taskLease,
        worldGeneration: ctx.worldGeneration,
        estimatedTravelDistance: distance,
        reservedHorizontalTravel: distance,
        prepaidActionCosts: { toolCalls: 1, blockChanges: 0 },
      },
      { isLive: () => moving && live(), corridor, roadStillSafe: ready },
    );
    moving = false;
    if (!live() || result.status === "cancelled") return stop(reason);
    if (result.status === "confirmation_required" || result.status === "confirmation_invalid")
      return stop("这一步没有取得有效的移动确认，我先停下。");
    if (result.status === "denied") return stop("当前世界的安全规则阻止了这次步行。");
    if (result.status === "failed") {
      if (result.reason === "action timed out") return stop("走这一步时游戏响应超时，我已停下。");
      if (result.reason.startsWith("NavigationArrivalNotConfirmed")) return stop(unconfirmed);
      if (result.reason === "Error: ROAD_CONDITIONS_CHANGED")
        return stop("出发前玩家位置或地面发生了变化，我没有迈出这一步。");
      if (result.reason === "Error: Dry corridor changed" || result.reason.startsWith("NoPath:"))
        return stop(blocked);
      return stop(failure);
    }
    failure = unconfirmed;
    const landed = mc.followPositions(ownerUsername);
    if (!landed || !at(landed.bot, to)) return stop(unconfirmed);
    await delay(180, undefined, { signal });
    const after = await observe(true);
    if (after) return stop(after);
    if (!live()) return stop(reason);
    return {
      status: "completed",
      reply: "我已经向" + labels[direction] + "走了" + (distance === 1 ? "一" : distance) + "格。",
    };
  } catch {
    return stop(signal.aborted ? reason : failure);
  } finally {
    signal.removeEventListener("abort", interrupt);
    unsubscribe?.();
    off();
    if (budget.checkLease(lease).ok) budget.end();
  }
}
