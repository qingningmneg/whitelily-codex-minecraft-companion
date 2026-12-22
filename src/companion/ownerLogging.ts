import { setTimeout as delay } from "node:timers/promises";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { survivalPriority } from "../autonomy/survival.js";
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

export const loggingActions = [
  "get_state",
  "find_blocks",
  "inspect_block",
  "move_to",
  "dig_block",
] as const;
type Kind = (typeof loggingActions)[number];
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
  return { byOwner: match[1] === "我", wood: match[2] ? woods.get(match[2]) : undefined };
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
const cover = new Set(["short_grass", "tall_grass", "fern", "large_fern", "dead_bush"]);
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

/** One live, isolated trunk. Never build a platform or substitute a
 * different tree after the first attempted break. */
export async function runOwnerLogging(
  text: string,
  ctx: ScoutContext & {
    stillApproved?: () => Promise<boolean>;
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
  const lease = budget.begin(taskLease, { allowedActions: loggingActions });
  const cancelled = new AbortController();
  const unsubscribe = budget.onInvalidated(() => cancelled.abort());
  const signal = AbortSignal.any([ctx.signal, cancelled.signal]);
  const live = () =>
    !signal.aborted &&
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
      !budget.consume(kind, lease, { blockChanges: blocks, horizontalTravel: travel }).ok
    )
      throw new Stop(insufficient);
    if (travel) budget.recordHorizontalTravel(travel);
  }
  async function snapshot() {
    charge("get_state");
    const world = await mc.snapshot(ctx.ownerUsername);
    check();
    if (!(world.health > 0) || survivalPriority(world) === "nearby_threat")
      throw new Stop("附近有危险，我先停止砍树。");
    if (command?.byOwner && !world.ownerPosition)
      throw new Stop("我现在看不到你，没法确定你旁边是哪棵树。");
    return world;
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
    const result = await mc.findBlocks({ names, maxDistance: range, maxResults: 32 });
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
    const feet = safety.botPosition ?? world.botPosition;
    const travel = corridor ? pathCharge(corridor) : 0;
    if (corridor && !sameCell(walkingCell(mc, feet), corridor[0]!)) throw new Stop(changed);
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
        authorization: { center: p, maxHorizontalDistance: 0, minY: p.y, maxY: p.y },
        maxBlockChanges: 1,
      });
      if (!plan.ok)
        throw new Stop(
          plan.reason.includes("spawn")
            ? "这里受出生点保护或出生点尚未确认，我先不砍。"
            : "这棵树旁边有人或目标不安全，我先不砍。",
        );
    }
    const estimatedTravelDistance = budget.unconfirmedTravel() + travel;
    charge(action.kind, travel);
    const result = await executor.execute(
      action,
      {
        ...safety,
        taskLease,
        worldGeneration: ctx.worldGeneration,
        prepaidActionCosts: { toolCalls: 1, blockChanges: action.kind === "dig_block" ? 1 : 0 },
        estimatedBreakCount: budget.snapshot().attemptedDigCount,
        estimatedTravelDistance,
        reservedHorizontalTravel: travel,
      },
      { isLive: live, ...(corridor ? { corridor } : {}) },
    );
    check();
    if (result.status !== "completed")
      throw new Stop(
        action.kind === "move_to"
          ? "我没能安全走到树旁，先停下了。"
          : "这次砍树没有核实，我先不重复操作。",
      );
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
  async function walk(world: WorldSnapshot, stands: Vec3[], reserve: number, corner = false) {
    const from = walkingCell(mc, world.botPosition);
    for (const stand of stands.sort((a, b) => distance(from, a) - distance(from, b))) {
      if (world.ownerPosition && sameCell(walkingCell(mc, world.ownerPosition), stand)) continue;
      if (sameCell(from, stand)) return world;
      if (!mc.probeDryPath) continue;
      const path = await approachPath(from, stand, corner);
      if (!path) continue;
      const legs = splitPath(path);
      if (!enough(2 * legs.length + reserve, 0, pathCharge(path))) continue;
      for (const corridor of legs) {
        const position = corridor.at(-1)!;
        await act(world, { kind: "move_to", position }, corridor);
        world = await snapshot();
        if (!sameCell(walkingCell(mc, world.botPosition), position))
          throw new Stop("我还没走到树旁的落脚点，先停下了。");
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
    const candidates = columns((await find(names, range)).blocks, names, anchor, command.byOwner);
    const none = command.byOwner
      ? "你旁边没找到能安全确认的天然树。请靠近树干再叫我。"
      : "附近没找到能安全确认的天然树，我没有砍木柱或建筑。";
    if (!candidates.length) return stopped(none);
    const leaves = await find(
      names.map((n) => n.replace(/_log$/u, "_leaves")),
      range,
    );
    let blocked = false;
    for (const { root, name, height } of candidates.slice(0, 4)) {
      const cap = up(root, height);
      const canopy = leaves.blocks.find(
        (b) =>
          naturalLeaf(b, name) &&
          (sameCell(b.position, cap) ||
            (b.position.y >= root.y + 2 &&
              b.position.y < cap.y &&
              horizontal(b.position, root) === 1)),
      );
      if (!canopy && !leaves.truncated) continue;
      const limit = Math.min(height, 6);
      const stand =
        (await walk(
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
        ));
      if (!stand) {
        blocked = true;
        continue;
      }
      world = stand;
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
            (b.name === "snow" && String(b.properties.layers) === "1") ||
            (y === 0 && (soil.has(b.name) || cover.has(b.name)))
          )
            continue;
          safe = false;
          break;
        }
      }
      if (!safe) continue;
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
      await approve(logs);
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
          await approve(row.map(({ position, name: blockName }) => ({ position, blockName })));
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
            { kind: "dig_block", position: leaf.position, blockName: leaf.name },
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
        mc.currentDroppedLogs && crown.length && enough(4 * limit + 1)
          ? new Set(drops().map((item) => item.id))
          : undefined;
      function confirmPickup(next: WorldSnapshot) {
        world = next;
        picked = Math.max(0, Math.min(removed, stock(next, name) - before));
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
        if (!enough(4, 1)) throw new Stop(insufficient);
        if (command.byOwner && !nearOwner(root, world.ownerPosition))
          throw new Stop("你离开了目标树，我先停下了。");
        if (!mc.canSeeTarget?.(p) || distance(up(world.botPosition, 1.62), center(p)) > 4.5)
          throw new Stop("剩下的树干被挡住或太高，我够不到。");
        await act(world, { kind: "dig_block", position: p, blockName: name }, undefined, root);
        if (!air.has((await inspect(p)).name))
          throw new Stop("没能确认原木已经砍下，我不再重复操作。");
        ++removed;
        await delay(750, undefined, { signal });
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
          let cell = { x: Math.floor(landing.x), y: landing.y - 1, z: Math.floor(landing.z) };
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
                  { kind: "dig_block", position: p, blockName: name.replace(/_log$/u, "_leaves") },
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
    return stopped(blocked ? "找到了树干，但没有找到移动额度内能安全走到的落脚点。" : none);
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
    unsubscribe();
    if (budget.checkLease(lease).ok) budget.end();
  }
}
