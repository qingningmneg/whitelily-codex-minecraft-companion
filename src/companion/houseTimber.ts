import { setTimeout as delay } from "node:timers/promises";
import type { Vec3 } from "../domain/types.js";
import { survivalPriority } from "../autonomy/survival.js";
import { loadedHostileWithin } from "../minecraft/mineflayerObservation.js";
import { horizontal } from "../resources/explorationRoute.js";
import { defaultSafetyLimits } from "../safety/safetyEngine.js";
import { describeHouseObstacle } from "./houseConstruction.js";
import type { HouseVoxel } from "./houseDesign.js";
import { planHouseMaterials, timberRadius } from "./houseMaterials.js";
import { loggingActions, runOwnerLogging, type TimberHazard } from "./ownerLogging.js";
import type { CutDecision, CutTarget, WorkshopSite } from "./loggingConsent.js";
import type { ScoutContext } from "./resourceExploration.js";
import type { HouseWoodTools } from "./houseWoodTools.js";
import type { HouseShelter } from "./houseShelter.js";
import { treeNearClearing } from "./timberCamp.js";
import type { HouseNight } from "./houseNight.js";
import type { TimberTrail } from "./timberTrail.js";

export const timberActions = [...loggingActions, "craft_item", "place_block"] as const;
export interface TimberApproval {
  /** One request per drawing. This is never authorization to act. */
  assistance?: {
    requestedLogs?: number;
    expectedStock?: { logs: number; planks: number; built: number };
  };
  askDetour?: (signal: AbortSignal, current: () => boolean) => Promise<CutDecision>;
  askWorkshop?: (
    kind: WorkshopSite,
    at: Vec3,
    signal: AbortSignal,
    current: () => boolean,
    remaining?: number,
    pickup?: boolean,
  ) => Promise<boolean>;
  trail?: TimberTrail;
  onTimberDrop?: (event: Record<string, unknown>) => void;
  woodTools?: HouseWoodTools;
  shelter?: HouseShelter;
  night?: HouseNight;
  confirm: (blocks: readonly CutTarget[], takeShelterNotice?: () => string) => Promise<CutDecision>;
  stillApproved: () => Promise<boolean>;
  onTimberHazard?: (hazard: TimberHazard) => void;
  onTimberApproach?: (trip: {
    from: Vec3;
    stop: Vec3;
    stand: Vec3;
    steps: number;
    legs: number;
    total: number;
  }) => void;
}

// The adapter reserves a destination before consuming each log. A free
// space of one to three planks in a stack cannot hold a recipe output.
function hasTimberRoom(
  inventory: readonly { name: string; count: number }[],
  incomingLogs: number,
  missingPlanks: number,
) {
  let free = 36 - inventory.length;
  let recipesInStacks = 0;
  let mergeLogs = 0;
  const logs: number[] = [];
  for (const item of inventory) {
    if (!Number.isSafeInteger(item.count) || item.count <= 0 || item.count > 64) return false;
    const name = item.name.replace(/^minecraft:/u, "");
    if (name === "oak_planks") recipesInStacks += Math.floor((64 - item.count) / 4);
    if (name === "oak_log") {
      mergeLogs += 64 - item.count;
      logs.push(item.count);
    }
  }
  free -= Math.ceil(Math.max(0, incomingLogs - mergeLogs) / 64);
  if (free < 0) return false;
  // Unknown pickup order: budget for the fullest stacks being consumed first.
  // Once delivered, the observation and adapter both use inventory.items() order.
  const recipes = Math.ceil(missingPlanks / 4);
  let stack = 0;
  let remaining = incomingLogs ? 64 : logs[0];
  for (let i = 0; i < recipes; i++) {
    if (!recipesInStacks) {
      if (!free) return false;
      free--;
      recipesInStacks = 16;
    }
    recipesInStacks--;
    if (remaining === undefined) return false;
    if (--remaining === 0) {
      free++;
      remaining = incomingLogs ? 64 : logs[++stack];
    }
  }
  return true;
}

export async function prepareHouseTimber(
  ctx: ScoutContext,
  origin: Vec3,
  blocks: readonly HouseVoxel[],
  approval: TimberApproval,
  progress: (message: string) => Promise<void>,
  onSiteCheck?: (built: number, missingLogs: number) => void,
): Promise<string | undefined> {
  const { taskController: tasks, taskLease, minecraft: mc, budget, executor } = ctx;
  const live = () => ctx.isCurrent() && !ctx.signal.aborted && tasks.isLeaseLive(taskLease);
  const stopped = "备料任务已停止，现场和背包会在续建时重新检查。";
  const limit = "本段备料额度已用完，说“继续建造”可接着备料。";
  if (
    !mc.journeyCell ||
    !live() ||
    budget.snapshot().active ||
    executor.isBusy() ||
    !timberActions.every(
      (k) =>
        tasks.current()?.disclosure.expectedActions.includes(k) &&
        tasks.allowsTaskAction(taskLease, k),
    )
  )
    return stopped;
  const read = (p: Vec3) => mc.journeyCell?.(p);
  const timberSite = {
    ...origin,
    radius: timberRadius(blocks),
    width: blocks.reduce((max, b) => Math.max(max, b.x + 1), 0),
    depth: blocks.reduce((max, b) => Math.max(max, b.z + 1), 0),
  };
  const observe = async () => {
    const w = await mc.snapshot(ctx.ownerUsername);
    const stock = (name: string) =>
      w.inventorySummary.reduce(
        (n, s) => n + (s.name.replace(/^minecraft:/u, "") === name ? s.count : 0),
        0,
      );
    const plan = planHouseMaterials(blocks, w.inventorySummary, origin, read);
    // A blocked or unreadable site is not proof that previous work disappeared.
    if (onSiteCheck && !plan.blocked && live()) onSiteCheck(plan.built, plan.gatherOakLogs);
    return {
      world: w,
      plan,
      logs: stock("oak_log"),
      planks: stock("oak_planks"),
    };
  };
  const shortSegment = (audit: ReturnType<typeof tasks.budgetSnapshot>) =>
    audit.limits.maxToolCalls - audit.toolCalls <
      Math.min(approval.woodTools?.ready ? 88 : 74, audit.limits.maxToolCalls) ||
    audit.blockChanges + 6 > audit.limits.maxBlockChanges;
  type Reading = Awaited<ReturnType<typeof observe>>;
  const harvestPause = ({ world, logs, plan }: Reading, extra: number) => {
    let reason: string;
    if (!(world.health > 8)) reason = "生命值不足";
    else if (!world.ownerPosition || !world.worldSpawn) reason = "无法核实主人或出生点";
    else if (loadedHostileWithin(world, world.botPosition, 24)) reason = "我周围 24 格内有敌对生物";
    else if (loadedHostileWithin(world, world.ownerPosition, 18))
      reason = "你周围 18 格内有敌对生物";
    else return;
    const shortage = plan.gatherOakLogs + extra;
    const audit = tasks.budgetSnapshot();
    const limited =
      plan.gatherOakLogs > 0
        ? shortSegment(audit)
        : plan.craftOakPlanks > 0 && audit.toolCalls >= audit.limits.maxToolCalls;
    return (
      "背包现有 " +
      logs +
      " 根橡木原木" +
      (shortage > 0 ? "，还需采集 " + shortage + " 根。" : "。") +
      (limited ? "本段备料额度已用完。" : "") +
      reason +
      "，已暂停备料，待重新核实安全。"
    );
  };
  // Report a verified transition only in the segment that performed it.
  // These notices are never used to grant consent or to decide whether to resume.
  let workshopUpdate = "";
  let shelterNotice = "";
  // The desktop note is independent. Only a manual prompt consumes the chat notice.
  const takeShelterNotice = () => {
    if (!live()) throw Error("stale shelter notice");
    const text = shelterNotice;
    shelterNotice = "";
    return text;
  };
  let pendingExtra: number | undefined;
  let phase = "读取施工现场和背包";
  const workshopReady = () =>
    !!(
      approval.night &&
      approval.woodTools?.ready &&
      approval.woodTools.active &&
      approval.woodTools.isCurrent() &&
      approval.shelter?.ready &&
      approval.shelter.active
    );
  const roomNotice = "背包放不下原木和合成的木板，先整理背包再说“继续建造”。";
  const roomForBoards = ({ world, plan }: Reading) => {
    const missing = plan.missing.oak_planks ?? 0;
    // When gathering is over, enough unused slots for the entire output
    // prove capacity even without crediting merges or consumed input slots.
    if (
      approval.assistance?.requestedLogs === undefined &&
      36 - world.inventorySummary.length >= Math.ceil(missing / 64) &&
      world.inventorySummary.every(
        ({ count }) => Number.isSafeInteger(count) && count >= 0 && count <= 64,
      )
    )
      return true;
    return hasTimberRoom(world.inventorySummary, 0, missing);
  };
  const handoffPause = (reading: Reading) => {
    const { world } = reading;
    const pause = harvestPause(reading, 0);
    if (pause) return pause;
    if (world.weather !== "clear" || !(world.timeOfDay >= 0 && world.timeOfDay < 9200))
      return "已保留图纸和材料。等白天天气晴好再说“继续建造”，我会重新检查现场。";
    if (!reading.plan.gatherOakLogs && !roomForBoards(reading)) return roomNotice;
  };
  // Re-evaluate this after asynchronous progress updates too. A final
  // conversion at dusk could otherwise consume the ten logs needed tonight.
  function stockedNight({ logs, plan, world }: Reading) {
    if (
      logs < 10 ||
      plan.built !== 0 ||
      plan.gatherOakLogs !== 0 ||
      world.timeOfDay < 9200 ||
      !approval.night ||
      !approval.woodTools?.ready ||
      !approval.shelter?.ready
    )
      return;
    if (!approval.woodTools.isCurrent() || !approval.woodTools.active)
      return "工作台授权失效或上次操作尚未核实，停止备料。";
    return approval.night.plan(ctx, world, timberSite, 0).then((night) => {
      if (!live()) return stopped;
      return (
        night ??
        "原木已经采齐，但天快黑了，附近没找到合适的过夜地点。暂不制板或施工，等天亮后再说“继续建造”。"
      );
    });
  }
  const canAdvance = ({ world, plan, logs, planks }: Reading) =>
    workshopReady() &&
    !plan.blocked &&
    plan.built === 0 &&
    plan.gatherOakLogs > 0 &&
    plan.gatherOakLogs <= 6 &&
    plan.craftOakPlanks === 64 &&
    logs - 16 >= plan.reserveOakLogs + 10 &&
    world.timeOfDay >= 0 &&
    world.timeOfDay < 9200 &&
    world.weather === "clear" &&
    // Mineflayer reports one item per occupied slot. Leave a second slot for pickup.
    world.inventorySummary.length <= 34 &&
    world.inventorySummary.every(
      ({ name, count }) => name && Number.isSafeInteger(count) && count > 0 && count <= 64,
    ) &&
    !harvestPause({ world, plan, logs, planks }, 0);
  async function craftBatch(reading: Reading, advance = false) {
    const { world, plan, logs, planks } = reading;
    const count = plan.craftOakPlanks;
    // A full bag is recoverable before the first click. Never start a partial
    // conversion that would freeze this drawing on an unavailable output slot.
    if (!advance && !roomForBoards(reading)) return roomNotice;
    await progress(
      "预留 " + plan.reserveOakLogs + " 根梁柱原木，正在合成 " + count + " 块橡木板。",
    );
    phase = "合成橡木板";
    if (
      advance &&
      (!(await approval.stillApproved()) ||
        !live() ||
        !(await approval.shelter?.protects(mc, world.ownerPosition)) ||
        !live())
    )
      return stopped;
    const safety = await ctx.safetyContextProvider();
    if (advance) {
      const fresh = await observe();
      if (
        !live() ||
        !canAdvance(fresh) ||
        fresh.logs !== logs ||
        fresh.planks !== planks ||
        fresh.plan.gatherOakLogs !== plan.gatherOakLogs ||
        fresh.world.ownerPosition?.x !== world.ownerPosition?.x ||
        fresh.world.ownerPosition?.y !== world.ownerPosition?.y ||
        fresh.world.ownerPosition?.z !== world.ownerPosition?.z
      )
        return stopped;
    } else {
      // The progress notification and safety query can both yield to pickups,
      // a changing site or a revoked approval, even without an owner handoff.
      if (!(await approval.stillApproved()) || !live()) return stopped;
      const fresh = await observe();
      if (!live()) return stopped;
      if (fresh.plan.blocked)
        return describeHouseObstacle(fresh.plan.blocked, fresh.plan.blockedName);
      const night = stockedNight(fresh);
      if (night) return night;
      const pause =
        approval.assistance?.requestedLogs !== undefined
          ? handoffPause(fresh)
          : harvestPause(fresh, 0);
      if (pause) return pause;
      if (fresh.plan.gatherOakLogs)
        return (
          "备料期间材料有变化，正屋还差 " +
          fresh.plan.gatherOakLogs +
          " 根橡木原木。已保留梁柱用料，说“继续建造”后我会重新核对并优先自采。"
        );
      if (
        fresh.logs !== logs ||
        fresh.planks !== planks ||
        fresh.plan.built !== plan.built ||
        fresh.plan.craftOakPlanks !== count ||
        fresh.plan.reserveOakLogs !== plan.reserveOakLogs
      )
        return "现场或背包数量有变化，未继续制板。说“继续建造”后我会按原图纸重新计算。";
      if (approval.assistance?.requestedLogs === undefined && !roomForBoards(fresh))
        return roomNotice;
    }
    if (!live() || budget.snapshot().active || executor.isBusy()) return stopped;
    const lease = budget.begin(taskLease, { allowedActions: ["craft_item"] });
    try {
      if (!budget.consume("craft_item", lease).ok) return limit;
      const valid = () => live() && budget.checkLease(lease).ok && (!advance || workshopReady());
      const result = await executor.execute(
        { kind: "craft_item", itemName: "oak_planks", count },
        {
          ...safety,
          taskLease,
          worldGeneration: ctx.worldGeneration,
          prepaidActionCosts: { toolCalls: 1, blockChanges: 0 },
        },
        { isLive: valid, timberInventory: true },
      );
      if (!valid()) return stopped;
      if (result.status !== "completed") {
        const after = await observe();
        approval.woodTools?.freeze();
        return (
          "合成 " +
          count +
          " 块木板未通过核验。原木 " +
          logs +
          " → " +
          after.logs +
          "，木板 " +
          planks +
          " → " +
          after.planks +
          "。已停止补采，请先核对背包和合成栏。"
        );
      }
      for (let i = 0; ; i++) {
        const after = await observe();
        if (!valid()) return stopped;
        if (after.logs === logs - count / 4 && after.planks === planks + count) break;
        if (i === 15) {
          approval.woodTools?.freeze();
          return "合成后木板和原木的数量不符，暂停以免重复消耗材料。";
        }
        await delay(80, undefined, { signal: ctx.signal });
      }
    } finally {
      if (budget.checkLease(lease).ok) budget.end();
    }
  }
  try {
    while (live()) {
      const reading = await observe();
      if (!live()) return stopped;
      const afterHarvest = pendingExtra === 0;
      if (pendingExtra !== undefined) {
        const pause = harvestPause(reading, pendingExtra);
        if (pause) return pause;
        pendingExtra = undefined;
      }
      const { world, plan, logs } = reading;
      if (!world.ownerPosition || !world.worldSpawn)
        return "看不到主人或出生点，暂时不能安全备料。";
      if (!(world.health > 8)) return "生命值不足，先暂停备料。等生命值恢复到 8 以上再继续建造。";
      if (survivalPriority(world) === "nearby_threat")
        return "8 格内有敌对生物，已暂停备料。等附近安全后再继续建造。";
      if (
        blocks.some(
          (b) =>
            horizontal(world.worldSpawn!, {
              x: origin.x + b.x,
              z: origin.z + b.z,
            }) <= defaultSafetyLimits.spawnProtectionRadius,
        )
      )
        return "施工区在出生点保护范围内，请重新选址。";
      if (plan.blocked)
        return (
          describeHouseObstacle(plan.blocked, plan.blockedName) +
          (plan.blockedName ? "请清理被占用的格子后" : "请确认安全后") +
          "说“继续建造”，我会重新检查。"
        );
      for (const block of blocks) {
        if (block.y !== 0) continue;
        const floor = {
          x: origin.x + block.x,
          y: origin.y,
          z: origin.z + block.z,
        };
        if (read(floor)?.name === block.block) continue;
        if (!read({ ...floor, y: floor.y - 1 })?.ground)
          return "地板下缺少稳固支撑，已暂停备料。请先补好地基，再说“继续建造”。";
      }
      // Keep the last harvest safe across delayed pickups and a fresh
      // "continue" after an unsuccessful survey. Both workshop milestones
      // belong to this draft. A stocked draft without them is unaffected.
      const night = stockedNight(reading);
      if (night) return await night;
      if (approval.assistance?.requestedLogs !== undefined && !plan.gatherOakLogs) {
        if (!(await approval.stillApproved()) || !live()) return stopped;
        const pause = handoffPause(reading);
        if (pause) return pause;
      }
      // Boards already crafted for the hut belong to that approved job.
      // Re-enter its own site and inventory checks before releasing the house.
      const resumeHut =
        approval.woodTools?.ready && approval.shelter?.started && !approval.shelter.ready;
      if (plan.ready && !resumeHut) return;
      const audit = tasks.budgetSnapshot();
      const left = audit.limits.maxToolCalls - audit.toolCalls;
      if (plan.gatherOakLogs > 0 || resumeHut) {
        const kit = approval.woodTools;
        if (kit && (!kit.isCurrent() || !kit.active))
          return "工作台授权失效或上次操作尚未核实，停止备料。";
        const shelter = approval.shelter;
        // The deficit shrinks both on deliveries and on a successful cut.
        // Only the exact stock accounted for by this draft can resume tool work.
        const requested = approval.assistance?.requestedLogs;
        const expected = approval.assistance?.expectedStock;
        const accounted =
          expected &&
          expected.logs === logs &&
          expected.planks === reading.planks &&
          expected.built === plan.built;
        if (
          requested !== undefined &&
          !resumeHut &&
          !accounted &&
          (plan.gatherOakLogs < requested ||
            (expected && (logs > expected.logs || reading.planks > expected.planks))) &&
          ((kit && !kit.ready) || (shelter && !shelter.ready))
        ) {
          // Keep partial deliveries for the house. Do not divert them into
          // the optional tools or temporary shelter during a split handoff.
          return (
            "正屋还差 " + plan.gatherOakLogs + " 根橡木原木。已留好现有材料，补齐后说“继续建造”。"
          );
        }
        // A new segment renews remaining quota, but cannot raise a lower
        // user limit. Check the whole workshop before gathering any wood.
        if (kit && shelter && (!kit.ready || !shelter.ready)) {
          const bench = kit.ready ? undefined : kit.segmentMinimum;
          const hut = shelter.ready ? undefined : shelter.segmentMinimum;
          const required = [
            [
              "操作次数",
              audit.limits.maxToolCalls,
              Math.max(bench?.calls ?? 0, hut?.calls ?? 0),
              "次",
            ],
            [
              "方块变更",
              audit.limits.maxBlockChanges,
              Math.max(bench?.changes ?? 0, hut?.changes ?? 0),
              "次",
            ],
            ["水平移动", audit.limits.maxHorizontalTravel, bench?.travel ?? 1, "格"],
          ] as const;
          const gaps = required
            .filter(([, cap, min]) => cap < min)
            .map(([name, cap, min, unit]) => name + " " + cap + "→至少 " + min + unit);
          if (gaps.length)
            return (
              "工作台和临时屋所需的上限不足。请在“新任务默认值”调整" +
              gaps.join("、") +
              "，保存后再说“继续建造”。"
            );
        }
        if (kit && !kit.ready && logs >= 8) {
          if (!shelter || !(await shelter.authorize(ctx, timberSite)))
            return "未取得临时屋和木门的独立确认，或主人周围的空地不安全。";
          if (!live()) return stopped;
          await progress(
            "背包现有 " +
              logs +
              " 根橡木原木。用其中 8 根制作临时工作台、木棍、5 把木斧和 3 扇门，随后收回工作台。",
          );
          const pause = await kit.prepare(ctx, { origin, ...timberSite });
          if (!pause) {
            if (kit.ready) {
              // HouseWoodTools verifies the entire conversion and table recovery.
              // Compare against the expected balance on the next fresh reading.
              if (accounted && approval.assistance)
                approval.assistance.expectedStock = {
                  logs: logs - 8,
                  planks: 1,
                  built: plan.built,
                };
              workshopUpdate += "已收回临时工作台，5 把木斧也做好了。";
            }
            continue;
          }
          if (pause !== "next-tree") return pause;
        }
        if (shelter && kit?.ready && !shelter.ready && (logs >= 6 || shelter.started)) {
          await progress("正在步行返回，先搭带门的临时屋。木门合上前会检查你的站位和出入口。");
          const pause = await shelter.build(ctx);
          if (pause) return pause;
          if (shelter.ready) shelterNotice = "临时屋已搭好，木门已关好。";
          continue;
        }
        const extra = kit && !kit.ready ? 13 : shelter && !shelter.ready ? 6 : 0;
        if (approval.night && kit?.ready && shelter?.ready) {
          const night = await approval.night.plan(ctx, world, timberSite, plan.gatherOakLogs);
          if (!live()) return stopped;
          if (night) return night;
        }
        const message =
          "背包现有 " + logs + " 根橡木原木，还需采集 " + (plan.gatherOakLogs + extra) + " 根。";
        if (audit.limits.maxToolCalls < 65)
          return (
            message + "请在设置中把每段操作次数上限调至至少 65 次，建议 128 次，再说“继续建造”。"
          );
        if (audit.limits.maxBlockChanges < 6)
          return message + "请在设置中允许每段至少改动 6 块，再说“继续建造”。";
        // Keep room for a second pickup check and a possible single dry
        // step at the trunk without increasing the user's segment limit.
        if (shortSegment(audit)) {
          // Only spend unused calls after a verified harvest in this task.
          // The next tree still needs a separate task and its own consent.
          if (
            !afterHarvest ||
            left < 1 ||
            !canAdvance(reading) ||
            !(await shelter?.protects(mc, world.ownerPosition))
          )
            return workshopUpdate + shelterNotice + message + limit;
          const failure = await craftBatch(reading, true);
          if (failure) return failure;
          pendingExtra = 0;
          continue;
        }
        const searchedBeforeDusk = world.timeOfDay < 9200;
        await progress(shelterNotice + message + "正在找附近的天然橡树。");
        if (!live()) return stopped;
        phase = "寻找并采集天然橡树";
        const result = await runOwnerLogging(
          "砍一棵橡树",
          {
            ...ctx,
            stillApproved: approval.stillApproved,
            ...(approval.onTimberHazard ? { onTimberHazard: approval.onTimberHazard } : {}),
            ...(approval.onTimberApproach ? { onTimberApproach: approval.onTimberApproach } : {}),
            ...(approval.trail ? { trail: approval.trail } : {}),
            ...(approval.onTimberDrop ? { onTimberDrop: approval.onTimberDrop } : {}),
            ...(kit?.ready ? { woodTools: kit, timberGoal: plan.gatherOakLogs } : {}),
            ...(approval.assistance && kit?.ready ? { gatherBeforeAsking: true as const } : {}),
            ...(kit && !kit.ready && logs > 0 ? { preferWorkshop: true } : {}),
            ...(approval.night &&
            kit?.ready &&
            shelter?.ready &&
            kit.remaining >= plan.gatherOakLogs + 10
              ? {
                  preferTimberRoot: (w, roots, survey) =>
                    treeNearClearing(mc, w, timberSite, roots, survey),
                }
              : {}),
            timberSite,
          },
          shelterNotice
            ? (targets) => approval.confirm(targets, takeShelterNotice)
            : approval.confirm,
        );
        if (!live()) return stopped;
        // Preserve the first stop reason even if the port becomes unavailable.
        // A late drop can change the count before this draft reaches the owner.
        if (result.status === "stopped" && result.pickupPending)
          return result.reply + "继续备料前我会重新核对库存和缺口。";
        if (result.timberExhausted && (!(await approval.stillApproved()) || !live()))
          return stopped;
        const after = await observe();
        if (!live()) return stopped;
        if (result.status !== "completed") {
          if (result.timberExhausted) {
            // A pause, refusal, missed pickup or unsafe route is not a supply request.
            // Count only the unfinished house. A fully supplied resume does not
            // need to start an optional logging workshop or make new axes.
            const { plan: remaining, world: current } = after;
            if (remaining.blocked)
              return describeHouseObstacle(remaining.blocked, remaining.blockedName);
            const pause = harvestPause(after, 0);
            if (pause) return pause;
            // A search can outlast daylight, even if no tree was cut. Use
            // the fresh deficit for the axe check and never reuse a grant.
            if (!remaining.gatherOakLogs) {
              const night = stockedNight(after);
              if (night) return await night;
              return "重新核对后，正屋所需的原木已经够了。说“继续建造”后我会复查现场。";
            }
            if (
              searchedBeforeDusk &&
              current.timeOfDay >= 9200 &&
              remaining.built === 0 &&
              after.logs >= 10 &&
              approval.night &&
              workshopReady()
            ) {
              const night = await approval.night.plan(
                ctx,
                current,
                timberSite,
                remaining.gatherOakLogs,
              );
              if (!live()) return stopped;
              if (night) return night;
            }
            const reason = result.reportedShortage
              ? "没找到能整棵采伐、恰好补齐的安全组合。"
              : result.reply;
            const need = remaining.gatherOakLogs;
            const message =
              reason + "背包现有 " + after.logs + " 根橡木原木，正屋还差 " + need + " 根橡木原木。";
            if (
              current.weather !== "clear" ||
              !(current.timeOfDay >= 0 && current.timeOfDay < 9200)
            )
              return message + "等白天天气晴好再说“继续建造”，我会重新找树。";
            if (!hasTimberRoom(current.inventorySummary, need, remaining.missing.oak_planks ?? 0))
              return message + roomNotice;
            if (approval.assistance?.requestedLogs !== undefined)
              return message + "进度已保留，说“继续建造”后我会再查背包和附近的树。";
            if (approval.assistance) {
              approval.assistance.requestedLogs = need;
              approval.assistance.expectedStock = {
                logs: after.logs,
                planks: after.planks,
                built: remaining.built,
              };
            }
            return (
              message +
              "能帮我补一下吗？在我身边按 Q 丢给我，等我捡到后说“继续建造”。我会先核对背包。"
            );
          }
          const shortage = after.plan.gatherOakLogs + extra;
          return (
            (result.approachStaged || result.approachLimited || result.approachLimitedWithHazard
              ? workshopUpdate + shelterNotice
              : "") +
            result.reply +
            " 背包现有 " +
            after.logs +
            " 根橡木原木" +
            (result.reportedShortage === shortage ? "。" : "，还需采集 " + shortage + " 根。") +
            (result.approachLimited ? "说“继续建造”后我会重新检查路线，砍树前会再问你。" : "")
          );
        }
        const cut = result.oakHarvest;
        if (
          approval.assistance?.requestedLogs !== undefined &&
          ((kit && !kit.ready) || (shelter && !shelter.ready)) &&
          cut &&
          cut.before === logs &&
          after.logs === logs + cut.logs &&
          after.planks === reading.planks &&
          !after.plan.blocked &&
          after.plan.built === plan.built &&
          after.plan.gatherOakLogs === plan.gatherOakLogs - cut.logs
        ) {
          approval.assistance.expectedStock = {
            logs: after.logs,
            planks: after.planks,
            built: after.plan.built,
          };
        }
        const pause = harvestPause(after, extra);
        if (after.logs <= logs)
          return pause
            ? "砍树后没有核实新增原木。" + pause
            : "砍树后没有核实新增原木，先检查掉落物。";
        if (pause) return pause;
        pendingExtra = extra;
        continue;
      }
      const count = plan.craftOakPlanks;
      if (!count)
        return (
          "还缺 " +
          Object.entries(plan.missing)
            .map(([name, n]) => name + " × " + n)
            .join("、") +
          "。"
        );
      if (left < 1) return limit;
      const failure = await craftBatch(reading);
      if (failure) return failure;
    }
    return stopped;
  } catch {
    return live() ? phase + "时无法核实当前状态，已保留进度。" : stopped;
  }
}
