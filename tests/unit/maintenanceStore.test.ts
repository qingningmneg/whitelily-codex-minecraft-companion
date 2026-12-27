import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MaintenanceStore,
  MAINTENANCE_FILENAME,
  type MaintenanceRecord,
} from "../../src/resources/maintenanceStore.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";

const roots: string[] = [];
async function fixture() {
  const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-maintenance-"));
  roots.push(rootDirectory);
  return rootDirectory;
}
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});
const record: MaintenanceRecord = {
  id: "intent-1",
  worldId: "fixture-world",
  plot: { x: 20, y: 64, z: 0 },
  sourceGoalId: "goal-1",
  status: "prepared",
  revision: 1,
  updatedAt: "2026-10-15T00:00:00.000Z",
};

describe("atomic crop maintenance records", () => {
  it("starts empty and retains only high-level records across a new store instance", async () => {
    const rootDirectory = await fixture();
    const store = new MaintenanceStore({ rootDirectory });
    expect(await store.load()).toEqual([]);
    expect(await store.save([record], () => true)).toBe(true);
    const restored = await new MaintenanceStore({ rootDirectory }).load();
    expect(restored).toEqual([record]);
    expect(Object.keys(restored[0]!)).toEqual([
      "id",
      "worldId",
      "plot",
      "sourceGoalId",
      "status",
      "revision",
      "updatedAt",
    ]);
    restored[0]!.plot.x = 100;
    expect(await store.load()).toEqual([record]);
  });
  it("rejects stale CAS without silently overwriting another coordinator's evidence", async () => {
    const rootDirectory = await fixture();
    const a = new MaintenanceStore({ rootDirectory });
    const b = new MaintenanceStore({ rootDirectory });
    await a.load();
    await b.load();
    expect(await a.save([record], () => true)).toBe(true);
    expect(await b.save([{ ...record, id: "stale", status: "restored" }], () => true)).toBe(false);
    expect(await b.load()).toEqual([record]);
  });
  it("rechecks authority at the final commit boundary and preserves prior bytes", async () => {
    const rootDirectory = await fixture();
    const initial = new MaintenanceStore({ rootDirectory });
    await initial.load();
    await initial.save([record], () => true);
    const path = join(rootDirectory, MAINTENANCE_FILENAME);
    const before = await readFile(path);
    let live = true;
    const gated = new MaintenanceStore({
      rootDirectory,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        open: async (path, flags) => {
          const handle = await nodeAtomicJsonFileIo.open(path, flags);
          return {
            ...handle,
            flush: async () => {
              await handle.flush();
              live = false;
            },
          };
        },
      },
    });
    await gated.load();
    expect(
      await gated.save([{ ...record, status: "needs_replant", revision: 2 }], () => live),
    ).toBe(false);
    expect(await readFile(path)).toEqual(before);
    expect(await initial.load()).toEqual([record]);
  });
  it("fails closed on write errors while keeping the previous durable prepared intent", async () => {
    const rootDirectory = await fixture();
    const initial = new MaintenanceStore({ rootDirectory });
    await initial.load();
    await initial.save([record], () => true);
    const failing = new MaintenanceStore({
      rootDirectory,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        open: async () => {
          throw new Error("fixture write denied");
        },
      },
    });
    await failing.load();
    await expect(
      failing.save([{ ...record, status: "needs_inspection", revision: 2 }], () => true),
    ).rejects.toThrow("fixture write denied");
    expect(await initial.load()).toEqual([record]);
  });
  it("rejects duplicate plots, duplicate ids, malformed records and over256 in one world", async () => {
    const store = new MaintenanceStore({ rootDirectory: await fixture() });
    await store.load();
    for (const records of [
      [record, { ...record, id: "other" }],
      [record, { ...record, plot: { x: 21, y: 64, z: 0 } }],
      [{ ...record, plot: { x: NaN, y: 64, z: 0 } }],
      [{ ...record, action: { kind: "harvest_crop" } }],
      Array.from({ length: 257 }, (_, i) => ({
        ...record,
        id: `id-${i}`,
        plot: { x: i, y: 64, z: 0 },
      })),
    ])
      await expect(store.save(records as MaintenanceRecord[], () => true)).rejects.toThrow();
    expect(await store.load()).toEqual([]);
  });
  it("allows different worlds their own256 records without discarding obligations", async () => {
    const store = new MaintenanceStore({ rootDirectory: await fixture() });
    await store.load();
    const rows = ["world-a", "world-b"].flatMap((worldId) =>
      Array.from({ length: 256 }, (_, i) => ({
        ...record,
        worldId,
        id: `${worldId}-${i}`,
        plot: { x: i, y: 64, z: 0 },
      })),
    );
    expect(await store.save(rows, () => true)).toBe(true);
    expect(await store.load()).toHaveLength(512);
  });
  it("does not treat a truncated maintenance document as an empty world", async () => {
    const rootDirectory = await fixture();
    const store = new MaintenanceStore({ rootDirectory });
    await store.load();
    await store.save([record], () => true);
    await writeFile(join(rootDirectory, MAINTENANCE_FILENAME), '{"schemaVersion":1');
    await expect(new MaintenanceStore({ rootDirectory }).load()).rejects.toThrow();
  });
});
