import { setTimeout as delay } from "node:timers/promises";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { RETREAT_RADIUS, survivalPriority } from "../autonomy/survival.js";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import type { InspectedBlock } from "../minecraft/minecraftPort.js";
import {
  horizontal,
  pathCharge,
  sameCell,
  splitPath,
  walkingCell,
} from "../resources/explorationRoute.js";
import type { ScoutContext } from "./resourceExploration.js";
import type { CutTarget, CutDecision } from "./loggingConsent.js";
import { planJourney } from "./journeyRoute.js";
import type { HouseWoodTools } from "./houseWoodTools.js";
import { nightWatch, trailThreats, type TimberTrail } from "./timberTrail.js";

export const loggingActions = [
  "get_state",
  "find_blocks",
  "inspect_block",
  "move_to",
  "dig_block",
] as const;
type Kind = (typeof loggingActions)[number] | "equip_item";
const woods = new Map([
  ["橡", "oak"],
  ["云杉", "spruce"],
  ["白桦", "birch"],
  ["丛林", "jungle"],
  ["金合欢", "acacia"],
  ["深色橡", "dark_oak"],
  ["樱花", "cherry"],
  ["苍白橡", "pale_oak"],
]);

// Consent is resolved by the owner dialogue controller. This entry point
// accepts only the original single-tree command, never an isolated "yes".
function request(text: string) {
  if (text.length > 64 || /[\p{Cc}\u2028\u2029]/u.test(text)) return;
  const line = text
    .trim()
    .replace(/ /gu, "")
    .replace(/^(?:白百合|WhiteLily)[,，]?/iu, "")
    .replace(/^(?:那就?|请你?|你)?(?:现在|先)?(?:帮我|给我)?(?:去)?/u, "")
    .replace(/(?:吧|呗|呀|啊)?[。!！]*$/u, "");
  if (/^(?:去)?砍(?:一?点|一些|些)?(?:木头|原木|木材)$/u.test(line)) return { byOwner: false };
  const target =
    /^把(.+?)砍(?:掉|下|倒)?了?$/u.exec(line)?.[1] ?? /^砍(?:掉|下|倒)?了?(.+)$/u.exec(line)?.[1];
  if (!target) return;
  const subject = target.replace(/^一棵(?=[我你](?:旁边|身旁|身边|边上|附近))/u, "");
  const match =
    /^(?:(我|你)?(?:旁边|身旁|身边|边上|附近)的?)?(?:这|那)?(?:一?棵)?(?:大|小)?(橡|深色橡|苍白橡|云杉|白桦|樱花|金合欢|丛林)?树$/u.exec(
      subject,
    );
  if (!match) return;
  return {
    byOwner: match[1] === "我",
    wood: match[2] ? woods.get(match[2]) : undefined,
  };
}
export function continuousLogging(text: string) {
  return (
    text.length <= 64 &&
    !/[\p{Cc}\u2028\u2029]/u.test(text) &&
    /^(?:(?:白百合|WhiteLily)[，, ]?)?(?:请你?|你)?(?:帮我)?(?:持续|连续|一直|不停地?)(?:砍树|砍木头|伐木)(?:吧|呀|呗)?[。!！]*$/iu.test(
      text.trim(),
    )
  );
}
export function requestsLogging(text: string): boolean {
  return continuousLogging(text) || !!request(text);
}

const soil = new Set([
  "grass_block",
  "dirt",
  "coarse_dirt",
  "podzol",
  "rooted_dirt",
  "moss_block",
  "mycelium",
]);
const air = new Set(["air", "cave_air", "void_air"]);
const cover = new Set([
  "short_grass",
  "tall_grass",
  "fern",
  "large_fern",
  "dead_bush",
  "leaf_litter",
]);
const center = (p: Vec3) => ({ ...p, x: p.x + 0.5, z: p.z + 0.5 });
const up = (p: Vec3, n: number) => ({ ...p, y: p.y + n });
const sides = (p: Vec3, gap = 1) => [
  { ...p, x: p.x + gap },
  { ...p, x: p.x - gap },
  { ...p, z: p.z + gap },
  { ...p, z: p.z - gap },
];
const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const nearOwner = (root: Vec3, owner: Vec3 | undefined) =>
  !!owner && horizontal(center(root), owner) <= 5 && Math.abs(owner.y - root.y) <= 2;
// Keep the exact dry cells already approved by the probe. The pathfinder
// carries horizontal speed down a ledge, so changing direction in the same
// action can overshoot a corner. Isolate each vertical edge and sharp turn.
export function timberLegs(path: readonly Vec3[]) {
  return splitPath(path).flatMap((leg) => {
    const parts: Vec3[][] = [];
    let first = 0;
    for (let i = 1; i + 1 < leg.length; i++) {
      const a = leg[i - 1]!,
        b = leg[i]!,
        c = leg[i + 1]!;
      const dot = (b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z);
      if (a.y === b.y && b.y === c.y && dot > 0) continue;
      parts.push(leg.slice(first, i + 1));
      first = i;
    }
    parts.push(leg.slice(first));
    return parts;
  });
}
// Only the 3x3 footprint immediately under this stem. A diagonal landing
// requires two cardinal steps, never a jump across a corner or a blind drop.
function pickupCorridors(root: Vec3, landing: Vec3) {
  const y = Math.round(landing.y);
  if (Math.abs(landing.y - y) > 0.05 || Math.abs(root.y - y) > 1) return [];
  const result: Vec3[][] = [];
  const overlaps = (p: Vec3) =>
    Math.abs(p.x + 0.5 - landing.x) <= 1.1 && Math.abs(p.z + 0.5 - landing.z) <= 1.1;
  for (const first of sides(root)) {
    const onSlope = { ...first, y };
    if (overlaps(onSlope)) result.push([root, onSlope]);
    for (const last of sides(onSlope)) {
      if (last.x === root.x || last.z === root.z || !overlaps(last)) continue;
      result.push([root, onSlope, last]);
      if (y !== root.y) result.push([root, first, last]);
    }
  }
  return result.sort(
    (a, b) =>
      a.length - b.length ||
      distance(center(a.at(-1)!), landing) - distance(center(b.at(-1)!), landing),
  );
}
function naturalLeaf(b: InspectedBlock, name: string, gap = 1) {
  return (
    b.name === name.replace(/_log$/u, "_leaves") &&
    b.properties.waterlogged !== true &&
    b.properties.waterlogged !== "true" &&
    (b.properties.persistent === false || b.properties.persistent === "false") &&
    (b.properties.distance === gap || b.properties.distance === String(gap))
  );
}
// A natural leaf's distance changes as soon as the last log is removed.
// Only recheck this way on cells directly observed beside the intact trunk.
function canopyLeaf(b: InspectedBlock, name: string) {
  const gap = Number(b.properties.distance);
  return (
    Number.isInteger(gap) &&
    gap >= 1 &&
    gap <= 7 &&
    (b.properties.waterlogged === false || b.properties.waterlogged === "false") &&
    naturalLeaf(b, name, gap)
  );
}
function columns(
  blocks: readonly InspectedBlock[],
  names: string[],
  anchor: Vec3,
  byOwner: boolean,
) {
  const logs = blocks.filter(
    (b) =>
      names.includes(b.name) &&
      b.properties.axis === "y" &&
      [b.position.x, b.position.y, b.position.z].every(Number.isSafeInteger),
  );
  const trees = [];
  for (const { name, position: root } of logs) {
    const contains = (y: number) =>
      logs.some((b) => b.name === name && sameCell(b.position, up(root, y)));
    if (contains(-1) || (byOwner ? !nearOwner(root, anchor) : distance(center(root), anchor) > 24))
      continue;
    let height = 1;
    while (contains(height)) ++height;
    if (height >= 3) trees.push({ root, name, height });
  }
  return trees.sort((a, b) => distance(center(a.root), anchor) - distance(center(b.root), anchor));
}
// A dense canopy can fill the SDK search page with fragments of large trees.
// Locate complete stems in the loaded surface band. These are only candidates:
// inspect every trunk and canopy again on arrival, before asking permission.
function* timberScan(
  read: (p: Vec3) => { name: string } | undefined,
  from: Vec3,
  site: Vec3,
  radius = 31,
  inner = -1,
  siteRadius = 32,
) {
  const trees: { root: Vec3; name: string; height: number }[] = [];
  let columns = 0;
  for (let x = Math.floor(from.x) - radius; x <= Math.floor(from.x) + radius; x++) {
    for (let z = Math.floor(from.z) - radius; z <= Math.floor(from.z) + radius; z++) {
      const range = horizontal(from, { x, z });
      if (range <= inner || range > radius || horizontal(site, { x, z }) >= siteRadius) continue;
      // An 80-block search can inspect more than 250,000 loaded blocks.
      // Break it into small slices so incoming packets can cancel the trip.
      if (++columns % 256 === 0) yield;
      for (let y = Math.floor(from.y) - 6; y <= Math.floor(from.y) + 6; y++) {
        const root = { x, y, z };
        if (read(root)?.name !== "oak_log" || !soil.has(read(up(root, -1))?.name ?? "")) continue;
        let height = 1;
        while (height <= 6 && read(up(root, height))?.name === "oak_log") height++;
        if (height >= 3 && height <= 6 && read(up(root, height))?.name === "oak_leaves")
          trees.push({ root, height, name: "oak_log" });
        break;
      }
    }
  }
  return trees.sort((a, b) => distance(center(a.root), from) - distance(center(b.root), from));
}
export function nearbyTimber(...args: Parameters<typeof timberScan>) {
  const scan = timberScan(...args);
  let batch = scan.next();
  while (!batch.done) batch = scan.next();
  return batch.value;
}
function stock(world: WorldSnapshot, name: string) {
  return world.inventorySummary.reduce(
    (n, item) =>
      item.name.replace(/^minecraft:/u, "") === name &&
      Number.isSafeInteger(item.count) &&
      item.count > 0
        ? n + item.count
        : n,
    0,
  );
}

class Stop extends Error {}
const insufficient = "这次的操作次数、方块或移动额度不够，我先停下了。";
const stale = "这次伐木任务已停止。";
const changed = "树干或周围情况变了，我先停下了。";
const stopped = (reply: string) => ({ status: "stopped" as const, reply });

/** A blocked work location, never permission to walk there or cut a tree. */
export type TimberHazard = {
  kind: "tree" | "route" | "felling";
  point: Vec3;
  radius: number;
};

/** One live, isolated trunk. Never build a platform or substitute a
 * different tree after the first attempted break. */
export async function runOwnerLogging(
  text: string,
  ctx: ScoutContext & {
    stillApproved?: () => Promise<boolean>;
    /** A gathering trip must remain in range of the approved building site. */
    timberSite?: Vec3 & { width: number; depth: number; radius: number };
    onTimberHazard?: (hazard: TimberHazard) => void;
    woodTools?: HouseWoodTools;
    trail?: TimberTrail;
    onTimberDrop?: (event: Record<string, unknown>) => void;
    timberGoal?: number;
    preferWorkshop?: boolean;
    preferTimberRoot?: (w: WorldSnapshot, roots: readonly Vec3[]) => Vec3 | undefined;
    onTimberApproach?: (trip: {
      from: Vec3;
      stop: Vec3;
      stand: Vec3;
      steps: number;
      legs: number;
      total: number;
    }) => void;
    notify?: (line: string) => Promise<void>;
  },
  confirm: (blocks: readonly CutTarget[]) => Promise<CutDecision>,
): Promise<{ status: "completed" | "stopped"; reply: string }> {
  if (continuousLogging(text)) {
    let trees = 0;
    while (
      ctx.isCurrent() &&
      !ctx.signal.aborted &&
      ctx.taskController.isLeaseLive(ctx.taskLease)
    ) {
      const tree = await runOwnerLogging("砍一棵树", ctx, confirm);
      if (tree.status !== "completed")
        return stopped((trees ? "已经砍完 " + trees + " 棵。" : "") + tree.reply);
      trees++;
      await ctx.notify?.(tree.reply + "我会继续找下一棵。说“停止砍树”就结束。");
    }
    return stopped(stale);
  }
  const command = request(text);
  const { minecraft: mc, taskController, taskLease, executor, budget } = ctx;
  const task = taskController.current();
  if (
    !command ||
    !task ||
    task.disclosure.resourceGoal ||
    task.disclosure.goalMode === "clear_plot" ||
    task.constraints?.walkDestination ||
    ctx.signal.aborted ||
    !ctx.isCurrent() ||
    !taskController.isLeaseLive(taskLease) ||
    budget.snapshot().active ||
    executor.isBusy() ||
    !loggingActions.every(
      (k) =>
        task.disclosure.expectedActions.includes(k) &&
        taskController.allowsTaskAction(taskLease, k),
    )
  )
    return stopped(stale);
  const kit = ctx.woodTools;
  if (
    kit &&
    (!ctx.timberSite ||
      !kit.ready ||
      !kit.isCurrent() ||
      !mc.woodenAxeUses ||
      !taskController.allowsTaskAction(taskLease, "equip_item"))
  )
    return stopped("伐木时无法核实主手和木斧授权。");
  const lease = budget.begin(taskLease, {
    allowedActions: kit ? [...loggingActions, "equip_item"] : loggingActions,
  });
  const cancelled = new AbortController();
  const dropWatches: ReturnType<NonNullable<typeof mc.watchLogDrop>>[] = [];
  const unsubscribe = budget.onInvalidated(() => cancelled.abort());
  const signal = AbortSignal.any([ctx.signal, cancelled.signal]);
  const live = () =>
    !signal.aborted &&
    (!kit || kit.isCurrent()) &&
    ctx.isCurrent() &&
    taskController.isLeaseLive(taskLease) &&
    budget.checkLease(lease).ok;
  const check = () => {
    if (!live()) throw new Stop(stale);
  };
  function enough(calls: number, blocks = 0, travel = 0) {
    const b = taskController.budgetSnapshot();
    return (
      b.toolCalls + calls <= b.limits.maxToolCalls &&
      b.blockChanges + blocks <= b.limits.maxBlockChanges &&
      b.horizontalTravel + travel <= b.limits.maxHorizontalTravel
    );
  }
  function charge(kind: Kind, travel = 0) {
    check();
    const blocks = kind === "dig_block" ? 1 : 0;
    if (
      !enough(1, blocks, travel) ||
      !taskController.allowsTaskAction(taskLease, kind) ||
      !budget.consume(kind, lease, {
        blockChanges: blocks,
        horizontalTravel: travel,
      }).ok
    )
      throw new Stop(insufficient);
    if (travel) budget.recordHorizontalTravel(travel);
  }
  let recordPickup: ((next: WorldSnapshot) => void) | undefined;
  let observedAt = 0;
  async function snapshot() {
    charge("get_state");
    const world = await mc.snapshot(ctx.ownerUsername);
    check();
    observedAt = performance.now();
    // A drop may arrive on the same tick that a hostile stops the job.
    // Record the observed inventory before raising the stop, without retrying.
    recordPickup?.(world);
    if (ctx.timberSite && !world.ownerPosition) throw new Stop("看不到主人，已暂停施工备料。");
    if (
      ctx.timberSite &&
      world.ownerPosition &&
      world.nearbyHostiles.some(
        ({ position }) =>
          Math.abs(position.y - world.ownerPosition!.y) <= 5 &&
          distance(position, world.ownerPosition!) <= RETREAT_RADIUS * 2,
      )
    )
      throw new Stop("你附近有敌对生物，我已暂停砍树。请先到安全处。");
    if (!(world.health > 0) || survivalPriority(world) === "nearby_threat")
      throw new Stop("附近有危险，我先停止砍树。");
    if (ctx.trail && ctx.timberSite && nightWatch(world) && trailThreats(world).length) {
      blockedAt(world, "felling", world.botPosition, 24);
      throw dangerStop("夜间 24 格内出现敌对生物，已停止采木，正在核实原路和遮挡。");
    }
    if (command?.byOwner && !world.ownerPosition)
      throw new Stop("我现在看不到你，没法确定你旁边是哪棵树。");
    return world;
  }
  async function refreshSearch(world: WorldSnapshot) {
    check();
    if (!ctx.timberSite || performance.now() - observedAt < 250) return world;
    // Charge fresh observations to this task. An old path cannot be reused
    // after knockback, a fall or an intervening move.
    const fresh = await snapshot();
    if (!sameCell(walkingCell(mc, world.botPosition), walkingCell(mc, fresh.botPosition)))
      throw new Stop("搜索期间我的位置发生了变化，已暂停备料。");
    return fresh;
  }
  async function inspect(p: Vec3) {
    charge("inspect_block");
    const block = await mc.inspectBlock(p);
    check();
    if (!block || !sameCell(block.position, p))
      throw new Stop("看不清树干周围的方块，我先停下了。");
    return block;
  }
  async function find(names: string[], range: number) {
    charge("find_blocks");
    const result = await mc.findBlocks({
      names,
      maxDistance: range,
      maxResults: 32,
    });
    check();
    return result;
  }
  async function approve(blocks: readonly CutTarget[]) {
    if (!blocks.length) return;
    check();
    const answer = await confirm(structuredClone(blocks));
    check();
    if (answer === "denied") throw new Stop("好，已取消，这一组我不会动。");
    if (answer === "timeout") throw new Stop("等了 45 秒还没有确认，已取消。");
    if (answer !== "allowed") throw new Stop("方块或预览状态变了，已取消。");
    // Re-check the whole group before touching the first block. If the
    // owner changes the tree there is no fallback to another candidate.
    if (blocks[0]?.blockName.endsWith("_log")) {
      const fresh = await find([blocks[0].blockName], 8);
      if (
        !blocks.every((t) =>
          fresh.blocks.some(
            (b) =>
              b.name === t.blockName &&
              b.properties.axis === "y" &&
              sameCell(t.position, b.position),
          ),
        )
      )
        throw new Stop(changed);
      return;
    }
    for (const { position, blockName } of blocks) {
      const b = await inspect(position);
      if (b.name !== blockName || (blockName.endsWith("_log") && b.properties.axis !== "y"))
        throw new Stop(changed);
    }
  }
  async function act(
    world: WorldSnapshot,
    action: Extract<GameAction, { kind: "dig_block" | "move_to" }>,
    corridor?: Vec3[],
    root: Vec3 = action.position,
    stranded?: () => boolean,
  ) {
    check();
    const safety = await ctx.safetyContextProvider();
    check();
    if (ctx.timberSite && !safety.owner) throw new Stop("无法核实主人的位置，已暂停备料。");
    const feet = safety.botPosition ?? world.botPosition;
    const travel = corridor ? pathCharge(corridor) : 0;
    if (corridor && !sameCell(walkingCell(mc, feet), corridor[0]!)) throw new Stop(changed);
    if (
      corridor &&
      stranded &&
      (!safety.owner || horizontal(safety.owner, root) < 4 || !stranded())
    )
      throw new Stop("掉落物或拾取位置发生了变化，已停止靠近。");
    if (action.kind === "dig_block") {
      if (ctx.stillApproved && !(await ctx.stillApproved()))
        throw new Stop("自动砍树已关闭，我已停下。");
      check();
      const p = action.position;
      const target = await inspect(p);
      const gap = horizontal(root, p);
      if (!safety.spawn || horizontal(root, safety.spawn) <= 16)
        throw new Stop("这里受出生点保护或出生点尚未确认，我先不砍。");
      if (
        target.name !== action.blockName ||
        (gap === 0
          ? target.properties.axis !== "y"
          : stranded
            ? gap !== 1 || !canopyLeaf(target, action.blockName) || !stranded()
            : !naturalLeaf(target, action.blockName, gap)) ||
        (command?.byOwner && !nearOwner(root, safety.owner)) ||
        distance(center(p), up(feet, 1.62)) > 4.5 ||
        !mc.canSeeTarget?.(p)
      )
        throw new Stop(changed);
      const plan = validateBlockPlan({
        actions: [action],
        allowedActions: ["dig_block"],
        allowedDigMaterials: [target.name],
        allowedPlaceMaterials: [],
        trustedBlocks: [target],
        snapshot: world,
        safetyContext: safety,
        authorization: {
          center: p,
          maxHorizontalDistance: 0,
          minY: p.y,
          maxY: p.y,
        },
        maxBlockChanges: 1,
      });
      if (!plan.ok)
        throw new Stop(
          plan.reason.includes("spawn")
            ? "这里受出生点保护或出生点尚未确认，我先不砍。"
            : "这棵树旁边有人或目标不安全，我先不砍。",
        );
      if (kit) {
        const tool = mc.woodenAxeUses?.();
        if (!tool || tool.remaining !== kit.remaining || tool.remaining <= 0)
          throw new Stop("木斧余量不足或与记录不符，已暂停。");
        if (!tool.held) {
          charge("equip_item");
          const equipped = await executor.execute(
            { kind: "equip_item", itemName: "wooden_axe", destination: "hand" },
            {
              ...safety,
              taskLease,
              worldGeneration: ctx.worldGeneration,
              prepaidActionCosts: { toolCalls: 1, blockChanges: 0 },
            },
            { isLive: live, timberInventory: true },
          );
          check();
          const worn = mc.woodenAxeUses?.();
          const nextUses = ((kit.remaining - 1) % 59) + 1;
          if (
            equipped.status !== "completed" ||
            !worn ||
            worn.remaining !== kit.remaining ||
            worn.held !== nextUses
          )
            throw new Stop("换回木斧后主手与剩余耐久不符，我已暂停采木。");
          if (unsafeCut(await snapshot(), root))
            throw dangerStop("更换木斧时附近出现危险，暂停采集。");
          if (
            (await inspect(p)).name !== target.name ||
            !mc.canSeeTarget?.(p) ||
            !(await ctx.stillApproved?.())
          )
            throw new Stop(changed);
        }
        if (mc.currentMainHand?.() !== "wooden_axe") throw new Stop("木斧离开主手，停止砍树。");
      }
    }
    const estimatedTravelDistance = budget.unconfirmedTravel() + travel;
    charge(action.kind, travel);
    const finish = corridor && ctx.trail?.watch(mc, corridor);
    const result = await executor
      .execute(
        action,
        {
          ...safety,
          taskLease,
          worldGeneration: ctx.worldGeneration,
          prepaidActionCosts: {
            toolCalls: 1,
            blockChanges: action.kind === "dig_block" ? 1 : 0,
          },
          estimatedBreakCount: budget.snapshot().attemptedDigCount,
          estimatedTravelDistance,
          reservedHorizontalTravel: travel,
        },
        { isLive: live, ...(corridor ? { corridor } : {}) },
      )
      .catch((error: unknown) => {
        finish?.(false);
        throw error;
      });
    finish?.(result.status === "completed");
    check();
    if (result.status !== "completed")
      throw new Stop(
        action.kind === "move_to"
          ? "我没能安全走到树旁，先停下了。"
          : "这次砍树没有核实，我先不重复操作。",
      );
    if (kit && action.kind === "dig_block") {
      kit.usedOne();
      for (let i = 0; i < 10 && mc.woodenAxeUses?.().remaining !== kit.remaining; i++) {
        await delay(55, undefined, { signal });
        check();
      }
      if (mc.woodenAxeUses?.().remaining !== kit.remaining)
        throw new Stop("木斧损耗未能核实，暂停采集。");
    }
  }
  async function probe(from: Vec3, to: Vec3) {
    check();
    const path = await mc.probeDryPath?.(from, to, signal);
    check();
    if (
      path &&
      typeof path !== "string" &&
      path.length >= 2 &&
      sameCell(path[0]!, from) &&
      sameCell(path.at(-1)!, to)
    )
      return path;
  }
  async function approachPath(from: Vec3, stand: Vec3, corner: boolean) {
    const direct = await probe(from, stand);
    // A diagonal change in elevation can be accepted by the SDK probe
    // but fail at the corner in live physics. Ask for cardinal steps.
    const diagonalSlope = direct?.some(
      (p, i) =>
        i > 0 && direct[i - 1]!.y !== p.y && direct[i - 1]!.x !== p.x && direct[i - 1]!.z !== p.z,
    );
    if ((!direct || diagonalSlope) && ctx.timberSite && mc.journeyCell && !sameCell(from, stand)) {
      // A shortest diagonal can clip a tree even when a dry detour exists.
      // Reuse the walking-only route and probe each cardinal step. Never
      // accept partial progress as an arrival, or dig a way to the target.
      const route = planJourney(
        (p) => mc.journeyCell?.(p),
        from,
        stand,
        "high",
        undefined,
        "timber",
      );
      if (!route || route.work || !sameCell(route.path.at(-1)!, stand)) return;
      for (let i = 1; i < route.path.length; i++) {
        const step = await probe(route.path[i - 1]!, route.path[i]!);
        if (!step || step.length !== 2) return;
      }
      return route.path;
    }
    if (
      direct ||
      !corner ||
      from.y !== stand.y ||
      from.x === stand.x ||
      from.z === stand.z ||
      horizontal(from, stand) > 5
    )
      return direct;
    // A diagonal chosen by the SDK can graze a blocked corner. Probe both
    // straight sections and send only a fully checked corridor.
    for (const bend of [
      { ...from, x: stand.x },
      { ...from, z: stand.z },
    ]) {
      const first = await probe(from, bend);
      if (!first) continue;
      const second = await probe(bend, stand);
      if (!second) continue;
      const path = [...first, ...second.slice(1)];
      if (path.length <= 9 && new Set(path.map((p) => [p.x, p.y, p.z].join())).size === path.length)
        return path;
    }
  }
  let routeOverBudget = false;
  let nearestBlock: TimberHazard | undefined, lastBlock: TimberHazard | undefined;
  function blockedAt(
    world: WorldSnapshot,
    kind: TimberHazard["kind"],
    point: Vec3,
    radius: number,
  ) {
    lastBlock = { kind, point: { ...point }, radius };
    const feet = world.botPosition;
    if (!nearestBlock || distance(point, feet) < distance(nearestBlock.point, feet))
      nearestBlock = lastBlock;
    return true;
  }
  function dangerStop(message: string) {
    if (lastBlock) ctx.onTimberHazard?.(lastBlock);
    return new Stop(message);
  }
  // Staying still to break several logs gives a pursuing mob time to close.
  // Rank a different tree before approval. Do not change targets mid-cut.
  function risky(world: WorldSnapshot, point: Vec3, radius: number) {
    if (!ctx.timberSite) return false;
    const blocked = world.nearbyHostiles.some(
      ({ position }) =>
        Math.abs(position.y - point.y) <= 5 && distance(position, center(point)) <= radius,
    );
    return blocked && blockedAt(world, "tree", center(point), radius);
  }
  function unsafeCut(world: WorldSnapshot, root: Vec3) {
    const radius = ctx.trail && nightWatch(world) ? 24 : RETREAT_RADIUS * 2 + 2;
    if (risky(world, root, radius)) return true;
    const unsafe = world.nearbyHostiles.some(
      ({ position }) =>
        Math.abs(position.y - world.botPosition.y) <= 5 &&
        distance(position, world.botPosition) <= radius,
    );
    return unsafe && blockedAt(world, "felling", world.botPosition, radius);
  }
  // A mob entering the approach buffer used to veto every first step,
  // including steps straight away from it. Only an uncommitted trip to
  // another safe tree can leave this buffer. Never enter it from outside,
  // approach the mob, or move here when survival has priority.
  function clearApproach(world: WorldSnapshot, path: readonly Vec3[], seekTree: boolean) {
    if (!ctx.timberSite) return true;
    if (survivalPriority(world) === "nearby_threat") return false;
    const radius = ctx.trail && nightWatch(world) ? 24 : RETREAT_RADIUS * 2;
    for (const { position } of world.nearbyHostiles) {
      let last = distance(position, world.botPosition);
      let leaving =
        seekTree &&
        last > RETREAT_RADIUS + 1 &&
        last <= radius &&
        Math.abs(position.y - world.botPosition.y) <= 5;
      for (const cell of path.slice(1)) {
        const next = center(cell);
        const gap = distance(position, next);
        if (gap > radius || Math.abs(position.y - cell.y) > 5) {
          leaving = false;
        } else if (!leaving || gap <= last + 0.1 || horizontal(position, next) <= RETREAT_RADIUS) {
          blockedAt(world, "route", next, radius);
          return false;
        }
        last = gap;
      }
    }
    return true;
  }
  async function settleAt(position: Vec3) {
    if (!ctx.timberSite || !mc.followPositions) return;
    let last: Vec3 | undefined;
    for (let tick = 0; tick < 15; tick++) {
      check();
      const feet = mc.followPositions(ctx.ownerUsername)?.bot;
      if (!feet) throw new Stop("看不到主人，已暂停前往树旁。");
      if (
        last &&
        sameCell(walkingCell(mc, feet), position) &&
        Math.abs(feet.y - position.y) < 0.01 &&
        distance(last, feet) < 0.01
      )
        return;
      last = { ...feet };
      await delay(60, undefined, { signal });
    }
    throw new Stop("坡道或转角处还没站稳，暂不继续走动。");
  }
  async function walk(
    world: WorldSnapshot,
    stands: Vec3[],
    reserve: number,
    corner = false,
    seekTree = false,
  ) {
    const from = walkingCell(mc, world.botPosition);
    for (const stand of stands.sort((a, b) => distance(from, a) - distance(from, b))) {
      if (world.ownerPosition && sameCell(walkingCell(mc, world.ownerPosition), stand)) continue;
      if (sameCell(from, stand)) return world;
      if (!mc.probeDryPath) continue;
      const path = await approachPath(from, stand, corner);
      if (seekTree) world = await refreshSearch(world);
      if (!path) continue;
      if (!clearApproach(world, path, seekTree)) continue;
      const legs = (ctx.timberSite ? timberLegs(path) : splitPath(path)).flatMap((leg) => {
        if (
          !seekTree ||
          leg.length <= 4 ||
          (!(ctx.trail && nightWatch(world)) &&
            !world.nearbyHostiles.some(
              ({ position }) => distance(position, center(leg[0]!)) <= RETREAT_RADIUS * 2 + 1,
            ))
        )
          return [leg];
        // Re-observe at least every three cells in the outer warning area.
        const parts: Vec3[][] = [];
        for (let i = 0; i + 1 < leg.length; i += 3) parts.push(leg.slice(i, i + 4));
        return parts;
      });
      const total = legs.length;
      const travel = legs.reduce((n, leg) => n + pathCharge(leg), 0);
      const staged = !enough(2 * total + reserve, 0, travel);
      if (staged) {
        routeOverBudget = true;
        // A long safe approach and the complete fell may require separate
        // grants. Never start a cut in this leg, even on a full arrival.
        if (
          !kit ||
          !ctx.timberSite ||
          !seekTree ||
          !ctx.onTimberApproach ||
          !ctx.stillApproved ||
          !(await ctx.stillApproved())
        )
          continue;
        check();
        const site = ctx.timberSite;
        let take = 0,
          charge = 0;
        for (const [i, leg] of legs.entries()) {
          charge += pathCharge(leg);
          if (!enough(2 * (i + 1) + 5, 0, charge) || budget.unconfirmedTravel() + charge > 256)
            break;
          const point = leg.at(-1)!;
          if (
            !leg.every(
              (p) =>
                horizontal(p, site) < site.radius &&
                world.ownerPosition &&
                distance(center(p), world.ownerPosition) > 2,
            )
          )
            break;
          if (sameCell(point, stand) || distance(point, stand) + 6 < distance(from, stand))
            take = i + 1;
        }
        if (!take) continue;
        legs.length = take;
      }
      for (const [i, corridor] of legs.entries()) {
        const position = corridor.at(-1)!;
        const slope = corridor[0]!.y !== position.y;
        if (ctx.timberSite && !i && slope) {
          await settleAt(corridor[0]!);
          world = await refreshSearch(world);
        }
        if (staged && !(await ctx.stillApproved?.()))
          throw new Stop("施工采集已关闭，我已停在途中。");
        if (!clearApproach(world, corridor, seekTree && corridor.length <= 4))
          throw dangerStop("敌对生物靠近了伐木路线，已停止前进。等它离开后再继续建造。");
        await act(world, { kind: "move_to", position }, corridor);
        if (ctx.timberSite && (slope || i + 1 < legs.length)) await settleAt(position);
        world = await snapshot();
        if (!sameCell(walkingCell(mc, world.botPosition), position))
          throw new Stop("我还没走到树旁的落脚点，先停下了。");
      }
      if (staged) {
        const stop = legs.at(-1)!.at(-1)!;
        await settleAt(stop);
        world = await snapshot();
        if (!sameCell(walkingCell(mc, world.botPosition), stop)) throw new Stop(changed);
        ctx.onTimberApproach?.({
          from,
          stop,
          stand,
          steps: legs.reduce((n, v) => n + v.length - 1, 0),
          legs: legs.length,
          total,
        });
        throw new Stop(
          "先走完这一段安全路线，还没有动树。说“继续建造”可复查地形和树木后接着备料。",
        );
      }
      return world;
    }
    return;
  }
  let cleared = 0,
    removed = 0,
    picked = 0;
  try {
    if (!enough(6, 1)) throw new Stop(insufficient);
    let world = await snapshot();
    const anchor = command.byOwner ? world.ownerPosition! : world.botPosition;
    const range = command.byOwner
      ? Math.min(64, Math.ceil(distance(anchor, world.botPosition)) + 12)
      : 24;
    const names = (command.wood ? [command.wood] : [...woods.values()]).map((n) => n + "_log");
    const site = ctx.timberSite;
    const localTimber = site && command.wood === "oak" && mc.journeyCell;
    const eligible = ({ root, height }: { root: Vec3; height: number }, exact = false) => {
      if (!site) return true;
      if (!exact && kit && ctx.timberGoal !== undefined) {
        // Finish intact stems. Do not leave a floating top to hit a quota.
        const left = ctx.timberGoal - height;
        if (left < 0 || (left < 20 && ![0, 5, 6, 10, 11, 12, 15, 16, 17, 18].includes(left)))
          return false;
      }
      const cell = (p: Vec3) => mc.journeyCell?.(p);
      if (
        height > 6 ||
        risky(world, root, ctx.trail && nightWatch(world) ? 26 : RETREAT_RADIUS * 2 + 4) ||
        !world.worldSpawn ||
        horizontal(root, world.worldSpawn) <= 16 ||
        horizontal(root, site) >= site.radius ||
        (root.x >= site.x - 1 &&
          root.x <= site.x + site.width &&
          root.z >= site.z - 1 &&
          root.z <= site.z + site.depth) ||
        cell(up(root, height))?.name !== "oak_leaves" ||
        !soil.has(cell(up(root, -1))?.name ?? "")
      )
        return false;
      // Avoid a blocked crown before committing to a particular tree.
      if (
        !sides(root).some((p) => cell(up(p, -1))?.ground && cell(p)?.clear && cell(up(p, 1))?.clear)
      )
        return false;
      for (let y = 0; y < height; y++)
        for (const side of sides(up(root, y))) {
          const n = cell(side)?.name;
          if (
            !n ||
            !(
              air.has(n) ||
              n === "oak_leaves" ||
              (y === 0 && soil.has(n)) ||
              (y <= 1 && cover.has(n) && soil.has(cell(up(side, -1))?.name ?? ""))
            )
          )
            return false;
        }
      return true;
    };
    // Scan farther only if the closer ring had no usable approach. Each
    // ring is charged, and unloaded cells never qualify as clear terrain.
    async function* trees() {
      if (!localTimber || !site) {
        yield* columns((await find(names, range)).blocks, names, anchor, command!.byOwner)
          .filter((t) => eligible(t))
          .slice(0, 4);
        return;
      }
      let inner = -1;
      // In the final stretch, try complete combinations of *observed* trees
      // rather than assuming that a particular height is still available.
      // A choice is only a hint. Walking, risk, natural crown and consent are
      // rechecked on every actual attempt, with no new authority to clear land.
      const goal =
        kit && ctx.timberGoal !== undefined && ctx.timberGoal > 0 && ctx.timberGoal <= 36
          ? ctx.timberGoal
          : 0;
      type Stem = { root: Vec3; name: string; height: number };
      const pool: Stem[] = [];
      const tried = new Set<Stem>();
      const combinations = (available: Stem[]) => {
        const order: Stem[] = [];
        for (const chosen of available) {
          const rest = goal - chosen.height;
          if (rest < 0 || tried.has(chosen)) continue;
          const possible = new Set([0]);
          for (const t of available) {
            if (t === chosen || tried.has(t)) continue;
            for (const total of [...possible])
              if (total + t.height <= rest) possible.add(total + t.height);
            if (possible.has(rest)) break;
          }
          if (possible.has(rest)) order.push(chosen);
        }
        return order;
      };
      for (const radius of site.radius > 32 ? [24, 40, 56, 80] : [31]) {
        check();
        charge("find_blocks");
        const scan = timberScan(
          (p) => mc.journeyCell?.(p),
          anchor,
          site,
          radius,
          inner,
          site.radius,
        );
        let batch = scan.next();
        while (!batch.done) {
          await delay(0, undefined, { signal });
          world = await refreshSearch(world);
          batch = scan.next();
        }
        const candidates = batch.value;
        inner = radius;
        if (goal) {
          pool.push(...candidates);
          const available = pool.filter((t) => eligible(t, true));
          const ordered = combinations(available);
          for (const t of ordered.slice(0, 12)) {
            if (!eligible(t, true)) continue;
            tried.add(t);
            yield t;
          }
          if (radius === 80 || radius === 31)
            yield* available.filter((t) => !tried.has(t) && eligible(t)).slice(0, 12);
        } else {
          const preferred = candidates.filter((t) => eligible(t));
          if (ctx.preferWorkshop) {
            // A leaf-litter carpet is passable but not empty. Favor a
            // second trunk next to existing dry air, no clearing needed.
            const suitable = (t: Stem) =>
              sides(t.root).some((q) => {
                const ground = mc.journeyCell?.(up(q, -1));
                return (
                  ground?.ground &&
                  ["grass_block", "dirt", "sand", "stone", "podzol", "coarse_dirt"].includes(
                    ground.name,
                  ) &&
                  mc.journeyCell?.(q)?.name === "air" &&
                  mc.journeyCell?.(up(q, 1))?.name === "air" &&
                  world.ownerPosition &&
                  distance(q, world.ownerPosition) > 6 &&
                  world.worldSpawn &&
                  horizontal(q, world.worldSpawn) > 16 &&
                  horizontal(q, site) < site.radius &&
                  (q.x < site.x - 1 ||
                    q.x > site.x + site.width ||
                    q.z < site.z - 1 ||
                    q.z > site.z + site.depth)
                );
              });
            const clear = new Set(preferred.filter(suitable));
            preferred.sort((a, b) => Number(clear.has(b)) - Number(clear.has(a)));
          }
          const shortList = preferred.slice(0, 12);
          if (!ctx.preferWorkshop && kit && radius === 24 && ctx.preferTimberRoot) {
            const hint = ctx.preferTimberRoot(
              world,
              shortList.map((t) => t.root),
            );
            const index = shortList.findIndex((t) => t.root === hint);
            if (index > 0) shortList.unshift(...shortList.splice(index, 1));
          }
          yield* shortList;
        }
        if (routeOverBudget) return;
        await delay(0, undefined, { signal });
      }
    }
    const none = command.byOwner
      ? "你旁边没找到能安全确认的天然树。请靠近树干再叫我。"
      : "附近没找到能安全确认的天然树，我没有砍木柱或建筑。";
    const leaves = await find(
      names.map((n) => n.replace(/_log$/u, "_leaves")),
      range,
    );
    let blocked = false;
    for await (const { root, name, height } of trees()) {
      const cap = up(root, height);
      const canopy = leaves.blocks.find(
        (b) =>
          naturalLeaf(b, name) &&
          (sameCell(b.position, cap) ||
            (b.position.y >= root.y + 2 &&
              b.position.y < cap.y &&
              horizontal(b.position, root) === 1)),
      );
      if (!site && !canopy && !leaves.truncated) continue;
      const limit = Math.min(height, 6);
      // Once the owner approves a trunk, do not strand its top because a
      // move into the trunk or re-equipping a worn tool exhausted the turn.
      // In addition to four calls per log, reserve the fresh group check,
      // snapshot and drop identities, two equip sequences, one step onto
      // the stump, two three-read pickup waits, and a local retrieval probe.
      // This admission check does not authorize or prepay any actual action.
      const finishCalls = 4 * limit + 3 + 6 + 2 + 6 + 10;
      const stand = site
        ? await walk(
            world,
            sides(root),
            kit ? 2 + 5 * limit + finishCalls : 9 * limit + 7,
            false,
            true,
          )
        : ((await walk(
            world,
            [...sides(root), ...sides(up(root, 1)), ...sides(up(root, -1))],
            4 * limit + 7,
          )) ??
          (await walk(world, [...sides(root, 2), ...sides(root, 3)], 4 * limit + 17)) ??
          (await walk(
            world,
            [...sides(up(root, -1), 2), ...sides(up(root, -1), 3)],
            4 * limit + 17,
            true,
          )));
      if (!stand) {
        blocked = true;
        continue;
      }
      world = stand;
      if (site && unsafeCut(world, root)) continue;
      if (command.byOwner && !nearOwner(root, world.ownerPosition))
        throw new Stop("你已经离开那棵树了，我先不砍。");
      if (!soil.has((await inspect(up(root, -1))).name)) continue;
      // A side leaf alone does not prove that a post below a roof is a
      // trunk. For tall trees only an observed leaf may be inspected remotely.
      const proof = distance(cap, world.botPosition) <= 8 ? cap : canopy?.position;
      if (!proof || !naturalLeaf(await inspect(proof), name)) continue;
      let safe = true;
      const crown: Vec3[] = [];
      for (let y = 0; y < limit && safe; ++y) {
        for (const side of sides(up(root, y))) {
          const b = await inspect(side);
          if (naturalLeaf(b, name)) {
            if (canopyLeaf(b, name)) crown.push(side);
            continue;
          }
          if (
            air.has(b.name) ||
            (site &&
              y === 1 &&
              cover.has(b.name) &&
              soil.has(mc.journeyCell?.(up(side, -1))?.name ?? "")) ||
            (b.name === "snow" && String(b.properties.layers) === "1") ||
            (y === 0 && (soil.has(b.name) || cover.has(b.name)))
          )
            continue;
          safe = false;
          break;
        }
      }
      if (!safe) continue;
      if (site) {
        for (let i = 0; i < height; ++i) {
          const stem = await inspect(up(root, i));
          if (stem.name !== name || stem.properties.axis !== "y") {
            safe = false;
            break;
          }
        }
        if (!safe) continue;
      }
      // A low crown can also obstruct the jump onto an uphill landing.
      // Open at most two connected, head-high leaves, outside in.
      const from = walkingCell(mc, world.botPosition);
      const gap = horizontal(root, from);
      const available = taskController.budgetSnapshot();
      const remaining = available.limits.maxBlockChanges - available.blockChanges;
      const order = [1, 0, ...Array.from({ length: limit - 2 }, (_, i) => i + 2)].slice(
        0,
        remaining,
      );
      const logs = order
        .map((i) => ({ position: up(root, i), blockName: name }))
        .sort((a, b) => a.position.y - b.position.y);
      if (!order.length || !enough(4 * order.length + 1, order.length))
        throw new Stop(insufficient);
      if (kit && (order.length !== limit || !enough(finishCalls, limit, 1)))
        throw new Stop(
          "本段额度不足以砍完整棵并核实拾取，我没有动这棵树。说“继续建造”可重新核实。",
        );
      await approve(logs);
      if (site) {
        world = await snapshot();
        if (unsafeCut(world, root))
          throw dangerStop("敌对生物靠近了刚确认的树，我没有动这棵树。等它离开后再继续建造。");
      }
      if (gap > 1) {
        const step = (n: number) => ({
          ...root,
          x: root.x + n * Math.sign(from.x - root.x),
          z: root.z + n * Math.sign(from.z - root.z),
        });
        const row: InspectedBlock[] = [];
        const uphill = from.y === root.y - 1;
        const width = uphill ? 2 : gap - 1;
        let clearJump = false;
        for (let n = 1; n <= width; ++n) {
          const base = up(step(n), uphill && n === 2 ? -1 : 0);
          if (
            !soil.has((await inspect(up(base, -1))).name) ||
            !air.has((await inspect(base)).name) ||
            (uphill && n === 2 && !air.has((await inspect(step(n))).name))
          )
            break;
          const leaf = await inspect(up(step(n), 1));
          if (uphill && n === 2 && air.has(leaf.name)) {
            clearJump = true;
            break;
          }
          if (!naturalLeaf(leaf, name, n)) break;
          row.push(leaf);
        }
        if (!clearJump && row.length !== width) {
          throw new Stop("树旁的路不通，我没有改砍别的树。");
        }
        if (!enough(4 * row.length + 11, row.length + 2, gap - 1)) throw new Stop(insufficient);
        if (row.length) {
          await approve(
            row.map(({ position, name: blockName }) => ({
              position,
              blockName,
            })),
          );
          world = await snapshot();
          for (const log of logs) {
            const b = await inspect(log.position);
            if (b.name !== name || b.properties.axis !== "y") throw new Stop(changed);
          }
        }
        for (const leaf of row.reverse()) {
          if (command.byOwner && !nearOwner(root, world.ownerPosition)) throw new Stop(changed);
          await act(
            world,
            {
              kind: "dig_block",
              position: leaf.position,
              blockName: leaf.name,
            },
            undefined,
            root,
          );
          if (!air.has((await inspect(leaf.position)).name))
            throw new Stop("没确认树叶已清开，先不继续砍。");
          const opened = crown.findIndex((p) => sameCell(p, leaf.position));
          if (opened >= 0) crown.splice(opened, 1);
          ++cleared;
          world = await snapshot();
        }
        const close = await walk(world, [step(1)], 8);
        if (!close) throw new Stop("我还是没能安全走到树干旁。");
        world = close;
        const base = await inspect(root);
        if (base.name !== name || base.properties.axis !== "y") throw new Stop(changed);
      }
      const before = stock(world, name);
      const drops = () => {
        charge("get_state");
        const items = mc.currentDroppedLogs?.(name) ?? [];
        check();
        return items;
      };
      const previous =
        mc.currentDroppedLogs && (crown.length || site) && enough(4 * limit + 1)
          ? new Set(drops().map((item) => item.id))
          : undefined;
      recordPickup = (next: WorldSnapshot) => {
        picked = Math.max(0, Math.min(removed, stock(next, name) - before));
      };
      function confirmPickup(next: WorldSnapshot) {
        world = next;
        recordPickup?.(next);
      }
      async function waitForPickup(minimum: number) {
        for (let i = 0; i < 3 && picked < minimum && enough(1); ++i) {
          check();
          await delay(350, undefined, { signal });
          confirmPickup(await snapshot());
        }
      }
      // The upper block occludes the base when standing one cell away.
      for (const y of order) {
        const p = up(root, y);
        if (site && unsafeCut(world, root))
          throw dangerStop("敌对生物正在树旁，已停止砍树。等它离开后再继续建造。");
        if (!enough(4, 1)) throw new Stop(insufficient);
        if (command.byOwner && !nearOwner(root, world.ownerPosition))
          throw new Stop("你离开了目标树，我先停下了。");
        if (!mc.canSeeTarget?.(p) || distance(up(world.botPosition, 1.62), center(p)) > 4.5)
          throw new Stop("剩下的树干被挡住或太高，我够不到。");
        const watch = site && previous && mc.watchLogDrop?.(p, name);
        if (watch) dropWatches.push(watch);
        await act(world, { kind: "dig_block", position: p, blockName: name }, undefined, root);
        watch?.removed();
        if (!air.has((await inspect(p)).name))
          throw new Stop("没能确认原木已经砍下，我不再重复操作。");
        ++removed;
        // The next log takes longer to break by hand than a drop takes
        // to fall. Check for danger immediately between cuts, then allow
        // the last drop to settle as usual before verifying the inventory.
        if (!site || y === order.at(-1))
          await delay(site && !enough(2) ? 1100 : 750, undefined, { signal });
        confirmPickup(await snapshot());
        if (
          y !== 1 &&
          !sameCell(walkingCell(mc, world.botPosition), root) &&
          (picked < removed || (y + 1 < limit && !mc.canSeeTarget?.(up(root, Math.max(y + 1, 2)))))
        ) {
          // Walk into the now-empty trunk to collect drops. Never target an
          // arbitrary nearby item entity, which may belong to another player.
          world = (await walk(world, [root], 0)) ?? world;
          confirmPickup(world);
          // A drop can still be falling after the approach into the trunk.
          // Only inventory deltas count; do not target nearby item entities.
          await waitForPickup(1);
          if (!picked) throw new Stop("背包里没确认到新增原木，可能掉在地上或被别人捡走了。");
        }
      }
      // The top log can still be falling after 15 ticks. Poll only the
      // inventory, bounded by the current task and its remaining read budget.
      await waitForPickup(removed);
      if (removed < limit) throw new Stop(insufficient);
      if (removed < height) throw new Stop("上面的树干太高，我没有垫方块。");
      // Resolve a single missing log only when its birth was observed at
      // this cut. Inventory alone cannot identify an unrelated dropped item.
      if (
        site &&
        removed - picked === 1 &&
        previous &&
        dropWatches.length &&
        enough(9, 0, 1) &&
        sameCell(walkingCell(mc, world.botPosition), root)
      ) {
        const footprint = (p: Vec3) =>
          Math.abs(Math.round(p.y) - root.y) <= 1 &&
          Math.abs(p.y - Math.round(p.y)) <= 0.05 &&
          Math.max(Math.abs(p.x - root.x - 0.5), Math.abs(p.z - root.z - 0.5)) <= 1.625;
        const uniqueDrop = (diagnose = false) => {
          const visible = drops();
          const nearby = visible.filter((item) => footprint(item.position));
          if (diagnose)
            ctx.onTimberDrop?.({
              phase: "search",
              root,
              removed,
              picked,
              position: world.botPosition,
              candidates: visible.map((item) => ({
                ...item,
                old: previous.has(item.id),
                inRange: footprint(item.position),
                witnesses: dropWatches.filter((w) => w.matches(item.id)).length,
              })),
            });
          if (nearby.length !== 1) return;
          const item = nearby[0]!;
          if (!Number.isSafeInteger(item.id) || previous.has(item.id)) return;
          const witnesses = dropWatches.filter((watch) => watch.matches(item.id));
          if (witnesses.length === 1) return { ...item, witness: witnesses[0]! };
        };
        const drop = uniqueDrop(true);
        if (drop) {
          const stillHere = () => {
            const latest = uniqueDrop();
            return (
              !!latest &&
              latest.id === drop.id &&
              latest.witness === drop.witness &&
              distance(latest.position, drop.position) < 0.01
            );
          };
          const safe = (path: Vec3[]) =>
            picked < removed &&
            !unsafeCut(world, root) &&
            sameCell(walkingCell(mc, world.botPosition), path[0]!) &&
            !!world.ownerPosition &&
            horizontal(world.ownerPosition, root) >= 4 &&
            !(world.nearbyEntities ?? []).some(
              (e) =>
                e.kind === "player" &&
                e.id !== mc.currentBotEntityId?.() &&
                horizontal(e.position, center(root)) < 4,
            ) &&
            clearApproach(world, path, false) &&
            path.slice(1).every((p, i) => {
              const prev = path[i]!;
              const floor = mc.journeyCell?.(up(p, -1));
              if (
                !floor?.ground ||
                !soil.has(floor.name) ||
                !mc.journeyCell?.(p)?.clear ||
                !mc.journeyCell?.(up(p, 1))?.clear ||
                horizontal(site, p) >= site.radius ||
                !world.worldSpawn ||
                horizontal(p, world.worldSpawn) <= 16
              )
                return false;
              return p.y === prev.y || !!mc.journeyCell?.(up(p.y > prev.y ? prev : p, 2))?.clear;
            });
          for (const path of pickupCorridors(root, drop.position)) {
            const legs = timberLegs(path);
            // One preflight observation, three per leg (entity, walk, state)
            // and up to three inventory checks. Keep the original task limits.
            const funded = enough(4 + 3 * legs.length, 0, pathCharge(path)),
              viable = safe(path);
            ctx.onTimberDrop?.({ phase: "route", path, funded, viable });
            if (!funded || !viable) continue;
            let dry = true;
            for (let i = 1; i < path.length; ++i) {
              const step = await probe(path[i - 1]!, path[i]!);
              if (!step || step.length !== 2) {
                dry = false;
                break;
              }
            }
            if (!dry) {
              ctx.onTimberDrop?.({ phase: "probe", path, dry });
              continue;
            }
            await delay(120, undefined, { signal });
            if (path[0]!.y !== path[1]!.y) await settleAt(path[0]!);
            confirmPickup(await snapshot());
            if (!safe(path)) break;
            for (const corridor of legs) {
              if (ctx.stillApproved && !(await ctx.stillApproved()))
                throw new Stop("自动砍树已关闭，我已停下。");
              check();
              const candidate = corridor.at(-1)!;
              await act(
                world,
                { kind: "move_to", position: candidate },
                corridor,
                root,
                () => safe(corridor) && stillHere(),
              );
              if (legs.length > 1 || candidate.y !== corridor[0]!.y) await settleAt(candidate);
              confirmPickup(await snapshot());
              if (!sameCell(walkingCell(mc, world.botPosition), candidate))
                throw new Stop("拾取时未到达已核实的落脚点，已暂停。");
              // The server may collect the item on the intermediate step.
              // Do not keep walking toward an item that is no longer there.
              if (picked >= removed || drop.witness.collected(drop.id)) break;
            }
            await waitForPickup(removed);
            if (!drop.witness.collected(drop.id) || picked < removed)
              throw new Stop("未能同时确认这根原木的拾取记录和背包增量，已暂停。");
            break;
          }
        }
      }
      if (
        picked < removed &&
        previous &&
        enough(3) &&
        sameCell(walkingCell(mc, world.botPosition), root)
      ) {
        // A falling log sometimes lands on the adjacent spruce canopy. Require
        // a new, stationary entity and a continuous column of verified leaves.
        const stuck = drops().find(
          ({ id, position: p }) =>
            Number.isSafeInteger(id) &&
            !previous.has(id) &&
            crown.some(
              (c) => c.x === Math.floor(p.x) && c.z === Math.floor(p.z) && c.y + 1 === p.y,
            ),
        );
        if (stuck) {
          const landing = { ...stuck.position };
          const stillThere = () =>
            drops().some((item) => item.id === stuck.id && distance(item.position, landing) < 0.01);
          const column: Vec3[] = [];
          let cell = {
            x: Math.floor(landing.x),
            y: landing.y - 1,
            z: Math.floor(landing.z),
          };
          while (crown.some((p) => sameCell(p, cell))) {
            column.unshift(cell);
            cell = up(cell, -1);
          }
          if (column.length <= 4 && enough(2 + 6 * column.length, column.length)) {
            await delay(200, undefined, { signal });
            confirmPickup(await snapshot());
            if (picked < removed && stillThere()) {
              {
                await approve(
                  column.map((position) => ({
                    position,
                    blockName: name.replace(/_log$/u, "_leaves"),
                  })),
                );
                world = await snapshot();
              }
              for (const p of column) {
                if (!canopyLeaf(await inspect(p), name)) throw new Stop(changed);
              }
              for (const p of column) {
                if (picked >= removed || !sameCell(walkingCell(mc, world.botPosition), root)) break;
                await act(
                  world,
                  {
                    kind: "dig_block",
                    position: p,
                    blockName: name.replace(/_log$/u, "_leaves"),
                  },
                  undefined,
                  root,
                  stillThere,
                );
                if (!air.has((await inspect(p)).name)) throw new Stop(changed);
                ++cleared;
                confirmPickup(await snapshot());
              }
              await waitForPickup(removed);
            }
          }
        }
      }
      if (picked < removed) throw new Stop("背包里还没收齐原木。");
      return {
        status: "completed",
        reply: "这棵树的树干已经砍完了，背包里新增了 " + picked + " 块原木。",
      };
    }
    if (routeOverBudget)
      return stopped("找到可走的路线，但本段剩余操作次数或移动额度不足，未开始砍这棵树。");
    if (nearestBlock) {
      ctx.onTimberHazard?.(nearestBlock);
      return stopped("树旁或去伐木的路上有敌对生物，没找到其他安全路线。等它离开后再继续建造。");
    }
    if (blocked) return stopped("找到树干，但没能核实通往树旁的安全干路。没有挖路或搭桥。");
    if (site)
      return stopped(
        "工地周围 " + site.radius + " 格内已加载的地形中，没找到能安全采集的天然橡树。",
      );
    return stopped(none);
  } catch (error) {
    const progress = removed
      ? "已砍下 " + removed + " 块原木，背包确认新增 " + picked + " 块。"
      : cleared
        ? "已清开 " + cleared + " 格挡路的树叶，还没确认拿到原木。"
        : "";
    return stopped(
      progress + (error instanceof Stop ? error.message : "没能核实树干或背包的状态，我先停下了。"),
    );
  } finally {
    for (const watch of dropWatches) watch.dispose();
    unsubscribe();
    if (budget.checkLease(lease).ok) budget.end();
  }
}
