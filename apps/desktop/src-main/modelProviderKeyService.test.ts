import { describe, expect, it, vi } from "vitest";
import type { ModelApiKeyStore } from "../../../src/config/modelApiKeyStore.js";
import { createModelProviderKeyService } from "./modelProviderKeyService.js";

const KEY = "sk-test-deepseek-0123456789";

function memoryStore(
  initial?: string,
): ModelApiKeyStore & { readonly value: () => string | undefined } {
  let current = initial;
  return {
    get path() {
      return "";
    },
    read: async () => current,
    write: async (apiKey: string) => {
      current = apiKey;
    },
    clear: async () => {
      current = undefined;
    },
    value: () => current,
  } as unknown as ModelApiKeyStore & { readonly value: () => string | undefined };
}

describe("createModelProviderKeyService", () => {
  it("reports availability without leaking the key", async () => {
    const service = createModelProviderKeyService({
      store: memoryStore(KEY),
      encryptionAvailable: () => true,
    });

    await expect(service.read()).resolves.toEqual({ configured: true, available: true });
  });

  it("reports no key when encryption is unavailable instead of failing", async () => {
    const service = createModelProviderKeyService({
      store: memoryStore(KEY),
      encryptionAvailable: () => false,
    });

    await expect(service.read()).resolves.toEqual({ configured: false, available: false });
  });

  it("rejects a write if safe storage becomes unavailable after rendering", async () => {
    const store = memoryStore();
    const service = createModelProviderKeyService({ store, encryptionAvailable: () => false });
    await expect(service.set(KEY)).rejects.toThrow("secure key storage unavailable");
    expect(store.value()).toBeUndefined();
  });

  it("stores the key and hands it to the next spawn", async () => {
    const store = memoryStore();
    const onKeyChanged = vi.fn();
    const service = createModelProviderKeyService({
      store,
      encryptionAvailable: () => true,
      onKeyChanged,
    });

    await expect(service.set(KEY)).resolves.toEqual({ configured: true, available: true });
    expect(store.value()).toBe(KEY);
    expect(onKeyChanged).toHaveBeenCalledWith(KEY);
  });

  it("clears the key and tells the next spawn to forget it", async () => {
    const store = memoryStore(KEY);
    const onKeyChanged = vi.fn();
    const service = createModelProviderKeyService({
      store,
      encryptionAvailable: () => true,
      onKeyChanged,
    });

    await expect(service.clear()).resolves.toEqual({ configured: false, available: true });
    expect(store.value()).toBeUndefined();
    expect(onKeyChanged).toHaveBeenCalledWith(undefined);
  });
});
