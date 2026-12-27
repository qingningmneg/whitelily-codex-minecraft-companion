import { setTimeout as delay } from "node:timers/promises";
import { recallStatus } from "../diagnostics/supportEvents.js";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { ORE_TOOL_REQUIRED } from "../minecraft/oreGuard.js";
import { survivalPriority } from "../autonomy/survival.js";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import {
  horizontal,
  pathCharge,
  sameCell,
  splitPath,
  walkingCell,
} from "../resources/explorationRoute.js";
import type { ScoutContext } from "./resourceExploration.js";
import type { CutDecision } from "./loggingConsent.js";
import { runOwnerFollow } from "./ownerFollow.js";
import { recallFailureMessage } from "./ownerRecall.js";
import {
  selectOreBatch,
  scoutOreBatch,
  miningSidestep,
  approachOreTarget,
  selectOreTarget,
  recheckOreTarget,
  type OreKind,
  type OreScanDiagnostics,
  type OreTarget,
} from "./oreTarget.js";

const locateActions = ["get_state", "find_blocks", "inspect_block", "look_at"] as const;
const mineActions = [...locateActions, "move_to", "equip_item", "dig_block"] as const;
const surveyActions = [...mineActions, "follow_owner"] as const;
const threatStop = "暂停期间发现附近有怪物，这批矿我没有挖。等安全后请重新叫我挖矿。";
const minerals = new Map<string, OreKind>([
  ["", "any"],
  ["煤", "coal"],
  ["煤炭", "coal"],
  ["铁", "iron"],
  ["铜", "copper"],
  ["红石", "redstone"],
  ["金", "gold"],
  ["青金石", "lapis"],
  ["钻石", "diamond"],
  ["绿宝石", "emerald"],
  ["石英", "quartz"],
  ["下界石英", "quartz"],
  ["下界金", "nether_gold"],
  ["远古残骸", "ancient_debris"],
]);
// Interpret a shortage only alongside a complete mining request. A shortage,
// a conflicting ore or another clause by itself never instructs the bot to dig.
function miningInvitation(line: string) {
  // In cave chat, 他 often stands in for 它. Resolve it only when a single named
  // ore and an explicit instruction occur together, never from an older turn.
  const pointed =
    /^(?:(?:我|你)?(?:面前|眼前|旁边|脚边)|这里|这儿|这边|那里|那边|附近|周围|周边|矿洞里)(?:有|是)(一块|1块|这块|几块|一些|一片)?((?:深层)?[一-龥]{1,5}?矿石?|远古残骸)[，,。；;]?(?:请你?|你)?(?:帮我|替我)?(?:把|将)(?:它|他)们?(?:全都|全部|都)?(?:开采|挖掘|采集|挖|采)(?:下来|出来|掉|完|走)?了?[吧啊呀呗]?$/u.exec(
      line,
    );
  if (pointed) {
    const kind = pointed[2]!.replace(/^深层/u, "").replace(/矿石?$/u, "");
    if (kind && minerals.has(kind)) {
      const single = /^(?:一|1|这)块$/u.test(pointed[1] ?? "");
      return "挖" + (single ? "一块" : "") + pointed[2];
    }
  }
  const parts = line.split(/[，,。；;]/u);
  if (parts.length !== 2) return line;
  for (const [request, need] of [
    [parts[0]!, parts[1]!],
    [parts[1]!, parts[0]!],
  ] as const) {
    if (
      !/^(?:咱们|咱俩|我们俩?|陪我|帮我|跟我|和我|请你|你)?(?:一起|一块儿?)?去?挖(?:点|一些|些)?矿石?[吧啊呀呗]?$/u.test(
        request,
      )
    )
      continue;
    const m =
      /^(?:现在|最近|目前)?(?:我|咱们|我们)?(?:现在|目前)?(?:有点|有些|还|比较)?(?:缺少?|需要)(?:一点|点|一些|些)?([一-龥]{1,6}?)(?:矿石?)?了?$/u.exec(
        need,
      );
    if (m && minerals.has(m[1]!)) return "只挖" + m[1] + "矿";
  }
  return line;
}
export function miningRequest(text: string) {
  if (text.length > 80 || /[\p{Cc}\u2028\u2029]/u.test(text)) return;
  let line = miningInvitation(
    text
      .trim()
      .replace(/ /gu, "")
      .replace(/^(?:白百合|WhiteLily)[,，]?/iu, "")
      .replace(/[。!！]+$/u, ""),
  )
    .replace(
      /^(?:我)?(?:给|递给|送给)你(?:一?[把个])?(?:(?:下界合金|钻石|铁|石|金|木)制?)?[稿镐]子?[,，。]/u,
      "",
    )
    .replace(
      /^(?:请你?|你|麻烦你?)?(?:现在|先|已经可以|一直|持续|继续)?(?:帮我|替我|陪我|和我|跟随我|跟着?我|咱们|咱俩|我们俩?)?(?:一起|一块儿?)?去?(?:一直|持续|继续)?/u,
      "",
    )
    .replace(/^(?:只|仅|专门|专心)(?=挖|开采|采集)/u, "")
    .replace(/(?:吧|呗|呀|啊|了)?[。!！]*$/u, "");
  // Keep object-first requests on the same preview / consent path. Capture
  // only one object, then use the normal mineral and quantity checks below.
  const objectFirst =
    /^(把|将)?((?:(?:我|你)?(?:面前|眼前|旁边|脚边)|这里|这儿|这边|那里|那边|附近|周围|周边|矿洞里)的?)?((?:这|那)?(?:一|1|二十五|三十|2[5-9]|30)?块|[这那](?:些|片|几块|一片))?([一-龥]{1,9}?)(?:全都|全部|都)?(?:开采|挖掘|采集|挖|采)(?:下来|出来|掉|完|走)?了?$/u.exec(
      line,
    );
  if (objectFirst && (objectFirst[1] || objectFirst[2])) {
    const scope = objectFirst[3] ?? "";
    const count = /块$/u.test(scope) && !scope.includes("几") ? scope : "";
    line = "挖" + count + objectFirst[4];
  }
  const quantity =
    /^(?:开始挖|开采|采集|挖掘|挖)(?:附近的?|周围的?)?(?:这|那)?(一|1|二十五|三十|2[5-9]|30)块/u.exec(
      line,
    );
  const single = /(?:[这那一1]块|一次|一处|最近的那块)/u.test(line);
  const maximum =
    quantity?.[1] === "二十五"
      ? 25
      : quantity?.[1] === "三十"
        ? 30
        : quantity
          ? Number(quantity[1]) || 1
          : 30;
  if (quantity) line = line.replace(/(?:这|那)?(?:一|1|二十五|三十|2[5-9]|30)块/u, "一块");
  line = line.replace(/这块|那块/u, "一块").replace(/^(挖|开采|挖掘|采集)一块$/u, "$1一块矿石");
  const m =
    /^(开始挖|开采|采集|挖掘|挖|锁定|定位|瞄准|看向|找一?下|找找|寻找|搜索|找)(?:一?点|一些|些|一块|一下|一处|个)?(?:离你最近|最近|附近|周围|周边|矿洞里|这里|能看到|露出|裸露)?的?(?:一块|一处)?([一-龥]{0,8}?)((?:矿石?)?)$/u.exec(
      line,
    );
  if (!m || (!m[2] && !m[3])) return;
  const deepOnly = m[2]!.startsWith("深层");
  const kind = minerals.get(m[2]!.replace(/^深层/u, ""));
  if (
    deepOnly &&
    (!m[3] || kind === "quartz" || kind === "nether_gold" || kind === "ancient_debris")
  )
    return;
  if (!kind || (!m[3] && /^(铁|铜|金|煤)$/u.test(m[2]!) && !/挖|开采/u.test(m[1]!))) return;
  const dig = /挖|开采|采集/u.test(m[1]!);
  const continuous = dig && !single;
  return {
    kind,
    dig,
    deepOnly,
    continuous,
    maximum: continuous ? maximum : 1,
    actions: continuous ? surveyActions : dig ? mineActions : locateActions,
  };
}
export const mineAssent =
  /^(?:(?:你)?(?:已经)?(?:可以)?(?:开始|继续)挖了?|挖吧|这批也挖吧|都挖吧|挖这批吧)[吧呀啊]?[!！。]?$/u;
const drops: Record<string, [string, string]> = {
  iron_ore: ["raw_iron", "粗铁"],
  gold_ore: ["raw_gold", "粗金"],
  copper_ore: ["raw_copper", "粗铜"],
  coal_ore: ["coal", "煤炭"],
  redstone_ore: ["redstone", "红石粉"],
  lapis_ore: ["lapis_lazuli", "青金石"],
  diamond_ore: ["diamond", "钻石"],
  emerald_ore: ["emerald", "绿宝石"],
  nether_gold_ore: ["gold_nugget", "金粒"],
  nether_quartz_ore: ["quartz", "下界石英"],
  ancient_debris: ["ancient_debris", "远古残骸"],
};
function gain(before: WorldSnapshot, after: WorldSnapshot, target: OreTarget) {
  const drop = drops[target.blockName.replace(/^deepslate_/u, "")];
  const count = (w: WorldSnapshot, n: string) =>
    w.inventorySummary
      .filter(
        (i) =>
          i.name.replace(/^minecraft:/u, "") === n && Number.isSafeInteger(i.count) && i.count > 0,
      )
      .reduce((a, i) => a + i.count, 0);
  for (const [id, label] of [...(drop ? [drop] : []), [target.blockName, target.label] as const]) {
    const n = count(after, id) - count(before, id);
    if (n > 0) return { n, label };
  }
}
function receipt(before: WorldSnapshot, after: WorldSnapshot, target: OreTarget) {
  const got = gain(before, after, target);
  if (got)
    return "挖下了这块" + target.label + "，背包里新增了 " + got.n + " 个" + got.label + "。";
}
type Kind = (typeof surveyActions)[number];
class Halt extends Error {}
const stopped = (reply: string) => ({ status: "stopped" as const, reply });
const completed = (reply: string) => ({ status: "completed" as const, reply });
const stale = "这次采矿已停止。";
const noPreview =
  "这次没能发出矿石标记，我没有开挖。请检查游戏里的 Bridge 和 Bloom 是否启用，重新连接后再试。";
const changed = "矿石或周围情况变了，我没有改挖其他方块。";
const guestJoined = "有其他玩家加入，我已取消这批采矿。想继续的话，请重新告诉我挖哪种矿。";
const limit = "剩余的操作次数、方块或移动额度不够，我先停下。";

type MiningContext = ScoutContext & { stillApproved?: () => Promise<boolean> };
type Confirm = (targets: readonly OreTarget[], label: string) => Promise<CutDecision>;
type Recovery = Parameters<typeof runOwnerFollow>[2];
const tally = (items: Map<string, number>) =>
  [...items].map(([item, n]) => n + " 个" + item).join("、");
const names = (targets: readonly OreTarget[]) => {
  if (targets.length === 1) return targets[0]!.label;
  const counts = new Map<string, number>();
  for (const t of targets) counts.set(t.label, (counts.get(t.label) ?? 0) + 1);
  return [...counts].map(([label, n]) => label + "×" + n).join("、");
};
export async function runOwnerMining(
  text: string,
  ctx: MiningContext,
  confirm: Confirm,
  recovery: Recovery,
) {
  const command = miningRequest(text);
  if (command)
    ctx.trace?.("mining_request", {
      ore: command.kind,
      deepOnly: command.deepOnly,
      dig: command.dig,
      continuous: command.continuous,
      maximum: command.maximum,
    });
  if (!command?.continuous) {
    const single = await mineOnce(text, ctx, confirm);
    return single.status === "waiting" ? stopped(single.reply) : single;
  }
  const { minecraft: mc, ownerUsername, signal } = ctx;
  const live = () =>
    !signal.aborted && ctx.isCurrent() && ctx.taskController.isLeaseLive(ctx.taskLease);
  let announced = "";
  const scout = { recovery, denied: false, batch: 1 };
  try {
    while (live()) {
      const round = await mineOnce(text, ctx, confirm, scout);
      ctx.trace?.("ore_round", { status: round.status, batch: scout.batch });
      if (!live()) break;
      if (round.status === "stopped") return round;
      if (round.status === "completed") {
        scout.batch++;
        await recovery.notify(round.reply);
        announced = "";
        await delay(350, undefined, { signal });
        continue;
      }
      if (!mc.followPositions) return stopped(round.reply);
      if (announced !== round.reply) {
        await recovery.notify(
          round.reply + "我会继续跟着你，发现新矿会先核实。说“停止挖矿”就结束。",
        );
        announced = round.reply;
      }
      const ownerStart = mc.followPositions(ownerUsername)?.owner;
      const until = Date.now() + (round.occupied ? 10000 : 30000);
      while (live()) {
        const pair = mc.followPositions(ownerUsername);
        if (
          !pair ||
          horizontal(pair.bot, pair.owner) > 3.2 ||
          Math.abs(pair.bot.y - pair.owner.y) > 2
        ) {
          const followed = await runOwnerFollow(ctx, async () => {}, recovery, true);
          if (followed.status !== "completed") return followed;
          break;
        }
        if (
          !ownerStart ||
          horizontal(pair.owner, ownerStart) >= (round.occupied ? 0.2 : 2) ||
          Math.abs(pair.owner.y - ownerStart.y) > 1 ||
          Date.now() >= until
        )
          break;
        await delay(300, undefined, { signal });
      }
    }
  } catch {
    /* Cancelled follow and observation failures must not resume digging. */
  }
  return stopped(stale);
}

// A tool turn ends at the batch boundary. All turns share the same task
// controller, live cancellation state and cumulative owner-defined limits.
async function mineOnce(
  text: string,
  ctx: MiningContext,
  confirm: Confirm,
  scout?: { recovery: Recovery; denied: boolean; batch: number },
) {
  const batch = scout?.batch ?? 1;
  const command = miningRequest(text);
  const { minecraft: mc, taskController: tasks, taskLease, executor, budget } = ctx;
  const task = tasks.current();
  if (
    !command ||
    !task ||
    !ctx.isCurrent() ||
    !tasks.isLeaseLive(taskLease) ||
    budget.snapshot().active ||
    executor.isBusy() ||
    task.disclosure.resourceGoal ||
    task.constraints?.walkDestination ||
    !command.actions.every(
      (k) => task.disclosure.expectedActions.includes(k) && tasks.allowsTaskAction(taskLease, k),
    )
  )
    return stopped(stale);
  const lease = budget.begin(taskLease, { allowedActions: command.actions });
  const cancel = new AbortController();
  const unsubscribe = budget.onInvalidated(() => cancel.abort());
  const signal = AbortSignal.any([ctx.signal, cancel.signal]);
  const live = () =>
    !signal.aborted &&
    ctx.isCurrent() &&
    tasks.isLeaseLive(taskLease) &&
    budget.checkLease(lease).ok;
  const check = () => {
    if (!live()) throw new Halt(stale);
  };
  const enough = (calls: number, changes = 0, travel = 0) => {
    const b = tasks.budgetSnapshot();
    return (
      b.toolCalls + calls <= b.limits.maxToolCalls &&
      b.blockChanges + changes <= b.limits.maxBlockChanges &&
      b.horizontalTravel + travel <= b.limits.maxHorizontalTravel
    );
  };
  function charge(kind: Kind, travel = 0) {
    check();
    const blocks = kind === "dig_block" ? 1 : 0;
    if (
      !tasks.allowsTaskAction(taskLease, kind) ||
      !enough(1, blocks, travel) ||
      !budget.consume(kind, lease, { blockChanges: blocks, horizontalTravel: travel }).ok
    )
      throw new Halt(limit);
    if (travel) budget.recordHorizontalTravel(travel);
  }
  async function snapshot() {
    charge("get_state");
    return observe();
  }
  async function observe() {
    check();
    const world = await mc.snapshot(ctx.ownerUsername);
    check();
    if (!(world.health > 0) || survivalPriority(world) === "nearby_threat")
      throw new Halt("附近有危险，我先停下。");
    return world;
  }
  const selection = (world: WorldSnapshot) => ({
    onOreScan: (data: OreScanDiagnostics) => ctx.trace?.("ore_scan", { ...data, batch }),
    world,
    kind: command.kind,
    deepOnly: command.deepOnly,
    readonly: !command.dig,
    minecraft: mc,
    signal,
    check,
    charge: (kind: "inspect_block" | "find_blocks") => {
      // Neighbor reads are local cache probes within a charged scan or
      // per-block validation. Keep checking cancellation on every probe.
      if (command.continuous && kind === "inspect_block") check();
      else charge(kind);
    },
  });
  async function validate(world: WorldSnapshot, target: OreTarget) {
    const result = await recheckOreTarget(selection(world), target);
    check();
    if (
      result.status !== "ready" ||
      result.target.pickaxe !== target.pickaxe ||
      result.target.blockName !== target.blockName ||
      !sameCell(target.position, result.target.position)
    )
      throw new Halt(result.status === "none" ? result.reply : changed);
  }
  const safetyFor = async (world: WorldSnapshot, target: OreTarget) => {
    check();
    const safety = await ctx.safetyContextProvider();
    check();
    const p = target.position;
    if (!safety.spawn || horizontal(safety.spawn, p) <= 16)
      throw new Halt("这里受出生点保护或出生点尚未确认，我先不挖。");
    const action = { kind: "dig_block", position: p, blockName: target.blockName } as const;
    if (!command.continuous) charge("inspect_block");
    const block = await mc.inspectBlock(p);
    check();
    if (
      !block ||
      !sameCell(block.position, p) ||
      block.name !== target.blockName ||
      !mc.canSeeTarget?.(p)
    )
      throw new Halt(changed);
    const plan = validateBlockPlan({
      actions: [action],
      allowedActions: ["dig_block"],
      allowedDigMaterials: [block.name],
      allowedPlaceMaterials: [],
      trustedBlocks: [block],
      snapshot: world,
      safetyContext: safety,
      authorization: { center: p, maxHorizontalDistance: 0, minY: p.y, maxY: p.y },
      maxBlockChanges: 1,
    });
    if (!plan.ok) throw new Halt("矿石附近有人或目标不安全，我先不挖。");
    return safety;
  };
  const approved = new Set<OreTarget>();
  const mainHand = () => mc.currentMainHand?.()?.replace(/^minecraft:/u, "");
  async function act(
    world: WorldSnapshot,
    action: Extract<GameAction, { kind: Kind }>,
    corridor?: Vec3[],
    target?: OreTarget,
  ) {
    check();
    if (action.kind === "dig_block" && ctx.stillApproved && !(await ctx.stillApproved()))
      throw new Halt("自动挖矿已关闭，我已停止开采。");
    check();
    const safety =
      action.kind === "dig_block" && target
        ? await safetyFor(world, target)
        : await ctx.safetyContextProvider();
    check();
    if (action.kind === "dig_block" && (!target || !approved.has(target))) throw new Halt(changed);
    if (target && mc.currentMainHand && mainHand() !== target.pickaxe)
      throw new Halt(ORE_TOOL_REQUIRED);
    const travel = corridor ? pathCharge(corridor) : 0;
    if (
      corridor &&
      !sameCell(walkingCell(mc, safety.botPosition ?? world.botPosition), corridor[0]!)
    )
      throw new Halt(changed);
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
      {
        isLive: live,
        ...(corridor ? { corridor } : {}),
        ...(target
          ? {
              takeOrePickaxe: (p: Vec3, name: string) => {
                if (
                  !live() ||
                  target.blockName !== name ||
                  !sameCell(target.position, p) ||
                  !approved.delete(target)
                )
                  return;
                return target.pickaxe;
              },
            }
          : {}),
      },
    );
    check();
    if (result.status === "failed" && result.reason.includes(ORE_TOOL_REQUIRED))
      throw new Halt(ORE_TOOL_REQUIRED);
    if (result.status !== "completed")
      throw new Halt(
        action.kind === "move_to"
          ? "我没能安全走到矿石旁。"
          : action.kind === "equip_item"
            ? "没能拿起合适的镐，我没有开挖。"
            : action.kind === "look_at"
              ? "暂时无法面向这块矿石。"
              : "没能核实开采结果，我不会重复挖。",
      );
  }
  async function walk(world: WorldSnapshot, path: readonly Vec3[]) {
    for (const leg of splitPath(path)) {
      const position = leg.at(-1)!;
      await act(world, { kind: "move_to", position }, leg);
      world = await snapshot();
      if (!sameCell(position, walkingCell(mc, world.botPosition)))
        throw new Halt("没能到达矿石旁的落脚点。");
    }
    return world;
  }
  let progress = "";
  let removed = false;
  const missing =
    "矿石已经挖下，但没在背包里确认新增掉落物。可能是背包已满、关闭了方块掉落，或游戏里还没有新版 Bridge。我不会再走过去捡。";
  try {
    let world = await snapshot();
    if (command.continuous) {
      const initial = tasks.budgetSnapshot();
      // One bounded survey over the local chunk cache. Each subsequent
      // transaction charges a fresh area check plus the physical break.
      // Movement, equipment and looking are separate charged actions.
      const max = Math.min(
        command.maximum,
        initial.limits.maxBlockChanges - initial.blockChanges,
        Math.floor((initial.limits.maxToolCalls - initial.toolCalls - 6) / 2),
      );
      if (max < 1) return stopped(limit);
      const survey = await scoutOreBatch(selection(world), max);
      let group = survey.group;
      const view = survey.view;
      check();
      if (view && "path" in view && enough(5, 0, pathCharge(view.path))) {
        world = await walk(world, view.path);
        group = await selectOreBatch(selection(world), max);
        check();
      } else if (
        view &&
        "owner" in view &&
        scout &&
        !scout.denied &&
        mc.teleportToOwner &&
        mc.followPositions &&
        enough(6)
      ) {
        // A nearby owner may be on the other side of an impassable ledge.
        // Use only the existing authorized owner recall, never an ore coordinate.
        const { recovery } = scout;
        await executor.waitForIdle();
        check();
        if (await recovery.prepare(signal)) {
          check();
          world = await snapshot();
          const pair = mc.followPositions(ctx.ownerUsername);
          const gap = pair ? horizontal(pair.owner, pair.bot) : 0;
          if (
            pair &&
            !executor.isBusy() &&
            gap > 1 &&
            gap <= 6 &&
            sameCell(walkingCell(mc, pair.bot), walkingCell(mc, world.botPosition)) &&
            Math.floor(pair.owner.x) === Math.floor(view.owner.x) &&
            Math.floor(pair.owner.z) === Math.floor(view.owner.z) &&
            enough(4, 0, gap) &&
            Math.abs(pair.owner.y - view.owner.y) < 0.1 &&
            horizontal(pair.owner, view.owner) < 0.15 &&
            tasks.allowsTaskAction(taskLease, "follow_owner")
          ) {
            charge("follow_owner", gap);
            recovery.reserve();
            ctx.trace?.("ore_recall", { status: "attempt", batch });
            try {
              await mc.teleportToOwner(ctx.ownerUsername, signal);
            } catch (error) {
              ctx.trace?.("ore_recall", { status: recallStatus(error), batch });
              check();
              if (!(error instanceof Error) || error.message !== "OWNER_TELEPORT_DENIED")
                return {
                  status: "waiting" as const,
                  reply: recallFailureMessage(error),
                  occupied: true,
                };
              scout.denied = true;
              await recovery.notify(
                recallFailureMessage(error) +
                  "这里走不过去，我只能标记当前看得见、够得着的矿。你可以带我换个位置再看。",
              );
            }
            check();
            if (!scout.denied) await delay(350, undefined, { signal });
            world = await snapshot();
            if (
              !scout.denied &&
              (!world.ownerPosition ||
                horizontal(world.botPosition, world.ownerPosition) > 2 ||
                Math.abs(world.botPosition.y - world.ownerPosition.y) > 2)
            )
              return stopped("还没确认回到你身边，我先停下。");
            if (!scout.denied) {
              ctx.trace?.("ore_recall", { status: "completed", batch });
              await recovery.notify("刚才被挡住了，我已回到你身边，重新看一下这片矿。");
            }
          }
          group = await selectOreBatch(selection(world), max);
          check();
        }
      }
      if (group.status === "none" && group.occupied?.self) {
        const path = await miningSidestep(selection(world), group.occupied.position);
        check();
        if (path) {
          world = await walk(world, path);
          group = await selectOreBatch(selection(world), max);
          check();
        }
      }
      if (group.status === "none") {
        ctx.trace?.("ore_selection", { batch, targets: 0, reason: group.reason });
        if (group.reason === "tool" || group.reason === "changed") return stopped(group.reply);
        if (scout?.denied && (group.reason === "hidden" || group.reason === "path"))
          return {
            status: "waiting" as const,
            reply:
              "还有矿被挡住了，我没法传送过去。请带我绕到能看清矿石的位置，或检查局域网命令权限。",
            occupied: true,
          };
        return { status: "waiting" as const, reply: group.reply, occupied: !!group.occupied };
      }
      const safety = await ctx.safetyContextProvider();
      check();
      const spawn = safety.spawn;
      const targets = group.targets.filter((t) => spawn && horizontal(spawn, t.position) > 16);
      ctx.trace?.("ore_selection", {
        batch,
        targets: targets.length,
        protectedCount: group.targets.length - targets.length,
      });
      if (!targets.length) return stopped("这里受出生点保护或出生点尚未确认，我先不挖。");
      const face = targets[0]!.position;
      await act(world, {
        kind: "look_at",
        position: { x: face.x + 0.5, y: face.y + 0.5, z: face.z + 0.5 },
      });
      if (!enough(targets.length * 2 + 1, targets.length)) return stopped(limit);
      const answer = await confirm(structuredClone(targets), names(targets));
      ctx.trace?.("ore_decision", { batch, status: answer, targets: targets.length });
      check();
      if (answer === "unavailable") return stopped(noPreview);
      if (answer === "unsafe") return stopped(threatStop);
      if (answer === "population") return stopped(guestJoined);
      if (answer !== "allowed")
        return stopped(
          answer === "timeout"
            ? "等了 45 秒没有确认，我已停止采矿。"
            : answer === "denied"
              ? "好，已取消，不挖这批矿了。"
              : "矿石或标记变了，我已取消这批采矿。",
        );
      for (const target of targets) approved.add(target);
      const bag = new Map<string, number>();
      let equipped: string | undefined;
      let total = 0;
      const report = () => "这批挖了 " + total + " 块，背包新增 " + tally(bag) + "。";
      for (const target of targets) {
        check();
        if (
          !enough(2 + ((mc.currentMainHand ? mainHand() : equipped) === target.pickaxe ? 0 : 1), 1)
        )
          throw new Halt(limit);
        charge("inspect_block");
        world = await observe();
        const next = await approachOreTarget(selection(world), target);
        check();
        if (next.status === "none") throw new Halt(next.reply);
        if (next.status === "approach") world = await walk(world, next.path);
        if ((mc.currentMainHand ? mainHand() : equipped) !== target.pickaxe) {
          await act(world, { kind: "equip_item", itemName: target.pickaxe, destination: "hand" });
          equipped = target.pickaxe;
        }
        const before = await observe();
        await validate(before, target);
        await act(
          before,
          { kind: "dig_block", position: target.position, blockName: target.blockName },
          undefined,
          target,
        );
        const remaining = await mc.inspectBlock(target.position);
        check();
        if (
          !remaining ||
          !sameCell(target.position, remaining.position) ||
          !["air", "cave_air", "void_air"].includes(remaining.name)
        )
          throw new Halt("没能确认方块已挖下，我先停下，不再重复挖。");
        removed = true;
        for (let i = 0; i < 5; i++) {
          if (i) await delay(250, undefined, { signal });
          const got = gain(before, await observe(), target);
          if (got) {
            bag.set(got.label, (bag.get(got.label) ?? 0) + got.n);
            removed = false;
            total++;
            ctx.trace?.("ore_receipt", { batch, mined: total, gained: got.n, status: "completed" });
            progress = report();
            break;
          }
        }
        if (removed) throw new Halt(missing);
      }
      return completed(report());
    }
    const selected = await selectOreTarget(selection(world));
    ctx.trace?.(
      "ore_selection",
      selected.status === "none"
        ? { batch, targets: 0, reason: selected.reason }
        : { batch, targets: 1 },
    );
    check();
    if (selected.status === "none") return stopped(selected.reply);
    const target = selected.target;
    if (selected.status === "approach") {
      if (!command.dig) return stopped("附近没有能直接看到的目标。");
      world = await walk(world, selected.path);
      await validate(world, target);
    }
    const { x, y, z } = target.position;
    await act(world, { kind: "look_at", position: { x: x + 0.5, y: y + 0.5, z: z + 0.5 } });
    if (!command.dig) {
      await validate(await snapshot(), target);
      const p = world.botPosition;
      const gap = Math.round(Math.hypot(x + 0.5 - p.x, y + 0.5 - p.y - 1.62, z + 0.5 - p.z));
      return completed("我正看向约 " + gap + " 格外的" + target.label + "，没有开挖。");
    }
    await safetyFor(world, target);
    if (!target.pickaxe || !enough(21, 1)) return stopped(limit);
    const answer = await confirm([structuredClone(target)], target.label);
    ctx.trace?.("ore_decision", { batch, status: answer, targets: 1 });
    check();
    if (answer === "unavailable") return stopped(noPreview);
    if (answer === "unsafe") return stopped(threatStop);
    if (answer === "population") return stopped(guestJoined);
    if (answer !== "allowed")
      return stopped(
        answer === "timeout"
          ? "等了 45 秒还没有确认，这块矿石不挖了。"
          : answer === "denied"
            ? "好，已取消，我不会挖这块矿石。"
            : "矿石或预览状态变了，已取消。",
      );
    approved.add(target);
    world = await snapshot();
    await validate(world, target);
    await act(world, { kind: "equip_item", itemName: target.pickaxe, destination: "hand" });
    const before = await snapshot();
    await validate(before, target);
    if (!enough(4, 1)) return stopped(limit);
    await act(
      before,
      { kind: "dig_block", position: target.position, blockName: target.blockName },
      undefined,
      target,
    );
    charge("inspect_block");
    const after = await mc.inspectBlock(target.position);
    check();
    if (
      !after ||
      !sameCell(after.position, target.position) ||
      !["air", "cave_air", "void_air"].includes(after.name)
    )
      return stopped("还没有核实矿石已挖下，我不再重复操作。");
    removed = true;
    // The integrated server routes actual ore loot into this inventory.
    // No post-break movement, fallback collection or synthetic grant.
    for (let i = 0; i < 5 && enough(1); i++) {
      if (i) await delay(250, undefined, { signal });
      const got = receipt(before, await snapshot(), target);
      if (got) {
        ctx.trace?.("ore_receipt", { batch, mined: 1, status: "completed" });
        return completed(got);
      }
    }
    ctx.trace?.("ore_halt", { batch, reason: "missing_drop" });
    return stopped(missing);
  } catch (error) {
    ctx.trace?.("ore_halt", {
      batch,
      reason: removed
        ? "missing_drop"
        : !live()
          ? "cancelled"
          : error instanceof Halt
            ? error.message === limit
              ? "limit"
              : error.message === ORE_TOOL_REQUIRED
                ? "tool"
                : "recheck"
            : "unknown",
    });
    return stopped(
      progress +
        (removed
          ? missing
          : error instanceof Halt
            ? error.message
            : live()
              ? "矿石或路线暂时无法核实，我先停下。"
              : stale),
    );
  } finally {
    unsubscribe();
    if (budget.checkLease(lease).ok) budget.end();
  }
}
