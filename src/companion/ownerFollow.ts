import { setTimeout as delay } from "node:timers/promises";
import { survivalPriority } from "../autonomy/survival.js";
import { recallFailureMessage } from "./ownerRecall.js";
import type { Vec3 } from "../domain/types.js";
import type { ScoutContext } from "./resourceExploration.js";

export const followActions = ["get_state", "follow_owner"] as const;

export function ownerFollowCommand(text: string): "start" | "stop" | undefined {
  if (text.length > 64 || /[\r\n\p{Cc}]/u.test(text)) return;
  const line = text
    .trim()
    .replace(/^(?:白百合|WhiteLily)[，,、 ]*/iu, "")
    .replace(/ +/gu, "")
    .replace(/[!！。?？]+$/u, "")
    .replace(/(?:吧|啊|呀|啦|呗)$/u, "")
    .replace(/^(?:请你?|你)/u, "")
    .replace(/^(?:可以|能|能不能|可不可以)(.+?)吗[?？]?$/u, "$1");
  if (
    /^(?:(?:别|不要|不用)(?:再)?跟(?:着|随)?(?:我)?(?:走|来)?(?:了)?|停止跟随(?:我)?|取消跟随|在这(?:里|儿)?等我|原地等我|站住)$/u.test(
      line,
    )
  )
    return "stop";
  if (
    /^(?:快点?|现在|先|一直|继续)?(?:跟我(?:走把?|来|一起走)|跟着我(?:走|来)?|跟上我|跟随我(?:走)?|跟紧我|跟着我一起走|随我(?:来|走))$/u.test(
      line,
    )
  )
    return "start";
}

const stop = (reply: string) => ({ status: "stopped" as const, reply });
const missing = "现在看不到你，我先停下。走近后再叫我跟着你吧。";
const blocked = "这段路没能安全走通，我先停下。换条路再叫我跟你走吧。";
const limit = "这次跟随已到操作次数或移动距离上限，我先停下。";
const inactive = "这次跟随已停止。";

/** Each movement has one fixed, charged endpoint. Waiting for a moving
 * owner uses live entity updates, never a model call or last-seen coordinates. */
export async function runOwnerFollow(
  ctx: ScoutContext,
  ready: () => Promise<void>,
  recovery: {
    prepare(signal: AbortSignal): Promise<boolean>;
    reserve(): void;
    notify(text: string): Promise<void>;
  },
) {
  const { minecraft, budget, taskController, taskLease, executor, ownerUsername, signal } = ctx;
  const task = taskController.current();
  if (
    !task ||
    !ctx.isCurrent() ||
    !minecraft.followPositions ||
    !taskController.isLeaseLive(taskLease) ||
    budget.snapshot().active ||
    executor.isBusy() ||
    !followActions.every(
      (kind) =>
        task.disclosure.expectedActions.includes(kind) &&
        taskController.allowsTaskAction(taskLease, kind),
    )
  )
    return stop("现在不能开始跟随，请检查连接和任务权限。");
  const lease = budget.begin(taskLease, { allowedActions: followActions });
  const live = () =>
    !signal.aborted &&
    ctx.isCurrent() &&
    taskController.isLeaseLive(taskLease) &&
    budget.checkLease(lease).ok;
  try {
    if (!live() || !budget.consume("get_state", lease).ok) return stop(limit);
    const before = await minecraft.snapshot(ownerUsername);
    if (!live()) return stop(inactive);
    if (!(before.health > 0) || survivalPriority(before) === "nearby_threat")
      return stop("附近有危险，我先不跟过去。");
    let stalled = 0;
    let announced = false;
    let waitingAt: Vec3 | undefined;
    let denied = false;
    let waitForSight = false;
    const catchUp = async (owner: Vec3 | undefined, credit: number) => {
      if (!minecraft.followPositions) return stop(missing);
      if (!minecraft.teleportToOwner || denied) {
        if (!owner) return stop(missing);
        waitingAt = { ...owner };
        if (!denied)
          await recovery.notify("这段路走不通，当前连接不支持传送。我会等你靠近再继续跟随。");
        denied = true;
        return;
      }
      // Recheck authority after the previous action's cleanup and cooldown.
      // This is a fixed owner-only operation. No model or coordinate input.
      await executor.waitForIdle();
      if (!live() || !(await recovery.prepare(signal)) || !live()) return stop(inactive);
      const now = await minecraft.snapshot(ownerUsername);
      if (
        !live() ||
        executor.isBusy() ||
        !taskController.allowsTaskAction(taskLease, "follow_owner")
      )
        return stop(inactive);
      if (!(now.health > 0) || survivalPriority(now) === "nearby_threat")
        return stop("附近有危险，我先不传送。");
      const latest = minecraft.followPositions(ownerUsername);
      if (!latest && owner) return;
      if (latest && !owner) return; // tracking resumed while checking the session
      // Walking to a known endpoint has already been charged. A recall
      // beyond tracking range targets only the authenticated player.
      let extra = 0;
      if (latest) {
        const gap = Math.hypot(latest.bot.x - latest.owner.x, latest.bot.z - latest.owner.z);
        if (!Number.isFinite(gap + Math.abs(latest.bot.y - latest.owner.y))) return stop(missing);
        if (gap <= 3.2 && Math.abs(latest.bot.y - latest.owner.y) <= 2) return;
        extra = Math.max(0, gap - credit);
      }
      if (!budget.consume("follow_owner", lease, { horizontalTravel: extra }).ok)
        return stop(limit);
      budget.recordHorizontalTravel(extra);
      recovery.reserve();
      try {
        await minecraft.teleportToOwner(ownerUsername, signal);
      } catch (error) {
        if (!live()) return stop(inactive);
        const code = error instanceof Error ? error.message : "";
        if (code === "OWNER_TELEPORT_OFFLINE" || code === "OWNER_TELEPORT_STALE")
          return stop(recallFailureMessage(error));
        denied = code === "OWNER_TELEPORT_DENIED";
        waitingAt = latest ? { ...latest.owner } : undefined;
        if (!latest) waitForSight = true;
        await recovery.notify(recallFailureMessage(error) + "我会等你换个位置再继续跟随。");
        return;
      }
      if (!live()) return stop(inactive);
      const landed = minecraft.followPositions(ownerUsername);
      if (!landed) return stop(missing);
      const arrival = Math.hypot(
        landed.owner.x - landed.bot.x,
        landed.owner.y - landed.bot.y,
        landed.owner.z - landed.bot.z,
      );
      if (!(arrival <= 4)) {
        waitingAt = latest ? { ...latest.owner } : undefined;
        if (!latest) waitForSight = true;
        await recovery.notify("还没确认传送到你身边，我会等你换个位置再跟上。");
        return;
      }
      await recovery.notify(
        owner
          ? "刚才那段路走不通，我已传送到你身边，继续跟着你。"
          : "刚才跟丢了，我已传送到你身边，继续跟着你。",
      );
    };
    while (live()) {
      const pair = minecraft.followPositions(ownerUsername);
      if (!pair) {
        if (!minecraft.teleportToOwner || !(await minecraft.isOwnerOnline(ownerUsername)))
          return stop(missing);
        if (waitForSight || denied) {
          await delay(400, undefined, { signal });
          continue;
        }
        // A missing entity for a few ticks can just be a chunk update.
        await delay(650, undefined, { signal });
        if (!live()) return stop(inactive);
        if (minecraft.followPositions(ownerUsername)) continue;
        if (!(await minecraft.isOwnerOnline(ownerUsername))) return stop(missing);
        const terminal = await catchUp(undefined, 0);
        if (terminal) return terminal;
        continue;
      }
      waitForSight = false;
      const { owner, bot } = pair;
      const dx = owner.x - bot.x,
        dz = owner.z - bot.z,
        dy = owner.y - bot.y;
      const distance = Math.hypot(dx, dz);
      if (!Number.isFinite(distance + Math.abs(dy))) return stop(missing);
      if (distance <= 3.2 && Math.abs(dy) <= 2) {
        stalled = 0;
        waitingAt = undefined;
        if (!announced) {
          announced = true;
          await ready();
        }
        await delay(125, undefined, { signal });
        continue;
      }
      // When commands are unavailable, stay attached to the same task. A new
      // owner position can provide a walkable route without repeating /tp.
      if (
        waitingAt &&
        Math.hypot(owner.x - waitingAt.x, owner.y - waitingAt.y, owner.z - waitingAt.z) < 1.5
      ) {
        await delay(200, undefined, { signal });
        continue;
      }
      waitingAt = undefined;
      const b = taskController.budgetSnapshot();
      if (
        b.toolCalls >= b.limits.maxToolCalls ||
        b.horizontalTravel + distance > b.limits.maxHorizontalTravel
      )
        return stop(limit);
      const safety = await ctx.safetyContextProvider();
      if (!live()) return stop(inactive);
      if (!budget.consume("follow_owner", lease, { horizontalTravel: distance }).ok)
        return stop(limit);
      budget.recordHorizontalTravel(distance);
      const action = executor.execute(
        { kind: "follow_owner", distance: 2 },
        {
          ...safety,
          owner,
          botPosition: bot,
          taskLease,
          worldGeneration: ctx.worldGeneration,
          prepaidActionCosts: { toolCalls: 1, blockChanges: 0 },
          reservedHorizontalTravel: 0,
        },
        { isLive: live, ownerStep: pair },
      );
      if (!announced) {
        announced = true;
        await ready();
      }
      const result = await action;
      if (!live()) return stop(inactive);
      const after = minecraft.followPositions(ownerUsername);
      if (!after) {
        if (
          result.status === "completed" ||
          (result.status === "failed" &&
            /^(?:NoPath:|NavigationArrivalNotConfirmed:|PathStopped:|Error: owner no longer visible|Error: no dry walking route|Error: goal was invalidated|Timeout:)/u.test(
              result.reason,
            ))
        )
          continue;
        return stop(missing);
      }
      const moved = Math.hypot(after.bot.x - bot.x, after.bot.z - bot.z);
      // Reserve the full distance first. Only a completed step can release the
      // unused gap, never more than the two-block stopping radius. A turn or a
      // failed arrival cannot restore a prior step's allowance.
      if (
        result.status === "completed" &&
        moved > 0 &&
        moved < distance &&
        Number.isFinite(distance)
      )
        budget.refundQueuedActions(
          taskLease,
          { horizontalTravel: Math.min(2, distance - moved) },
          lease,
        );
      const advance = Math.hypot(moved, after.bot.y - bot.y);
      const impassable =
        result.status === "failed" &&
        /^(?:NoPath: No path to the goal!|Timeout: Took too? long to decide path to goal!|(?:Error: )?(?:no dry walking route within the allowed detour|route left the permitted corridor or made no progress|action timed out))$/u.test(
          result.reason,
        );
      if (
        result.status !== "completed" &&
        !impassable &&
        (result.status !== "failed" ||
          !/^(?:NavigationArrivalNotConfirmed:|PathStopped:|Error: goal was (?:changed|invalidated))/u.test(
            result.reason,
          ))
      )
        return stop(blocked);
      // A player who runs on while a step completes is not an obstacle.
      const progressed = advance >= 0.25;
      stalled = progressed ? 0 : stalled + 1;
      if (!impassable && stalled < 2) {
        if (!progressed) await delay(300, undefined, { signal });
        continue;
      }
      stalled = 0;
      const terminal = await catchUp(after.owner, Math.max(0, distance - moved));
      if (terminal) return terminal;
    }
    return stop(inactive);
  } catch {
    return stop(inactive);
  } finally {
    if (budget.checkLease(lease).ok) budget.end();
  }
}
