import type { ModelApiKeyStore } from "../../../src/config/modelApiKeyStore.js";

export interface ModelProviderKeyStatus {
  readonly configured: boolean;
  readonly available: boolean;
}

export interface ModelProviderKeyService {
  read(): Promise<ModelProviderKeyStatus>;
  set(apiKey: string): Promise<ModelProviderKeyStatus>;
  clear(): Promise<ModelProviderKeyStatus>;
}

/**
 * The IPC-facing view of the stored key. The key never travels back to the
 * renderer: only "configured" and "available" do.
 */
export function createModelProviderKeyService(options: {
  readonly store: ModelApiKeyStore;
  readonly encryptionAvailable: () => boolean;
  /** Applies the new credential to the next child spawn. */
  readonly onKeyChanged?: (apiKey: string | undefined) => void;
}): ModelProviderKeyService {
  const status = async (): Promise<ModelProviderKeyStatus> => {
    if (!options.encryptionAvailable()) return { configured: false, available: false };
    const apiKey = await options.store.read();
    return { configured: apiKey !== undefined, available: true };
  };
  const publish = (apiKey: string | undefined): void => {
    options.onKeyChanged?.(apiKey);
  };
  return {
    read: status,
    set: async (apiKey: string): Promise<ModelProviderKeyStatus> => {
      if (!options.encryptionAvailable()) throw new Error("secure key storage unavailable");
      await options.store.write(apiKey);
      publish(apiKey);
      return status();
    },
    clear: async (): Promise<ModelProviderKeyStatus> => {
      await options.store.clear();
      publish(undefined);
      return status();
    },
  };
}
