import { describe, expect, it, vi, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG_TOML } from "../../src/config/defaultConfig.js";
import { createDefaultDesktopChildServices } from "../../src/desktop/childMain.js";
import {
  resolveModelProvider,
  createCodexAppServerSpawnSpec,
} from "../../src/codex/jsonRpcProcess.js";
import { ModelPreferenceStore } from "../../src/codex/modelPreferenceStore.js";

import { ChatCompletionClient } from "../../src/codex/chatCompletionClient.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import { CodexAppServerClient } from "../../src/codex/appServerClient.js";
import { LocalInference } from "../../src/codex/localInference.js";
import { MineflayerAdapter } from "../../src/minecraft/mineflayerAdapter.js";
import { McpLifecycle, createRuntimeFacade } from "../../src/app.js";
import { deriveSaveProfileId } from "../../src/world/saveIdentity.js";
import { saveIdentitySession } from "../support/saveIdentitySession.js";
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});
async function config() {
  const root = await mkdtemp(join(tmpdir(), "wl-provider-"));
  roots.push(root);
  const configPath = join(root, "config.toml");
  await writeFile(configPath, DEFAULT_CONFIG_TOML.replace("YourMcName", "OwnerTest"));
  return { cwd: root, configPath, dataRoot: root };
}
describe("selecting a model without a ChatGPT account", () => {
  it("initializes the first-run configuration before reading any legacy preference", async () => {
    vi.stubEnv("WHITELILY_MODEL_PROVIDER", "deepseek");
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);
    const dir = await mkdtemp(join(tmpdir(), "wl-first-run-"));
    roots.push(dir);
    const configPath = join(dir, "config.toml");
    const services = await createDefaultDesktopChildServices(
      { cwd: dir, configPath, dataRoot: dir },
      "0.2.0",
    );
    try {
      expect(services.ownerIdentity.snapshot().configured).toBe(false);
      expect((await services.account.getAccount()).status).toBe("signed_out");
      expect(await readFile(configPath, "utf8")).toBe(DEFAULT_CONFIG_TOML);
    } finally {
      await services.account.stop();
    }
  });
  it("rejects an unconfigured DeepSeek connection before starting the game", async () => {
    vi.stubEnv("WHITELILY_MODEL_PROVIDER", "deepseek");
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);
    const s = await createDefaultDesktopChildServices(await config(), "0.2.0");
    try {
      await expect(s.models.listModels()).rejects.toThrow(/unavailable/iu);
    } finally {
      await s.account.stop();
    }
  });
  it("does not use an account or send a login request to enumerate DeepSeek models", async () => {
    vi.stubEnv("WHITELILY_MODEL_PROVIDER", "deepseek");
    vi.stubEnv("DEEPSEEK_API_KEY", "sk-test-deepseek-only");
    const s = await createDefaultDesktopChildServices(await config(), "0.2.0");
    try {
      expect((await s.account.getAccount()).status).toBe("signed_out");
      const available = await s.models.listModels();
      expect(available.models.map((m) => m.id)).toEqual(["deepseek-chat", "deepseek-reasoner"]);
      expect(await s.models.resolveRuntimeSelection()).toEqual({
        modelId: "deepseek-chat",
        reasoningEffort: "low",
      });
    } finally {
      await s.account.stop();
    }
  });
  it("keeps the saved DeepSeek selection isolated from a missing or available local kit", async () => {
    vi.stubEnv("WHITELILY_MODEL_PROVIDER", "local");
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);
    const ctx = await config();
    const store = new ModelPreferenceStore({ rootDirectory: ctx.dataRoot });
    const pref = {
      mode: "explicit" as const,
      modelId: "deepseek-reasoner",
      reasoningEffort: "medium",
    };
    await store.replaceRecoverably(0, { selection: pref, legacyMigrationCompleted: true });
    const before = await readFile(join(ctx.dataRoot, "model-preference.json"));
    const s = await createDefaultDesktopChildServices(ctx, "0.2.0");
    try {
      expect((await s.account.getAccount()).status).toBe("signed_out");
      await expect(s.models.listModels()).rejects.toThrow(/unavailable/iu);
      const kit = join(ctx.dataRoot, "local-model");
      const runtime = join(kit, "node_modules", "node-llama-cpp");
      await mkdir(runtime, { recursive: true });
      await writeFile(join(kit, "Qwen3-8B.gguf"), "weights");
      await writeFile(join(runtime, "package.json"), JSON.stringify({ version: "3.22.4" }));
      const available = await s.models.listModels();
      expect(available.models.map((m) => m.id)).toEqual(["qwen3:8b"]);
      expect(await s.models.resolveRuntimeSelection()).toEqual({
        modelId: "qwen3:8b",
        reasoningEffort: "low",
      });
      expect(await readFile(join(ctx.dataRoot, "model-preference.json"))).toEqual(before);
    } finally {
      await s.account.stop();
    }
  });
  it.each(["deepseek", "local", "openai"] as const)(
    "uses the correct authentication boundary when starting the actual %s runtime",
    async (provider) => {
      vi.stubEnv("WHITELILY_MODEL_PROVIDER", provider);
      vi.stubEnv("DEEPSEEK_API_KEY", provider === "deepseek" ? "sk-test-deepseek-only" : undefined);
      const ctx = await config();
      // Exercise the full desktop composition and both companion threads. No external game, GPU, network or user credentials.
      const session = await saveIdentitySession();
      vi.spyOn(MineflayerAdapter.prototype, "connect").mockResolvedValue();
      vi.spyOn(MineflayerAdapter.prototype, "disconnect").mockResolvedValue();
      vi.spyOn(MineflayerAdapter.prototype, "getSaveIdentity").mockResolvedValue({
        identity: session.identity,
        assertFresh: session.assertCurrent,
        isSessionCurrent: () => session.client.isIdentitySessionCurrent(session.identity),
      });
      vi.spyOn(MineflayerAdapter.prototype, "isOwnerOnline").mockResolvedValue(true);
      vi.spyOn(MineflayerAdapter.prototype, "getResourceDimension").mockReturnValue(
        "minecraft:overworld",
      );
      vi.spyOn(McpLifecycle.prototype, "start").mockResolvedValue();
      vi.spyOn(LocalInference.prototype, "start").mockResolvedValue();
      const login = vi
        .spyOn(CodexAppServerClient.prototype, "assertChatGptLogin")
        .mockRejectedValue(Error("no ChatGPT account"));
      const worldSafety = {
        compatibilityVerified: true,
        activateSaveIdentity: async (
          proof: Parameters<
            NonNullable<
              import("../../src/app.js").AppCompositionContext["worldSafety"]["activateSaveIdentity"]
            >
          >[0],
        ) => deriveSaveProfileId(proof.identity),
      };
      const selected =
        provider === "local"
          ? { modelId: "qwen3:8b", reasoningEffort: "low" }
          : provider === "deepseek"
            ? { modelId: "deepseek-reasoner", reasoningEffort: "medium" }
            : { modelId: "gpt-5.6-terra", reasoningEffort: "low" };
      const services = await createDefaultDesktopChildServices(ctx, "0.2.0");
      const runtime = await services.createRuntime(
        { host: "127.0.0.1", port: 25565 },
        0,
        selected,
        worldSafety,
      );
      try {
        if (provider === "openai") {
          await expect(runtime.start()).rejects.toThrow("Runtime failed to start");
          expect(login).toHaveBeenCalledOnce();
        } else {
          try {
            await runtime.start();
          } finally {
            expect(login).not.toHaveBeenCalled();
          }
          expect(runtime.snapshot().codex).toMatchObject({
            state: "ready",
            model: selected.modelId,
          });
          await runtime.stop("process_exit");
          // The CLI composition uses the same provider, even without a desktop-selected model.
          const cli = await createRuntimeFacade(ctx.configPath, { ...ctx, worldSafety });
          try {
            await cli.start();
            expect(cli.snapshot().codex).toMatchObject({
              state: "ready",
              model: provider === "local" ? "qwen3:8b" : "deepseek-chat",
            });
          } finally {
            await cli.stop("process_exit");
          }
        }
      } finally {
        await runtime.stop("process_exit");
        await services.account.stop();
        session.close();
      }
    },
  );
  it("retires the live dialogue after a desktop memory deletion", async () => {
    vi.stubEnv("WHITELILY_MODEL_PROVIDER", "local");
    const session = await saveIdentitySession();
    const services = await createDefaultDesktopChildServices(await config(), "0.2.0");
    const memories = services.memories!;
    const game = new FakeMinecraftPort();
    vi.spyOn(MineflayerAdapter.prototype, "connect").mockResolvedValue();
    vi.spyOn(MineflayerAdapter.prototype, "disconnect").mockResolvedValue();
    vi.spyOn(MineflayerAdapter.prototype, "isOwnerOnline").mockResolvedValue(true);
    vi.spyOn(MineflayerAdapter.prototype, "getResourceDimension").mockReturnValue(
      "minecraft:overworld",
    );
    vi.spyOn(MineflayerAdapter.prototype, "getSaveIdentity").mockResolvedValue({
      identity: session.identity,
      assertFresh: session.assertCurrent,
      isSessionCurrent: () => session.client.isIdentitySessionCurrent(session.identity),
    });
    vi.spyOn(MineflayerAdapter.prototype, "snapshot").mockResolvedValue(game.world);
    vi.spyOn(MineflayerAdapter.prototype, "say").mockImplementation((text) => game.say(text));
    vi.spyOn(McpLifecycle.prototype, "start").mockResolvedValue();
    vi.spyOn(LocalInference.prototype, "start").mockResolvedValue();
    const send = vi
      .spyOn(ChatCompletionClient.prototype, "sendTurn")
      .mockImplementation(async (threadId) => ({
        threadId,
        turnId: "test-turn",
        status: "completed",
        text: JSON.stringify({ kind: "chat", reply: "我在。", memoryCandidates: [] }),
      }));
    const runtime = await services.createRuntime(
      { host: "127.0.0.1", port: 25565 },
      0,
      { modelId: "qwen3:8b", reasoningEffort: "low" },
      {
        compatibilityVerified: true,
        activateSaveIdentity: async (proof) => deriveSaveProfileId(proof.identity),
      },
    );
    try {
      await runtime.start();
      const saved = await memories.addAtRevision((await memories.export()).revision, {
        category: "preference",
        summary: "喜欢蓝莓松饼",
        importance: 3,
        scope: "global",
      });
      expect(runtime.submitOwnerMessage?.("我喜欢蓝莓松饼")).toBe(true);
      await vi.waitFor(() => expect(game.chatLog).toHaveLength(1), { timeout: 4_000 });
      await memories.forgetAtRevision(
        saved.envelope.revision,
        saved.record!.id,
        saved.record!.revision,
      );
      expect(runtime.submitOwnerMessage?.("还记得刚说的吗？")).toBe(true);
      await vi.waitFor(() => expect(game.chatLog).toHaveLength(2), { timeout: 4_000 });
      const [first, next] = send.mock.calls;
      expect(first![1]).toContain("蓝莓松饼");
      expect(next![1]).not.toContain("蓝莓松饼");
      expect(next![0]).not.toBe(first![0]);
    } finally {
      await runtime.stop("process_exit");
      await services.account.stop();
      session.close();
    }
  }, 15_000);
  it("prevents accidentally launching a cloud app server in local mode", () => {
    const env = { WHITELILY_MODEL_PROVIDER: "local" };
    expect(resolveModelProvider(env).id).toBe("local");
    expect(() => createCodexAppServerSpawnSpec("win32", "codex", env)).toThrow(/local/i);
  });
});
