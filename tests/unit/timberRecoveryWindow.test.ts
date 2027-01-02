import { describe, expect, it, vi } from "vitest";
import { supportFieldFilter } from "../../src/diagnostics/supportEvents.js";
import type { CampPickupStop } from "../../src/minecraft/minecraftPort.js";
import type { Vec3, WorldSnapshot } from "../../src/domain/types.js";
import { HouseNight } from "../../src/companion/houseNight.js";
import type { HouseShelter } from "../../src/companion/houseShelter.js";
import type { HouseWoodTools } from "../../src/companion/houseWoodTools.js";
import type { ScoutContext } from "../../src/companion/resourceExploration.js";
import { TimberCamp, campDisclosure, recoveryFits } from "../../src/companion/timberCamp.js";

const delay = vi.hoisted(() => vi.fn(async (_ms: number) => undefined));
vi.mock("node:timers/promises", async (load) => ({
  ...(await load<typeof import("node:timers/promises")>()),
  setTimeout: delay,
}));

it("reserves time for pickup, reporting and the approval round trip", () => {
  expect(recoveryFits(5375, 10, false, true)).toBe(true);
  expect(recoveryFits(6180, 6, false, true)).toBe(false);
  expect(recoveryFits(6230, 6, false)).toBe(false);
  expect(recoveryFits(6486, 1, false)).toBe(false);
  expect(recoveryFits(6500, 0, false)).toBe(false);
  expect(recoveryFits(599, 1, false)).toBe(false);
  expect(recoveryFits(600, 10, true, true)).toBe(true);
  expect(recoveryFits(6350, 1, false)).toBe(true);
  expect(recoveryFits(6350, 1, true)).toBe(false);
  expect(recoveryFits(6350, 1, false, true)).toBe(false);
});

function scenario(remaining = 1, pickup = false, columnOnly = false) {
  const c = { x: 100, y: 64, z: 100 },
    site = { x: 60, y: 64, z: 80 };
  const owner = { x: 60.5, y: 64, z: 60.5 },
    bot = { x: 100.5, y: 64, z: 100.5 };
  const key = (p: Vec3) => [p.x, p.y, p.z].join();
  const order = [
    [0, 1, 1],
    [0, 0, 1],
    [0, 2, 0],
    [1, 1, 0],
    [1, 0, 0],
    [0, 1, -1],
    [0, 0, -1],
    [-1, 1, 0],
    [-1, 0, 0],
    [-1, 2, 0],
  ];
  const installed = new Map<string, Vec3>();
  for (const [x, y, z] of order.slice(-remaining)) {
    const p = { x: c.x + x!, y: c.y + y!, z: c.z + z! };
    installed.set(key(p), p);
  }
  const terrain = new Set(installed.keys());
  const data = {
    time: 3000,
    stock: 99 - remaining,
    witnessed: true,
    otherItem: false,
    cuts: 0,
    moves: [] as Vec3[],
    blocked: [] as Vec3[],
    bank: undefined as Vec3 | undefined,
    prepareMove: undefined as ((to: Vec3) => void) | undefined,
    priorMatches: true,
    collectAt: undefined as Vec3 | undefined,
    travel: 0,
    disposed: 0,
    late: false,
    loose: undefined as Vec3 | undefined,
    events: [] as Record<string, unknown>[],
    breakObserver: false,
    change: {} as Partial<WorldSnapshot>,
  };
  const snapshot = () => ({
    botPosition: bot,
    ownerPosition: owner,
    worldSpawn: owner,
    weather: "clear",
    health: 20,
    food: 20,
    nearbyHostiles: [],
    timeOfDay: data.time,
    inventorySummary: [{ name: "oak_log", count: data.stock }],
  });
  const kit = {
    ready: true,
    remaining: 59,
    isCurrent: () => true,
    usedOne() {
      this.remaining--;
    },
  };
  const notes: Record<string, unknown>[] = [];
  const camp = new TimberCamp(
    c,
    kit as unknown as HouseWoodTools,
    () => true,
    (n) => notes.push(n),
    columnOnly ? "cleared-column" : "surveyed-route",
  );
  Object.assign(camp, {
    before: 99,
    installed,
    recovered: new Set(Array.from({ length: 10 - remaining }, (_, i) => i + 1)),
  });
  const night = new HouseNight(
    { ready: true, protects: async () => true } as unknown as HouseShelter,
    kit as unknown as HouseWoodTools,
    () => true,
  );
  Object.assign(night, { pending: { phase: "recover", camp } });
  if (pickup) {
    // South pillar cleared, one collected and one stationary witnessed drop.
    if (remaining !== 8) throw Error("expected eight installed logs");
    const side = { x: 100, y: 64, z: 101 };
    const at = { x: 100.5, y: 64, z: 101.5 };
    const watch = {
      liveDrop: () => ({ id: 22, position: { ...at } }),
      matches: (id: number) => data.priorMatches && id === 22,
      resume: () => true,
      suspend: () => true,
      collectedId: () => undefined,
      collected: () => false,
      dispose: () => {
        data.disposed++;
      },
    };
    data.stock--;
    Object.assign(camp, {
      recovered: new Set([1]),
      loose: { watch, id: 22, at, side, source: side },
    });
  }
  let disclosure = campDisclosure("recover", c, remaining, pickup);
  let prepared = false;
  const minecraft = {
    snapshot: async () => snapshot(),
    campSafetySnapshot: () => ({ ...snapshot(), ...(prepared ? data.change : {}) }),
    journeyCell: (p: Vec3) => ({
      name: terrain.has(key(p))
        ? "oak_log"
        : data.bank && key(data.bank) === key(p)
          ? "grass_block"
          : "air",
      ground: p.y === 63 || (!!data.bank && key(data.bank) === key(p)),
      clear:
        !terrain.has(key(p)) &&
        !(data.bank && key(data.bank) === key(p)) &&
        !data.blocked.some((q) => key(p) === key(q)),
    }),
    probeDryPath: async (a: Vec3, b: Vec3) => [a, b],
    followPositions: () => ({ owner, bot }),
    woodenAxeUses: () => ({ remaining: kit.remaining, held: kit.remaining }),
    currentMainHand: () => "wooden_axe",
    canSeeTarget: () => true,
    inspectBlock: async (p: Vec3) => ({ name: "oak_log", position: p }),
    watchLogDrop: () => {
      const id = 100 + data.cuts;
      return {
        removed: () => {
          if (!data.loose) data.stock++;
        },
        matches: (n: number) => data.witnessed && id === n,
        liveDrop: () =>
          data.loose
            ? { id: data.otherItem ? id + 1 : id, position: { ...data.loose } }
            : undefined,
        collectedId: () => (data.witnessed && !data.loose ? id : undefined),
        collected: (n: number) => data.witnessed && n === id,
        dispose: () => {
          data.disposed++;
        },
      };
    },
  };
  const ctx = {
    trace: (event: string, fields: Record<string, unknown>) => {
      if (data.breakObserver) throw Error("test observer unavailable");
      data.events.push({ event, ...fields });
    },
    minecraft,
    signal: new AbortController().signal,
    isCurrent: () => true,
    taskController: {
      budgetSnapshot: () => ({ limits: disclosure.limits, horizontalTravel: data.travel }),
      current: () => ({ disclosure }),
      isLeaseLive: () => true,
      allowsTaskAction: () => true,
    },
    budget: {
      begin: () => true,
      end: () => {},
      snapshot: () => ({}),
      checkLease: () => ({ ok: true }),
      consume: () => ({ ok: true }),
      recordHorizontalTravel: (travel: number) => {
        data.travel += travel;
      },
      unconfirmedTravel: () => 0,
    },
    executor: {
      isBusy: () => false,
      execute: async (
        a: { kind: string; position: Vec3 },
        _: unknown,
        fence: { roadStillSafe(): boolean },
      ) => {
        prepared = true;
        if (a.kind === "move_to") data.prepareMove?.(a.position);
        if (!fence.roadStillSafe()) return { status: "denied" };
        if (a.kind === "move_to") {
          data.moves.push({ ...a.position });
          Object.assign(bot, { x: a.position.x + 0.5, y: a.position.y, z: a.position.z + 0.5 });
          if (data.loose && data.collectAt && key(a.position) === key(data.collectAt)) {
            data.stock++;
            data.loose = undefined;
          }
          return { status: "completed" };
        }
        data.cuts++;
        terrain.delete(key(a.position));
        if (data.late) data.time = 6534;
        return { status: "completed" };
      },
    },
  } as unknown as ScoutContext;
  const ask = vi.fn(async () => true);
  const renew = () => {
    disclosure = night.disclosure!;
  };
  const run = () => night.execute(ctx, site, ask);
  return { data, notes, ask, ctx, minecraft, kit, bot, run, terrain, renew };
}

it.each([
  [10, 6200, false],
  [9, 5850, false],
  [8, 5800, true], // 700 ticks left, 712 required with pickup, 612 without
] as const)("explains the morning limit for %i logs at %i (pickup %s)", async (n, time, pickup) => {
  const { data, run, ask } = scenario(n, pickup);
  data.time = time;
  const before = data.stock;
  const reply = await run();
  expect(reply).toContain("上午剩余时间不足");
  expect(reply).toContain("今天上午不再请求拆回许可");
  expect(reply).toContain("掩体还剩 " + n + " 根原木");
  expect(reply.includes("地上另有 1 根待拾取")).toBe(pickup);
  expect(reply).not.toMatch(/明天|明早|继续建造|全部未拆|已拆|同意拆掩体/);
  expect(ask).not.toHaveBeenCalled();
  expect(data.cuts).toBe(0);
  expect(data.moves).toEqual([]);
  expect(data.stock).toBe(before);
});

it("withholds the six remaining cuts before asking when the window is too short", async () => {
  const { data, run, ask } = scenario(6);
  data.time = 6180;
  expect(await run()).toContain("时间不足");
  expect(ask).not.toHaveBeenCalled();
  expect(data.cuts).toBe(0);
});
it("does not dispatch after an approval consumes the remaining reserve", async () => {
  const { data, run, ask } = scenario(6);
  ask.mockImplementation(async () => {
    data.time = 6230;
    return true;
  });
  const reply = await run();
  expect(reply).toContain("时间不足");
  expect(reply).toContain("确认后");
  expect(reply).not.toContain("不再请求");
  expect(reply).toContain("掩体还剩 6 根原木");
  expect(data.moves).toEqual([]);
  expect(ask).toHaveBeenCalledOnce();
  expect(data.cuts).toBe(0);
});
it.each([
  [{ timeOfDay: 6486 }, "剩余时间不足"],
  [{ timeOfDay: 6500 }, "超出掩体回收时段"],
  [{ weather: "rain" }, "天气变化"],
  [
    { nearbyHostiles: [{ entityId: 8, kind: "skeleton", position: { x: 60, y: 64, z: 61 } }] },
    "敌对生物",
  ],
] as const)("refuses an unsafe dispatch after preparation %j", async (change, reason) => {
  const { data, run, notes } = scenario();
  data.change = change as Partial<WorldSnapshot>;
  await run();
  expect(data.cuts).toBe(0);
  expect(data.disposed).toBe(1);
  expect(notes.at(-1)?.reason).toContain(reason);
});
it("accounts for the last witnessed pickup after closing without releasing the build", async () => {
  const { data, run, notes } = scenario();
  data.late = true;
  const reply = await run();
  expect(reply).toContain("事后核实已收回 10 根");
  expect(reply).toContain("背包共 99 根");
  expect(reply).not.toContain("继续建造");
  expect(notes.at(-1)?.event).toBe("stopped");
  expect(data.cuts).toBe(1);
  expect(data.disposed).toBe(1);
});
it("never infers receipt solely from inventory", async () => {
  const { data, run, notes } = scenario();
  data.late = true;
  data.witnessed = false;
  expect(await run()).toContain("未能在时限内核实全部回收");
  expect(data.stock).toBe(99);
  expect(notes.at(-1)?.event).toBe("stopped");
});
it("retains timely independent receipts for all ten logs", async () => {
  const { data, run, notes } = scenario(10);
  expect(await run()).toContain("核实收回 10 根");
  expect(data.disposed).toBe(10);
  expect(data.cuts).toBe(10);
  expect(notes.at(-1)?.event).toBe("done");
});

it.each([
  [{ x: 98.2, y: 64, z: 98.95 }, "out_of_range", "1.75 格"],
  [{ x: 99.5, y: 64.3, z: 100.5 }, "height_unconfirmed", "同层"],
  [{ x: 99.5, y: 63, z: 100.5 }, "height_unconfirmed", "同层"],
] as const)(
  "reports a final uncovered drop without extending pickup scope (%s)",
  async (pos, status, hint) => {
    const { data, run, notes } = scenario();
    data.loose = { ...pos };
    const reply = await run();
    expect(reply).toContain(hint);
    expect(reply).toContain("还缺 1 根");
    expect(reply).not.toContain("继续建造");
    expect(data.events).toHaveLength(1);
    expect(data.events[0]).toMatchObject({ event: "camp_pickup", dropState: status, count: 1 });
    expect(data.events[0]).not.toHaveProperty("position");
    expect(data.events[0]).not.toHaveProperty("id");
    expect(data.stock).toBe(98);
    expect(data.cuts).toBe(1);
    expect(data.disposed).toBe(1);
    expect(notes.at(-1)?.event).toBe("stopped");
  },
);

it.each([
  "stable",
  "no support",
  "different item",
  "falling",
  "drift",
  "missing witness",
  "changed id",
  "vanished",
] as const)(
  "describes a raised final drop only with a stable witness and never steps out (%s)",
  async (mode) => {
    const { data, run, notes } = scenario(1, false, true);
    data.loose = { x: 98.7, y: mode === "falling" ? 65.05 : 65, z: 101.34 };
    if (mode !== "no support") data.bank = { x: 98, y: 64, z: 101 };
    data.otherItem = mode === "different item" || mode === "changed id";
    data.witnessed = mode !== "missing witness";
    if (mode === "drift" || mode === "changed id" || mode === "vanished") {
      let checks = 0;
      delay.mockImplementation(async (ms) => {
        if (ms === 275 && ++checks === 4) {
          if (mode === "drift") data.loose!.x -= 0.05;
          if (mode === "changed id") data.otherItem = false;
          if (mode === "vanished") data.loose = undefined;
        }
        return undefined;
      });
    }
    try {
      const reply = await run();
      if (mode === "vanished") {
        // This fixture wires the stop callback to notes instead of the live chat formatter.
        expect(notes.at(-1)).toMatchObject({
          event: "stopped",
          reason: "地上原木的拾取记录与背包缺额不符",
        });
        expect(data.events[0]).toMatchObject({ dropState: "count_mismatch", count: 0 });
      } else {
        expect(reply).toContain("还缺 1 根");
        expect(reply).toContain("同层");
        expect(data.events[0]).toMatchObject({ dropState: "height_unconfirmed", count: 1 });
      }
      if (mode === "stable") expect(reply).toMatch(/西柱脚西南侧.*高一格/);
      else expect(reply).not.toMatch(/西南|高一格/);
      expect(reply).not.toMatch(/继续建造|已收回 10 根|同意绕行/);
      expect(data.moves).toEqual([]);
      expect(data.stock).toBe(98);
      expect(data.cuts).toBe(1);
      expect(data.events).toHaveLength(1);
    } finally {
      delay.mockImplementation(async () => undefined);
    }
  },
);

const side = { x: 99, y: 64, z: 100 };
const west = { x: 98, y: 64, z: 100 };
const south = { x: 99, y: 64, z: 101 };
const centre = { x: 100, y: 64, z: 100 };

for (const target of [side, west]) {
  it.each([
    "vanished",
    "stock increased",
    "stock decreased",
    "same cell drift",
    "cell crossing",
    "height",
    ...(target === side ? ["radius"] : []),
  ])("withholds the move to x=" + target.x + " after preparation (%s)", async (change) => {
    const { data, run, notes } = scenario();
    data.loose = {
      x: change === "cell crossing" ? 98.99 : change === "radius" ? 97.76 : 98.5,
      y: change === "height" ? 64.04 : 64,
      z: 100.5,
    };
    const alter = vi.fn(() => {
      if (change === "vanished") data.loose = undefined;
      if (change === "stock increased") data.stock++;
      if (change === "stock decreased") data.stock--;
      if (change === "same cell drift") data.loose!.x += 0.041;
      if (change === "cell crossing") data.loose!.x += 0.02;
      if (change === "height") data.loose!.y += 0.02;
      if (change === "radius") data.loose!.x -= 0.02;
    });
    data.prepareMove = (to) => {
      if (to.x === target.x) alter();
    };
    await run();
    expect(alter).toHaveBeenCalledOnce();
    expect(data.moves).toEqual(target === side ? [] : [side]);
    expect(data.cuts).toBe(1);
    expect(data.disposed).toBe(1);
    expect(notes.at(-1)?.event).toBe("stopped");
  });

  it("collects a witnessed log after slight movement toward x=" + target.x, async () => {
    const { data, run, notes } = scenario();
    data.loose = { x: target.x + 0.5, y: 64, z: 100.5 };
    data.collectAt = target;
    data.prepareMove = (to) => {
      if (data.loose && to.x === target.x) data.loose.x += 0.039;
    };
    expect(await run()).toContain("核实收回 10 根");
    expect(data.moves).toEqual(target === side ? [side, centre] : [side, west, side, centre]);
    expect(data.stock).toBe(99);
    expect(notes.at(-1)?.event).toBe("done");
  });
}

it.each([side.x, west.x])(
  "avoids a redundant step to x=%i when collection is witnessed during preparation",
  async (x) => {
    const { data, run } = scenario(1, false, true);
    data.loose = { x: x + 0.5, y: 64, z: 100.5 };
    data.prepareMove = (to) => {
      if (to.x === x && data.loose) {
        data.loose = undefined;
        data.stock++;
      }
    };
    expect(await run()).toContain("核实收回 10 根");
    expect(data.moves).toEqual(x === side.x ? [] : [side, centre]);
    expect(data.stock).toBe(99);
  },
);

it.each(["missing", "wrong", "hostile"] as const)(
  "never treats a %s receipt as a safe pickup",
  async (fault) => {
    const { data, minecraft, run, notes } = scenario(1, false, true);
    data.loose = { x: 98.5, y: 64, z: 100.5 };
    const watch = minecraft.watchLogDrop;
    minecraft.watchLogDrop = () => {
      const witness = watch();
      if (fault === "wrong") {
        witness.collectedId = () => (data.loose ? undefined : 914);
        witness.collected = (id) => id === 914;
      }
      return witness;
    };
    data.prepareMove = (to) => {
      if (to.x !== west.x) return;
      data.witnessed = fault !== "missing";
      data.loose = undefined;
      data.stock++;
      if (fault === "hostile")
        data.change.nearbyHostiles = [
          { entityId: 123, kind: "skeleton", position: { x: 100, y: 64, z: 97 } },
        ];
    };
    await run();
    expect(data.moves).toEqual([side]);
    expect(data.stock).toBe(99);
    expect(notes.at(-1)?.event).toBe("stopped");
  },
);

it.each(["duplicate", "replacement", "drift"])(
  "checks the second drop before leaving the centre (%s)",
  async (change) => {
    const { data, minecraft, run, notes } = scenario(2);
    const watch = minecraft.watchLogDrop;
    data.loose = { x: 99.5, y: 64, z: 100.5 };
    let second = 101;
    const position = { ...data.loose };
    minecraft.watchLogDrop = () => {
      const witness = watch();
      if (data.cuts === 1) witness.liveDrop = () => ({ id: second, position: { ...position } });
      return witness;
    };
    const alter = vi.fn(() => {
      if (change === "duplicate") second = 100;
      if (change === "replacement") second = 102;
      if (change === "drift") position.z += 0.05;
    });
    data.prepareMove = alter;
    await run();
    expect(alter).toHaveBeenCalledOnce();
    expect(data).toMatchObject({ cuts: 2, disposed: 2, stock: 97, moves: [] });
    expect(notes.at(-1)?.event).toBe("stopped");
  },
);

it.each(["unverified", "collected", "during preparation"] as const)(
  "tracks both logs when one leaves the ground before the extra step (%s)",
  async (change) => {
    const { data, minecraft, run } = scenario(2, false, true);
    const makeWatch = minecraft.watchLogDrop;
    data.loose = { x: 98.5, y: 64, z: 100.5 };
    data.collectAt = west;
    let taken = false;
    minecraft.watchLogDrop = () => {
      const w = makeWatch();
      if (data.cuts === 1) {
        w.liveDrop = () =>
          taken ? undefined : { id: 101, position: { x: 99.4, y: 64, z: 100.4 } };
        w.collectedId = () => (taken && change !== "unverified" ? 101 : undefined);
        w.collected = (id) => id === 101 && w.collectedId() === id;
      }
      return w;
    };
    const collect = () => {
      taken = true;
      data.stock++;
    };
    const probe = minecraft.probeDryPath;
    minecraft.probeDryPath = async (a, b) => {
      if (b.x === west.x && change !== "during preparation") collect();
      return probe(a, b);
    };
    data.prepareMove = (to) => {
      if (to.x === west.x && change === "during preparation") collect();
    };
    const reply = await run();
    expect(taken).toBe(true);
    if (change === "unverified") {
      expect(data.moves).toEqual([side, centre]);
      expect(reply).not.toContain("核实收回 10 根");
    } else {
      expect(data.moves).toEqual([side, west, side, centre]);
      expect(data.stock).toBe(99);
      expect(reply).toContain("核实收回 10 根");
    }
  },
);

it.each(["remaining", "on return", "no receipt", "other moved"] as const)(
  "checks the intended log when it is picked up before the extra step (%s)",
  async (mode) => {
    const { data, minecraft, run, notes } = scenario(2, false, true);
    const makeWatch = minecraft.watchLogDrop;
    data.loose = { x: 98.5, y: 64, z: 100.5 };
    const other = { x: 99.4, y: 64, z: 100.4 };
    let taken = false;
    minecraft.watchLogDrop = () => {
      const w = makeWatch();
      if (data.cuts === 1) {
        w.liveDrop = () => (taken ? undefined : { id: 101, position: { ...other } });
        w.collectedId = () => (taken ? 101 : undefined);
        w.collected = (id) => id === 101 && w.collectedId() === id;
      }
      return w;
    };
    data.prepareMove = (to) => {
      if (to.x === west.x) {
        data.loose = undefined;
        data.stock++;
        if (mode === "no receipt") data.witnessed = false;
        if (mode === "other moved") other.z += 0.08;
      }
      if (to.x === centre.x && mode === "on return") {
        taken = true;
        data.stock++;
      }
    };
    const reply = await run();
    const canReturn = mode === "remaining" || mode === "on return";
    expect(data.moves).toEqual(canReturn ? [side, centre] : [side]);
    expect(data.stock).toBe(mode === "on return" ? 99 : 98);
    if (mode === "on return") {
      expect(reply).toContain("核实收回 10 根");
    } else {
      expect(notes.at(-1)?.event).toBe("stopped");
      expect(reply).not.toContain("核实收回 10 根");
    }
  },
);

it("keeps the original witness check when resuming a loose pickup", async () => {
  const { data, run } = scenario(8, true, true);
  data.prepareMove = () => {
    data.priorMatches = false;
  };
  await run();
  expect(data.priorMatches).toBe(false);
  expect(data.moves).toEqual([]);
  expect(data.cuts).toBe(0);
});

it.each([
  { label: "both edges dry", blocked: [], target: west },
  { label: "near edge obstructed", blocked: [west], target: south },
  { label: "near edge missing headroom", blocked: [{ ...west, y: 65 }], target: south },
])("recovers via a single safe cardinal edge when $label", async ({ blocked, target }) => {
  const { data, run, notes } = scenario();
  data.loose = { x: 98.67, y: 64, z: 101.25 };
  data.blocked = blocked;
  data.collectAt = target;
  const reply = await run();
  expect(data.moves).toEqual([side, target, side, centre]);
  expect(reply).toContain("核实收回 10 根");
  expect(notes.at(-1)?.event).toBe("done");
  expect(data.stock).toBe(99);
});

it.each([
  { label: "two obstructions", x: 98.67, blocked: [west, south] },
  { label: "other edge out of reach", x: 98.4, blocked: [west] },
  { label: "drop on unsafe terrain", x: 98.67, blocked: [{ ...west, z: 101 }] },
])("refuses a diagonal extension with $label", async ({ blocked, x }) => {
  const { data, run, notes } = scenario();
  data.loose = { x, y: 64, z: 101.25 };
  data.blocked = blocked;
  await run();
  expect(data.moves).toEqual([side, centre]);
  expect(data.stock).toBe(98);
  expect(notes.at(-1)?.event).toBe("stopped");
});

it("stops even when the observer cannot record a distant drop", async () => {
  const { data, run } = scenario();
  data.loose = { x: 99.5, y: 64, z: 102.251 };
  data.breakObserver = true;
  expect(await run()).toContain("1.75 格");
  expect(data.cuts).toBe(1);
  expect(data.stock).toBe(98);
});

function dawnWatch(
  distances: number[],
  change?: (sample: number) => Partial<WorldSnapshot>,
  remaining = 10,
) {
  const trial = scenario(remaining);
  const read = trial.minecraft.campSafetySnapshot;
  let reads = 0;
  trial.ctx.minecraft.campSafetySnapshot = () => {
    const i = reads++;
    const d = distances[i] ?? distances.at(-1)!;
    return {
      ...read(),
      nearbyHostiles: [
        { entityId: 31, kind: "creeper", position: { x: 100.5 + d, y: 64, z: 100.5 } },
      ],
      ...change?.(i),
    } as WorldSnapshot;
  };
  return { ...trial, reads: () => reads };
}

it("holds all ten posts when the same hostile keeps closing outside the original limit", async () => {
  const { run, data, ask, reads } = dawnWatch([31, 30, 29]);
  const line = await run();
  expect(line).toContain("靠近掩体");
  expect(line).not.toContain("24 格内");
  expect(reads()).toBe(3);
  expect(ask).not.toHaveBeenCalled();
  expect(data.cuts).toBe(0);
  expect(data.moves).toEqual([]);
  expect(data.events).toEqual([
    {
      event: "camp_watch",
      watchPhase: "survey",
      botBand: "near",
      campBand: "near",
      motion: "unknown",
      standing: 10,
    },
    {
      event: "camp_watch",
      watchPhase: "probe",
      botBand: "near",
      campBand: "near",
      motion: "closing",
      standing: 10,
    },
    {
      event: "camp_watch",
      watchPhase: "probe",
      botBand: "near",
      campBand: "near",
      motion: "closing",
      standing: 10,
    },
  ]);
});

it.each([
  [{ timeOfDay: 5900 }, "时间不足"],
  [{ weather: "rain" }, "放晴"],
  [{ health: 19 }, "生命值"],
  [{ ownerPosition: { x: 58, y: 64, z: 60 } }, "位置已变化"],
  [{ inventorySummary: [] }, "库存"],
  [
    { nearbyHostiles: [{ entityId: 6, kind: "skeleton", position: { x: 60, y: 64, z: 62 } }] },
    "你周围 18 格",
  ],
] as const)("rechecks the complete recovery contract before asking %j", async (change, reason) => {
  const { run, ask, data } = dawnWatch([29, 28], (i) =>
    i ? (change as Partial<WorldSnapshot>) : {},
  );
  expect(await run()).toContain(reason);
  expect(ask).not.toHaveBeenCalled();
  expect(data.cuts).toBe(0);
});

it("uses the existing refusal on actual re-entry, even if logging fails", async () => {
  const { run, data, ask, reads } = dawnWatch([25, 24]);
  data.breakObserver = true;
  expect(await run()).toContain("我周围 24 格内有敌对生物");
  expect(reads()).toBe(2);
  expect(ask).not.toHaveBeenCalled();
  expect(data.cuts).toBe(0);
});

it.each([
  [[41], 1, "unknown", "unseen"],
  [[33], 1, "unknown", "far"],
  [[32, 32], 2, "steady", "near"],
  [[30, 29, 34], 3, "receding", "far"],
  [[26, 28], 2, "receding", "near"],
] as const)("asks once on stable or clearing approaches %j", async (d, count, motion, band) => {
  const { run, data, ask, reads } = dawnWatch([...d]);
  ask.mockResolvedValue(false);
  expect(await run()).toContain("没有拆除许可");
  expect(reads()).toBe(count);
  expect(ask).toHaveBeenCalledOnce();
  expect(data.cuts).toBe(0);
  expect(data.events.at(-1)).toMatchObject({ event: "camp_watch", motion, botBand: band });
});

it("does not link two distinct hostiles as one approach", async () => {
  const { run, data, ask, reads } = dawnWatch([31, 29], (i) =>
    i
      ? {
          nearbyHostiles: [
            { entityId: 32, kind: "creeper", position: { x: 129.5, y: 64, z: 100.5 } },
          ],
        }
      : {},
  );
  ask.mockResolvedValue(false);
  await run();
  expect(reads()).toBe(2);
  expect(ask).toHaveBeenCalledOnce();
  expect(data.events.at(-1)).toMatchObject({ motion: "unknown" });
});

it("refuses a vanished lease between samples", async () => {
  const { ctx, run, ask, data, reads } = dawnWatch([31, 30]);
  ctx.isCurrent = () => reads() < 2;
  expect(await run()).toContain("中止");
  expect(ask).not.toHaveBeenCalled();
  expect(data.cuts).toBe(0);
});

it("never uses the sealed preflight or its pause for partial recovery", async () => {
  const { run, data, ask, reads } = dawnWatch([27, 26, 25], undefined, 6);
  ask.mockResolvedValue(false);
  await run();
  expect(reads()).toBe(1);
  expect(data.events).toEqual([]);
});

it("records consent and each distinct cut without changing inventory or permission", async () => {
  const { run, data, ask } = dawnWatch([36]);
  expect(await run()).toContain("核实收回 10 根");
  expect(ask).toHaveBeenCalledOnce();
  expect(data.cuts).toBe(10);
  expect(data.stock).toBe(99);
  expect(
    data.events.filter((e) => e.event === "camp_watch").map((e) => [e.watchPhase, e.standing]),
  ).toEqual([
    ["survey", 10],
    ["consent", 10],
    ...Array.from({ length: 10 }, (_, i) => ["swing", 10 - i]),
  ]);
});

it("does not start a probe when the window cannot cover the sample and the original reserve", async () => {
  const { data, run, ask, reads } = dawnWatch([30]);
  data.time = 5756;
  expect(recoveryFits(data.time, 10, false, true)).toBe(true);
  expect(await run()).toContain("时间不足");
  expect(reads()).toBe(1);
  expect(ask).not.toHaveBeenCalled();
  expect(data.cuts).toBe(0);
});
it("does not issue a second request when a hostile enters during consent", async () => {
  const { run, ask, reads, data } = dawnWatch([34, 23]);
  expect(await run()).toContain("我周围 24 格内有敌对生物");
  expect(ask).toHaveBeenCalledOnce();
  expect(reads()).toBe(2);
  expect(data.events.at(-1)).toMatchObject({ watchPhase: "halt", botBand: "inner", standing: 10 });
  expect(data.cuts).toBe(0);
});
it("reports the bot and camp centre distance bands separately on an inner sighting", async () => {
  const { run, ask, data } = dawnWatch([24.1], () => ({
    botPosition: { x: 100.7, y: 64, z: 100.5 },
  }));
  expect(await run()).toContain("我周围 24 格内有敌对生物");
  expect(ask).not.toHaveBeenCalled();
  expect(data.events.at(-1)).toMatchObject({ botBand: "inner", campBand: "near" });
});
it("honours an abort during a probe without waiting for a permit", async () => {
  const abort = new AbortController();
  const { run, ctx, ask, data } = dawnWatch([32, 30], (i) => {
    if (i) abort.abort();
    return {};
  });
  ctx.signal = abort.signal;
  expect(await run()).toContain("中止");
  expect(ask).not.toHaveBeenCalled();
  expect(data.moves).toEqual([]);
  expect(data.cuts).toBe(0);
});

it("records an approach in the outer band without holding the original permit check", async () => {
  const { run, ask, data } = dawnWatch([39, 35]);
  data.breakObserver = false;
  await run();
  expect(ask).toHaveBeenCalledOnce();
  expect(data.events[1]).toMatchObject({
    watchPhase: "consent",
    campBand: "far",
    motion: "closing",
  });
});

function diagonalSurvey(swap = false) {
  const { ctx, minecraft, data, ask, kit, bot } = scenario();
  const at = (x: number, z: number) => (swap ? { x: z, y: 64, z: x } : { x, y: 64, z });
  const c = at(100, 100);
  const site = { ...at(60, 80), width: 15, depth: 16 };
  Object.assign(bot, at(94.5, 101.5));
  data.time = 10500;
  const night = new HouseNight(
    { ready: true, protects: async () => true } as unknown as HouseShelter,
    kit as unknown as HouseWoodTools,
    () => true,
  );
  const disclosure = campDisclosure("raise", c);
  Object.assign(ctx.taskController, {
    current: () => ({ disclosure }),
    budgetSnapshot: () => ({ limits: disclosure.limits, horizontalTravel: data.travel }),
  });
  const probe = vi.fn(async (a: Vec3, b: Vec3) =>
    b.x === c.x && b.z === c.z
      ? [a, ...[95, 96, 97, 98, 99, 100].map((x) => at(x, 100))]
      : "blocked",
  );
  // Only this pad has a full set of six natural supports. The route
  // itself remains dry. The diagonal corners are (94,100) and (95,101).
  const natural = (p: Vec3) =>
    Math.abs(p.x - 100) + Math.abs(p.z - 100) <= 1 || (p.x === 100 && p.z === 102);
  Object.assign(minecraft, {
    probeDryPath: probe,
    journeyCell: (p: Vec3) => ({
      name: p.y === 63 ? (natural(p) ? "stone" : "bricks") : "air",
      ground: p.y === 63,
      clear: p.y > 63,
      sky: 15,
    }),
  });
  const hostiles = [{ entityId: 9, kind: "skeleton", position: at(77.6, 83.6) }];
  const plan = async (change: Partial<WorldSnapshot> = {}) =>
    night.plan(ctx, { ...(await ctx.minecraft.snapshot("Owner")), ...change }, site, 0);
  return {
    at,
    hostiles,
    plan,
    night,
    data,
    probe,
    ask,
    ctx,
    minecraft,
    run: () => night.execute(ctx, site, ask),
  };
}

const blockedPost = [{ id: 12, kind: "sheep", position: { x: 102.2, y: 64, z: 100.74 } }];

it("excludes an occupied post before probing a route or disclosing it", async () => {
  const f = diagonalSurvey();
  expect(await f.plan({ nearbyEntities: blockedPost })).toContain("占用");
  expect(f.probe).not.toHaveBeenCalled();
  expect(f.night.disclosure).toBeUndefined();
  expect(f.data.events).toContainEqual({
    event: "camp_obstruction",
    stage: "survey",
    targetIndex: 6,
    placed: 0,
  });
});

it.each(["proposal", "approval"] as const)("voids the site on obstruction at %s", async (stage) => {
  const f = diagonalSurvey();
  await f.plan();
  expect(f.night.disclosure).toBeDefined();
  const read = f.minecraft.campSafetySnapshot;
  let occupied = stage === "proposal";
  f.ask.mockImplementation(async () => {
    occupied = true;
    return true;
  });
  f.minecraft.campSafetySnapshot = () => ({
    ...read(),
    nearbyEntities: occupied ? blockedPost : [],
  });
  const stock = f.data.stock;
  expect(await f.run()).toMatch(/第 6 格.*占用.*重新选址.*确认/);
  expect(f.night.disclosure).toBeUndefined();
  expect(f.data.events).toContainEqual({
    event: "camp_obstruction",
    stage,
    targetIndex: 6,
    placed: 0,
  });
  expect(f.data.stock).toBe(stock);
  expect(f.data.moves).toEqual([]);
  expect(f.data.travel).toBe(0);
  occupied = false;
  await f.run();
  expect(f.ask).toHaveBeenCalledTimes(stage === "approval" ? 1 : 0);
  expect(f.night.stoppedReason).toBeUndefined();
});

describe.each(["proposal", "approval"] as const)("camp preflight at %s", (stage) => {
  it.each(["support", "unloaded", "stock"] as const)(
    "drops only the unstarted site on a change to %s and requires a fresh grant",
    async (reason) => {
      const f = diagonalSurvey();
      await f.plan();
      const read = f.minecraft.journeyCell;
      const initial = f.data.stock;
      let changed = false;
      const invalidate = () => {
        changed = true;
        if (reason === "stock") f.data.stock = 9;
      };
      Object.assign(f.minecraft, {
        journeyCell: (p: Vec3) => {
          if (changed && p.x === 100 && p.z === 100 && p.y === 63) {
            if (reason === "unloaded") return undefined;
            if (reason === "support") return { name: "air", ground: false, clear: true };
          }
          return read(p);
        },
      });
      if (stage === "proposal") invalidate();
      f.ask.mockImplementationOnce(async () => {
        invalidate();
        return true;
      });
      const begin = vi.spyOn(f.ctx.budget, "begin");
      const reply = await f.run();
      expect(f.night.stoppedReason).toBeUndefined();
      expect(reply).toContain(reason === "stock" ? "10 根原木" : "空地");
      expect(reply).toMatch(/重新选址.*确认/);
      expect(f.night.disclosure).toBeUndefined();
      expect(f.data.stock).toBe(reason === "stock" ? 9 : initial);
      expect(f.data.moves).toEqual([]);
      expect(f.data.travel).toBe(0);
      expect(begin).not.toHaveBeenCalled();
      const asks = stage === "proposal" ? 0 : 1;
      expect(f.ask).toHaveBeenCalledTimes(asks);
      changed = false;
      f.data.stock = 10;
      await f.plan();
      expect(f.night.disclosure).toBeDefined();
      f.ask.mockReset().mockResolvedValue(false);
      expect(await f.run()).toContain("没收到搭掩体的专用许可");
      expect(f.ask).toHaveBeenCalledOnce();
      expect(begin).not.toHaveBeenCalled();
    },
  );
});

it("does not dispatch when the task expires during camp approval", async () => {
  const f = diagonalSurvey();
  await f.plan();
  const begin = vi.spyOn(f.ctx.budget, "begin");
  f.ask.mockImplementationOnce(async () => {
    Object.assign(f.ctx, { isCurrent: () => false });
    return true;
  });
  expect(await f.run()).toContain("没收到搭掩体的专用许可");
  expect(f.night.disclosure).toBeUndefined();
  expect(begin).not.toHaveBeenCalled();
});

it.each([
  [0, false],
  [5, false],
  [5, true],
] as const)(
  "reports the occupied post after %i confirmed placements, dispatch only=%s",
  async (count, dispatchOnly) => {
    const f = diagonalSurvey();
    await f.plan();
    const read = f.minecraft.snapshot;
    const terrain = f.minecraft.journeyCell;
    const installed = new Set<string>();
    const key = (p: Vec3) => [p.x, p.y, p.z].join();
    const stock = f.data.stock;
    const execute = f.ctx.executor.execute.bind(f.ctx.executor);
    Object.assign(f.minecraft, {
      snapshot: async () => ({
        ...(await read()),
        nearbyEntities:
          !dispatchOnly && f.data.moves.length === 6 && installed.size === count ? blockedPost : [],
      }),
      inspectBlock: async (position: Vec3) => ({ name: "air", position }),
      journeyCell: (p: Vec3) =>
        installed.has(key(p)) ? { name: "oak_log", ground: true, clear: false } : terrain(p),
    });
    Object.assign(f.ctx.executor, {
      execute: async (
        a: { kind: string; position: Vec3 },
        context: unknown,
        fence: { roadStillSafe(): boolean },
      ) => {
        if (a.kind !== "place_block")
          return Reflect.apply(execute, f.ctx.executor, [a, context, fence]);
        if (dispatchOnly && installed.size === count)
          f.data.change = { nearbyEntities: blockedPost };
        if (!fence.roadStillSafe()) return { status: "denied" };
        installed.add(key(a.position));
        f.data.stock--;
        return { status: "completed" };
      },
    });
    expect(await f.run()).toMatch(/第 6 格.*占用/);
    expect(f.data.events).toContainEqual({
      event: "camp_obstruction",
      stage: count ? "placement" : "arrival",
      targetIndex: 6,
      placed: count,
    });
    expect(f.data.stock).toBe(stock - count);
    expect(installed.size).toBe(count);
    expect(f.ask).toHaveBeenCalledOnce();
    expect(f.night.stoppedReason).toContain("已放置 " + count + " 根");
    await f.run();
    expect(f.ask).toHaveBeenCalledOnce();
  },
);

it("keeps rejecting an occupied site even when reporting fails", async () => {
  const f = diagonalSurvey();
  f.data.breakObserver = true;
  expect(await f.plan({ nearbyEntities: blockedPost })).toContain("占用");
  expect(f.night.disclosure).toBeUndefined();
  expect(f.probe).not.toHaveBeenCalled();
});

it.each([false, true])(
  "rejects a hostile beside one diagonal corner, transpose=%s",
  async (swap) => {
    const f = diagonalSurvey(swap);
    await f.plan({ nearbyHostiles: f.hostiles });
    expect(f.probe).toHaveBeenCalledOnce();
    expect(f.data.events.at(-1)).toMatchObject({
      diagonalStep: 1,
      campResult: "no_site_by_sunset",
    });
    expect(f.night.disclosure).toBeUndefined();
    expect(f.data.events.at(-1)).not.toHaveProperty("pickRank");
  },
);

it.each(["owner", "spawn"])("checks the %s exclusion at the diagonal corner", async (kind) => {
  const f = diagonalSurvey();
  await f.plan(
    kind === "owner" ? { ownerPosition: f.at(77.5, 83.5) } : { worldSpawn: f.at(83, 89) },
  );
  expect(f.data.events.at(-1)).toMatchObject({ diagonalStep: 1, campResult: "no_site_by_sunset" });
});

it("rechecks a previously clear corner after move preparation, before dispatch", async () => {
  const f = diagonalSurvey();
  await f.plan();
  expect(f.data.events.at(-1)).toMatchObject({ campResult: "selected", pickRank: 1 });
  expect(f.data.events.at(-1)).not.toHaveProperty("pickCrown");
  expect(f.data.events.at(-1)).not.toHaveProperty("altARank");
  expect(f.probe).toHaveBeenCalledOnce();
  f.data.change = { nearbyHostiles: f.hostiles };
  await f.run();
  expect(f.probe).toHaveBeenCalledTimes(2);
  expect(f.data.travel).toBeGreaterThan(0);
  expect(f.data.moves).toHaveLength(0);
  expect(f.data.cuts).toBe(0);
});

it("returns to the centre instead of walking to an empty neighbour of a diagonal drop", async () => {
  const { data, run, notes } = scenario(1, false, true);
  data.loose = { x: 98.67, y: 64, z: 101.25 };
  data.collectAt = west;
  await run();
  expect(data.moves).toEqual([side, centre]);
  expect(data.stock).toBe(98);
  expect(notes.at(-1)?.event).toBe("stopped");
});

it("never renews the same loose ticket after a completed round trip interrupted at camp", async () => {
  const { data, run, notes, minecraft } = scenario(8, true, true);
  const take = minecraft.snapshot;
  Object.assign(minecraft, {
    snapshot: async () => {
      const w = await take();
      if (data.moves.length >= 2)
        return {
          ...w,
          nearbyHostiles: [
            {
              entityId: 8123,
              kind: "skeleton",
              position: { ...w.botPosition, x: w.botPosition.x + 10 },
            },
          ],
        };
      return w;
    },
  });
  await run();
  expect(data.moves).toEqual([{ x: 100, y: 64, z: 101 }, centre]);
  expect(data.cuts).toBe(0);
  expect(notes.at(-1)?.event).toBe("stopped");
  expect(notes.some((v) => v.event === "checkpoint")).toBe(false);
  expect(data.disposed).toBe(1);
});

function diagonalStop() {
  const f = scenario(1, false, true);
  // A single landed item just beyond the pickup box at the near edge
  // of the approved west post. The diagonal cell is not a waypoint.
  f.data.loose = { x: 98.24, y: 64, z: 101.12 };
  const probes = vi.spyOn(f.minecraft, "probeDryPath");
  const snapshot = f.ctx.taskController.budgetSnapshot;
  vi.spyOn(f.ctx.taskController, "budgetSnapshot").mockImplementation(() => ({
    ...snapshot(),
    active: true,
    toolCalls: 8,
    startedAt: Date.now() - 1000,
  }));
  const dispatch = f.ctx.executor.execute.bind(f.ctx.executor);
  const sample = vi.fn<(stop: CampPickupStop) => void>();
  vi.spyOn(f.ctx.executor, "execute").mockImplementation(async (a, context, fence) => {
    const result = await dispatch(a, context, fence);
    if (result.status === "completed" && fence?.campPickupStop) {
      f.bot.x += 0.18;
      sample(fence.campPickupStop);
    }
    return result;
  });
  const adjustments = () => f.data.events.map((e) => e.adjustment).filter(Boolean);
  return { ...f, probes, sample, adjustments };
}

it("shares the post settling window with one witnessed pickup stop and still verifies the return", async () => {
  const f = diagonalStop();
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  delay.mockClear();
  f.sample.mockImplementation((stop) => {
    expect(stop.begin()).toBe(1245);
    expect(stop.sample()).toEqual(f.data.loose);
    clock.mockReturnValue(1100);
    expect(stop.begin()).toBe(1245);
    stop.applied();
    f.data.stock++;
    f.data.loose = undefined;
    expect(stop.sample()).toBeUndefined();
  });
  try {
    await f.run();
    expect(f.sample).toHaveBeenCalledOnce();
    expect(f.probes.mock.calls).toEqual([
      [centre, side, f.ctx.signal],
      [side, centre, f.ctx.signal],
      [side, centre, f.ctx.signal],
    ]);
    expect(f.data.moves).toEqual([side, centre]);
    expect(delay.mock.calls.map(([ms]) => ms).slice(-2)).toEqual([145, 245]);
    expect(f.adjustments()).toEqual(["eligible", "applied", "collected"]);
    expect(f.notes.at(-1)?.event).toBe("done");
  } finally {
    clock.mockRestore();
  }
});

it.each([
  "wrong item",
  "merge",
  "owner",
  "weather",
  "danger",
  "shifted",
  "footing",
  "spawn",
  "deadline",
  "revoked",
] as const)("cancels the pickup stop when the endpoint changes (%s)", async (issue) => {
  const f = diagonalStop();
  f.sample.mockImplementation((stop) => {
    stop.begin();
    expect(stop.sample()).toBeDefined();
    if (issue === "wrong item") f.data.otherItem = true;
    if (issue === "merge") f.data.witnessed = false;
    if (issue === "owner") f.data.change.ownerPosition = { ...side };
    if (issue === "weather") f.data.change.weather = "rain";
    if (issue === "danger")
      f.data.change.nearbyHostiles = [{ entityId: 91, kind: "skeleton", position: side }];
    if (issue === "shifted") f.data.loose!.z += 0.05;
    if (issue === "footing") f.data.blocked.push(centre);
    if (issue === "spawn") f.data.change.worldSpawn = { x: 40, y: 64, z: 80 };
    if (issue === "deadline") f.data.time = 6480;
    if (issue === "revoked") f.ctx.isCurrent = () => false;
    stop.sample();
  });
  await f.run();
  expect(f.data.moves).toEqual([side]);
  expect(f.sample).toHaveBeenCalledOnce();
  expect(f.adjustments()).toEqual(["eligible"]);
  expect(f.notes.at(-1)?.event).not.toBe("done");
});

it.each([
  "near",
  "insufficient calls",
  "blocked return",
  "no receipt",
  "unchanged",
  "expired",
  "changed before probe",
] as const)(
  "does not grant another move or assume receipt at a pickup stop (%s)",
  async (issue) => {
    const f = diagonalStop();
    if (issue === "near") f.data.loose!.x = 98.83;
    if (issue === "insufficient calls" || issue === "expired") {
      const snap = f.ctx.taskController.budgetSnapshot();
      vi.mocked(f.ctx.taskController.budgetSnapshot).mockReturnValue({
        ...snap,
        toolCalls: issue === "expired" ? 8 : 125,
        startedAt: Date.now() - (issue === "expired" ? 89999 : 10),
      });
    }
    if (issue === "blocked return" || issue === "changed before probe") {
      f.probes.mockImplementation(async (a, b) => {
        if (issue === "changed before probe") f.data.loose!.z += 0.06;
        if (issue === "blocked return" && a.x === side.x) return [];
        return [a, b];
      });
    }
    f.sample.mockImplementation((stop) => {
      stop.begin();
      expect(stop.sample()).toBeDefined();
      stop.applied();
      if (issue === "no receipt") {
        f.data.witnessed = false;
        f.data.stock++;
        f.data.loose = undefined;
      }
    });
    await f.run();
    const applied = issue === "no receipt" || issue === "unchanged";
    expect(f.sample).toHaveBeenCalledTimes(applied ? 1 : 0);
    expect(f.data.moves).toEqual(issue === "blocked return" ? [] : [side, centre]);
    expect(f.adjustments()).toEqual(applied ? ["eligible", "applied", "unconfirmed"] : []);
    expect(f.notes.at(-1)?.event).not.toBe("done");
  },
);

it("only accepts fixed pickup stop outcomes in support traces", () => {
  const allow = supportFieldFilter("camp_pickup")!;
  for (const outcome of ["eligible", "applied", "collected", "unconfirmed"])
    expect(allow("adjustment", outcome)).toBe(true);
  expect(allow("adjustment", "coordinate or player name")).toBe(false);
  expect(allow("adjustment", 1)).toBe(false);
});

function inspectedRecovery(stopAt: number, update: (state: WorldSnapshot) => void) {
  const f = scenario(10);
  const inspect = vi.spyOn(f.minecraft, "inspectBlock");
  const drop = vi.spyOn(f.minecraft, "watchLogDrop");
  const submit = vi.spyOn(f.ctx.executor, "execute");
  const original = f.minecraft.campSafetySnapshot;
  f.ctx.minecraft.campSafetySnapshot = () => {
    const state = original() as WorldSnapshot;
    if (inspect.mock.calls.length === stopAt) update(state);
    return state;
  };
  const submitted = () =>
    submit.mock.calls.filter(([action]) => action.kind === "dig_block").length;
  return { ...f, submitted, drop };
}

function approachAlongZ(state: WorldSnapshot, at: Vec3, distance: number) {
  state.nearbyHostiles = [
    { entityId: 731, kind: "skeleton", position: { ...at, z: at.z - distance } },
  ];
}

it.each(Array.from({ length: 10 }, (_, i) => i + 1))(
  "records only confirmed recoveries when inspection %i exposes a threat",
  async (n) => {
    const f = inspectedRecovery(n, (state) => approachAlongZ(state, state.ownerPosition!, 18));
    await f.run();
    const completed = n - 1;
    expect(f.submitted()).toBe(completed);
    expect(f.drop).toHaveBeenCalledTimes(completed);
    expect(f.data.cuts).toBe(completed);
    expect(f.notes.at(-1)).toMatchObject({
      event: "checkpoint",
      remaining: 10 - completed,
      stock: 89 + completed,
    });
  },
);

it("requests permission for the balance and respects a refusal after an interruption", async () => {
  let unsafe = true;
  const f = inspectedRecovery(6, (state) => {
    if (unsafe) approachAlongZ(state, state.ownerPosition!, 12);
  });
  await f.run();
  expect(f.submitted()).toBe(5);
  unsafe = false;
  f.renew();
  f.ask.mockResolvedValueOnce(false);
  await f.run();
  expect(f.ask).toHaveBeenLastCalledWith("recover", centre, 5, false);
  expect(f.submitted()).toBe(5);
  await f.run();
  expect(f.ask).toHaveBeenCalledTimes(3);
  expect(f.submitted()).toBe(10);
  expect(f.data.stock).toBe(99);
});

it.each(["weather", "deadline", "spawn", "stance", "shelter", "bot", "camp"] as const)(
  "withholds both the drop observer and the dig if %s changes after inspection",
  async (field) => {
    const f = inspectedRecovery(2, (state) => {
      const middle = state.botPosition;
      if (field === "weather") state.weather = "rain";
      if (field === "deadline") state.timeOfDay = 6499;
      if (field === "spawn") state.worldSpawn = { ...middle, z: middle.z - 45 };
      if (field === "stance") state.botPosition = { ...middle, z: middle.z + 0.6 };
      if (field === "shelter") f.terrain.clear();
      if (field === "bot" || field === "camp") {
        const z = middle.z + (field === "bot" ? -0.2 : 0.2);
        state.botPosition = { ...middle, z };
        approachAlongZ(state, field === "bot" ? state.botPosition : middle, 24);
      }
    });
    await f.run();
    expect(f.submitted()).toBe(1);
    expect(f.drop).toHaveBeenCalledTimes(1);
    expect(f.data.cuts).toBe(1);
  },
);

it.each([
  [17.75, 0],
  [18.75, 10],
])("samples again before the first dig when the next distance is %s", async (distance, cuts) => {
  let start: number | undefined;
  let checked = false;
  const f = inspectedRecovery(1, (state) => {
    start ??= delay.mock.calls.length;
    const waited = delay.mock.calls.slice(start).some(([ms]) => ms === 200);
    if (waited && !f.drop.mock.calls.length && !f.submitted()) checked = true;
    approachAlongZ(state, state.ownerPosition!, waited ? distance : 19);
  });
  await f.run();
  expect(checked).toBe(true);
  expect(f.drop).toHaveBeenCalledTimes(cuts);
  expect(f.submitted()).toBe(cuts);
  expect(f.data.cuts).toBe(cuts);
});

it.each([
  ["single", 1],
  ["pair", 2],
  ["shared id", 0],
  ["different level", 0],
  ["unverified", 0],
  ["observer error", 0],
] as const)("reports only supported facts about two stranded logs (%s)", async (mode, count) => {
  const { minecraft, data, run, notes } = scenario(2, false, true);
  minecraft.watchLogDrop = () => {
    const first = data.cuts === 0;
    const id = first || mode === "shared id" ? 701 : 702;
    const position = first
      ? { x: mode === "pair" ? 97.2 : 98.9, y: 64, z: 99.7 }
      : { x: 97.3, y: mode === "different level" ? 65 : 64, z: 101.3 };
    return {
      removed: () => {},
      collected: () => false,
      collectedId: () => undefined,
      liveDrop: () => ({ position, id }),
      matches: (candidate: number) => {
        if (mode === "observer error") throw new Error("observer unavailable");
        return mode !== "unverified" && candidate === id;
      },
      dispose: () => {
        data.disposed++;
      },
    };
  };
  const message = await run();
  expect(message).toContain("背包还缺 2 根");
  expect(message).not.toMatch(/701|702|97\.3|observer unavailable|继续建造/);
  if (count) {
    expect(message).toMatch(/西柱脚.*西北.*西南/);
    expect(message).toContain(count + " 根超过 1.75 格");
  } else {
    expect(message).not.toMatch(/西北|西南/);
    expect(message).toContain(mode === "different level" ? "同一高度" : "安全拾取范围");
  }
  expect(data).toMatchObject({ cuts: 2, disposed: 2, stock: 97, moves: [] });
  expect(notes.at(-1)?.event).toBe("stopped");
});
