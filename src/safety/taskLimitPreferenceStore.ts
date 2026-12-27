import { join } from "node:path";
import { DocumentStore } from "../storage/documentStore.js";
import { taskLimitOverridesSchema, type TaskLimitOverrides } from "./taskLimitPreferences.js";

/** Local owner defaults. These are never read from model arguments or world metadata. */
export class TaskLimitPreferenceStore {
  readonly #document: DocumentStore<TaskLimitOverrides>;

  constructor(rootDirectory: string) {
    this.#document = new DocumentStore<TaskLimitOverrides>({
      rootDirectory,
      path: join(rootDirectory, "task-limit-preferences.json"),
      schemaVersion: 1,
      valueSchema: taskLimitOverridesSchema,
      defaultValue: () => ({}),
      maxBytes: 4096,
      recoverFromBackup: false,
    });
  }

  async read(): Promise<TaskLimitOverrides> {
    return (await this.#document.read()).value;
  }

  async save(input: TaskLimitOverrides): Promise<TaskLimitOverrides> {
    const limits = taskLimitOverridesSchema.parse(input);
    const { revision } = await this.#document.read();
    return (await this.#document.replace(revision, limits)).value;
  }
}
