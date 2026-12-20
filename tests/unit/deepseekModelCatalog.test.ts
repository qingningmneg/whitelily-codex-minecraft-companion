import { describe, expect, it, vi } from "vitest";
import type { AccountSnapshot } from "../../src/codex/accountService.js";
import { DEEPSEEK_MODEL_RECORDS } from "../../src/codex/deepseekModels.js";
import type { Model } from "../../src/codex/generated/v2/Model.js";
import {
  ModelCatalog,
  type ModelCatalogAppServerPort,
  type ModelCatalogProviderPort,
} from "../../src/codex/modelCatalog.js";

function signedOutAccount(first: AccountSnapshot = { status: "signed_out" }) {
  let snapshot = first;
  const listeners = new Set<(next: AccountSnapshot) => void>();
  return {
    getAccount: async () => snapshot,
    subscribe: (listener: (next: AccountSnapshot) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: AccountSnapshot) {
      snapshot = next;
      for (const listener of listeners) listener(next);
    },
  };
}

function liveCatalog(records: readonly Model[] = []) {
  return {
    listModelRecords: vi.fn(async () => records),
  } satisfies ModelCatalogAppServerPort;
}

const deepSeekProvider: ModelCatalogProviderPort = {
  id: "deepseek",
  records: () => DEEPSEEK_MODEL_RECORDS,
};

const openAiProvider: ModelCatalogProviderPort = {
  id: "openai",
  records: () => [],
};

describe("ModelCatalog with a key-based provider", () => {
  it("lists the reviewed DeepSeek models without a ChatGPT account", async () => {
    const appServer = liveCatalog();
    const catalog = new ModelCatalog(appServer, signedOutAccount(), undefined, deepSeekProvider);

    const snapshot = await catalog.listModels();

    expect(snapshot.models.map((entry) => entry.id)).toEqual([
      "deepseek-chat",
      "deepseek-reasoner",
    ]);
    expect(snapshot.selection).toEqual({ mode: "automatic" });
    expect(appServer.listModelRecords).not.toHaveBeenCalled();
  });

  it("selects an explicit DeepSeek model and its reasoning effort", async () => {
    const catalog = new ModelCatalog(
      liveCatalog(),
      signedOutAccount(),
      undefined,
      deepSeekProvider,
    );

    const selection = await catalog.selectModel({
      mode: "explicit",
      modelId: "deepseek-reasoner",
      reasoningEffort: "high",
    });

    expect(selection).toMatchObject({
      mode: "explicit",
      modelId: "deepseek-reasoner",
      reasoningEffort: "high",
    });
  });

  it("rejects a model that DeepSeek does not serve", async () => {
    const catalog = new ModelCatalog(
      liveCatalog(),
      signedOutAccount(),
      undefined,
      deepSeekProvider,
    );

    await expect(
      catalog.selectModel({ mode: "explicit", modelId: "gpt-5.1", reasoningEffort: "high" }),
    ).rejects.toThrow("Selected model is unavailable");
  });

  it("keeps the ChatGPT account gate for the OpenAI provider", async () => {
    const appServer = liveCatalog();
    const catalog = new ModelCatalog(appServer, signedOutAccount(), undefined, openAiProvider);

    await expect(catalog.listModels()).rejects.toThrow("ChatGPT authentication is required");
  });

  it("keeps the account gate when no provider is injected", async () => {
    const catalog = new ModelCatalog(liveCatalog(), signedOutAccount());

    await expect(catalog.listModels()).rejects.toThrow("ChatGPT authentication is required");
  });
});
