import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { TaskControllerBudget } from "../../src/safety/taskBudget.js";
import { MaintenanceStore } from "../../src/resources/maintenanceStore.js";
import { MaintenanceRepository } from "../../src/resources/maintenanceRepository.js";
import { MaintenanceCoordinator } from "../../src/resources/maintenanceCoordinator.js";
import {
  ResourceActionGuard,
  type TrustedResourceActionContext,
} from "../../src/resources/resourceActionGuard.js";
import type { InspectedBlock } from "../../src/minecraft/minecraftPort.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";

const roots: string[] = [];
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { force: true, recursive: true });
});
const crop = { x: 20, y: 65, z: 0 };
const soil = { x: 20, y: 64, z: 0 };
async function fixture(
  options: {
    failPrepare?: boolean;
    heldPrepare?: Promise<void>;
    seedCount?: number;
    remainingBlockChanges?: number;
    allowedActions?: readonly string[];
    useRepository?: boolean;
    invalidateDuringEnsure?: boolean;
  } = {},
) {
  const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-crop-integration-"));
  roots.push(rootDirectory);
  let live = true;
  let planting = true;
  let seedCount = options.seedCount ?? 4;
  let remainingBlockChanges = options.remainingBlockChanges ?? 256;
  let now = 1000;
  let goalMode: "normal_harvest" | "clear_plot" = "normal_harvest";
  let preparedOpen!: () => void;
  const preparedOpenReached = new Promise<void>((resolve) => {
    preparedOpen = resolve;
  });
  const blocks = new Map<string, InspectedBlock>();
  const put = (position: typeof crop, name: string, age?: number | string) =>
    blocks.set(JSON.stringify(position), {
      name,
      position,
      properties: age === undefined ? {} : { age },
    });
  put(crop, "wheat", 7);
  put(soil, "farmland");
  const minecraft = new FakeMinecraftPort();
  minecraft.inspectBlock = async (position) =>
    structuredClone(
      blocks.get(JSON.stringify(position)) ?? { name: "air", position, properties: {} },
    );
  const harvest = minecraft.harvestCrop.bind(minecraft);
  const plant = minecraft.plantCrop.bind(minecraft);
  const dig = minecraft.digBlock.bind(minecraft);
  minecraft.harvestCrop = async (position, name, signal) => {
    await harvest(position, name, signal);
    put(position, "air");
  };
  minecraft.digBlock = async (position, name, signal) => {
    await dig(position, name, signal);
    put(position, "air");
  };
  minecraft.plantCrop = async (position, name, signal) => {
    await plant(position, name, signal);
    seedCount--;
    put({ ...position, y: position.y + 1 }, "wheat", 0);
  };
  const storeOptions = {
    rootDirectory,
    clock: () => new Date(now),
    ...(options.failPrepare || options.heldPrepare
      ? {
          fileIo: {
            ...nodeAtomicJsonFileIo,
            open: async (path: string, flags: "wx") => {
              preparedOpen();
              if (options.heldPrepare) await options.heldPrepare;
              if (options.failPrepare) throw new Error("fixture disk failure");
              return nodeAtomicJsonFileIo.open(path, flags);
            },
          },
        }
      : {}),
  };
  const store = options.useRepository
    ? new MaintenanceRepository(storeOptions)
    : new MaintenanceStore(storeOptions);
  const coordinatorDependencies = {
    store,
    ...(store instanceof MaintenanceRepository ? { legacyRepository: store } : {}),
    now: () => new Date(now),
    isWorldCurrent: (worldId: string, generation: number) =>
      worldId === "fixture-world:overworld" && generation === 1,
  };
  const coordinator = new MaintenanceCoordinator(coordinatorDependencies);
  const context = (): TrustedResourceActionContext | null =>
    live
      ? {
          worldId: "fixture-world:overworld",
          worldGeneration: 1,
          goalId: "goal-1",
          ownerRevision: 1,
          taskLease: { id: "goal-1", startedAt: 0 },
          goalMode,
          plantingAuthorized: planting,
          allowedActions: options.allowedActions ?? ["harvest_crop", "plant_crop", "dig_block"],
          remainingBudget: {
            toolCalls: 128,
            blockChanges: remainingBlockChanges,
            horizontalTravel: 1024,
            durationMs: 1200000,
            dangerousOperations: 8,
          },
        }
      : null;
  let ensureCalls = 0;
  const guardDependencies = {
    minecraft,
    coordinator,
    context,
    now: () => now,
    inventory: async () => ({
      items: seedCount > 0 ? [{ name: "wheat_seeds", count: seedCount }] : [],
      equipment: [],
      complete: true,
      observedAt: new Date(now).toISOString(),
    }),
    ...(options.useRepository
      ? {
          ensureMaintenanceView: async () => {
            ensureCalls++;
            await coordinator.refreshMaintenanceView(() => undefined);
            if (options.invalidateDuringEnsure) live = false;
          },
        }
      : {}),
  };
  const guard = new ResourceActionGuard(guardDependencies);
  const confirmations = new ConfirmationStore();
  const executor = new ActionExecutor(
    minecraft,
    { evaluate: () => ({ kind: "allow" }), evaluatePermanent: () => ({ kind: "allow" }) },
    confirmations,
    () => "TestOwner",
    undefined,
    undefined,
    guard,
  );
  const safetyContext = {
    owner: { x: 20, y: 64, z: 0 },
    taskLease: { id: "goal-1", startedAt: 0 },
    wheatFarmingAllowed: true,
  };
  return {
    minecraft,
    coordinator,
    store,
    executor,
    guard,
    safetyContext,
    context,
    put,
    rootDirectory,
    repository: store instanceof MaintenanceRepository ? store : undefined,
    ensureCalls: () => ensureCalls,
    untilPreparedOpen: () => preparedOpenReached,
    time: (value: number) => {
      now = value;
    },
    live: (value: boolean) => {
      live = value;
    },
    planting: (value: boolean) => {
      planting = value;
    },
    mode: (value: typeof goalMode) => {
      goalMode = value;
    },
    seeds: (value: number) => {
      seedCount = value;
    },
    remainingBlocks: (value: number) => {
      remainingBlockChanges = value;
    },
  };
}
describe("crop stewardship actual local dispatch boundaries (automated)", () => {
  it("awaits a fresh maintenance view before a native harvest and does not reset the task budget", async () => {
    const f = await fixture({ useRepository: true });
    const before = f.context()!.remainingBudget;
    expect(
      (
        await f.executor.execute(
          { kind: "harvest_crop", position: crop, cropName: "wheat" },
          f.safetyContext,
        )
      ).status,
    ).toBe("completed");
    expect(f.ensureCalls()).toBe(1);
    expect(f.context()!.remainingBudget).toEqual(before);
    expect(f.minecraft.calls.filter((call) => call.method === "harvestCrop")).toHaveLength(1);
  });

  it("the early till_soil branch also awaits view readiness before dispatch", async () => {
    const f = await fixture({ useRepository: true, allowedActions: ["till_soil", "plant_crop"] });
    f.put(soil, "dirt");
    expect(
      (await f.executor.execute({ kind: "till_soil", position: soil }, f.safetyContext)).status,
    ).toBe("completed");
    expect(f.ensureCalls()).toBe(1);
    expect(f.repository!.viewState()).toBe("ready");
    expect(f.minecraft.calls.filter((call) => call.method === "tillSoil")).toHaveLength(1);
  });

  it("dirty invalidation after actual preparation closes its final dispatch predicate", async () => {
    const f = await fixture({ useRepository: true });
    const prepared = await f.guard.prepare(
      { kind: "harvest_crop", position: crop, cropName: "wheat" },
      f.safetyContext,
      new AbortController().signal,
      () => true,
    );
    expect(prepared.allowed).toBe(true);
    if (!prepared.allowed) throw new Error("fixture harvest preparation was denied");
    f.repository!.invalidateView();
    expect(prepared.isApplicable?.()).toBe(false);
    expect(f.minecraft.calls.filter((call) => call.method === "harvestCrop")).toEqual([]);
    expect(f.coordinator.snapshot("fixture-world:overworld").status).toBe("unavailable");
  });

  it("the existing task fence is rechecked after the fresh view await", async () => {
    const f = await fixture({ useRepository: true, invalidateDuringEnsure: true });
    expect(
      (
        await f.executor.execute(
          { kind: "harvest_crop", position: crop, cropName: "wheat" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    expect(f.ensureCalls()).toBe(1);
    expect(f.minecraft.calls.filter((call) => call.method === "harvestCrop")).toEqual([]);
  });
  it("does not invent prepaid credit from a fresh confirmation context when the stored ticket has none", async () => {
    const f = await fixture({ remainingBlockChanges: 0 });
    f.put(crop, "stone");
    const confirmations = new ConfirmationStore();
    const lease = { id: "goal-1", startedAt: 0 };
    const ticket = confirmations.createGameAction(
      "fixture confirmation",
      { kind: "dig_block", position: crop, blockName: "stone" },
      lease,
    );
    const executor = new ActionExecutor(
      f.minecraft,
      { evaluate: () => ({ kind: "allow" }), evaluatePermanent: () => ({ kind: "allow" }) },
      confirmations,
      () => "TestOwner",
      undefined,
      {
        isLeaseLive: () => true,
        reserveAdditionalTravel: () => ({ ok: false, reason: "task lease is invalid" }),
      },
      f.guard,
    );
    expect(
      (
        await executor.executeConfirmed(
          ticket.id,
          { ...f.safetyContext, prepaidActionCosts: { toolCalls: 1, blockChanges: 1 } },
          lease,
        )
      ).status,
    ).toBe("denied");
    expect(f.minecraft.calls.filter((call) => call.method === "digBlock")).toEqual([]);
  });
  it("preserves exact already paid costs across a real one-shot safety confirmation at the final block budget", async () => {
    const f = await fixture({ remainingBlockChanges: 0 });
    f.put(crop, "stone");
    f.planting(false);
    const budget = new TaskControllerBudget({ now: () => 0, randomId: () => "goal-1" });
    const lease = budget.begin({ maxBlockChanges: 1 });
    expect(budget.consume({ lease, now: 0, kind: "dig_block", blockChanges: 1 }).ok).toBe(true);
    const confirmations = new ConfirmationStore();
    const safety = new SafetyEngine(
      confirmations,
      {
        spawnProtectionRadius: 16,
        breakConfirmationThreshold: 0,
        placeConfirmationThreshold: 128,
        travelConfirmationDistance: 256,
      },
      (value) => budget.isLeaseActive(value),
    );
    const executor = new ActionExecutor(
      f.minecraft,
      safety,
      confirmations,
      () => "TestOwner",
      undefined,
      {
        isLeaseLive: (value) => budget.isLeaseActive(value),
        reserveAdditionalTravel: () => ({ ok: true, snapshot: budget.snapshot() }),
      },
      f.guard,
    );
    const action = { kind: "dig_block" as const, position: crop, blockName: "stone" };
    const freshContext = {
      ...f.safetyContext,
      spawn: { x: -100, y: 64, z: -100 },
      estimatedBreakCount: 1,
    };
    const admission = await executor.execute(action, {
      ...freshContext,
      prepaidActionCosts: { toolCalls: 1, blockChanges: 1 },
    });
    expect(admission.status).toBe("confirmation_required");
    if (admission.status !== "confirmation_required") throw new Error("missing confirmation");
    expect(f.minecraft.calls.filter((call) => call.method === "digBlock")).toEqual([]);
    expect(await executor.executeConfirmed(admission.confirmationId, freshContext, lease)).toEqual({
      status: "completed",
    });
    expect(budget.snapshot().blockChanges).toBe(1);
    expect(f.minecraft.calls.filter((call) => call.method === "digBlock")).toHaveLength(1);
    expect(await executor.executeConfirmed(admission.confirmationId, freshContext, lease)).toEqual({
      status: "confirmation_invalid",
      reason: "missing",
    });
  });
  it("preserves a separately authorized till-only task without requiring the unrequested planting capability", async () => {
    const f = await fixture({ allowedActions: ["till_soil"] });
    expect(
      (await f.executor.execute({ kind: "till_soil", position: soil }, f.safetyContext)).status,
    ).toBe("completed");
    expect(f.minecraft.calls.filter((call) => call.method === "tillSoil")).toHaveLength(1);
    expect(f.minecraft.calls.filter((call) => call.method === "plantCrop")).toEqual([]);
    expect(await f.store.load()).toEqual([]);
  });
  it("rejects a non-wheat dig whose current target is wheat instead of creating an unrelated crop obligation", async () => {
    const f = await fixture();
    expect(
      (
        await f.executor.execute(
          { kind: "dig_block", position: crop, blockName: "stone" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    expect(f.minecraft.calls.filter((call) => call.method === "digBlock")).toEqual([]);
    expect(await f.store.load()).toEqual([]);
  });
  it("admits harvest and restore with exactly two precharged changes without charging the policy reserve", async () => {
    const f = await fixture({ remainingBlockChanges: 1 });
    const context = { ...f.safetyContext, prepaidActionCosts: { toolCalls: 1, blockChanges: 1 } };
    expect(
      (
        await f.executor.execute(
          { kind: "harvest_crop", position: crop, cropName: "wheat" },
          context,
        )
      ).status,
    ).toBe("completed");
    f.remainingBlocks(0);
    f.time(2000);
    expect(
      (
        await f.executor.execute(
          { kind: "plant_crop", position: soil, seedName: "wheat_seeds" },
          context,
        )
      ).status,
    ).toBe("completed");
    expect(f.coordinator.snapshot("fixture-world:overworld")).toMatchObject({
      outstandingPlots: 0,
      restoredPlots: 1,
    });
    expect(
      f.minecraft.calls
        .filter((call) => ["harvestCrop", "plantCrop"].includes(call.method))
        .map((call) => call.method),
    ).toEqual(["harvestCrop", "plantCrop"]);
  });
  it("keeps harvested debt but performs no replant after an explicit owner stop", async () => {
    const f = await fixture();
    await f.executor.execute(
      { kind: "harvest_crop", position: crop, cropName: "wheat" },
      f.safetyContext,
    );
    f.live(false);
    f.executor.stopAll();
    f.coordinator.invalidateActiveActions();
    f.time(2000);
    expect(
      (
        await f.executor.execute(
          { kind: "plant_crop", position: soil, seedName: "wheat_seeds" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    expect(f.minecraft.calls.filter((call) => call.method === "plantCrop")).toEqual([]);
    expect((await f.store.load())[0]?.status).toBe("needs_replant");
  });
  it("retains the final current-world fence for nonrenewable ore without imposing replanting", async () => {
    const f = await fixture();
    f.put(crop, "coal_ore");
    f.planting(false);
    let prepared = false;
    const prepare = f.guard.prepare.bind(f.guard);
    f.guard.prepare = async (...args) => {
      const result = await prepare(...args);
      prepared = result.allowed;
      f.live(false);
      return result;
    };
    expect(
      (
        await f.executor.execute(
          { kind: "dig_block", position: crop, blockName: "coal_ore" },
          f.safetyContext,
          { isLive: () => true, takeOrePickaxe: () => "iron_pickaxe" },
        )
      ).status,
    ).toBe("denied");
    expect(prepared).toBe(true);
    expect(f.minecraft.calls.filter((call) => call.method === "digBlock")).toEqual([]);
    expect(await f.store.load()).toEqual([]);
  });
  it("accepts trusted mature wheat with a string age from the existing observation contract", async () => {
    const f = await fixture();
    f.put(crop, "minecraft:wheat", "7");
    expect(
      await f.executor.execute(
        { kind: "harvest_crop", position: crop, cropName: "wheat" },
        f.safetyContext,
      ),
    ).toEqual({ status: "completed" });
    expect(f.coordinator.snapshot("fixture-world:overworld").outstandingPlots).toBe(1);
  });
  it.each(["07", "7.0", " 7", "7 ", "8", "", "NaN"])(
    "rejects malformed mature wheat age %j",
    async (age) => {
      const f = await fixture();
      f.put(crop, "wheat", age);
      expect(
        (
          await f.executor.execute(
            { kind: "harvest_crop", position: crop, cropName: "wheat" },
            f.safetyContext,
          )
        ).status,
      ).toBe("denied");
      expect(f.minecraft.calls.filter((call) => call.method === "harvestCrop")).toEqual([]);
    },
  );
  it("rechecks planting authority at the final executor boundary after guard preparation", async () => {
    const f = await fixture();
    await f.executor.execute(
      { kind: "harvest_crop", position: crop, cropName: "wheat" },
      f.safetyContext,
    );
    f.time(2000);
    const prepare = f.guard.prepare.bind(f.guard);
    f.guard.prepare = async (...args) => {
      const result = await prepare(...args);
      f.planting(false);
      return result;
    };
    expect(
      (
        await f.executor.execute(
          { kind: "plant_crop", position: soil, seedName: "wheat_seeds" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    expect(f.minecraft.calls.filter((call) => call.method === "plantCrop")).toEqual([]);
    expect(f.coordinator.snapshot("fixture-world:overworld").outstandingPlots).toBe(1);
  });
  it("does not retimestamp an old block snapshot after delayed maintenance initialization", async () => {
    const f = await fixture();
    await f.executor.execute(
      { kind: "harvest_crop", position: crop, cropName: "wheat" },
      f.safetyContext,
    );
    f.put(crop, "wheat", 0);
    const initialize = f.coordinator.initialize.bind(f.coordinator);
    let reached!: () => void;
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.coordinator.initialize = async () => {
      reached();
      await gate;
      await initialize();
    };
    const planting = f.executor.execute(
      { kind: "plant_crop", position: soil, seedName: "wheat_seeds" },
      f.safetyContext,
    );
    await entered;
    f.time(2000);
    f.put(crop, "stone");
    release();
    expect((await planting).status).toBe("denied");
    expect(f.coordinator.snapshot("fixture-world:overworld").outstandingPlots).toBe(1);
    expect(f.coordinator.snapshot("fixture-world:overworld").restoredPlots).toBe(0);
  });
  it("does not bypass expected-wheat dig policy when a stone observation becomes wheat before dispatch", async () => {
    const f = await fixture();
    f.planting(false);
    const inspect = f.minecraft.inspectBlock.bind(f.minecraft);
    f.minecraft.inspectBlock = async (position) => {
      if (position.x === crop.x && position.y === crop.y && position.z === crop.z) {
        f.put(crop, "wheat", 7);
        return { name: "stone", position, properties: {} };
      }
      return inspect(position);
    };
    expect(
      (
        await f.executor.execute(
          { kind: "dig_block", position: crop, blockName: "wheat" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    expect(f.minecraft.calls.filter((call) => call.method === "digBlock")).toEqual([]);
    expect(await f.store.load()).toEqual([]);
  });
  it("records prepared intent before harvest mutation and then requires a confirmed replant", async () => {
    const f = await fixture();
    const harvest = f.minecraft.harvestCrop.bind(f.minecraft);
    f.minecraft.harvestCrop = async (...args) => {
      expect(
        (await new MaintenanceStore({ rootDirectory: f.rootDirectory }).load())[0]?.status,
      ).toBe("prepared");
      await harvest(...args);
    };
    await expect(
      f.executor.execute(
        { kind: "harvest_crop", position: crop, cropName: "wheat" },
        f.safetyContext,
      ),
    ).resolves.toEqual({ status: "completed" });
    expect(f.coordinator.snapshot("fixture-world:overworld").outstandingPlots).toBe(1);
    f.time(2000);
    await expect(
      f.executor.execute(
        { kind: "plant_crop", position: soil, seedName: "wheat_seeds" },
        f.safetyContext,
      ),
    ).resolves.toEqual({ status: "completed" });
    expect(f.coordinator.snapshot("fixture-world:overworld")).toMatchObject({
      outstandingPlots: 0,
      restoredPlots: 1,
    });
  });
  it("does not bypass crop policy through the legacy generic dig action", async () => {
    const f = await fixture();
    f.planting(false);
    expect(
      (
        await f.executor.execute(
          { kind: "dig_block", position: crop, blockName: "wheat" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    expect(f.minecraft.calls.filter((call) => call.method === "digBlock")).toEqual([]);
  });
  it("does not harvest when persistent preparation fails", async () => {
    const f = await fixture({ failPrepare: true });
    expect(
      (
        await f.executor.execute(
          { kind: "harvest_crop", position: crop, cropName: "wheat" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    expect(f.minecraft.calls.filter((call) => call.method === "harvestCrop")).toEqual([]);
  });
  it("does not dispatch after cancellation during asynchronous prepared-intent persistence", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture({ heldPrepare: gate });
    const result = f.executor.execute(
      { kind: "harvest_crop", position: crop, cropName: "wheat" },
      f.safetyContext,
    );
    await f.untilPreparedOpen();
    f.live(false);
    f.coordinator.invalidateActiveActions();
    f.executor.stopAll({ preserveTask: true });
    release();
    expect((await result).status).toBe("cancelled");
    expect(f.minecraft.calls.filter((call) => call.method === "harvestCrop")).toEqual([]);
  });
  it("retains inspection evidence after mutation followed by a lost action result", async () => {
    const f = await fixture();
    const harvest = f.minecraft.harvestCrop.bind(f.minecraft);
    f.minecraft.harvestCrop = async (...args) => {
      await harvest(...args);
      throw new Error("fixture lost result");
    };
    expect(
      (
        await f.executor.execute(
          { kind: "harvest_crop", position: crop, cropName: "wheat" },
          f.safetyContext,
        )
      ).status,
    ).toBe("failed");
    expect((await f.store.load())[0]?.status).toBe("needs_inspection");
  });
  it("rejects planting after revocation and never overwrites a replacement building", async () => {
    const f = await fixture();
    await f.executor.execute(
      { kind: "harvest_crop", position: crop, cropName: "wheat" },
      f.safetyContext,
    );
    f.time(2000);
    f.planting(false);
    expect(
      (
        await f.executor.execute(
          { kind: "plant_crop", position: soil, seedName: "wheat_seeds" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    f.planting(true);
    f.put(crop, "stone");
    expect(
      (
        await f.executor.execute(
          { kind: "plant_crop", position: soil, seedName: "wheat_seeds" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    expect(f.minecraft.calls.filter((call) => call.method === "plantCrop")).toEqual([]);
    expect(f.coordinator.snapshot("fixture-world:overworld").outstandingPlots).toBe(1);
  });
  it("does not call an SDK return proof that a crop appeared", async () => {
    const f = await fixture();
    await f.executor.execute(
      { kind: "harvest_crop", position: crop, cropName: "wheat" },
      f.safetyContext,
    );
    f.time(2000);
    f.minecraft.plantCrop = async () => undefined;
    await f.executor.execute(
      { kind: "plant_crop", position: soil, seedName: "wheat_seeds" },
      f.safetyContext,
    );
    expect(f.coordinator.snapshot("fixture-world:overworld").restoredPlots).toBe(0);
  });
  it("records no restoration debt for an explicitly trusted clear_plot task", async () => {
    const f = await fixture();
    f.mode("clear_plot");
    f.planting(false);
    expect(
      (
        await f.executor.execute(
          { kind: "harvest_crop", position: crop, cropName: "wheat" },
          f.safetyContext,
        )
      ).status,
    ).toBe("completed");
    expect(await f.store.load()).toEqual([]);
  });
  it("allows only one no-seed bootstrap and stops expansion until real seed acquisition", async () => {
    const f = await fixture({ seedCount: 0 });
    expect(
      (
        await f.executor.execute(
          { kind: "harvest_crop", position: crop, cropName: "wheat" },
          f.safetyContext,
        )
      ).status,
    ).toBe("completed");
    f.put({ x: 21, y: 65, z: 0 }, "wheat", 7);
    expect(
      (
        await f.executor.execute(
          { kind: "harvest_crop", position: { x: 21, y: 65, z: 0 }, cropName: "wheat" },
          f.safetyContext,
        )
      ).status,
    ).toBe("denied");
    expect(f.minecraft.calls.filter((call) => call.method === "harvestCrop")).toHaveLength(1);
  });
});
