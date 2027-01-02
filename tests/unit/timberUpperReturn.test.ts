import { expect, it, vi } from "vitest";
import { HouseNight } from "../../src/companion/houseNight.js";
import type { HouseShelter } from "../../src/companion/houseShelter.js";
import { LoggingConsent } from "../../src/companion/loggingConsent.js";
import type { DetourRequest } from "../../src/companion/loggingConsent.js";
import type { Vec3, WorldSnapshot } from "../../src/domain/types.js";
import type { HouseWoodTools } from "../../src/companion/houseWoodTools.js";
import type { ScoutContext } from "../../src/companion/resourceExploration.js";
import { TimberCamp, campDisclosure } from "../../src/companion/timberCamp.js";

vi.mock("node:timers/promises", async (load) => ({
  ...(await load<typeof import("node:timers/promises")>()),
  setTimeout: async () => undefined,
}));

const c = { x: -48, y: 66, z: 47 };
const south = { ...c, z: 48 };
const corner = { ...south, x: -47 };
const east = { ...c, x: -47 };
const upper = { ...east, y: 67 };
const cuts = [
  upper,
  east,
  { ...c, z: 46, y: 67 },
  { ...c, z: 46 },
  { ...c, x: -49, y: 67 },
  { ...c, x: -49 },
  { ...c, x: -49, y: 68 },
];
const key = (p: Vec3) => [p.x, p.y, p.z].join();
const center = (p: Vec3) => ({ ...p, x: p.x + 0.5, z: p.z + 0.5 });
const dig = (p: Vec3) => "dig " + key(p);
const walk = (p: Vec3) => "walk " + key(p);
const outward = [dig(upper), walk(south), walk(corner)];
const roundTrip = [...outward, "pickup 804", walk(south), walk(c)];
const outer = { x: -46, y: 67, z: 46 };
type Fault =
  | "mid swing"
  | "mid owner"
  | "mid rain"
  | "mid lost"
  | "mid sunset"
  | "ceiling"
  | "unsupported"
  | "shifted"
  | "height"
  | "stock drift"
  | "outside radius"
  | "lost"
  | "merged"
  | "foreign"
  | "far"
  | "blocked"
  | "no return"
  | "wrong receipt"
  | "hostile"
  | "late"
  | "short budget"
  | "early receipt"
  | "late dispatch receipt"
  | "off center";

type StopFixture = {
  change: (w: WorldSnapshot) => void;
  nearCorner?: boolean;
  elapsed?: () => number;
  collectAtCorner?: "early" | "late" | "missing";
  backStrip?: boolean;
  traceThrows?: boolean;
  columnOnly?: boolean;
  landingSample?: "behind" | "crossing";
  inReach?: boolean;
  postEdge?: Vec3;
  looseFrom?: Vec3;
  collectAt?: Vec3;
  receiptAt?: 1 | 2 | 4;
  centreReceipt?: "same" | "other";
  centreLag?: number;
  revokeOnSync?: boolean;
  reappearOnSync?: boolean;
  replaceOnSync?: boolean;
  afterReceipt?: (w: WorldSnapshot) => void;
};
function scenario(
  fault?: Fault,
  bank: "flat" | "up" | "headroom" | "steep" | "outer" = "flat",
  stop?: StopFixture,
) {
  const pickups: Record<string, unknown>[] = [];
  const landing =
    stop?.landingSample === "behind"
      ? { ...east, x: east.x + 1 }
      : bank === "outer"
        ? outer
        : bank === "flat"
          ? corner
          : { ...corner, y: 67 };
  const owner = { x: -88.5, y: 66, z: 7.5 };
  const site = { x: -88, y: 66, z: 27 };
  // A stable item outside the upper post can be collected from the corner.
  const at =
    bank === "outer"
      ? {
          x: fault === "outside radius" ? -45.1 : -45.45,
          y: fault === "height" ? 67.03 : 67,
          z: 46.8,
        }
      : { x: fault === "far" ? -44.4 : -45.96, y: 67, z: 47.75 };
  // Use a level landing beyond the north-east corner for the back route.
  if (stop?.backStrip) Object.assign(at, { x: -45.15, y: 66, z: 46.44 });
  if (stop?.inReach) Object.assign(at, { x: -46.35, y: 67, z: 47.5 });
  if (stop?.postEdge) Object.assign(at, stop.postEdge);
  const installed = new Map(cuts.map((p) => [key(p), p] as const));
  const terrain = new Set(installed.keys());
  const recovered = new Set([801, 802, 803]);
  const actions: string[] = [];
  const notes: Record<string, unknown>[] = [];
  const probes: string[] = [];
  let bot = center(c);
  let stock = 105;
  let loose = false;
  let receipt: number | undefined;
  let travel = fault === "short budget" ? 21 : 0;
  let toolCalls = 0;
  let disposed = 0;
  let attempts = 0;
  let observations = 0;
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
    (n) => notes.push(n),
    stop?.columnOnly ? "cleared-column" : "surveyed-route",
  );
  Object.assign(camp, { before: 112, installed, recovered });
  const disclosure = campDisclosure("recover", c, 7);
  const logs = () => {
    if (!loose) return [];
    const position = { ...at };
    if (stop?.landingSample) {
      const crossing = stop.landingSample === "crossing";
      position.x = east.x + 1.5;
      position.y = east.y;
      if (stop.nearCorner) position.x = east.x + 1.05;
      position.z =
        east.z + (stop.nearCorner ? 0.9 : crossing ? (observations < 3 ? 0.99 : 1.01) : 0.5);
    }
    if (fault === "shifted" && probes.length) position.z -= 0.07;
    if (fault === "merged" && probes.length) return [{ id: 805, position }];
    return [{ id: 804, position }];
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
        ? [{ id: 9000, kind: "item", position: center(south) }]
        : []),
    ],
    timeOfDay: 3000,
    inventorySummary: [{ name: "oak_log", count: stock }],
  });
  let lag = 0;
  let during = false;
  const minecraft = {
    snapshot: async () => {
      if (lag > 0 && --lag === 0) {
        stock++;
        if (stop?.revokeOnSync) receipt = undefined;
        if (stop?.reappearOnSync) loose = true;
        if (stop?.replaceOnSync) receipt = 805;
      }
      if (loose) observations++;
      if (loose && observations === (stop?.receiptAt ?? 4) && stop?.centreReceipt) {
        loose = false;
        if (stop.centreLag) lag = stop.centreLag;
        else stock++;
        receipt = stop.centreReceipt === "same" ? 804 : 805;
        actions.push("pickup " + receipt);
      }
      if (fault === "stock drift" && probes.length && loose) stock--;
      const w = snapshot();
      if (loose && stop) stop.change(w);
      if (stop?.centreLag && observations >= (stop.receiptAt ?? 4)) stop.afterReceipt?.(w);
      return w;
    },
    campSafetySnapshot: () => {
      const w = snapshot();
      if (during && fault === "mid lost") throw Error("private fixture detail");
      if (during && fault === "mid rain") w.weather = "rain";
      if (during && fault === "mid sunset") w.timeOfDay = 6500;
      if (during && fault === "mid owner")
        w.nearbyHostiles.push({
          entityId: 17,
          kind: "zombie",
          position: { ...owner, y: owner.y + 18 },
        });
      if (during && fault === "mid swing")
        w.nearbyHostiles.push({
          entityId: 807,
          kind: "spider",
          position: { ...bot, x: bot.x + 24 },
        });
      if (attempts === 1 && fault === "hostile")
        w.nearbyHostiles.push({ entityId: 8, kind: "skeleton", position: center(south) });
      if (attempts === 1 && fault === "late") w.timeOfDay = 6486;
      return w;
    },
    journeyCell: (p: Vec3) => {
      const log = terrain.has(key(p));
      const floor =
        p.y === 65 ||
        (bank === "outer" && key(p) === key({ ...outer, y: 66 })) ||
        (fault === "ceiling" && key(p) === key({ ...east, x: -46, y: 68 })) ||
        (bank !== "flat" &&
          bank !== "outer" &&
          p.x === corner.x &&
          p.z === corner.z &&
          (p.y === 66 || (bank === "steep" && p.y === 67))) ||
        (bank === "headroom" && key(p) === key({ ...south, y: 68 }));
      return {
        name: log ? "oak_log" : floor ? (fault === "unsupported" ? "glass" : "grass_block") : "air",
        ground: floor || log,
        clear: !log && !floor,
        sky: 15,
      };
    },
    probeDryPath: async (a: Vec3, b: Vec3) => {
      probes.push(key(a) + ">" + key(b));
      if (Math.abs(a.y - b.y) > 1 || Math.abs(a.x - b.x) + Math.abs(a.z - b.z) !== 1)
        return "not a single step";
      if (fault === "blocked" && key(b) === key(south) && key(a) === key(c)) return "blocked";
      if (fault === "no return" && key(a) === key(outer)) return "blocked";
      if (fault === "no return" && key(a) === key(corner) && key(b) === key(south))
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
      const first = key(p) === key(stop?.looseFrom ?? upper);
      const id = first ? 804 : 840 + cuts.findIndex((v) => key(v) === key(p));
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
  const ctx = {
    trace(event: string, fields: Record<string, unknown>) {
      if (event !== "camp_pickup") return;
      pickups.push({ ...fields });
      if (stop?.traceThrows) throw Error("private trace failure 808");
    },
    minecraft,
    signal: new AbortController().signal,
    isCurrent: () => true,
    taskController: {
      budgetSnapshot: () => ({
        active: true,
        startedAt: Date.now() - (stop?.elapsed?.() ?? 14000),
        limits: disclosure.limits,
        toolCalls,
        horizontalTravel: travel,
      }),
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
        fence: { roadStillSafe(): boolean; campSwingSafe?(): boolean },
      ) => {
        if (a.kind === "move_to") {
          attempts++;
          if (fault === "lost" && attempts === 1) loose = false;
          if (fault === "late dispatch receipt" && attempts === 5 && loose) {
            loose = false;
            stock++;
            receipt = 804;
            actions.push("pickup " + receipt);
          }
        }
        if (!fence.roadStillSafe()) return { status: "denied" };
        if (fault?.startsWith("mid ") && a.kind === "dig_block") {
          during = true;
          if (fence.campSwingSafe?.() === false) return { status: "cancelled" };
        }
        const p = a.position;
        if (a.kind === "dig_block") {
          actions.push(dig(p));
          terrain.delete(key(p));
        } else if (a.kind === "move_to") {
          actions.push(walk(p));
          bot = center(p);
          if (key(p) === key(c) && fault === "off center") bot.x += 0.4;
          if (
            key(p) ===
              key(
                stop?.collectAt ??
                  (stop?.collectAtCorner
                    ? corner
                    : fault === "early receipt"
                      ? { ...east, x: -46 }
                      : landing),
              ) &&
            loose &&
            logs()[0]?.id === 804
          ) {
            loose = false;
            if (stop?.collectAtCorner === "late") lag = 2;
            else if (stop?.collectAtCorner !== "missing") stock++;
            receipt = fault === "wrong receipt" ? 805 : 804;
            actions.push("pickup " + receipt);
          }
        } else actions.push(a.kind);
        return { status: "completed" };
      },
    },
  } as unknown as ScoutContext;
  return {
    actions,
    probes,
    notes,
    terrain,
    recovered,
    pickups,
    shiftDrop: (to: Partial<Vec3>) => Object.assign(at, to),
    reason: () => camp.pauseMessage,
    runNight: async (ask?: DetourRequest) => {
      const night = new HouseNight(
        { ready: true, protects: async () => true } as unknown as HouseShelter,
        kit as unknown as HouseWoodTools,
        () => true,
      );
      Object.assign(night, { pending: { phase: "recover", camp } });
      return night.execute(ctx, site, async (kind) => kind === "recover", ask);
    },
    run: (ask?: DetourRequest) => camp.run(ctx, "recover", site, undefined, ask),
    state: () => ({ stock, travel, disposed, attempts, observations }),
  };
}

it.each([
  ["mid swing", "我周围 24 格内有敌对生物"],
  ["mid owner", "你周围 18 格内有敌对生物"],
  ["mid rain", "拆除需要晴天"],
  ["mid lost", "无法实时核实掩体周围环境"],
  ["mid sunset", "已超出掩体回收时段"],
] as const)("reports cancellation without granting a checkpoint: %s", async (fault, why) => {
  const s = scenario(fault);
  expect(await s.run()).toBe(false);
  expect(s.actions).toEqual([]);
  expect(s.recovered.size).toBe(3);
  expect(s.reason()).toContain(why);
  expect(s.reason()).toContain("尚未核实");
  expect(s.reason()).not.toContain("private");
  expect(s.notes).toContainEqual(expect.objectContaining({ event: "stopped", reason: s.reason() }));
  expect(s.notes).not.toContainEqual(expect.objectContaining({ event: "checkpoint" }));
});

it("requires an independent one-log permit for a flat route behind the standing base", async () => {
  const s = scenario(undefined, "flat", {
    columnOnly: true,
    landingSample: "behind",
    change: () => {},
  });
  const behind = { ...east, x: east.x + 1 };
  const ask = vi.fn(async (at: Vec3, valid: () => boolean) => {
    expect(at).toEqual(behind);
    expect(valid()).toBe(true);
    expect(s.actions).toEqual([dig(upper)]);
    expect(s.probes).toHaveLength(0);
    return "allowed" as const;
  });
  expect(await s.run(ask)).toBe(true);
  expect(ask).toHaveBeenCalledOnce();
  const via = { ...corner, x: corner.x + 1 };
  expect(s.actions).toEqual([
    dig(upper),
    walk(south),
    walk(corner),
    walk(via),
    walk(behind),
    "pickup 804",
    walk(via),
    walk(corner),
    walk(south),
    walk(c),
    ...cuts.slice(1).map(dig),
  ]);
  expect(s.recovered.size).toBe(10);
  expect(s.state().travel).toBe(8);
});

it.each(["declined", "rain", "new obstruction", "short budget", "pickup changed"] as const)(
  "does not move or remove the base after %s while requesting a one-log detour",
  async (mode) => {
    let rain = false;
    const s = scenario(mode === "short budget" ? mode : undefined, "flat", {
      columnOnly: true,
      landingSample: "behind",
      change: (w) => {
        if (rain) w.weather = "rain";
      },
      ...(mode === "pickup changed" ? { centreReceipt: "other" as const } : {}),
    });
    const ask = vi.fn(async () => {
      if (mode === "new obstruction") s.terrain.add(key(corner));
      if (mode === "rain") rain = true;
      return mode === "declined" ? ("denied" as const) : ("allowed" as const);
    });
    expect(await s.run(ask)).toBe(false);
    expect(ask).toHaveBeenCalledTimes(mode === "short budget" ? 0 : 1);
    expect(s.actions.filter((x) => x.startsWith("walk") || x.startsWith("dig"))).toEqual([
      dig(upper),
    ]);
    expect(s.probes).toEqual([]);
    expect(s.recovered.size).toBe(3);
    expect(s.terrain.has(key(east))).toBe(true);
  },
);

it.each([
  ["denied", "你取消了"],
  ["timeout", "45 秒"],
  ["changed", "失效"],
  ["unavailable", "未能发出"],
] as const)("explains %s and preserves the uncut base", async (decision, expected) => {
  const s = scenario(undefined, "flat", {
    columnOnly: true,
    landingSample: "behind",
    change: () => {},
  });
  expect(await s.run(async () => decision)).toBe(false);
  expect(s.reason()).toContain(expected);
  expect(s.reason()).toContain("6 根未拆");
  expect(s.actions).toEqual([dig(upper)]);
  expect(s.probes).toEqual([]);
});

it.each(["early", "late", "missing"] as const)(
  "turns back at the actual pickup and waits for the matching inventory update (%s)",
  async (timing) => {
    const s = scenario(undefined, "flat", {
      columnOnly: true,
      landingSample: "behind",
      collectAtCorner: timing,
      change: () => {},
    });
    expect(await s.run(async () => "allowed")).toBe(timing !== "missing");
    expect(s.probes).toHaveLength(8);
    if (timing === "missing") {
      expect(s.actions).toEqual([...outward, "pickup 804"]);
      expect(s.terrain.has(key(east))).toBe(true);
      expect(s.reason()).toContain("背包");
    } else {
      expect(s.actions).toEqual([...roundTrip, ...cuts.slice(1).map(dig)]);
      expect(s.state().travel).toBe(4);
      expect(s.recovered.size).toBe(10);
    }
  },
);

it.each(["missing", "cancel", "approve"] as const)(
  "keeps the recovery grant separate from the live owner decision (%s)",
  async (choice) => {
    const s = scenario(undefined, "flat", {
      columnOnly: true,
      landingSample: "behind",
      change: () => {},
    });
    const consent = new LoggingConsent();
    const controller = new AbortController();
    const ask = vi.fn(async (_at: Vec3, current: () => boolean) => {
      const result = consent.askDetour(controller.signal, current, async () => {});
      await Promise.resolve();
      expect(consent.answer("同意拆掩体", "game")).toBe(false);
      expect(consent.answer("同意绕行拾取", "desktop")).toBe(false);
      expect(s.actions).toEqual([dig(upper)]);
      expect(consent.answer(choice === "cancel" ? "取消" : "同意绕行拾取", "game")).toBe(true);
      return result;
    });
    const reply = await s.runNight(choice === "missing" ? undefined : ask);
    expect(ask).toHaveBeenCalledTimes(choice === "missing" ? 0 : 1);
    if (choice === "approve") {
      expect(reply).toContain("核实收回 10 根");
      expect(s.recovered.size).toBe(10);
    } else {
      expect(reply).toContain(choice === "cancel" ? "你取消了" : "未授权");
      expect(s.actions).toEqual([dig(upper)]);
    }
    expect(consent.waiting).toBe(false);
  },
);

// Mirror the measured west post across the centre. The item extends 0.019
// past the top edge but its collision box still rests on the standing log.
const overhang = { x: east.x + 1.019157, y: east.y + 1, z: east.z + 0.857408 };
it.each(["allowed", "denied", "timeout"] as const)(
  "asks before approaching a post-top overhang and returns before the next cut (%s)",
  async (decision) => {
    const s = scenario(undefined, "flat", {
      columnOnly: true,
      postEdge: overhang,
      change: () => {},
    });
    const ask = vi.fn(async (at: Vec3, current: () => boolean) => {
      expect(current()).toBe(true);
      expect(at).toEqual(corner);
      expect(s.actions).toEqual([dig(upper)]);
      expect(s.probes).toEqual([]);
      return decision;
    });
    expect(await s.run(ask)).toBe(decision === "allowed");
    expect(ask).toHaveBeenCalledOnce();
    if (decision === "allowed") {
      expect(s.actions).toEqual([...roundTrip, ...cuts.slice(1).map(dig)]);
    } else {
      expect(s.probes).toEqual([]);
      expect(s.actions).toEqual([dig(upper)]);
      expect(s.terrain.has(key(east))).toBe(true);
    }
  },
);
it.each(["shifted", "merged", "no return", "wrong receipt", "short budget", "foreign"] as const)(
  "does not cut the base when the post-top detour is unsafe (%s)",
  async (fault) => {
    const s = scenario(fault, "flat", {
      columnOnly: true,
      postEdge: overhang,
      change: () => {},
    });
    const ask = vi.fn(async () => "allowed" as const);
    expect(await s.run(ask)).toBe(false);
    expect(ask).toHaveBeenCalledTimes(fault === "short budget" || fault === "foreign" ? 0 : 1);
    expect(s.terrain.has(key(east))).toBe(true);
    if (fault !== "wrong receipt") expect(s.actions).toEqual([dig(upper)]);
  },
);

it("invalidates the overhang request when the corner closes while waiting", async () => {
  const s = scenario(undefined, "flat", {
    columnOnly: true,
    postEdge: overhang,
    change: () => {},
  });
  const ask = vi.fn(async (_at: Vec3, current: () => boolean) => {
    s.terrain.add(key(corner));
    expect(current()).toBe(false);
    return "allowed" as const;
  });
  expect(await s.run(ask)).toBe(false);
  expect(ask).toHaveBeenCalledOnce();
  expect(s.reason()).toContain("许可已失效");
  expect(s.actions).toEqual([dig(upper)]);
  expect(s.probes).toEqual([]);
  expect(s.terrain.has(key(east))).toBe(true);
});

it("asks about the drop cell even when the corner is within pickup range", async () => {
  const s = scenario(undefined, "flat", {
    columnOnly: true,
    landingSample: "behind",
    nearCorner: true,
    collectAtCorner: "early",
    change: () => {},
  });
  const ask = vi.fn(async (_at: Vec3) => "allowed" as const);
  expect(await s.run(ask)).toBe(true);
  expect(ask.mock.calls[0]?.[0]).toEqual({ ...east, x: east.x + 1 });
  expect(s.actions).toEqual([...roundTrip, ...cuts.slice(1).map(dig)]);
});
// A loose log can stop beyond the post and one cell sideways. From
// the only open side it takes five steps to stand on that far cell.
const rear = { ...east, x: east.x + 1 };
const approach = { ...corner, x: corner.x + 1 };
const farDiagonal = { ...rear, x: rear.x + 0.22, z: rear.z - 0.48 };
it("uses the east opening to reach behind the north post only after consent", async () => {
  const north = { ...c, z: c.z - 1 };
  const northRear = { ...north, z: north.z - 1 };
  const path = [east, { ...north, x: east.x }, { ...northRear, x: east.x }, northRear];
  const s = scenario(undefined, "flat", {
    columnOnly: true,
    looseFrom: { ...north, y: north.y + 1 },
    postEdge: { ...north, x: north.x - 0.37, z: north.z + 0.16 },
    collectAt: northRear,
    change: () => {},
  });
  const ask = vi.fn(async (cell: Vec3, current: () => boolean) => {
    expect(cell).toEqual(northRear);
    expect(current()).toBe(true);
    expect(s.actions).toEqual(cuts.slice(0, 3).map(dig));
    expect(s.probes).toEqual([]);
    return "allowed" as const;
  });
  expect(await s.run(ask)).toBe(true);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(s.probes).toHaveLength(8);
  expect(s.actions).toEqual([
    ...cuts.slice(0, 3).map(dig),
    ...path.map(walk),
    "pickup 804",
    ...[...path.slice(0, -1).reverse(), c].map(walk),
    ...cuts.slice(3).map(dig),
  ]);
  expect(s.recovered.size).toBe(10);
});

// The near corner beside the post is cut off by a second standing post.
// The opposite exit reaches the rear cell in four steps, never the item cell.
const lateralDrop = { x: east.x + 0.84, y: east.y, z: east.z - 0.37 };
it.each([
  "approve",
  "deny",
  "timeout",
  "no return",
  "drift",
  "out of reach",
  "no request",
  "post removed",
] as const)(
  "requires a separate decision to collect a lateral drop from the rear cell (%s)",
  async (mode) => {
    const s = scenario(mode === "no return" ? "no return" : undefined, "flat", {
      columnOnly: true,
      postEdge: {
        ...lateralDrop,
        z:
          mode === "out of reach"
            ? rear.z - 0.51
            : mode === "drift"
              ? rear.z - 0.49
              : lateralDrop.z,
      },
      collectAt: rear,
      change: () => {},
    });
    const ask = vi.fn(async (cell: Vec3, current: () => boolean) => {
      expect(cell).toEqual(rear);
      expect(current()).toBe(true);
      expect(s.actions).toEqual([dig(upper)]);
      expect(s.probes).toEqual([]);
      if (mode === "drift") s.shiftDrop({ z: rear.z - 0.51 });
      if (mode === "post removed") {
        s.terrain.delete(key({ ...c, z: c.z - 1 }));
        expect(current()).toBe(false);
      }
      return mode === "deny"
        ? ("denied" as const)
        : mode === "timeout"
          ? ("timeout" as const)
          : ("allowed" as const);
    });
    expect(await s.run(mode === "no request" ? undefined : ask)).toBe(mode === "approve");
    expect(ask).toHaveBeenCalledTimes(mode === "no request" || mode === "out of reach" ? 0 : 1);
    if (mode !== "approve") {
      expect(s.actions).toEqual([dig(upper)]);
      expect(s.terrain.has(key(east))).toBe(true);
      return;
    }
    expect(s.probes).toHaveLength(8);
    expect(s.actions).toEqual([
      ...outward,
      walk(approach),
      walk(rear),
      "pickup 804",
      walk(approach),
      walk(corner),
      walk(south),
      walk(c),
      ...cuts.slice(1).map(dig),
    ]);
    expect(s.recovered.size).toBe(10);
  },
);
it.each(["approve", "deny", "expire", "rain", "moved", "blocked return"] as const)(
  "asks about the fourth step only, never entering the far diagonal cell (%s)",
  async (choice) => {
    let rain = false;
    const s = scenario(choice === "blocked return" ? "no return" : undefined, "flat", {
      columnOnly: true,
      postEdge: farDiagonal,
      collectAt: rear,
      change(w) {
        if (rain) w.weather = "rain";
      },
    });
    const beforeDecision = vi.fn();
    const ask = vi.fn(async (at: Vec3, current: () => boolean) => {
      beforeDecision(at, current(), [...s.actions], [...s.probes]);
      if (choice === "rain") rain = true;
      if (choice === "moved") s.shiftDrop({ z: rear.z - 0.51 });
      return choice === "deny"
        ? ("denied" as const)
        : choice === "expire"
          ? ("timeout" as const)
          : ("allowed" as const);
    });
    expect(await s.run(ask)).toBe(choice === "approve");
    expect(ask).toHaveBeenCalledOnce();
    expect(beforeDecision).toHaveBeenCalledWith(rear, true, [dig(upper)], []);
    if (choice === "moved") expect(s.reason()).toContain("失效");
    if (choice === "rain")
      expect(s.notes.at(-1)).toMatchObject({
        event: "stopped",
        reason: "天气变化，掩体操作要求晴天",
      });
    if (choice === "expire") expect(s.reason()).toContain("45 秒");
    if (choice === "deny") expect(s.reason()).toContain("取消");
    if (choice === "blocked return") expect(s.probes.length).toBeGreaterThan(4);
    if (choice !== "approve") {
      expect(s.actions).toEqual([dig(upper)]);
      expect(s.terrain.has(key(east))).toBe(true);
      return;
    }
    expect(s.probes).toHaveLength(8);
    expect(s.actions).toEqual([
      ...outward,
      walk(approach),
      walk(rear),
      "pickup 804",
      walk(approach),
      walk(corner),
      walk(south),
      walk(c),
      ...cuts.slice(1).map(dig),
    ]);
    expect(s.recovered.size).toBe(10);
    expect(s.state().travel).toBe(8);
  },
);

it("asks to visit the real landing cell when that side is already open", async () => {
  const s = scenario(undefined, "flat", {
    columnOnly: true,
    postEdge: { ...farDiagonal, z: rear.z + 1.48 },
    collectAt: approach,
    change() {},
  });
  const ask = vi.fn(async (_target: Vec3) => "allowed" as const);
  expect(await s.run(ask)).toBe(true);
  expect(ask.mock.calls[0]?.[0]).toEqual(approach);
  expect(s.probes).toHaveLength(6);
  expect(s.actions).toEqual([
    ...outward,
    walk(approach),
    "pickup 804",
    walk(corner),
    walk(south),
    walk(c),
    ...cuts.slice(1).map(dig),
  ]);
});

it.each(["far", "no permit", "short budget", "obstacle", "height"] as const)(
  "never lengthens a four-step permit or cuts the base to reach a diagonal drop (%s)",
  async (choice) => {
    const s = scenario(choice === "short budget" ? choice : undefined, "flat", {
      columnOnly: true,
      postEdge: {
        ...farDiagonal,
        ...(choice === "far"
          ? { z: rear.z - 0.6 }
          : choice === "height"
            ? { y: rear.y + 0.1 }
            : {}),
      },
      change() {},
    });
    if (choice === "obstacle") s.terrain.add(key(approach));
    const ask = vi.fn(async () => "allowed" as const);
    expect(await s.run(choice === "no permit" ? undefined : ask)).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    expect(s.actions).toEqual([dig(upper)]);
    expect(s.probes).toEqual([]);
    expect(s.terrain.has(key(east))).toBe(true);
  },
);

it.each(["before", "during"])(
  "does not start a return trip with only a few seconds left (%s)",
  async (when) => {
    let elapsed = when === "before" ? 87000 : 14000;
    const s = scenario(undefined, "flat", {
      columnOnly: true,
      landingSample: "behind",
      elapsed: () => elapsed,
      change: () => {},
    });
    const ask = vi.fn(async () => {
      elapsed = 87000;
      return "allowed" as const;
    });
    expect(await s.run(ask)).toBe(false);
    expect(ask).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
    expect(s.actions).toEqual([dig(upper)]);
    expect(s.reason()).toContain("时间");
  },
);
it("collects the upper log via the south opening and retraces both steps before cutting the east base", async () => {
  const s = scenario();
  expect(await s.run()).toBe(true);
  expect(s.actions).toEqual([...roundTrip, ...cuts.slice(1).map(dig)]);
  expect(s.state()).toMatchObject({ stock: 112, travel: 4, disposed: 7, attempts: 4 });
  for (const [from, to] of [
    [c, south],
    [south, corner],
    [corner, south],
    [south, c],
  ] as const)
    expect(s.probes).toContain(key(from) + ">" + key(to));
  expect(s.state().observations).toBeGreaterThanOrEqual(2);
  expect(s.recovered.has(804)).toBe(true);
  expect(s.recovered.size).toBe(10);
  expect(s.notes.at(-1)?.event).toBe("done");
});

it.each([
  "lost",
  "merged",
  "blocked",
  "foreign",
  "far",
  "short budget",
  "hostile",
  "late",
] as const)("keeps the lower log and refuses the first unsafe step on %s", async (fault) => {
  const s = scenario(fault);
  expect(await s.run()).toBe(false);
  expect(s.actions).toEqual([dig(upper)]);
  expect(s.terrain.has(key(east))).toBe(true);
  expect(s.recovered.size).toBe(3);
  expect(s.state()).toMatchObject({ stock: 105, disposed: 1 });
  if (fault === "lost" || fault === "hostile" || fault === "late")
    expect(s.state().attempts).toBe(1);
  if (fault === "merged" || fault === "blocked") expect(s.probes.length).toBeGreaterThan(0);
});

it("never enters the corner if the reverse edge is blocked", async () => {
  const s = scenario("no return");
  expect(await s.run()).toBe(false);
  expect(s.probes).toContain(key(corner) + ">" + key(south));
  expect(s.actions).not.toContain(walk(corner));
  expect(s.actions.filter((a) => a.startsWith("dig "))).toEqual([dig(upper)]);
});

it("does not accept an inventory increase and a different entity's valid receipt", async () => {
  const s = scenario("wrong receipt");
  expect(await s.run()).toBe(false);
  expect(s.actions.slice(0, 4)).toEqual([...outward, "pickup 805"]);
  expect(s.state().stock).toBe(106);
  expect(s.recovered.size).toBe(3);
  expect(s.terrain.has(key(east))).toBe(true);
});

it("requires a centered return even with the right receipt and inventory", async () => {
  const s = scenario("off center");
  expect(await s.run()).toBe(false);
  expect(s.actions).toEqual(roundTrip);
  expect(s.terrain.has(key(east))).toBe(true);
});

it("uses the one-block rise at the south-east corner", async () => {
  const s = scenario(undefined, "up");
  const end = { ...corner, y: 67 };
  expect(await s.run()).toBe(true);
  expect(s.actions.slice(0, 7)).toEqual([
    dig(upper),
    walk(south),
    walk(end),
    "pickup 804",
    walk(south),
    walk(c),
    dig(east),
  ]);
  expect(s.probes).toContain(key(end) + ">" + key(south));
  expect(s.state().travel).toBe(4);
});
it.each(["headroom", "steep"] as const)("refuses a blocked climb, %s", async (bank) => {
  const s = scenario(undefined, bank);
  expect(await s.run()).toBe(false);
  expect(s.actions).toEqual([dig(upper)]);
});

// Early pickup shortens the return route by a single step.
it("returns from the adjacent flat cell if the item was already picked up", async () => {
  const s = scenario("early receipt", "outer");
  const path = [c, south, corner, { ...corner, x: -46 }, { ...east, x: -46 }];
  expect(await s.run()).toBe(true);
  expect(s.actions).toEqual([
    dig(upper),
    ...path.slice(1).map(walk),
    "pickup 804",
    ...path.slice(0, -1).reverse().map(walk),
    ...cuts.slice(1).map(dig),
  ]);
  expect(s.state()).toMatchObject({ travel: 8, stock: 112 });
});
it("does not climb or cut when a pickup invalidates the last outward dispatch", async () => {
  const s = scenario("late dispatch receipt", "outer");
  expect(await s.run()).toBe(false);
  expect(s.terrain.has(key(east))).toBe(true);
  expect(s.actions).not.toContain(walk(outer));
  expect(s.actions).not.toContain(dig(east));
  expect(s.actions.at(-1)).toBe("pickup 804");
});
it("retraces the full strip after an independently probed final rise", async () => {
  const s = scenario(undefined, "outer");
  const flat = [
    { ...corner, x: -46 },
    { ...east, x: -46 },
  ];
  const path = [c, south, corner, ...flat, outer];
  expect(await s.run()).toBe(true);
  expect(s.actions).toEqual([
    dig(upper),
    ...path.slice(1).map(walk),
    "pickup 804",
    ...path.slice(0, -1).reverse().map(walk),
    ...cuts.slice(1).map(dig),
  ]);
  for (let i = 1; i < path.length; i++) {
    expect(s.probes).toContain(key(path[i - 1]!) + ">" + key(path[i]!));
    expect(s.probes).toContain(key(path[i]!) + ">" + key(path[i - 1]!));
  }
  expect(s.recovered.has(804)).toBe(true);
  expect(s.state()).toMatchObject({ travel: 10, stock: 112 });
});

it.each([
  "no return",
  "ceiling",
  "unsupported",
  "shifted",
  "height",
  "stock drift",
  "outside radius",
  "lost",
  "merged",
  "foreign",
  "short budget",
  "hostile",
] as const)("retains the east base without walking on an unsafe outer rise: %s", async (fault) => {
  const s = scenario(fault, "outer");
  expect(await s.run()).toBe(false);
  expect(s.actions).toEqual([dig(upper)]);
  expect(s.terrain.has(key(east))).toBe(true);
  expect(s.recovered.has(804)).toBe(false);
  if (fault === "ceiling" || fault === "unsupported") expect(s.reason()).toMatch(/高一格/);
  if (fault === "no return")
    expect(s.probes).toContain(key(outer) + ">" + key({ ...east, x: -46 }));
});

it("does not accept a substitute receipt after climbing the outer bank", async () => {
  const s = scenario("wrong receipt", "outer");
  expect(await s.run()).toBe(false);
  expect(s.actions).toContain("pickup 805");
  expect(s.terrain.has(key(east))).toBe(true);
  expect(s.recovered.has(804)).toBe(false);
});

type RouteStopCase = StopFixture & {
  reason: "hostile" | "item" | "player" | "spawn" | "missing_entities";
  index?: number;
  label: RegExp;
};
const stops: RouteStopCase[] = [
  {
    reason: "item",
    index: 0,
    label: /其他物品/,
    change: (w) => {
      w.nearbyEntities!.push({ id: 808, kind: "item", position: center(south) });
    },
  },
  {
    reason: "hostile",
    index: 1,
    label: /敌对生物/,
    traceThrows: true,
    change: (w) => {
      // Exactly 24 from the first step and 25 from the camp centre.
      w.nearbyHostiles.push({
        entityId: 808,
        kind: "skeleton",
        position: { ...center(south), z: 72.5 },
      });
    },
  },
  {
    reason: "player",
    index: 2,
    label: /玩家/,
    change: (w) => {
      // The first step is exactly two blocks away, outside the strict item/player test.
      w.nearbyEntities!.push({
        id: 808,
        kind: "player",
        position: { ...center(corner), x: -45.5 },
      });
    },
  },
  {
    reason: "spawn",
    index: 3,
    label: /出生点/,
    backStrip: true,
    change: (w) => {
      // sqrt(325) from c, exactly 16 from the third cell (-46,66,48).
      w.worldSpawn = { x: -30, y: 66, z: 48 };
    },
  },
  {
    reason: "hostile",
    index: 5,
    label: /敌对生物/,
    backStrip: true,
    change: (w) => {
      w.nearbyHostiles.push({
        entityId: 808,
        kind: "skeleton",
        position: { x: -45.5, y: 66, z: 22.5 },
      });
    },
  },
  {
    reason: "missing_entities",
    label: /实体/,
    change: (w) => {
      delete w.nearbyEntities;
    },
  },
];

it.each(stops)("reports the pre-probe stop $reason at $index without moving", async (stop) => {
  const s = scenario(undefined, "flat", { ...stop, columnOnly: true });
  expect(await s.run()).toBe(false);
  expect(s.actions).toEqual([dig(upper)]);
  expect(s.probes).toEqual([]);
  expect(s.terrain.has(key(east))).toBe(true);
  expect(s.recovered.has(804)).toBe(false);
  expect(s.notes).not.toContainEqual(expect.objectContaining({ event: "checkpoint" }));
  // Post-cut, next loop entrance and the shared settling observation only.
  expect(s.state()).toEqual({ stock: 105, travel: 0, disposed: 1, attempts: 0, observations: 3 });
  expect(s.pickups).toStrictEqual([
    {
      status: "stopped",
      reason: stop.reason,
      ...(stop.index === undefined ? {} : { index: stop.index }),
    },
  ]);
  const text = s.reason() ?? "";
  expect(text).toMatch(stop.label);
  if (stop.index === undefined) expect(text).not.toMatch(/第\s*\d+\s*格/);
  else if (stop.index === 0) expect(text).toMatch(/营心|中心/);
  else expect(text).toMatch(new RegExp("第\\s*" + stop.index + "\\s*格"));
  expect(text).not.toMatch(/808|804|skeleton|private|[-−]\d|\d+\.\d+|\d+\s*[,，]\s*\d+/);
});

it.each([false, true])(
  "keeps the uncollected base and never walks out a different opening, back strip=%s",
  async (backStrip) => {
    const s = scenario(undefined, "flat", { columnOnly: true, backStrip, change: () => {} });
    expect(await s.run()).toBe(false);
    expect(s.actions).toEqual([dig(upper)]);
    expect(s.probes).toEqual([]);
    expect(s.terrain.has(key(east))).toBe(true);
    expect(s.recovered.size).toBe(3);
    expect(s.reason()).toMatch(/东柱.*下层.*未拆/);
    if (backStrip) expect(s.reason()).toContain("最后见于柱脚东北侧相邻格");
    else expect(s.reason()).not.toContain("最后见于");
    expect(s.pickups).toContainEqual({ status: "stopped", reason: "column" });
    expect(s.state()).toMatchObject({ stock: 105, travel: 0, observations: 3 });
  },
);

it.each(["behind", "crossing"] as const)(
  "reports the permit boundary and only a witnessed landing cell (%s)",
  async (landingSample) => {
    const s = scenario(undefined, "flat", { columnOnly: true, landingSample, change: () => {} });
    expect(await s.run()).toBe(false);
    expect(s.actions).toEqual([dig(upper)]);
    expect(s.probes).toEqual([]);
    expect(s.terrain.has(key(east))).toBe(true);
    expect(s.recovered.size).toBe(3);
    expect(s.state()).toMatchObject({ travel: 0, observations: 3 });
    expect(s.pickups).toEqual([{ status: "stopped", reason: "column" }]);
    const hint = landingSample === "behind" ? "，最后见于柱脚东侧相邻格" : "";
    expect(s.reason()).toBe(
      "东柱上层原木未收回" + hint + "。本次未授权从其他柱位绕行。为防合堆，保留下层，还有 6 根未拆",
    );
  },
);

it.each(["same", "other", undefined] as const)(
  "requires the original pickup at the centre before another swing (%s)",
  async (centreReceipt) => {
    const s = scenario(undefined, "flat", {
      columnOnly: true,
      inReach: true,
      ...(centreReceipt ? { centreReceipt } : {}),
      change: () => {},
    });
    expect(await s.run()).toBe(centreReceipt === "same");
    expect(s.probes).toEqual([]);
    expect(s.state().travel).toBe(0);
    if (centreReceipt === "same") {
      expect(s.actions).toEqual([dig(upper), "pickup 804", ...cuts.slice(1).map(dig)]);
      expect(s.recovered.size).toBe(10);
      expect(s.state().stock).toBe(112);
    } else {
      expect(s.terrain.has(key(east))).toBe(true);
      expect(s.recovered.has(804)).toBe(false);
      expect(s.actions.filter((a) => a.startsWith("dig "))).toEqual([dig(upper)]);
      if (!centreReceipt) expect(s.state().observations).toBe(6);
    }
  },
);

it("does not blame the travel budget for a route the permit never allowed", async () => {
  const s = scenario("short budget", "outer", { columnOnly: true, change: () => {} });
  expect(await s.run()).toBe(false);
  expect(s.actions).toEqual([dig(upper)]);
  expect(s.probes).toEqual([]);
  expect(s.reason()).not.toContain("额度");
  expect(s.reason()).not.toContain("最后见于");
  expect(s.pickups).toEqual([{ status: "stopped", reason: "column" }]);
});

for (const receiptAt of [2, 4] as const) {
  // The first two observations are the post-cut and loop-entry snapshots.
  // A receipt on observation four has consumed two of the four checks.
  const remaining = 6 - receiptAt;
  it.each([
    ["next update", 1, true, 2],
    ["last shared check", remaining, true, remaining + 1],
    ["too late", remaining + 1, false, remaining + 1],
    ["wrong id", 1, false, 1],
    ["rain", 1, false, 2],
    ["extra log", 1, false, 2],
    ["other item", 1, false, 2],
    ["revoked", 1, false, 2],
    ["deadline", 1, false, 2],
    ["reappeared", 1, false, 2],
    ["hostile before sync", 2, false, 2],
    ["hostile on sync", 1, false, 2],
    ["hostile with wrong receipt", 1, false, 2],
  ] as const)(
    receiptAt === 2
      ? "binds the upper log before its support is reconsidered (%s)"
      : "rechecks a witnessed centre pickup within the original allowance (%s)",
    async (mode, centreLag, expected, checks) => {
      let snapshots = 0;
      const s = scenario(undefined, "flat", {
        columnOnly: true,
        inReach: true,
        receiptAt,
        centreReceipt: mode === "wrong id" ? "other" : "same",
        centreLag,
        revokeOnSync: mode === "revoked",
        reappearOnSync: mode === "reappeared",
        replaceOnSync: mode === "hostile with wrong receipt",
        change: () => {},
        afterReceipt(w) {
          if (++snapshots !== 2) return;
          if (mode.startsWith("hostile"))
            w.nearbyHostiles.push({ entityId: 908, kind: "skeleton", position: center(south) });
          if (mode === "rain") w.weather = "rain";
          if (mode === "deadline") w.timeOfDay = 6500;
          if (mode === "extra log") w.inventorySummary[0]!.count++;
          if (mode === "other item")
            w.nearbyEntities!.push({ id: 908, kind: "item", position: center(c) });
        },
      });
      const ask = vi.fn(async () => "allowed" as const);
      expect(await s.run(ask)).toBe(expected);
      expect(ask).not.toHaveBeenCalled();
      expect(s.probes).toEqual([]);
      expect(s.state().travel).toBe(0);
      expect(s.recovered.has(804)).toBe(expected || mode === "hostile on sync");
      expect(s.recovered.has(805)).toBe(false);
      if (expected) {
        expect(s.actions).toEqual([dig(upper), "pickup 804", ...cuts.slice(1).map(dig)]);
        expect(s.state().stock).toBe(112);
      } else {
        expect(s.terrain.has(key(east))).toBe(true);
        expect(s.actions.filter((a) => a.startsWith("dig "))).toEqual([dig(upper)]);
        expect(snapshots).toBe(checks);
      }
    },
  );
}

it.each([
  ["an unseen pickup with inventory still pending", 1, "same", 2],
  ["a different receipt with an inventory increase", 2, "other", 0],
] as const)("keeps the support after %s", async (_mode, receiptAt, centreReceipt, centreLag) => {
  const s = scenario(undefined, "flat", {
    columnOnly: true,
    inReach: true,
    receiptAt,
    centreReceipt,
    centreLag,
    change: () => {},
  });
  expect(await s.run()).toBe(false);
  expect(s.terrain.has(key(east))).toBe(true);
  expect(s.recovered.has(804)).toBe(false);
  expect(s.actions.filter((a) => a.startsWith("dig "))).toEqual([dig(upper)]);
  expect(s.probes).toEqual([]);
  expect(s.state().travel).toBe(0);
});
