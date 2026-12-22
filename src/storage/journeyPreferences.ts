import { join } from "node:path";
import { journeyOptionsSchema, type JourneyOptions } from "../safety/journeyOptions.js";
import { DocumentStore } from "./documentStore.js";

export type { JourneyOptions };

export class JourneyPreferences {
  readonly #document: DocumentStore<JourneyOptions>;

  constructor(rootDirectory: string) {
    this.#document = new DocumentStore<JourneyOptions>({
      rootDirectory,
      path: join(rootDirectory, "journey-preferences.json"),
      schemaVersion: 1,
      valueSchema: journeyOptionsSchema,
      defaultValue: () => ({ travel: "standard", mining: "ask", logging: "ask" }),
      maxBytes: 4096,
      // An older backup could re-enable an automatic action the owner revoked.
      recoverFromBackup: false,
    });
  }

  async read(): Promise<JourneyOptions> {
    return (await this.#document.read()).value;
  }

  async save(options: JourneyOptions): Promise<JourneyOptions> {
    const value = journeyOptionsSchema.parse(options);
    const { revision } = await this.#document.read();
    return (await this.#document.replace(revision, value)).value;
  }
}
