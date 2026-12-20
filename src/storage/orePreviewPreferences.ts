import { join } from "node:path";
import { z } from "zod";
import { DocumentStore } from "./documentStore.js";
import {
  ORE_REVEAL_DEFAULT,
  ORE_REVEAL_MIN,
  ORE_REVEAL_MAX,
} from "../minecraft/orePreviewTiming.js";

const timing = z.number().int().min(ORE_REVEAL_MIN).max(ORE_REVEAL_MAX);

/** An appearance setting only. No owner identity, safety or world state is stored here. */
export class OrePreviewPreferences {
  readonly #document: DocumentStore<number>;

  constructor(rootDirectory: string) {
    this.#document = new DocumentStore<number>({
      rootDirectory,
      path: join(rootDirectory, "ore-preview-preferences.json"),
      schemaVersion: 1,
      valueSchema: timing,
      defaultValue: () => ORE_REVEAL_DEFAULT,
      maxBytes: 4096,
      recoverFromBackup: false,
    });
  }

  async read(): Promise<number> {
    return (await this.#document.read()).value;
  }

  async save(tenths: number): Promise<number> {
    const duration = timing.parse(tenths);
    const { revision } = await this.#document.read();
    return (await this.#document.replace(revision, duration)).value;
  }
}
