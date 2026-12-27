import { describe, expect, it } from "vitest";
import {
  createSafeStorageCipher,
  shouldLoadProviderApiKey,
  withModelProviderApiKey,
  type SafeStoragePort,
} from "./modelProviderApiKey.js";

function fakeSafeStorage(available = true): SafeStoragePort {
  // Stands in for DPAPI: reversible, but not the plaintext on disk.
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plaintext) => Buffer.from([...plaintext].reverse().join(""), "utf8"),
    decryptString: (payload) => [...payload.toString("utf8")].reverse().join(""),
  };
}

describe("createSafeStorageCipher", () => {
  it("round-trips a key through the injected safeStorage port", () => {
    const cipher = createSafeStorageCipher(fakeSafeStorage());

    const payload = cipher.encrypt("sk-test-deepseek-0123456789");

    expect(payload.toString("utf8")).not.toContain("sk-deepseek");
    expect(cipher.decrypt(payload)).toBe("sk-test-deepseek-0123456789");
  });

  it("surfaces a failing decrypt so the store can fail closed", () => {
    const cipher = createSafeStorageCipher({
      ...fakeSafeStorage(),
      decryptString: () => {
        throw new Error("dpapi unavailable");
      },
    });

    expect(() => cipher.decrypt(Buffer.from("dpapi:x", "utf8"))).toThrow(/dpapi/u);
  });
});

describe("shouldLoadProviderApiKey", () => {
  it("loads a key only for the key-based provider with working encryption", () => {
    expect(shouldLoadProviderApiKey({ providerId: "deepseek", encryptionAvailable: true })).toBe(
      true,
    );
    expect(shouldLoadProviderApiKey({ providerId: "deepseek", encryptionAvailable: false })).toBe(
      false,
    );
    expect(shouldLoadProviderApiKey({ providerId: "openai", encryptionAvailable: true })).toBe(
      false,
    );
  });
});

describe("withModelProviderApiKey", () => {
  it("adds the credential without mutating the caller's environment", () => {
    const base = { PATH: "C:\\Windows" };

    const next = withModelProviderApiKey(base, "sk-test-deepseek-0123456789");

    expect(next.DEEPSEEK_API_KEY).toBe("sk-test-deepseek-0123456789");
    expect(base).toEqual({ PATH: "C:\\Windows" });
  });

  it("never invents a credential when no key is stored", () => {
    const next = withModelProviderApiKey({ PATH: "C:\\Windows" }, undefined);

    expect(next).toEqual({ PATH: "C:\\Windows" });
    expect("DEEPSEEK_API_KEY" in next).toBe(false);
  });

  it("overrides an inherited DEEPSEEK_API_KEY with the stored one", () => {
    const next = withModelProviderApiKey(
      { DEEPSEEK_API_KEY: "sk-test-inherited-0000000000" },
      "sk-test-stored-0123456789",
    );

    expect(next.DEEPSEEK_API_KEY).toBe("sk-test-stored-0123456789");
  });
});
