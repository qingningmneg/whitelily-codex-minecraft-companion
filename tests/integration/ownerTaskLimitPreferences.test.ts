import { afterEach, expect, it, vi } from "vitest";
import type { DeliveryAccess } from "../../src/companion/ownerDeliveryController.js";
import type { TaskLimits } from "../../src/safety/taskBudget.js";
import {
  createCompanionHarness,
  teardownCompanionHarnesses,
  type CompanionHarnessOptions,
} from "../support/companionHarness.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const active: Harness[] = [];
afterEach(async () => {
  await teardownCompanionHarnesses(active.splice(0));
});

const suggested: TaskLimits = {
  maxToolCalls: 64,
  maxBlockChanges: 32,
  maxHorizontalTravel: 96,
  maxDurationMs: 300_000,
  maxDangerousOperations: 4,
};
const actions = [
  "get_state",
  "find_blocks",
  "inspect_block",
  "move_to",
  "harvest_crop",
  "plant_crop",
  "fish",
  "equip_item",
  "attack_food_fish",
  "approach_food_fish",
  "collect_dropped",
  "get_inventory",
  "say",
];
function intent(requestedLimits: TaskLimits = suggested) {
  return JSON.stringify({
    kind: "start_task",
    naturalReply: null,
    task: {
      goal: "为主人找到可食用的食物并交到主人手里",
      allowedActions: actions,
      requestedLimits,
    },
    memoryCandidates: [],
  });
}
const completed = JSON.stringify({ reply: "好。", status: "completed", memoryCandidates: [] });

async function setup(options: CompanionHarnessOptions) {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    intentResponses: [intent()],
    executionResponses: [completed],
    ...options,
  });
  active.push(h);
  await h.start();
  return h;
}

function section(h: Harness, index: number, label: string) {
  const text = h.codex.turnsFor("execution")[index]!.text;
  const line = text.split("\n" + label + "\n")[1]?.split("\n")[0];
  if (!line) throw new Error("Missing " + label);
  return JSON.parse(line);
}

it("uses partial owner overrides in the plan, execution budget and lease, then returns to model defaults", async () => {
  const changes = { maxToolCalls: 96, maxDurationMs: 600_000, maxDangerousOperations: 0 };
  const read = vi
    .fn<() => Promise<Partial<TaskLimits>>>()
    .mockResolvedValueOnce(changes)
    .mockResolvedValueOnce({});
  const h = await setup({
    readTaskLimitPreferences: read,
    intentResponses: [intent(), intent()],
    executionResponses: [completed, completed],
    deferredTurns: [0, 1],
  });
  for (const [index, expected] of [{ ...suggested, ...changes }, suggested].entries()) {
    await h.emitOwnerText(index === 0 ? "去河边找些食物" : "再去河边找些食物");
    await h.untilCodexTurns(index + 1);
    expect(h.taskController.current()?.disclosure.limits).toEqual(expected);
    expect(h.taskController.budgetSnapshot().limits).toEqual(expected);
    expect(section(h, index, "TASK_PLAN").requestedLimits).toEqual(expected);
    expect(section(h, index, "TASK_BUDGET").limits).toEqual(expected);
    h.codex.releaseTurnResult(index);
    await h.untilExecutionSettled();
    expect(h.taskController.current()).toBeNull();
  }
  expect(read).toHaveBeenCalledTimes(2);
});

it("updates only the active owner task and keeps charges, action scope, lease and start time", async () => {
  const h = await setup({ deferredTurns: [0], readTaskLimitPreferences: async () => ({}) });
  await h.emitOwnerText("到河边找点鱼");
  await h.untilCodexTurns(1);
  const task = h.taskController.current()!;
  for (let n = 0; n < 4; n++) {
    expect(
      h.taskController.consume({
        leaseId: task.id,
        now: Date.now(),
        kind: "move_to",
        horizontalTravel: 2,
      }).ok,
    ).toBe(true);
  }
  const before = h.taskController.budgetSnapshot();
  expect(before).toMatchObject({ toolCalls: 4, horizontalTravel: 8 });
  const adjust = (limits: Partial<TaskLimits>) => h.service.adjustOwnerTaskLimits(task.id, limits);
  expect(() => h.service.adjustOwnerTaskLimits("stale", { maxToolCalls: 80 })).toThrow();
  const raised = { ...suggested, maxToolCalls: 100, maxDurationMs: 420_000 };
  expect(adjust({ maxToolCalls: 100, maxDurationMs: 420_000 })).toEqual(raised);
  expect(h.taskController.budgetSnapshot()).toEqual({ ...before, limits: raised });
  expect(() => adjust({ maxToolCalls: 3, maxBlockChanges: 0 })).toThrow();
  expect(h.taskController.budgetSnapshot()).toEqual({ ...before, limits: raised });
  const lowered = { ...raised, maxToolCalls: 6, maxHorizontalTravel: 16 };
  expect(adjust({ maxToolCalls: 6, maxHorizontalTravel: 16 })).toEqual(lowered);
  expect(h.taskController.budgetSnapshot()).toEqual({ ...before, limits: lowered });
  expect(h.taskController.current()).toMatchObject({
    id: task.id,
    startedAt: task.startedAt,
    lease: task.lease,
    disclosure: { expectedActions: actions, limits: lowered },
  });
  h.codex.releaseTurnResult(0);
  await h.untilExecutionSettled();
  expect(() => adjust({ maxToolCalls: 100 })).toThrow();
});

it.each([
  { compatibilityVerified: false, safetyPresetAllows: true },
  { compatibilityVerified: true, safetyPresetAllows: false },
])(
  "cannot widen a task in restricted worlds $compatibilityVerified / $safetyPresetAllows",
  async (guards) => {
    const read = vi.fn(async () => ({ maxToolCalls: 128, maxDangerousOperations: 8 }));
    const requested = {
      ...suggested,
      maxToolCalls: 8,
      maxBlockChanges: 0,
      maxDangerousOperations: 0,
      maxDurationMs: 60_000,
    };
    const h = await setup({
      ...guards,
      readTaskLimitPreferences: read,
      intentResponses: [intent(requested)],
      deferredTurns: [0],
    });
    await h.emitOwnerText("去河边看一看");
    await h.untilCodexTurns(1);
    const task = h.taskController.current()!;
    expect(task.disclosure.limits).toEqual(requested);
    expect(read).not.toHaveBeenCalled();
    expect(() => h.service.adjustOwnerTaskLimits(task.id, { maxToolCalls: 96 })).toThrow();
    expect(h.taskController.budgetSnapshot().limits).toEqual(requested);
    h.codex.releaseTurnResult(0);
    await h.untilExecutionSettled();
  },
);

it("does not expand a local item delivery while it checks the inventory", async () => {
  const read = vi.fn(async () => ({ maxDangerousOperations: 8, maxHorizontalTravel: 1024 }));
  const delivery: DeliveryAccess = {
    ledger: {
      beginEffect: vi.fn(async () => "delivery"),
      settleEffect: vi.fn(async () => {}),
      pending: vi.fn(async () => []),
    },
    scope: () => ({
      saveId: "test",
      character: "Lily",
      dimension: "overworld",
      owner: "TestOwner",
    }),
  };
  const h = await setup({
    readTaskLimitPreferences: read,
    localActions: { delivery, captureLocalWorld: () => () => true },
  });
  h.minecraft.world.ownerPosition = { x: 2, y: 64, z: 0 };
  h.minecraft.world.inventorySummary = [{ name: "cooked_cod", count: 4 }];
  const gate = Promise.withResolvers<number>();
  const deliveryCount = vi.fn(() => gate.promise);
  Object.assign(h.minecraft, { deliveryCount, dropOneForOwner: vi.fn() });
  try {
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "给我两条熟鳕鱼" });
    await h.untilMergeTimer();
    h.fireMergeTimers();
    await vi.waitFor(() => expect(deliveryCount).toHaveBeenCalledOnce());
    const task = h.taskController.current()!;
    expect(task.disclosure.limits).toMatchObject({
      maxDangerousOperations: 0,
      maxBlockChanges: 0,
      maxHorizontalTravel: 64,
    });
    expect(read).not.toHaveBeenCalled();
    expect(() => h.service.adjustOwnerTaskLimits(task.id, { maxHorizontalTravel: 512 })).toThrow();
    expect(h.taskController.budgetSnapshot().limits).toEqual(task.disclosure.limits);
  } finally {
    gate.resolve(0);
  }
  await vi.waitFor(() => expect(h.service.isBusyForAutonomy()).toBe(false));
});
