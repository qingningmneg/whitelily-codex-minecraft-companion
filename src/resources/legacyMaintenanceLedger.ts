import { createHash } from "node:crypto";
import { z } from "zod";
import { isSaveResourceScope } from "../world/saveIdentity.js";
import { maintenanceRecordsSchema, type MaintenanceRecord } from "./maintenanceStore.js";
import { legacyDecisionKindSchema } from "./maintenanceTypes.js";

export const MAX_LEGACY_DECISIONS = 4096;
export const MAX_MAINTENANCE_BYTES = 16 * 1024 * 1024;
const integer = z.number().int().safe();
const hashSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const scopeSchema = z.string().refine(isSaveResourceScope);
export const legacySourceSchema = z.strictObject({
  activationId: z.string().regex(/^[0-9a-f]{32}$/u),
  sha256: hashSchema,
  byteLength: integer.min(1).max(MAX_MAINTENANCE_BYTES),
});
const decisionInputSchema = z.strictObject({
  sourceKey: hashSchema,
  kind: legacyDecisionKindSchema,
  at: z.string().datetime(),
  ownerRevision: integer.min(0),
  currentScope: scopeSchema,
});
export const legacyDecisionEventSchema = decisionInputSchema.extend({ sequence: integer.min(1) });
export const legacyMaintenanceLedgerSchema = z.strictObject({
  source: legacySourceSchema,
  decisions: z.array(legacyDecisionEventSchema).max(MAX_LEGACY_DECISIONS),
  records: maintenanceRecordsSchema.refine((records) =>
    records.every((record) => isSaveResourceScope(record.worldId)),
  ),
});
export type LegacyDecisionKind = z.infer<typeof legacyDecisionKindSchema>;
export type LegacySource = z.infer<typeof legacySourceSchema>;
export type LegacyDecisionEvent = z.infer<typeof legacyDecisionEventSchema>;
export type LegacyMaintenanceLedger = z.infer<typeof legacyMaintenanceLedgerSchema>;

export class LegacyMaintenanceDomainError extends Error {
  constructor(
    readonly code: "LEGACY_REVIEW_INVALID" | "LEGACY_REVIEW_CONFLICT" | "LEGACY_REVIEW_CAPACITY",
  ) {
    super(code);
    this.name = "LegacyMaintenanceDomainError";
  }
}

function invalid(): never {
  throw new LegacyMaintenanceDomainError("LEGACY_REVIEW_INVALID");
}
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  return result.success ? result.data : invalid();
}
export function legacySourceKey(sourceHash: string, index: number): string {
  if (!hashSchema.safeParse(sourceHash).success || !Number.isSafeInteger(index) || index < 0)
    invalid();
  return createHash("sha256")
    .update(`whitelily:legacy-maintenance:v1\0${sourceHash}\0${index}`)
    .digest("hex");
}
function isLegacy(record: MaintenanceRecord): boolean {
  return !isSaveResourceScope(record.worldId) && record.status !== "restored";
}
function samePlot(left: MaintenanceRecord, right: MaintenanceRecord): boolean {
  return (
    left.worldId === right.worldId &&
    left.plot.x === right.plot.x &&
    left.plot.y === right.plot.y &&
    left.plot.z === right.plot.z
  );
}
function unresolved(previous: LegacyDecisionEvent | undefined): boolean {
  return !previous || previous.kind === "reinstate_blocking";
}
function transitionAllowed(previous: LegacyDecisionEvent | undefined, kind: LegacyDecisionKind) {
  return kind === "reinstate_blocking" ? previous?.kind === "release_legacy" : unresolved(previous);
}

/** Validates the stored projection against its immutable source, not just its JSON shape. */
function inspect(raw: LegacyMaintenanceLedger, rawOriginal: MaintenanceRecord[]) {
  if (Array.isArray(raw?.decisions) && raw.decisions.length > MAX_LEGACY_DECISIONS)
    throw new LegacyMaintenanceDomainError("LEGACY_REVIEW_CAPACITY");
  const ledger = checked(legacyMaintenanceLedgerSchema, raw);
  const original = checked(maintenanceRecordsSchema, rawOriginal);
  const eligible = new Map<string, MaintenanceRecord>();
  const native = new Map<string, MaintenanceRecord>();
  original.forEach((record, index) => {
    if (isLegacy(record)) eligible.set(legacySourceKey(ledger.source.sha256, index), record);
    else if (isSaveResourceScope(record.worldId)) native.set(record.id, record);
  });
  const latest = new Map<string, LegacyDecisionEvent>();
  ledger.decisions.forEach((event, index) => {
    if (
      event.sequence !== index + 1 ||
      !eligible.has(event.sourceKey) ||
      !transitionAllowed(latest.get(event.sourceKey), event.kind)
    )
      invalid();
    latest.set(event.sourceKey, event);
  });
  const byId = new Map(ledger.records.map((record) => [record.id, record]));
  for (const originalNative of native.values()) {
    const retained = byId.get(originalNative.id);
    if (
      !retained ||
      !samePlot(retained, originalNative) ||
      retained.revision < originalNative.revision
    )
      invalid();
  }
  for (const [key, originalLegacy] of eligible) {
    const event = latest.get(key);
    const projection = byId.get(`legacy_${key}`);
    if (event?.kind !== "associate_current") {
      if (projection && !native.has(projection.id)) invalid();
      continue;
    }
    if (
      !projection ||
      native.has(projection.id) ||
      !samePlot(projection, { ...originalLegacy, worldId: event.currentScope }) ||
      (projection.revision === 1 &&
        (projection.status !== "needs_inspection" ||
          projection.sourceGoalId !== originalLegacy.sourceGoalId ||
          projection.updatedAt !== event.at))
    )
      invalid();
  }
  const records = [
    ...ledger.records,
    ...Array.from(eligible).flatMap(([key, record]) =>
      unresolved(latest.get(key)) ? [record] : [],
    ),
  ];
  checked(maintenanceRecordsSchema, records);
  return { ledger, eligible, latest, records };
}

export function createLegacyLedger(
  source: LegacySource,
  original: MaintenanceRecord[],
): LegacyMaintenanceLedger {
  return {
    source: checked(legacySourceSchema, source),
    decisions: [],
    records: checked(maintenanceRecordsSchema, original).filter((record) =>
      isSaveResourceScope(record.worldId),
    ),
  };
}

export function applyLegacyDecision(
  raw: LegacyMaintenanceLedger,
  original: MaintenanceRecord[],
  rawInput: Omit<LegacyDecisionEvent, "sequence">,
): LegacyMaintenanceLedger {
  const { ledger, eligible, latest } = inspect(raw, original);
  const input = checked(decisionInputSchema, rawInput);
  const record = eligible.get(input.sourceKey);
  if (!record) invalid();
  if (!transitionAllowed(latest.get(input.sourceKey), input.kind))
    throw new LegacyMaintenanceDomainError("LEGACY_REVIEW_CONFLICT");
  if (ledger.decisions.length >= MAX_LEGACY_DECISIONS)
    throw new LegacyMaintenanceDomainError("LEGACY_REVIEW_CAPACITY");
  if (input.kind === "associate_current") {
    const projection: MaintenanceRecord = {
      ...record,
      id: `legacy_${input.sourceKey}`,
      worldId: input.currentScope,
      status: "needs_inspection",
      revision: 1,
      updatedAt: input.at,
    };
    if (ledger.records.some((row) => row.id === projection.id || samePlot(row, projection)))
      throw new LegacyMaintenanceDomainError("LEGACY_REVIEW_CONFLICT");
    if (ledger.records.filter((row) => row.worldId === input.currentScope).length >= 256)
      throw new LegacyMaintenanceDomainError("LEGACY_REVIEW_CAPACITY");
    ledger.records.push(projection);
  }
  ledger.decisions.push({ sequence: ledger.decisions.length + 1, ...input });
  return inspect(ledger, original).ledger;
}

export function effectiveMaintenanceRecords(
  ledger: LegacyMaintenanceLedger,
  original: MaintenanceRecord[],
): MaintenanceRecord[] {
  return structuredClone(inspect(ledger, original).records);
}
