import { setTimeout as sleep } from "node:timers/promises";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { survivalPriority } from "../autonomy/survival.js";
import { horizontal, sameCell, walkingCell } from "../resources/explorationRoute.js";
import type { ScoutContext } from "./resourceExploration.js";

export const kitActions = [
  "get_state",
  "find_blocks",
  "inspect_block",
  "craft_item",
  "equip_item",
  "place_block",
  "dig_block",
  "move_to",
] as const;
type Act = Extract<
  GameAction,
  {
    kind: "craft_item" | "equip_item" | "place_block" | "dig_block" | "move_to";
  }
>;
type Task = { origin: Vec3; width: number; depth: number; radius: number };
const table = "crafting_table",
  axe = "wooden_axe";
const count = (world: WorldSnapshot, kind: string) =>
  world.inventorySummary.reduce((n, s) => n + (s.name === kind ? s.count : 0), 0);
const materials = ["oak_log", "oak_planks", table, "stick", axe, "oak_door"] as const;
const stock = (w: WorldSnapshot) => Object.fromEntries(materials.map((k) => [k, count(w, k)]));
const gap = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
function requireSafe(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
/** One plan revision and session. A rejected or interrupted conversion must never replay.
 * The caller must explicitly approve one empty cell, both block changes and all tools.
 * This state cannot grant a lease, skip logging consent, teleport or modify terrain. */
export class HouseWoodTools {
  private phase: "new" | "working" | "ready" | "stopped" = "new";
  private uses = 0;
  constructor(
    private readonly approved: (position: Vec3) => Promise<boolean>,
    readonly isCurrent: () => boolean,
    private readonly note: (event: Record<string, unknown>) => void,
  ) {}
  get ready() {
    return this.phase === "ready";
  }
  get segmentMinimum() {
    return { calls: 80, changes: 2, travel: 3 };
  }
  get active() {
    return this.phase === "new" || this.phase === "ready";
  }
  get remaining() {
    return this.uses;
  }
  usedOne() {
    this.uses--;
  }
  freeze() {
    this.phase = "stopped";
  }
  async prepare(ctx: ScoutContext, site: Task): Promise<string | undefined> {
    const {
      minecraft: mc,
      taskLease,
      budget,
      taskController: tasks,
      signal,
      ownerUsername,
      executor,
    } = ctx;
    const current = () =>
      this.isCurrent() && ctx.isCurrent() && !signal.aborted && tasks.isLeaseLive(taskLease);
    requireSafe(this.phase === "new" && current(), "工具制作授权无效或已使用。");
    const limit = tasks.budgetSnapshot();
    const minimum = this.segmentMinimum;
    if (
      limit.limits.maxToolCalls - limit.toolCalls < minimum.calls ||
      limit.limits.maxBlockChanges - limit.blockChanges < minimum.changes ||
      limit.limits.maxHorizontalTravel - limit.horizontalTravel < minimum.travel
    )
      return "本段剩余额度不足以制作并收回工作台，未动用原木。说“继续建造”会开启下一段。";
    requireSafe(
      !budget.snapshot().active &&
        !executor.isBusy() &&
        kitActions.every((k) => tasks.allowsTaskAction(taskLease, k)),
      "工具或方块操作未获授权。",
    );
    const lease = budget.begin(taskLease, { allowedActions: kitActions });
    const valid = () => current() && budget.checkLease(lease).ok;
    const check = () => requireSafe(valid(), "制作工具的授权或连接已变化。");
    const charge = (kind: (typeof kitActions)[number], changes: 0 | 1 = 0, travel = 0) => {
      check();
      requireSafe(
        tasks.allowsTaskAction(taskLease, kind) &&
          budget.consume(kind, lease, {
            blockChanges: changes,
            horizontalTravel: travel,
          }).ok,
        "制作工具的本段额度不足。",
      );
      if (travel) budget.recordHorizontalTravel(travel);
    };
    const snapshot = async () => {
      charge("get_state");
      const w = await mc.snapshot(ownerUsername);
      check();
      requireSafe(
        w.health === 20 &&
          w.worldSpawn &&
          w.ownerPosition &&
          survivalPriority(w) !== "nearby_threat" &&
          !w.nearbyHostiles.some(
            (e) => gap(e.position, w.botPosition) <= 20 || gap(e.position, w.ownerPosition!) <= 16,
          ),
        "附近有危险或无法确认主人位置，暂停制作木斧。",
      );
      return w;
    };
    let monitor: ReturnType<NonNullable<typeof mc.watchTimberBench>> | undefined;
    let drop: ReturnType<NonNullable<typeof mc.watchLogDrop>> | undefined;
    this.phase = "working";
    try {
      const before = await snapshot(),
        p = walkingCell(mc, before.botPosition);
      const origin = site.origin;
      requireSafe(
        mc.watchTimberBench &&
          mc.woodenAxeUses &&
          mc.watchLogDrop &&
          mc.journeyCell &&
          mc.canSeeTarget &&
          mc.probeDryPath,
        "当前连接无法核实工作台和木斧。",
      );
      requireSafe(
        count(before, "oak_log") >= 8 &&
          materials.slice(1).every((k) => count(before, k) === 0) &&
          before.inventorySummary.length <= 22,
        "工具和木门需要八根原木、充足空位和没有同类工具材料的背包。",
      );
      const expected = stock(before);
      const support = (v: Vec3) => ({ ...v, y: v.y - 1 });
      const clear = (v: Vec3) => mc.journeyCell?.(v)?.name === "air";
      const outside = (v: Vec3) =>
        v.x < origin.x - 1 ||
        v.x > origin.x + site.width ||
        v.z < origin.z - 1 ||
        v.z > origin.z + site.depth;
      const candidates = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const;
      const at = candidates
        .map(([dx, dz]) => ({ ...p, x: p.x + dx, z: p.z + dz }))
        .filter(
          (q) =>
            horizontal(q, origin) < site.radius &&
            outside(q) &&
            horizontal(q, before.worldSpawn!) > 16 &&
            gap(q, before.ownerPosition!) > 6 &&
            clear(q) &&
            clear({ ...q, y: q.y + 1 }) &&
            mc.journeyCell?.(support(q))?.ground &&
            ["grass_block", "dirt", "sand", "stone", "podzol", "coarse_dirt"].includes(
              mc.journeyCell?.(support(q))?.name ?? "",
            ),
        )
        .sort(
          (a, b) =>
            gap({ ...a, x: a.x + 0.5, z: a.z + 0.5 }, before.botPosition) -
            gap({ ...b, x: b.x + 0.5, z: b.z + 0.5 }, before.botPosition),
        )[0];
      if (!at && count(before, "oak_log") < 20) {
        this.phase = "new";
        this.note({ event: "no-clear-cell", position: p });
        return "next-tree";
      }
      requireSafe(at, "树旁没有可放置并收回工作台的安全空格。");
      const lookup = async () => {
        charge("find_blocks");
        const r = await mc.findBlocks({
          names: [table],
          maxDistance: 5,
          maxResults: 3,
        });
        check();
        requireSafe(!r.truncated, "不能排除附近还有别人的工作台。");
        return r.blocks;
      };
      requireSafe(!(await lookup()).length, "附近已有工作台，不会使用或拆除它。");
      monitor = mc.watchTimberBench(at);
      requireSafe(await this.approved({ ...at }), "未批准制作木斧与放置、回收临时工作台。");
      check();
      this.note({ event: "accepted", point: at, stock: { ...expected } });
      const match = (w: WorldSnapshot) => materials.every((k) => count(w, k) === expected[k]);
      const act = async (
        action: Act,
        delta: Record<string, number>,
        state: "air" | "placed" | "removed",
        path?: Vec3[],
      ) => {
        const w = await snapshot();
        const safety = await ctx.safetyContextProvider();
        check();
        requireSafe(
          match(w) &&
            safety.owner &&
            safety.spawn &&
            gap(safety.owner, at) > 6 &&
            sameCell(walkingCell(mc, w.botPosition), path?.[0] ?? p) &&
            monitor?.state() === state,
          "工作台、站位或工具材料变化，暂停操作。",
        );
        const bench = await lookup();
        requireSafe(
          state === "placed"
            ? bench.length === 1 && sameCell(bench[0]!.position, at) && mc.canSeeTarget?.(at)
            : bench.length === 0,
          "没有核实到刚放下的唯一工作台。",
        );
        const changes = action.kind === "dig_block" || action.kind === "place_block" ? 1 : 0;
        if (changes) {
          charge("inspect_block");
          const target = await mc.inspectBlock(at);
          check();
          charge("inspect_block");
          const base = await mc.inspectBlock(support(at));
          check();
          requireSafe(
            target &&
              base &&
              target.name === (state === "placed" ? table : "air") &&
              validateBlockPlan({
                actions: [action],
                allowedActions: [action.kind],
                allowedDigMaterials: [table],
                allowedPlaceMaterials: [table],
                trustedBlocks: [target, base],
                snapshot: w,
                safetyContext: safety,
                authorization: {
                  center: at,
                  maxHorizontalDistance: 0,
                  minY: at.y,
                  maxY: at.y,
                },
                maxBlockChanges: 1,
              }).ok,
            "工作台施工点或支撑已变化。",
          );
        }
        if (action.kind === "dig_block")
          requireSafe(mc.woodenAxeUses?.().held === 59, "木斧没有装备到主手。");
        charge(action.kind, changes, path ? 1 : 0);
        const result = await executor.execute(
          action,
          {
            ...safety,
            taskLease,
            worldGeneration: ctx.worldGeneration,
            prepaidActionCosts: { toolCalls: 1, blockChanges: changes },
            estimatedBreakCount: budget.snapshot().attemptedDigCount,
            estimatedPlaceCount: budget.snapshot().attemptedPlaceCount,
            estimatedTravelDistance: budget.unconfirmedTravel(),
            reservedHorizontalTravel: path ? 1 : 0,
          },
          { isLive: valid, timberInventory: true, ...(path ? { corridor: path } : {}) },
        );
        check();
        requireSafe(
          result.status === "completed",
          "工作台操作 " + action.kind + " 未完成，已停下。",
        );
        for (const [k, n] of Object.entries(delta)) expected[k] = expected[k]! + n;
        if (action.kind === "dig_block" || action.kind === "move_to") return;
        for (let i = 0; i <= 4; i++) {
          const after = await snapshot();
          if (match(after)) {
            this.note({ event: "confirmed", action, stock: stock(after) });
            return;
          }
          await sleep(90, undefined, { signal });
        }
        throw new Error("制作工具后背包数量不符，未重复操作。");
      };
      await act(
        { kind: "craft_item", itemName: "oak_planks", count: 32 },
        { oak_log: -8, oak_planks: 32 },
        "air",
      );
      await act(
        { kind: "craft_item", itemName: table, count: 1 },
        { oak_planks: -4, crafting_table: 1 },
        "air",
      );
      await act(
        { kind: "craft_item", itemName: "stick", count: 12 },
        { oak_planks: -6, stick: 12 },
        "air",
      );
      await act(
        { kind: "place_block", position: at, blockName: table },
        { crafting_table: -1 },
        "air",
      );
      for (let n = 1; n <= 5; n++) {
        await act(
          { kind: "craft_item", itemName: axe, count: 1 },
          { oak_planks: -3, stick: -2, wooden_axe: 1 },
          "placed",
        );
        requireSafe(mc.woodenAxeUses().remaining === 59 * n, "新合成的木斧耐久不符。");
      }
      await act(
        { kind: "craft_item", itemName: "oak_door", count: 3 },
        { oak_planks: -6, oak_door: 3 },
        "placed",
      );
      await act({ kind: "equip_item", itemName: axe, destination: "hand" }, {}, "placed");
      drop = mc.watchLogDrop(at, table);
      await act({ kind: "dig_block", position: at, blockName: table }, {}, "placed");
      drop.removed();
      await sleep(1050, undefined, { signal });
      check();
      let after = await snapshot();
      requireSafe(monitor.state() === "removed" && clear(at), "未核实临时工作台已恢复为空气。");
      // A vanilla item can roll past the side of the table. Track only the
      // original entity and probe each dry step. No generic item collection.
      for (let i = 0; i < 3 && !count(after, table); i++) {
        charge("get_state");
        const item = drop.liveDrop?.();
        requireSafe(item && drop.matches(item.id), "没有核实到这次拆台的唯一掉落物。");
        const pos = item.position;
        requireSafe(
          Math.abs(pos.y - at.y) <= 1 &&
            horizontal(pos, { ...at, x: at.x + 0.5, z: at.z + 0.5 }) <= 2.5,
          "工作台掉落到远处或另一层，暂停回收。",
        );
        const from = walkingCell(mc, after.botPosition);
        const next =
          i === 0
            ? [at]
            : candidates
                .map(([x, z]) => ({ x: from.x + x, y: from.y, z: from.z + z }))
                .filter(
                  (q) =>
                    Math.abs(q.x - at.x) <= 1 &&
                    Math.abs(q.z - at.z) <= 1 &&
                    horizontal(pos, { x: q.x + 0.5, z: q.z + 0.5 }) + 0.05 <
                      horizontal(pos, after.botPosition),
                )
                .sort(
                  (a, b) =>
                    horizontal(pos, { ...a, x: a.x + 0.5, z: a.z + 0.5 }) -
                    horizontal(pos, { ...b, x: b.x + 0.5, z: b.z + 0.5 }),
                );
        const to = next.find(
          (q) =>
            outside(q) &&
            horizontal(q, before.worldSpawn!) > 16 &&
            horizontal(q, origin) < site.radius &&
            mc.journeyCell?.(support(q))?.ground &&
            mc.journeyCell?.(q)?.clear &&
            mc.journeyCell?.({ ...q, y: q.y + 1 })?.clear,
        );
        requireSafe(to, "工作台滚到了不能安全靠近的位置。");
        const path = await mc.probeDryPath(from, to, signal);
        check();
        requireSafe(
          typeof path !== "string" &&
            path.length === 2 &&
            sameCell(path[0]!, from) &&
            sameCell(path[1]!, to) &&
            drop.matches(item.id),
          "无法安全走回已拆的工作台位置。",
        );
        this.note({ event: "approach", from, to, item });
        await act({ kind: "move_to", position: to }, {}, "removed", [from, to]);
        await sleep(250, undefined, { signal });
        after = await snapshot();
        requireSafe(
          sameCell(walkingCell(mc, after.botPosition), to),
          "回收工作台时没有到达批准的脚格。",
        );
      }
      expected.crafting_table = 1;
      const id = drop.collectedId?.();
      requireSafe(monitor.state() === "removed", "拆台后原位置的方块状态发生了变化。");
      requireSafe(
        id !== undefined && Number.isSafeInteger(id) && id > 0 && drop.collected(id),
        "没有核实到刚拆下的工作台被我拾取的记录。",
      );
      requireSafe(count(after, table) === 1, "有工作台拾取记录，但背包里的工作台数量不符。");
      // Reconcile one incidental pickup only after the independently verified table
      // return. It never pays for crafting or changes the authorization to move.
      const stickId = drop.incidentalStickId?.();
      requireSafe(stickId !== null, "已收回工作台，但木棍拾取记录有冲突，无法确认数量。");
      if (stickId !== undefined) {
        requireSafe(
          Number.isSafeInteger(stickId) && stickId > 0 && stickId !== id,
          "已收回工作台，但无法单独核实木棍的拾取记录。",
        );
        expected.stick = expected.stick! + 1;
      }
      const sticks = count(after, "stick");
      requireSafe(
        sticks === expected.stick,
        "已收回工作台，但按制作和拾取记录应有 " +
          expected.stick +
          " 根木棍，背包里有 " +
          sticks +
          " 根。",
      );
      requireSafe(match(after), "已收回工作台，但原木、木板、木斧或木门的数量与制作记录不符。");
      const axes = mc.woodenAxeUses();
      requireSafe(
        axes.count === 5 && axes.remaining === 294 && axes.held === 58,
        "拆台后木斧的实际耐久不符。",
      );
      this.uses = axes.remaining;
      this.note({
        event: "recovered",
        point: at,
        stock: stock(after),
        id,
        ...(stickId !== undefined ? { incidentalSticks: 1 } : {}),
        axes,
      });
      this.phase = "ready";
      return;
    } catch (error) {
      this.phase = "stopped";
      const message = error instanceof Error ? error.message.slice(0, 130) : "无法核实工作台状态";
      this.note({ event: "stopped", state: monitor?.state(), message });
      return message + " 已保留当前物品，不会自动重复制作。";
    } finally {
      monitor?.dispose();
      drop?.dispose();
      if (budget.checkLease(lease).ok) budget.end();
    }
  }
}
