import { setTimeout as delay } from "node:timers/promises";
import {
  isCaveSurface,
  planCaveEscape,
  planSegmentedCaveEscape,
  type CaveEscapeOptions,
  type CaveEscapePlan,
} from "./caveEscape.js";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { survivalPriority } from "../autonomy/survival.js";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import type { JourneySession } from "../minecraft/journey.js";
import { horizontal, pathCharge, sameCell, walkingCell } from "../resources/explorationRoute.js";
import { defaultSafetyLimits } from "../safety/safetyEngine.js";
import type { JourneyOptions } from "../safety/journeyOptions.js";
import {
  adjacent,
  around,
  clearOfWork,
  dryStand,
  fill,
  journeyRequest,
  openSurface,
  planJourney,
  safeWork,
  surface,
  up,
  type RoadWork,
  type Terrain,
} from "./journeyRoute.js";
import {
  arrived,
  destination,
  JourneyHalt,
  outOfRange,
  unsupported,
} from "./journeyDestination.js";
import type { CutTarget, CutDecision } from "./loggingConsent.js";
import type { ScoutContext } from "./resourceExploration.js";

const walking = ["get_state", "find_blocks", "inspect_block", "move_to"] as const;
const construction = [...walking, "equip_item", "place_block", "dig_block"] as const;
type Kind = (typeof construction)[number] | "attack_hostile";
type Travel = JourneyOptions["travel"];
export function journeyActions(mode: Travel, escort = false) {
  const base = mode === "high" ? walking : construction;
  return escort ? ([...base, "attack_hostile"] as const) : base;
}
export const releaseHand =
  /^(?:白百合[，, ]?)?(?:松手|放手|松开(?:我的手|我)?|别牵了|别拉了|停止带路|停止同行|取消带路|不走了|别带路了)(?:吧|呀)?[。!！]*$/u;
type Options = {
  initial: Travel;
  preference?: JourneyOptions["cave"];
  read: () => Promise<Travel>;
  notify: (message: string) => Promise<void>;
  ask: (
    signal: AbortSignal,
    targets: readonly CutTarget[],
    invitation?: string,
  ) => Promise<CutDecision>;
};
const changed = "路况、材料或同行权限变了，已松手，先在这里停下。";
const limit = "这次带路已到操作或距离上限。我先松手，等你决定是否继续。";
const danger = "前面有危险或没有安全落脚点，已松手。";
const stopped = (reply: string) => ({ status: "stopped" as const, reply });
function stock(world: WorldSnapshot) {
  return world.inventorySummary
    .filter((i) => Number.isSafeInteger(i.count) && i.count > 0)
    .map((i) => i.name.replace(/^minecraft:/u, ""));
}
function choosePickaxe(inventory: string[], held?: string) {
  const isPick = (name: string) =>
    /^(?:wooden|stone|iron|diamond|golden|netherite)_pickaxe$/u.test(name);
  if (held && inventory.includes(held) && isPick(held)) return held;
  return inventory.find(isPick);
}
const trailKey = (p: Vec3) => [p.x, p.y, p.z].join();

export async function runOwnerJourney(text: string, ctx: ScoutContext, options: Options) {
  const request = journeyRequest(text);
  const { minecraft: mc, executor, budget, taskController: tasks, taskLease, ownerUsername } = ctx;
  const task = tasks.current();
  const cave = request?.kind === "surface" ? request : undefined;
  const policy = cave ? (cave.strategy ?? options.preference ?? "fewest") : undefined;
  const initial = request?.kind === "walk" || policy === "none" ? "high" : options.initial;
  const allowed = journeyActions(initial, !!cave);
  if (
    !request ||
    !task ||
    !ctx.isCurrent() ||
    !tasks.isLeaseLive(taskLease) ||
    executor.isBusy() ||
    budget.snapshot().active ||
    task.disclosure.resourceGoal ||
    task.constraints?.walkDestination ||
    !allowed.every(
      (k) => task.disclosure.expectedActions.includes(k) && tasks.allowsTaskAction(taskLease, k),
    )
  )
    return stopped(changed);
  if (!mc.journeyCell || !mc.connectJourney || !mc.followPositions) return stopped(unsupported);
  const read: Terrain = (p) => mc.journeyCell?.(p);
  const lease = budget.begin(taskLease, { allowedActions: allowed });
  const invalid = new AbortController();
  const off = budget.onInvalidated(() => invalid.abort());
  let signal = AbortSignal.any([ctx.signal, invalid.signal]);
  let hand: JourneySession | undefined;
  let mode = initial;
  let moving = false;
  const trace = (status: string, count = 0) => ctx.trace?.("journey", { status, count });
  const live = () =>
    !signal.aborted &&
    ctx.isCurrent() &&
    tasks.isLeaseLive(taskLease) &&
    budget.checkLease(lease).ok;
  function check() {
    if (!live()) throw new JourneyHalt(changed);
  }
  function interrupt() {
    if (moving && tasks.isLeaseLive(taskLease)) executor.stopAll({ preserveTask: true });
  }
  async function refresh() {
    const latest = await options.read();
    check();
    if (latest === "high" || mode === "high") mode = "high";
    else if (latest === "standard") mode = "standard";
  }
  function charge(kind: Kind, travel = 0) {
    check();
    const b = tasks.budgetSnapshot();
    const blockChanges = kind === "place_block" || kind === "dig_block" ? 1 : 0;
    if (
      b.toolCalls >= b.limits.maxToolCalls ||
      b.blockChanges + blockChanges > b.limits.maxBlockChanges ||
      b.horizontalTravel + travel > b.limits.maxHorizontalTravel ||
      !tasks.allowsTaskAction(taskLease, kind) ||
      !budget.consume(kind, lease, { blockChanges, horizontalTravel: travel }).ok
    )
      throw new JourneyHalt(limit);
    if (travel) budget.recordHorizontalTravel(travel);
  }
  let pausedForWork = false;
  async function snapshot() {
    check();
    const world = await mc.snapshot(ownerUsername);
    check();
    if (!(world.health > 0) || !world.ownerPosition) throw new JourneyHalt(danger);
    return world;
  }
  // Stay within striking range of the pair. Never pathfind towards a mob,
  // attack a player, or strike through the intervening wall of another cave.
  function threats(world: WorldSnapshot) {
    const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    return world.nearbyHostiles
      .map((mob) => ({
        ...mob,
        bot: distance(mob.position, world.botPosition),
        owner: distance(mob.position, world.ownerPosition!),
      }))
      .filter(
        (mob) => Math.min(mob.bot, mob.owner) <= 8 && mc.visibleHostile?.(mob.entityId) !== false,
      )
      .sort((a, b) => a.owner - b.owner || a.bot - b.bot);
  }
  function guardTarget(world: WorldSnapshot) {
    const alerts = threats(world);
    if (!alerts.length) return;
    const target = alerts[0]!;
    const mob = target.kind.replace(/^minecraft:/u, "");
    if (mob === "creeper")
      throw new JourneyHalt("附近有苦力怕！快拉开距离，我不靠近引爆它，先暂停带路。");
    if (
      world.health <= 8 ||
      alerts.length > 1 ||
      !/^(?:zombie|husk|zombie_villager|drowned|skeleton|stray|bogged|spider|cave_spider|silverfish)$/u.test(
        mob,
      )
    )
      throw new JourneyHalt("附近有危险，我先停下。请退到安全处，别靠近怪物。");
    return target;
  }
  async function observe() {
    let world = await snapshot();
    if (!cave) {
      if (survivalPriority(world) === "nearby_threat") throw new JourneyHalt(danger);
      return world;
    }
    if (!hand || horizontal(world.botPosition, world.ownerPosition!) > 5)
      throw new JourneyHalt(changed);
    const target = guardTarget(world);
    if (!target) return world;
    const pause = hand && !pausedForWork ? hand : undefined;
    if (pause && !(await (pause.guard ? pause.guard() : pause.pause())))
      throw new JourneyHalt(danger);
    await options.notify("有怪物靠近，先停一下。我会在你身边防守。");
    trace("guard");
    for (let tick = 0; tick < 42; tick++) {
      world = await snapshot();
      const nearby = threats(world);
      if (!nearby.length) break;
      const focus = nearby[0]!;
      if (
        nearby.length !== 1 ||
        focus.entityId !== target.entityId ||
        focus.kind !== target.kind ||
        world.health <= 8
      )
        throw new JourneyHalt(danger);
      if (focus.bot <= 2.95) {
        await act({ kind: "attack_hostile", entityId: target.entityId });
        // The server retains the dead entity during its death animation.
        // Keep the guard active through the hurt cooldown, then recheck
        // proximity and the latest snapshot before restoring steering.
        for (let wait = 0; wait < 14; wait++) {
          await delay(100, undefined, { signal });
          world = await snapshot();
          if (world.health <= 8 || threats(world).some((m) => m.entityId !== target.entityId))
            throw new JourneyHalt(danger);
          if (wait >= 5 && !world.nearbyHostiles.some((m) => m.entityId === target.entityId)) break;
        }
        break;
      }
      await delay(100, undefined, { signal });
    }
    if (threats(world).length || world.health <= 8)
      throw new JourneyHalt("怪物还在附近，先找掩护。我不会离开你去追它。");
    if (pause && !(await pause.resume())) throw new JourneyHalt(changed);
    trace("guard_clear");
    await options.notify("眼前的危险解除了，我们继续。");
    return world;
  }
  async function search(names: string[], maxDistance: number) {
    charge("find_blocks");
    const result = await mc.findBlocks({ names, maxDistance, maxResults: 32 });
    check();
    return result;
  }
  function landing(p: Vec3) {
    const cell = { x: Math.floor(p.x), y: Math.round(p.y), z: Math.floor(p.z) };
    const expected = cell.y - (read(up(cell, -1))?.name === "dirt_path" ? 1 / 16 : 0);
    if (Math.abs(p.y - expected) <= 0.01 && dryStand(read, cell)) return cell;
  }
  // At a narrow turn the two players collide. The owner's centre can be
  // slightly over the lip while their feet still overlap the same dry stair
  // as the guide. Allow that only for an intermediate rise, never for arrival.
  function sharingStep(owner: Vec3, step: Vec3) {
    if (Math.abs(owner.y - step.y) > 0.01 || !dryStand(read, step)) return false;
    const feet = { x: Math.floor(owner.x), y: step.y, z: Math.floor(owner.z) };
    const dx = Math.abs(owner.x - step.x - 0.5);
    const dz = Math.abs(owner.z - step.z - 0.5);
    return (
      Math.max(dx, dz) <= 0.75 &&
      Math.min(dx, dz) <= 0.5 &&
      !!read(feet)?.clear &&
      !!read(up(feet))?.clear &&
      !!read(up(feet, -1))?.clear
    );
  }
  async function together(final = false, rise?: Vec3) {
    let stable = 0;
    let last: Vec3 | undefined;
    for (let i = 0; i < 70; i++) {
      check();
      const pair = mc.followPositions?.(ownerUsername);
      if (!pair || horizontal(pair.bot, pair.owner) > 9) throw new JourneyHalt(changed);
      const dy = Math.abs(pair.owner.y - pair.bot.y);
      const gap = horizontal(pair.bot, pair.owner);
      if (!final && gap <= 2.25 && dy <= 1.15) return pair;
      if (final) {
        const grounded =
          dy <= 0.1 &&
          Math.hypot(gap, dy) <= 1.85 &&
          (landing(pair.owner) || (rise && sharingStep(pair.owner, rise))) &&
          landing(pair.bot);
        stable = grounded && last && horizontal(pair.owner, last) < 0.12 ? stable + 1 : 0;
        if (stable >= 3) return pair;
        last = pair.owner;
      }
      await delay(90, undefined, { signal });
    }
    throw new JourneyHalt("你还没跟上这段路，我已停下并松手。");
  }
  // The leader can reach daylight a few ticks before the owner lands on
  // the final stair. Give the follower time to settle before choosing a new
  // step, especially on a landing with no other unvisited safe neighbors.
  async function ownerAtExit() {
    for (let tick = 0; tick < 16; tick++) {
      check();
      const pair = mc.followPositions?.(ownerUsername);
      if (!pair || horizontal(pair.bot, pair.owner) > 9) throw new JourneyHalt(changed);
      const feet = landing(pair.owner);
      if (feet && Math.abs(pair.owner.y - pair.bot.y) <= 0.1 && isCaveSurface(read, feet))
        return true;
      await delay(70, undefined, { signal });
    }
    return false;
  }
  async function settledAtExit() {
    if (!hand || !(await hand.pause())) throw new JourneyHalt(changed);
    // At the lip of a cave, even a tenth of a block of remaining velocity
    // can carry the owner back under the roof after the guide stops.
    let last: { owner: Vec3; bot: Vec3 } | undefined;
    let stable = 0;
    for (let tick = 0; tick < 11; tick++) {
      await delay(80, undefined, { signal });
      check();
      const pair = mc.followPositions?.(ownerUsername);
      if (!pair || horizontal(pair.bot, pair.owner) > 3) throw new JourneyHalt(changed);
      const a = landing(pair.owner),
        b = landing(pair.bot);
      if (
        a &&
        b &&
        a.y === b.y &&
        isCaveSurface(read, a) &&
        isCaveSurface(read, b) &&
        horizontal(pair.bot, pair.owner) <= 1.85 &&
        last &&
        horizontal(last.owner, pair.owner) < 0.025 &&
        horizontal(last.bot, pair.bot) < 0.025
      ) {
        if (++stable >= 4) return true;
      } else stable = 0;
      last = pair;
    }
    trace("exit_drift");
    if (!(await hand.resume())) throw new JourneyHalt(changed);
    return false;
  }
  async function act(action: Extract<GameAction, { kind: Kind }>, corridor?: Vec3[]) {
    check();
    const block = action.kind === "dig_block" || action.kind === "place_block";
    const guard = action.kind === "attack_hostile";
    const world = guard ? await snapshot() : await observe();
    if (
      guard &&
      (!cave ||
        world.health <= 8 ||
        !threats(world).some((mob) => mob.entityId === action.entityId && mob.bot <= 2.95))
    )
      throw new JourneyHalt(danger);
    const safety = await ctx.safetyContextProvider();
    check();
    const feet = walkingCell(mc, world.botPosition);
    if (corridor && (!sameCell(feet, corridor[0]!) || !corridor.every((p) => dryStand(read, p)))) {
      // A defensive strike may have just finished inside observe(). No
      // movement has been charged or dispatched. Discard this stale leg.
      if (cave && landing(world.botPosition)) {
        trace("leg_invalidated");
        return "recheck" as const;
      }
      throw new JourneyHalt(changed);
    }
    let valid = () => live();
    if (block) {
      const p = action.position;
      const dig = action.kind === "dig_block";
      const target = await mc.inspectBlock(p);
      check();
      if (
        !target ||
        !sameCell(target.position, p) ||
        horizontal(feet, p) > 1.5 ||
        Math.abs(feet.y - p.y) > 2
      ) {
        trace("work_reach");
        throw new JourneyHalt("开路的目标不在触及范围，我先停下。");
      }
      const clearOfPeople = () => {
        const pair = mc.followPositions?.(ownerUsername);
        if (!pair) return false;
        const players = [
          pair.owner,
          pair.bot,
          ...(world.nearbyEntities ?? []).filter((e) => e.kind === "player").map((e) => e.position),
        ];
        if (dig && (target.name !== action.blockName || !read(p)?.ground)) return false;
        return players.every((q) => clearOfWork(p, q, dig));
      };
      const veto = () => {
        if (!live()) return "work_cancelled";
        if (!clearOfPeople()) return "work_occupied";
        if (!safeWork(read, p, dig ? "dig" : "place")) return "work_hazard";
        if (dig && read(p)?.name !== action.blockName) return "work_changed";
        if (dig && !mc.canSeeTarget?.(p)) return "work_hidden";
        if (!dig && !stock(world).includes(action.blockName)) return "work_material";
      };
      valid = () => !veto();
      const reason = veto();
      if (reason) {
        trace(reason);
        throw new JourneyHalt(
          reason === "work_occupied"
            ? "有人挡在开路位置，我先停下，等让开再走。"
            : reason === "work_hidden"
              ? "看不清要挖的方块，我先停下。"
              : reason === "work_hazard"
                ? "开路位置附近有危险或方块不明，我已松手。"
                : changed,
        );
      }
      const trusted = [
        target,
        ...adjacent(p).flatMap((position) => {
          const cell = read(position);
          return cell?.ground ? [{ position, name: cell.name }] : [];
        }),
      ];
      const plan = validateBlockPlan({
        actions: [action],
        allowedActions: [action.kind],
        allowedDigMaterials: dig ? [action.blockName] : [],
        allowedPlaceMaterials: fill,
        trustedBlocks: trusted,
        snapshot: world,
        safetyContext: safety,
        authorization: { center: p, maxHorizontalDistance: 0, minY: p.y, maxY: p.y },
        maxBlockChanges: 1,
      });
      if (!plan.ok)
        throw new JourneyHalt(
          plan.reason.includes("spawn")
            ? "这段路在出生保护区内或出生点未知，我不会在这里施工。"
            : danger,
        );
    }
    const travel = corridor ? pathCharge(corridor) : 0;
    const estimatedTravelDistance = budget.unconfirmedTravel() + travel;
    charge(action.kind, travel);
    if (!valid()) throw new JourneyHalt(changed);
    moving = true;
    try {
      const result = await executor.execute(
        action,
        {
          ...safety,
          taskLease,
          worldGeneration: ctx.worldGeneration,
          prepaidActionCosts: { toolCalls: 1, blockChanges: block ? 1 : 0 },
          estimatedBreakCount: budget.snapshot().attemptedDigCount,
          estimatedPlaceCount: budget.snapshot().attemptedPlaceCount,
          estimatedTravelDistance,
          reservedHorizontalTravel: travel,
        },
        {
          isLive: () => moving && live(),
          ...(guard ? { guardInPlace: true } : {}),
          ...(block ? { roadStillSafe: valid } : {}),
          ...(corridor ? { corridor } : {}),
        },
      );
      check();
      if (result.status !== "completed") {
        trace("action_" + result.status);
        if (guard) throw new JourneyHalt("我没能确认怪物已被击退。先退到安全处，我会停止带路。");
        throw new JourneyHalt(
          result.status === "confirmation_required"
            ? limit
            : action.kind === "move_to"
              ? outOfRange
              : "这一步施工没有成功，我已停下，不会重复破坏方块。",
        );
      }
    } finally {
      moving = false;
    }
  }
  async function build(work: RoadWork, from: Vec3) {
    if (!hand || mode === "high" || !(await hand.pause())) throw new JourneyHalt(changed);
    pausedForWork = true;
    trace("construction_pause");
    await refresh();
    check();
    if ((mode as Travel) === "high") throw new JourneyHalt(changed);
    let inventory = stock(await observe());
    const targets = work.dig.slice();
    if (work.place && !inventory.some((n) => fill.includes(n))) {
      const material = around(from)
        .map((p) => up(p))
        .find(
          (p) =>
            safeWork(read, p, "dig") && mc.canSeeTarget?.(p) && read(p)?.name !== "grass_block",
        );
      if (!material)
        throw new JourneyHalt(
          "背包里没有铺路材料，附近也没找到可安全开采的石土。给我一些圆石或泥土再出发吧。",
        );
      targets.push({ position: material, blockName: read(material)!.name });
    }
    const counts = budget.snapshot();
    if (
      counts.attemptedDigCount + targets.length > defaultSafetyLimits.breakConfirmationThreshold ||
      counts.attemptedPlaceCount + Number(!!work.place) >
        defaultSafetyLimits.placeConfirmationThreshold
    )
      throw new JourneyHalt("这段路的施工量已达到安全上限，我先松手。请确认周围安全后再叫我带路。");
    const approved = mode === "standard";
    if (targets.length && approved) {
      const answer = await options.ask(signal, targets);
      check();
      if (answer !== "allowed")
        throw new JourneyHalt(
          answer === "denied"
            ? "好，已取消修路，已松手。"
            : answer === "timeout"
              ? "45 秒没有收到修路确认，已松手。"
              : "没有核实修路标记，已松手。",
        );
    }
    for (const target of targets) {
      await refresh();
      if ((mode as Travel) === "high" || (mode === "standard" && !approved))
        throw new JourneyHalt(changed);
      if (!["dirt", "coarse_dirt", "grass_block"].includes(target.blockName)) {
        const itemName = choosePickaxe(inventory, mc.currentMainHand?.());
        if (!itemName) throw new JourneyHalt("需要一把镐才能打通石壁，我先停在这里。");
        if (mc.currentMainHand?.() !== itemName)
          await act({ kind: "equip_item", itemName, destination: "hand" });
        if (mc.currentMainHand && mc.currentMainHand() !== itemName)
          throw new JourneyHalt("没能换到镐，我没有继续挖。");
      }
      await refresh();
      if ((mode as Travel) === "high" || (mode === "standard" && !approved))
        throw new JourneyHalt(changed);
      await act({ kind: "dig_block", ...target });
      if (!read(target.position)?.clear) throw new JourneyHalt(changed);
      inventory = stock(await observe());
    }
    if (work.place) {
      for (let i = 0; i < 14 && !inventory.some((n) => fill.includes(n)); i++) {
        await delay(140, undefined, { signal });
        inventory = stock(await observe());
      }
      const blockName = fill.find((n) => inventory.includes(n));
      if (!blockName) throw new JourneyHalt("没能收到铺路材料，请给我一些圆石或泥土。");
      await refresh();
      if ((mode as Travel) === "high") throw new JourneyHalt(changed);
      await act({ kind: "place_block", position: work.place, blockName });
      if (read(work.place)?.name !== blockName) throw new JourneyHalt(changed);
    }
    if (!dryStand(read, work.to) || !(await hand.resume())) throw new JourneyHalt(changed);
    pausedForWork = false;
    trace("construction_complete", targets.length + Number(!!work.place));
  }
  try {
    charge("get_state");
    const world = await snapshot();
    const from = walkingCell(mc, world.botPosition);
    if (
      horizontal(world.botPosition, world.ownerPosition!) > 5 ||
      Math.abs(world.botPosition.y - world.ownerPosition!.y) > 2
    )
      return stopped("先靠近我一些，等我们站稳再牵手出发吧。");
    if (
      request.kind === "surface" &&
      isCaveSurface(read, from) &&
      isCaveSurface(read, walkingCell(mc, world.ownerPosition!))
    )
      return { status: "completed" as const, reply: "我们已经在地表了，不用再往上走啦。" };
    if (cave) guardTarget(world);
    if (!cave && survivalPriority(world) === "nearby_threat") throw new JourneyHalt(danger);
    if (request.kind === "village") {
      charge("find_blocks");
      trace("locate");
    }
    const goal = await destination(
      request,
      from,
      read,
      mc,
      signal,
      search,
      check,
      world.botYaw ?? 0,
    );
    let full: CaveEscapePlan | undefined;
    let index = 0;
    let nextRequest: string | undefined;
    let retries = 0;
    const started = performance.now();
    async function planExit(from: Vec3, world: WorldSnapshot) {
      if (!cave) return;
      const strategy = mode === "high" ? "none" : (policy ?? "fewest");
      const label = { fewest: "最少破坏", fastest: "预计最快", none: "零破坏" }[strategy];
      const tool = choosePickaxe(stock(world), mc.currentMainHand?.());
      const b = tasks.budgetSnapshot();
      const equip = !!tool && mc.currentMainHand?.() !== tool;
      const { spawn } = await ctx.safetyContextProvider();
      check();
      trace(retries ? "replanning" : "planning");
      const limits: CaveEscapeOptions = {
        strategy,
        signal,
        ...(tool ? { pickaxe: tool } : {}),
        canDig: (p: Vec3) =>
          !!spawn && horizontal(p, spawn) > defaultSafetyLimits.spawnProtectionRadius,
        maxDig: tool
          ? Math.min(
              defaultSafetyLimits.breakConfirmationThreshold - budget.snapshot().attemptedDigCount,
              b.limits.maxBlockChanges - b.blockChanges,
            )
          : 0,
        maxSteps: b.limits.maxHorizontalTravel - b.horizontalTravel,
        maxCalls: b.limits.maxToolCalls - b.toolCalls,
        equipBeforeDig: equip,
        maxDurationMs: b.limits.maxDurationMs - (performance.now() - started),
      };
      let route = await planCaveEscape(read, from, limits);
      check();
      if (!route.ok && route.reason === "budget" && (limits.maxCalls ?? 0) >= 8) {
        trace("planning_segments");
        const candidate = await planSegmentedCaveEscape(read, from, {
          ...limits,
          maxDurationMs: b.limits.maxDurationMs - (performance.now() - started),
        });
        check();
        if (candidate.ok && candidate.splitAt !== undefined) route = candidate;
      }
      if (route.ok) {
        full = route;
        nextRequest = undefined;
        index = 0;
        trace("plan_steps", full.steps);
        trace("plan_digs", full.digCount);
        trace("plan_seconds", Math.ceil(full.estimatedMs / 1000));
        await options.notify(
          (retries ? "前面的路变了，已重新算路。" : "") +
            (route.bounded ? "搜索已到上限，我从已核实的路线中选了一条。" : "") +
            label +
            "路线，预计走 " +
            full.steps +
            " 格，挖 " +
            full.digCount +
            " 格，约 " +
            Math.ceil(full.estimatedMs / 1000) +
            " 秒。等你确认和处理怪物的时间另算。" +
            (route.splitAt
              ? "全程分两段，先走 " + route.splitAt + " 格，到平地后等你再叫我。"
              : ""),
        );
        if (route.splitAt) {
          // Only the first leg is authorized. Never inspect or dispatch
          // second-leg actions under the current task lease.
          trace("segment_steps", route.splitAt);
          nextRequest =
            { fewest: "最少破坏", fastest: "最快", none: "不破坏方块" }[strategy] + "带我出矿洞";
          full = {
            ...route,
            steps: route.splitAt,
            path: route.path.slice(0, route.splitAt + 1),
            cuts: route.cuts.slice(0, route.splitAt + 1),
          };
        }
      } else {
        trace("plan_" + route.reason);
        if (route.reason === "budget")
          return stopped(
            "在本次允许的操作次数、路程和施工量内，没找到能让我们一起走上地面的完整路线。",
          );
        if (route.reason === "search_limit")
          return stopped("这段洞穴太复杂，搜索达到上限，暂时没能算出完整安全路线。");
        if (route.reason === "start") return stopped("脚下的方块还没确认，请先站稳。");
        return stopped(
          (route.digRadius
            ? "在已加载地形中，步行搜索到 " +
              route.walkRadius +
              " 格，施工搜索到 " +
              route.digRadius +
              " 格，"
            : "在已加载的 " + route.walkRadius + " 格范围内") +
            "没找到双人可走的" +
            label +
            "出口。" +
            (strategy === "none"
              ? "我不会破坏方块。"
              : !tool
                ? "我还需要一把镐。"
                : "我先停在这里。"),
        );
      }
    }
    const failure = await planExit(from, world);
    if (failure) return failure;
    if (goal.landmark) {
      const decision = await options.ask(
        signal,
        [],
        "我在大约 " +
          Math.round(horizontal(from, goal.target)) +
          " 格外找到了" +
          goal.label +
          "的落脚点。牵手过去吗？回复“走吧”或“取消”。",
      );
      if (decision !== "allowed") return stopped("好，这次先不出发。");
    }
    check();
    const result = await mc.connectJourney(signal);
    if (result.status !== "ready")
      return stopped(
        result.status === "unsupported"
          ? unsupported
          : result.status === "busy"
            ? "游戏里已有操作正在进行，等结束后再牵手吧。"
            : "没能牵住手。请和我站在同一层平地，关闭菜单并松开移动键。离得远可以先说“传送到我身边”。",
      );
    hand = result.session;
    signal = AbortSignal.any([signal, hand.signal]);
    hand.signal.addEventListener("abort", interrupt, { once: true });
    check();
    trace("ready");
    await options.notify(
      "牵好啦，我带你去" + goal.label + "。可以转头、打开聊天或背包。按移动键或说“松手”就停。",
    );
    function blocked(p: Vec3) {
      if (!full || (index >= full.steps && !nextRequest)) return;
      if (!sameCell(full.path[index]!, p)) return "position_shifted";
      for (let i = index + 1; i <= Math.min(full.steps, index + 4); i++) {
        const next = full.path[i]!;
        if (!read(up(next, -1))?.ground) return "support_changed";
        const cuts = full.cuts[i]!;
        for (const t of cuts) {
          const cell = read(t.position);
          if (cell?.clear) continue;
          if (mode === "high" || cell?.name !== t.blockName || !safeWork(read, t.position, "dig"))
            return "work_changed";
        }
        const prev = full.path[i - 1]!;
        const rise = next.y - prev.y;
        const space = [next, up(next)];
        if (rise !== 0) space.push(up(rise > 0 ? prev : next, 2));
        if (space.some((q) => !read(q)?.clear && !cuts.some((t) => sameCell(t.position, q))))
          return "passage_changed";
        if (cuts.length) break;
      }
    }
    function nextLeg(p: Vec3) {
      if (!full) {
        if (cave) throw new JourneyHalt(outOfRange);
        return planJourney(read, p, goal.target, mode, new Set(visits.keys()));
      }
      if (index === full.steps) {
        if (!isCaveSurface(read, p))
          throw new JourneyHalt("这里只能看见天光，还没走出矿洞。我先在安全处停下。");
        // Prefer another open tile beyond a roof edge over stepping back
        // into the tunnel or stopping with the owner still underneath it.
        const safer = around(p)
          .flatMap((n) => [n, up(n), up(n, -1)])
          .filter(
            (q) =>
              (visits.get(trailKey(q)) ?? 0) < 2 &&
              (q.y === p.y || read(up(q.y > p.y ? p : q, 2))?.clear) &&
              isCaveSurface(read, q),
          )
          .map((q) => ({
            q,
            room:
              around(q).filter((n) => openSurface(read, n)).length -
              Number(visits.has(trailKey(q))) * 12 -
              Number(q.y !== p.y) * 5,
          }))
          .sort((a, b) => b.room - a.room)[0];
        if (safer) return { path: [p, safer.q], work: undefined };
        return;
      }
      if (!sameCell(full.path[index]!, p)) throw new JourneyHalt(changed);
      const path = [p];
      for (let i = index + 1; i <= full.steps && i <= index + 4; i++) {
        const to = full.path[i]!;
        const dig = full.cuts[i]!.filter((t) => !read(t.position)?.clear);
        if (dig.length) {
          if (i === index + 1) return { path, work: { to, dig } as RoadWork };
          break;
        }
        if (!dryStand(read, to)) {
          if (path.length > 1) break;
          throw new JourneyHalt(changed);
        }
        path.push(to);
      }
      return { path, work: undefined };
    }
    const visits = new Map<string, number>();
    let lastWork = false;
    let bridgeStep = false;
    while (live()) {
      await together();
      const now = await observe();
      const p = walkingCell(mc, now.botPosition);
      if (full && nextRequest && index === full.steps && sameCell(p, full.path[index]!)) {
        await together(true);
        check();
        trace("segment_end", index);
        return {
          segmentCompleted: true as const,
          ...stopped(
            "第一段走完了，还没出洞。我先在这里松手。想继续就说“" +
              nextRequest +
              "”，我会重新确认后面的路。",
          ),
        };
      }
      if (
        (!full || index === full.steps) &&
        (await arrived(goal, p, read, search, mc)) &&
        (!goal.target.surfaceOnly || (await ownerAtExit()))
      ) {
        const pair = await together(true);
        check();
        const ownerFeet = landing(pair.owner);
        const botFeet = landing(pair.bot);
        if (!ownerFeet || !botFeet || !sameCell(p, botFeet)) {
          trace("landing_changed");
          throw new JourneyHalt(changed);
        }
        if (
          goal.target.y !== undefined ||
          (goal.target.surfaceOnly
            ? openSurface(read, ownerFeet) && (await settledAtExit())
            : surface(read, ownerFeet))
        ) {
          trace("arrived");
          return {
            status: "completed" as const,
            reply: "已经一起走到" + goal.label + "，我松手啦。",
          };
        }
      }
      await refresh();
      const reason = blocked(p);
      if (reason) {
        trace(reason, index);
        if (++retries > 3 || !landing(now.botPosition) || !(await hand.pause()))
          throw new JourneyHalt("脚下或前方的路不稳定，先停下来，等周围安全后再出发。");
        const failed = await planExit(p, now);
        if (failed) return failed;
        if (!(await hand.resume())) throw new JourneyHalt(changed);
        visits.clear();
        lastWork = false;
        bridgeStep = false;
        continue;
      }
      const k = trailKey(p);
      if (!lastWork) visits.set(k, (visits.get(k) ?? 0) + 1);
      if ((visits.get(k) ?? 0) > 2) throw new JourneyHalt(outOfRange);
      const plan = nextLeg(p);
      check();
      if (!plan)
        throw new JourneyHalt(
          mode === "high" ? "没有找到能一起通过的现成道路。高安全等级不会挖墙或搭路。" : outOfRange,
        );
      if (plan.path.length > 1) {
        // Give the owner time to fall into single file before crossing a new bridge.
        // Pathfinder can turn too early if it aims for a jump across the next
        // corner during a descent. Finish each slope and turn on its own feet.
        const corridor = plan.path.slice(0, 2);
        const first = corridor[1]!;
        if (!bridgeStep && first.y === p.y) {
          for (const next of plan.path.slice(2, 5)) {
            const last = corridor.at(-1)!;
            if (
              next.y !== p.y ||
              next.x - last.x !== first.x - p.x ||
              next.z - last.z !== first.z - p.z
            )
              break;
            corridor.push(next);
          }
        }
        const position = corridor.at(-1)!;
        const distance = pathCharge(corridor);
        if (
          budget.unconfirmedTravel() + distance >
          defaultSafetyLimits.travelConfirmationDistance
        ) {
          if (!(await hand.pause())) throw new JourneyHalt(changed);
          const decision = await options.ask(
            signal,
            [],
            "已经走了 " +
              Math.round(tasks.budgetSnapshot().horizontalTravel) +
              " 格。还要继续带路吗？回复“继续带路”或“取消”。",
          );
          check();
          if (decision !== "allowed") throw new JourneyHalt("好，我先在这里松手。");
          // Acknowledge only the completed segment. Total distance and time stay charged.
          if (!tasks.reserveAdditionalTravel(taskLease, 0).ok || !(await hand.resume()))
            throw new JourneyHalt(changed);
        }
        trace("walk", corridor.length - 1);
        if ((await act({ kind: "move_to", position }, corridor)) === "recheck") continue;
        let grounded = false;
        for (let i = 0; i < 20; i++) {
          check();
          const here = landing(
            mc.followPositions?.(ownerUsername)?.bot ?? (await observe()).botPosition,
          );
          if (here && sameCell(here, position)) {
            grounded = true;
            break;
          }
          await delay(55, undefined, { signal });
        }
        if (!grounded) throw new JourneyHalt(outOfRange);
        if (full && index < full.steps) index += corridor.length - 1;
        // Let the client observe each landing before the next jump. On
        // back-to-back rises an interpolated guide can otherwise skip an
        // entire stair, leaving the follower two blocks below the trail.
        if (first.y !== p.y || bridgeStep)
          await together(true, first.y > p.y && !bridgeStep ? position : undefined);
        bridgeStep = false;
        lastWork = false;
      } else if (plan.work && !lastWork) {
        await build(plan.work, p);
        bridgeStep = !!plan.work.place;
        lastWork = true;
      } else throw new JourneyHalt(outOfRange);
    }
    return stopped(changed);
  } catch (error) {
    trace("stopped");
    if (hand?.signal.aborted) {
      const reason: unknown = hand.signal.reason;
      if (reason === "unsafe") return stopped(danger);
      if (reason === "timeout") return stopped("已松手，牵手连接超时了。靠近我再叫我带路吧。");
      if (reason === "lost") return stopped("已松手，牵手连接中断了。请确认我们还在同一个世界。");
      if (reason === "cancelled") return stopped("已松手，这次带路已取消。想继续时再叫我就好。");
      return stopped("已松手，这次带路结束了。");
    }
    return stopped(
      error instanceof JourneyHalt ? error.message : "没能核实这段路或游戏连接，已停止带路。",
    );
  } finally {
    hand?.signal.removeEventListener("abort", interrupt);
    hand?.release();
    off();
    if (budget.checkLease(lease).ok) budget.end();
  }
}
