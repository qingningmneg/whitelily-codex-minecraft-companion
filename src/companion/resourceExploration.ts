import type { ActionExecutor } from "../actions/actionExecutor.js";
import type { Vec3 } from "../domain/types.js";
import type { TurnToolBudget, ToolActionKind } from "../mcp/toolBudget.js";
import type { ResourceLandmarkHint } from "../memory/resourceLandmarks.js";
import type { InspectedBlock, MinecraftPort } from "../minecraft/minecraftPort.js";
import {
  canLeave,
  horizontal,
  pathCharge,
  sameCell,
  splitPath,
  walkingCell,
  type Route,
} from "../resources/explorationRoute.js";
import { scanHere, SCAN_RADIUS, type Scan } from "../resources/explorationScan.js";
import { ExplorationSession } from "../resources/explorationSession.js";
import { matchesResourceSelector } from "../resources/resourceCatalog.js";
import {
  resourceGroupSchema,
  type InventoryView,
  type ResourceReadPort,
  type ResourceSearchPage,
  type ResourceSelector,
} from "../resources/resourceTypes.js";
import type { SafetyContext } from "../safety/safetyEngine.js";
import { effectiveTaskLimits, type TaskLease, type TaskLimits } from "../safety/taskBudget.js";
import type { TaskController, TaskDisclosure } from "./taskController.js";

export interface ScoutRequest {
  selector: ResourceSelector;
  radius: number;
}
export interface ScoutContext {
  trace?: import("../diagnostics/supportEvents.js").SupportTrace;
  minecraft: MinecraftPort;
  executor: ActionExecutor;
  budget: TurnToolBudget;
  taskController: TaskController;
  taskLease: TaskLease;
  worldGeneration: number;
  ownerUsername: string;
  safetyContextProvider: () => Promise<SafetyContext>;
  signal: AbortSignal;
  isCurrent: () => boolean;
  resourceLandmarks?:
    | {
        nearby(origin: Vec3, selector?: ResourceSelector): Promise<readonly ResourceLandmarkHint[]>;
        observe?(page: ResourceSearchPage, worldGeneration: number): void;
        reobserveMany?(
          blocks: readonly InspectedBlock[],
          observedAt: number,
        ): void | Promise<unknown>;
      }
    | undefined;
}
interface AssessedTarget {
  position: Vec3;
  tool: Route["tool"];
}
export interface ScoutResult {
  reply: string;
  completed: boolean;
  returned: boolean;
  found: boolean;
}

const labels = {
  wheat: "小麦",
  mature_wheat: "成熟小麦",
  iron_ore: "铁矿石",
  coal_ore: "煤矿石",
  oak_log: "橡木原木",
};
const actions: ToolActionKind[] = [
  "get_state",
  "search_resources",
  "assess_resources",
  "inspect_block",
  "move_to",
];
const directions = [
  [1, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
] as const;
const outward = [
  ...directions.map(([x, z]) => [x * 8, z * 8] as const),
  [5, 5],
  [5, -5],
  [-5, 5],
  [-5, -5],
] as const;

export function parseScout(text: string): ScoutRequest | null {
  if (text.length > 80 || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(text)) return null;
  const match = /^!scout +([a-z_]+) +([1-9]\d?)$/iu.exec(text.trim());
  if (!match || Number(match[2]) > 48) return null;
  const radius = Number(match[2]),
    id = match[1]!.toLowerCase();
  if (id === "oak_log") return { selector: { names: [id] }, radius };
  const group = resourceGroupSchema.safeParse(id);
  return group.success ? { selector: { group: group.data }, radius } : null;
}

export function scoutDisclosure(
  requested?: Partial<TaskLimits>,
  allowInventory = false,
): TaskDisclosure {
  const limits = effectiveTaskLimits(requested);
  return {
    goal: "在主人指定范围步行寻找资源，核实后返回起点。",
    expectedActions: allowInventory ? [...actions, "get_inventory"] : [...actions],
    limits: {
      maxToolCalls: Math.min(96, limits.maxToolCalls),
      maxHorizontalTravel: Math.min(128, limits.maxHorizontalTravel),
      maxDurationMs: Math.min(300_000, limits.maxDurationMs),
      maxBlockChanges: 0,
      maxDangerousOperations: 0,
    },
    stopCondition: "找到目标、无法验证安全路线或接近返程预算时停止探查。主人接管时立即停下。",
  };
}

function aborted() {
  return new DOMException("Scout revoked", "AbortError");
}
function atHome(at: Vec3, home: Vec3) {
  return at.y === home.y && horizontal(at, home) <= 1;
}
const pointKey = (p: Vec3) => [p.x, p.y, p.z].join(",");

/** A station borrows one tool turn. Moving consumes one action and one measured arrival,
 * including when the adapter reports that a previously checked path has changed. */
class Scout {
  private token: string | undefined;
  private home!: Vec3;
  private at!: Vec3;
  private session!: ExplorationSession;
  private readonly reviewed = new Set<string>();
  private readonly previousHints = new Map<string, string>();
  private readonly label: string;
  private message = "还没查完，暂时无法确认。";
  private found = false;
  private complete = false;
  private returned = false;
  private departed = false;
  private positionKnown = false;
  private reserve = 0;
  private unknown = false;
  private readonly mc: MinecraftPort;
  constructor(
    private readonly request: ScoutRequest,
    private readonly ctx: ScoutContext,
  ) {
    this.mc = ctx.minecraft;
    this.label = labels["group" in request.selector ? request.selector.group : "oak_log"];
  }
  private readonly live = () =>
    !this.ctx.signal.aborted &&
    this.ctx.isCurrent() &&
    this.ctx.taskController.isLeaseLive(this.ctx.taskLease) &&
    (!this.token || this.ctx.budget.checkLease(this.token).ok);
  private check() {
    if (!this.live()) throw aborted();
  }
  private async checked<T>(operation: Promise<T>, deadlineMs?: number): Promise<T> {
    const { signal } = this.ctx;
    let cancel!: () => void;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const interrupted = new Promise<never>((_, reject) => {
      cancel = () => reject(aborted());
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      if (deadlineMs !== undefined)
        timer = setTimeout(() => reject(new Error("Observation timed out")), deadlineMs);
    });
    try {
      const result = await Promise.race([operation, interrupted]);
      this.check();
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }
  private begin() {
    this.check();
    const allowed = this.ctx.taskController.current()!.disclosure.expectedActions;
    const allowedActions = ([...actions, "get_inventory"] as ToolActionKind[]).filter((kind) =>
      allowed.includes(kind),
    );
    this.token = this.ctx.budget.begin(this.ctx.taskLease, { allowedActions });
  }
  private end() {
    if (this.token && this.ctx.budget.checkLease(this.token).ok) this.ctx.budget.end();
    this.token = undefined;
  }
  private left() {
    const b = this.ctx.taskController.budgetSnapshot();
    return {
      travel: b.limits.maxHorizontalTravel - b.horizontalTravel,
      calls: b.limits.maxToolCalls - b.toolCalls,
      ms: b.limits.maxDurationMs + this.ctx.taskLease.startedAt - Date.now(),
    };
  }
  private charge(kind: ToolActionKind, legs = this.reserve, distance = 0) {
    this.check();
    const { calls, ms, travel } = this.left();
    // Leave time for the admitted read as well as for the reserved return legs.
    const readTime =
      kind === "search_resources"
        ? 2000
        : kind === "assess_resources" || kind === "get_inventory"
          ? 2000
          : kind === "inspect_block"
            ? 1000
            : 0;
    if (!canLeave(0, legs, calls - 1, ms - readTime) || distance > travel) return false;
    return this.ctx.budget.consume(kind, this.token, distance ? { horizontalTravel: distance } : {})
      .ok;
  }
  private async measure() {
    if (!this.charge("get_state", 0)) throw new Error("No position budget");
    const world = await this.checked(this.mc.snapshot(this.ctx.ownerUsername), 2000);
    if (world.health <= 0 || world.nearbyHostiles.length > 0) throw aborted();
    this.at = walkingCell(this.mc, world.botPosition);
    if (![this.at.x, this.at.y, this.at.z].every(Number.isSafeInteger))
      throw new Error("Invalid position");
    this.positionKnown = true;
  }
  private inRange(p: Vec3) {
    return horizontal(p, this.home) <= this.request.radius;
  }
  private async path(from: Vec3, to: Vec3) {
    this.check();
    if (!this.mc.probeDryPath || !this.inRange(to)) return null;
    const path = await this.checked(this.mc.probeDryPath(from, to, this.ctx.signal));
    if (typeof path === "string") {
      if (path === "unknown") this.unknown = true;
      return null;
    }
    if (
      !path.length ||
      !sameCell(path[0]!, from) ||
      !sameCell(path.at(-1)!, to) ||
      !path.every((p) => this.inRange(p))
    )
      return null;
    splitPath(path);
    return path;
  }
  private async homePath() {
    const home = atHome(this.at, this.home);
    const path = await this.path(this.at, home ? this.at : this.home);
    this.returned = home && !!path;
    return path;
  }
  private async makeRoute(stand: Vec3, tool: Route["tool"], target?: Vec3): Promise<Route | null> {
    if (!this.inRange(stand) || !canLeave(0, this.reserve, this.left().calls, this.left().ms - 500))
      return null;
    const outPath = await this.path(this.at, stand);
    if (!outPath) return null;
    const backPath = await this.path(stand, this.home);
    if (!backPath) return null;
    const { calls, ms } = this.left();
    if (!canLeave(splitPath(outPath).length, splitPath(backPath).length, calls, ms)) return null;
    return {
      stand,
      tool,
      ...(target ? { target } : {}),
      outPath,
      backPath,
      out: pathCharge(outPath),
      back: pathCharge(backPath),
    };
  }
  private async alternatives(scan: Scan, reader: ResourceReadPort) {
    const options: Route[] = [];
    const assessed: AssessedTarget[] = [];
    if (scan.state === "empty_loaded") {
      for (const [dx, dz] of outward) {
        for (const dy of [0, 1, -1, 2, -2]) {
          const route = await this.makeRoute(
            { x: this.at.x + dx, y: this.at.y + dy, z: this.at.z + dz },
            "unknown",
          );
          if (route) {
            options.push(route);
            break;
          }
        }
      }
    } else if (scan.state === "found") {
      if (!this.charge("assess_resources")) {
        this.unknown = true;
        return { routes: options, assessed };
      }
      const assessments = await this.checked(
        reader.assessResources(
          scan.candidates.map((c) => c.candidateId),
          this.ctx.signal,
        ),
        2000,
      );
      let inventory: InventoryView | undefined;
      if (
        reader.toolForBlock &&
        this.ctx.budget.authorizedActions(this.token).includes("get_inventory") &&
        this.charge("get_inventory")
      ) {
        inventory = await this.checked(
          reader.inventory(this.ctx.signal).catch(() => undefined),
          2000,
        );
      }
      for (const c of scan.candidates) {
        const a = assessments.find((a) => a.candidateId === c.candidateId);
        if (
          !a ||
          a.reachability === "no" ||
          a.dangers.length ||
          a.additionalBlockChanges ||
          !this.inRange(c.position)
        )
          continue;
        const tool = inventory?.complete
          ? (reader.toolForBlock?.(c.blockName, inventory) ?? "unknown")
          : "unknown";
        assessed.push({ position: c.position, tool });
        for (const [dx, dz] of directions) {
          const route = await this.makeRoute(
            { x: c.position.x + dx, y: c.position.y, z: c.position.z + dz },
            tool,
            c.position,
          );
          if (route) options.push(route);
        }
      }
    }
    return { routes: options, assessed };
  }
  private async inspect(position: Vec3) {
    if (!this.charge("inspect_block")) return null;
    const observedAt = Date.now();
    const block = await this.checked(this.mc.inspectBlock(position), 500);
    if (!block || !sameCell(block.position, position)) return null;
    await this.checked(
      Promise.resolve(this.ctx.resourceLandmarks?.reobserveMany?.([block], observedAt)),
      500,
    );
    return block;
  }
  private initialDirection(reader: ResourceReadPort) {
    if (this.departed || !reader.resourceDirection || this.request.radius <= SCAN_RADIUS) return;
    const { calls, ms, travel } = this.left();
    // Keep the first outbound and return legs available even after paying for this optional read.
    if (travel < 24 || !canLeave(1, 1, calls - 1, ms - 2000) || !this.charge("search_resources"))
      return;
    const point = reader.resourceDirection(
      this.request.selector,
      this.request.radius,
      this.ctx.signal,
    );
    this.check();
    if (point) this.session.guide(point);
  }
  private async hints() {
    const landmarks = this.ctx.resourceLandmarks;
    if (!landmarks || !canLeave(0, this.reserve, this.left().calls, this.left().ms - 500))
      return [];
    const nearby = await this.checked(
      landmarks.nearby(this.at, this.request.selector).catch(() => []),
      500,
    );
    const result: ResourceLandmarkHint[] = [];
    for (const hint of nearby.slice(0, 6)) {
      const key = pointKey(hint.position);
      if (this.reviewed.has(key) || !this.inRange(hint.position)) continue;
      if (horizontal(this.at, hint.position) > SCAN_RADIUS) {
        result.push(hint);
        continue;
      }
      this.reviewed.add(key);
      await this.inspect(hint.position);
    }
    return result;
  }
  private async verify(target: Vec3, assessed: readonly AssessedTarget[]) {
    // An adjacent block in the same stack can obscure the centre of the route target.
    // Only retry candidates that independently passed this station's scan and assessment.
    const column = assessed
      .filter(
        ({ position: p }) => p.x === target.x && p.z === target.z && Math.abs(p.y - target.y) <= 1,
      )
      .sort((a, b) => Math.abs(a.position.y - target.y) - Math.abs(b.position.y - target.y));
    let obscured = false;
    for (const { position, tool } of column) {
      const block = await this.inspect(position);
      if (
        !block ||
        !matchesResourceSelector(this.request.selector, {
          blockName: block.name,
          properties: block.properties,
        })
      )
        break;
      if (!this.mc.canSeeTarget?.(position)) {
        obscured = true;
        continue;
      }
      this.found = true;
      this.complete = true;
      this.message =
        "找到" + this.label + "了。" + (tool === "missing" ? "目前缺少合适的工具。" : "");
      return;
    }
    this.message = obscured
      ? "查到了" + this.label + "的方块记录，但视线受阻，没能核实。"
      : "现场还没核实到" + this.label + "。";
  }
  private async walk(path: readonly Vec3[], back: readonly Vec3[] | null) {
    const legs = splitPath(path);
    const corridor = legs[0]!;
    const position = corridor.at(-1)!;
    const distance = pathCharge(corridor);
    const safety = await this.checked(this.ctx.safetyContextProvider(), 2000);
    if (safety.botPosition && !sameCell(this.at, walkingCell(this.mc, safety.botPosition)))
      throw aborted();
    const { calls, ms, travel } = this.left();
    if (
      !canLeave(legs.length, back ? splitPath(back).length : 0, calls, ms) ||
      pathCharge(path) + (back ? pathCharge(back) + 8 : 0) > travel
    )
      return false;
    if (!this.charge("move_to", 0, distance)) return false;
    this.ctx.budget.recordHorizontalTravel(distance);
    this.departed = true;
    // Never infer arrival from a position captured before the last attempted move.
    this.positionKnown = false;
    this.returned = false;
    const stop = () => {
      if (this.ctx.taskController.isLeaseLive(this.ctx.taskLease))
        this.ctx.executor.stopAll({ preserveTask: true });
    };
    this.ctx.signal.addEventListener("abort", stop, { once: true });
    try {
      this.check();
      const result = await this.checked(
        this.ctx.executor.execute(
          { kind: "move_to", position },
          {
            ...safety,
            taskLease: this.ctx.taskLease,
            worldGeneration: this.ctx.worldGeneration,
            botPosition: this.at,
            estimatedTravelDistance: distance,
            reservedHorizontalTravel: distance,
            prepaidActionCosts: { toolCalls: 1, blockChanges: 0 },
          },
          { isLive: this.live, corridor },
        ),
      );
      if (result.status === "cancelled") throw aborted();
      await this.measure();
      return result.status === "completed" && sameCell(this.at, position);
    } finally {
      this.ctx.signal.removeEventListener("abort", stop);
    }
  }
  private async station() {
    const back = await this.homePath();
    if (!back) return false;
    this.reserve = splitPath(back).length;
    if (!canLeave(0, this.reserve, this.left().calls, this.left().ms - 5000)) return false;
    const reader = this.mc.getResourceReader?.();
    if (!reader) return false;
    reader.bindTurn(this.token!);
    const scan = await this.checked(
      scanHere(
        reader,
        this.request.selector,
        this.ctx.signal,
        () => this.charge("search_resources"),
        (page) => {
          this.check();
          this.ctx.resourceLandmarks?.observe?.(page, this.ctx.worldGeneration);
        },
        (candidate) => this.previousHints.get(pointKey(candidate.position)) === candidate.blockName,
      ),
    );
    if (scan.state === "partial" || scan.state === "unknown") {
      this.message = "还没查完，暂时无法确定有没有" + this.label + "。";
      return false;
    }
    const hints = scan.state === "empty_loaded" ? await this.hints() : [];
    // Only a preceding station's unresolved hints qualify. The current scan may
    // already have published new landmarks, which are not historical evidence.
    this.previousHints.clear();
    for (const hint of hints) this.previousHints.set(pointKey(hint.position), hint.blockName);
    if (scan.state === "empty_loaded") this.initialDirection(reader);
    this.unknown = false;
    const { routes, assessed } = await this.alternatives(scan, reader);
    this.check();
    const route = this.session.next(this.at, scan, hints, routes, this.left().travel);
    if (typeof route === "string") {
      if (scan.state === "empty_loaded") {
        this.complete = true;
        this.message =
          "已查的加载范围内未发现" +
          this.label +
          "。" +
          (this.unknown ? "前方路线还不能确认。" : "");
      } else
        this.message =
          "查到了" +
          this.label +
          "的方块记录，但" +
          (this.unknown ? "还不能确认路线。" : "当前路线受阻。");
      return false;
    }
    if (!sameCell(route.stand, this.at)) {
      const leg = splitPath(route.outPath)[0]!;
      const end = leg.at(-1)!;
      // A long detour might not be reversible from its first stopping point.
      const backNow = await this.path(end, this.home);
      if (!backNow || !(await this.walk(leg, backNow))) {
        this.session.failed(end);
        this.message = "当前路线受阻，已停止探查。";
        return false;
      }
    }
    if (route.target && sameCell(route.stand, this.at)) {
      const path = await this.homePath();
      if (!path) return false;
      this.reserve = splitPath(path).length;
      await this.verify(route.target, assessed);
      // Only spend spare calls after verifying the target and reserving the way home.
      if (this.found && this.ctx.resourceLandmarks?.reobserveMany) {
        for (const position of this.session.unverifiedHints(this.at, scan)) {
          const key = pointKey(position);
          if (this.reviewed.has(key)) continue;
          this.reviewed.add(key);
          await this.inspect(position);
        }
      }
      return false;
    }
    return true;
  }
  private async returnHome() {
    let failures = 0;
    for (let i = 0; i < 24; ++i) {
      this.check();
      const path = await this.homePath();
      if (!path || this.returned) return;
      this.begin();
      try {
        if (!(await this.walk(path, null)) && ++failures >= 2) return;
      } finally {
        this.end();
      }
    }
  }
  async run(): Promise<ScoutResult> {
    this.check();
    try {
      for (let n = 0; n <= 6; n++) {
        this.begin();
        try {
          if (!n) {
            await this.measure();
            this.home = this.at;
            this.session = new ExplorationSession(this.home, this.request.radius);
          }
          if (!(await this.station())) break;
        } finally {
          this.end();
        }
      }
    } catch (error) {
      this.check();
      if (error instanceof Error && error.name === "AbortError") throw error;
    }
    this.check();
    if (this.home && this.departed && this.positionKnown) {
      try {
        await this.returnHome();
      } catch (error) {
        this.check();
        if (error instanceof Error && error.name === "AbortError") throw error;
      }
    }
    this.check();
    const status = this.returned
      ? this.departed
        ? "我已经回到出发点。"
        : "我还在出发点。"
      : "没能确认安全返回，已停下。";
    return {
      reply: this.message + status,
      completed: this.complete && this.returned,
      found: this.found,
      returned: this.returned,
    };
  }
}

export async function runExploration(
  request: ScoutRequest,
  ctx: ScoutContext,
): Promise<ScoutResult> {
  if (!Number.isSafeInteger(request.radius) || request.radius < 1 || request.radius > 48)
    throw new Error("Invalid scout radius");
  return new Scout(request, ctx).run();
}
