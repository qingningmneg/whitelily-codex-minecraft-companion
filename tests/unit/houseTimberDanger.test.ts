import { expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { HouseStudio, type HouseDraft } from "../../src/companion/houseStudio.js";
import { timberActions } from "../../src/companion/houseTimber.js";
import { TaskController } from "../../src/companion/taskController.js";
import type { Vec3 } from "../../src/domain/types.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { HARD_TASK_LIMITS, TaskControllerBudget } from "../../src/safety/taskBudget.js";

const terrain = ({ y }: Vec3) => ({
  ground: y < 64,
  clear: y >= 64,
  sky: 15,
  name: y < 64 ? "dirt" : "air",
});

async function timberJob() {
  const minecraft = new FakeMinecraftPort();
  const w = minecraft.world;
  w.ownerPosition = { x: 100.5, y: 64, z: 100.5 };
  w.botPosition = { x: 55.5, y: 64, z: 78.5 };
  w.worldSpawn = { x: 0, y: 64, z: 0 };
  w.inventorySummary = [];
  w.nearbyHostiles = [];
  const base = new TaskControllerBudget();
  const tasks = new TaskController(base);
  const budget = new TurnToolBudget(base);
  const store = new ConfirmationStore();
  const executor = new ActionExecutor(
    minecraft,
    new SafetyEngine(store, undefined, (l) => tasks.isLeaseLive(l)),
    store,
    () => "Owner",
    undefined,
    tasks,
  );
  const task = tasks.start({
    goal: "从零建房",
    expectedActions: [...timberActions],
    limits: { ...HARD_TASK_LIMITS, maxDangerousOperations: 0 },
    stopCondition: "完工或停止",
  });
  const notes: HouseDraft[] = [];
  const studio = new HouseStudio(async (view) => {
    if (view) notes.push(structuredClone(view));
  });
  await studio.propose(
    { style: "starter", width: 15, depth: 16, height: 12 },
    false,
    w.ownerPosition,
    terrain,
    () => true,
    true,
    w.worldSpawn,
  );
  const confirm = vi.fn(async () => "denied" as const);
  const run = () =>
    studio.run(
      {
        minecraft,
        budget,
        executor,
        taskController: tasks,
        taskLease: task.lease,
        ownerUsername: "Owner",
        worldGeneration: 1,
        signal: new AbortController().signal,
        isCurrent: () => true,
        safetyContextProvider: async () => ({ owner: w.ownerPosition!, spawn: w.worldSpawn! }),
      },
      1,
      { confirm, stillApproved: async () => true },
    );
  return { run, minecraft, executor, w, confirm, budget, task, tasks, notes, studio };
}

it.each(["hostile_close", "hostile_nearby"] as const)(
  "interrupts a long timber scan on %s within eight blocks without initiating an unauthorized retreat",
  async (kind) => {
    const f = await timberJob();
    let scanned = 0;
    const event = {
      kind,
      entityId: 812,
      entityKind: "zombie",
      position: { ...f.w.botPosition, x: 63.4 },
    };
    const listen = vi.spyOn(f.minecraft, "onEvent");
    Object.assign(f.minecraft, {
      journeyCell(p: Vec3) {
        // A server packet arriving while the local terrain scan is running.
        if (p.y === 58 && ++scanned === 1) setTimeout(() => f.minecraft.emit(event), 0);
        return terrain(p);
      },
    });
    const outcome = await f.run();
    expect(outcome.status).toBe("stopped");
    expect(outcome.reply).toContain("敌对生物");
    expect(scanned).toBeGreaterThan(0);
    expect(scanned).toBeLessThan(1000);
    expect(f.notes.at(-1)?.status).toBe("paused");
    expect(f.studio.authorize(true)).toBe(1);
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.budget.snapshot().active).toBe(false);
    expect(f.tasks.budgetSnapshot()).toMatchObject({
      horizontalTravel: 0,
      blockChanges: 0,
      dangerousOperations: 0,
    });
    expect(f.tasks.isLeaseLive(f.task.lease)).toBe(true);
    const busy = vi.spyOn(f.executor, "isBusy");
    expect(listen).toHaveBeenCalledTimes(1);
    f.minecraft.emit(event);
    expect(busy).not.toHaveBeenCalled();
  },
);

function oak(p: Vec3) {
  if (p.x !== 60 || p.z !== 78 || p.y < 64 || p.y > 67) return terrain(p);
  return { ...terrain(p), clear: false, name: p.y === 67 ? "oak_leaves" : "oak_log" };
}
it("cancels a pending path probe on an incoming threat and never claims the next task's executor", async () => {
  const f = await timberJob();
  let aborted = false;
  const probeDryPath = vi.fn(async (_from: Vec3, _to: Vec3, signal: AbortSignal) => {
    signal.addEventListener(
      "abort",
      () => {
        aborted = true;
      },
      { once: true },
    );
    f.minecraft.emit({
      kind: "hostile_close",
      entityId: 812,
      entityKind: "zombie",
      position: f.w.botPosition,
    });
    return "blocked";
  });
  Object.assign(f.minecraft, { journeyCell: oak, probeDryPath });
  const cancel = vi.spyOn(f.executor, "stopAll");
  expect((await f.run()).reply).toContain("敌对生物");
  expect(probeDryPath).toHaveBeenCalledTimes(1);
  expect(aborted).toBe(true);
  expect(cancel).not.toHaveBeenCalled();
  expect(f.budget.snapshot().active).toBe(false);
  expect(f.confirm).not.toHaveBeenCalled();
});

it("rechecks the current owner on a slow route before relying on an old snapshot", async () => {
  const f = await timberJob();
  const probeDryPath = vi.fn(async (from: Vec3, to: Vec3) => {
    await new Promise((resolve) => setTimeout(resolve, 280));
    f.w.nearbyHostiles = [{ entityId: 19, kind: "skeleton", position: f.w.ownerPosition! }];
    return [from, to];
  });
  Object.assign(f.minecraft, { journeyCell: oak, probeDryPath });
  const execute = vi.spyOn(f.executor, "execute");
  expect((await f.run()).reply).toContain("你附近有敌对生物");
  expect(execute).not.toHaveBeenCalled();
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.budget.snapshot().active).toBe(false);
});

it.each(["owner", "route", "feet", "missing", "offline", "clear"] as const)(
  "checks the loaded scene at timber movement dispatch (%s)",
  async (where) => {
    const f = await timberJob();
    const move = vi.spyOn(f.minecraft, "moveTo");
    const dispatched = vi.spyOn(f.executor, "execute");
    const seen = vi.fn(() => {
      if (where === "offline") throw new Error("transport closed");
      const current = structuredClone(f.w);
      if (where === "missing") delete current.ownerPosition;
      if (where === "owner" || where === "route" || where === "feet") {
        const position =
          where === "owner"
            ? { ...current.ownerPosition!, y: 82 }
            : where === "feet"
              ? { ...current.botPosition, x: 31.5 }
              : { x: 59.5, y: 88, z: 78.5 };
        current.nearbyHostiles = [{ entityId: 99, kind: "skeleton", position }];
      }
      return current;
    });
    Object.assign(f.minecraft, {
      journeyCell: oak,
      probeDryPath: async (from: Vec3, to: Vec3) =>
        Array.from({ length: to.x - from.x + 1 }, (_, i) => ({ ...from, x: from.x + i })),
      campSafetySnapshot: seen,
    });
    const outcome = await f.run();
    expect(dispatched.mock.calls.some(([a]) => a.kind === "move_to")).toBe(true);
    expect(seen).toHaveBeenCalled();
    if (where === "clear") expect(move).toHaveBeenCalledTimes(1);
    else {
      expect(move).not.toHaveBeenCalled();
      expect(outcome.reply).toContain(
        where === "owner" ? "18 格" : where === "offline" || where === "missing" ? "复核" : "24 格",
      );
    }
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.tasks.budgetSnapshot().blockChanges).toBe(0);
    expect(f.budget.snapshot().active).toBe(false);
  },
);

it.each(["route", "feet", "owner", "offline", "clear"] as const)(
  "vetoes a new threat on a timber approach already in motion (%s)",
  async (where) => {
    const f = await timberJob();
    const seen = vi.fn(() => structuredClone(f.w));
    const checks: boolean[] = [];
    let walking = false;
    const moveTo = vi.fn(
      async (
        _pos: Vec3,
        _signal: AbortSignal,
        _cells?: readonly Vec3[],
        _purpose?: "retreat",
        safe?: () => boolean,
      ) => {
        walking = true;
        if (!safe) return;
        f.w.botPosition = { ...f.w.botPosition, x: 57.5 };
        checks.push(safe());
        if (where === "offline")
          seen.mockImplementationOnce(() => {
            throw new Error("session closed");
          });
        if (where !== "clear" && where !== "offline") {
          const position =
            where === "owner"
              ? { ...f.w.ownerPosition!, y: 82 }
              : where === "feet"
                ? { ...f.w.botPosition, z: 102.5 }
                : { x: 59.5, y: 88, z: 78.5 };
          f.w.nearbyHostiles = [{ entityId: 158, kind: "skeleton", position }];
        }
        checks.push(safe());
        f.w.nearbyHostiles = [];
        checks.push(safe());
        if (!checks[1]) throw new Error("interrupted");
      },
    );
    Object.assign(f.minecraft, {
      journeyCell: oak,
      probeDryPath: async (from: Vec3, to: Vec3) =>
        Array.from({ length: to.x - from.x + 1 }, (_, i) => ({ ...from, x: from.x + i })),
      campSafetySnapshot: seen,
      moveTo,
    });
    const outcome = await f.run();
    expect(walking).toBe(true);
    expect(checks).toEqual(where === "clear" ? [true, true, true] : [true, false, false]);
    if (where !== "clear")
      expect(outcome.reply).toContain(
        where === "offline" ? "复核" : where === "owner" ? "18 格" : "24 格",
      );
    expect(moveTo).toHaveBeenCalledTimes(1);
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.tasks.budgetSnapshot().blockChanges).toBe(0);
    expect(f.budget.snapshot().active).toBe(false);
  },
);
