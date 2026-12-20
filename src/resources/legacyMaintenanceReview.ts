import type { MaintenanceRecord } from "./maintenanceStore.js";
import type { MaintenanceRepository, LegacyReviewSnapshot } from "./maintenanceRepository.js";
import { DocumentStoreError } from "../storage/documentStore.js";
import { isSaveResourceScope } from "../world/saveIdentity.js";
import { LegacyMaintenanceStorageError } from "./legacyMaintenanceArchive.js";
import {
  applyLegacyDecision,
  createLegacyLedger,
  legacySourceKey,
  LegacyMaintenanceDomainError,
  type LegacyDecisionKind,
} from "./legacyMaintenanceLedger.js";
import {
  legacyMaintenancePreviewInputSchema,
  legacyMaintenancePreviewResultSchema,
  legacyMaintenanceCommitInputSchema,
  legacyMaintenanceCancelInputSchema,
  legacyReviewTokenSchema,
  LegacyMaintenanceReviewError,
  type LegacyMaintenanceReviewPort,
  type LegacyMaintenancePreviewInput,
  type LegacyMaintenanceCommitInput,
  type LegacyMaintenanceCancelInput,
  type LegacyMaintenancePreviewResult,
  type LegacyMaintenanceCommitResult,
  type LegacyReviewReason,
} from "./legacyMaintenanceReviewTypes.js";

export interface LegacyReviewAuthority {
  currentScope: string;
  ownerRevision: number;
  assertCurrent(): void;
}
export interface LegacyMaintenanceReviewOptions {
  repository: MaintenanceRepository;
  serialize<T>(operation: () => Promise<T>): Promise<T>;
  captureAuthority(): LegacyReviewAuthority;
  now(): number;
  clock(): Date;
  createToken(): string;
  invalidateActions(): void;
  installView(records: MaintenanceRecord[]): void;
}
interface Preview {
  id: string;
  createdAt: number;
  lastNow: number;
  authority: LegacyReviewAuthority;
  snapshot: LegacyReviewSnapshot;
  rows: Map<string, string>;
}
interface Cursor {
  id: string;
  start: number;
  preview: Preview;
}
const ttl = 120000;
function reason(error: unknown, fallback: LegacyReviewReason): LegacyReviewReason {
  if (
    error instanceof LegacyMaintenanceReviewError ||
    error instanceof LegacyMaintenanceDomainError ||
    error instanceof LegacyMaintenanceStorageError
  )
    return error.code;
  if (error instanceof DocumentStoreError && error.code === "DOCUMENT_CONFLICT")
    return "LEGACY_REVIEW_CONFLICT";
  return fallback;
}
function unknownCount(records: MaintenanceRecord[]) {
  return records.filter((row) => !isSaveResourceScope(row.worldId) && row.status !== "restored")
    .length;
}
export class LegacyMaintenanceReviewService implements LegacyMaintenanceReviewPort {
  #preview: Preview | undefined;
  #cursor: Cursor | undefined;
  #committing: { id: string; cancelled: boolean } | undefined;
  #previewEpoch = 0;
  constructor(private readonly dependencies: LegacyMaintenanceReviewOptions) {}
  preview(raw: LegacyMaintenancePreviewInput): Promise<LegacyMaintenancePreviewResult> {
    const epoch = ++this.#previewEpoch;
    const cursor = this.#cursor;
    this.#cursor = undefined;
    this.#preview = undefined;
    const parsed = legacyMaintenancePreviewInputSchema.safeParse(raw);
    if (!parsed.success)
      return Promise.resolve({ status: "unavailable", reason: "LEGACY_REVIEW_INVALID" });
    const paging = parsed.data.cursor !== undefined;
    if (paging && (!cursor || parsed.data.cursor !== cursor.id))
      return Promise.resolve({ status: "unavailable", reason: "LEGACY_REVIEW_STALE" });
    return this.dependencies.serialize(async () => {
      try {
        if (paging) this.#assert(cursor!.preview);
        const authority = this.#capture();
        const snapshot = await this.dependencies.repository.readLegacyReview();
        authority.assertCurrent();
        if (paging) {
          this.#assert(cursor!.preview);
          const previous = cursor!.preview.snapshot.version;
          const current = snapshot?.version;
          if (
            !current ||
            previous.sourceRevision !== current.sourceRevision ||
            previous.sourceHash !== current.sourceHash ||
            previous.ledgerRevision !== current.ledgerRevision ||
            (previous.ledgerRevision !== null && previous.activationId !== current.activationId)
          )
            throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_STALE");
        }
        if (epoch !== this.#previewEpoch)
          throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_STALE");
        if (snapshot === null) return { status: "empty" };
        const createdAt = this.dependencies.now();
        if (!Number.isFinite(createdAt))
          throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_EXPIRED");
        const id = this.#token();
        const rows = new Map<string, string>();
        const ledger = snapshot.ledger ?? createLegacyLedger(snapshot.source, snapshot.original);
        const eligible = snapshot.original.flatMap((record, index) =>
          !isSaveResourceScope(record.worldId) && record.status !== "restored"
            ? [{ record, key: legacySourceKey(snapshot.source.sha256, index) }]
            : [],
        );
        const start = paging ? cursor!.start : 0;
        const visible = eligible.slice(start, start + 16);
        const canDecide = (sourceKey: string, kind: LegacyDecisionKind) => {
          try {
            applyLegacyDecision(ledger, snapshot.original, {
              sourceKey,
              kind,
              currentScope: authority.currentScope,
              ownerRevision: authority.ownerRevision,
              at: this.dependencies.clock().toISOString(),
            });
            return true;
          } catch {
            return false;
          }
        };
        const resultRows = visible.map(({ record, key }) => {
          const rowToken = this.#token();
          if (rowToken === id || rows.has(rowToken))
            throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_UNAVAILABLE");
          rows.set(rowToken, key);
          const latest = ledger.decisions.findLast((event) => event.sourceKey === key)?.kind;
          return {
            rowToken,
            plot: structuredClone(record.plot),
            originalStatus: record.status,
            resolution:
              latest === "associate_current"
                ? ("associated" as const)
                : latest === "release_legacy"
                  ? ("released_by_owner" as const)
                  : ("unresolved" as const),
            canAssociate: canDecide(key, "associate_current"),
            canRelease: canDecide(key, "release_legacy"),
            canReinstate: canDecide(key, "reinstate_blocking"),
          };
        });
        authority.assertCurrent();
        const nextCursor = start + visible.length < eligible.length ? this.#token() : null;
        if (nextCursor !== null && (nextCursor === id || rows.has(nextCursor)))
          throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_UNAVAILABLE");
        const result = legacyMaintenancePreviewResultSchema.parse({
          status: "ready",
          previewId: id,
          expiresAt: new Date(this.dependencies.clock().getTime() + ttl).toISOString(),
          rows: resultRows,
          nextCursor,
        });
        this.#preview = { id, createdAt, lastNow: createdAt, authority, snapshot, rows };
        if (nextCursor !== null)
          this.#cursor = { id: nextCursor, start: start + visible.length, preview: this.#preview };
        return result;
      } catch (error) {
        return { status: "unavailable", reason: reason(error, "LEGACY_REVIEW_UNAVAILABLE") };
      }
    });
  }
  commit(raw: LegacyMaintenanceCommitInput): Promise<LegacyMaintenanceCommitResult> {
    const parsed = legacyMaintenanceCommitInputSchema.safeParse(raw);
    if (!parsed.success) {
      this.#preview = undefined;
      this.#cursor = undefined;
      return Promise.resolve({ status: "rejected", reason: "LEGACY_REVIEW_INVALID" });
    }
    const preview = this.#preview;
    if (!preview || preview.id !== parsed.data.previewId)
      return Promise.resolve({ status: "rejected", reason: "LEGACY_REVIEW_STALE" });
    this.#preview = undefined;
    this.#cursor = undefined;
    const epoch = this.#previewEpoch;
    const attempt = { id: preview.id, cancelled: false };
    this.#committing = attempt;
    const input = parsed.data;
    return this.dependencies.serialize(async () => {
      try {
        const assertCurrent = () => {
          if (attempt.cancelled || epoch !== this.#previewEpoch)
            throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_STALE");
          this.#assert(preview);
        };
        assertCurrent();
        const sourceKey = preview.rows.get(input.rowToken);
        if (!sourceKey) throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_INVALID");
        this.dependencies.repository.invalidateView();
        this.dependencies.invalidateActions();
        const saved = await this.dependencies.repository.commitLegacyDecision(
          preview.snapshot.version,
          {
            sourceKey,
            kind: input.decision,
            currentScope: preview.authority.currentScope,
            ownerRevision: preview.authority.ownerRevision,
            at: this.dependencies.clock().toISOString(),
          },
          assertCurrent,
        );
        if (saved.status === "indeterminate") {
          try {
            assertCurrent();
          } catch {
            /* Uncertainty remains uncertainty even after authority loss. */
          }
          return saved;
        }
        if (saved.status === "conflict")
          return { status: "rejected", reason: "LEGACY_REVIEW_CONFLICT" };
        const remainingUnknown = unknownCount(saved.records);
        try {
          assertCurrent();
          const fresh = this.#capture();
          const assertFresh = () => {
            assertCurrent();
            fresh.assertCurrent();
          };
          await this.dependencies.repository.refreshView(assertFresh, (records) =>
            this.dependencies.installView(records),
          );
          assertFresh();
          return { status: "applied", decision: input.decision, remainingUnknown };
        } catch {
          this.dependencies.repository.invalidateView();
          return { status: "committed_stale", decision: input.decision, remainingUnknown };
        }
      } catch (error) {
        return { status: "rejected", reason: reason(error, "MAINTENANCE_STORAGE_UNAVAILABLE") };
      } finally {
        if (this.#committing === attempt) this.#committing = undefined;
      }
    });
  }
  async cancel(raw: LegacyMaintenanceCancelInput): Promise<void> {
    const parsed = legacyMaintenanceCancelInputSchema.safeParse(raw);
    if (parsed.success && this.#committing?.id === parsed.data.previewId)
      this.#committing.cancelled = true;
    if (parsed.success && this.#preview?.id === parsed.data.previewId) {
      this.#preview = undefined;
      this.#cursor = undefined;
      this.#previewEpoch++;
    }
  }
  #capture(): LegacyReviewAuthority {
    const authority = this.dependencies.captureAuthority();
    if (
      !isSaveResourceScope(authority.currentScope) ||
      !Number.isSafeInteger(authority.ownerRevision) ||
      authority.ownerRevision < 0
    )
      throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_UNAVAILABLE");
    authority.assertCurrent();
    return authority;
  }
  #token(): string {
    return legacyReviewTokenSchema.parse(this.dependencies.createToken());
  }
  #assert(preview: Preview): void {
    const now = this.dependencies.now();
    const elapsed = now - preview.createdAt;
    if (!Number.isFinite(elapsed) || now < preview.lastNow || elapsed < 0 || elapsed >= ttl)
      throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_EXPIRED");
    preview.lastNow = now;
    preview.authority.assertCurrent();
  }
}
