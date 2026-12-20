import { join, resolve } from "node:path";
import { DocumentStore, DocumentStoreError } from "../storage/documentStore.js";
import type { AtomicJsonFileIo } from "../storage/atomicJsonFile.js";
import { maintenanceRecordsSchema, type MaintenanceRecord } from "./maintenanceTypes.js";
export {
  maintenanceRecordSchema,
  maintenanceRecordsSchema,
  type MaintenanceRecord,
} from "./maintenanceTypes.js";

export const MAINTENANCE_FILENAME = "crop-maintenance.json";

export interface MaintenanceStoreAccess {
  load(): Promise<MaintenanceRecord[]>;
  save(records: MaintenanceRecord[], canCommit: () => boolean): Promise<boolean>;
}
/** CAS/atomic high-level evidence only: never a queue of actions to replay. */
export class MaintenanceStore implements MaintenanceStoreAccess {
  private readonly document: DocumentStore<MaintenanceRecord[]>;
  private revision: number | undefined;
  constructor(options: { rootDirectory: string; clock?: () => Date; fileIo?: AtomicJsonFileIo }) {
    const rootDirectory = resolve(options.rootDirectory);
    this.document = new DocumentStore({
      path: join(rootDirectory, MAINTENANCE_FILENAME),
      rootDirectory,
      schemaVersion: 1,
      valueSchema: maintenanceRecordsSchema,
      defaultValue: () => [],
      recoverFromBackup: false,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.fileIo === undefined ? {} : { fileIo: options.fileIo }),
    });
  }
  async load(): Promise<MaintenanceRecord[]> {
    const envelope = await this.document.read();
    this.revision = envelope.revision;
    return structuredClone(envelope.value);
  }
  async save(raw: MaintenanceRecord[], canCommit: () => boolean): Promise<boolean> {
    const records = maintenanceRecordsSchema.parse(raw);
    const expectedRevision = this.revision;
    if (expectedRevision === undefined) throw new Error("MAINTENANCE_NOT_LOADED");
    const assertCurrent = () => {
      if (!canCommit())
        throw new DocumentStoreError("DOCUMENT_CONFLICT", "maintenance authority changed");
    };
    try {
      const saved = await this.document.update(
        expectedRevision,
        () => {
          assertCurrent();
          return records;
        },
        { beforeCommit: assertCurrent },
      );
      this.revision = saved.revision;
      return true;
    } catch (error) {
      if (error instanceof DocumentStoreError && error.code === "DOCUMENT_CONFLICT") return false;
      throw error;
    }
  }
}
