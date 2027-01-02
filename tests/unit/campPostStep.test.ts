import { expect, it, vi } from "vitest";
import { TimberCamp, campDisclosure } from "../../src/companion/timberCamp.js";
import { LoggingConsent } from "../../src/companion/loggingConsent.js";
import type { Vec3, WorldSnapshot } from "../../src/domain/types.js";
import type { ScoutContext } from "../../src/companion/resourceExploration.js";
import type { HouseWoodTools } from "../../src/companion/houseWoodTools.js";
const pause = vi.hoisted(() => vi.fn(async (_delay: number) => {}));
vi.mock("node:timers/promises", async (load) => ({
  ...(await load<typeof import("node:timers/promises")>()),
  setTimeout: pause,
}));

// Synthetic scene with a drop on the far edge of the south post. No action reaches the game.
const c = { x: 36, y: 64, z: -19 };
const key = (p: Vec3) => [p.x, p.y, p.z].join();
const script = [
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
].map(([x, y, z]) => ({ x: c.x + x!, y: c.y + y!, z: c.z + z! }));
const landing = { x: c.x + 0.89, y: c.y + 1, z: c.z + 2.06 };
const owner = { x: -9.5, y: 63, z: 25.5 };

function scene(fault = "") {
  const bot = { x: c.x + 0.66, y: 64, z: fault === "south" ? c.z + 0.55 : c.z + 0.5 };
  const count = fault === "partial" ? 9 : 10;
  const installed = new Map(script.slice(-count).map((p) => [key(p), p]));
  const ground = new Set(installed.keys());
  const actions: string[] = [];
  let stock = 114 - count,
    travel = 0,
    saved: (() => boolean) | undefined;
  const kit = {
    remaining: 56,
    isCurrent: () => true,
    usedOne() {
      this.remaining--;
    },
  };
  const camp = new TimberCamp(
    c,
    kit as unknown as HouseWoodTools,
    () => fault !== "revoked",
    () => {},
    "cleared-column",
  );
  Object.assign(camp, { before: 114, installed, recovered: new Set(count === 9 ? [42] : []) });
  const disclosure = campDisclosure("recover", c, count);
  if (fault === "old") disclosure.goal = "previous recovery";
  const snap = (): WorldSnapshot => ({
    botPosition: { ...bot },
    ownerPosition: owner,
    worldSpawn: owner,
    health: 20,
    food: 20,
    nearbyHostiles: [],
    nearbyEntities: [],
    weather: "clear",
    timeOfDay: 1160,
    inventorySummary: [{ name: "oak_log", count: stock }],
  });
  const mc = {
    supportsCampPostStep: fault !== "unsupported",
    snapshot: async () => snap(),
    campSafetySnapshot: snap,
    journeyCell: (p: Vec3) => ({
      name: ground.has(key(p)) ? "oak_log" : p.y === 63 ? "dirt" : "air",
      clear: !ground.has(key(p)) && p.y > 63,
      ground: p.y === 63,
    }),
    followPositions: () => ({ bot, owner }),
    probeDryPath: async () => {
      throw Error("no route");
    },
    woodenAxeUses: () => ({ held: kit.remaining, remaining: kit.remaining }),
    currentMainHand: () => "wooden_axe",
    canSeeTarget: () => true,
    inspectBlock: async (p: Vec3) => ({ name: "oak_log", position: p }),
    watchLogDrop: (p: Vec3) => {
      const id = 71 + script.findIndex((v) => key(v) === key(p));
      let receipt = false;
      return {
        removed() {
          if (id === 71 && (fault === "miss" || landing.z - bot.z >= 1.425)) return;
          receipt = fault !== "no receipt";
          if (fault !== "no stock") stock++;
        },
        matches: (n: number) => !receipt && n === id,
        liveDrop: () => (receipt ? undefined : { id, position: landing }),
        collectedId: () => (receipt ? id : undefined),
        collected: (n: number) => receipt && id === n,
        dispose: () => {},
      };
    },
  };
  const ctx = {
    minecraft: mc,
    signal: new AbortController().signal,
    isCurrent: () => true,
    taskController: {
      current: () => ({ disclosure }),
      isLeaseLive: () => true,
      allowsTaskAction: () => true,
      budgetSnapshot: () => ({
        active: true,
        startedAt: Date.now(),
        limits: disclosure.limits,
        horizontalTravel: travel,
        blockChanges: 0,
        toolCalls: fault === "budget" ? 100 : 1,
      }),
    },
    budget: {
      begin: () => true,
      end: () => {},
      snapshot: () => ({}),
      checkLease: () => ({ ok: true }),
      consume: () => ({ ok: true }),
      recordHorizontalTravel: (n: number) => {
        travel += n;
      },
      unconfirmedTravel: () => 0,
    },
    executor: {
      isBusy: () => false,
      execute: async (
        a: { kind: string; position: Vec3 },
        cost: { reservedHorizontalTravel: number },
        fence: {
          roadStillSafe(): boolean;
          corridor: Vec3[];
          campPostStep?: { origin: Vec3; safe(): boolean };
        },
      ) => {
        if (!fence.roadStillSafe()) return { status: "denied" };
        actions.push(a.kind + " " + key(a.position));
        if (a.kind === "move_to") {
          const step = fence.campPostStep!;
          if (
            key(step.origin) !== key(bot) ||
            fence.corridor.length !== 1 ||
            key(fence.corridor[0]!) !== key(c) ||
            cost.reservedHorizontalTravel !== 1 ||
            !step.safe()
          )
            return { status: "denied" };
          saved = step.safe;
          bot.z = fault === "overlap" ? c.z + 0.7 : c.z + 0.18848 + 0.5;
          if (fault === "tamper") ground.delete(key(script[1]!));
          if (fault === "stock") stock++;
          if (fault === "axe") kit.remaining--;
          if (!step.safe()) return { status: "denied" };
          if (fault === "late") {
            pause.mockImplementationOnce(async (delay) => {
              if (delay === 150) bot.z = c.z + 0.61;
            });
          }
          if (fault === "stationary") bot.z = step.origin.z;
        } else ground.delete(key(a.position));
        return { status: "completed" };
      },
    },
  } as unknown as ScoutContext;
  return {
    actions,
    ground,
    run: () => camp.run(ctx, "recover", { x: -8, y: 64, z: 21 }),
    inspect: () => ({ travel, stock, safe: saved?.() }),
  };
}

it("prepositions once before the first cut, charges travel, then verifies each receipt", async () => {
  const s = scene();
  expect(landing.z - (c.z + 0.5)).toBeGreaterThan(1.425);
  expect(landing.z - (c.z + 0.18848 + 0.5)).toBeLessThan(1.425);
  expect(await s.run()).toBe(true);
  expect(s.actions).toEqual(["move_to " + key(c), ...script.map((p) => "dig_block " + key(p))]);
  expect(s.inspect()).toEqual({ travel: 1, stock: 114, safe: false });
});
it.each(["overlap", "tamper", "stock", "axe", "late", "stationary"])(
  "never swings after %s",
  async (fault) => {
    const s = scene(fault);
    expect(await s.run()).toBe(false);
    expect(s.actions).toEqual(["move_to " + key(c)]);
  },
);
it.each(["miss", "no receipt", "no stock"])(
  "keeps the base and never chases after %s",
  async (fault) => {
    const s = scene(fault);
    expect(await s.run()).toBe(false);
    expect(s.actions).toEqual(["move_to " + key(c), "dig_block " + key(script[0]!)]);
    expect(s.ground.size).toBe(9);
  },
);
it.each(["unsupported", "partial", "south", "budget"])(
  "skips the optional step for %s",
  async (fault) => {
    const s = scene(fault);
    await s.run();
    expect(s.actions[0]).toContain("dig_block");
    expect(s.actions.some((a) => a.startsWith("move_to"))).toBe(false);
  },
);
it.each(["old", "revoked"])("rejects %s authorization", async (fault) => {
  const s = scene(fault);
  await expect(s.run()).rejects.toThrow("过夜任务范围或授权不符");
  expect(s.actions).toEqual([]);
});
it("shows the stance before consent and keeps detour authorization separate", async () => {
  const consent = new LoggingConsent();
  let question = "";
  const answer = consent.askWorkshop(
    "recover",
    c,
    new AbortController().signal,
    () => true,
    async (line) => {
      question = line;
    },
    10,
  );
  await Promise.resolve();
  for (const line of [question, campDisclosure("recover", c).goal])
    expect(line).toContain("中心格内向南侧柱脚靠一步");
  expect(campDisclosure("recover", c, 9).goal).not.toContain("靠一步");
  expect(consent.answer("同意绕行拾取", "game")).toBe(false);
  expect(consent.answer("取消", "game")).toBe(true);
  expect(await answer).toBe(false);
});
