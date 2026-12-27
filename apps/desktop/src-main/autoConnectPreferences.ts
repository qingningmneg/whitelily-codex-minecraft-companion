import { join } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  autoConnectPreferenceValueSchema,
  autoConnectPreferenceInputSchema,
  type AutoConnectPreference,
  type AutoConnectPreferenceInput,
} from "../../../src/desktop/autoConnectPreference.js";
import { DocumentStore } from "../../../src/storage/documentStore.js";

const storedPreferenceSchema = autoConnectPreferenceValueSchema
  .extend({
    worldProfileRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
    worldProfileSnapshot: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .nullable(),
  })
  .strict();

interface WorldSafetySnapshot {
  revision: number;
  updatedAt: string;
  value: { safetyPreset: AutoConnectPreference["safetyPreset"] } | null;
}

export class AutoConnectPreferences {
  readonly #store: DocumentStore<z.infer<typeof storedPreferenceSchema>>;
  readonly #readWorldProfile: (() => Promise<WorldSafetySnapshot>) | undefined;

  constructor(options: {
    rootDirectory: string;
    readWorldProfile?: () => Promise<WorldSafetySnapshot>;
  }) {
    this.#readWorldProfile = options.readWorldProfile;
    this.#store = new DocumentStore({
      path: join(options.rootDirectory, "auto-connect-preferences.json"),
      rootDirectory: options.rootDirectory,
      schemaVersion: 1,
      valueSchema: storedPreferenceSchema,
      defaultValue: () => ({
        enabled: false,
        safetyPreset: "conservative",
        worldProfileRevision: null,
        worldProfileSnapshot: null,
      }),
      recoverFromBackup: false,
      recoverFrom: () => false,
    });
  }

  async read(): Promise<AutoConnectPreference> {
    const [{ revision, value }, world] = await Promise.all([
      this.#store.read(),
      this.#readWorldProfile?.(),
    ]);
    if (
      world &&
      world.revision === value.worldProfileRevision &&
      snapshotIdentity(world) !== value.worldProfileSnapshot
    ) {
      // A recovered document can reuse a revision. Do not guess which choice
      // is newer or mutate the saved opt-in; require a fresh explicit choice.
      return { revision, enabled: false, safetyPreset: "conservative", requiresSafetyReview: true };
    }
    // A later World Safety save wins; a selection anchored to the same world
    // revision survives restart even if it has not been applied yet.
    const safetyPreset =
      world?.value &&
      (value.worldProfileRevision === null || world.revision > value.worldProfileRevision)
        ? world.value.safetyPreset
        : value.safetyPreset;
    return { revision, enabled: value.enabled, safetyPreset };
  }

  async set(input: AutoConnectPreferenceInput): Promise<AutoConnectPreference> {
    const { expectedRevision, ...value } = autoConnectPreferenceInputSchema.parse(input);
    const world = await this.#readWorldProfile?.();
    const envelope = await this.#store.replace(expectedRevision, {
      ...value,
      worldProfileRevision: world?.revision ?? null,
      worldProfileSnapshot: world ? snapshotIdentity(world) : null,
    });
    return {
      revision: envelope.revision,
      enabled: value.enabled,
      safetyPreset: value.safetyPreset,
    };
  }
}

function snapshotIdentity(world: WorldSafetySnapshot): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        revision: world.revision,
        // An absent profile has a freshly generated default timestamp on every
        // read; it is not a persisted safety change or recovery event.
        updatedAt: world.value ? world.updatedAt : null,
        safetyPreset: world.value?.safetyPreset ?? null,
      }),
      "utf8",
    )
    .digest("hex");
}
