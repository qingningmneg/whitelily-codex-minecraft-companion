import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  AtomicJsonFile,
  AtomicJsonFileError,
  type AtomicJsonFileIo,
} from "../storage/atomicJsonFile.js";
import { createDocumentEnvelopeSchema, isoUtcTimestampSchema } from "../storage/schemas.js";
import {
  legacySourceSchema,
  MAX_MAINTENANCE_BYTES,
  type LegacySource,
} from "./legacyMaintenanceLedger.js";
import {
  MAINTENANCE_FILENAME,
  maintenanceRecordsSchema,
  type MaintenanceRecord,
} from "./maintenanceStore.js";

export const LEGACY_SNAPSHOT_FILENAME = "crop-maintenance-v1.snapshot";
export const LEGACY_ACTIVATION_FILENAME = "crop-maintenance-v2.activation.json";
export const MAINTENANCE_V2_FILENAME = "crop-maintenance-v2.json";
export type MaintenanceStorageReason =
  | "MAINTENANCE_ACTIVATION_INCOMPLETE"
  | "MAINTENANCE_SOURCE_CHANGED"
  | "MAINTENANCE_STORAGE_UNAVAILABLE";
export class LegacyMaintenanceStorageError extends Error {
  constructor(readonly code: MaintenanceStorageReason) {
    super(code);
    this.name = "LegacyMaintenanceStorageError";
  }
}
export interface LegacyMaintenanceSourceSnapshot {
  bytes: Uint8Array;
  sha256: string;
  byteLength: number;
  revision: number;
  records: MaintenanceRecord[];
}
const markerSchema = legacySourceSchema.extend({
  version: z.literal(1),
  createdAt: isoUtcTimestampSchema,
});
const sourceEnvelopeSchema = createDocumentEnvelopeSchema(1, maintenanceRecordsSchema);
export interface LegacyMaintenanceEvidence {
  source: LegacyMaintenanceSourceSnapshot;
  activation: LegacySource | null;
  ledgerBytes: Uint8Array | null;
}
function hash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}
function sameBytes(left: Uint8Array, right: Uint8Array) {
  return Buffer.from(left).equals(Buffer.from(right));
}
function storageError(code: MaintenanceStorageReason): never {
  throw new LegacyMaintenanceStorageError(code);
}

/** Exact source evidence only. Incomplete activation is never repaired or resumed here. */
export class LegacyMaintenanceArchive {
  readonly #root: string;
  readonly #io: AtomicJsonFileIo | undefined;
  readonly #clock: () => Date;
  readonly #onPublicationAttempt: (() => void) | undefined;
  constructor(options: {
    rootDirectory: string;
    clock?: () => Date;
    fileIo?: AtomicJsonFileIo;
    onPublicationAttempt?: () => void;
  }) {
    this.#root = resolve(options.rootDirectory);
    this.#io = options.fileIo;
    this.#clock = options.clock ?? (() => new Date());
    this.#onPublicationAttempt = options.onPublicationAttempt;
  }
  #file(name: string) {
    return new AtomicJsonFile({
      path: join(this.#root, name),
      rootDirectory: this.#root,
      validate: (value) => value,
      recoverFromBackup: false,
      maxBytes: MAX_MAINTENANCE_BYTES,
      ...(this.#io === undefined ? {} : { io: this.#io }),
    });
  }
  coordinatorKey(): Promise<string> {
    return this.#file(MAINTENANCE_FILENAME).coordinatorKey();
  }

  async readSource(): Promise<LegacyMaintenanceSourceSnapshot> {
    try {
      const bytes = await this.#file(MAINTENANCE_FILENAME).readVerifiedBytes(MAX_MAINTENANCE_BYTES);
      if (bytes === undefined) {
        if (
          (await this.#file(`${MAINTENANCE_FILENAME}.backup`).readVerifiedBytes(
            MAX_MAINTENANCE_BYTES,
          )) !== undefined
        )
          storageError("MAINTENANCE_STORAGE_UNAVAILABLE");
        return {
          bytes: new Uint8Array(),
          sha256: hash(new Uint8Array()),
          byteLength: 0,
          revision: 0,
          records: [],
        };
      }
      const envelope = sourceEnvelopeSchema.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
      return {
        bytes,
        sha256: hash(bytes),
        byteLength: bytes.byteLength,
        revision: envelope.revision,
        records: envelope.value,
      };
    } catch (error) {
      if (error instanceof LegacyMaintenanceStorageError) throw error;
      storageError("MAINTENANCE_STORAGE_UNAVAILABLE");
    }
  }

  async readEvidence(): Promise<LegacyMaintenanceEvidence> {
    try {
      const snapshot =
        await this.#file(LEGACY_SNAPSHOT_FILENAME).readVerifiedBytes(MAX_MAINTENANCE_BYTES);
      const markerBytes = await this.#file(LEGACY_ACTIVATION_FILENAME).readVerifiedBytes(
        MAX_MAINTENANCE_BYTES,
      );
      const ledgerBytes =
        await this.#file(MAINTENANCE_V2_FILENAME).readVerifiedBytes(MAX_MAINTENANCE_BYTES);
      if (
        ledgerBytes === undefined &&
        (await this.#file(`${MAINTENANCE_V2_FILENAME}.backup`).readVerifiedBytes(
          MAX_MAINTENANCE_BYTES,
        )) !== undefined
      )
        storageError("MAINTENANCE_ACTIVATION_INCOMPLETE");
      const active =
        snapshot !== undefined || markerBytes !== undefined || ledgerBytes !== undefined;
      if (
        active &&
        (snapshot === undefined || markerBytes === undefined || ledgerBytes === undefined)
      )
        storageError("MAINTENANCE_ACTIVATION_INCOMPLETE");
      const source = await this.readSource();
      if (!active) return { source, activation: null, ledgerBytes: null };
      if (source.byteLength === 0) storageError("MAINTENANCE_ACTIVATION_INCOMPLETE");
      let markerValue: unknown;
      try {
        markerValue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(markerBytes!));
      } catch {
        storageError("MAINTENANCE_ACTIVATION_INCOMPLETE");
      }
      const marker = markerSchema.safeParse(markerValue);
      if (!marker.success) storageError("MAINTENANCE_ACTIVATION_INCOMPLETE");
      if (
        marker.data.sha256 !== source.sha256 ||
        marker.data.byteLength !== source.byteLength ||
        !sameBytes(snapshot!, source.bytes)
      )
        storageError("MAINTENANCE_SOURCE_CHANGED");
      return {
        source,
        activation: legacySourceSchema.parse({
          activationId: marker.data.activationId,
          sha256: marker.data.sha256,
          byteLength: marker.data.byteLength,
        }),
        ledgerBytes: ledgerBytes!,
      };
    } catch (error) {
      if (error instanceof LegacyMaintenanceStorageError) throw error;
      storageError(
        error instanceof AtomicJsonFileError
          ? "MAINTENANCE_ACTIVATION_INCOMPLETE"
          : "MAINTENANCE_STORAGE_UNAVAILABLE",
      );
    }
  }

  async prepare(
    raw: LegacyMaintenanceSourceSnapshot,
    activationId: string,
    assertCurrent: () => void,
  ): Promise<LegacySource> {
    const source = structuredClone(raw);
    const activation = legacySourceSchema.parse({
      activationId,
      sha256: hash(source.bytes),
      byteLength: source.bytes.byteLength,
    });
    const envelope = sourceEnvelopeSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(source.bytes)),
    );
    if (
      source.sha256 !== activation.sha256 ||
      source.byteLength !== activation.byteLength ||
      source.revision !== envelope.revision ||
      !isDeepStrictEqual(source.records, envelope.value)
    )
      storageError("MAINTENANCE_SOURCE_CHANGED");
    const marker = markerSchema.parse({
      version: 1,
      ...activation,
      createdAt: this.#clock().toISOString(),
    });
    assertCurrent();
    const initial = await this.readEvidence();
    assertCurrent();
    if (initial.activation !== null) storageError("MAINTENANCE_ACTIVATION_INCOMPLETE");
    this.#assertSource(source, initial.source);
    const guard = () => {
      assertCurrent();
      this.#onPublicationAttempt?.();
    };
    const winner = await this.#file(LEGACY_SNAPSHOT_FILENAME).writeBytesIfAbsent(
      source.bytes,
      guard,
    );
    assertCurrent();
    if (!sameBytes(winner, source.bytes)) storageError("MAINTENANCE_SOURCE_CHANGED");
    this.#assertSource(source, await this.readSource());
    assertCurrent();
    const publishedMarker = await this.#file(LEGACY_ACTIVATION_FILENAME).writeIfAbsent(
      marker,
      guard,
    );
    assertCurrent();
    if (!isDeepStrictEqual(publishedMarker, marker))
      storageError("MAINTENANCE_ACTIVATION_INCOMPLETE");
    this.#assertSource(source, await this.readSource());
    assertCurrent();
    return activation;
  }
  #assertSource(
    expected: LegacyMaintenanceSourceSnapshot,
    actual: LegacyMaintenanceSourceSnapshot,
  ) {
    if (expected.revision !== actual.revision || !sameBytes(expected.bytes, actual.bytes))
      storageError("MAINTENANCE_SOURCE_CHANGED");
  }
}
