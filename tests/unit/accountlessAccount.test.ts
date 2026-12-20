import { describe, expect, it, vi } from "vitest";
import type { AccountSnapshot } from "../../src/codex/accountService.js";
import {
  createAccountlessAccount,
  type AccountServicePort,
} from "../../src/desktop/accountlessAccount.js";

function failingAccount(): AccountServicePort & { readonly stopped: () => boolean } {
  let stopped = false;
  const account = {
    getAccount: vi.fn(async (): Promise<AccountSnapshot> => {
      throw new Error("ACCOUNT_OPERATION_FAILED");
    }),
    startChatGptLogin: vi.fn(async () => {
      throw new Error("ACCOUNT_OPERATION_FAILED");
    }),
    cancelChatGptLogin: vi.fn(async (): Promise<AccountSnapshot> => {
      throw new Error("ACCOUNT_OPERATION_FAILED");
    }),
    subscribe: vi.fn(() => () => undefined),
    stop: vi.fn(async () => {
      stopped = true;
    }),
    stopped: () => stopped,
  };
  return account;
}

describe("createAccountlessAccount", () => {
  it("reports a stable signed-out status instead of surfacing the failing endpoint", async () => {
    const wrapped = createAccountlessAccount(failingAccount());

    await expect(wrapped.getAccount()).resolves.toEqual({ status: "signed_out" });
  });

  it("never starts a ChatGPT login for a provider without an account", async () => {
    const wrapped = createAccountlessAccount(failingAccount());

    await expect(wrapped.startChatGptLogin()).rejects.toThrow("ACCOUNT_LOGIN_UNAVAILABLE");
  });

  it("keeps account listeners inert and still stops the real service", async () => {
    const account = failingAccount();
    const wrapped = createAccountlessAccount(account);

    const unsubscribe = wrapped.subscribe(() => undefined);
    unsubscribe();
    await wrapped.stop();

    expect(account.subscribe).not.toHaveBeenCalled();
    expect(account.stopped()).toBe(true);
  });
});
