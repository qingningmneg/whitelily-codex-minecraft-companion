import type { AccountSnapshot, LoginAttempt } from "../codex/accountService.js";

export interface AccountServicePort {
  getAccount(): Promise<AccountSnapshot>;
  startChatGptLogin(): Promise<LoginAttempt>;
  cancelChatGptLogin(attemptId: string): Promise<AccountSnapshot>;
  subscribe(listener: (snapshot: AccountSnapshot) => void): () => void;
  stop(): Promise<void>;
}

const SIGNED_OUT: AccountSnapshot = Object.freeze({ status: "signed_out" });

/**
 * A key-based provider such as DeepSeek has no account at all, so the Codex
 * account endpoint fails for reasons that mean nothing to the user. Reporting a
 * stable signed-out status keeps onboarding and settings usable, while the real
 * service still owns lifecycle cleanup.
 */
export function createAccountlessAccount<T extends AccountServicePort>(
  account?: T,
): AccountServicePort {
  return Object.freeze({
    getAccount: async (): Promise<AccountSnapshot> => SIGNED_OUT,
    startChatGptLogin: async (): Promise<LoginAttempt> => {
      throw new Error("ACCOUNT_LOGIN_UNAVAILABLE");
    },
    cancelChatGptLogin: async (): Promise<AccountSnapshot> => SIGNED_OUT,
    subscribe: (): (() => void) => () => undefined,
    stop: async () => {
      await account?.stop();
    },
  });
}
