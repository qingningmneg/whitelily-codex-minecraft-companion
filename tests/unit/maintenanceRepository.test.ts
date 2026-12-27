import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { MaintenanceRepository } from "../../src/resources/maintenanceRepository.js";
import { legacySourceKey } from "../../src/resources/legacyMaintenanceLedger.js";
import type { MaintenanceRecord } from "../../src/resources/maintenanceStore.js";
import { nodeAtomicJsonFileIo, type AtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";

const roots: string[] = [];
const at = "2026-10-19T00:00:00.000Z";
const scope = "save-v1:11111111-1111-8111-8111-111111111111:minecraft:overworld";
const original: MaintenanceRecord[] = [
  {
    id: "old-row",
    worldId: "legacy-world",
    plot: { x: 0, y: 64, z: 0 },
    sourceGoalId: "old-goal",
    status: "needs_replant",
    revision: 2,
    updatedAt: at,
  },
];
async function fixture(records: MaintenanceRecord[] | null = original) {
  const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-maintenance-repository-"));
  roots.push(rootDirectory);
  const path = join(rootDirectory, "crop-maintenance.json");
  const bytes = Buffer.from(
    `{\r\n "schemaVersion":1,"revision":7,"updatedAt":"${at}","value":${JSON.stringify(records ?? [])}\r\n}\r\n `,
  );
  if (records !== null) await writeFile(path, bytes);
  return {
    rootDirectory,
    path,
    bytes,
    repository: new MaintenanceRepository({ rootDirectory, clock: () => new Date(at) }),
  };
}
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});
async function decide(
  repository: MaintenanceRepository,
  kind: "associate_current" | "release_legacy" | "reinstate_blocking" = "release_legacy",
  assertCurrent = () => undefined,
) {
  const preview = (await repository.readLegacyReview())!;
  return repository.commitLegacyDecision(
    preview.version,
    {
      sourceKey: legacySourceKey(preview.source.sha256, 0),
      kind,
      currentScope: scope,
      ownerRevision: 3,
      at,
    },
    assertCurrent,
  );
}

describe("single-authority maintenance repository", () => {
  it("fresh empty installations become ready only after read-only refresh and create no files", async () => {
    const { rootDirectory, repository } = await fixture(null);
    expect(repository.viewState()).not.toBe("ready");
    await expect(repository.readLegacyReview()).resolves.toBeNull();
    await expect(repository.load()).resolves.toEqual([]);
    expect(repository.viewState()).not.toBe("ready");
    let installed: MaintenanceRecord[] | undefined;
    await repository.refreshView(
      () => undefined,
      (records) => {
        installed = records;
      },
    );
    expect(installed).toEqual([]);
    expect(repository.viewState()).toBe("ready");
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("preview is read-only and does not clear a dirty view", async () => {
    const { rootDirectory, repository, bytes } = await fixture();
    repository.invalidateView();
    const snapshot = await repository.readLegacyReview();
    expect(snapshot?.original).toEqual(original);
    expect(snapshot?.ledger).toBeNull();
    expect(snapshot?.source.byteLength).toBe(bytes.length);
    expect(repository.viewState()).toBe("dirty");
    await expect(readdir(rootDirectory)).resolves.toEqual(["crop-maintenance.json"]);
  });

  it("first association saves decision and projection together and preserves both source byte copies", async () => {
    const { rootDirectory, path, bytes, repository } = await fixture();
    const preview = (await repository.readLegacyReview())!;
    const decision = {
      sourceKey: legacySourceKey(preview.source.sha256, 0),
      kind: "associate_current" as const,
      currentScope: scope,
      ownerRevision: 3,
      at,
    };
    const result = await repository.commitLegacyDecision(
      preview.version,
      decision,
      () => undefined,
    );
    expect(result).toMatchObject({
      status: "committed",
      records: [{ worldId: scope, status: "needs_inspection", revision: 1 }],
    });
    expect(await readFile(path)).toEqual(bytes);
    expect(await readFile(join(rootDirectory, "crop-maintenance-v1.snapshot"))).toEqual(bytes);
    const v2 = JSON.parse(await readFile(join(rootDirectory, "crop-maintenance-v2.json"), "utf8"));
    expect(v2.schemaVersion).toBe(2);
    expect(v2.value.decisions).toEqual([{ sequence: 1, ...decision }]);
    expect(v2.value.records).toMatchObject([
      { worldId: scope, status: "needs_inspection", revision: 1 },
    ]);
    expect(repository.viewState()).toBe("dirty");
    await expect(new MaintenanceRepository({ rootDirectory }).load()).resolves.toEqual(
      result.status === "committed" ? result.records : null,
    );
  });

  it("load and preview cannot clear dirty and native writes fail until fresh installation", async () => {
    const native = [{ ...original[0]!, worldId: scope }];
    const { repository, path, bytes } = await fixture(native);
    await repository.load();
    repository.invalidateView();
    await repository.readLegacyReview();
    await repository.load();
    expect(repository.viewState()).toBe("dirty");
    await expect(
      repository.save([{ ...native[0]!, status: "restored" }], () => true),
    ).resolves.toBe(false);
    expect(await readFile(path)).toEqual(bytes);
    await repository.refreshView(
      () => undefined,
      () => undefined,
    );
    await expect(
      repository.save([{ ...native[0]!, status: "restored" }], () => true),
    ).resolves.toBe(true);
  });

  it("rejects a lone V2 backup rather than falling back to unactivated V1", async () => {
    const { rootDirectory, repository } = await fixture();
    await writeFile(join(rootDirectory, "crop-maintenance-v2.json.backup"), "{}");
    await expect(repository.load()).rejects.toMatchObject({
      code: "MAINTENANCE_ACTIVATION_INCOMPLETE",
    });
    expect(repository.viewState()).not.toBe("ready");
  });

  it.each([0, 3])(
    "rejects V2 schema version %i without recovering or rewriting its backup",
    async (schemaVersion) => {
      const { rootDirectory, repository } = await fixture();
      await decide(repository);
      const path = join(rootDirectory, "crop-maintenance-v2.json");
      const valid = await readFile(path, "utf8");
      const invalid = JSON.stringify({ ...JSON.parse(valid), schemaVersion });
      await writeFile(`${path}.backup`, valid);
      await writeFile(path, invalid);
      await expect(new MaintenanceRepository({ rootDirectory }).load()).rejects.toMatchObject({
        code: "MAINTENANCE_ACTIVATION_INCOMPLETE",
      });
      expect(await readFile(path, "utf8")).toBe(invalid);
      expect(await readFile(`${path}.backup`, "utf8")).toBe(valid);
    },
  );

  it.each([
    "crop-maintenance-v1.snapshot",
    "crop-maintenance-v2.activation.json",
    "crop-maintenance-v2.json",
    "crop-maintenance.json",
  ])("missing %s after activation cannot fall back to V1 or empty", async (filename) => {
    const { rootDirectory, repository } = await fixture();
    await decide(repository);
    await rm(join(rootDirectory, filename));
    await expect(new MaintenanceRepository({ rootDirectory }).load()).rejects.toMatchObject({
      code: "MAINTENANCE_ACTIVATION_INCOMPLETE",
    });
  });

  it("a rolled-back old writer changing V1 is rejected without absorbing its new source", async () => {
    const { rootDirectory, repository, path } = await fixture();
    await decide(repository);
    const snapshotBefore = await readFile(join(rootDirectory, "crop-maintenance-v1.snapshot"));
    const v2Before = await readFile(join(rootDirectory, "crop-maintenance-v2.json"));
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        revision: 8,
        updatedAt: at,
        value: [{ ...original[0]!, status: "restored" }],
      }),
    );
    await expect(new MaintenanceRepository({ rootDirectory }).load()).rejects.toMatchObject({
      code: "MAINTENANCE_SOURCE_CHANGED",
    });
    expect(await readFile(join(rootDirectory, "crop-maintenance-v1.snapshot"))).toEqual(
      snapshotBefore,
    );
    expect(await readFile(join(rootDirectory, "crop-maintenance-v2.json"))).toEqual(v2Before);
  });

  it("native saves after activation retain history and write only V2 records", async () => {
    const { rootDirectory, repository, path, bytes } = await fixture();
    await decide(repository, "associate_current");
    let records: MaintenanceRecord[] = [];
    await repository.refreshView(
      () => undefined,
      (fresh) => {
        records = fresh;
      },
    );
    const ledgerBefore = JSON.parse(
      await readFile(join(rootDirectory, "crop-maintenance-v2.json"), "utf8"),
    );
    expect(
      await repository.save(
        [{ ...records[0]!, status: "restored", revision: 2, updatedAt: at }],
        () => true,
      ),
    ).toBe(true);
    const ledgerAfter = JSON.parse(
      await readFile(join(rootDirectory, "crop-maintenance-v2.json"), "utf8"),
    );
    expect(ledgerAfter.revision).toBe(1);
    expect(ledgerAfter.value.decisions).toEqual(ledgerBefore.value.decisions);
    expect(ledgerAfter.value.source).toEqual(ledgerBefore.value.source);
    expect(ledgerAfter.value.records[0].status).toBe("restored");
    expect(await readFile(path)).toEqual(bytes);
  });

  it("preview does not steal the native load cursor, even after another native writer advanced V1", async () => {
    const native = [{ ...original[0]!, worldId: scope }];
    const { rootDirectory, repository } = await fixture(native);
    await repository.refreshView(
      () => undefined,
      () => undefined,
    );
    await repository.load();
    const other = new MaintenanceRepository({ rootDirectory });
    await other.refreshView(
      () => undefined,
      () => undefined,
    );
    expect(await other.save([{ ...native[0]!, revision: 3, status: "restored" }], () => true)).toBe(
      true,
    );
    await expect(repository.readLegacyReview()).resolves.toBeNull();
    expect(await repository.save(native, () => true)).toBe(false);
    expect((await other.load())[0]!.status).toBe("restored");
  });

  it("native load→preview→native save works without activation, while old load→commit→save cannot erase a decision", async () => {
    const { repository, path } = await fixture();
    await repository.refreshView(
      () => undefined,
      () => undefined,
    );
    const old = await repository.load();
    await repository.readLegacyReview();
    expect(await repository.save(old, () => true)).toBe(true);
    expect(JSON.parse(await readFile(path, "utf8")).revision).toBe(8);
    await decide(repository);
    expect(await repository.save(old, () => true)).toBe(false);
    await repository.refreshView(
      () => undefined,
      () => undefined,
    );
    expect(await repository.save(old, () => true)).toBe(false);
    expect((await repository.readLegacyReview())!.ledger!.decisions).toHaveLength(1);
  });

  it.each(["assert", "install", "epoch"])(
    "a final refresh %s failure leaves the view nonready",
    async (failure) => {
      const { repository } = await fixture();
      let checks = 0;
      await expect(
        repository.refreshView(
          () => {
            if (++checks === 2 && failure === "assert") throw new Error("stale refresh");
          },
          () => {
            if (failure === "install") throw new Error("cache installation failed");
            if (failure === "epoch") repository.invalidateView();
          },
        ),
      ).rejects.toThrow();
      expect(repository.viewState()).not.toBe("ready");
      await repository.load();
      await repository.readLegacyReview();
      expect(repository.viewState()).not.toBe("ready");
    },
  );

  it("released→reinstate committed facts cannot be used as a ready zero-responsibility cache", async () => {
    const { repository, rootDirectory } = await fixture();
    await decide(repository);
    let installed: MaintenanceRecord[] = [];
    await repository.refreshView(
      () => undefined,
      (records) => {
        installed = records;
      },
    );
    expect(installed).toEqual([]);
    expect(repository.viewState()).toBe("ready");
    await decide(repository, "reinstate_blocking");
    expect(repository.viewState()).toBe("dirty");
    expect(installed).toEqual([]);
    await repository.load();
    await repository.readLegacyReview();
    expect(repository.viewState()).toBe("dirty");
    const restarted = new MaintenanceRepository({ rootDirectory });
    expect(restarted.viewState()).not.toBe("ready");
    await restarted.refreshView(
      () => undefined,
      (records) => {
        installed = records;
      },
    );
    expect(installed).toEqual(original);
    expect(restarted.viewState()).toBe("ready");
  });

  it.each([
    "snapshot-open",
    "snapshot-write",
    "snapshot-flush",
    "snapshot-close",
    "snapshot-readback",
    "marker-publish",
    "v2-publish",
    "v2-readback",
  ])("retains safe evidence and does not auto-retry after %s failure", async (stage) => {
    const { rootDirectory, path, bytes } = await fixture();
    let injected = false;
    const fault = () => {
      injected = true;
      throw new Error(`fixture ${stage}`);
    };
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      open: async (candidate, flags) => {
        const snapshot = candidate.includes(".crop-maintenance-v1.snapshot.");
        if (snapshot && stage === "snapshot-open") fault();
        const handle = await nodeAtomicJsonFileIo.open(candidate, flags);
        return {
          ...handle,
          writeBytes: async (contents) => {
            if (snapshot && stage === "snapshot-write") fault();
            await handle.writeBytes!(contents);
          },
          flush: async () => {
            if (snapshot && stage === "snapshot-flush") fault();
            await handle.flush();
          },
          close: async () => {
            await handle.close();
            if (snapshot && stage === "snapshot-close") fault();
          },
        };
      },
      openRead: async (candidate) => {
        if (
          (stage === "snapshot-readback" && candidate.endsWith("crop-maintenance-v1.snapshot")) ||
          (stage === "v2-readback" && candidate.endsWith("crop-maintenance-v2.json"))
        )
          fault();
        return nodeAtomicJsonFileIo.openRead(candidate);
      },
      link: async (source, destination) => {
        if (
          (stage === "marker-publish" &&
            destination.endsWith("crop-maintenance-v2.activation.json")) ||
          (stage === "v2-publish" && destination.endsWith("crop-maintenance-v2.json"))
        )
          fault();
        await nodeAtomicJsonFileIo.link!(source, destination);
      },
    };
    const repository = new MaintenanceRepository({ rootDirectory, fileIo: io });
    const result = await decide(repository).catch(() => ({ status: "prepublication_error" }));
    expect(injected).toBe(true);
    expect(await readFile(path)).toEqual(bytes);
    expect(repository.viewState()).not.toBe("ready");
    const restarted = new MaintenanceRepository({ rootDirectory });
    if (["snapshot-open", "snapshot-write", "snapshot-flush", "snapshot-close"].includes(stage)) {
      expect(result.status).toBe("prepublication_error");
      expect(await restarted.load()).toEqual(original);
      expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
    } else {
      expect(result.status).toBe("indeterminate");
      if (stage === "v2-readback") expect(await restarted.load()).toEqual([]);
      else
        await expect(restarted.load()).rejects.toMatchObject({
          code: "MAINTENANCE_ACTIVATION_INCOMPLETE",
        });
    }
  });

  it("link completed then error is indeterminate, and restart may only load the saved fact", async () => {
    const { rootDirectory } = await fixture();
    const repository = new MaintenanceRepository({
      rootDirectory,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        link: async (source, destination) => {
          await nodeAtomicJsonFileIo.link!(source, destination);
          if (destination.endsWith("crop-maintenance-v2.json"))
            throw new Error("fixture uncertain link acknowledgement");
        },
      },
    });
    await expect(decide(repository)).resolves.toEqual({
      status: "indeterminate",
      reason: "MAINTENANCE_STORAGE_UNAVAILABLE",
    });
    expect(repository.viewState()).not.toBe("ready");
    const restarted = new MaintenanceRepository({ rootDirectory });
    expect(await restarted.load()).toEqual([]);
    expect(restarted.viewState()).not.toBe("ready");
    expect((await restarted.readLegacyReview())!.ledger!.decisions).toHaveLength(1);
  });

  it("late authority loss after V2 publication reports proven persistence, without making the cache ready", async () => {
    const { rootDirectory } = await fixture();
    let current = true;
    const repository = new MaintenanceRepository({
      rootDirectory,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        link: async (source, destination) => {
          await nodeAtomicJsonFileIo.link!(source, destination);
          if (destination.endsWith("crop-maintenance-v2.json")) current = false;
        },
      },
    });
    await expect(
      decide(repository, "release_legacy", () => {
        if (!current) throw new Error("fixture session stale");
      }),
    ).resolves.toMatchObject({ status: "committed", records: [] });
    expect(repository.viewState()).toBe("dirty");
    expect((await repository.readLegacyReview())!.ledger!.decisions).toHaveLength(1);
  });

  it.each(["snapshot", "marker", "v2"])(
    "authority loss at %s flush prevents that publication and all later writes",
    async (step) => {
      const { rootDirectory, path, bytes } = await fixture();
      let current = true;
      const target =
        step === "snapshot"
          ? ".crop-maintenance-v1.snapshot."
          : step === "marker"
            ? ".crop-maintenance-v2.activation.json."
            : ".crop-maintenance-v2.json.";
      const repository = new MaintenanceRepository({
        rootDirectory,
        fileIo: {
          ...nodeAtomicJsonFileIo,
          open: async (candidate, flags) => {
            const handle = await nodeAtomicJsonFileIo.open(candidate, flags);
            return {
              ...handle,
              flush: async () => {
                await handle.flush();
                if (candidate.includes(target)) current = false;
              },
            };
          },
        },
      });
      const result = await decide(repository, "release_legacy", () => {
        if (!current) throw new Error("fixture expired during flush");
      }).catch(() => ({ status: "prepublication_error" }));
      const files = await readdir(rootDirectory);
      expect(current).toBe(false);
      expect(result.status).toBe(step === "snapshot" ? "prepublication_error" : "indeterminate");
      expect(
        files.includes(
          step === "snapshot"
            ? "crop-maintenance-v1.snapshot"
            : step === "marker"
              ? "crop-maintenance-v2.activation.json"
              : "crop-maintenance-v2.json",
        ),
      ).toBe(false);
      expect(files.some((filename) => filename.endsWith(".tmp"))).toBe(false);
      expect(await readFile(path)).toEqual(bytes);
      expect(repository.viewState()).not.toBe("ready");
    },
  );

  it("reinstate readback failure leaves the old released cache dirty and restart reads the restored blocking fact", async () => {
    const { rootDirectory, repository: initial } = await fixture();
    await decide(initial);
    let failRead = false;
    let injected = false;
    const repository = new MaintenanceRepository({
      rootDirectory,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        rename: async (source, destination) => {
          await nodeAtomicJsonFileIo.rename(source, destination);
          if (destination.endsWith("crop-maintenance-v2.json")) failRead = true;
        },
        openRead: async (candidate) => {
          if (failRead && candidate.endsWith("crop-maintenance-v2.json")) {
            injected = true;
            throw new Error("fixture reinstate readback unknown");
          }
          return nodeAtomicJsonFileIo.openRead(candidate);
        },
      },
    });
    let installed: MaintenanceRecord[] = [];
    await repository.refreshView(
      () => undefined,
      (records) => {
        installed = records;
      },
    );
    expect(installed).toEqual([]);
    await expect(decide(repository, "reinstate_blocking")).resolves.toEqual({
      status: "indeterminate",
      reason: "MAINTENANCE_STORAGE_UNAVAILABLE",
    });
    expect(injected).toBe(true);
    expect(installed).toEqual([]);
    expect(repository.viewState()).not.toBe("ready");
    expect(await repository.save([], () => true)).toBe(false);
    const restarted = new MaintenanceRepository({ rootDirectory });
    await restarted.refreshView(
      () => undefined,
      (records) => {
        installed = records;
      },
    );
    expect(installed).toEqual(original);
    expect(
      (await restarted.readLegacyReview())!.ledger!.decisions.map((event) => event.kind),
    ).toEqual(["release_legacy", "reinstate_blocking"]);
  });

  it("native V2 final guard refuses changed authority without modifying the ledger or source", async () => {
    const { rootDirectory, repository: initial, bytes, path } = await fixture();
    await decide(initial, "associate_current");
    const v2 = join(rootDirectory, "crop-maintenance-v2.json");
    const before = await readFile(v2);
    let current = true;
    const repository = new MaintenanceRepository({
      rootDirectory,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        open: async (candidate, flags) => {
          const handle = await nodeAtomicJsonFileIo.open(candidate, flags);
          return {
            ...handle,
            flush: async () => {
              await handle.flush();
              if (candidate.includes(".crop-maintenance-v2.json.")) current = false;
            },
          };
        },
      },
    });
    let records: MaintenanceRecord[] = [];
    await repository.refreshView(
      () => undefined,
      (fresh) => {
        records = fresh;
      },
    );
    expect(
      await repository.save([{ ...records[0]!, status: "restored", revision: 2 }], () => current),
    ).toBe(false);
    expect(await readFile(v2)).toEqual(before);
    expect(await readFile(path)).toEqual(bytes);
  });

  it.each([
    "crop-maintenance-v1.snapshot",
    "crop-maintenance-v2.activation.json",
    "crop-maintenance-v2.json",
  ])("refuses a reparse replacement at %s without touching its destination", async (filename) => {
    const { rootDirectory, repository } = await fixture();
    await decide(repository);
    const outside = await mkdtemp(join(tmpdir(), "whitelily-legacy-outside-"));
    roots.push(outside);
    const evidence = join(outside, "kept.txt");
    await writeFile(evidence, "unrelated fixture evidence");
    const target = join(rootDirectory, filename);
    await rm(target);
    await symlink(outside, target, "junction");
    await expect(new MaintenanceRepository({ rootDirectory }).load()).rejects.toMatchObject({
      code: "MAINTENANCE_ACTIVATION_INCOMPLETE",
    });
    expect(await readFile(evidence, "utf8")).toBe("unrelated fixture evidence");
  });

  it("empty valid V1 and an already restored legacy source need no activation", async () => {
    for (const records of [[], [{ ...original[0]!, status: "restored" as const }]]) {
      const { repository, rootDirectory } = await fixture(records);
      await expect(repository.readLegacyReview()).resolves.toBeNull();
      await repository.refreshView(
        () => undefined,
        () => undefined,
      );
      expect(repository.viewState()).toBe("ready");
      expect(await readdir(rootDirectory)).toEqual(["crop-maintenance.json"]);
    }
  });

  it("bounds the active V2 at exactly16MiB and never recovers an oversized primary", async () => {
    const { rootDirectory, repository } = await fixture();
    await decide(repository);
    const path = join(rootDirectory, "crop-maintenance-v2.json");
    const bytes = await readFile(path);
    const limit = 16 * 1024 * 1024;
    const exact = Buffer.concat([bytes, Buffer.alloc(limit - bytes.length, 0x20)]);
    await writeFile(path, exact);
    await expect(new MaintenanceRepository({ rootDirectory }).load()).resolves.toEqual([]);
    await writeFile(`${path}.backup`, bytes);
    await writeFile(path, Buffer.concat([exact, Buffer.from(" ")]));
    await expect(new MaintenanceRepository({ rootDirectory }).load()).rejects.toMatchObject({
      code: "MAINTENANCE_ACTIVATION_INCOMPLETE",
    });
    expect((await readFile(path)).byteLength).toBe(limit + 1);
    expect(await readFile(`${path}.backup`)).toEqual(bytes);
  });

  it("native save cannot edit or remove a derived unknown row", async () => {
    const rows = [original[0]!, { ...original[0]!, id: "old-row-2", plot: { x: 1, y: 64, z: 0 } }];
    const { rootDirectory, repository } = await fixture(rows);
    await decide(repository, "associate_current");
    let current: MaintenanceRecord[] = [];
    await repository.refreshView(
      () => undefined,
      (fresh) => {
        current = fresh;
      },
    );
    const path = join(rootDirectory, "crop-maintenance-v2.json");
    const before = await readFile(path);
    expect(
      await repository.save(
        current.filter((row) => row.worldId === scope),
        () => true,
      ),
    ).toBe(false);
    expect(
      await repository.save(
        current.map((row) => (row.worldId === scope ? row : { ...row, status: "restored" })),
        () => true,
      ),
    ).toBe(false);
    expect(await readFile(path)).toEqual(before);
  });

  it("native save cannot discard a native obligation added after activation", async () => {
    const { rootDirectory, repository } = await fixture();
    await decide(repository);
    await repository.refreshView(
      () => undefined,
      () => undefined,
    );
    const added = {
      ...original[0]!,
      id: "new-native",
      worldId: scope,
      status: "needs_replant" as const,
    };
    expect(await repository.save([added], () => true)).toBe(true);
    expect(await repository.save([], () => true)).toBe(false);
    expect(await new MaintenanceRepository({ rootDirectory }).load()).toEqual([added]);
  });

  it("a stale review version cannot truncate or append over a newer decision history", async () => {
    const { rootDirectory, repository } = await fixture();
    await decide(repository);
    const old = (await repository.readLegacyReview())!;
    await decide(repository, "reinstate_blocking");
    await expect(
      repository.commitLegacyDecision(
        old.version,
        {
          sourceKey: legacySourceKey(old.source.sha256, 0),
          kind: "reinstate_blocking",
          currentScope: scope,
          ownerRevision: 3,
          at,
        },
        () => undefined,
      ),
    ).resolves.toEqual({ status: "conflict" });
    const persisted = await new MaintenanceRepository({ rootDirectory }).readLegacyReview();
    expect(persisted!.ledger!.decisions.map((event) => event.kind)).toEqual([
      "release_legacy",
      "reinstate_blocking",
    ]);
  });

  it.runIf(process.platform === "win32")(
    "serializes case-aliased repositories across activation and preview",
    async () => {
      const { rootDirectory } = await fixture();
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered!: () => void;
      const atOpen = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const repository = new MaintenanceRepository({
        rootDirectory,
        fileIo: {
          ...nodeAtomicJsonFileIo,
          open: async (candidate, flags) => {
            if (candidate.includes(".crop-maintenance-v1.snapshot.")) {
              entered();
              await held;
            }
            return nodeAtomicJsonFileIo.open(candidate, flags);
          },
        },
      });
      const committing = decide(repository);
      await atOpen;
      const alias = new MaintenanceRepository({ rootDirectory: rootDirectory.toUpperCase() });
      let settled = false;
      const reading = alias.readLegacyReview().finally(() => {
        settled = true;
      });
      await delay(30);
      expect(settled).toBe(false);
      release();
      expect((await committing).status).toBe("committed");
      expect((await reading)!.ledger!.decisions).toHaveLength(1);
    },
  );
});
