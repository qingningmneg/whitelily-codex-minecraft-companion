import type { SecretCipher } from "../../../src/config/modelApiKeyStore.js";

/** The four `electron.safeStorage` calls this module needs; injected for tests. */
export interface SafeStoragePort {
  isEncryptionAvailable(): boolean;
  encryptString(plaintext: string): Buffer;
  decryptString(payload: Buffer): string;
}

export type ModelProviderId = import("../src/desktopApi.js").DesktopModelProviderId;

/**
 * `safeStorage` is only usable once Electron is ready and, on Windows, once
 * DPAPI is actually available. Every failure path here means "no key", never a
 * startup error: an unavailable cipher must not brick the app.
 */
export function createSafeStorageCipher(port: SafeStoragePort): SecretCipher {
  return {
    encrypt: (plaintext) => port.encryptString(plaintext),
    decrypt: (payload) => port.decryptString(payload),
  };
}

/**
 * Decides whether a stored provider key is even relevant.
 *
 * The account-bound ChatGPT provider authenticates through its login flow, so a
 * leftover DeepSeek key must never be handed to it.
 */
export function shouldLoadProviderApiKey(input: {
  readonly providerId: ModelProviderId;
  readonly encryptionAvailable: boolean;
}): boolean {
  return input.providerId === "deepseek" && input.encryptionAvailable;
}

/**
 * Adds the DeepSeek credential to a child environment without mutating the
 * caller's object, and leaves an environment untouched when no key is stored.
 */
export function withModelProviderApiKey(
  environment: Readonly<NodeJS.ProcessEnv>,
  apiKey: string | undefined,
): NodeJS.ProcessEnv {
  if (apiKey === undefined) return { ...environment };
  return { ...environment, DEEPSEEK_API_KEY: apiKey };
}
