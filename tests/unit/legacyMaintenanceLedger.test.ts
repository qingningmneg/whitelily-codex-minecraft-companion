import { describe, expect, it } from "vitest";
import type { MaintenanceRecord } from "../../src/resources/maintenanceStore.js";
import * as domain from "../../src/resources/legacyMaintenanceLedger.js";
import {
  applyLegacyDecision,
  createLegacyLedger,
  effectiveMaintenanceRecords,
} from "../../src/resources/legacyMaintenanceLedger.js";

const scope = "save-v1:11111111-1111-8111-8111-111111111111:minecraft:overworld";
const source = { activationId: "1".repeat(32), sha256: "a".repeat(64), byteLength: 512 };
const ledgerDigest0 = "bb317541cad77f2725ee3d625ba35fe378a565c7451a7062ed40685487537fd5";
const ledgerDigest1 = "062f78edcd6922ba94952e6d49b10d782489f1ec6629fb77cd962f3ceb1fac83";
const at = "2026-10-19T00:00:00.000Z";
const original: MaintenanceRecord[] = [
  {
    id: "legacy-obligation-0",
    worldId: "legacy-world-a",
    plot: { x: 0, y: 64, z: 0 },
    sourceGoalId: "old-goal-0",
    status: "needs_replant",
    revision: 3,
    updatedAt: "2026-10-18T00:00:00.000Z",
  },
];
const decision = (kind: "associate_current" | "release_legacy" | "reinstate_blocking") => ({
  sourceKey: ledgerDigest0,
  kind,
  currentScope: scope,
  ownerRevision: 7,
  at,
});
function nativeRecord(index: number, worldId = scope): MaintenanceRecord {
  return {
    ...original[0]!,
    id: `native-${worldId}-${index}`,
    worldId,
    plot: { x: index, y: 64, z: 0 },
    status: "restored",
  };
}

describe("explicit legacy maintenance responsibility", () => {
  it("preserves the original obligation and associates only a needs-inspection projection", () => {
    const before = structuredClone(original);
    const ledger = createLegacyLedger(source, original);
    const associated = applyLegacyDecision(ledger, original, decision("associate_current"));
    expect(original).toEqual(before);
    expect(ledger.decisions).toEqual([]);
    expect(ledger.records).toEqual([]);
    expect(associated.records).toEqual([
      {
        id: `legacy_${ledgerDigest0}`,
        worldId: scope,
        plot: { x: 0, y: 64, z: 0 },
        sourceGoalId: "old-goal-0",
        status: "needs_inspection",
        revision: 1,
        updatedAt: at,
      },
    ]);
    expect(associated.decisions).toEqual([{ sequence: 1, ...decision("associate_current") }]);
    expect(effectiveMaintenanceRecords(associated, original)).toEqual(associated.records);
  });

  it("releases an obligation without marking the old plot restored or creating an action", () => {
    const released = applyLegacyDecision(
      createLegacyLedger(source, original),
      original,
      decision("release_legacy"),
    );
    expect(original[0]?.status).toBe("needs_replant");
    expect(released.records).toEqual([]);
    expect(released.decisions).toEqual([{ sequence: 1, ...decision("release_legacy") }]);
    expect(effectiveMaintenanceRecords(released, original)).toEqual([]);
    expect(Object.keys(released).sort()).toEqual(["decisions", "records", "source"]);
  });

  it("reinstates blocking by appending history rather than erasing the prior release", () => {
    const released = applyLegacyDecision(
      createLegacyLedger(source, original),
      original,
      decision("release_legacy"),
    );
    const reinstated = applyLegacyDecision(released, original, decision("reinstate_blocking"));
    expect(released.decisions).toHaveLength(1);
    expect(reinstated.decisions).toEqual([
      { sequence: 1, ...decision("release_legacy") },
      { sequence: 2, ...decision("reinstate_blocking") },
    ]);
    expect(effectiveMaintenanceRecords(reinstated, original)).toEqual(original);
  });

  it("copies native records without turning already-restored legacy history into unknown debt", () => {
    const native = nativeRecord(5);
    const rows: MaintenanceRecord[] = [
      ...original,
      native,
      { ...original[0]!, id: "old-restored", plot: { x: 2, y: 64, z: 0 }, status: "restored" },
    ];
    const ledger = createLegacyLedger(source, rows);
    expect(ledger.records).toEqual([native]);
    expect(effectiveMaintenanceRecords(ledger, rows)).toEqual([native, original[0]]);
    ledger.records[0]!.plot.x = 50;
    expect(native.plot.x).toBe(5);
  });

  it("releasing one of two old rows leaves the other original obligation unresolved", () => {
    const second: MaintenanceRecord = {
      ...original[0]!,
      id: "legacy-obligation-1",
      plot: { x: 1, y: 64, z: 0 },
    };
    const rows = [...original, second];
    const released = applyLegacyDecision(
      createLegacyLedger(source, rows),
      rows,
      decision("release_legacy"),
    );
    const view = effectiveMaintenanceRecords(released, rows);
    expect(view).toEqual([second]);
    view[0]!.plot.x = 100;
    expect(second.plot.x).toBe(1);
    expect(effectiveMaintenanceRecords(released, rows)).toEqual([second]);
  });

  it("matches literal source-key vectors without depending on mutable record fields", () => {
    expect(domain.legacySourceKey?.(source.sha256, 0)).toBe(ledgerDigest0);
    expect(domain.legacySourceKey?.(source.sha256, 1)).toBe(ledgerDigest1);
  });

  it.each(["associate_current", "release_legacy", "reinstate_blocking"] as const)(
    "never %s an already-associated responsibility",
    (kind) => {
      const associated = applyLegacyDecision(
        createLegacyLedger(source, original),
        original,
        decision("associate_current"),
      );
      expect(() => applyLegacyDecision(associated, original, decision(kind))).toThrow(
        "LEGACY_REVIEW_CONFLICT",
      );
      expect(associated.records[0]?.status).toBe("needs_inspection");
      expect(associated.decisions).toHaveLength(1);
    },
  );

  it("rejects duplicate release and reinstatement without a prior release", () => {
    const ledger = createLegacyLedger(source, original);
    expect(() => applyLegacyDecision(ledger, original, decision("reinstate_blocking"))).toThrow(
      "LEGACY_REVIEW_CONFLICT",
    );
    const released = applyLegacyDecision(ledger, original, decision("release_legacy"));
    expect(() => applyLegacyDecision(released, original, decision("release_legacy"))).toThrow(
      "LEGACY_REVIEW_CONFLICT",
    );
  });

  it.each(["restored legacy", "already attributed"])("does not decide %s rows", (kind) => {
    const rows: MaintenanceRecord[] = [
      {
        ...original[0]!,
        ...(kind === "restored legacy" ? { status: "restored" as const } : { worldId: scope }),
      },
    ];
    expect(() =>
      applyLegacyDecision(createLegacyLedger(source, rows), rows, decision("release_legacy")),
    ).toThrow("LEGACY_REVIEW_INVALID");
  });

  it.each([
    "save-v1:not-a-uuid:minecraft:overworld",
    "save-v1:11111111-1111-4111-8111-111111111111:minecraft:overworld",
    `${scope} `,
    "untrusted-world",
  ])("rejects an unvalidated current scope %s", (currentScope) => {
    expect(() =>
      applyLegacyDecision(createLegacyLedger(source, original), original, {
        ...decision("associate_current"),
        currentScope,
      }),
    ).toThrow("LEGACY_REVIEW_INVALID");
  });

  it.each([
    { ownerRevision: -1 },
    { ownerRevision: NaN },
    { at: "yesterday" },
    { kind: "mark_restored" },
    { status: "restored" },
    { permission: "allowed" },
    { sourceKey: "f".repeat(64) },
  ])("rejects malformed or unauthorized decision fields %#", (patch) => {
    const input = { ...decision("release_legacy"), ...patch } as Parameters<
      typeof applyLegacyDecision
    >[2];
    expect(() =>
      applyLegacyDecision(createLegacyLedger(source, original), original, input),
    ).toThrow("LEGACY_REVIEW_INVALID");
  });

  it.each([
    { activationId: "short" },
    { sha256: "A".repeat(64) },
    { byteLength: 0 },
    { byteLength: 16 * 1024 * 1024 + 1 },
    { action: { kind: "plant_crop" } },
  ])("rejects malformed source metadata %#", (patch) => {
    expect(() => createLegacyLedger({ ...source, ...patch }, original)).toThrow(
      "LEGACY_REVIEW_INVALID",
    );
  });

  it("treats a spoofed saved-scope prefix as legacy rather than silently discarding it", () => {
    const rows = [{ ...original[0]!, worldId: "save-v1:not-a-profile:minecraft:overworld" }];
    expect(effectiveMaintenanceRecords(createLegacyLedger(source, rows), rows)).toEqual(rows);
  });

  it("refuses to merge two legacy origins into one current plot", () => {
    const rows = [...original, { ...original[0]!, id: "other-origin", worldId: "legacy-world-b" }];
    const first = applyLegacyDecision(
      createLegacyLedger(source, rows),
      rows,
      decision("associate_current"),
    );
    expect(() =>
      applyLegacyDecision(first, rows, {
        ...decision("associate_current"),
        sourceKey: ledgerDigest1,
      }),
    ).toThrow("LEGACY_REVIEW_CONFLICT");
    expect(first.decisions).toHaveLength(1);
  });

  it("refuses association on a plot already recorded by native maintenance", () => {
    const rows = [...original, nativeRecord(0)];
    expect(() =>
      applyLegacyDecision(createLegacyLedger(source, rows), rows, decision("associate_current")),
    ).toThrow("LEGACY_REVIEW_CONFLICT");
  });

  it("keeps per-scope 256 capacity rather than admitting the 257th association", () => {
    const rows = [...original, ...Array.from({ length: 256 }, (_, i) => nativeRecord(i + 1))];
    const ledger = createLegacyLedger(source, rows);
    expect(ledger.records).toHaveLength(256);
    expect(() => applyLegacyDecision(ledger, rows, decision("associate_current"))).toThrow(
      "LEGACY_REVIEW_CAPACITY",
    );
  });

  it("allows each distinct authenticated scope its own 256 native records", () => {
    const otherScope = "save-v1:22222222-2222-8222-8222-222222222222:minecraft:overworld";
    const rows = [scope, otherScope].flatMap((world) =>
      Array.from({ length: 256 }, (_, i) => nativeRecord(i, world)),
    );
    expect(createLegacyLedger(source, rows).records).toEqual(rows);
  });

  it("allows event4096 but rejects event4097 without truncating the history", () => {
    const ledger = createLegacyLedger(source, original);
    ledger.decisions = Array.from({ length: 4095 }, (_, index) => ({
      sequence: index + 1,
      ...decision(index % 2 === 0 ? "release_legacy" : "reinstate_blocking"),
    }));
    const full = applyLegacyDecision(ledger, original, decision("reinstate_blocking"));
    expect(full.decisions).toHaveLength(4096);
    expect(effectiveMaintenanceRecords(full, original)).toEqual(original);
    expect(() => applyLegacyDecision(full, original, decision("release_legacy"))).toThrow(
      "LEGACY_REVIEW_CAPACITY",
    );
    expect(ledger.decisions).toHaveLength(4095);
    expect(full.decisions).toHaveLength(4096);
  });

  it("rejects out-of-order and impossible stored decision histories instead of treating them as releases", () => {
    const ledger = createLegacyLedger(source, original);
    for (const events of [
      [{ sequence: 2, ...decision("release_legacy") }],
      [{ sequence: 1, ...decision("reinstate_blocking") }],
      [{ sequence: 1, ...decision("associate_current") }],
    ]) {
      expect(() => effectiveMaintenanceRecords({ ...ledger, decisions: events }, original)).toThrow(
        "LEGACY_REVIEW_INVALID",
      );
    }
  });

  it("does not let a stored projection change the associated world or plot", () => {
    const associated = applyLegacyDecision(
      createLegacyLedger(source, original),
      original,
      decision("associate_current"),
    );
    for (const patch of [{ worldId: "legacy-world-a" }, { plot: { x: 100, y: 64, z: 0 } }]) {
      const changed = structuredClone(associated);
      Object.assign(changed.records[0]!, patch);
      expect(() => effectiveMaintenanceRecords(changed, original)).toThrow("LEGACY_REVIEW_INVALID");
    }
  });

  it("retains a valid linked plot after genuine native maintenance increments its revision and changes its goal", () => {
    const associated = applyLegacyDecision(
      createLegacyLedger(source, original),
      original,
      decision("associate_current"),
    );
    const nativeProgress = structuredClone(associated);
    Object.assign(nativeProgress.records[0]!, {
      status: "prepared",
      revision: 3,
      sourceGoalId: "next-harvest",
      updatedAt: "2026-10-19T00:00:01.000Z",
    });
    expect(effectiveMaintenanceRecords(nativeProgress, original)).toEqual(nativeProgress.records);
    expect(original[0]?.sourceGoalId).toBe("old-goal-0");
  });

  it("rejects duplicate identities or plots in the frozen original rather than losing an obligation", () => {
    for (const rows of [
      [...original, { ...original[0]!, id: "duplicate-plot" }],
      [...original, { ...original[0]!, plot: { x: 2, y: 64, z: 0 } }],
    ])
      expect(() => createLegacyLedger(source, rows)).toThrow("LEGACY_REVIEW_INVALID");
  });

  it("cannot silently drop or move a native responsibility copied at activation", () => {
    const rows = [nativeRecord(5)];
    const ledger = createLegacyLedger(source, rows);
    expect(() => effectiveMaintenanceRecords({ ...ledger, records: [] }, rows)).toThrow(
      "LEGACY_REVIEW_INVALID",
    );
    expect(() =>
      effectiveMaintenanceRecords(
        {
          ...ledger,
          records: [
            {
              ...rows[0]!,
              worldId: "save-v1:22222222-2222-8222-8222-222222222222:minecraft:overworld",
            },
          ],
        },
        rows,
      ),
    ).toThrow("LEGACY_REVIEW_INVALID");
  });

  it("does not accept an association projection that claims restoration at its initial revision", () => {
    const associated = applyLegacyDecision(
      createLegacyLedger(source, original),
      original,
      decision("associate_current"),
    );
    associated.records[0]!.status = "restored";
    expect(() => effectiveMaintenanceRecords(associated, original)).toThrow(
      "LEGACY_REVIEW_INVALID",
    );
  });

  it("does not permit an orphaned projection to bypass its legacy decision history", () => {
    const associated = applyLegacyDecision(
      createLegacyLedger(source, original),
      original,
      decision("associate_current"),
    );
    associated.decisions = [];
    expect(() => effectiveMaintenanceRecords(associated, original)).toThrow(
      "LEGACY_REVIEW_INVALID",
    );
  });

  it("rejects unknown persisted ledger fields instead of interpreting a queued physical action", () => {
    const ledger = { ...createLegacyLedger(source, original), actions: [{ kind: "plant_crop" }] };
    expect(() => effectiveMaintenanceRecords(ledger, original)).toThrow("LEGACY_REVIEW_INVALID");
  });

  it("does not let a stored association alias an existing restored native record", () => {
    const native = { ...nativeRecord(0), id: `legacy_${ledgerDigest0}`, revision: 3 };
    const rows = [...original, native];
    const ledger = createLegacyLedger(source, rows);
    expect(() => applyLegacyDecision(ledger, rows, decision("associate_current"))).toThrow(
      "LEGACY_REVIEW_CONFLICT",
    );
    const forged = { ...ledger, decisions: [{ sequence: 1, ...decision("associate_current") }] };
    expect(() => effectiveMaintenanceRecords(forged, rows)).toThrow("LEGACY_REVIEW_INVALID");
    expect(() => applyLegacyDecision(forged, rows, decision("release_legacy"))).toThrow(
      "LEGACY_REVIEW_INVALID",
    );
    expect(ledger.records).toEqual([native]);
    expect(original[0]?.status).toBe("needs_replant");
  });
});
