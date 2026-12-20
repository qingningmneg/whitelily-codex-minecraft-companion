import { afterEach, expect, it, vi } from "vitest";
import {
  createCompanionHarness,
  teardownCompanionHarnesses,
  type CompanionHarnessOptions,
} from "../support/companionHarness.js";
import type { Vec3 } from "../../src/domain/types.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const all: Harness[] = [];
afterEach(async () => teardownCompanionHarnesses(all.splice(0)));
const point = (x: number, z = 0, y = 64) => ({ x, y, z });
const target = point(8);
const start = "只走到 8 64 0，别采";
const plan = JSON.stringify({
  kind: "start_task",
  naturalReply: null,
  task: {
    goal: "走到模型描述的地点 3 64 10",
    allowedActions: ["get_state", "move_to", "follow_owner"],
    requestedLimits: { maxHorizontalTravel: 1024 },
  },
  memoryCandidates: [],
});
const active = JSON.stringify({ status: "active", reply: "", memoryCandidates: [] });
async function begin(message = start, options: CompanionHarnessOptions = {}) {
  const h = await createCompanionHarness({
    intentResponses: [plan],
    deferredTurns: [0, 1],
    ...options,
  });
  all.push(h);
  await h.start();
  await h.emitOwnerText(message);
  await h.untilCodexTurns(1);
  return h;
}
function batch(h: Harness, points: Vec3[], turn = 0) {
  return h.executeRawTool("minecraft_enqueue_actions", {
    turnLease: h.budgetLeases[turn],
    actions: points.map((p) => ({ kind: "move_to", ...p, summary: "步行" })),
  });
}
function direct(h: Harness, p: Vec3) {
  return h.executeRawTool("minecraft_move_to", { turnLease: h.budgetLeases[0], ...p });
}
function moves(h: Harness) {
  return h.minecraft.calls.filter((call) => ["moveTo", "followOwner"].includes(call.method));
}

it.each([
  ["model-authored destination", point(3, 10)],
  ["unrelated but closer", point(4, 3)],
  ["stationary", point(0)],
  ["wrong direction", point(-2)],
  ["overshoot", point(9)],
  ["goal neighbor", point(7)],
  ["other height", point(8, 0, 65)],
  ["unsafe waypoint height", point(3, 0, 300)],
  ["same cell, not the requested coordinates", point(8.75)],
] as const)("rejects %s before admission or movement in either transport", async (_, proposed) => {
  const h = await begin();
  for (const reply of [await batch(h, [proposed]), await direct(h, proposed)]) {
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("WALK_TARGET_MISMATCH");
    expect(reply.text).not.toContain("64");
  }
  await h.actionRunner.waitForIdle();
  expect(h.taskController.budgetSnapshot()).toMatchObject({ toolCalls: 2, horizontalTravel: 0 });
  expect(h.actionQueue.snapshot().items).toHaveLength(0);
  expect(h.confirmations.hasPending()).toBe(false);
  expect(moves(h)).toHaveLength(0);
});

it.each([
  [target, point(3)],
  [point(5), point(3)],
  [point(3), point(6, 4)],
] as const)("rejects the entire batch if any later leg is invalid (%o then %o)", async (a, b) => {
  const h = await begin();
  expect((await batch(h, [a, b])).isError).toBe(true);
  await h.actionRunner.waitForIdle();
  expect(h.actionQueue.snapshot().items).toHaveLength(0);
  expect(moves(h)).toHaveLength(0);
});

it("rejects non-finite geometry and coordinates outside the playable world even when the text matches", async () => {
  const h = await begin("只走到 0 999999 0，别采");
  expect((await batch(h, [point(0, 0, 999999)])).isError).toBe(true);
  await h.actionRunner.waitForIdle();
  expect(moves(h)).toHaveLength(0);
  const healthy = await begin();
  expect((await direct(healthy, point(8, 0, Number.NaN))).isError).toBe(true);
  expect(moves(healthy)).toHaveLength(0);
});

it("allows a precise correction after rejection and does not refund the failed tool attempt", async () => {
  const h = await begin("徒步到坐标（－１３，６４，７），不许收割");
  expect((await direct(h, point(-12, 7))).isError).toBe(true);
  expect((await direct(h, point(-13, 7))).isError).not.toBe(true);
  expect(moves(h).map((c) => c.args[0])).toEqual([point(-13, 7)]);
  expect(h.taskController.budgetSnapshot().toolCalls).toBe(2);
});

it("requires the exact point after arrival even when some other point is only a block away", async () => {
  const h = await begin();
  h.minecraft.world.botPosition = point(7);
  expect((await direct(h, point(6))).isError).toBe(true);
  expect((await direct(h, target)).isError).not.toBe(true);
  expect(moves(h).map((c) => c.args[0])).toEqual([target]);
});

it("does not relax the task travel budget to reach an exact endpoint", async () => {
  const h = await begin(start, { intentResponses: [plan.replace("1024", "4")] });
  expect((await direct(h, target)).isError).toBe(true);
  expect(moves(h)).toHaveLength(0);
});

it("cannot substitute a live owner's position for the explicit walking endpoint", async () => {
  const h = await begin();
  h.minecraft.world.ownerPosition = point(3, 10);
  const turnLease = h.budgetLeases[0];
  const queued = await h.executeRawTool("minecraft_enqueue_actions", {
    turnLease,
    actions: [{ kind: "follow_owner", distance: 2, summary: "跟随" }],
  });
  const direct = await h.executeRawTool("minecraft_follow_owner", { turnLease, distance: 2 });
  expect([queued.isError, direct.isError]).toEqual([true, true]);
  expect(moves(h)).toHaveLength(0);
});

it("allows real forward legs and charges the original budget segment by segment", async () => {
  const h = await begin();
  const walk = h.minecraft.moveTo.bind(h.minecraft);
  h.minecraft.moveTo = async (p, signal) => {
    await walk(p, signal);
    h.minecraft.world.botPosition = { ...p };
  };
  const queued = await batch(h, [point(2), point(5), target]);
  expect(queued.isError, queued.text).not.toBe(true);
  await h.actionRunner.waitForIdle();
  expect(moves(h).map((call) => call.args[0])).toEqual([point(2), point(5), target]);
  expect(h.taskController.budgetSnapshot().horizontalTravel).toBe(8);
});

it("rechecks a queued waypoint after the preceding leg reached the final destination", async () => {
  const h = await begin();
  const walk = h.minecraft.moveTo.bind(h.minecraft);
  h.minecraft.moveTo = async (p, signal) => {
    await walk(p, signal);
    h.minecraft.world.botPosition = target;
  };
  expect((await batch(h, [point(2), point(5)])).isError).not.toBe(true);
  await h.actionRunner.waitForIdle();
  expect(moves(h)).toHaveLength(1);
  expect(h.confirmations.hasPending()).toBe(false);
});

it("checks the fresh origin after asynchronous preparation, immediately before dispatch", async () => {
  const h = await begin(start, {
    dispatchLifecycleFactory: (minecraft) => ({
      async prepare() {
        return {
          allowed: true,
          async beforeDispatch() {
            minecraft.world.botPosition = target;
          },
          async settle() {},
        };
      },
    }),
  });
  await direct(h, point(4));
  expect(moves(h)).toHaveLength(0);
});

it.each(["direct", "queue"])(
  "blocks a stale %s waypoint before approval can move or reserve travel",
  async (route) => {
    const h = await begin("只走到 400 64 0，别采");
    const waypoint = point(300);
    const reply = route === "queue" ? await batch(h, [waypoint]) : await direct(h, waypoint);
    if (route === "direct") expect(JSON.parse(reply.text).status).toBe("confirmation_required");
    else expect(reply.isError, reply.text).not.toBe(true);
    await h.actionRunner.waitForIdle();
    expect(h.confirmations.get(1)).toBeDefined();
    h.codex.releaseTurnResult(0, active);
    await h.untilExecutionSettled();
    h.minecraft.world.botPosition = point(350);
    const reserve = vi.spyOn(h.taskController, "reserveAdditionalTravel");
    expect(h.service.submitDesktopConfirmation("!allow 1")).toBe(true);
    await vi.waitFor(() => expect(h.confirmations.get(1)).toBeUndefined());
    await h.executor.waitForIdle();
    expect(reserve).not.toHaveBeenCalled();
    expect(moves(h)).toHaveLength(0);
  },
);

it("replans against the original private goal even when the goal text is wrong", async () => {
  const h = await begin();
  expect((await batch(h, [point(3)])).isError).not.toBe(true);
  await h.actionRunner.waitForIdle();
  h.minecraft.world.botPosition = point(3);
  h.codex.releaseTurnResult(0, active);
  await h.untilCodexTurns(2);
  expect((await batch(h, [point(3, 10)], 1)).isError).toBe(true);
  expect((await batch(h, [target], 1)).isError).not.toBe(true);
  await h.actionRunner.waitForIdle();
  expect(moves(h).map((c) => c.args[0])).toEqual([point(3), target]);
});

it.each([point(4), target])(
  "does not move beyond the distance reserved before the final read (%o)",
  async (p) => {
    const h = await begin(start, {
      dispatchLifecycleFactory: (minecraft) => ({
        async prepare() {
          return {
            allowed: true,
            async beforeDispatch() {
              minecraft.world.botPosition = point(-400);
            },
            async settle() {},
          };
        },
      }),
    });
    const reply = await direct(h, p);
    expect(reply.isError).toBe(true);
    expect(moves(h)).toHaveLength(0);
    expect(h.taskController.budgetSnapshot().horizontalTravel).toBe(0);
  },
);

it("checks narrow diagonal progress and rejects a point on the wrong side of the same rectangle", async () => {
  const h = await begin("只走到 -20 64 20，别采");
  expect((await batch(h, [point(-5, 12)])).isError).toBe(true);
  expect((await batch(h, [point(-5, 5)])).isError).not.toBe(true);
  await h.actionRunner.waitForIdle();
  expect(moves(h).map((c) => c.args[0])).toEqual([point(-5, 5)]);
});

it("still checks the private endpoint after a harvesting restriction is added", async () => {
  const h = await begin("只走到 8 64 0", {
    intentResponses: [plan, plan.replace("start_task", "continue_task")],
  });
  const lease = h.taskController.current()!.lease;
  await h.emitOwnerText("别采");
  await h.untilCodexTurns(2);
  expect(h.taskController.current()?.lease).toEqual(lease);
  expect((await batch(h, [point(2, 7)], 1)).isError).toBe(true);
  expect((await batch(h, [target], 1)).isError).not.toBe(true);
  await h.actionRunner.waitForIdle();
  expect(moves(h)).toHaveLength(0);
  await h.ownerSays("!stop");
  h.codex.releaseTurnResult(1, active);
  await h.untilExecutionSettled();
  expect(h.taskController.current()).toBeNull();
  expect(moves(h)).toHaveLength(0);
});

it("does not infer a restricted endpoint from model text or an exploratory owner request", async () => {
  const h = await begin("去附近看看");
  const other = point(-3, 4);
  expect((await batch(h, [other])).isError).not.toBe(true);
  await h.actionRunner.waitForIdle();
  expect(moves(h).map((c) => c.args[0])).toEqual([other]);
});
