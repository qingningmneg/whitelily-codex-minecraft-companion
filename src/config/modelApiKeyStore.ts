import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

/**
 * A provider key such as a DeepSeek `sk-...` token. It is constrained to
 * printable ASCII without whitespace so a pasted line break or an accidental
 * multi-line paste can never reach the child environment.
 */
const API_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,512}$/u;

const DEFAULT_FILE_NAME = "model-provider.key";
const DEFAULT_MAXIMUM_BYTES = 8 * 1024;

export interface SecretCipher {
  encrypt(plaintext: string): Buffer;
  decrypt(payload: Buffer): string;
}

export interface ModelApiKeyStoreOptions {
  /** Directory that owns the key file; already an application-owned path. */
  readonly directory: string;
  /**
   * Windows DPAPI / Electron `safeStorage` in production, a fake in tests.
   * The store never touches plaintext on disk.
   */
  readonly cipher: SecretCipher;
  readonly fileName?: string;
  readonly maximumBytes?: number;
}

export function isValidModelApiKey(value: unknown): value is string {
  return typeof value === "string" && API_KEY_PATTERN.test(value);
}

/**
 * Persists a single provider API key as ciphertext.
 *
 * Every read is fail-closed: a missing, oversized, truncated, or undecryptable
 * file yields `undefined` instead of throwing, so a damaged key file degrades to
 * "no key configured" rather than breaking startup.
 */
export class ModelApiKeyStore {
  readonly #path: string;
  readonly #cipher: SecretCipher;
  readonly #maximumBytes: number;

  constructor(options: ModelApiKeyStoreOptions) {
    if (!isAbsolute(options.directory)) {
      throw new Error("model API key directory must be absolute");
    }
    const fileName = options.fileName ?? DEFAULT_FILE_NAME;
    if (!/^[A-Za-z0-9._-]{1,64}$/u.test(fileName)) {
      throw new Error("model API key file name is invalid");
    }
    const maximumBytes = options.maximumBytes ?? DEFAULT_MAXIMUM_BYTES;
    if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 64) {
      throw new Error("model API key byte budget is invalid");
    }
    this.#path = join(options.directory, fileName);
    this.#cipher = options.cipher;
    this.#maximumBytes = maximumBytes;
  }

  get path(): string {
    return this.#path;
  }

  async read(): Promise<string | undefined> {
    let payload: Buffer;
    try {
      payload = await readFile(this.#path);
    } catch {
      return undefined;
    }
    if (payload.length === 0 || payload.length > this.#maximumBytes) return undefined;
    let plaintext: string;
    try {
      plaintext = this.#cipher.decrypt(payload);
    } catch {
      return undefined;
    }
    return isValidModelApiKey(plaintext) ? plaintext : undefined;
  }

  async write(apiKey: string): Promise<void> {
    if (!isValidModelApiKey(apiKey)) {
      throw new Error("model API key is invalid");
    }
    const payload = this.#cipher.encrypt(apiKey);
    if (payload.length > this.#maximumBytes) {
      throw new Error("model API key payload exceeds the byte budget");
    }
    await mkdir(dirname(this.#path), { recursive: true });
    const staging = `${this.#path}.staging`;
    await writeFile(staging, payload, { mode: 0o600 });
    try {
      await rename(staging, this.#path);
    } catch (error) {
      await rm(staging, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async clear(): Promise<void> {
    await rm(this.#path, { force: true });
  }
}
