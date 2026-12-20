import { join } from "node:path";
import { z } from "zod";
import { DocumentStore } from "./documentStore.js";
import {
  ORE_REVEAL_DEFAULT,
  ORE_REVEAL_MIN,
  ORE_REVEAL_MAX,
  type OreReviewOptions,
} from "../minecraft/orePreviewTiming.js";

const timing = z.number().int().min(ORE_REVEAL_MIN).max(ORE_REVEAL_MAX);

/** An appearance setting only. No owner identity, safety or world state is stored here. */
export class OrePreviewPreferences {
  readonly #document: DocumentStore<number>;
  readonly #review: DocumentStore<OreReviewOptions>;

  constructor(rootDirectory: string) {
    this.#review = new DocumentStore<OreReviewOptions>({
      rootDirectory,
      path: join(rootDirectory, "ore-review-preferences.json"),
      schemaVersion: 1,
      valueSchema: z.object({ focus: z.boolean(), freeze: z.boolean() }).strict(),
      defaultValue: () => ({ focus: false, freeze: false }),
      maxBytes: 4096,
      recoverFromBackup: false,
    });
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

  async readReview(): Promise<OreReviewOptions> {
    return (await this.#review.read()).value;
  }

  async saveReview(options: OreReviewOptions): Promise<OreReviewOptions> {
    const { revision } = await this.#review.read();
    return (await this.#review.replace(revision, options)).value;
  }

  async save(tenths: number): Promise<number> {
    const duration = timing.parse(tenths);
    const { revision } = await this.#document.read();
    return (await this.#document.replace(revision, duration)).value;
  }
}
