import { setTimeout as delay } from "node:timers/promises";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { survivalPriority } from "../autonomy/survival.js";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import type { ToolActionKind } from "../mcp/toolBudget.js";
import { isWithinFarmingReach } from "../minecraft/farmingReach.js";
import type { InspectedBlock } from "../minecraft/minecraftPort.js";
import {
  horizontal,
  pathCharge,
  sameCell,
  splitPath,
  walkingCell,
} from "../resources/explorationRoute.js";
import { trustedWheatAge } from "../resources/wheatAge.js";
import type { ScoutContext } from "./resourceExploration.js";

const required: ToolActionKind[] = ["get_state", "find_blocks", "inspect_block", "plant_crop"];
const optional: ToolActionKind[] = ["move_to", "dig_block", "till_soil"];
const grassNames = ["short_grass", "tall_grass"];
const seedName = "wheat_seeds";
const above = (p: Vec3) => ({ ...p, y: p.y + 1 });
const local = (at: Vec3, target: Vec3) =>
  Math.hypot(at.x - target.x, at.y - target.y, at.z - target.z) <= 8;
// The player's pickup box extends one block beyond the 0.3 half-width
// on each horizontal axis. Only a later inventory gain proves a pickup.
const besideGrass = (feet: Vec3, target: Vec3) =>
  Math.abs(feet.y - target.y) < 0.6 &&
  Math.abs(feet.x - (target.x + 0.5)) <= 1.3 &&
  Math.abs(feet.z - (target.z + 0.5)) <= 1.3;
const seeds = (world: WorldSnapshot) =>
  world.inventorySummary.reduce(
    (n, item) =>
      item.name.replace(/^minecraft:/u, "") === seedName &&
      Number.isSafeInteger(item.count) &&
      item.count > 0
        ? n + item.count
        : n,
    0,
  );
function open(block: InspectedBlock | null) {
  const light = block?.light;
  return (
    block &&
    ["air", "cave_air", "void_air"].includes(block.name) &&
    light &&
    light.block !== null &&
    light.sky !== null &&
    Math.max(light.block, light.sky) >= 8
  );
}

export const plantingActions = [...required, ...optional];
export function requestsPlanting(text: string) {
  if (
    text.length > 60 ||
    /[\r\n]/u.test(text) ||
    !/^(?:白百合[,，]?)?(?:那就?|请你?|你)?(?:帮我|给我)?(?:去)?种(?:下)?(?:一?点|些|一格|一株)?(?:小麦|麦子|东西吃|吃的)(?:吧|呗|呀)?[。!！]*$/u.test(
      text.trim().replace(/[ \t]/gu, ""),
    )
  )
    return false;
  return true;
}

type PlantingResult = { status: "completed" | "stopped"; reply: string };
class Stop extends Error {}
const insufficient = "这次任务的次数或移动额度不够，我先停下了。";

/** A narrow postcondition for a simple planting request. Never infer an action
 * grant, a harvest request or an item goal from the owner's wording. */
export async function runOwnerPlanting(
  text: string,
  ctx: Omit<ScoutContext, "signal">,
  legacyReview = false,
): Promise<PlantingResult | undefined> {
  if (!requestsPlanting(text)) return;
  const { minecraft: mc, budget, taskController, taskLease, executor } = ctx;
  const task = taskController.current();
  if (
    !task ||
    task.disclosure.resourceGoal ||
    task.disclosure.goalMode === "clear_plot" ||
    task.constraints?.walkDestination ||
    !ctx.isCurrent() ||
    !taskController.isLeaseLive(taskLease) ||
    budget.snapshot().active ||
    executor.isBusy()
  )
    return;
  const allowed = (kind: ToolActionKind) =>
    task.disclosure.expectedActions.includes(kind) &&
    taskController.allowsTaskAction(taskLease, kind);
  if (!required.every(allowed)) return;
  const lease = budget.begin(taskLease, {
    allowedActions: [...required, ...optional.filter(allowed)],
  });
  const controller = new AbortController();
  const cancel = budget.onInvalidated(() => controller.abort());
  const live = () =>
    !controller.signal.aborted &&
    ctx.isCurrent() &&
    taskController.isLeaseLive(taskLease) &&
    budget.checkLease(lease).ok;
  const check = () => {
    if (!live()) throw new Stop("种植任务已停止。");
  };
  function enough(calls: number, blocks: number, distance = 0, danger = 0) {
    const b = taskController.budgetSnapshot();
    return (
      b.toolCalls + calls <= b.limits.maxToolCalls &&
      b.blockChanges + blocks <= b.limits.maxBlockChanges &&
      b.horizontalTravel + distance <= b.limits.maxHorizontalTravel &&
      b.dangerousOperations + danger <= b.limits.maxDangerousOperations
    );
  }
  function charge(kind: ToolActionKind, changes: 0 | 1 = 0, distance = 0) {
    check();
    const danger = kind === "till_soil" ? 1 : 0;
    if (
      !allowed(kind) ||
      !enough(1, changes, distance, danger) ||
      !budget.consume(kind, lease, {
        blockChanges: changes,
        horizontalTravel: distance,
        dangerousOperations: danger,
      }).ok
    )
      throw new Stop(insufficient);
    if (distance) budget.recordHorizontalTravel(distance);
  }
  async function snapshot() {
    charge("get_state");
    const world = await mc.snapshot(ctx.ownerUsername);
    check();
    if (!(world.health > 0) || survivalPriority(world) === "nearby_threat")
      throw new Stop("附近有危险，我先停止种植。");
    return world;
  }
  async function inspect(position: Vec3) {
    charge("inspect_block");
    const block = await mc.inspectBlock(position);
    check();
    return block && sameCell(position, block.position) ? block : null;
  }
  async function find(names: string[], maxDistance: number) {
    charge("find_blocks");
    const { blocks } = await mc.findBlocks({ names, maxDistance, maxResults: 32 });
    check();
    return blocks.filter((block) => names.includes(block.name));
  }
  async function act(
    action: Extract<GameAction, { kind: "dig_block" | "move_to" | "till_soil" | "plant_crop" }>,
    world: WorldSnapshot,
    corridor?: Vec3[],
    grass?: InspectedBlock,
  ) {
    check();
    const context = await ctx.safetyContextProvider();
    check();
    if (!context.wheatFarmingAllowed) throw new Stop("没有有效的小麦种植许可，我先停下了。");
    const feet = context.botPosition ?? world.botPosition;
    if (
      corridor
        ? !sameCell(walkingCell(mc, feet), corridor[0]!)
        : !isWithinFarmingReach(feet, action.position)
    )
      throw new Stop("实际位置变了，我还没确认种下。");
    if (
      action.kind === "dig_block" &&
      (!grass ||
        !validateBlockPlan({
          actions: [action],
          allowedActions: ["dig_block"],
          allowedDigMaterials: grassNames,
          allowedPlaceMaterials: [],
          trustedBlocks: [grass],
          snapshot: world,
          safetyContext: context,
          authorization: {
            center: feet,
            maxHorizontalDistance: 3,
            minY: Math.floor(feet.y) - 1,
            maxY: Math.floor(feet.y) + 1,
          },
        }).ok)
    )
      throw new Stop("附近的草暂时不能安全采集，我还没有拿到小麦种子。");
    const distance = corridor ? pathCharge(corridor) : 0;
    const changes = action.kind === "move_to" ? 0 : 1;
    const travel = budget.unconfirmedTravel() + distance;
    charge(action.kind, changes, distance);
    const result = await executor.execute(
      action,
      {
        ...context,
        taskLease,
        worldGeneration: ctx.worldGeneration,
        prepaidActionCosts: { toolCalls: 1, blockChanges: changes },
        estimatedBreakCount: budget.snapshot().attemptedDigCount,
        estimatedTravelDistance: travel,
        reservedHorizontalTravel: distance,
      },
      { isLive: live, ...(corridor ? { corridor } : {}) },
    );
    check();
    if (result.status === "completed") return;
    const reason = "reason" in result ? result.reason : "";
    if (reason.includes("RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED"))
      throw new Stop("请在软件的「旧补种责任核对」页面处理之前的记录。");
    if (/MAINTENANCE|RESTORATION/.test(reason))
      throw new Stop("农田维护记录需要复核，我先停止种植。");
    if (/Spawn protection|spawn is unknown/.test(reason))
      throw new Stop("这里受出生点保护或出生点尚未确认，我没有改动这块地。");
    if (/SEEDS_UNAVAILABLE|missing wheat_seeds/.test(reason))
      throw new Stop("背包里没有可用的小麦种子。");
    if (action.kind === "move_to") throw new Stop("我没能安全走到目标旁边，暂时没种下。");
    throw new Stop("这次操作没有核实，请检查背包和地块，我先不重复操作。");
  }
  // Stand beside the grass for automatic pickup, or at a dry edge of the plot.
  async function approach(world: WorldSnapshot, target: Vec3, grass: boolean) {
    const near = (feet: Vec3) =>
      isWithinFarmingReach(feet, target) && (!grass || besideGrass(feet, target));
    if (near(world.botPosition)) return world;
    if (!allowed("move_to") || !mc.probeDryPath) return;
    const from = walkingCell(mc, world.botPosition);
    const center = grass ? target : above(target);
    const stands = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      ...(!grass
        ? [
            [2, 0],
            [-2, 0],
            [0, 2],
            [0, -2],
          ]
        : []),
    ]
      .map(([dx, dz]) => ({ ...center, x: center.x + dx!, z: center.z + dz! }))
      .sort((a, b) => horizontal(from, a) - horizontal(from, b));
    for (const stand of stands) {
      check();
      const path = await mc.probeDryPath(from, stand, controller.signal);
      if (
        typeof path === "string" ||
        path.length < 2 ||
        !sameCell(path[0]!, from) ||
        !sameCell(path.at(-1)!, stand) ||
        !enough(2 * splitPath(path).length + 6, 1, pathCharge(path))
      )
        continue;
      for (const corridor of splitPath(path)) {
        const position = corridor.at(-1)!;
        await act({ kind: "move_to", position }, world, corridor);
        world = await snapshot();
        if (!sameCell(walkingCell(mc, world.botPosition), position))
          throw new Stop("还没走到合适的地方，我先停下了。");
      }
      // Keep the measured position even when a grass patch is marginally
      // outside pickup range. Its caller can skip it without a correction walk.
      if (!grass && !near(world.botPosition)) throw new Stop("没走到够得着的位置，我先停下了。");
      return world;
    }
    return;
  }
  async function plot(world: WorldSnapshot) {
    const hoe = world.inventorySummary.some((i) => /_hoe$/u.test(i.name) && i.count > 0);
    let missedRoute = false;
    for (const till of [false, true]) {
      if (till && (!hoe || !allowed("till_soil"))) break;
      if (till && !enough(14, 2, 0, 1))
        throw new Stop("这次任务的开垦或操作次数不够，我还没有动土。");
      const water = till ? await find(["water"], 20) : [];
      if (till && !water.length) break;
      const candidates = await find(till ? ["grass_block", "dirt"] : ["farmland"], till ? 16 : 32);
      for (const { position: p, name } of candidates) {
        if (!enough(till ? 12 : 8, till ? 2 : 1)) throw new Stop(insufficient);
        const irrigation = water.find(
          ({ position: w }) =>
            (w.y === p.y || w.y === p.y + 1) &&
            Math.abs(p.x - w.x) <= 4 &&
            Math.abs(p.z - w.z) <= 4,
        );
        if (till && !irrigation) continue;
        // A find result covers the base, not the space above. Observe the
        // latter within the same 8-block limit exposed to ordinary tools.
        if (local(world.botPosition, above(p)) && !open(await inspect(above(p)))) continue;
        const arrived = await approach(world, p, false);
        if (!arrived) {
          missedRoute = true;
          continue;
        }
        const walked = arrived !== world;
        world = arrived;
        if (!walked || open(await inspect(above(p)))) return { p, name, till, irrigation, world };
      }
    }
    if (missedRoute) throw new Stop("没找到能安全走到的空耕地，暂时没种下。");
    throw new Stop(
      "附近没找到光照足够的空耕地。" +
        (!hoe ? "我也没有锄头，没法开垦。" : "") +
        (!seeds(world) ? "还缺小麦种子。" : "") +
        (legacyReview ? "采收小麦前请在软件的「旧补种责任核对」页面核对记录。" : ""),
    );
  }
  try {
    const site = await plot(await snapshot());
    const { p, name, till, irrigation } = site;
    let world = site.world;
    const requiredChanges = till ? 2 : 1;
    if (!seeds(world) && allowed("dig_block")) {
      const patches = await find(grassNames, 16);
      for (const patch of patches.filter((b) => b.properties.half !== "upper").slice(0, 12)) {
        if (!enough(12, requiredChanges + 1)) break;
        const nearby = await approach(world, patch.position, true);
        if (!nearby) continue;
        world = nearby;
        if (seeds(world)) break;
        if (!besideGrass(world.botPosition, patch.position)) continue;
        const grass = await inspect(patch.position);
        if (!grass || grass.name !== patch.name || grass.properties.half === "upper") continue;
        if (!enough(11, requiredChanges + 1)) break;
        await act(
          { kind: "dig_block", position: grass.position, blockName: grass.name },
          world,
          undefined,
          grass,
        );
        // Server drops have a pickup delay. Allow inventory packets to arrive,
        // but never infer seed acquisition from a successful dig.
        await delay(800, undefined, { signal: controller.signal });
        world = await snapshot();
        if (seeds(world)) break;
      }
    }
    if (!seeds(world))
      throw new Stop(
        "没拿到小麦种子，给我一粒就能再试。" +
          (legacyReview ? "采收小麦取种前还需要在软件的「旧补种责任核对」页面核对记录。" : ""),
      );
    const arrived = await approach(world, p, false);
    if (!arrived) throw new Stop("找到一块空地，但没找到能安全走到旁边的路线。");
    const changed = "这块地或光照条件变了，我没有继续播种。";
    if ((await inspect(p))?.name !== name || !open(await inspect(above(p))))
      throw new Stop(changed);
    if (till) {
      if (!irrigation || (await inspect(irrigation.position))?.name !== "water")
        throw new Stop(changed);
      if (!enough(9, 2, 0, 1) || !seeds(arrived)) throw new Stop(insufficient);
      await act({ kind: "till_soil", position: p }, arrived);
      if ((await inspect(p))?.name !== "farmland" || !open(await inspect(above(p))))
        throw new Stop(changed);
    }
    if (!enough(5, 1)) throw new Stop(insufficient);
    const before = await snapshot();
    if (!seeds(before)) throw new Stop("背包里的小麦种子不在了，没能播种。");
    await act({ kind: "plant_crop", position: p, seedName }, before);
    const base = await inspect(p);
    const crop = await inspect(above(p));
    let after = await snapshot();
    if (crop?.name === "wheat" && seeds(after) === seeds(before) && enough(1, 0)) {
      // The block update and slot update may arrive in different server ticks.
      await delay(350, undefined, { signal: controller.signal });
      after = await snapshot();
    }
    if (
      base?.name !== "farmland" ||
      crop?.name !== "wheat" ||
      (trustedWheatAge(crop.properties.age) ?? 7) >= 7 ||
      seeds(after) !== seeds(before) - 1
    )
      throw new Stop("还没核实幼苗和种子数量，我先不重复播种。");
    return { status: "completed", reply: "种下一株小麦了，已经看到幼苗。要等它长熟才能收。" };
  } catch (error) {
    return {
      status: "stopped",
      reply: error instanceof Stop ? error.message : "没能核实农田或背包的状态，我先停下了。",
    };
  } finally {
    cancel();
    if (budget.checkLease(lease).ok) budget.end();
  }
}
