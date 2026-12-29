import { setTimeout as sleep } from "node:timers/promises";
import type { Vec3, WorldSnapshot } from "../domain/types.js";
import type { MinecraftPort } from "../minecraft/minecraftPort.js";
import { RETREAT_RADIUS, survivalPriority } from "../autonomy/survival.js";
import { horizontal, pathCharge, sameCell, walkingCell } from "../resources/explorationRoute.js";
import type { ScoutContext } from "./resourceExploration.js";

const actions = ["get_state", "inspect_block", "move_to"] as const;
export const trailNotice =
  "同意本次夜间采木预警撤回1次：敌人距白百合大于8格至24格时只沿来路逐格远离，最多24格，离临时屋和主人至少24格，不挖不放，遇阻停下";
export const trailDisclosure = {
  goal: trailNotice,
  expectedActions: [...actions],
  limits: {
    maxToolCalls: 112,
    maxBlockChanges: 0,
    maxHorizontalTravel: 24,
    maxDurationMs: 30000,
    maxDangerousOperations: 0,
  },
  stopCondition: "有遮挡且脱离威胁、敌情变化、遇阻、主人离开、额度用完或撤回授权",
};
export const nightWatch = (w: WorldSnapshot) => w.timeOfDay >= 11500 && w.timeOfDay <= 23999;
const gap = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const at = (p: Vec3) => ({ ...p, x: p.x + 0.5, z: p.z + 0.5 });
const up = (p: Vec3, y: number) => ({ ...p, y: p.y + y });
const key = (p: Vec3) => [p.x, p.y, p.z].join();
const coverNames = new Set([
  "oak_log",
  "spruce_log",
  "birch_log",
  "stone",
  "granite",
  "diorite",
  "andesite",
  "dirt",
  "grass_block",
  "coarse_dirt",
  "sandstone",
]);
export const trailThreats = (w: WorldSnapshot) =>
  w.nearbyHostiles.filter(
    ({ position: p }) => Math.abs(p.y - w.botPosition.y) <= 5 && gap(p, w.botPosition) <= 24,
  );

// A precautionary move is distinct from the 8-block emergency retreat.
// Keep only observed feet on successfully traversed timber corridors. A planned
// route or saved-map sample alone is never a breadcrumb.
export class TimberTrail {
  private cells: Vec3[] = [];
  private taken = false;
  constructor(
    private readonly authorized: () => boolean,
    private readonly note: (event: Record<string, unknown>) => void,
  ) {}
  watch(mc: MinecraftPort, path: readonly Vec3[]) {
    const seen = new Map<string, Vec3>();
    const sample = () => {
      try {
        const feet = mc.currentBotPosition?.();
        if (!feet) return;
        const p = walkingCell(mc, feet);
        if (Math.abs(p.y - feet.y) < 0.07 && path.some((v) => sameCell(v, p))) seen.set(key(p), p);
      } catch {
        seen.clear();
      }
    };
    sample();
    const timer = setInterval(sample, 25);
    return (ok: boolean) => {
      clearInterval(timer);
      sample();
      if (!ok) {
        this.cells = [];
        return;
      }
      for (const p of path) {
        if (!seen.has(key(p))) {
          this.cells = [];
          continue;
        }
        const index = this.cells.findIndex((c) => sameCell(c, p));
        if (index >= 0) {
          this.cells.length = index + 1;
          continue;
        }
        const last = this.cells.at(-1);
        if (last && (horizontal(p, last) > Math.SQRT2 || p.y !== last.y)) this.cells = [];
        this.cells.push({ ...p });
        if (this.cells.length > 32) this.cells.shift();
      }
    };
  }
  canBegin(w: WorldSnapshot) {
    return (
      !this.taken &&
      this.authorized() &&
      w.health === 20 &&
      nightWatch(w) &&
      w.ownerPosition &&
      horizontal(w.botPosition, w.ownerPosition) > 24 &&
      this.cells.length > 1 &&
      survivalPriority(w) !== "nearby_threat" &&
      trailThreats(w).length > 0
    );
  }
  async withdraw(ctx: ScoutContext, site: Vec3, radius: number, home: Vec3) {
    const { minecraft: mc, budget, taskController: tasks, taskLease, executor } = ctx;
    const task = tasks.current()?.disclosure;
    if (
      this.taken ||
      !this.authorized() ||
      !task ||
      task.goal !== trailNotice ||
      budget.snapshot().active ||
      executor.isBusy() ||
      !mc.probeDryPath ||
      !mc.journeyCell ||
      !tasks.isLeaseLive(taskLease) ||
      !actions.every((k) => tasks.allowsTaskAction(taskLease, k))
    )
      return "unavailable";
    this.taken = true;
    const lease = budget.begin(taskLease, { allowedActions: actions });
    const live = () =>
      !ctx.signal.aborted &&
      ctx.isCurrent() &&
      this.authorized() &&
      tasks.isLeaseLive(taskLease) &&
      budget.checkLease(lease).ok;
    const charge = (kind: (typeof actions)[number], travel = 0) => {
      if (
        !live() ||
        !tasks.allowsTaskAction(taskLease, kind) ||
        !budget.consume(kind, lease, { horizontalTravel: travel }).ok
      )
        throw Error("lease-ended");
      if (travel) budget.recordHorizontalTravel(travel);
    };
    const read = async () => {
      charge("get_state");
      return mc.snapshot(ctx.ownerUsername);
    };
    const valid = (w: WorldSnapshot) =>
      live() &&
      w.health === 20 &&
      !!w.ownerPosition &&
      gap(w.ownerPosition, at(home)) < 0.13 &&
      !!w.worldSpawn &&
      nightWatch(w) &&
      survivalPriority(w) !== "nearby_threat" &&
      !w.nearbyHostiles.some(
        (t) =>
          horizontal(t.position, w.ownerPosition!) <= 20 &&
          Math.abs(t.position.y - w.ownerPosition!.y) <= 5,
      );
    const dry = (p: Vec3) => {
      const below = mc.journeyCell?.(up(p, -1));
      return (
        !!below?.ground &&
        below.name !== "dirt_path" &&
        !!mc.journeyCell?.(p)?.clear &&
        !!mc.journeyCell?.(up(p, 1))?.clear
      );
    };
    // Require solid opaque cover across the player's width and at both heights.
    // Losing sight of a hostile during withdrawal is not proof of cover.
    const sheltered = (from: Vec3, threat: Vec3) => {
      const length = horizontal(from, threat);
      if (length < 16 || length > 48) return false;
      const dx = (threat.x - from.x) / length,
        dz = (threat.z - from.z) / length;
      for (const offset of [-0.3, 0, 0.3])
        for (const height of [0.25, 1.62]) {
          let opaque = false;
          for (let t = 0.5; t < length - 0.3; t += 0.16) {
            const p = {
              x: Math.floor(from.x + dx * t + dz * offset),
              y: Math.floor(from.y + height + ((threat.y + 1.62 - from.y - height) * t) / length),
              z: Math.floor(from.z + dz * t - dx * offset),
            };
            const b = mc.journeyCell?.(p);
            if (b?.ground && coverNames.has(b.name)) {
              opaque = true;
              break;
            }
          }
          if (!opaque) return false;
        }
      return true;
    };
    const trail = this.cells.slice().reverse();
    this.cells = [];
    const watched = new Set<number>();
    try {
      let w = await read();
      if (!valid(w) || !trailThreats(w).length) return "warning-changed";
      this.note({ event: "start", trail, from: w.botPosition, threats: trailThreats(w) });
      for (let i = 0; live(); i++) {
        if (!valid(w)) return "warning-changed";
        const from = trail[i],
          next = trail[i + 1];
        if (
          !from ||
          !sameCell(walkingCell(mc, w.botPosition), from) ||
          Math.abs(from.y - w.botPosition.y) > 0.07
        )
          return "off-trail";
        for (const t of trailThreats(w)) watched.add(t.entityId);
        const visible = w.nearbyHostiles.filter((t) => watched.has(t.entityId));
        if (!visible.length) return "lost-contact";
        if (
          visible.length === watched.size &&
          visible.every((t) => sheltered(w.botPosition, t.position))
        ) {
          this.note({ event: "cover", position: w.botPosition, visible });
          return "covered";
        }
        if (
          !next ||
          next.y !== from.y ||
          horizontal(next, from) < 1 ||
          horizontal(next, from) > Math.SQRT2
        )
          return "trail-ended";
        const corridor = [from, next],
          travel = pathCharge(corridor);
        if (tasks.budgetSnapshot().horizontalTravel + travel > 24) return "range-ended";
        const safe = (state: WorldSnapshot) => {
          if (
            !valid(state) ||
            !sameCell(walkingCell(mc, state.botPosition), from) ||
            !dry(from) ||
            !dry(next)
          )
            return false;
          const here = state.botPosition,
            to = at(next),
            owner = state.ownerPosition!;
          if (
            [here, to].some(
              (p) =>
                horizontal(p, owner) < 24.5 ||
                horizontal(p, at(home)) < 24.5 ||
                horizontal(p, site) >= radius ||
                horizontal(p, state.worldSpawn!) <= 16,
            )
          )
            return false;
          if (
            state.nearbyEntities?.some(
              (e) => e.id !== mc.currentBotEntityId?.() && gap(e.position, to) < 1.7,
            )
          )
            return false;
          if (!state.nearbyHostiles.some((e) => watched.has(e.entityId))) return false;
          const relevant = state.nearbyHostiles.filter(
            (e) =>
              watched.has(e.entityId) ||
              (gap(here, e.position) <= 26 && Math.abs(e.position.y - here.y) <= 6),
          );
          return relevant.every(
            ({ position: p }) =>
              (to.x - here.x) * (p.x - here.x) + (to.z - here.z) * (p.z - here.z) <= 0 &&
              gap(to, p) > gap(here, p) + 0.01,
          );
        };
        if (!safe(w)) {
          this.note({ event: "blocked", from, next, position: w.botPosition, visible });
          return "unsafe-step";
        }
        charge("inspect_block");
        const probe = await mc.probeDryPath(from, next, ctx.signal);
        if (
          typeof probe === "string" ||
          probe.length !== 2 ||
          !sameCell(probe[0]!, from) ||
          !sameCell(probe[1]!, next)
        ) {
          this.note({ event: "probe-denied", from, next, probe });
          return "probe-denied";
        }
        const fresh = await read();
        if (!safe(fresh)) return "changed-before-dispatch";
        this.note({
          event: "step",
          from,
          next,
          owner: fresh.ownerPosition,
          position: fresh.botPosition,
          threats: fresh.nearbyHostiles.filter(
            (t) => watched.has(t.entityId) || gap(t.position, fresh.botPosition) <= 26,
          ),
        });
        const estimatedTravelDistance = budget.unconfirmedTravel() + travel;
        charge("move_to", travel);
        const result = await executor.execute(
          { kind: "move_to", position: next },
          {
            taskLease,
            worldGeneration: ctx.worldGeneration,
            owner: fresh.ownerPosition!,
            spawn: fresh.worldSpawn!,
            botPosition: fresh.botPosition,
            estimatedTravelDistance,
            reservedHorizontalTravel: travel,
            prepaidActionCosts: { toolCalls: 1, blockChanges: 0 },
          },
          { corridor, isLive: live },
        );
        if (result.status !== "completed" || !live()) return "move-unconfirmed";
        await sleep(60, undefined, { signal: ctx.signal });
        w = await read();
        if (
          !sameCell(walkingCell(mc, w.botPosition), next) ||
          horizontal(w.botPosition, at(home)) < 24
        )
          return "unexpected-landing";
        this.note({ event: "landed", position: w.botPosition, threats: trailThreats(w) });
      }
      return "lease-ended";
    } finally {
      if (budget.checkLease(lease).ok) budget.end();
    }
  }
}
