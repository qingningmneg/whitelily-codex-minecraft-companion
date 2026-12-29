import { setTimeout as sleep } from "node:timers/promises";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { horizontal, sameCell, walkingCell, pathCharge } from "../resources/explorationRoute.js";
import { defaultSafetyLimits } from "../safety/safetyEngine.js";
import { dryStand, planJourney, up, type Terrain } from "./journeyRoute.js";
import { intersects, reachable, supportFor } from "./houseConstruction.js";
import { timberLegs } from "./ownerLogging.js";
import type { ScoutContext } from "./resourceExploration.js";

const plank = "oak_planks",
  door = "oak_door";
const kinds = ["get_state", "inspect_block", "craft_item", "move_to", "place_block"] as const;
type Action = Extract<GameAction, { kind: "move_to" | "place_block" | "craft_item" }>;
type Plot = Vec3 & { width: number; depth: number; radius: number };
type Job = { position: Vec3; block: string; stand: Vec3 };
const count = (w: WorldSnapshot, n: string) =>
  w.inventorySummary.reduce((a, s) => a + (s.name === n ? s.count : 0), 0);
const delta = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const centered = (p: Vec3) => ({ ...p, x: p.x + 0.5, z: p.z + 0.5 });
const inside = (p: Vec3, c: Vec3) => Math.max(Math.abs(p.x - c.x), Math.abs(p.z - c.z)) <= 1;
function guard(ok: unknown, msg: string): asserts ok {
  if (!ok) throw Error(msg);
}
function jobs(c: Vec3) {
  const at = (x: number, y: number, z: number) => ({ x: c.x + x, y: c.y + y, z: c.z + z });
  const list: Job[] = [];
  // Work from outside. Leave a full-height south exit until the roof is finished.
  const wall = (dx: number, dz: number, stand: Vec3) => {
    for (let y = 0; y < 3; y++) list.push({ stand, position: at(dx, y, dz), block: plank });
  };
  for (const dx of [-1, 1]) {
    if (dx > 0) wall(0, -1, at(0, 0, -2));
    for (const dz of [-1, 1, 0]) wall(dx, dz, at(dx * 2, 0, 0));
  }
  const stand = at(0, 0, 2);
  list.push(
    { stand, position: at(0, 2, 0), block: plank },
    { stand, position: at(0, 2, 1), block: plank },
    { stand, position: at(0, 0, 1), block: door },
  );
  return list;
}
function intact(read: Terrain, c: Vec3, finished: readonly Job[]) {
  const exit = { ...c, z: c.z + 2 };
  if (!dryStand(read, exit) || !read(up(exit, 2))?.clear) return false;
  for (let x = c.x - 1; x <= c.x + 1; x++)
    for (let z = c.z - 1; z <= c.z + 1; z++) {
      const floor = read({ x, y: c.y - 1, z });
      if (
        !floor?.ground ||
        !["sand", "stone", "dirt", "grass_block", "coarse_dirt"].includes(floor.name)
      )
        return false;
      for (let y = c.y; y <= c.y + 2; y++) {
        const p = { x, y, z };
        const name =
          finished.find(
            (j) => sameCell(p, j.position) || (j.block === door && sameCell(p, up(j.position))),
          )?.block ?? "air";
        if (read(p)?.name !== name) return false;
      }
    }
  return true;
}
// In the isolated survival workflow this is a separate one-use owner grant.
// No command, digging, owner movement, terrain correction or permission inheritance.
export class HouseShelter {
  private centre: Vec3 | undefined;
  private stopped = false;
  private boards = false;
  private placed = 0;
  // A real landing can miss a ray that clears an exact voxel corner at
  // the ideal centre. Keep that observation across budget pauses for this job.
  private readonly blindStands: Vec3[] = [];
  constructor(
    private readonly ask: (centre: Vec3) => Promise<boolean>,
    private readonly current: () => boolean,
    private readonly note: (event: Record<string, unknown>) => void,
  ) {}
  get started() {
    return this.boards;
  }
  get active() {
    return !this.stopped;
  }
  get ready() {
    return this.placed === 24 && !this.stopped;
  }
  async protects(mc: ScoutContext["minecraft"], owner: Vec3 | undefined) {
    const c = this.centre;
    if (
      !c ||
      !owner ||
      !this.ready ||
      !this.current() ||
      delta(owner, centered(c)) > 0.13 ||
      !intact((p) => mc.journeyCell?.(p), c, jobs(c))
    )
      return false;
    for (const y of [0, 1]) {
      const p = { x: c.x, y: c.y + y, z: c.z + 1 };
      const b = await mc.inspectBlock(p);
      if (
        !b ||
        !sameCell(p, b.position) ||
        b.name !== door ||
        b.properties.half !== (y ? "upper" : "lower") ||
        String(b.properties.open) !== "false" ||
        String(b.properties.powered) !== "false"
      )
        return false;
    }
    return this.current();
  }
  get segmentMinimum() {
    // 23 planks and the two cells occupied by the single door item.
    return { calls: 110, changes: this.ready ? 0 : 25 - this.placed };
  }
  private safe(w: WorldSnapshot, c: Vec3) {
    return !!(
      this.current() &&
      w.health === 20 &&
      w.ownerPosition &&
      w.worldSpawn &&
      delta(w.ownerPosition, centered(c)) <= 0.13 &&
      w.timeOfDay >= 0 &&
      w.timeOfDay < (this.boards ? 11200 : 9000) &&
      w.weather === "clear" &&
      !w.nearbyHostiles.some(
        (e) => delta(e.position, w.botPosition) <= 20 || delta(e.position, w.ownerPosition!) <= 18,
      )
    );
  }
  async authorize(ctx: ScoutContext, site: Plot) {
    const live = () =>
      !this.stopped &&
      this.current() &&
      ctx.isCurrent() &&
      !ctx.signal.aborted &&
      ctx.taskController.isLeaseLive(ctx.taskLease);
    const read: Terrain = (p) => ctx.minecraft.journeyCell?.(p);
    try {
      guard(live(), "授权已过期");
      const state = await ctx.minecraft.snapshot(ctx.ownerUsername);
      guard(state.ownerPosition && state.worldSpawn, "找不到主人或出生点");
      const c = {
        x: Math.floor(state.ownerPosition.x),
        y: Math.floor(state.ownerPosition.y),
        z: Math.floor(state.ownerPosition.z),
      };
      const plans = jobs(c);
      guard(
        (!this.centre || sameCell(c, this.centre)) &&
          this.safe(state, c) &&
          intact(read, c, []) &&
          plans.every(
            (j) =>
              dryStand(read, j.stand) &&
              horizontal(j.position, state.worldSpawn!) > 16 &&
              horizontal(j.position, site) < site.radius &&
              (j.position.x < site.x - 1 ||
                j.position.x > site.x + site.width ||
                j.position.z < site.z - 1 ||
                j.position.z > site.z + site.depth),
          ),
        "天色、危险、站位或地形不满足搭建条件",
      );
      if (!this.centre) {
        guard(live() && (await this.ask({ ...c })) && live(), "临时屋与木门未获独立授权");
        this.centre = c;
        this.note({ event: "approved", centre: c, entrance: plans.at(-1)!.position });
      }
      return live();
    } catch (e) {
      this.stopped = true;
      this.note({
        event: "stopped",
        message: e instanceof Error ? e.message.slice(0, 120) : "无法核实授权",
      });
      return false;
    }
  }
  async build(ctx: ScoutContext): Promise<string | undefined> {
    const {
      minecraft: mc,
      taskLease,
      taskController: tasks,
      budget,
      executor,
      signal,
      ownerUsername,
    } = ctx;
    const c = this.centre;
    const live = () =>
      this.active &&
      this.current() &&
      ctx.isCurrent() &&
      !signal.aborted &&
      tasks.isLeaseLive(taskLease);
    const limits = tasks.budgetSnapshot();
    if (
      !c ||
      !live() ||
      this.ready ||
      budget.snapshot().active ||
      executor.isBusy() ||
      !kinds.every((k) => tasks.allowsTaskAction(taskLease, k))
    ) {
      this.stopped = true;
      return "临时屋的授权失效，已暂停。";
    }
    const minimum = this.segmentMinimum;
    const pause = () =>
      "临时屋本段剩余额度不足，已放好 " +
      this.placed +
      "/24 件。说“继续建造”会重新核对现场，接着搭。";
    if (
      limits.limits.maxToolCalls - limits.toolCalls < minimum.calls ||
      limits.limits.maxBlockChanges - limits.blockChanges < minimum.changes
    )
      return pause();
    const lease = budget.begin(taskLease, { allowedActions: kinds });
    const ok = () => live() && budget.checkLease(lease).ok;
    const check = () => guard(ok(), "临时屋的授权、健康状态或连接发生变化。");
    const plan = jobs(c),
      read: Terrain = (p) => mc.journeyCell?.(p);
    const dry: Terrain = (p) => (inside(p, c) ? undefined : read(p));
    const complete = () => intact(read, c, plan.slice(0, this.placed));
    const left = () => {
      const b = tasks.budgetSnapshot();
      return b.limits.maxToolCalls - b.toolCalls;
    };
    const charge = (
      kind: (typeof kinds)[number],
      blockChanges: 0 | 1 = 0,
      horizontalTravel = 0,
    ) => {
      check();
      guard(
        tasks.allowsTaskAction(taskLease, kind) &&
          budget.consume(kind, lease, { blockChanges, horizontalTravel }).ok,
        "临时屋的操作额度不足。",
      );
      if (horizontalTravel) budget.recordHorizontalTravel(horizontalTravel);
    };
    const observe = async () => {
      charge("get_state");
      const w = await mc.snapshot(ownerUsername);
      check();
      guard(this.safe(w, c), "天色、主人站位或周围安全条件发生变化。");
      return w;
    };
    const inspect = async (p: Vec3) => {
      charge("inspect_block");
      const b = await mc.inspectBlock(p);
      check();
      guard(b && sameCell(b.position, p), "无法核实临时屋方块。");
      return b;
    };
    const execute = async (action: Action, condition: () => boolean, path?: Vec3[]) => {
      const safety = await ctx.safetyContextProvider();
      check();
      const cost = path ? pathCharge(path) : 0;
      const estimatedTravelDistance = budget.unconfirmedTravel() + cost;
      const changes = action.kind === "place_block" ? 1 : 0;
      const still = () => {
        const pair = mc.followPositions?.(ownerUsername);
        return !!(
          ok() &&
          pair &&
          delta(pair.owner, centered(c)) <= 0.13 &&
          complete() &&
          condition()
        );
      };
      guard(
        still() &&
          safety.spawn &&
          safety.owner &&
          delta(safety.owner, centered(c)) <= 0.13 &&
          estimatedTravelDistance <= defaultSafetyLimits.travelConfirmationDistance,
        "主人、通道或临时屋已经变化。",
      );
      // One vanilla door item changes two blocks. Reserve both without dispatching a second placement.
      if (action.kind === "place_block" && action.blockName === door) charge("place_block", 1);
      charge(action.kind, changes, cost);
      const result = await executor.execute(
        action,
        {
          ...safety,
          taskLease,
          worldGeneration: ctx.worldGeneration,
          prepaidActionCosts: { toolCalls: 1, blockChanges: changes },
          estimatedPlaceCount: budget.snapshot().attemptedPlaceCount,
          estimatedTravelDistance,
          reservedHorizontalTravel: cost,
        },
        {
          isLive: ok,
          timberInventory: true,
          roadStillSafe: still,
          ...(path ? { corridor: path } : {}),
        },
      );
      check();
      guard(
        result.status === "completed",
        "未能完成临时屋步骤 " + action.kind + "，已停止，不会重试消耗。",
      );
    };
    try {
      let w = await observe();
      guard(
        complete() &&
          count(w, door) === 3 &&
          count(w, plank) === (this.boards ? 25 - this.placed : 1),
        "临时屋材料或场地已变化。",
      );
      guard(mc.followPositions && mc.probeDryPath, "当前连接不能验证回程。");
      let moves = 0;
      while (this.placed < plan.length) {
        if (left() < 14) return pause();
        const targetJob = plan[this.placed]!;
        const from = walkingCell(mc, w.botPosition);
        const support = supportFor(read, targetJob);
        guard(support, "临时屋的下一格没有安全支撑。");
        // A raised sand step outside the footprint can hide a corner even
        // from a legal working distance. Walk to an unobstructed face instead.
        const candidates = [targetJob.stand];
        if (targetJob.block !== door) {
          for (const y of [0, 1, -1])
            for (let x = -2; x <= 2; x++)
              for (let z = -2; z <= 2; z++) {
                if (Math.max(Math.abs(x), Math.abs(z)) !== 2) continue;
                const point = { x: c.x + x, y: c.y + y, z: c.z + z };
                if (!sameCell(point, targetJob.stand)) candidates.push(point);
              }
        }
        const visible = (feet: Vec3) => reachable(read, feet, { target: targetJob, support });
        const here = candidates.find((p) => sameCell(p, from));
        const canWorkHere = here && dryStand(dry, here) && visible(w.botPosition);
        const blind = (p: Vec3) => this.blindStands.some((q) => sameCell(p, q));
        if (here && !canWorkHere && !blind(here) && dryStand(dry, here) && visible(centered(here)))
          this.blindStands.push({ ...here });
        // A previously rejected stand can still be used from a newly verified
        // real position, never chosen remotely by its ideal centre again.
        const stand =
          here && canWorkHere && this.blindStands.length
            ? here
            : candidates
                .filter((p) =>
                  sameCell(p, from)
                    ? canWorkHere
                    : !blind(p) && dryStand(dry, p) && visible(centered(p)),
                )
                .sort(
                  (a, b) =>
                    delta(a, targetJob.stand) - delta(b, targetJob.stand) ||
                    delta(a, from) - delta(b, from),
                )[0];
        guard(stand, "临时屋外的干地都看不清这一格，已停止。");
        const job = { ...targetJob, stand };
        if (!sameCell(from, job.stand)) {
          // A previously single straight run now has individual landings.
          // Stop at the original movement cap without invalidating the hut.
          // A separate continuation will inspect and route from here again.
          if (moves >= 42) {
            this.note({ event: "return-paused", from, stand, moves, placed: this.placed });
            return "回临时屋途中已走完本段 42 步。说“继续建造”可重新确认路线并接着走。";
          }
          moves++;
          const route = planJourney(dry, from, job.stand, "high", undefined, "timber");
          guard(
            route && !route.work && sameCell(route.path.at(-1)!, job.stand),
            "临时屋外侧的步行通道不完整。",
          );
          // Each move waits for a stable landing. A stalled server can
          // otherwise apply several seconds of queued movement in one tick.
          const leg = timberLegs(route.path)[0]!.slice(0, 2);
          const target = leg.at(-1)!;
          const b = tasks.budgetSnapshot();
          if (b.limits.maxHorizontalTravel - b.horizontalTravel < pathCharge(leg))
            return "本段水平移动余量不够走到下一格。说“继续建造”会重新检查返程路线。";
          guard(
            leg.length > 1 &&
              !leg.some((q) => w.nearbyHostiles.some((e) => delta(e.position, centered(q)) <= 16)),
            "临时屋步行通道附近有敌对生物。",
          );
          const possible = () =>
            sameCell(walkingCell(mc, mc.followPositions!(ownerUsername)!.bot), from) &&
            leg.every((p) => dryStand(dry, p));
          await execute({ kind: "move_to", position: target }, possible, leg);
          let settled = false,
            last: Vec3 | undefined;
          for (let i = 0; i < 15; i++) {
            await sleep(60, undefined, { signal });
            check();
            const p = mc.followPositions(ownerUsername)?.bot;
            if (
              p &&
              last &&
              sameCell(walkingCell(mc, p), target) &&
              Math.abs(p.y - target.y) < 0.01 &&
              delta(last, p) < 0.01
            ) {
              settled = true;
              break;
            }
            last = p;
          }
          guard(settled, "没有走到预定的临时屋脚格。");
          w = await observe();
          continue;
        }
        if (!this.boards) {
          guard(count(w, "oak_log") >= 6, "搭临时屋还需要六根原木。");
          const before = count(w, "oak_log");
          await execute({ kind: "craft_item", itemName: plank, count: 24 }, () => true);
          w = await observe();
          for (let i = 0; i < 4 && count(w, plank) !== 25; i++) {
            await sleep(90, undefined, { signal });
            w = await observe();
          }
          guard(
            count(w, "oak_log") === before - 6 && count(w, plank) === 25,
            "临时屋木板数量不符。",
          );
          this.boards = true;
          this.note({ event: "crafted", logs: before - 6, boards: 25 });
          continue;
        }
        const { position, block } = job;
        const ref = supportFor(read, job);
        guard(ref, "临时屋没有可验证的支撑面。");
        const name = read(ref)?.name;
        guard(name, "临时屋支撑未加载。");
        const pair = block === door ? [position, up(position)] : [position];
        const blocks = await Promise.all(pair.map(inspect));
        const action = { kind: "place_block", position, blockName: block } as const;
        const safety = await ctx.safetyContextProvider();
        check();
        const valid = validateBlockPlan({
          actions: pair.map((p) => ({ ...action, position: p })),
          allowedActions: ["place_block"],
          allowedPlaceMaterials: [block],
          allowedDigMaterials: [],
          trustedBlocks: [...blocks, { position: ref, name }],
          snapshot: w,
          safetyContext: safety,
          authorization: {
            center: position,
            maxHorizontalDistance: 0,
            minY: position.y,
            maxY: position.y + pair.length - 1,
          },
          maxBlockChanges: pair.length,
        });
        guard(
          valid.ok && blocks.every((b) => b.name === "air"),
          "临时屋施工格被占用或触及保护范围。",
        );
        const possible = () => {
          const now = mc.followPositions!(ownerUsername);
          const adjacent = supportFor(read, job);
          return !!(
            now &&
            sameCell(walkingCell(mc, now.bot), job.stand) &&
            adjacent &&
            sameCell(adjacent, ref) &&
            read(ref)?.name === name &&
            reachable(read, now.bot, { target: job, support: ref }) &&
            pair.every(
              (p) =>
                !intersects(p, now.owner) &&
                !intersects(p, now.bot) &&
                !w.nearbyEntities?.some((e) => e.kind !== "item" && intersects(p, e.position)),
            )
          );
        };
        guard(possible(), "临时屋视线或站位受阻，暂停放置。");
        const before = count(w, block);
        await execute(action, possible);
        w = await observe();
        for (let i = 0; i < 5 && count(w, block) === before; i++) {
          await sleep(75, undefined, { signal });
          w = await observe();
        }
        guard(
          count(w, block) === before - 1 && pair.every((p) => read(p)?.name === block),
          "临时屋现场和库存没有同时确认。",
        );
        if (block === door) {
          const [bottom, top] = await Promise.all([inspect(position), inspect(up(position))]);
          guard(
            bottom.properties.half === "lower" &&
              top.properties.half === "upper" &&
              bottom.properties.facing === top.properties.facing &&
              [bottom, top].every(
                (b) =>
                  ["north", "south"].includes(String(b.properties.facing)) &&
                  String(b.properties.open) === "false" &&
                  String(b.properties.powered) === "false",
              ),
            "木门没有正确合上或朝向不对。",
          );
          this.note({ event: "door", bottom: bottom.properties, top: top.properties });
        }
        this.placed++;
        this.blindStands.length = 0;
        guard(complete(), "已搭好的临时屋发生变化。");
        this.note({
          event: "placed",
          position,
          block,
          count: this.placed,
          planks: count(w, plank),
          doors: count(w, door),
        });
      }
      this.note({ event: "complete", time: w.timeOfDay, centre: c });
      return;
    } catch (e) {
      this.stopped = true;
      const message = e instanceof Error ? e.message.slice(0, 120) : "临时屋状态无法核实。";
      this.note({ event: "stopped", placed: this.placed, message });
      return message + " 已保留现有材料。";
    } finally {
      if (budget.checkLease(lease).ok) budget.end();
    }
  }
}
