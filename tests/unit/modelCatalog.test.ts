import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AccountService,
  type AccountAppServerPort,
  type AccountSnapshot,
} from "../../src/codex/accountService.js";
import { directModels } from "../../src/codex/directModels.js";
import type { Model } from "../../src/codex/generated/v2/Model.js";
import type { ModelProviderId } from "../../src/codex/jsonRpcProcess.js";
import { ModelPreferenceStore } from "../../src/codex/modelPreferenceStore.js";
import {
  ModelCatalog,
  type ModelCatalogAccountPort,
  type ModelCatalogAppServerPort,
  type ModelCatalogEvent,
  type ModelSelectionInput,
} from "../../src/codex/modelCatalog.js";

const cleanups: Array<() => Promise<void>> = [];

async function preferenceStore(): Promise<ModelPreferenceStore> {
  const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-model-catalog-"));
  cleanups.push(() => rm(rootDirectory, { recursive: true, force: true }));
  return new ModelPreferenceStore({ rootDirectory });
}

afterEach(async () => {
  await Promise.allSettled(cleanups.splice(0).map((cleanup) => cleanup()));
});

function model(
  id: string,
  displayName: string,
  efforts: readonly string[],
  overrides: Partial<Model> = {},
): Model {
  return {
    id: `service-record-${id}`,
    model: id,
    upgrade: null,
    upgradeInfo: null,
    availabilityNux: null,
    displayName,
    description: "Live service model",
    hidden: false,
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
      reasoningEffort,
      description: `${reasoningEffort} from service`,
    })),
    defaultReasoningEffort: efforts[0] ?? "",
    inputModalities: ["text"],
    supportsPersonality: false,
    additionalSpeedTiers: [],
    serviceTiers: [],
    defaultServiceTier: null,
    isDefault: false,
    ...overrides,
  };
}

function signedInAccount(): ModelCatalogAccountPort & {
  set(snapshot: AccountSnapshot): void;
} {
  let snapshot: AccountSnapshot = { status: "signed_in", auth: "chatgpt" };
  const listeners = new Set<(next: AccountSnapshot) => void>();
  return {
    getAccount: async () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next) => {
      snapshot = next;
      for (const listener of listeners) listener(next);
    },
  };
}

describe("per-provider model preference migration", () => {
  const gpt = { mode: "explicit", modelId: "gpt-5.5", reasoningEffort: "high" } as const;
  const chat = { mode: "explicit", modelId: "deepseek-chat", reasoningEffort: "low" } as const;
  const reasoner = {
    mode: "explicit",
    modelId: "deepseek-reasoner",
    reasoningEffort: "medium",
  } as const;
  const automatic = { mode: "automatic" } as const;
  const qwen = { mode: "explicit", modelId: "qwen3:8b", reasoningEffort: "low" } as const;
  const cloudModels = [model("gpt-5.4", "Default", ["low"]), model("gpt-5.5", "Choice", ["high"])];

  async function fixture(selection: ModelSelectionInput, migrated = true) {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-model-upgrade-"));
    cleanups.push(() => rm(rootDirectory, { recursive: true, force: true }));
    await new ModelPreferenceStore({ rootDirectory }).replace(0, {
      selection,
      legacyMigrationCompleted: migrated,
    });
    const original = () => readFile(join(rootDirectory, "model-preference.json"), "utf8");
    const open = (id: ModelProviderId, records = cloudModels, account = signedInAccount()) => {
      const store = new ModelPreferenceStore({ rootDirectory, provider: id });
      const catalog = new ModelCatalog(
        { listModelRecords: async () => records },
        account,
        { store, legacyConfigCandidate: reasoner },
        { id, records: () => (id === "openai" ? [] : directModels(id)) },
      );
      return { catalog, store };
    };
    return { rootDirectory, original, open };
  }

  it("keeps an old ChatGPT choice through DeepSeek and Qwen setup, then imports it only once", async () => {
    const { original, open } = await fixture(gpt);
    const previous = await original();
    const deepseek = open("deepseek").catalog;
    expect((await deepseek.listModels()).selection).toEqual(automatic);
    await deepseek.selectModel(chat);
    await open("local").catalog.selectModel(qwen);
    expect(await original()).toEqual(previous);

    const { catalog, store } = open("openai");
    expect(await catalog.resolveRuntimeSelection()).toEqual({
      modelId: "gpt-5.5",
      reasoningEffort: "high",
    });
    expect((await store.read()).value).toEqual({ selection: gpt, legacyMigrationCompleted: true });
    await catalog.selectModel(automatic);
    expect((await open("openai").catalog.listModels()).selection).toEqual(automatic);
    expect((await open("deepseek").catalog.listModels()).selection).toMatchObject(chat);
    expect((await open("local").catalog.listModels()).selection).toMatchObject(qwen);
    expect(await original()).toEqual(previous);
  });

  it.each([
    { selection: chat, fallback: reasoner },
    { selection: reasoner, fallback: chat },
    { selection: automatic, fallback: reasoner },
  ])(
    "retains a shared $selection preference over conflicting UI and config hints",
    async ({ selection, fallback }) => {
      const { original, open } = await fixture(selection, false);
      const previous = await original();
      const { catalog } = open("deepseek");
      expect((await catalog.migrateLegacyPreference(fallback)).selection).toMatchObject(selection);
      await catalog.selectModel(fallback);
      expect(
        (await open("deepseek").catalog.migrateLegacyPreference(null)).selection,
      ).toMatchObject(fallback);
      expect(await original()).toEqual(previous);
    },
  );

  it("honors automatic from the old UI when the shared choice belongs to another provider", async () => {
    const { open } = await fixture(gpt);
    expect((await open("deepseek").catalog.migrateLegacyPreference(automatic)).selection).toEqual(
      automatic,
    );
  });

  it("leaves a damaged shared file and its backup untouched while applying a valid fallback", async () => {
    const { rootDirectory, open, original } = await fixture(chat);
    const source = join(rootDirectory, "model-preference.json");
    const before = await original();
    await writeFile(source + ".backup", before);
    await writeFile(source, "{broken");
    expect((await open("deepseek").catalog.migrateLegacyPreference(null)).selection).toMatchObject(
      reasoner,
    );
    expect(await original()).toEqual("{broken");
    expect(await readFile(source + ".backup", "utf8")).toEqual(before);
  });

  it("preserves an explicit return to automatic made before the setup wizard migrates", async () => {
    const { open } = await fixture(chat, false);
    await open("deepseek").catalog.selectModel(automatic);
    expect((await open("deepseek").catalog.migrateLegacyPreference(reasoner)).selection).toEqual(
      automatic,
    );
  });

  it("retries the import after a logout interrupts its first durable write", async () => {
    const { open, original } = await fixture(gpt);
    const before = await original();
    const account = signedInAccount();
    const { store, catalog } = open("openai", cloudModels, account);
    const write = store.replaceRecoverably.bind(store);
    vi.spyOn(store, "replaceRecoverably").mockImplementationOnce(async (revision, value) => {
      const update = await write(revision, value);
      account.set({ status: "signed_out" });
      return update;
    });
    await expect(catalog.listModels()).rejects.toThrow(/authentication/i);
    expect((await store.read()).value).toEqual({
      selection: automatic,
      legacyMigrationCompleted: false,
    });
    expect((await open("openai").catalog.listModels()).selection).toMatchObject(gpt);
    expect(await original()).toEqual(before);
  });

  it("does not migrate or repair a preference from an empty catalog", async () => {
    const { open } = await fixture(gpt);
    const empty = open("openai", []);
    await expect(empty.catalog.migrateLegacyPreference(null)).rejects.toThrow(/unavailable/i);
    expect((await empty.store.read()).revision).toBe(0);
    const restored = open("openai");
    expect((await restored.catalog.listModels()).selection).toMatchObject(gpt);
    const before = await restored.store.read();
    await expect(empty.catalog.listModels()).rejects.toThrow(/unavailable/i);
    expect(await restored.store.read()).toEqual(before);
  });
});

function gate(): { promise: Promise<void>; release(): void } {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("ModelCatalog", () => {
  it("resolves the first runtime model without account or catalog prewarming", async () => {
    const account = new AccountService({
      startAccountSession: async () => undefined,
      readAccount: async () => ({
        account: {
          type: "chatgpt",
          email: null,
          planType: "plus",
        },
        requiresOpenaiAuth: true,
      }),
      startChatGptLogin: async () => ({ type: "apiKey" }),
      cancelChatGptLogin: async () => ({ status: "notFound" }),
      subscribeAccountNotifications: () => () => undefined,
      stop: async () => undefined,
    });
    const catalog = new ModelCatalog(
      {
        listModelRecords: async () => [
          model("cold-live", "Cold Live", ["medium"], { isDefault: true }),
        ],
      },
      account,
    );

    try {
      await expect(catalog.resolveRuntimeSelection()).resolves.toEqual({
        modelId: "cold-live",
        reasoningEffort: "medium",
      });
    } finally {
      catalog.stop();
      await account.stop();
    }
  });

  it("keeps an in-flight model fetch valid across equivalent signed-in account refreshes", async () => {
    const accountPort: AccountAppServerPort = {
      startAccountSession: async () => undefined,
      readAccount: async () => ({
        account: {
          type: "chatgpt",
          email: null,
          planType: "plus",
        },
        requiresOpenaiAuth: true,
      }),
      startChatGptLogin: async () => ({ type: "apiKey" }),
      cancelChatGptLogin: async () => ({ status: "notFound" }),
      subscribeAccountNotifications: () => () => undefined,
      stop: async () => undefined,
    };
    const account = new AccountService(accountPort);
    await account.getAccount();
    const modelRequestEntered = gate();
    const allowModelResponse = gate();
    const catalog = new ModelCatalog(
      {
        listModelRecords: async () => {
          modelRequestEntered.release();
          await allowModelResponse.promise;
          return [model("live", "Live", ["medium"])];
        },
      },
      account,
    );

    const listing = catalog.listModels();
    await modelRequestEntered.promise;
    await account.getAccount();
    allowModelResponse.release();

    await expect(listing).resolves.toMatchObject({
      models: [{ id: "live", displayName: "Live" }],
      selection: { mode: "automatic" },
    });
    catalog.stop();
    await account.stop();
  });

  it("fails an in-flight model refresh closed when the signed-in account identity changes", async () => {
    let liveAccount = {
      type: "chatgpt" as const,
      email: "account-a@example.com",
      planType: "plus" as const,
    };
    const account = new AccountService({
      startAccountSession: async () => undefined,
      readAccount: async () => ({
        account: liveAccount,
        requiresOpenaiAuth: true,
      }),
      startChatGptLogin: async () => ({ type: "apiKey" }),
      cancelChatGptLogin: async () => ({ status: "notFound" }),
      subscribeAccountNotifications: () => () => undefined,
      stop: async () => undefined,
    });
    const store = await preferenceStore();
    const modelRequestEntered = gate();
    const allowModelResponse = gate();
    let deferModelResponse = false;
    const catalog = new ModelCatalog(
      {
        listModelRecords: async () => {
          if (!deferModelResponse) {
            return [model("account-a-model", "Account A Model", ["medium"])];
          }
          modelRequestEntered.release();
          await allowModelResponse.promise;
          return [model("account-b-model", "Account B Model", ["high"])];
        },
      },
      account,
      {
        store,
        legacyConfigCandidate: {
          mode: "explicit",
          modelId: "legacy-config",
          reasoningEffort: "medium",
        },
      },
    );

    try {
      await catalog.selectModel({
        mode: "explicit",
        modelId: "account-a-model",
        reasoningEffort: "medium",
      });
      const durableBefore = await store.read();
      const events: ModelCatalogEvent[] = [];
      catalog.subscribe((event) => events.push(event));
      deferModelResponse = true;

      const resolving = catalog.resolveRuntimeSelection();
      await modelRequestEntered.promise;
      liveAccount = {
        type: "chatgpt",
        email: "account-b@example.com",
        planType: "plus",
      };
      await account.getAccount();
      allowModelResponse.release();

      await expect(resolving).rejects.toThrow("ChatGPT authentication is required");
      expect(events).toEqual([]);
      await expect(store.read()).resolves.toEqual(durableBefore);
    } finally {
      allowModelResponse.release();
      catalog.stop();
      await account.stop();
    }
  });

  it("preserves live order while safely deduplicating model IDs and efforts", async () => {
    const account = signedInAccount();
    const appServer: ModelCatalogAppServerPort = {
      listModelRecords: vi.fn(async () => [
        model("gpt-live-z", "Exact Z label", ["high", "low", "high"]),
        model("gpt-live-a", "Exact A label", ["medium"]),
        model("gpt-live-z", "Duplicate must not replace first", ["minimal"]),
      ]),
    };
    const catalog = new ModelCatalog(appServer, account);

    await expect(catalog.listModels()).resolves.toEqual({
      models: [
        {
          id: "gpt-live-z",
          displayName: "Exact Z label",
          supportedReasoningEfforts: ["high", "low"],
        },
        {
          id: "gpt-live-a",
          displayName: "Exact A label",
          supportedReasoningEfforts: ["medium"],
        },
      ],
      selection: { mode: "automatic" },
      legacyMigrationCompleted: false,
    });
  });

  it("returns only validated visible service records without inferred names or efforts", async () => {
    const account = signedInAccount();
    const appServer: ModelCatalogAppServerPort = {
      listModelRecords: async () => [
        model("service-model", "Service-provided label", ["xhigh"]),
        model("hidden-model", "Hidden", ["low"], { hidden: true }),
        model("../unsafe", "Unsafe ID", ["low"]),
        model("valid-id", "Bad\u0000Label", ["low"]),
        model("valid-effort", "Valid", ["bad effort"]),
      ],
    };
    const catalog = new ModelCatalog(appServer, account);

    const result = await catalog.listModels();

    expect(result.models).toEqual([
      {
        id: "service-model",
        displayName: "Service-provided label",
        supportedReasoningEfforts: ["xhigh"],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("ChatGPT");
  });

  it("accepts exact public string limits and rejects malformed or over-limit strings", async () => {
    const account = signedInAccount();
    const exactModelId = `m${"a".repeat(127)}`;
    const exactEffort = `e${"b".repeat(63)}`;
    const exactLabel = "😀".repeat(160);
    const catalog = new ModelCatalog(
      {
        listModelRecords: async () => [
          model(exactModelId, exactLabel, [exactEffort]),
          model(`m${"a".repeat(128)}`, "Overlong model", ["low"]),
          model("overlong-effort", "Overlong effort", [`e${"b".repeat(64)}`]),
          model("overlong-label", "x".repeat(161), ["low"]),
          model("malformed-label", "bad\ud800label", ["low"]),
        ],
      },
      account,
    );

    await expect(catalog.listModels()).resolves.toEqual({
      models: [
        {
          id: exactModelId,
          displayName: exactLabel,
          supportedReasoningEfforts: [exactEffort],
        },
      ],
      selection: { mode: "automatic" },
      legacyMigrationCompleted: false,
    });
  });

  it("caps live models and efforts while preserving the first service values", async () => {
    const account = signedInAccount();
    const records = Array.from({ length: 257 }, (_, index) =>
      model(
        `live-${String(index).padStart(3, "0")}`,
        `Live ${index}`,
        index === 0
          ? Array.from({ length: 33 }, (__, effort) => `effort_${String(effort).padStart(2, "0")}`)
          : ["medium"],
      ),
    );
    const catalog = new ModelCatalog({ listModelRecords: async () => records }, account);

    const snapshot = await catalog.listModels();

    expect(snapshot.models).toHaveLength(256);
    expect(snapshot.models[0]).toEqual({
      id: "live-000",
      displayName: "Live 0",
      supportedReasoningEfforts: Array.from(
        { length: 32 },
        (_, effort) => `effort_${String(effort).padStart(2, "0")}`,
      ),
    });
    expect(snapshot.models.at(-1)?.id).toBe("live-255");
  });

  it("emits only selection_changed for an available explicit selection", async () => {
    const account = signedInAccount();
    const store = await preferenceStore();
    const catalog = new ModelCatalog(
      {
        listModelRecords: async () => [model("live-choice", "Live Choice", ["minimal", "medium"])],
      },
      account,
      {
        store,
        legacyConfigCandidate: {
          mode: "explicit",
          modelId: "legacy-config",
          reasoningEffort: "medium",
        },
      },
    );
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));

    await expect(
      catalog.selectModel({
        mode: "explicit",
        modelId: "live-choice",
        reasoningEffort: "minimal",
      }),
    ).resolves.toEqual({
      mode: "explicit",
      modelId: "live-choice",
      reasoningEffort: "minimal",
      available: true,
    });
    expect(events).toEqual([
      {
        kind: "selection_changed",
        selection: {
          mode: "explicit",
          modelId: "live-choice",
          reasoningEffort: "minimal",
          available: true,
        },
      },
    ]);
    await expect(store.read()).resolves.toMatchObject({
      revision: 1,
      value: {
        selection: {
          mode: "explicit",
          modelId: "live-choice",
          reasoningEffort: "minimal",
        },
        legacyMigrationCompleted: false,
      },
    });
  });

  it("prepares without side effects and commits exactly once at the captured revision", async () => {
    const account = signedInAccount();
    const store = await preferenceStore();
    const catalog = new ModelCatalog(
      { listModelRecords: async () => [model("live-choice", "Live Choice", ["medium"])] },
      account,
      {
        store,
        legacyConfigCandidate: {
          mode: "explicit",
          modelId: "legacy-config",
          reasoningEffort: "medium",
        },
      },
    );
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));

    const prepared = await catalog.prepareSelection({
      mode: "explicit",
      modelId: "live-choice",
      reasoningEffort: "medium",
    });

    expect(prepared).toEqual({
      preferenceRevision: 0,
      requested: {
        mode: "explicit",
        modelId: "live-choice",
        reasoningEffort: "medium",
      },
      resolved: { modelId: "live-choice", reasoningEffort: "medium" },
    });
    await expect(store.read()).resolves.toMatchObject({
      revision: 0,
      value: { selection: { mode: "automatic" } },
    });
    await expect(catalog.listModels()).resolves.toMatchObject({
      selection: { mode: "automatic" },
    });
    expect(events).toEqual([]);

    await expect(catalog.commitSelection(prepared)).resolves.toEqual({
      mode: "explicit",
      modelId: "live-choice",
      reasoningEffort: "medium",
      available: true,
    });
    await expect(store.read()).resolves.toMatchObject({
      revision: 1,
      value: {
        selection: {
          mode: "explicit",
          modelId: "live-choice",
          reasoningEffort: "medium",
        },
      },
    });
    expect(events).toHaveLength(1);

    const duplicate = await catalog.prepareSelection({
      mode: "explicit",
      modelId: "live-choice",
      reasoningEffort: "medium",
    });
    await catalog.commitSelection(duplicate);
    expect(events).toHaveLength(1);
  });

  it("rejects a prepared selection after another writer advances the preference revision", async () => {
    const account = signedInAccount();
    const store = await preferenceStore();
    const catalog = new ModelCatalog(
      { listModelRecords: async () => [model("live-choice", "Live Choice", ["medium"])] },
      account,
      {
        store,
        legacyConfigCandidate: {
          mode: "explicit",
          modelId: "legacy-config",
          reasoningEffort: "medium",
        },
      },
    );
    const prepared = await catalog.prepareSelection({
      mode: "explicit",
      modelId: "live-choice",
      reasoningEffort: "medium",
    });
    await store.replace(0, {
      selection: { mode: "automatic" },
      legacyMigrationCompleted: true,
    });

    await expect(catalog.commitSelection(prepared)).rejects.toMatchObject({
      code: "DOCUMENT_CONFLICT",
    });
    await expect(catalog.listModels()).resolves.toMatchObject({
      selection: { mode: "automatic" },
      legacyMigrationCompleted: true,
    });
  });

  it("migrates the first valid legacy preference once and returns the persisted backend value later", async () => {
    const account = signedInAccount();
    const store = await preferenceStore();
    const catalog = new ModelCatalog(
      {
        listModelRecords: async () => [
          model("legacy-config", "Legacy Config", ["medium"]),
          model("legacy-ui", "Legacy UI", ["high"]),
        ],
      },
      account,
      {
        store,
        legacyConfigCandidate: {
          mode: "explicit",
          modelId: "legacy-config",
          reasoningEffort: "medium",
        },
      },
    );

    await expect(
      catalog.migrateLegacyPreference({
        mode: "explicit",
        modelId: "legacy-ui",
        reasoningEffort: "high",
      }),
    ).resolves.toMatchObject({
      selection: {
        mode: "explicit",
        modelId: "legacy-ui",
        reasoningEffort: "high",
        available: true,
      },
      legacyMigrationCompleted: true,
    });

    await expect(
      catalog.migrateLegacyPreference({
        mode: "explicit",
        modelId: "legacy-config",
        reasoningEffort: "medium",
      }),
    ).resolves.toMatchObject({
      selection: {
        mode: "explicit",
        modelId: "legacy-ui",
        reasoningEffort: "high",
        available: true,
      },
      legacyMigrationCompleted: true,
    });
    await expect(store.read()).resolves.toMatchObject({ revision: 1 });
  });

  it("rejects a model or effort that the current live catalog did not provide", async () => {
    const account = signedInAccount();
    const catalog = new ModelCatalog(
      {
        listModelRecords: async () => [model("live-choice", "Live Choice", ["medium"])],
      },
      account,
    );

    await expect(
      catalog.selectModel({
        mode: "explicit",
        modelId: "invented-model",
        reasoningEffort: "medium",
      }),
    ).rejects.toThrow("Selected model is unavailable");
    await expect(
      catalog.selectModel({
        mode: "explicit",
        modelId: "live-choice",
        reasoningEffort: "invented-effort",
      }),
    ).rejects.toThrow("Selected reasoning effort is unavailable");
  });

  it("emits only model_unavailable when the selected model disappears", async () => {
    const account = signedInAccount();
    let records = [model("temporary", "Temporary", ["low"])];
    const catalog = new ModelCatalog({ listModelRecords: async () => records }, account);
    await catalog.selectModel({
      mode: "explicit",
      modelId: "temporary",
      reasoningEffort: "low",
    });
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));

    records = [model("replacement", "Replacement", ["medium"])];

    await expect(catalog.listModels()).resolves.toEqual({
      models: [
        {
          id: "replacement",
          displayName: "Replacement",
          supportedReasoningEfforts: ["medium"],
        },
      ],
      selection: { mode: "automatic" },
      legacyMigrationCompleted: false,
    });
    expect(events).toEqual([{ kind: "selection_invalidated", reason: "model_unavailable" }]);
  });

  it("emits only account_lost when logout removes model authority", async () => {
    const account = signedInAccount();
    const catalog = new ModelCatalog(
      { listModelRecords: async () => [model("live", "Live", ["medium"])] },
      account,
    );
    await catalog.selectModel({ mode: "explicit", modelId: "live", reasoningEffort: "medium" });
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));

    account.set({ status: "signed_out" });

    expect(events).toEqual([{ kind: "selection_invalidated", reason: "account_lost" }]);
  });

  it("does not apply a model-unavailable repair that finishes after logout", async () => {
    const account = signedInAccount();
    const store = await preferenceStore();
    let records = [model("temporary", "Temporary", ["low"])];
    const catalog = new ModelCatalog({ listModelRecords: async () => records }, account, {
      store,
      legacyConfigCandidate: {
        mode: "explicit",
        modelId: "legacy-config",
        reasoningEffort: "medium",
      },
    });
    await catalog.selectModel({
      mode: "explicit",
      modelId: "temporary",
      reasoningEffort: "low",
    });
    records = [model("replacement", "Replacement", ["medium"])];
    const replacementEntered = gate();
    const allowReplacement = gate();
    const replaceRecoverably = store.replaceRecoverably.bind(store);
    vi.spyOn(store, "replaceRecoverably").mockImplementation(async (revision, value) => {
      replacementEntered.release();
      await allowReplacement.promise;
      return replaceRecoverably(revision, value);
    });
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));

    const listing = catalog.listModels();
    await replacementEntered.promise;
    account.set({ status: "signed_out" });
    allowReplacement.release();

    await expect(listing).rejects.toThrow("ChatGPT authentication is required");
    expect(events).toEqual([{ kind: "selection_invalidated", reason: "account_lost" }]);
    await expect(store.read()).resolves.toMatchObject({
      revision: 3,
      value: {
        selection: {
          mode: "explicit",
          modelId: "temporary",
          reasoningEffort: "low",
        },
        legacyMigrationCompleted: false,
      },
    });
  });

  it("does not apply a legacy migration that finishes after logout", async () => {
    const account = signedInAccount();
    const store = await preferenceStore();
    const catalog = new ModelCatalog(
      { listModelRecords: async () => [model("legacy-ui", "Legacy UI", ["high"])] },
      account,
      {
        store,
        legacyConfigCandidate: {
          mode: "explicit",
          modelId: "legacy-config",
          reasoningEffort: "medium",
        },
      },
    );
    await catalog.listModels();
    const migrationEntered = gate();
    const allowMigration = gate();
    const migrateLegacyOnceRecoverably = store.migrateLegacyOnceRecoverably.bind(store);
    vi.spyOn(store, "migrateLegacyOnceRecoverably").mockImplementation(async (revision, input) => {
      migrationEntered.release();
      await allowMigration.promise;
      return migrateLegacyOnceRecoverably(revision, input);
    });
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));

    const migrating = catalog.migrateLegacyPreference({
      mode: "explicit",
      modelId: "legacy-ui",
      reasoningEffort: "high",
    });
    await migrationEntered.promise;
    account.set({ status: "signed_out" });
    allowMigration.release();

    await expect(migrating).rejects.toThrow("ChatGPT authentication is required");
    expect(events).toEqual([{ kind: "selection_invalidated", reason: "account_lost" }]);
    await expect(store.read()).resolves.toMatchObject({
      revision: 2,
      value: {
        selection: { mode: "automatic" },
        legacyMigrationCompleted: false,
      },
    });
  });

  it("restores migration when logout occurs after durable verification but before state application", async () => {
    let snapshot: AccountSnapshot = { status: "signed_in", auth: "chatgpt" };
    const listeners = new Set<(next: AccountSnapshot) => void>();
    const finalApplyEntered = gate();
    const allowFinalApply = gate();
    let accountReads = 0;
    const account: ModelCatalogAccountPort = {
      getAccount: async () => {
        accountReads += 1;
        if (accountReads === 5) {
          finalApplyEntered.release();
          await allowFinalApply.promise;
        }
        return snapshot;
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const store = await preferenceStore();
    const catalog = new ModelCatalog(
      { listModelRecords: async () => [model("legacy-ui", "Legacy UI", ["high"])] },
      account,
      {
        store,
        legacyConfigCandidate: {
          mode: "explicit",
          modelId: "legacy-config",
          reasoningEffort: "medium",
        },
      },
    );
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));

    const migrating = catalog.migrateLegacyPreference({
      mode: "explicit",
      modelId: "legacy-ui",
      reasoningEffort: "high",
    });
    await finalApplyEntered.promise;
    snapshot = { status: "signed_out" };
    for (const listener of listeners) listener(snapshot);
    allowFinalApply.release();

    await expect(migrating).rejects.toThrow("ChatGPT authentication is required");
    expect(events).toEqual([]);
    await expect(store.read()).resolves.toMatchObject({
      revision: 2,
      value: {
        selection: { mode: "automatic" },
        legacyMigrationCompleted: false,
      },
    });
  });

  it("does not apply a prepared selection whose persistence finishes after logout", async () => {
    const account = signedInAccount();
    const store = await preferenceStore();
    const catalog = new ModelCatalog(
      { listModelRecords: async () => [model("live", "Live", ["medium"])] },
      account,
      {
        store,
        legacyConfigCandidate: {
          mode: "explicit",
          modelId: "legacy-config",
          reasoningEffort: "medium",
        },
      },
    );
    await catalog.listModels();
    const prepared = await catalog.prepareSelection({
      mode: "explicit",
      modelId: "live",
      reasoningEffort: "medium",
    });
    const replacementEntered = gate();
    const allowReplacement = gate();
    const replaceRecoverably = store.replaceRecoverably.bind(store);
    vi.spyOn(store, "replaceRecoverably").mockImplementation(async (revision, value) => {
      replacementEntered.release();
      await allowReplacement.promise;
      return replaceRecoverably(revision, value);
    });
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));

    const committing = catalog.commitSelection(prepared);
    await replacementEntered.promise;
    account.set({ status: "signed_out" });
    allowReplacement.release();

    await expect(committing).rejects.toThrow("ChatGPT authentication is required");
    expect(events).toEqual([{ kind: "selection_invalidated", reason: "account_lost" }]);
    await expect(store.read()).resolves.toMatchObject({
      revision: 2,
      value: {
        selection: { mode: "automatic" },
        legacyMigrationCompleted: false,
      },
    });
  });

  it("does not let compensation overwrite a later preference writer", async () => {
    const account = signedInAccount();
    const store = await preferenceStore();
    const catalog = new ModelCatalog(
      { listModelRecords: async () => [model("live", "Live", ["medium"])] },
      account,
      {
        store,
        legacyConfigCandidate: {
          mode: "explicit",
          modelId: "legacy-config",
          reasoningEffort: "medium",
        },
      },
    );
    await catalog.listModels();
    const prepared = await catalog.prepareSelection({
      mode: "explicit",
      modelId: "live",
      reasoningEffort: "medium",
    });
    const forwardCommitted = gate();
    const allowForwardReturn = gate();
    const replaceRecoverably = store.replaceRecoverably.bind(store);
    vi.spyOn(store, "replaceRecoverably").mockImplementation(async (revision, value) => {
      const update = await replaceRecoverably(revision, value);
      forwardCommitted.release();
      await allowForwardReturn.promise;
      return update;
    });

    const committing = catalog.commitSelection(prepared);
    await forwardCommitted.promise;
    account.set({ status: "signed_out" });
    await store.replace(1, {
      selection: { mode: "automatic" },
      legacyMigrationCompleted: true,
    });
    allowForwardReturn.release();

    await expect(committing).rejects.toMatchObject({ code: "DOCUMENT_CONFLICT" });
    await expect(store.read()).resolves.toMatchObject({
      revision: 2,
      value: {
        selection: { mode: "automatic" },
        legacyMigrationCompleted: true,
      },
    });
  });

  it("invalidates when a completed migration refresh discovers that the selected model disappeared", async () => {
    const account = signedInAccount();
    const store = await preferenceStore();
    let records = [model("legacy-ui", "Legacy UI", ["high"])];
    const catalog = new ModelCatalog({ listModelRecords: async () => records }, account, {
      store,
      legacyConfigCandidate: {
        mode: "explicit",
        modelId: "legacy-config",
        reasoningEffort: "medium",
      },
    });
    await catalog.migrateLegacyPreference({
      mode: "explicit",
      modelId: "legacy-ui",
      reasoningEffort: "high",
    });
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));
    records = [model("replacement", "Replacement", ["medium"])];

    await expect(catalog.migrateLegacyPreference(null)).resolves.toMatchObject({
      selection: { mode: "automatic" },
      legacyMigrationCompleted: true,
    });
    expect(events).toEqual([{ kind: "selection_invalidated", reason: "model_unavailable" }]);
  });

  it("supports an explicit return to automatic selection", async () => {
    const account = signedInAccount();
    const catalog = new ModelCatalog(
      { listModelRecords: async () => [model("live", "Live", ["low"])] },
      account,
    );
    await catalog.selectModel({ mode: "explicit", modelId: "live", reasoningEffort: "low" });

    await expect(catalog.selectModel({ mode: "automatic" })).resolves.toEqual({
      mode: "automatic",
    });
  });

  it("fails a catalog race closed when the account logs out", async () => {
    const account = signedInAccount();
    let release!: (records: Model[]) => void;
    const records = new Promise<Model[]>((resolve) => {
      release = resolve;
    });
    const catalog = new ModelCatalog({ listModelRecords: () => records }, account);

    const listing = catalog.listModels();
    account.set({ status: "signed_out" });
    release([model("late", "Late", ["low"])]);

    await expect(listing).rejects.toThrow("ChatGPT authentication is required");
    await expect(
      catalog.selectModel({ mode: "explicit", modelId: "late", reasoningEffort: "low" }),
    ).rejects.toThrow("ChatGPT authentication is required");
  });

  it("does not mutate or invalidate from a cancelled late runtime-selection refresh", async () => {
    const account = signedInAccount();
    let releaseLate!: (records: Model[]) => void;
    const lateRecords = new Promise<Model[]>((resolve) => {
      releaseLate = resolve;
    });
    let call = 0;
    const catalog = new ModelCatalog(
      {
        listModelRecords: async () => {
          call += 1;
          if (call === 1) return [model("selected", "Selected", ["xhigh"])];
          if (call === 2) return lateRecords;
          return [model("selected", "Selected", ["xhigh"])];
        },
      },
      account,
    );
    await catalog.selectModel({
      mode: "explicit",
      modelId: "selected",
      reasoningEffort: "xhigh",
    });
    const events: ModelCatalogEvent[] = [];
    catalog.subscribe((event) => events.push(event));
    const controller = new AbortController();

    const resolving = catalog.resolveRuntimeSelection({ signal: controller.signal });
    await vi.waitFor(() => expect(call).toBe(2));
    controller.abort();
    releaseLate([model("replacement", "Replacement", ["medium"])]);

    await expect(resolving).rejects.toMatchObject({ name: "AbortError" });
    expect(events).toEqual([]);
    await expect(catalog.listModels()).resolves.toMatchObject({
      selection: {
        mode: "explicit",
        modelId: "selected",
        reasoningEffort: "xhigh",
      },
    });
    expect(events).toEqual([]);
  });
});
