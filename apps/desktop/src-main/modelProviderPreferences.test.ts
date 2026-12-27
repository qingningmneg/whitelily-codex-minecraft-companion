// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createModelProviderPreferences, providerEnvironment } from "./modelProviderPreferences.js";

describe("desktop model provider preference", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "whitelily-provider-test-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("keeps the current launch fixed and only records a non-secret ID for the next launch", async () => {
    const env = { WHITELILY_MODEL_PROVIDER: "chatgpt", DEEPSEEK_API_KEY: "test-private-value" };
    const service = await createModelProviderPreferences(root, env);
    expect(await service.read()).toMatchObject({
      current: "openai",
      next: "openai",
      revision: 0,
      localReady: false,
    });
    expect(await service.set({ expectedRevision: 0, provider: "deepseek" })).toMatchObject({
      current: "openai",
      next: "deepseek",
      revision: 1,
    });
    expect(service.current).toBe("openai");
    await expect(service.set({ expectedRevision: 0, provider: "local" })).rejects.toThrow();
    const raw = await readFile(join(root, "model-provider.json"), "utf8");
    expect(JSON.parse(raw).value).toEqual({ provider: "deepseek" });
    expect(raw).not.toContain("test-private-value");
    expect((await createModelProviderPreferences(root, env)).current).toBe("deepseek");
  });

  it("reports local availability only with both files, and preserves local mode when one disappears", async () => {
    const service = await createModelProviderPreferences(root, {
      WHITELILY_MODEL_PROVIDER: "local",
    });
    expect(service.current).toBe("local");
    const local = join(root, "local-model");
    const module = join(local, "node_modules", "node-llama-cpp");
    await mkdir(module, { recursive: true });
    await writeFile(join(local, "Qwen3-8B.gguf"), "test");
    expect((await service.read()).localReady).toBe(false);
    await writeFile(join(module, "package.json"), "{}");
    expect((await service.read()).localReady).toBe(true);
    await service.set({ provider: "local", expectedRevision: 0 });
    await rm(join(module, "package.json"));
    expect(await (await createModelProviderPreferences(root, {})).read()).toMatchObject({
      current: "local",
      localReady: false,
    });
  });

  it.each(["openai", "local"] as const)(
    "strips every inherited DeepSeek key variant from %s",
    (provider) => {
      const env = {
        Path: "test",
        DEEPSEEK_API_KEY: "secret1",
        deepseek_api_key: "secret2",
        Whitelily_Model_Provider: "deepseek",
      };
      expect(providerEnvironment(env, provider)).toEqual({
        Path: "test",
        WHITELILY_MODEL_PROVIDER: provider,
      });
      expect(env.DEEPSEEK_API_KEY).toBe("secret1");
    },
  );
  it.each(["x", "     invalid     ", "test-key\r\n", "x".repeat(513)])(
    "keeps invalid environment credentials out of the catalog and child process",
    async (invalid) => {
      const env = { deepseek_api_key: invalid };
      const service = await createModelProviderPreferences(root, env);
      expect((await service.read()).hasEnvironmentKey).toBe(false);
      expect(providerEnvironment(env, "deepseek")).toEqual({
        WHITELILY_MODEL_PROVIDER: "deepseek",
      });
    },
  );

  it("recognizes an environment credential accepted by the model client", async () => {
    const service = await createModelProviderPreferences(root, { deepseek_api_key: "inherited" });
    expect((await service.read()).hasEnvironmentKey).toBe(true);
  });

  it("normalizes a DeepSeek-only inherited key without duplicating it", () => {
    expect(providerEnvironment({ deepseek_api_key: "inherited" }, "deepseek")).toEqual({
      WHITELILY_MODEL_PROVIDER: "deepseek",
      DEEPSEEK_API_KEY: "inherited",
    });
  });
});
