import { describe, expect, it, vi } from "vitest";
import { requiresChatGptLogin } from "./onboardingLoginGate.js";

describe("requiresChatGptLogin", () => {
  it("never asks a signed-in account to sign in again", async () => {
    const probe = vi.fn(async () => ({ models: [] }));

    await expect(requiresChatGptLogin({ status: "signed_in" }, probe)).resolves.toBe(false);
    expect(probe).not.toHaveBeenCalled();
  });

  it("skips the login step when the provider serves a catalog without an account", async () => {
    const probe = vi.fn(async () => ({ models: [{ id: "deepseek-chat" }] }));

    await expect(requiresChatGptLogin({ status: "signed_out" }, probe)).resolves.toBe(false);
  });

  it("keeps the login step when an account-bound provider serves no catalog", async () => {
    const probe = vi.fn(async () => ({ models: [] }));

    await expect(requiresChatGptLogin({ status: "signed_out" }, probe)).resolves.toBe(true);
  });

  it("keeps the login step when the catalog probe fails", async () => {
    const probe = vi.fn(async () => {
      throw new Error("ChatGPT authentication is required");
    });

    await expect(requiresChatGptLogin({ status: "signed_out" }, probe)).resolves.toBe(true);
  });
});
