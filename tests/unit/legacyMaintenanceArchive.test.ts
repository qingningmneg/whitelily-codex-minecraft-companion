import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LegacyMaintenanceArchive } from "../../src/resources/legacyMaintenanceArchive.js";
import { MAX_MAINTENANCE_BYTES } from "../../src/resources/legacyMaintenanceLedger.js";
import type { MaintenanceRecord } from "../../src/resources/maintenanceStore.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";

const roots: string[] = [];
const at = "2026-10-19T00:00:00.000Z";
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
async function fixture() {
  const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-legacy-archive-"));
  roots.push(rootDirectory);
  const path = join(rootDirectory, "crop-maintenance.json");
  const bytes = Buffer.from(
    `{\r\n "schemaVersion":1,"revision":7,"updatedAt":"${at}", "value": ${JSON.stringify(original)}\r\n}\r\n `,
  );
  await writeFile(path, bytes);
  return {
    rootDirectory,
    path,
    bytes,
    archive: new LegacyMaintenanceArchive({ rootDirectory, clock: () => new Date(at) }),
  };
}
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});

describe("immutable legacy maintenance archive", () => {
  it("reads the exact V1 envelope without creating snapshot marker or V2", async () => {
    const { rootDirectory, bytes, archive } = await fixture();
    const source = await archive.readSource();
    expect(source).toEqual({
      bytes: new Uint8Array(bytes),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      byteLength: bytes.length,
      revision: 7,
      records: original,
    });
    await expect(readdir(rootDirectory)).resolves.toEqual(["crop-maintenance.json"]);
    source.bytes[0] = 0;
    source.records[0]!.status = "restored";
    expect((await archive.readSource()).records).toEqual(original);
  });

  it("archives the original bytes and immutable activation identity without rewriting V1", async () => {
    const { rootDirectory, path, bytes, archive } = await fixture();
    const source = await archive.readSource();
    const activation = await archive.prepare(source, "1".repeat(32), () => undefined);
    expect(activation).toEqual({
      activationId: "1".repeat(32),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      byteLength: bytes.length,
    });
    expect(await readFile(path)).toEqual(bytes);
    expect(await readFile(join(rootDirectory, "crop-maintenance-v1.snapshot"))).toEqual(bytes);
    const marker = JSON.parse(
      await readFile(join(rootDirectory, "crop-maintenance-v2.activation.json"), "utf8"),
    );
    expect(marker).toEqual({ version: 1, ...activation, createdAt: at });
    await expect(archive.readEvidence()).rejects.toMatchObject({
      code: "MAINTENANCE_ACTIVATION_INCOMPLETE",
    });
  });

  it("refuses stale source bytes before any persistent archive step", async () => {
    const { rootDirectory, path, archive } = await fixture();
    const source = await archive.readSource();
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, revision: 8, updatedAt: at, value: original }),
    );
    await expect(archive.prepare(source, "1".repeat(32), () => undefined)).rejects.toMatchObject({
      code: "MAINTENANCE_SOURCE_CHANGED",
    });
    await expect(readdir(rootDirectory)).resolves.toEqual(["crop-maintenance.json"]);
  });

  it("cannot silently complete a previous snapshot-only interruption", async () => {
    const { rootDirectory, bytes, archive } = await fixture();
    await writeFile(join(rootDirectory, "crop-maintenance-v1.snapshot"), bytes);
    const source = await archive.readSource();
    await expect(archive.prepare(source, "2".repeat(32), () => undefined)).rejects.toMatchObject({
      code: "MAINTENANCE_ACTIVATION_INCOMPLETE",
    });
    await expect(readdir(rootDirectory)).resolves.toEqual([
      "crop-maintenance-v1.snapshot",
      "crop-maintenance.json",
    ]);
  });

  it("accepts an exact16MiB source and refuses16MiB plus one before reading its payload", async () => {
    const { rootDirectory, path, bytes, archive } = await fixture();
    const exact = Buffer.concat([bytes, Buffer.alloc(MAX_MAINTENANCE_BYTES - bytes.length, 0x20)]);
    await writeFile(path, exact);
    const source = await archive.readSource();
    expect(source.byteLength).toBe(16 * 1024 * 1024);
    expect(source.sha256).toBe(createHash("sha256").update(exact).digest("hex"));
    await writeFile(path, Buffer.concat([exact, Buffer.from(" ")]));
    let opened = 0;
    let payloadReads = 0;
    const bounded = new LegacyMaintenanceArchive({
      rootDirectory,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        openRead: async (candidate) => {
          opened++;
          const handle = await nodeAtomicJsonFileIo.openRead(candidate);
          return {
            ...handle,
            readBytes: async (limit) => {
              payloadReads++;
              return handle.readBytes!(limit);
            },
          };
        },
      },
    });
    await expect(bounded.readSource()).rejects.toMatchObject({
      code: "MAINTENANCE_STORAGE_UNAVAILABLE",
    });
    // One verified handle may be opened to stat; the bounded payload reader must not run.
    expect(opened).toBe(1);
    expect(payloadReads).toBe(0);
    await expect(readdir(rootDirectory)).resolves.toEqual(["crop-maintenance.json"]);
  });

  it.each(["bad-envelope", "bad-version", "invalid-utf8"])(
    "rejects %s without any archive writes",
    async (kind) => {
      const { rootDirectory, path, archive } = await fixture();
      const bytes =
        kind === "invalid-utf8"
          ? Buffer.from([0xff, 0x7b, 0x7d])
          : Buffer.from(
              kind === "bad-version"
                ? JSON.stringify({ schemaVersion: 2, revision: 7, updatedAt: at, value: original })
                : "{bad-json",
            );
      await writeFile(path, bytes);
      await expect(archive.readSource()).rejects.toMatchObject({
        code: "MAINTENANCE_STORAGE_UNAVAILABLE",
      });
      expect(await readFile(path)).toEqual(bytes);
      await expect(readdir(rootDirectory)).resolves.toEqual(["crop-maintenance.json"]);
    },
  );

  it("does not create archive files when authority was lost before prepare", async () => {
    const { rootDirectory, archive } = await fixture();
    const source = await archive.readSource();
    await expect(
      archive.prepare(source, "1".repeat(32), () => {
        throw new Error("fixture authority stale");
      }),
    ).rejects.toThrow("fixture authority stale");
    await expect(readdir(rootDirectory)).resolves.toEqual(["crop-maintenance.json"]);
  });
});
