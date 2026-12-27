import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MaintenanceRepository } from "../../src/resources/maintenanceRepository.js";
import { LegacyMaintenanceReviewError } from "../../src/resources/legacyMaintenanceReviewTypes.js";
import {
  MaintenanceCoordinator,
  type HarvestPreparationInput,
} from "../../src/resources/maintenanceCoordinator.js";
import type {
  MaintenanceRecord,
  MaintenanceStoreAccess,
} from "../../src/resources/maintenanceStore.js";
import type { HarvestPolicyInput } from "../../src/resources/resourcePolicy.js";

const legacyRoots: string[] = [];
afterEach(async () => {
  for (const path of legacyRoots.splice(0)) await rm(path, { recursive: true, force: true });
});
const legacyScope = "save-v1:11111111-1111-8111-8111-111111111111:minecraft:overworld";
async function legacyFixture(withRow = false) {
  const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-legacy-coordinator-"));
  legacyRoots.push(rootDirectory);
  const now = "2026-10-19T00:00:00.000Z";
  if (withRow)
    await writeFile(
      join(rootDirectory, "crop-maintenance.json"),
      JSON.stringify({
        schemaVersion: 1,
        revision: 5,
        updatedAt: now,
        value: [
          {
            id: "old-row",
            worldId: "old-world",
            plot: { x: 0, y: 64, z: 0 },
            sourceGoalId: "old-goal",
            status: "needs_replant",
            revision: 2,
            updatedAt: now,
          },
        ],
      }),
    );
  const repository = new MaintenanceRepository({ rootDirectory, clock: () => new Date(now) });
  const state = { idle: true, epoch: 1 };
  const dependencies = {
    store: repository,
    legacyRepository: repository,
    legacyReviewAuthority: () => {
      if (!state.idle) throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_NOT_IDLE");
      const epoch = state.epoch;
      return {
        currentScope: legacyScope,
        ownerRevision: 7,
        assertCurrent: () => {
          if (!state.idle || epoch !== state.epoch)
            throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_STALE");
        },
      };
    },
    now: () => new Date(now),
    isWorldCurrent: () => true,
  };
  const coordinator = new MaintenanceCoordinator(dependencies);
  const input: HarvestPreparationInput = {
    worldId: legacyScope,
    worldGeneration: 1,
    sourceGoalId: "new-goal",
    plot: { x: 3, y: 64, z: 0 },
    policy,
    isCurrent: () => true,
    revalidate: async () => policy,
  };
  return { rootDirectory, repository, coordinator, input, state };
}

const policy: HarvestPolicyInput = {
  resourceKind: "wheat",
  goalMode: "normal_harvest",
  observedSeeds: 4,
  outstandingPlots: 0,
  bootstrapAttempts: 0,
  plantingAuthorized: true,
  remainingBudget: {
    toolCalls: 128,
    blockChanges: 256,
    horizontalTravel: 1024,
    durationMs: 1200000,
    dangerousOperations: 8,
  },
};
function fixture(initialRows: MaintenanceRecord[] = []) {
  let rows: MaintenanceRecord[] = structuredClone(initialRows);
  let live = true;
  let generation = 1;
  let now = 1000;
  let fail = false;
  let hold: Promise<void> | undefined;
  let saved = 0;
  let nextId = 0;
  const store: MaintenanceStoreAccess = {
    load: async () => structuredClone(rows),
    save: async (value, canCommit) => {
      saved++;
      if (hold) await hold;
      if (fail) throw new Error("fixture save failed");
      if (!canCommit()) return false;
      rows = structuredClone(value);
      return true;
    },
  };
  const coordinator = new MaintenanceCoordinator({
    store,
    now: () => new Date(now),
    createId: () => `intent-${++nextId}`,
    isWorldCurrent: (worldId, value) => worldId === "fixture-world" && value === generation,
  });
  const input = (changes: Partial<HarvestPolicyInput> = {}, x = 20): HarvestPreparationInput => ({
    worldId: "fixture-world",
    worldGeneration: 1,
    sourceGoalId: "goal-1",
    plot: { x, y: 64, z: 0 },
    policy: { ...policy, ...changes },
    isCurrent: () => live,
    revalidate: async () => ({ ...policy, ...changes }),
  });
  return {
    coordinator,
    input,
    rows: () => structuredClone(rows),
    saved: () => saved,
    live: (value: boolean) => {
      live = value;
    },
    generation: (value: number) => {
      generation = value;
    },
    time: (value: number) => {
      now = value;
    },
    fault: (value: boolean) => {
      fail = value;
    },
    hold: (value?: Promise<void>) => {
      hold = value;
    },
  };
}
describe("high-level crop maintenance coordination", () => {
  it("cannot turn a nonready repository load into a debt-free native preflight or completion view", async () => {
    const { coordinator, repository, input } = await legacyFixture();
    await coordinator.initialize().catch(() => undefined);
    expect(repository.viewState()).not.toBe("ready");
    expect(coordinator.beforeHarvest(input)).toMatchObject({
      allowed: false,
      reasonCode: "RESOURCE_MAINTENANCE_UNAVAILABLE",
    });
    expect(coordinator.snapshot(legacyScope)).toMatchObject({
      status: "unavailable",
      reasonCodes: ["RESOURCE_MAINTENANCE_UNAVAILABLE"],
    });
  });

  it("fresh view reload readies an empty installation without files and dirty immediately closes all cached facts", async () => {
    const { coordinator, repository, input, rootDirectory } = await legacyFixture();
    await coordinator.refreshMaintenanceView(() => undefined);
    expect(coordinator.snapshot(legacyScope).status).toBe("ready");
    expect(await readdir(rootDirectory)).toEqual([]);
    repository.invalidateView();
    expect(coordinator.beforeHarvest(input)).toMatchObject({
      allowed: false,
      reasonCode: "RESOURCE_MAINTENANCE_UNAVAILABLE",
    });
    expect(coordinator.snapshot(legacyScope).status).toBe("unavailable");
    expect((await coordinator.prepareHarvest(input)).allowed).toBe(false);
    expect(await readdir(rootDirectory)).toEqual([]);
  });

  it("the actual review port installs fresh records but release never implies restoration", async () => {
    const { coordinator, repository } = await legacyFixture(true);
    await coordinator.refreshMaintenanceView(() => undefined);
    const port = coordinator.legacyReview();
    const preview = await port.preview({});
    expect(preview.status).toBe("ready");
    if (preview.status !== "ready") throw new Error("fixture needs preview");
    expect(
      await port.commit({
        previewId: preview.previewId,
        rowToken: preview.rows[0]!.rowToken,
        decision: "release_legacy",
        acknowledgement: "released_is_not_restored",
      }),
    ).toEqual({ status: "applied", decision: "release_legacy", remainingUnknown: 0 });
    expect(repository.viewState()).toBe("ready");
    expect(coordinator.snapshot(legacyScope)).toMatchObject({ status: "ready", restoredPlots: 0 });
    const released = await port.preview({});
    if (released.status !== "ready") throw new Error("fixture needs released row");
    expect(
      await port.commit({
        previewId: released.previewId,
        rowToken: released.rows[0]!.rowToken,
        decision: "reinstate_blocking",
        acknowledgement: "blocking_will_return",
      }),
    ).toMatchObject({ status: "applied", remainingUnknown: 1 });
    expect(coordinator.snapshot(legacyScope)).toMatchObject({
      status: "unavailable",
      reasonCodes: ["RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED"],
    });
  });

  it("manual review refuses a real outstanding preparation even if the external idle authority claims idle", async () => {
    const { coordinator, input } = await legacyFixture();
    await coordinator.refreshMaintenanceView(() => undefined);
    const prepared = await coordinator.prepareHarvest(input);
    expect(prepared.allowed).toBe(true);
    expect(await coordinator.legacyReview().preview({})).toEqual({
      status: "unavailable",
      reason: "LEGACY_REVIEW_NOT_IDLE",
    });
    expect(coordinator.isHarvestPreparationCurrent(prepared)).toBe(true);
    coordinator.invalidateActiveActions();
    expect(coordinator.isHarvestPreparationCurrent(prepared)).toBe(false);
  });

  it("without a repository the review port is unavailable and cancellation is zero-write", async () => {
    const f = fixture();
    const port = f.coordinator.legacyReview();
    expect(await port.preview({})).toEqual({
      status: "unavailable",
      reason: "LEGACY_REVIEW_UNAVAILABLE",
    });
    expect(
      await port.commit({
        previewId: "1".repeat(32),
        rowToken: "2".repeat(32),
        decision: "release_legacy",
        acknowledgement: "released_is_not_restored",
      }),
    ).toEqual({ status: "rejected", reason: "LEGACY_REVIEW_UNAVAILABLE" });
    await port.cancel({ previewId: "1".repeat(32) });
    expect(f.saved()).toBe(0);
  });
  it.each(["legacy-profile:minecraft:overworld", "save-v1:forged-prefix"])(
    "does not call unassociated %s responsibility a debt-free current save",
    async (legacyWorld) => {
      const row: MaintenanceRecord = {
        id: "legacy-debt",
        worldId: legacyWorld,
        plot: { x: 1, y: 64, z: 1 },
        sourceGoalId: "legacy-goal",
        status: "needs_replant",
        revision: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const f = fixture([row]);
      const worldId = "save-v1:aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa:minecraft:overworld";
      const coordinator = new MaintenanceCoordinator({
        store: {
          load: async () => f.rows(),
          save: async () => {
            throw new Error("must not mutate legacy");
          },
        },
        isWorldCurrent: () => true,
      });
      await coordinator.initialize();
      expect(coordinator.snapshot(worldId)).toMatchObject({
        status: "unavailable",
        reasonCodes: ["RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED"],
      });
      expect(await coordinator.prepareHarvest({ ...f.input(), worldId })).toMatchObject({
        allowed: false,
        reasonCode: "RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED",
      });
      expect(f.rows()).toEqual([row]);
    },
  );
  it("refuses a new plot at per-world capacity without discarding restored or outstanding evidence", async () => {
    const records: MaintenanceRecord[] = Array.from({ length: 256 }, (_, x) => ({
      id: `record-${x}`,
      worldId: "fixture-world",
      plot: { x, y: 64, z: 0 },
      sourceGoalId: "old-goal",
      status: "restored",
      revision: 1,
      updatedAt: "1970-01-01T00:00:00.000Z",
    }));
    const f = fixture(records);
    expect(await f.coordinator.prepareHarvest(f.input({}, 300))).toMatchObject({
      allowed: false,
      reasonCode: "RESOURCE_MAINTENANCE_CAPACITY",
    });
    expect(f.rows()).toEqual(records);
    expect(f.saved()).toBe(0);
    expect((await f.coordinator.prepareHarvest(f.input({}, 20))).allowed).toBe(true);
    expect(f.rows()).toHaveLength(256);
  });
  it("clears an undispatched prepared intent only after a fresh unchanged-crop observation", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input());
    await f.coordinator.observeHarvest({
      preparation,
      result: { status: "denied", reason: "authority changed" },
      dispatched: false,
    });
    expect(f.coordinator.snapshot("fixture-world").outstandingPlots).toBe(1);
    f.time(2000);
    await f.coordinator.observePlot({
      worldId: "fixture-world",
      worldGeneration: 1,
      observedAt: 2000,
      block: { name: "wheat", position: { x: 20, y: 64, z: 0 }, properties: { age: 7 } },
    });
    expect(f.coordinator.snapshot("fixture-world")).toMatchObject({
      outstandingPlots: 0,
      restoredPlots: 1,
    });
  });
  it("resolves a debt only from a strictly valid fresh string wheat age", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input());
    await f.coordinator.observeHarvest({ preparation, result: { status: "completed" } });
    f.time(2000);
    for (const age of ["00", "0.0", " 0", "-1", "8", ""])
      await f.coordinator.observePlot({
        worldId: "fixture-world",
        worldGeneration: 1,
        observedAt: 2000,
        block: { name: "wheat", position: { x: 20, y: 64, z: 0 }, properties: { age } },
      });
    expect(f.coordinator.snapshot("fixture-world").restoredPlots).toBe(0);
    f.time(3000);
    await f.coordinator.observePlot({
      worldId: "fixture-world",
      worldGeneration: 1,
      observedAt: 3000,
      block: { name: "wheat", position: { x: 20, y: 64, z: 0 }, properties: { age: "0" } },
    });
    expect(f.coordinator.snapshot("fixture-world")).toMatchObject({
      outstandingPlots: 0,
      restoredPlots: 1,
    });
  });
  it("does not resurrect a restored obligation when someone later changes the plot", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input());
    await f.coordinator.observeHarvest({ preparation, result: { status: "completed" } });
    f.time(2000);
    await f.coordinator.observePlot({
      worldId: "fixture-world",
      worldGeneration: 1,
      observedAt: 2000,
      block: { name: "wheat", position: { x: 20, y: 64, z: 0 }, properties: { age: 0 } },
    });
    f.time(3000);
    for (const name of ["air", "stone"])
      await f.coordinator.observePlot({
        worldId: "fixture-world",
        worldGeneration: 1,
        observedAt: 3000,
        block: { name, position: { x: 20, y: 64, z: 0 }, properties: {} },
      });
    expect(f.coordinator.snapshot("fixture-world")).toMatchObject({
      outstandingPlots: 0,
      restoredPlots: 1,
    });
    expect((await f.coordinator.prepareHarvest(f.input())).allowed).toBe(true);
    expect(f.rows()).toHaveLength(1);
    expect(f.rows()[0]).toMatchObject({ status: "prepared", revision: 4 });
  });
  it("does not settle an active preparation from a newer pre-mutation observation", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input({ observedSeeds: 0 }));
    f.time(2000);
    await f.coordinator.observePlot({
      worldId: "fixture-world",
      worldGeneration: 1,
      observedAt: 2000,
      block: { name: "wheat", position: { x: 20, y: 64, z: 0 }, properties: { age: 7 } },
    });
    expect(f.rows()[0]?.status).toBe("prepared");
    await f.coordinator.observeHarvest({ preparation, result: { status: "completed" } });
    expect(f.rows()[0]?.status).toBe("needs_replant");
    expect(f.coordinator.snapshot("fixture-world").outstandingPlots).toBe(1);
  });
  it("does not complete restoration from a same-instant pre-harvest observation", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input());
    await f.coordinator.observeHarvest({ preparation, result: { status: "completed" } });
    await f.coordinator.observePlot({
      worldId: "fixture-world",
      worldGeneration: 1,
      observedAt: 1000,
      block: { name: "wheat", position: { x: 20, y: 64, z: 0 }, properties: { age: 0 } },
    });
    expect(f.coordinator.snapshot("fixture-world").restoredPlots).toBe(0);
  });
  it("keeps an old-world harvest result as inspection work after a world boundary", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input());
    f.generation(2);
    await f.coordinator.observeHarvest({ preparation, result: { status: "completed" } });
    expect(f.rows()[0]?.status).toBe("needs_inspection");
  });
  it("does not label a benign cancelled commit as persistent storage failure", async () => {
    const f = fixture();
    let release!: () => void;
    f.hold(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const pending = f.coordinator.prepareHarvest(f.input());
    for (let i = 0; i < 12; i++) await Promise.resolve();
    f.live(false);
    release();
    expect((await pending).allowed).toBe(false);
    expect(f.coordinator.snapshot("fixture-world").status).toBe("ready");
  });
  it("durably prepares an intent before permitting dispatch and never stores physical actions", async () => {
    const f = fixture();
    const decision = await f.coordinator.prepareHarvest(f.input());
    expect(decision.allowed).toBe(true);
    expect(f.rows()).toEqual([
      {
        id: "intent-1",
        worldId: "fixture-world",
        plot: { x: 20, y: 64, z: 0 },
        sourceGoalId: "goal-1",
        status: "prepared",
        revision: 1,
        updatedAt: "1970-01-01T00:00:01.000Z",
      },
    ]);
    expect(f.coordinator.snapshot("fixture-world")).toMatchObject({
      status: "ready",
      outstandingPlots: 1,
      restoredPlots: 0,
    });
  });
  it("cancels during prepare without accepting a physical harvest", async () => {
    const f = fixture();
    let release!: () => void;
    f.hold(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const pending = f.coordinator.prepareHarvest(f.input());
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(f.saved()).toBe(1);
    f.live(false);
    f.coordinator.invalidateActiveActions();
    release();
    expect((await pending).allowed).toBe(false);
    expect(f.rows()).toEqual([]);
  });
  it("revalidates planting permission and remaining budget after the prepared intent is saved", async () => {
    const f = fixture();
    const input = f.input();
    input.revalidate = async () => ({ ...policy, plantingAuthorized: false });
    expect(await f.coordinator.prepareHarvest(input)).toMatchObject({
      allowed: false,
      reasonCode: "RESOURCE_REPLANT_PERMISSION_REQUIRED",
    });
    expect(f.rows()[0]?.status).toBe("prepared");
    const b = fixture();
    const smaller = b.input();
    smaller.revalidate = async () => ({
      ...policy,
      remainingBudget: { ...policy.remainingBudget, blockChanges: 1 },
    });
    expect((await b.coordinator.prepareHarvest(smaller)).allowed).toBe(false);
  });
  it("creates debt for confirmed harvest and blocks further expansion even if the caller claims no debt", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input());
    await f.coordinator.observeHarvest({ preparation, result: { status: "completed" } });
    expect(f.rows()[0]?.status).toBe("needs_replant");
    expect(f.coordinator.beforeHarvest(f.input({}, 21))).toMatchObject({
      allowed: false,
      reasonCode: "RESOURCE_RESTORATION_OUTSTANDING",
    });
  });
  it.each([
    { status: "failed", reason: "transport result lost", worldMutated: true },
    { status: "cancelled" },
  ] as const)(
    "retains needs_inspection for a $status result that may have changed the world",
    async (result) => {
      const f = fixture();
      const preparation = await f.coordinator.prepareHarvest(f.input());
      await f.coordinator.observeHarvest({ preparation, result });
      expect(f.rows()[0]?.status).toBe("needs_inspection");
    },
  );
  it("requires fresh same-world same-plot young wheat evidence instead of an SDK plant return", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input());
    await f.coordinator.observeHarvest({ preparation, result: { status: "completed" } });
    f.time(2000);
    expect(f.coordinator.snapshot("fixture-world").restoredPlots).toBe(0);
    for (const changes of [
      { worldGeneration: 2 },
      { observedAt: 500 },
      { block: { name: "wheat", position: { x: 21, y: 64, z: 0 }, properties: { age: 0 } } },
    ]) {
      await f.coordinator.observePlot({
        worldId: "fixture-world",
        worldGeneration: 1,
        observedAt: 2000,
        block: { name: "wheat", position: { x: 20, y: 64, z: 0 }, properties: { age: 0 } },
        ...changes,
      });
      expect(f.coordinator.snapshot("fixture-world").outstandingPlots).toBe(1);
    }
    await f.coordinator.observePlot({
      worldId: "fixture-world",
      worldGeneration: 1,
      observedAt: 2000,
      block: { name: "wheat", position: { x: 20, y: 64, z: 0 }, properties: { age: 0 } },
    });
    expect(f.coordinator.snapshot("fixture-world")).toMatchObject({
      outstandingPlots: 0,
      restoredPlots: 1,
    });
  });
  it("retains a blocked obligation for a plot replaced by a building", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input());
    await f.coordinator.observeHarvest({ preparation, result: { status: "completed" } });
    f.time(2000);
    await f.coordinator.observePlot({
      worldId: "fixture-world",
      worldGeneration: 1,
      observedAt: 2000,
      block: { name: "stone", position: { x: 20, y: 64, z: 0 }, properties: {} },
    });
    expect(f.rows()[0]?.status).toBe("blocked");
    expect(f.coordinator.snapshot("fixture-world").outstandingPlots).toBe(1);
  });
  it("preserves the durable prepared record when storing a harvest result fails", async () => {
    const f = fixture();
    const preparation = await f.coordinator.prepareHarvest(f.input());
    f.fault(true);
    await expect(
      f.coordinator.observeHarvest({ preparation, result: { status: "completed" } }),
    ).rejects.toThrow();
    expect(f.rows()[0]?.status).toBe("prepared");
    expect(f.coordinator.snapshot("fixture-world").status).toBe("unavailable");
    expect((await f.coordinator.prepareHarvest(f.input({}, 21))).allowed).toBe(false);
  });
  it("limits zero-seed bootstrap across turns and allows no more than one unrestored plot", async () => {
    const f = fixture();
    for (let i = 0; i < 3; i++) {
      const preparation = await f.coordinator.prepareHarvest(f.input({ observedSeeds: 0 }, 20 + i));
      expect(preparation.allowed).toBe(true);
      await f.coordinator.observeHarvest({ preparation, result: { status: "completed" } });
      expect((await f.coordinator.prepareHarvest(f.input({ observedSeeds: 0 }, 24))).allowed).toBe(
        false,
      );
      f.time(2000 + i * 1000);
      await f.coordinator.observePlot({
        worldId: "fixture-world",
        worldGeneration: 1,
        observedAt: 2000 + i * 1000,
        block: { name: "wheat", position: { x: 20 + i, y: 64, z: 0 }, properties: { age: 0 } },
      });
    }
    expect(f.coordinator.beforeHarvest(f.input({ observedSeeds: 0 }, 24))).toMatchObject({
      allowed: false,
      reasonCode: "RESOURCE_BOOTSTRAP_LIMIT",
    });
  });
  it("reloads prepared intentions only as inspection work and never creates replay authority", async () => {
    const f = fixture();
    await f.coordinator.prepareHarvest(f.input());
    const restarted = new MaintenanceCoordinator({
      store: {
        load: async () => f.rows(),
        save: async () => {
          throw new Error("no restart writes");
        },
      },
      isWorldCurrent: () => true,
    });
    await restarted.initialize();
    expect(restarted.snapshot("fixture-world")).toMatchObject({
      outstandingPlots: 1,
      needsInspection: 1,
    });
    expect(restarted.beforeHarvest(f.input({}, 21)).allowed).toBe(false);
  });
  it("does not create or remove restoration debt for ore or trusted clear_plot", async () => {
    const f = fixture();
    expect(
      (
        await f.coordinator.prepareHarvest(
          f.input({ resourceKind: "ore", plantingAuthorized: false }),
        )
      ).allowed,
    ).toBe(true);
    expect(
      (
        await f.coordinator.prepareHarvest(
          f.input({ goalMode: "clear_plot", plantingAuthorized: false }),
        )
      ).allowed,
    ).toBe(true);
    expect(f.rows()).toEqual([]);
  });
});
