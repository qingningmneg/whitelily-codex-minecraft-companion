import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MaintenanceRepository } from "../../src/resources/maintenanceRepository.js";
import { LegacyMaintenanceReviewService } from "../../src/resources/legacyMaintenanceReview.js";
import {
  legacyMaintenanceCommitInputSchema,
  legacyMaintenancePreviewResultSchema,
  LegacyMaintenanceReviewError,
  type LegacyMaintenanceCommitInput,
  type LegacyMaintenancePreviewResult,
} from "../../src/resources/legacyMaintenanceReviewTypes.js";
import type { MaintenanceRecord } from "../../src/resources/maintenanceStore.js";
import { nodeAtomicJsonFileIo, type AtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";

const roots: string[] = [];
const at = "2026-10-19T00:00:00.000Z";
const scope = "save-v1:11111111-1111-8111-8111-111111111111:minecraft:overworld";
const oldRow: MaintenanceRecord = {
  id: "old-0",
  worldId: "legacy-world",
  plot: { x: 0, y: 64, z: 0 },
  sourceGoalId: "old-goal",
  status: "needs_replant",
  revision: 2,
  updatedAt: at,
};
async function fixture(count = 2, fileIo?: AtomicJsonFileIo) {
  const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-legacy-review-"));
  roots.push(rootDirectory);
  const original = Array.from({ length: count }, (_, index) => ({
    ...oldRow,
    id: `old-${index}`,
    plot: { x: index, y: 64, z: 0 },
  }));
  const path = join(rootDirectory, "crop-maintenance.json");
  const before = JSON.stringify({ schemaVersion: 1, revision: 5, updatedAt: at, value: original });
  await writeFile(path, before);
  const state = {
    monotonic: 100,
    epoch: 1,
    idle: true,
    scope,
    ownerRevision: 7,
    invalidations: 0,
    installed: [] as MaintenanceRecord[],
  };
  const repository = new MaintenanceRepository({
    rootDirectory,
    clock: () => new Date(at),
    ...(fileIo === undefined ? {} : { fileIo }),
  });
  let sequence = 0;
  let tail: Promise<unknown> = Promise.resolve();
  const service = new LegacyMaintenanceReviewService({
    repository,
    serialize: <T>(operation: () => Promise<T>) => {
      const next = tail.catch(() => undefined).then(operation);
      tail = next;
      return next;
    },
    captureAuthority: () => {
      if (!state.idle) throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_NOT_IDLE");
      const epoch = state.epoch;
      return {
        currentScope: state.scope,
        ownerRevision: state.ownerRevision,
        assertCurrent: () => {
          if (state.epoch !== epoch || !state.idle)
            throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_STALE");
        },
      };
    },
    now: () => state.monotonic,
    clock: () => new Date(at),
    createToken: () => (++sequence).toString(16).padStart(32, "0"),
    invalidateActions: () => {
      state.invalidations++;
    },
    installView: (records) => {
      state.installed = records;
    },
  });
  return { rootDirectory, path, before, original, state, repository, service };
}
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});
type Ready = Extract<LegacyMaintenancePreviewResult, { status: "ready" }>;
function requireReady(result: LegacyMaintenancePreviewResult): Ready {
  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("fixture preview unavailable");
  return result;
}
function releaseInput(preview: Ready): LegacyMaintenanceCommitInput {
  return {
    previewId: preview.previewId,
    rowToken: preview.rows[0]!.rowToken,
    decision: "release_legacy",
    acknowledgement: "released_is_not_restored",
  };
}

describe("current-session manual legacy review", () => {
  it("empty valid source returns empty without tokens or persistence", async () => {
    const { service, rootDirectory, state } = await fixture(0);
    expect(await service.preview({})).toEqual({ status: "empty" });
    expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
    expect(state.invalidations).toBe(0);
  });

  it("preview exposes only local review fields, not source identity or goal, and remains read-only", async () => {
    const { service, rootDirectory, path, before } = await fixture();
    const preview = requireReady(await service.preview({}));
    expect(preview.rows).toHaveLength(2);
    expect(preview.expiresAt).toBe("2026-10-19T00:02:00.000Z");
    expect(preview.nextCursor).toBeNull();
    expect(Object.keys(preview.rows[0]!).sort()).toEqual(
      [
        "canAssociate",
        "canRelease",
        "canReinstate",
        "originalStatus",
        "plot",
        "resolution",
        "rowToken",
      ].sort(),
    );
    expect(preview.rows[0]).toMatchObject({
      originalStatus: "needs_replant",
      resolution: "unresolved",
      canAssociate: true,
      canRelease: true,
      canReinstate: false,
    });
    expect(legacyMaintenancePreviewResultSchema.parse(preview)).toEqual(preview);
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
  });

  it("release persists only the chosen row and installs a fresh view with the other unknown responsibility", async () => {
    const { service, repository, state, path, before } = await fixture();
    const preview = requireReady(await service.preview({}));
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "applied",
      decision: "release_legacy",
      remainingUnknown: 1,
    });
    expect(state.invalidations).toBe(1);
    expect(repository.viewState()).toBe("ready");
    expect(state.installed).toHaveLength(1);
    expect(state.installed[0]!.id).toBe("old-1");
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_STALE",
    });
    expect((await repository.readLegacyReview())!.ledger!.decisions).toHaveLength(1);
  });

  it("cancelling is idempotent and cannot persist a decision", async () => {
    const { service, rootDirectory, path, before } = await fixture();
    const preview = requireReady(await service.preview({}));
    await service.cancel({ previewId: preview.previewId });
    await service.cancel({ previewId: preview.previewId });
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_STALE",
    });
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
  });

  it.each([120000, 120001, -1, NaN, Infinity])(
    "rejects elapsed monotonic boundary %s without writes",
    async (elapsed) => {
      const { service, state, rootDirectory } = await fixture();
      const preview = requireReady(await service.preview({}));
      state.monotonic = 100 + elapsed;
      expect(await service.commit(releaseInput(preview))).toEqual({
        status: "rejected",
        reason: "LEGACY_REVIEW_EXPIRED",
      });
      expect(state.invalidations).toBe(0);
      expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
    },
  );

  it("allows119999ms but never revives the consumed preview", async () => {
    const { service, state } = await fixture();
    const preview = requireReady(await service.preview({}));
    state.monotonic = 120099;
    expect((await service.commit(releaseInput(preview))).status).toBe("applied");
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_STALE",
    });
  });

  it("detects a backwards clock during commit even when still later than creation", async () => {
    let changeClock: (() => void) | undefined;
    const { service, state, rootDirectory } = await fixture(2, {
      ...nodeAtomicJsonFileIo,
      openRead: async (path) => {
        const handle = await nodeAtomicJsonFileIo.openRead(path);
        changeClock?.();
        return handle;
      },
    });
    const preview = requireReady(await service.preview({}));
    state.monotonic = 200;
    changeClock = () => {
      state.monotonic = 150;
    };
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_EXPIRED",
    });
    expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
  });

  it("a newer preview invalidates the old one and an old cancel cannot cancel the new preview", async () => {
    const { service } = await fixture();
    const old = requireReady(await service.preview({}));
    const current = requireReady(await service.preview({}));
    await service.cancel({ previewId: old.previewId });
    expect(await service.commit(releaseInput(old))).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_STALE",
    });
    expect((await service.commit(releaseInput(current))).status).toBe("applied");
  });

  it("wrong row token consumes that preview without writing", async () => {
    const { service, rootDirectory } = await fixture();
    const preview = requireReady(await service.preview({}));
    expect(await service.commit({ ...releaseInput(preview), rowToken: "f".repeat(32) })).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_INVALID",
    });
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_STALE",
    });
    expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
  });

  it.each(["new preview", "cancel"] as const)(
    "a %s retires a pending old confirmation before its first persistent step",
    async (boundary) => {
      let armed = false;
      let release!: () => void;
      let reached!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const { service, rootDirectory } = await fixture(2, {
        ...nodeAtomicJsonFileIo,
        openRead: async (path) => {
          const handle = await nodeAtomicJsonFileIo.openRead(path);
          if (armed && path.endsWith("crop-maintenance.json")) {
            armed = false;
            reached();
            await barrier;
          }
          return handle;
        },
      });
      const previous = requireReady(await service.preview({}));
      armed = true;
      const pending = service.commit(releaseInput(previous));
      await entered;
      const next = boundary === "new preview" ? service.preview({}) : undefined;
      if (boundary === "cancel") await service.cancel({ previewId: previous.previewId });
      release();
      expect(await pending).toEqual({ status: "rejected", reason: "LEGACY_REVIEW_STALE" });
      expect(requireReady(await (next ?? service.preview({}))).rows[0]!.resolution).toBe(
        "unresolved",
      );
      expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
    },
  );

  it("cancel after publication reports committed_stale rather than claiming the decision was unsaved", async () => {
    let cancelPending: (() => Promise<void>) | undefined;
    const { service, repository, state } = await fixture(2, {
      ...nodeAtomicJsonFileIo,
      link: async (source, destination) => {
        await nodeAtomicJsonFileIo.link!(source, destination);
        if (destination.endsWith("crop-maintenance-v2.json")) await cancelPending?.();
      },
    });
    const preview = requireReady(await service.preview({}));
    cancelPending = () => service.cancel({ previewId: preview.previewId });
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "committed_stale",
      decision: "release_legacy",
      remainingUnknown: 1,
    });
    expect(repository.viewState()).not.toBe("ready");
    expect(state.installed).toEqual([]);
    expect((await repository.readLegacyReview())!.ledger!.decisions).toHaveLength(1);
  });

  it("A→B→A authority cannot revive a token with unchanged visible scope", async () => {
    const { service, state, rootDirectory } = await fixture();
    const preview = requireReady(await service.preview({}));
    state.epoch += 2;
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_STALE",
    });
    expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
  });

  it("non-idle preview is unavailable without stopping a task or changing files", async () => {
    const { service, state, rootDirectory } = await fixture();
    state.idle = false;
    expect(await service.preview({})).toEqual({
      status: "unavailable",
      reason: "LEGACY_REVIEW_NOT_IDLE",
    });
    expect(state.idle).toBe(false);
    expect(state.invalidations).toBe(0);
    expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
  });

  it("preview of a dirty repository does not install cache or clear the latch", async () => {
    const { service, repository, state } = await fixture();
    repository.invalidateView();
    requireReady(await service.preview({}));
    expect(repository.viewState()).toBe("dirty");
    expect(state.installed).toEqual([]);
    expect(state.invalidations).toBe(0);
  });

  it("pagination uses a one-use opaque cursor and exposes at most16rows", async () => {
    const { service, rootDirectory } = await fixture(17);
    const first = requireReady(await service.preview({}));
    expect(first.rows).toHaveLength(16);
    expect(first.nextCursor).toMatch(/^[0-9a-f]{32}$/u);
    const next = requireReady(await service.preview({ cursor: first.nextCursor! }));
    expect(next.rows).toHaveLength(1);
    expect(next.rows[0]!.plot.x).toBe(16);
    expect(next.nextCursor).toBeNull();
    expect(await service.commit(releaseInput(first))).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_STALE",
    });
    expect(await service.preview({ cursor: first.nextCursor! })).toEqual({
      status: "unavailable",
      reason: "LEGACY_REVIEW_STALE",
    });
    expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
  });

  it("unknown cursor cannot be interpreted as a file path or first page", async () => {
    const { service, rootDirectory } = await fixture();
    expect(await service.preview({ cursor: "f".repeat(32) })).toEqual({
      status: "unavailable",
      reason: "LEGACY_REVIEW_STALE",
    });
    expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
  });

  it("association remains needs_inspection and only released rows can be reinstated", async () => {
    const { service, repository, state } = await fixture();
    const preview = requireReady(await service.preview({}));
    expect(
      await service.commit({
        previewId: preview.previewId,
        rowToken: preview.rows[0]!.rowToken,
        decision: "associate_current",
        acknowledgement: "ownership_is_my_judgment",
      }),
    ).toEqual({ status: "applied", decision: "associate_current", remainingUnknown: 1 });
    expect(state.installed.find((row) => row.worldId === scope)!.status).toBe("needs_inspection");
    const after = requireReady(await service.preview({}));
    expect(after.rows[0]).toMatchObject({
      resolution: "associated",
      originalStatus: "needs_replant",
      canAssociate: false,
      canRelease: false,
      canReinstate: false,
    });
    expect((await repository.readLegacyReview())!.ledger!.decisions).toHaveLength(1);
  });

  it("a release-only reinstatement appends history and returns unknown responsibility", async () => {
    const { service, repository, state } = await fixture();
    expect(
      (await service.commit(releaseInput(requireReady(await service.preview({}))))).status,
    ).toBe("applied");
    const released = requireReady(await service.preview({}));
    expect(released.rows[0]).toMatchObject({
      resolution: "released_by_owner",
      canAssociate: false,
      canRelease: false,
      canReinstate: true,
    });
    expect(
      await service.commit({
        previewId: released.previewId,
        rowToken: released.rows[0]!.rowToken,
        decision: "reinstate_blocking",
        acknowledgement: "blocking_will_return",
      }),
    ).toEqual({ status: "applied", decision: "reinstate_blocking", remainingUnknown: 2 });
    expect(state.installed).toHaveLength(2);
    expect(
      (await repository.readLegacyReview())!.ledger!.decisions.map((event) => event.kind),
    ).toEqual(["release_legacy", "reinstate_blocking"]);
  });

  it("late authority loss keeps proven commit but never installs its view", async () => {
    let changeAuthority: (() => void) | undefined;
    const { service, repository, state } = await fixture(2, {
      ...nodeAtomicJsonFileIo,
      link: async (source, destination) => {
        await nodeAtomicJsonFileIo.link!(source, destination);
        if (destination.endsWith("crop-maintenance-v2.json")) changeAuthority?.();
      },
    });
    const preview = requireReady(await service.preview({}));
    changeAuthority = () => {
      state.epoch++;
    };
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "committed_stale",
      decision: "release_legacy",
      remainingUnknown: 1,
    });
    expect(repository.viewState()).not.toBe("ready");
    expect(state.installed).toEqual([]);
    expect((await repository.readLegacyReview())!.ledger!.decisions).toHaveLength(1);
  });

  it("post-publication read uncertainty stays indeterminate, dirty and non-replayable", async () => {
    const { service, repository, state } = await fixture(2, {
      ...nodeAtomicJsonFileIo,
      link: async (source, destination) => {
        await nodeAtomicJsonFileIo.link!(source, destination);
        if (destination.endsWith("crop-maintenance-v2.json"))
          throw new Error("fixture lost acknowledgement");
      },
    });
    const preview = requireReady(await service.preview({}));
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "indeterminate",
      reason: "MAINTENANCE_STORAGE_UNAVAILABLE",
    });
    expect(repository.viewState()).not.toBe("ready");
    expect(state.installed).toEqual([]);
    expect(await service.commit(releaseInput(preview))).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_STALE",
    });
  });
});

describe("strict manual review schemas", () => {
  it("rejects decision/ack mismatch and any injected world status or permission", () => {
    const base = {
      previewId: "1".repeat(32),
      rowToken: "2".repeat(32),
      decision: "release_legacy",
      acknowledgement: "released_is_not_restored",
    };
    expect(legacyMaintenanceCommitInputSchema.safeParse(base).success).toBe(true);
    for (const extra of [
      { worldId: scope },
      { status: "restored" },
      { permission: "allowed" },
      { acknowledgement: "ownership_is_my_judgment" },
    ])
      expect(legacyMaintenanceCommitInputSchema.safeParse({ ...base, ...extra }).success).toBe(
        false,
      );
  });
});
