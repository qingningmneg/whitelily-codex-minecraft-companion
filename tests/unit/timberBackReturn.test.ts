import { expect, it, vi } from "vitest";
import { diagnosticLog } from "../../src/diagnostics/diagnosticLogSummary.js";
import type { Vec3, WorldSnapshot } from "../../src/domain/types.js";
import type { HouseWoodTools } from "../../src/companion/houseWoodTools.js";
import type { ScoutContext } from "../../src/companion/resourceExploration.js";
import { TimberCamp, campDisclosure } from "../../src/companion/timberCamp.js";

vi.mock("node:timers/promises", async (load) => ({
  ...(await load<typeof import("node:timers/promises")>()),
  setTimeout: async () => undefined,
}));

// A stationary item is behind the north post. Only the eastern route is open.
const c = { x: -31, y: 68, z: 30 };
const north = { ...c, z: 29 };
const upper = { ...north, y: 69 };
const west = { ...c, x: -32 };
const cuts = [upper, north, { ...west, y: 69 }, west, { ...west, y: 70 }];
const route = [
  c,
  { ...c, x: -30 },
  { ...north, x: -30 },
  { x: -30, y: 68, z: 28 },
  { ...c, z: 28 },
  { ...west, z: 28 },
];
const at = { x: -31.48, y: 68, z: 28.35 };
const key = (p: Vec3) => [p.x, p.y, p.z].join();
const center = (p: Vec3) => ({ ...p, x: p.x + 0.5, z: p.z + 0.5 });
const dig = (p: Vec3) => "dig " + key(p);
const walk = (p: Vec3) => "walk " + key(p);
const edge = (a: Vec3, b: Vec3) => key(a) + ">" + key(b);
const out = (n: number) => [dig(upper), ...route.slice(1, n + 1).map(walk)];
const back = (n: number) => route.slice(0, n).reverse().map(walk);
type Fault =
  | "south sealed"
  | "slide"
  | "rolling"
  | "exit blocked"
  | "reverse blocked"
  | "foreign"
  | "over budget"
  | "late"
  | "hostile"
  | "wrong receipt"
  | "missing increment"
  | "off center";

function scenario(
  fault?: Fault,
  pickup: 4 | 5 = 5,
  failTrace = false,
  sample?: (observations: number) => Vec3,
  raised = false,
) {
  // Only the south upper block has been removed.
  const sealed = fault === "south sealed";
  const firstId = sealed ? 706 : 707;
  const firstUpper = sealed ? { ...c, z: c.z + 1, y: c.y + 1 } : upper;
  const remaining = sealed
    ? [
        firstUpper,
        { ...c, z: c.z + 1 },
        { ...c, y: c.y + 2 },
        { ...c, x: c.x + 1, y: c.y + 1 },
        { ...c, x: c.x + 1 },
        ...cuts,
      ]
    : cuts;
  const landing = route[pickup]!;
  // The owner, build site, remaining axe uses, timings and pickup are synthetic.
  const owner = { x: -70.5, y: 68, z: -9.5 };
  const site = { x: -71, y: 68, z: 10 };
  const installed = new Map(remaining.map((p) => [key(p), p] as const));
  const terrain = new Set(installed.keys());
  const recovered = new Set<number>(sealed ? [] : [701, 702, 703, 704, 705]);
  const actions: string[] = [];
  const probes: string[] = [];
  const moves: Vec3[][] = [];
  const initialTravel = sealed ? 0 : fault === "over budget" ? 15 : 14;
  let travel = initialTravel;
  let bot = center(c);
  let stock = sealed ? 101 : 96;
  let loose = false;
  let receipt: number | undefined;
  let toolCalls = 0;
  let disposed = 0;
  let attempts = 0;
  let atBaseCut: unknown;
  const kit = {
    ready: true,
    remaining: 56,
    isCurrent: () => true,
    usedOne() {
      this.remaining--;
    },
  };
  const camp = new TimberCamp(
    c,
    kit as unknown as HouseWoodTools,
    () => true,
    () => {},
    sample ? "cleared-column" : "surveyed-route",
  );
  Object.assign(camp, { before: sealed ? 111 : 101, installed, recovered });
  const disclosure = campDisclosure("recover", c, remaining.length);
  let observations = 0;
  const logs = () => {
    if (!loose) return [];
    if (sealed && sample) return [{ id: firstId, position: sample(observations) }];
    const position =
      (fault === "slide" && observations === 1) || (fault === "rolling" && observations % 2 === 1)
        ? { x: -31.39, y: 68, z: 28.46 }
        : { ...at };
    return [{ id: firstId, position: sealed ? { x: -30.4, y: 68, z: 32.7 } : position }];
  };
  const snapshot = (): WorldSnapshot => ({
    botPosition: { ...bot },
    ownerPosition: owner,
    worldSpawn: owner,
    weather: "clear",
    health: 20,
    food: 20,
    nearbyHostiles: [],
    nearbyEntities: [
      ...logs().map((d) => ({ ...d, kind: "item" })),
      ...(fault === "foreign" && loose
        ? [{ id: 9000, kind: "item", position: center(route[5]!) }]
        : []),
    ],
    timeOfDay: 3000,
    inventorySummary: [{ name: "oak_log", count: stock }],
  });

  const minecraft = {
    snapshot: async () => {
      if (loose) observations++;
      return snapshot();
    },
    campSafetySnapshot: () => {
      const w = snapshot();
      if (attempts === 3 && fault === "hostile")
        w.nearbyHostiles.push({ entityId: 8, kind: "skeleton", position: center(route[3]!) });
      if (attempts === 6 && fault === "late") w.timeOfDay = 6486;
      return w;
    },
    journeyCell: (p: Vec3) => {
      const log = terrain.has(key(p)) || (fault === "exit blocked" && key(p) === key(route[3]!));
      const floor = (p.y >= 65 && p.y <= 67) || (raised && p.x === -30 && p.z === 32 && p.y === 68);
      const ground =
        p.x === -30 && p.z === 28 && p.y >= 66
          ? "sand"
          : p.x === -30 && p.z === 30
            ? "dirt"
            : "grass_block";
      return {
        name: log ? "oak_log" : floor ? ground : "air",
        ground: floor || log,
        clear: !log && !floor,
        sky: 15,
      };
    },
    probeDryPath: async (a: Vec3, b: Vec3) => {
      probes.push(edge(a, b));
      if (a.y !== 68 || b.y !== 68 || Math.abs(a.x - b.x) + Math.abs(a.z - b.z) !== 1)
        return "not a flat single step";
      if (fault === "reverse blocked" && edge(a, b) === edge(route[5]!, route[4]!))
        return "blocked";
      return [a, b];
    },
    followPositions: () => ({ owner, bot }),
    woodenAxeUses: () => ({ remaining: kit.remaining, held: kit.remaining }),
    currentMainHand: () => "wooden_axe",
    canSeeTarget: () => true,
    inspectBlock: async (p: Vec3) => ({
      name: terrain.has(key(p)) ? "oak_log" : "air",
      position: p,
    }),
    currentDroppedLogs: logs,
    watchLogDrop: (p: Vec3) => {
      const first = key(p) === key(firstUpper);
      const id = first ? firstId : 709 + remaining.findIndex((v) => key(v) === key(p));
      let received: number | undefined;
      const liveDrop = () => (first ? logs().find((d) => d.id === id) : undefined);
      const collectedId = () => (first ? receipt : received);
      return {
        removed() {
          if (first) loose = true;
          else {
            stock++;
            received = id;
          }
        },
        liveDrop,
        matches: (n: number) => liveDrop()?.id === n,
        collectedId,
        collected: (n: number) => collectedId() === n,
        dispose: () => disposed++,
      };
    },
  };
  const pickups: Record<string, unknown>[] = [];
  const trace: NonNullable<ScoutContext["trace"]> = (event, fields) => {
    if (event !== "camp_pickup") return;
    pickups.push({ event, ...fields });
    if (failTrace) throw Error("trace unavailable");
  };
  const ctx = {
    trace,
    minecraft,
    signal: new AbortController().signal,
    isCurrent: () => true,
    taskController: {
      budgetSnapshot: () => ({ limits: disclosure.limits, toolCalls, horizontalTravel: travel }),
      current: () => ({ disclosure }),
      isLeaseLive: () => true,
      allowsTaskAction: () => true,
    },
    budget: {
      begin: () => true,
      end: () => {},
      snapshot: () => ({}),
      checkLease: () => ({ ok: true }),
      consume: (_kind: string, _lease: unknown, cost: { horizontalTravel: number }) => ({
        ok:
          ++toolCalls <= disclosure.limits.maxToolCalls &&
          travel + cost.horizontalTravel <= disclosure.limits.maxHorizontalTravel,
      }),
      recordHorizontalTravel: (n: number) => (travel += n),
      unconfirmedTravel: () => 0,
    },

    executor: {
      isBusy: () => false,
      execute: async (
        a: { kind: string; position: Vec3 },
        _: unknown,
        fence: { roadStillSafe(): boolean; corridor?: Vec3[] },
      ) => {
        if (a.kind === "move_to") attempts++;
        if (!fence.roadStillSafe()) return { status: "denied" };
        const p = a.position;
        if (a.kind === "dig_block") {
          if (key(p) === key(north))
            atBaseCut = { bot: { ...bot }, receipt, stock, verified: recovered.has(707), loose };
          actions.push(dig(p));
          terrain.delete(key(p));
        } else if (a.kind === "move_to") {
          moves.push(fence.corridor ?? []);
          actions.push(walk(p));
          bot = center(p);
          if (key(p) === key(c) && fault === "off center") bot.x += 0.4;
          if (key(p) === key(landing) && loose) {
            loose = false;
            if (fault !== "missing increment") stock++;
            receipt = fault === "wrong receipt" ? 708 : 707;
            actions.push("pickup " + receipt);
          }
        } else actions.push(a.kind);
        return { status: "completed" };
      },
    },
  } as unknown as ScoutContext;
  return {
    pickups,
    actions,
    probes,
    moves,
    terrain,
    recovered,
    camp,
    observations: () => observations,
    limit: disclosure.limits.maxHorizontalTravel,
    run: () => camp.run(ctx, "recover", site),
    state: () => ({ stock, travel, disposed, attempts, atBaseCut }),
  };
}

it.each([
  ["south-east", -29.72, 68, -29.71, 68, 32.4, "柱旁，最后见于柱脚东南侧相邻格"],
  ["south-west", -31.4, 68, -31.4, 68, 32.5, "柱旁，最后见于柱脚西南侧相邻格"],
  ["behind", -30.4, 68, -30.4, 68, 32.7, "柱外，最后见于柱脚南侧相邻格"],
  ["crossing", -30.01, 68, -29.99, 68, 32.4, "柱旁"],
  ["previous height", -29.7, 68.03, -29.7, 68, 32.4, "柱旁"],
  ["bank", -29.7, 69, -29.7, 69, 32.4, "柱外高一格的地面"],
  ["post top", -30.5, 69, -30.5, 69, 32.05, "下层原木顶面"],
] as const)(
  "describes the sealed south drop using only the last two observations (%s)",
  async (kind, previousX, previousY, x, y, z, location) => {
    const s = scenario(
      "south sealed",
      5,
      false,
      (n) => (n < 3 ? { x: previousX, y: previousY, z } : { x, y, z }),
      kind === "bank",
    );
    expect(await s.run()).toBe(false);
    expect(s.camp.pauseMessage).toBe(
      "南柱上层有 1 根原木落在" +
        location +
        "，东西两侧仍封着。为防掉落物合堆，我保留了下层，还有 9 根未拆",
    );
    expect(s.actions).toEqual([dig({ x: -31, y: 69, z: 31 })]);
    expect(s.observations()).toBe(3);
    expect(s.probes).toEqual([]);
    expect(s.moves).toEqual([]);
    expect(s.state()).toMatchObject({ travel: 0, attempts: 0, stock: 101 });
    expect(s.terrain.has(key({ ...c, z: 31 }))).toBe(true);
    expect(s.recovered.size).toBe(0);
    expect(s.pickups).toEqual([expect.objectContaining({ reason: "blocked", settleLeft: 3 })]);
  },
);

it("explains the blocked first exit, preserving every other log and the live drop", async () => {
  const s = scenario("south sealed");
  expect(await s.run()).toBe(false);
  expect(s.actions).toEqual([dig({ x: -31, y: 69, z: 31 })]);
  expect(s.state().stock).toBe(101);
  expect(s.terrain.size).toBe(9);
  expect(s.recovered.size).toBe(0);
  expect(s.probes).toHaveLength(0);
  expect(s.camp.pauseMessage).toMatch(/南柱.*1 根.*东.*西.*9 根/u);
  expect(s.camp.pauseMessage).not.toMatch(/706|已收回|已入包|继续建造/u);
});
it.each([4, 5] as const)(
  "collects the original item at step %i and retraces only steps taken",
  async (n) => {
    const s = scenario(undefined, n);
    expect(s.limit).toBe(24);
    expect(await s.run()).toBe(true);
    expect(s.actions).toEqual([...out(n), "pickup 707", ...back(n), ...cuts.slice(1).map(dig)]);
    const path = [...route.slice(0, n + 1), ...route.slice(0, n).reverse()];
    expect(s.moves).toEqual(path.slice(1).map((to, i) => [path[i], to]));
    for (const [a, b] of s.moves) expect(s.probes).toContain(edge(a!, b!));
    expect(s.state()).toEqual({
      atBaseCut: { bot: center(c), receipt: 707, stock: 97, verified: true, loose: false },
      stock: 101,
      travel: 14 + 2 * n,
      disposed: 5,
      attempts: 2 * n,
    });
    expect(s.recovered.size).toBe(10);
  },
);

it.each([
  "reverse blocked",
  "foreign",
  "over budget",
  "late",
  "hostile",
  "wrong receipt",
  "missing increment",
  "off center",
] as const)("simulates %s and preserves the north base and west column", async (fault) => {
  const s = scenario(fault);
  expect(await s.run()).toBe(false);
  expect(s.terrain).toEqual(new Set(cuts.slice(1).map(key)));
  expect(s.actions.filter((a) => a.startsWith("dig "))).toEqual([dig(upper)]);
  expect(s.state().travel).toBeLessThanOrEqual(24);
  if (fault === "reverse blocked") expect(s.probes).toContain(edge(route[5]!, route[4]!));
  if (fault === "hostile") {
    expect(s.actions).toEqual(out(2));
    expect(s.state().attempts).toBe(3);
  } else if (fault === "late") {
    expect(s.actions).toEqual([...out(5), "pickup 707"]);
    expect(s.state().attempts).toBe(6);
  } else if (fault === "off center") {
    expect(s.actions).toEqual([...out(5), "pickup 707", ...back(5)]);
  } else if (fault === "wrong receipt" || fault === "missing increment") {
    expect(s.actions).toEqual([...out(5), fault === "wrong receipt" ? "pickup 708" : "pickup 707"]);
    expect(s.state().stock).toBe(fault === "wrong receipt" ? 97 : 96);
    expect(s.recovered.size).toBe(5);
  } else {
    expect(s.actions).toEqual([dig(upper)]);
    expect(s.state().attempts).toBe(0);
  }
});

it("waits within the existing allowance until the same log has settled", async () => {
  const s = scenario("slide");
  expect(await s.run()).toBe(true);
  expect(s.actions).toEqual([...out(5), "pickup 707", ...back(5), ...cuts.slice(1).map(dig)]);
});
it.each(["rolling", "exit blocked"] as const)(
  "explains the safety stop for %s without another swing",
  async (fault) => {
    const s = scenario(fault);
    expect(await s.run()).toBe(false);
    expect(s.actions).toEqual([dig(upper)]);
    expect(s.camp.pauseMessage).toMatch(fault === "rolling" ? /停稳|稳定/ : /绕行|路线/);
  },
);

it.each([
  ["reverse blocked", /反向|回程/],
  ["foreign", /物品/],
  ["over budget", /额度/],
  ["wrong receipt", /拾取|入包/],
] as const)("explains the upper column stop: %s", async (fault, reason) => {
  const s = scenario(fault);
  expect(await s.run()).toBe(false);
  expect(s.camp.pauseMessage).toMatch(reason);
});

it.each([
  ["south sealed", "blocked", 1204],
  ["exit blocked", "path", 1511],
] as const)("exports a safe upper stop for %s", async (fault, reason, radius) => {
  const s = scenario(fault);
  expect(await s.run()).toBe(false);
  const row = {
    event: "camp_pickup",
    status: "stopped",
    reason,
    dropState: "in_range",
    count: 1,
    dropHeightMilli: 0,
    dropRadiusMilli: radius,
    ...(reason === "blocked"
      ? {
          feetDxMilli: 100,
          feetDzMilli: 2200,
          pickupXInside: true,
          pickupZInside: false,
          dropSameCellXZ: true,
        }
      : {}),
    settleLeft: 3,
  };
  expect(s.pickups).toEqual([row]);
  const summary = diagnosticLog(JSON.stringify(s.pickups[0]), false);
  expect(JSON.parse(summary.log.value)).toEqual(row);
  expect(s.probes).toHaveLength(0);
  expect(s.moves).toHaveLength(0);
  expect(s.actions).toHaveLength(1);
});

it("uses unrounded feet distances even when both axes round to 1425", async () => {
  const s = scenario("south sealed", 5, false, () => ({ x: -29.0749, y: 68, z: 31.9249 }));
  expect(await s.run()).toBe(false);
  expect(s.observations()).toBe(3);
  expect(s.pickups).toMatchObject([
    {
      reason: "blocked",
      feetDxMilli: 1425,
      feetDzMilli: 1425,
      pickupXInside: false,
      pickupZInside: true,
      dropSameCellXZ: true,
      settleLeft: 3,
    },
  ]);
  expect(s.actions).toEqual([dig({ x: -31, y: 69, z: 31 })]);
  expect(s.probes).toHaveLength(0);
  expect(s.moves).toHaveLength(0);
});

it("reports a short slide across a cell edge without spending another check", async () => {
  const s = scenario("south sealed", 5, false, (sample) => ({
    x: sample % 2 ? -30.01 : -29.99,
    y: 68,
    z: 32.7,
  }));
  expect(await s.run()).toBe(false);
  expect(s.observations()).toBe(3);
  expect(s.pickups).toMatchObject([{ reason: "blocked", dropSameCellXZ: false, settleLeft: 3 }]);
  expect(s.actions).toEqual([dig({ x: -31, y: 69, z: 31 })]);
  expect(s.probes).toHaveLength(0);
  expect(s.moves).toHaveLength(0);
});

it("preserves the sealed upper stop when the trace sink throws", async () => {
  const s = scenario("south sealed", 5, true);
  expect(await s.run()).toBe(false);
  expect(s.pickups).toHaveLength(1);
  expect(s.camp.pauseMessage).toMatch(/南柱.*东西两侧仍封着.*9 根/u);
  expect(s.actions).toEqual([dig({ x: -31, y: 69, z: 31 })]);
  expect(s.probes).toHaveLength(0);
  expect(s.terrain.size).toBe(9);
  expect(s.state().stock).toBe(101);
  expect(s.recovered.size).toBe(0);
});

it.each(["rolling", "reverse blocked", "slide"] as const)(
  "does not label %s as an upper no-route stop",
  async (fault) => {
    const s = scenario(fault);
    expect(await s.run()).toBe(fault === "slide");
    expect(s.pickups.some((row) => row["status"] === "stopped")).toBe(false);
  },
);
