import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { DocumentStore, DocumentStoreError } from "../storage/documentStore.js";
import type { AtomicJsonFileIo } from "../storage/atomicJsonFile.js";
import { createDocumentEnvelopeSchema } from "../storage/schemas.js";
import { isSaveResourceScope } from "../world/saveIdentity.js";
import {
  applyLegacyDecision,
  createLegacyLedger,
  effectiveMaintenanceRecords,
  legacyMaintenanceLedgerSchema,
  MAX_MAINTENANCE_BYTES,
  type LegacyMaintenanceLedger,
  type LegacySource,
} from "./legacyMaintenanceLedger.js";
import {
  LegacyMaintenanceArchive,
  LegacyMaintenanceStorageError,
  MAINTENANCE_V2_FILENAME,
  type LegacyMaintenanceSourceSnapshot,
  type MaintenanceStorageReason,
} from "./legacyMaintenanceArchive.js";
import {
  MAINTENANCE_FILENAME,
  maintenanceRecordsSchema,
  type MaintenanceRecord,
  type MaintenanceStoreAccess,
} from "./maintenanceStore.js";

export interface LegacyReviewSnapshot {
  source: LegacySource;
  original: MaintenanceRecord[];
  ledger: LegacyMaintenanceLedger | null;
  version: {
    sourceRevision: number;
    sourceHash: string;
    ledgerRevision: number | null;
    activationId: string;
  };
}
type NativeVersion = Omit<LegacyReviewSnapshot["version"], "activationId"> & {
  activationId: string | null;
};
interface RepositoryState {
  source: LegacyMaintenanceSourceSnapshot;
  ledger: LegacyMaintenanceLedger | null;
  records: MaintenanceRecord[];
  version: NativeVersion;
}
export type LegacyCommitResult =
  | { status: "committed"; records: MaintenanceRecord[] }
  | { status: "conflict" }
  | { status: "indeterminate"; reason: MaintenanceStorageReason };
const ledgerEnvelopeSchema = createDocumentEnvelopeSchema(2, legacyMaintenanceLedgerSchema);
const rootQueues = new Map<string, Promise<unknown>>();
function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = rootQueues.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  rootQueues.set(key, current);
  return current.finally(() => {
    if (rootQueues.get(key) === current) rootQueues.delete(key);
  });
}
function conflict() {
  return new DocumentStoreError("DOCUMENT_CONFLICT", "maintenance view changed");
}

/** One mutable authority, with an explicit fail-closed cache-validity latch. */
export class MaintenanceRepository implements MaintenanceStoreAccess {
  readonly #archive: LegacyMaintenanceArchive;
  readonly #v1: DocumentStore<MaintenanceRecord[]>;
  readonly #v2: DocumentStore<LegacyMaintenanceLedger>;
  #key: Promise<string> | undefined;
  #state: "ready" | "dirty" | "unavailable" = "unavailable";
  #epoch = 0;
  #nativeVersion: NativeVersion | undefined;
  #publicationStarted = false;
  constructor(options: { rootDirectory: string; clock?: () => Date; fileIo?: AtomicJsonFileIo }) {
    const rootDirectory = resolve(options.rootDirectory);
    const common = {
      rootDirectory,
      recoverFromBackup: false,
      maxBytes: MAX_MAINTENANCE_BYTES,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.fileIo === undefined ? {} : { fileIo: options.fileIo }),
    };
    this.#archive = new LegacyMaintenanceArchive({
      ...options,
      rootDirectory,
      onPublicationAttempt: () => {
        this.#publicationStarted = true;
      },
    });
    this.#v1 = new DocumentStore({
      ...common,
      path: join(rootDirectory, MAINTENANCE_FILENAME),
      schemaVersion: 1,
      valueSchema: maintenanceRecordsSchema,
      defaultValue: () => [],
    });
    this.#v2 = new DocumentStore({
      ...common,
      path: join(rootDirectory, MAINTENANCE_V2_FILENAME),
      schemaVersion: 2,
      valueSchema: legacyMaintenanceLedgerSchema,
      defaultValue: () => {
        throw new LegacyMaintenanceStorageError("MAINTENANCE_ACTIVATION_INCOMPLETE");
      },
    });
  }
  viewState(): "ready" | "dirty" | "unavailable" {
    return this.#state;
  }
  invalidateView(): void {
    this.#epoch++;
    this.#state = "dirty";
  }
  async #coordinate<T>(operation: () => Promise<T>): Promise<T> {
    const key = await (this.#key ??= this.#archive.coordinatorKey().catch((error: unknown) => {
      this.#key = undefined;
      throw error;
    }));
    return serialize(key, operation);
  }
  async #readState(): Promise<RepositoryState> {
    try {
      const evidence = await this.#archive.readEvidence();
      let ledger: LegacyMaintenanceLedger | null = null;
      let ledgerRevision: number | null = null;
      if (evidence.activation !== null) {
        let envelope;
        try {
          envelope = ledgerEnvelopeSchema.parse(
            JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(evidence.ledgerBytes!)),
          );
        } catch {
          throw new LegacyMaintenanceStorageError("MAINTENANCE_ACTIVATION_INCOMPLETE");
        }
        ledger = envelope.value;
        ledgerRevision = envelope.revision;
        if (!isDeepStrictEqual(ledger.source, evidence.activation))
          throw new LegacyMaintenanceStorageError("MAINTENANCE_SOURCE_CHANGED");
      }
      const records =
        ledger === null
          ? evidence.source.records
          : effectiveMaintenanceRecords(ledger, evidence.source.records);
      return {
        source: evidence.source,
        ledger,
        records,
        version: {
          sourceRevision: evidence.source.revision,
          sourceHash: evidence.source.sha256,
          ledgerRevision,
          activationId: evidence.activation?.activationId ?? null,
        },
      };
    } catch (error) {
      this.#state = "unavailable";
      if (error instanceof LegacyMaintenanceStorageError) throw error;
      throw new LegacyMaintenanceStorageError("MAINTENANCE_STORAGE_UNAVAILABLE");
    }
  }
  load(): Promise<MaintenanceRecord[]> {
    return this.#coordinate(async () => {
      const state = await this.#readState();
      this.#nativeVersion = structuredClone(state.version);
      return structuredClone(state.records);
    });
  }
  refreshView(
    assertCurrent: () => void,
    install: (records: MaintenanceRecord[]) => void,
  ): Promise<void> {
    const epoch = this.#epoch;
    this.#state = "dirty";
    return this.#coordinate(async () => {
      assertCurrent();
      const state = await this.#readState();
      assertCurrent();
      if (epoch !== this.#epoch) throw conflict();
      install(structuredClone(state.records));
      if (epoch !== this.#epoch) throw conflict();
      this.#nativeVersion = structuredClone(state.version);
      this.#state = "ready";
    });
  }
  readLegacyReview(): Promise<LegacyReviewSnapshot | null> {
    return this.#coordinate(async () => {
      const state = await this.#readState();
      if (
        !state.source.records.some(
          (record) => !isSaveResourceScope(record.worldId) && record.status !== "restored",
        )
      )
        return null;
      const source = state.ledger?.source ?? {
        activationId: randomBytes(16).toString("hex"),
        sha256: state.source.sha256,
        byteLength: state.source.byteLength,
      };
      return structuredClone({
        source,
        original: state.source.records,
        ledger: state.ledger,
        version: { ...state.version, activationId: source.activationId },
      });
    });
  }
  save(raw: MaintenanceRecord[], canCommit: () => boolean): Promise<boolean> {
    const records = maintenanceRecordsSchema.parse(raw);
    const epoch = this.#epoch;
    const version = structuredClone(this.#nativeVersion);
    return this.#coordinate(async () => {
      if (this.#state !== "ready" || version === undefined || epoch !== this.#epoch) return false;
      const state = await this.#readState();
      if (!isDeepStrictEqual(state.version, version)) return false;
      const guard = () => {
        if (this.#state !== "ready" || epoch !== this.#epoch || !canCommit()) throw conflict();
      };
      try {
        if (state.ledger === null) {
          await this.#v1.update(
            version.sourceRevision,
            () => {
              guard();
              return records;
            },
            { beforeCommit: guard },
          );
        } else {
          const retainedUnknown = records.filter((record) => !isSaveResourceScope(record.worldId));
          const expectedUnknown = state.records.filter(
            (record) => !isSaveResourceScope(record.worldId),
          );
          if (!isDeepStrictEqual(retainedUnknown, expectedUnknown)) throw conflict();
          const next = {
            ...state.ledger,
            records: records.filter((record) => isSaveResourceScope(record.worldId)),
          };
          effectiveMaintenanceRecords(next, state.source.records);
          for (const retained of state.ledger.records) {
            const candidate = next.records.find((record) => record.id === retained.id);
            if (
              !candidate ||
              candidate.worldId !== retained.worldId ||
              !isDeepStrictEqual(candidate.plot, retained.plot) ||
              candidate.revision < retained.revision
            )
              throw conflict();
          }
          await this.#v2.update(
            version.ledgerRevision!,
            (current) => {
              guard();
              if (!isDeepStrictEqual(current, state.ledger)) throw conflict();
              return next;
            },
            { beforeCommit: guard },
          );
        }
        const saved = await this.#readState();
        this.#nativeVersion = structuredClone(saved.version);
        return true;
      } catch (error) {
        if (error instanceof DocumentStoreError && error.code === "DOCUMENT_CONFLICT") return false;
        this.#state = "unavailable";
        if (error instanceof LegacyMaintenanceStorageError) throw error;
        throw new LegacyMaintenanceStorageError("MAINTENANCE_STORAGE_UNAVAILABLE");
      }
    });
  }
  commitLegacyDecision(
    expected: LegacyReviewSnapshot["version"],
    raw: Parameters<typeof applyLegacyDecision>[2],
    assertCurrent: () => void,
  ): Promise<LegacyCommitResult> {
    const version = structuredClone(expected);
    const input = structuredClone(raw);
    return this.#coordinate(async () => {
      assertCurrent();
      const state = await this.#readState();
      assertCurrent();
      const expectedVersion = {
        ...state.version,
        activationId: state.version.activationId ?? version.activationId,
      };
      if (
        !/^[0-9a-f]{32}$/u.test(version.activationId) ||
        !isDeepStrictEqual(version, expectedVersion)
      )
        return { status: "conflict" };
      const next = applyLegacyDecision(
        state.ledger ??
          createLegacyLedger(
            {
              activationId: version.activationId,
              sha256: state.source.sha256,
              byteLength: state.source.byteLength,
            },
            state.source.records,
          ),
        state.source.records,
        input,
      );
      this.invalidateView();
      this.#publicationStarted = false;
      let confirmedRecords: MaintenanceRecord[] | undefined;
      const guard = () => {
        assertCurrent();
        this.#publicationStarted = true;
      };
      try {
        let saved;
        if (state.ledger === null) {
          await this.#archive.prepare(state.source, version.activationId, assertCurrent);
          assertCurrent();
          saved = await this.#v2.createGuarded(next, { beforeCommit: guard });
        } else {
          saved = await this.#v2.update(
            version.ledgerRevision!,
            (current) => {
              assertCurrent();
              if (!isDeepStrictEqual(current, state.ledger)) throw conflict();
              return next;
            },
            { beforeCommit: guard },
          );
        }
        // Once publication returned, a stale session may only perform read-only proof.
        try {
          assertCurrent();
        } catch {
          /* The caller maps proven persistence to committed_stale. */
        }
        const verified = await this.#readState();
        if (
          verified.version.ledgerRevision !== saved.revision ||
          !isDeepStrictEqual(verified.ledger, saved.value)
        )
          throw new LegacyMaintenanceStorageError("MAINTENANCE_STORAGE_UNAVAILABLE");
        confirmedRecords = structuredClone(verified.records);
        assertCurrent();
        return { status: "committed", records: confirmedRecords };
      } catch (error) {
        if (confirmedRecords !== undefined)
          return { status: "committed", records: confirmedRecords };
        if (this.#publicationStarted)
          return {
            status: "indeterminate",
            reason:
              error instanceof LegacyMaintenanceStorageError
                ? error.code
                : "MAINTENANCE_STORAGE_UNAVAILABLE",
          };
        if (error instanceof DocumentStoreError && error.code === "DOCUMENT_CONFLICT")
          return { status: "conflict" };
        throw error;
      }
    });
  }
}
