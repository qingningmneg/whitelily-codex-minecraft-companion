import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isValidModelApiKey,
  ModelApiKeyStore,
  type SecretCipher,
} from "../../src/config/modelApiKeyStore.js";

const cleanups: Array<() => Promise<void>> = [];

const reverseCipher: SecretCipher = {
  encrypt: (plaintext) => Buffer.from([...plaintext].reverse().join(""), "utf8"),
  decrypt: (payload) => [...payload.toString("utf8")].reverse().join(""),
};

async function temporaryStore(
  options: {
    cipher?: SecretCipher;
    maximumBytes?: number;
  } = {},
): Promise<{ store: ModelApiKeyStore; directory: string }> {
  const directory = await mkdtemp(join(tmpdir(), "whitelily-api-key-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return {
    directory,
    store: new ModelApiKeyStore({
      directory,
      cipher: options.cipher ?? reverseCipher,
      ...(options.maximumBytes === undefined ? {} : { maximumBytes: options.maximumBytes }),
    }),
  };
}

afterEach(async () => {
  await Promise.allSettled(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe("ModelApiKeyStore", () => {
  it("never writes the plaintext key to disk", async () => {
    const { store } = await temporaryStore();
    const apiKey = "sk-test-deepseek-0123456789";

    await store.write(apiKey);

    const payload = await readFile(store.path, "utf8");
    expect(payload).not.toContain(apiKey);
    await expect(store.read()).resolves.toBe(apiKey);
  });

  it("reports no key when nothing has been stored", async () => {
    const { store } = await temporaryStore();

    await expect(store.read()).resolves.toBeUndefined();
  });

  it("forgets a key that was removed", async () => {
    const { store } = await temporaryStore();
    await store.write("sk-test-deepseek-0123456789");

    await store.clear();

    await expect(store.read()).resolves.toBeUndefined();
  });

  it("fails closed when the cipher cannot decrypt the file", async () => {
    const { store } = await temporaryStore({ cipher: reverseCipher });
    await store.write("sk-test-deepseek-0123456789");

    const other = new ModelApiKeyStore({
      directory: join(store.path, ".."),
      cipher: {
        encrypt: (plaintext) => Buffer.from(plaintext, "utf8"),
        decrypt: () => {
          throw new Error("dpapi unavailable");
        },
      },
    });

    await expect(other.read()).resolves.toBeUndefined();
  });

  it("fails closed for an oversized key file", async () => {
    const { store, directory } = await temporaryStore({ maximumBytes: 64 });
    await writeFile(join(directory, "model-provider.key"), Buffer.alloc(65, 7));

    await expect(store.read()).resolves.toBeUndefined();
  });

  it("rejects a key that is not a plain provider token", async () => {
    const { store } = await temporaryStore();

    await expect(store.write("sk-deepseek\nsecond-line")).rejects.toThrow(/invalid/u);
    await expect(store.write("short")).rejects.toThrow(/invalid/u);
  });

  it("treats a stored non-token as no key at all", async () => {
    const { store, directory } = await temporaryStore();
    await writeFile(join(directory, "model-provider.key"), Buffer.from("has space here", "utf8"));

    await expect(store.read()).resolves.toBeUndefined();
  });
});

describe("isValidModelApiKey", () => {
  it("accepts a deepseek style token and rejects free text", () => {
    expect(isValidModelApiKey("sk-test-0123456789abcdef")).toBe(true);
    expect(isValidModelApiKey("sk 0123456789abcdef")).toBe(false);
    expect(isValidModelApiKey(42)).toBe(false);
  });
});
