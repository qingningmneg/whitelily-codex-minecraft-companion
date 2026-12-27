import { describe, expect, it, vi } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import {
  CodexAppServerClient,
  type CodexAppServerClientDependencies,
  type LoginStatusResult,
} from "../../src/codex/appServerClient.js";
import { AccountService } from "../../src/codex/accountService.js";
import { createMinecraftDynamicTools } from "../../src/codex/minecraftDynamicTools.js";
import type { AppConfig } from "../../src/config/schema.js";
import { createJsonRpcLineTransportHarness } from "../support/jsonRpcProcessHarness.js";
import { createToolRegistryHarness } from "../support/toolRegistryHarness.js";

const config: AppConfig = {
  minecraft: {
    host: "127.0.0.1",
    port: 25565,
    botUsername: "WhiteLily",
    ownerUsername: "Owner",
  },
  codex: {
    preferredModel: "gpt-5.6-terra",
    reasoningEffort: "medium",
    allowApiKeyFallback: false,
  },
  companion: { startMode: "friend", personaName: "白百合" },
  safety: {
    spawnProtectionRadius: 16,
    breakConfirmationThreshold: 32,
    placeConfirmationThreshold: 128,
    travelConfirmationDistance: 256,
  },
};

const initialized = {
  userAgent: "codex/0.145.0",
  codexHome: "D:/codex-home",
  platformFamily: "windows",
  platformOs: "windows",
};

function login(stdout: string, exitCode = 0): () => Promise<LoginStatusResult> {
  return async () => ({ stdout, stderr: "", exitCode });
}

function dependencies(
  harness: ReturnType<typeof createJsonRpcLineTransportHarness>,
  runLoginStatus: (signal: AbortSignal) => Promise<LoginStatusResult> = login(
    "Logged in using ChatGPT\n",
  ),
): CodexAppServerClientDependencies {
  return {
    runLoginStatus,
    createTransport: async () => harness.transport,
    workspacePath: "C:/WhiteLily/codex-workspace",
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

describe("CodexAppServerClient", () => {
  const quotaWindow = { usedPercent: 5, windowDurationMins: 10080, resetsAt: 1 };
  const quotaSnapshot = {
    limitId: "codex",
    limitName: null,
    primary: quotaWindow,
    secondary: null,
    credits: null,
    individualLimit: null,
    spendControlReached: null,
    planType: "plus",
    rateLimitReachedType: null,
  };
  async function answerAccount(
    harness: ReturnType<typeof createJsonRpcLineTransportHarness>,
    email = "quota-test@example.invalid",
  ) {
    const request = await harness.nextSent();
    expect(request).toMatchObject({ method: "account/read", params: {} });
    harness.receive({
      id: (request as { id: number }).id,
      result: {
        account: { type: "chatgpt", email, planType: "plus" },
        requiresOpenaiAuth: true,
      },
    });
  }

  it.each([
    ["fresh complete quota", quotaSnapshot, true],
    [
      "exhausted despite past reset",
      { ...quotaSnapshot, primary: { ...quotaWindow, usedPercent: 100 } },
      false,
    ],
    ["unknown windows", { ...quotaSnapshot, primary: null }, false],
    ["missing window field", { ...quotaSnapshot, secondary: undefined }, false],
    ["malformed usage", { ...quotaSnapshot, primary: { ...quotaWindow, usedPercent: -1 } }, false],
    ["other bucket", { ...quotaSnapshot, limitId: "other" }, false],
    ["spend control", { ...quotaSnapshot, spendControlReached: true }, false],
    ["server block", { ...quotaSnapshot, rateLimitReachedType: "rate_limit_reached" }, false],
  ])("quota recovery probe validates %s", async (_label, snapshot, available) => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    try {
      const starting = client.start();
      await harness.nextSent();
      harness.receive({ id: 1, result: initialized });
      await starting;
      await harness.nextSent(); // initialized notification
      const account = client.readAccount();
      await answerAccount(harness);
      await account;
      const probe = client.captureUsageRecovery?.();
      expect(probe).toBeDefined();
      const reading = probe!.readAvailable();
      await answerAccount(harness);
      const request = await harness.nextSent();
      expect(request).toMatchObject({ method: "account/rateLimits/read", params: {} });
      harness.receive({
        id: (request as { id: number }).id,
        result: {
          rateLimits: snapshot,
          rateLimitsByLimitId: null,
          rateLimitResetCredits: null,
        },
      });
      await expect(reading).resolves.toBe(available);
    } finally {
      await client.stop();
    }
  });

  it("quota recovery ignores an unrelated recovered bucket and invalidates late account results", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    try {
      const starting = client.start();
      await harness.nextSent();
      harness.receive({ id: 1, result: initialized });
      await starting;
      await harness.nextSent();
      const account = client.readAccount();
      await answerAccount(harness);
      await account;
      const probe = client.captureUsageRecovery?.();
      expect(probe).toBeDefined();
      const reading = probe!.readAvailable();
      await answerAccount(harness);
      const request = await harness.nextSent();
      harness.receive({
        method: "account/updated",
        params: { authMode: "chatgpt", planType: "plus" },
      });
      harness.receive({
        id: (request as { id: number }).id,
        result: {
          rateLimits: quotaSnapshot,
          rateLimitsByLimitId: { other: quotaSnapshot },
          rateLimitResetCredits: null,
        },
      });
      await answerAccount(harness, "other@example.invalid");
      await expect(reading).resolves.toBe(false);
      expect(probe!.isCurrent()).toBe(false);
    } finally {
      await client.stop();
    }
  });

  it.each([true, false])(
    "quota recovery rechecks notifications against the same account: %s",
    async (sameAccount) => {
      const harness = createJsonRpcLineTransportHarness();
      const client = new CodexAppServerClient(config, dependencies(harness));
      try {
        const starting = client.start();
        await harness.nextSent();
        harness.receive({ id: 1, result: initialized });
        await starting;
        await harness.nextSent();
        const account = client.readAccount();
        await answerAccount(harness);
        await account;
        const probe = client.captureUsageRecovery()!;
        harness.receive({
          method: "account/updated",
          params: { authMode: "chatgpt", planType: "plus" },
        });
        expect(probe.isCurrent()).toBe(false);
        const reading = probe.readAvailable();
        await answerAccount(
          harness,
          sameAccount ? "quota-test@example.invalid" : "other@example.invalid",
        );
        if (sameAccount) {
          const request = await harness.nextSent();
          expect(request).toMatchObject({ method: "account/rateLimits/read" });
          harness.receive({
            id: (request as { id: number }).id,
            result: {
              rateLimits: { ...quotaSnapshot, primary: { ...quotaWindow, usedPercent: 100 } },
              rateLimitsByLimitId: { codex: quotaSnapshot },
              rateLimitResetCredits: null,
            },
          });
        }
        await expect(reading).resolves.toBe(sameAccount);
        expect(probe.isCurrent()).toBe(sameAccount);
        expect(probe.canCheck?.()).toBe(sameAccount);
      } finally {
        await client.stop();
      }
    },
  );

  it("quota recovery can re-read after its metadata request times out without reusing a dead RPC", async () => {
    const first = createJsonRpcLineTransportHarness();
    const second = createJsonRpcLineTransportHarness();
    const transports = [first.transport, second.transport];
    const client = new CodexAppServerClient(config, {
      ...dependencies(first),
      accountReadTimeoutMs: 50,
      createTransport: async () => transports.shift()!,
    });
    try {
      const starting = client.start();
      await first.nextSent();
      first.receive({ id: 1, result: initialized });
      await starting;
      await first.nextSent();
      const account = client.readAccount();
      await answerAccount(first);
      await account;
      const probe = client.captureUsageRecovery()!;
      const failed = probe.readAvailable();
      await answerAccount(first);
      await first.nextSent(); // quota request deliberately unanswered
      await expect(failed).rejects.toThrow(/timed out/u);
      expect(first.closed()).toBe(true);
      const retry = probe.readAvailable();
      await vi.waitFor(() => expect(second.sent()).toHaveLength(1), { timeout: 200, interval: 5 });
      await second.nextSent();
      second.receive({ id: 1, result: initialized });
      await second.nextSent();
      await answerAccount(second);
      const request = await second.nextSent();
      second.receive({
        id: (request as { id: number }).id,
        result: {
          rateLimits: quotaSnapshot,
          rateLimitsByLimitId: null,
          rateLimitResetCredits: null,
        },
      });
      await expect(retry).resolves.toBe(true);
      expect(second.closed()).toBe(false);
    } finally {
      await client.stop();
    }
  });

  it.each(["account", "quota"])(
    "quota recovery rechecks one sparse notification during %s read on the same RPC",
    async (stage) => {
      const harness = createJsonRpcLineTransportHarness();
      const client = new CodexAppServerClient(config, dependencies(harness));
      try {
        const starting = client.start();
        await harness.nextSent();
        harness.receive({ id: 1, result: initialized });
        await starting;
        await harness.nextSent();
        const account = client.readAccount();
        await answerAccount(harness);
        await account;
        const probe = client.captureUsageRecovery()!;
        const reading = probe.readAvailable();
        if (stage === "quota") await answerAccount(harness);
        const request = await harness.nextSent();
        harness.receive({
          method: "account/updated",
          params: { authMode: "chatgpt", planType: "plus" },
        });
        harness.receive({
          id: (request as { id: number }).id,
          result:
            stage === "quota"
              ? {
                  rateLimits: quotaSnapshot,
                  rateLimitsByLimitId: null,
                  rateLimitResetCredits: null,
                }
              : {
                  account: {
                    type: "chatgpt",
                    email: "quota-test@example.invalid",
                    planType: "plus",
                  },
                  requiresOpenaiAuth: true,
                },
        });
        await vi.waitFor(() => expect(harness.sent()).toHaveLength(stage === "quota" ? 6 : 5), {
          timeout: 200,
          interval: 5,
        });
        await answerAccount(harness);
        const quota = await harness.nextSent();
        harness.receive({
          id: (quota as { id: number }).id,
          result: {
            rateLimits: quotaSnapshot,
            rateLimitsByLimitId: null,
            rateLimitResetCredits: null,
          },
        });
        await expect(reading).resolves.toBe(true);
        expect(
          harness
            .sent()
            .filter((message) => "method" in message && message.method === "initialize"),
        ).toHaveLength(1);
      } finally {
        await client.stop();
      }
    },
  );

  it("shares concurrent ChatGPT preflight and reuses it when starting the app server", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let loginCalls = 0;
    let releaseLogin!: (result: LoginStatusResult) => void;
    const client = new CodexAppServerClient(
      config,
      dependencies(
        harness,
        () =>
          new Promise<LoginStatusResult>((resolve) => {
            loginCalls += 1;
            releaseLogin = resolve;
          }),
      ),
    );

    const first = client.assertChatGptLogin();
    const second = client.assertChatGptLogin();
    expect(second).toBe(first);
    expect(loginCalls).toBe(1);
    releaseLogin({ stdout: "Logged in using ChatGPT\n", stderr: "", exitCode: 0 });
    await Promise.all([first, second]);

    const starting = client.start();
    await expect(harness.nextSent()).resolves.toMatchObject({ id: 1, method: "initialize" });
    harness.receive({ id: 1, result: initialized });
    await starting;
    expect(loginCalls).toBe(1);
    await client.stop();
  });

  it("aborts a deferred preflight without awaiting an abort-ignoring operation, then restarts", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const releases: Array<(result: LoginStatusResult) => void> = [];
    const signals: AbortSignal[] = [];
    const client = new CodexAppServerClient(
      config,
      dependencies(
        harness,
        (signal) =>
          new Promise<LoginStatusResult>((resolve) => {
            signals.push(signal);
            releases.push(resolve);
          }),
      ),
    );

    const checking = client.assertChatGptLogin().catch((error: unknown) => error);
    const stopping = client.stop();
    const duringStop = client.assertChatGptLogin();
    await expect(duringStop).rejects.toThrow("stopping");
    const stopOutcome = await Promise.race([
      stopping.then(() => "stopped"),
      delay(75, "timed_out"),
    ]);
    expect(signals[0]?.aborted).toBe(true);
    expect(stopOutcome).toBe("stopped");
    await expect(checking).resolves.toMatchObject({ message: expect.stringContaining("stopped") });

    releases[0]?.({ stdout: "Logged in using ChatGPT\n", stderr: "", exitCode: 0 });
    await Promise.resolve();

    const secondCheck = client.assertChatGptLogin();
    expect(signals).toHaveLength(2);
    releases[1]?.({ stdout: "Logged in using ChatGPT\n", stderr: "", exitCode: 0 });
    await secondCheck;
    const starting = client.start();
    await expect(harness.nextSent()).resolves.toMatchObject({ id: 1, method: "initialize" });
    harness.receive({ id: 1, result: initialized });
    await starting;
    expect(signals).toHaveLength(2);
    await client.stop();
  });

  it("clears the injected preflight timeout when an abort-ignoring check is stopped", async () => {
    vi.useFakeTimers();
    try {
      const harness = createJsonRpcLineTransportHarness();
      const client = new CodexAppServerClient(
        config,
        dependencies(harness, () => new Promise<LoginStatusResult>(() => undefined)),
      );

      const checking = client.assertChatGptLogin().catch((error: unknown) => error);
      expect(vi.getTimerCount()).toBe(1);

      await client.stop();
      await expect(checking).resolves.toMatchObject({
        message: expect.stringContaining("stopped"),
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the typed turn id exactly once before its completion", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const started: string[] = [];
    const turn = client.sendTurn("thread-1", "hello", (turnId) => started.push(turnId));
    await harness.nextSent();
    harness.receive({ id: 2, result: { turn: { id: "turn-callback" } } });
    await Promise.resolve();
    expect(started).toEqual(["turn-callback"]);
    harness.receive({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: { id: "turn-callback", status: "completed" } },
    });
    await turn;
    expect(started).toEqual(["turn-callback"]);
  });

  it("rejects instead of hanging when a turn-start callback throws", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();
    const turn = client.sendTurn("thread-1", "hello", () => {
      throw new Error("callback failed");
    });
    await harness.nextSent();
    harness.receive({ id: 2, result: { turn: { id: "turn-callback" } } });
    await expect(turn).rejects.toThrow("callback failed");
  });

  it("classifies only a typed server-overloaded turn error without exposing its message", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const overloaded = client.sendTurn("thread-1", "continue safely");
    await harness.nextSent();
    harness.receive({ id: 2, result: { turn: { id: "turn-overloaded" } } });
    harness.receive({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: {
          id: "turn-overloaded",
          status: "failed",
          error: {
            message: "Selected model is at capacity. Please try a different model.",
            codexErrorInfo: "serverOverloaded",
            additionalDetails: "private upstream detail",
          },
        },
      },
    });
    await expect(overloaded).resolves.toEqual({
      threadId: "thread-1",
      turnId: "turn-overloaded",
      text: "",
      status: "failed",
      failureKind: "server_overloaded",
    });

    const permanent = client.sendTurn("thread-1", "invalid request");
    await harness.nextSent();
    harness.receive({ id: 3, result: { turn: { id: "turn-permanent" } } });
    harness.receive({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: {
          id: "turn-permanent",
          status: "failed",
          error: {
            message: "private permanent failure",
            codexErrorInfo: "badRequest",
            additionalDetails: null,
          },
        },
      },
    });
    await expect(permanent).resolves.toEqual({
      threadId: "thread-1",
      turnId: "turn-permanent",
      text: "",
      status: "failed",
      failureKind: "other",
    });
  });

  it("classifies a typed usage-limit turn error without exposing its message", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const limited = client.sendTurn("thread-1", "continue safely");
    await harness.nextSent();
    harness.receive({ id: 2, result: { turn: { id: "turn-limited" } } });
    harness.receive({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: {
          id: "turn-limited",
          status: "failed",
          error: {
            message: "private account usage detail",
            codexErrorInfo: "usageLimitExceeded",
            additionalDetails: "private reset detail",
          },
        },
      },
    });

    await expect(limited).resolves.toEqual({
      threadId: "thread-1",
      turnId: "turn-limited",
      text: "",
      status: "failed",
      failureKind: "usage_limit",
    });
    await client.stop();
  });

  describe("agent message phases", () => {
    const ids = { threadId: "thread-1", turnId: "turn-phase" };
    const interim = '{"action":"start_task"}';
    const answer = '{"action":"reply"}';
    const delta = (itemId: string | undefined, delta: string) => ({
      method: "item/agentMessage/delta",
      params: { ...ids, itemId, delta },
    });
    const message = (id: string, phase: string | null, text: string) => ({
      type: "agentMessage",
      id,
      phase,
      text,
    });
    const completed = (item: ReturnType<typeof message>) => ({
      method: "item/completed",
      params: { ...ids, item },
    });
    const progress = message("progress", "commentary", interim);
    const final = message("answer", "final_answer", answer);

    it.each([
      {
        label: "keeps only final deltas when phases arrive at item start",
        events: [
          { method: "item/started", params: { ...ids, item: { ...progress, text: "" } } },
          delta("progress", interim),
          { method: "item/started", params: { ...ids, item: { ...final, text: "" } } },
          delta("answer", '{"action":'),
          delta("answer", '"reply"}'),
        ],
        expected: answer,
      },
      {
        label: "accepts a complete item before turn/start and replaces partial deltas",
        early: true,
        events: [
          delta("progress", interim),
          completed(progress),
          delta("answer", "{"),
          completed(final),
        ],
        expected: answer,
      },
      {
        label: "uses a final turn snapshot once, even alongside an unphased draft",
        events: [delta("draft", interim), delta("answer", answer)],
        items: [message("draft", null, interim), final],
        expected: answer,
      },
      {
        label: "does not promote commentary that looks like an instruction",
        events: [delta("progress", interim), completed(progress)],
        expected: "",
      },
      {
        label: "does not promote anonymous deltas alongside known commentary",
        events: [delta(undefined, interim), completed(progress)],
        expected: "",
      },
      {
        label: "leaves extra text in the final answer for strict validation",
        events: [delta("draft", interim), completed({ ...final, text: "prefix " + answer })],
        expected: "prefix " + answer,
      },
      {
        label: "does not guess between distinct final messages",
        events: [
          delta("a", interim),
          completed({ ...final, id: "a", text: interim }),
          completed(final),
        ],
        expected: "",
      },
      {
        label: "keeps the legacy delta stream without item identifiers",
        events: [delta(undefined, "hello "), delta(undefined, "world")],
        expected: "hello world",
      },
      {
        label: "preserves unphased legacy messages without doubling item snapshots",
        events: [
          delta("a", "hello "),
          completed(message("a", null, "hello ")),
          delta("b", "world"),
        ],
        expected: "hello world",
      },
    ])("$label", async ({ events, early, items, expected }) => {
      const harness = createJsonRpcLineTransportHarness();
      const client = new CodexAppServerClient(config, dependencies(harness));
      try {
        const starting = client.start();
        await harness.nextSent();
        harness.receive({ id: 1, result: initialized });
        await starting;
        await harness.nextSent();
        const turn = client.sendTurn(ids.threadId, "hello");
        await harness.nextSent();
        const started = { id: 2, result: { turn: { id: ids.turnId } } };
        if (!early) {
          harness.receive(started);
          await flushMicrotasks();
        }
        for (const event of events) harness.receive(event);
        harness.receive({
          method: "turn/completed",
          params: { threadId: ids.threadId, turn: { id: ids.turnId, status: "completed", items } },
        });
        if (early) harness.receive(started);
        await expect(turn).resolves.toMatchObject({ status: "completed", text: expected });
      } finally {
        await client.stop();
      }
    });
  });

  it("runs a ChatGPT-gated read-only session and combines streamed answer deltas", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const start = client.start();
    await expect(harness.nextSent()).resolves.toEqual({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "whitelily-companion", title: null, version: "0.1.1" },
        capabilities: { experimentalApi: true, requestAttestation: false },
      },
    });
    harness.receive({ id: 1, result: initialized });
    await start;
    await expect(harness.nextSent()).resolves.toEqual({ method: "initialized", params: {} });

    const listed = client.listModels();
    await expect(harness.nextSent()).resolves.toEqual({ id: 2, method: "model/list", params: {} });
    harness.receive({
      id: 2,
      result: {
        data: [
          { id: "terra-display", model: "gpt-5.6-terra" },
          { id: "luna-display", model: "gpt-5.6-luna" },
        ],
        nextCursor: null,
      },
    });
    await expect(listed).resolves.toEqual(["gpt-5.6-terra", "gpt-5.6-luna"]);

    const thread = client.startThread({
      cwd: "C:/unsafe-caller-directory",
      model: "gpt-5.6-terra",
      reasoningEffort: "medium",
    });
    await expect(harness.nextSent()).resolves.toEqual({
      id: 3,
      method: "thread/start",
      params: {
        model: "gpt-5.6-terra",
        cwd: "C:/WhiteLily/codex-workspace",
        sandbox: "read-only",
        approvalPolicy: "never",
      },
    });
    harness.receive({ id: 3, result: { thread: { id: "thread-1" } } });
    await expect(thread).resolves.toBe("thread-1");

    const turn = client.sendTurn("thread-1", "请跟着我");
    await expect(harness.nextSent()).resolves.toEqual({
      id: 4,
      method: "turn/start",
      params: {
        threadId: "thread-1",
        input: [{ type: "text", text: "请跟着我", text_elements: [] }],
        effort: "medium",
      },
    });
    harness.receive({ id: 4, result: { turn: { id: "turn-1" } } });
    harness.receive({
      method: "item/agentMessage/delta",
      params: { threadId: "thread-1", turnId: "turn-1", itemId: "item-1", delta: "我在" },
    });
    harness.receive({
      method: "item/agentMessage/delta",
      params: { threadId: "thread-1", turnId: "turn-1", itemId: "item-1", delta: "这里。" },
    });
    harness.receive({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } },
    });
    await expect(turn).resolves.toEqual({
      threadId: "thread-1",
      turnId: "turn-1",
      text: "我在这里。",
      status: "completed",
    });

    const failedTurn = client.sendTurn("thread-1", "失败测试");
    await expect(harness.nextSent()).resolves.toMatchObject({ id: 5, method: "turn/start" });
    harness.receive({ id: 5, result: { turn: { id: "turn-2" } } });
    harness.receive({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: { id: "turn-2", status: "failed" } },
    });
    await expect(failedTurn).resolves.toMatchObject({
      turnId: "turn-2",
      text: "",
      status: "failed",
    });

    const interruptedTurn = client.sendTurn("thread-1", "中断测试");
    await expect(harness.nextSent()).resolves.toMatchObject({ id: 6, method: "turn/start" });
    harness.receive({ id: 6, result: { turn: { id: "turn-3" } } });
    harness.receive({
      method: "turn/completed",
      params: { threadId: "thread-1", turn: { id: "turn-3", status: "interrupted" } },
    });
    await expect(interruptedTurn).resolves.toMatchObject({
      turnId: "turn-3",
      text: "",
      status: "interrupted",
    });
  });

  it("grants dynamic Minecraft tools only to an explicitly tool-enabled thread", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const actualSpecs = createMinecraftDynamicTools(createToolRegistryHarness().dependencies).specs;
    const dynamicTools = {
      specs: actualSpecs,
      call: vi.fn(async () => ({
        contentItems: [{ type: "inputText" as const, text: '{"status":"completed"}' }],
        success: true,
      })),
    };
    client.configureDynamicTools(dynamicTools);

    const starting = client.start();
    await expect(harness.nextSent()).resolves.toEqual({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "whitelily-companion", title: null, version: "0.1.1" },
        capabilities: { experimentalApi: true, requestAttestation: false },
      },
    });
    harness.receive({ id: 1, result: initialized });
    await starting;
    await expect(harness.nextSent()).resolves.toEqual({ method: "initialized", params: {} });

    const intent = client.startThread({
      cwd: "C:/ignored",
      model: "gpt-5.6-terra",
      reasoningEffort: "medium",
      toolAccess: "none",
    });
    await expect(harness.nextSent()).resolves.toEqual({
      id: 2,
      method: "thread/start",
      params: {
        model: "gpt-5.6-terra",
        cwd: "C:/WhiteLily/codex-workspace",
        sandbox: "read-only",
        approvalPolicy: "never",
      },
    });
    harness.receive({ id: 2, result: { thread: { id: "thread-intent" } } });
    await expect(intent).resolves.toBe("thread-intent");

    const execution = client.startThread({
      cwd: "C:/ignored",
      model: "gpt-5.6-terra",
      reasoningEffort: "medium",
      toolAccess: "minecraft",
    });
    await expect(harness.nextSent()).resolves.toEqual({
      id: 3,
      method: "thread/start",
      params: {
        model: "gpt-5.6-terra",
        cwd: "C:/WhiteLily/codex-workspace",
        sandbox: "read-only",
        approvalPolicy: "never",
        dynamicTools: dynamicTools.specs,
      },
    });
    harness.receive({ id: 3, result: { thread: { id: "thread-execution" } } });
    await expect(execution).resolves.toBe("thread-execution");

    const params = {
      threadId: "thread-execution",
      turnId: "turn-1",
      callId: "call-1",
      namespace: null,
      tool: "minecraft_get_state",
      arguments: { turnLease: "a".repeat(43) },
    };
    harness.receive({ id: "server-tool-1", method: "item/tool/call", params });
    await expect(harness.nextSent()).resolves.toEqual({
      id: "server-tool-1",
      result: {
        contentItems: [{ type: "inputText", text: '{"status":"completed"}' }],
        success: true,
      },
    });
    expect(dynamicTools.call).toHaveBeenCalledWith(params);

    harness.receive({
      id: "server-tool-2",
      method: "item/tool/call",
      params: { ...params, threadId: "thread-intent" },
    });
    await expect(harness.nextSent()).resolves.toEqual({
      id: "server-tool-2",
      result: {
        contentItems: [{ type: "inputText", text: '{"error":"Minecraft tool is unavailable"}' }],
        success: false,
      },
    });
    expect(dynamicTools.call).toHaveBeenCalledTimes(1);
  });

  it("refuses an API-key login before spawning the app server", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let processStarted = false;
    const deps = dependencies(harness, login("Logged in using an API key\n"));
    deps.createTransport = async () => {
      processStarted = true;
      return harness.transport;
    };
    const client = new CodexAppServerClient(config, deps);

    await expect(client.start()).rejects.toThrow(
      "Codex must be signed in with ChatGPT. API-key billing is disabled for WhiteLily.",
    );
    expect(processStarted).toBe(false);
  });

  it("accepts an exact ChatGPT login line within CRLF status output", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(
      config,
      dependencies(harness, login("Codex status\r\nLogged in using ChatGPT\r\nReady\r\n")),
    );

    await expect(client.assertChatGptLogin()).resolves.toBeUndefined();
  });

  it("accepts the exact ChatGPT login line when the Codex CLI writes status to stderr", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(
      config,
      dependencies(harness, async () => ({
        stdout: "",
        stderr: "Logged in using ChatGPT\n",
        exitCode: 0,
      })),
    );

    await expect(client.assertChatGptLogin()).resolves.toBeUndefined();
  });

  it("rejects contradictory ChatGPT and API-key login status lines", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(
      config,
      dependencies(harness, async () => ({
        stdout: "Logged in using ChatGPT\n",
        stderr: "Logged in using an API key\n",
        exitCode: 0,
      })),
    );

    await expect(client.assertChatGptLogin()).rejects.toThrow(
      "Codex must be signed in with ChatGPT",
    );
  });

  it.each([" Logged in using ChatGPT", "Logged in using ChatGPT ", "Logged in using ChatGPT\t"])(
    "rejects a whitespace-mutated ChatGPT login line: %j",
    async (stdout) => {
      const harness = createJsonRpcLineTransportHarness();
      const client = new CodexAppServerClient(config, dependencies(harness, login(`${stdout}\n`)));

      await expect(client.assertChatGptLogin()).rejects.toThrow(
        "Codex must be signed in with ChatGPT",
      );
    },
  );

  it("adds a doctor hint when login status cannot access Codex credentials", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(
      config,
      dependencies(harness, login("Access denied\n", 1)),
    );

    await expect(client.start()).rejects.toThrow("scripts\\doctor.ps1");
  });

  it("fails closed when login status exceeds ten seconds", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const deps = dependencies(harness, () => new Promise<LoginStatusResult>(() => undefined));
    deps.loginTimeoutMs = 1;
    const client = new CodexAppServerClient(config, deps);

    await expect(client.start()).rejects.toThrow(
      "Codex must be signed in with ChatGPT. API-key billing is disabled for WhiteLily.",
    );
  });

  it("aborts an injected login status check when its startup timeout expires", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let aborted = false;
    const deps = dependencies(
      harness,
      (signal) =>
        new Promise<LoginStatusResult>(() => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
        }),
    );
    deps.loginTimeoutMs = 1;
    const client = new CodexAppServerClient(config, deps);

    await expect(client.start()).rejects.toThrow("Codex must be signed in with ChatGPT");
    expect(aborted).toBe(true);
  });

  it("starts two independent Codex threads for one game session", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const start = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await start;
    await harness.nextSent();

    const firstThread = client.startThread({
      cwd: "C:/ignored",
      model: "gpt-5.6-terra",
      reasoningEffort: "low",
    });
    await harness.nextSent();
    harness.receive({ id: 2, result: { thread: { id: "thread-1" } } });
    await firstThread;

    const secondThread = client.startThread({
      cwd: "C:/ignored",
      model: "gpt-5.6-terra",
      reasoningEffort: "high",
    });
    await flushMicrotasks();

    expect(harness.sent()).toContainEqual({
      id: 3,
      method: "thread/start",
      params: {
        model: "gpt-5.6-terra",
        cwd: "C:/WhiteLily/codex-workspace",
        sandbox: "read-only",
        approvalPolicy: "never",
      },
    });
    harness.receive({ id: 3, result: { thread: { id: "thread-2" } } });
    await expect(secondThread).resolves.toBe("thread-2");

    await client.stop();
  });

  it("archives one thread without retiring the app server and clears its reasoning effort", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const thread = client.startThread({
      cwd: "C:/ignored",
      model: "gpt-5.6-terra",
      reasoningEffort: "high",
    });
    await expect(harness.nextSent()).resolves.toMatchObject({ id: 2, method: "thread/start" });
    harness.receive({ id: 2, result: { thread: { id: "thread-2" } } });
    await thread;

    const closing = client.closeThread("thread-2");
    await expect(harness.nextSent()).resolves.toEqual({
      id: 3,
      method: "thread/archive",
      params: { threadId: "thread-2" },
    });
    harness.receive({ id: 3, result: {} });
    await expect(closing).resolves.toBeUndefined();

    expect(() =>
      client.configureRuntime({ workspacePath: "C:/other-workspace", reasoningEffort: "low" }),
    ).toThrow("active session");
    expect(harness.closed()).toBe(false);

    const turn = client.sendTurn("thread-2", "after archive");
    await expect(harness.nextSent()).resolves.toEqual({
      id: 4,
      method: "turn/start",
      params: {
        threadId: "thread-2",
        input: [{ type: "text", text: "after archive", text_elements: [] }],
        effort: "medium",
      },
    });
    harness.receive({ id: 4, result: { turn: { id: "turn-1" } } });
    harness.receive({
      method: "turn/completed",
      params: { threadId: "thread-2", turn: { id: "turn-1", status: "completed" } },
    });
    await turn;
    await client.stop();
  });

  it("retains thread effort when archiving fails so the archive can be retried", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const thread = client.startThread({
      cwd: "C:/ignored",
      model: "gpt-5.6-terra",
      reasoningEffort: "high",
    });
    await harness.nextSent();
    harness.receive({ id: 2, result: { thread: { id: "thread-2" } } });
    await thread;

    const failedClosing = client.closeThread("thread-2");
    await expect(harness.nextSent()).resolves.toEqual({
      id: 3,
      method: "thread/archive",
      params: { threadId: "thread-2" },
    });
    harness.receive({ id: 3, error: { code: -32_000, message: "archive failed" } });
    await expect(failedClosing).rejects.toThrow("Codex app-server request failed");

    const turn = client.sendTurn("thread-2", "after failed archive");
    await expect(harness.nextSent()).resolves.toEqual({
      id: 4,
      method: "turn/start",
      params: {
        threadId: "thread-2",
        input: [{ type: "text", text: "after failed archive", text_elements: [] }],
        effort: "high",
      },
    });
    harness.receive({ id: 4, result: { turn: { id: "turn-1" } } });
    harness.receive({
      method: "turn/completed",
      params: { threadId: "thread-2", turn: { id: "turn-1", status: "completed" } },
    });
    await turn;

    const retry = client.closeThread("thread-2");
    await expect(harness.nextSent()).resolves.toEqual({
      id: 5,
      method: "thread/archive",
      params: { threadId: "thread-2" },
    });
    harness.receive({ id: 5, result: {} });
    await expect(retry).resolves.toBeUndefined();
    await client.stop();
  });

  it("settles an active turn when the app-server child exits", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const start = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await start;
    await harness.nextSent();

    const turn = client.sendTurn("thread-1", "连接测试");
    await harness.nextSent();
    harness.receive({ id: 2, result: { turn: { id: "turn-1" } } });
    await Promise.resolve();
    harness.exit(new Error("child exited"));

    await expect(turn).rejects.toThrow("child exited");
  });

  it("settles an active turn when the client stops", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const start = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await start;
    await harness.nextSent();

    const turn = client.sendTurn("thread-1", "停止测试");
    await harness.nextSent();
    harness.receive({ id: 2, result: { turn: { id: "turn-1" } } });
    await client.stop();

    await expect(turn).rejects.toThrow("stopped");
  });

  it("interrupts an overlong turn, then closes the app server after a bounded grace period", async () => {
    vi.useFakeTimers();
    try {
      const harness = createJsonRpcLineTransportHarness();
      const deps = dependencies(harness);
      deps.requestTimeoutMs = 1_000;
      deps.turnTimeoutMs = 25;
      deps.turnInterruptGraceMs = 10;
      const client = new CodexAppServerClient(config, deps);
      const starting = client.start();
      await harness.nextSent();
      harness.receive({ id: 1, result: initialized });
      await starting;
      await harness.nextSent();

      const turn = client.sendTurn("thread-1", "overlong");
      const outcome = turn.catch((error: unknown) => error);
      await harness.nextSent();
      harness.receive({ id: 2, result: { turn: { id: "turn-overlong" } } });
      await Promise.resolve();

      await vi.advanceTimersByTimeAsync(25);
      expect(harness.sent()).toContainEqual({
        id: 3,
        method: "turn/interrupt",
        params: { threadId: "thread-1", turnId: "turn-overlong" },
      });

      await vi.advanceTimersByTimeAsync(10);
      await expect(outcome).resolves.toMatchObject({
        message: expect.stringContaining("turn timed out"),
      });
      expect(harness.closed()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shares concurrent startup callers instead of spawning a second app server", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let transports = 0;
    const deps = dependencies(harness);
    deps.createTransport = async () => {
      transports += 1;
      return harness.transport;
    };
    const client = new CodexAppServerClient(config, deps);
    const first = client.start();
    const second = client.start();

    await expect(harness.nextSent()).resolves.toMatchObject({ id: 1, method: "initialize" });
    harness.receive({ id: 1, result: initialized });
    await Promise.all([first, second]);

    expect(transports).toBe(1);
  });

  it("stops during hung transport creation and closes the old transport after a fresh start", async () => {
    const first = createJsonRpcLineTransportHarness();
    const second = createJsonRpcLineTransportHarness();
    let transportCalls = 0;
    let markTransportReached!: () => void;
    const transportReached = new Promise<void>((resolve) => {
      markTransportReached = resolve;
    });
    let releaseFirstTransport!: (transport: typeof first.transport) => void;
    const firstTransport = new Promise<typeof first.transport>((resolve) => {
      releaseFirstTransport = resolve;
    });
    const deps = dependencies(first);
    deps.createTransport = () => {
      transportCalls += 1;
      if (transportCalls === 1) {
        markTransportReached();
        return firstTransport;
      }
      return Promise.resolve(second.transport);
    };
    const client = new CodexAppServerClient(config, deps);

    const oldStart = client.start().catch((error: unknown) => error);
    await transportReached;
    const stopping = client.stop();
    const stopOutcome = await Promise.race([
      stopping.then(() => "stopped"),
      delay(75, "timed_out"),
    ]);

    let freshStart: Promise<void> | undefined;
    if (stopOutcome === "stopped") {
      freshStart = client.start();
      await expect(second.nextSent()).resolves.toMatchObject({ id: 1, method: "initialize" });
      second.receive({ id: 1, result: initialized });
      await freshStart;
    }

    releaseFirstTransport(first.transport);
    await stopping.catch(() => undefined);
    await oldStart;
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(stopOutcome).toBe("stopped");
    expect(transportCalls).toBe(2);
    expect(first.closed()).toBe(true);
    expect(first.sent()).toEqual([]);
    expect(second.closed()).toBe(false);
    await client.stop();
  });

  it("does not revive after stop races a pending login check", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let resolveLogin!: (result: LoginStatusResult) => void;
    const deps = dependencies(
      harness,
      () =>
        new Promise<LoginStatusResult>((resolveResult) => {
          resolveLogin = resolveResult;
        }),
    );
    let transports = 0;
    deps.createTransport = async () => {
      transports += 1;
      return harness.transport;
    };
    const client = new CodexAppServerClient(config, deps);
    const starting = client.start();
    const stopping = client.stop();
    resolveLogin({ stdout: "Logged in using ChatGPT\n", stderr: "", exitCode: 0 });

    await stopping;
    await expect(starting).rejects.toThrow("stopped during startup");
    expect(transports).toBe(0);
  });

  it("aborts and stops without waiting for an in-flight login check", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let resolveLogin!: (result: LoginStatusResult) => void;
    let aborted = false;
    const deps = dependencies(
      harness,
      (signal) =>
        new Promise<LoginStatusResult>((resolveResult) => {
          resolveLogin = resolveResult;
          signal.addEventListener("abort", () => {
            aborted = true;
          });
        }),
    );
    const client = new CodexAppServerClient(config, deps);

    const starting = client.start().catch((error: unknown) => error);
    const stopping = client.stop();
    const stopOutcome = await Promise.race([
      stopping.then(() => "stopped"),
      delay(75, "timed_out"),
    ]);
    expect(aborted).toBe(true);
    expect(stopOutcome).toBe("stopped");
    await expect(starting).resolves.toMatchObject({ message: expect.stringContaining("stopped") });

    resolveLogin({ stdout: "Logged in using ChatGPT\n", stderr: "", exitCode: 0 });
    await Promise.resolve();
  });

  it("shares concurrent stops and fails closed if app-server termination fails", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const close = vi.fn(async () => {
      throw new Error("process tree could not be terminated");
    });
    harness.transport.close = close;
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const first = client.stop();
    const second = client.stop();

    expect(first).toBe(second);
    await expect(first).rejects.toThrow("process tree could not be terminated");
    await expect(second).rejects.toThrow("process tree could not be terminated");
    expect(close).toHaveBeenCalledOnce();
    await expect(client.start()).rejects.toThrow("stopping");
  });

  it("rejects a fresh start while stopping an in-flight login", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let resolveLogin!: (result: LoginStatusResult) => void;
    const deps = dependencies(
      harness,
      () =>
        new Promise<LoginStatusResult>((resolveResult) => {
          resolveLogin = resolveResult;
        }),
    );
    const client = new CodexAppServerClient(config, deps);

    const starting = client.start();
    const stopping = client.stop();

    await expect(client.start()).rejects.toThrow("stopping");
    resolveLogin({ stdout: "Logged in using ChatGPT\n", stderr: "", exitCode: 0 });
    await stopping;
    await expect(starting).rejects.toThrow("stopped during startup");
  });

  it("can start a fresh app-server generation after a completed stop", async () => {
    const first = createJsonRpcLineTransportHarness();
    const second = createJsonRpcLineTransportHarness();
    let calls = 0;
    const deps = dependencies(first);
    deps.createTransport = async () => (calls++ === 0 ? first.transport : second.transport);
    const client = new CodexAppServerClient(config, deps);
    const startOne = client.start();
    await first.nextSent();
    first.receive({ id: 1, result: initialized });
    await startOne;
    await first.nextSent();
    await client.stop();

    const startTwo = client.start();
    await second.nextSent();
    second.receive({ id: 1, result: initialized });
    await startTwo;
    expect(calls).toBe(2);
  });

  it("follows model-list cursors and rejects a repeated cursor", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const start = client.start();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await start;
    await harness.nextSent();

    const listed = client.listModels();
    await harness.nextSent();
    harness.receive({
      id: 2,
      result: { data: [{ model: "gpt-5.6-terra" }], nextCursor: "page-2" },
    });
    await Promise.resolve();
    expect(harness.sent()).toContainEqual({
      id: 3,
      method: "model/list",
      params: { cursor: "page-2" },
    });
    harness.receive({ id: 3, result: { data: [{ model: "gpt-5.6-luna" }], nextCursor: null } });
    await expect(listed).resolves.toEqual(["gpt-5.6-terra", "gpt-5.6-luna"]);
  });

  it("starts bounded account operations before ChatGPT is signed in", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let loginChecks = 0;
    const client = new CodexAppServerClient(
      config,
      dependencies(harness, async () => {
        loginChecks += 1;
        return { stdout: "Not logged in\n", stderr: "", exitCode: 1 };
      }),
    );

    const starting = client.startAccountSession();
    await expect(harness.nextSent()).resolves.toMatchObject({
      id: 1,
      method: "initialize",
    });
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const reading = client.readAccount();
    await expect(harness.nextSent()).resolves.toEqual({
      id: 2,
      method: "account/read",
      params: {},
    });
    harness.receive({
      id: 2,
      result: { account: null, requiresOpenaiAuth: true },
    });
    await expect(reading).resolves.toEqual({
      account: null,
      requiresOpenaiAuth: true,
    });
    expect(loginChecks).toBe(0);
    await client.stop();
  });

  it("closes a silent account read before the desktop request deadline", async () => {
    vi.useFakeTimers();
    try {
      const harness = createJsonRpcLineTransportHarness();
      const deps = dependencies(harness);
      deps.requestTimeoutMs = 30_000;
      deps.accountReadTimeoutMs = 8_000;
      const client = new CodexAppServerClient(config, deps);

      const starting = client.startAccountSession();
      await expect(harness.nextSent()).resolves.toMatchObject({
        id: 1,
        method: "initialize",
      });
      harness.receive({ id: 1, result: initialized });
      await starting;
      await harness.nextSent();

      const reading = client.readAccount();
      await expect(harness.nextSent()).resolves.toMatchObject({
        id: 2,
        method: "account/read",
      });
      const outcome = reading.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(7_999);
      expect(harness.closed()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      await expect(outcome).resolves.toMatchObject({
        message: expect.stringContaining("account/read"),
      });
      expect(harness.closed()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns a pending login snapshot before a silent account read can reach the desktop deadline", async () => {
    vi.useFakeTimers();
    try {
      const harness = createJsonRpcLineTransportHarness();
      const deps = dependencies(harness);
      deps.requestTimeoutMs = 1_000;
      deps.accountReadTimeoutMs = 25;
      const client = new CodexAppServerClient(config, deps);
      const service = new AccountService(client, {
        createAttemptId: () => "attempt-bounded-read",
      });

      const login = service.startChatGptLogin();
      await expect(harness.nextSent()).resolves.toMatchObject({
        id: 1,
        method: "initialize",
      });
      harness.receive({ id: 1, result: initialized });
      await expect(harness.nextSent()).resolves.toEqual({ method: "initialized", params: {} });
      await expect(harness.nextSent()).resolves.toMatchObject({
        id: 2,
        method: "account/login/start",
      });
      harness.receive({
        id: 2,
        result: {
          type: "chatgpt",
          loginId: "server-login-bounded",
          authUrl: "https://auth.openai.com/oauth/authorize?state=bounded",
        },
      });
      await login;

      let settled = false;
      const reading = service.getAccount().finally(() => {
        settled = true;
      });
      await expect(harness.nextSent()).resolves.toMatchObject({
        id: 3,
        method: "account/read",
      });
      await vi.advanceTimersByTimeAsync(24);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      await expect(reading).resolves.toMatchObject({
        status: "pending",
        attemptId: "attempt-bounded-read",
      });
      expect(harness.closed()).toBe(true);
      await service.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not reconnect until a timed-out app server has confirmed termination", async () => {
    vi.useFakeTimers();
    try {
      const first = createJsonRpcLineTransportHarness();
      const second = createJsonRpcLineTransportHarness();
      let resolveClose!: () => void;
      const closeFinished = new Promise<void>((resolve) => {
        resolveClose = resolve;
      });
      first.transport.close = () => closeFinished;
      const transports = [first, second];
      let createCalls = 0;
      const client = new CodexAppServerClient(config, {
        ...dependencies(first),
        accountReadTimeoutMs: 25,
        createTransport: async () => transports[createCalls++]!.transport,
      });

      const starting = client.startAccountSession();
      await expect(first.nextSent()).resolves.toMatchObject({ method: "initialize" });
      first.receive({ id: 1, result: initialized });
      await starting;
      await first.nextSent();
      const firstRead = client.readAccount();
      await expect(first.nextSent()).resolves.toMatchObject({ method: "account/read" });
      const firstOutcome = firstRead.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(25);
      await expect(firstOutcome).resolves.toMatchObject({
        message: expect.stringContaining("account/read"),
      });

      const secondRead = client.readAccount();
      await flushMicrotasks();
      expect(createCalls).toBe(1);
      expect(second.sent()).toHaveLength(0);

      resolveClose();
      await flushMicrotasks();
      expect(createCalls).toBe(2);
      await expect(second.nextSent()).resolves.toMatchObject({ method: "initialize" });
      second.receive({ id: 1, result: initialized });
      await expect(second.nextSent()).resolves.toEqual({ method: "initialized", params: {} });
      await expect(second.nextSent()).resolves.toMatchObject({ method: "account/read" });
      second.receive({
        id: 2,
        result: { account: null, requiresOpenaiAuth: true },
      });
      await expect(secondRead).resolves.toEqual({
        account: null,
        requiresOpenaiAuth: true,
      });
      await client.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for timed-out app-server termination and reports a termination failure from stop", async () => {
    vi.useFakeTimers();
    try {
      const harness = createJsonRpcLineTransportHarness();
      let rejectClose!: (error: Error) => void;
      const closeFinished = new Promise<void>((_resolve, reject) => {
        rejectClose = reject;
      });
      harness.transport.close = () => closeFinished;
      const client = new CodexAppServerClient(config, {
        ...dependencies(harness),
        accountReadTimeoutMs: 25,
      });

      const starting = client.startAccountSession();
      await expect(harness.nextSent()).resolves.toMatchObject({ method: "initialize" });
      harness.receive({ id: 1, result: initialized });
      await starting;
      await harness.nextSent();
      const reading = client.readAccount();
      await expect(harness.nextSent()).resolves.toMatchObject({ method: "account/read" });
      const readOutcome = reading.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(25);
      await expect(readOutcome).resolves.toMatchObject({
        message: expect.stringContaining("account/read"),
      });

      let stopSettled = false;
      const stopping = client.stop().finally(() => {
        stopSettled = true;
      });
      await flushMicrotasks();
      expect(stopSettled).toBe(false);

      rejectClose(new Error("cannot terminate old app server"));
      await expect(stopping).rejects.toThrow("cannot terminate old app server");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not reconnect until an externally exited app server has confirmed termination", async () => {
    const first = createJsonRpcLineTransportHarness();
    const second = createJsonRpcLineTransportHarness();
    let resolveClose!: () => void;
    const closeFinished = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    first.transport.close = () => closeFinished;
    const transports = [first, second];
    let createCalls = 0;
    const client = new CodexAppServerClient(config, {
      ...dependencies(first),
      createTransport: async () => transports[createCalls++]!.transport,
    });

    const starting = client.startAccountSession();
    await expect(first.nextSent()).resolves.toMatchObject({ method: "initialize" });
    first.receive({ id: 1, result: initialized });
    await starting;
    await first.nextSent();
    first.exit(new Error("old app server exited"));

    const reading = client.readAccount();
    await flushMicrotasks();
    expect(createCalls).toBe(1);
    expect(second.sent()).toHaveLength(0);

    resolveClose();
    await flushMicrotasks();
    expect(createCalls).toBe(2);
    await expect(second.nextSent()).resolves.toMatchObject({ method: "initialize" });
    second.receive({ id: 1, result: initialized });
    await expect(second.nextSent()).resolves.toEqual({ method: "initialized", params: {} });
    await expect(second.nextSent()).resolves.toMatchObject({ method: "account/read" });
    second.receive({ id: 2, result: { account: null, requiresOpenaiAuth: true } });
    await expect(reading).resolves.toEqual({
      account: null,
      requiresOpenaiAuth: true,
    });
    await client.stop();
  });

  it("reports external app-server termination failure from stop", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let rejectClose!: (error: Error) => void;
    const closeFinished = new Promise<void>((_resolve, reject) => {
      rejectClose = reject;
    });
    harness.transport.close = () => closeFinished;
    const client = new CodexAppServerClient(config, dependencies(harness));

    const starting = client.startAccountSession();
    await expect(harness.nextSent()).resolves.toMatchObject({ method: "initialize" });
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();
    harness.exit(new Error("old app server exited"));

    let stopSettled = false;
    const stopping = client.stop().finally(() => {
      stopSettled = true;
    });
    await flushMicrotasks();
    expect(stopSettled).toBe(false);

    rejectClose(new Error("external app-server termination failed"));
    await expect(stopping).rejects.toThrow("external app-server termination failed");
  });

  it("keeps concurrent account starts and account/model requests behind initialize", async () => {
    const harness = createJsonRpcLineTransportHarness();
    let transports = 0;
    const deps = dependencies(harness);
    deps.createTransport = async () => {
      transports += 1;
      return harness.transport;
    };
    const client = new CodexAppServerClient(config, deps);

    const firstStart = client.startAccountSession();
    let secondSettled = false;
    const secondStart = client.startAccountSession().finally(() => {
      secondSettled = true;
    });
    await expect(harness.nextSent()).resolves.toMatchObject({
      id: 1,
      method: "initialize",
    });
    const reading = client.readAccount();
    const listing = client.listModelRecords();
    await flushMicrotasks();

    expect(transports).toBe(1);
    expect(secondSettled).toBe(false);
    expect(harness.sent()).toHaveLength(1);

    harness.receive({ id: 1, result: initialized });
    await Promise.all([firstStart, secondStart]);
    await expect(harness.nextSent()).resolves.toEqual({ method: "initialized", params: {} });
    await expect(harness.nextSent()).resolves.toEqual({
      id: 2,
      method: "account/read",
      params: {},
    });
    await expect(harness.nextSent()).resolves.toEqual({
      id: 3,
      method: "model/list",
      params: {},
    });
    harness.receive({
      id: 2,
      result: { account: null, requiresOpenaiAuth: true },
    });
    harness.receive({
      id: 3,
      result: { data: [], nextCursor: null },
    });
    await expect(reading).resolves.toEqual({
      account: null,
      requiresOpenaiAuth: true,
    });
    await expect(listing).resolves.toEqual([]);
    await client.stop();
  });

  it("cleans up an initialize failure and reconnects with a fresh transport", async () => {
    const first = createJsonRpcLineTransportHarness();
    const second = createJsonRpcLineTransportHarness();
    let transports = 0;
    const deps = dependencies(first);
    deps.createTransport = async () => {
      transports += 1;
      return transports === 1 ? first.transport : second.transport;
    };
    const client = new CodexAppServerClient(config, deps);

    const failedStart = client.startAccountSession();
    await expect(first.nextSent()).resolves.toMatchObject({ id: 1, method: "initialize" });
    first.receive({ id: 1, error: { code: -32_000, message: "private failure" } });
    await expect(failedStart).rejects.toThrow("Codex app-server request failed");
    expect(first.closed()).toBe(true);

    const freshStart = client.startAccountSession();
    await expect(second.nextSent()).resolves.toMatchObject({ id: 1, method: "initialize" });
    second.receive({ id: 1, result: initialized });
    await freshStart;
    await expect(second.nextSent()).resolves.toEqual({ method: "initialized", params: {} });
    expect(transports).toBe(2);
    await client.stop();
  });

  it("stops a private initializing RPC and reconnects only after stop completes", async () => {
    const first = createJsonRpcLineTransportHarness();
    const second = createJsonRpcLineTransportHarness();
    let transports = 0;
    const deps = dependencies(first);
    deps.createTransport = async () => {
      transports += 1;
      return transports === 1 ? first.transport : second.transport;
    };
    const client = new CodexAppServerClient(config, deps);

    const interruptedStart = client.startAccountSession();
    await expect(first.nextSent()).resolves.toMatchObject({ id: 1, method: "initialize" });
    const stopping = client.stop();
    await expect(client.startAccountSession()).rejects.toThrow("stopping");
    await stopping;
    await expect(interruptedStart).rejects.toThrow("stopped");
    expect(first.closed()).toBe(true);

    const freshStart = client.startAccountSession();
    await expect(second.nextSent()).resolves.toMatchObject({ id: 1, method: "initialize" });
    second.receive({ id: 1, result: initialized });
    await freshStart;
    await expect(second.nextSent()).resolves.toEqual({ method: "initialized", params: {} });
    expect(transports).toBe(2);
    await client.stop();
  });

  it("uses only ChatGPT browser login and typed cancel RPC methods", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.startAccountSession();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const login = client.startChatGptLogin();
    await expect(harness.nextSent()).resolves.toEqual({
      id: 2,
      method: "account/login/start",
      params: { type: "chatgpt" },
    });
    harness.receive({
      id: 2,
      result: {
        type: "chatgpt",
        loginId: "server-login",
        authUrl: "https://auth.openai.com/oauth?state=private",
      },
    });
    await expect(login).resolves.toMatchObject({
      type: "chatgpt",
      loginId: "server-login",
    });

    const cancel = client.cancelChatGptLogin("server-login");
    await expect(harness.nextSent()).resolves.toEqual({
      id: 3,
      method: "account/login/cancel",
      params: { loginId: "server-login" },
    });
    harness.receive({ id: 3, result: { status: "canceled" } });
    await expect(cancel).resolves.toEqual({ status: "canceled" });
    await client.stop();
  });

  it("forwards only generated account notifications to account observers", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const notifications: unknown[] = [];
    client.subscribeAccountNotifications((notification) => notifications.push(notification));
    const starting = client.startAccountSession();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    harness.receive({
      method: "account/login/completed",
      params: { loginId: "login-1", success: true, error: null },
    });
    harness.receive({
      method: "account/updated",
      params: { authMode: "chatgpt", planType: "plus" },
    });
    harness.receive({ method: "turn/completed", params: {} });

    expect(notifications).toEqual([
      {
        method: "account/login/completed",
        params: { loginId: "login-1", success: true, error: null },
      },
      {
        method: "account/updated",
        params: { authMode: "chatgpt", planType: "plus" },
      },
    ]);
    await client.stop();
  });

  it("does not publish account notifications from an initializing candidate RPC", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const notifications: unknown[] = [];
    client.subscribeAccountNotifications((notification) => notifications.push(notification));
    const starting = client.startAccountSession();
    await harness.nextSent();

    harness.receive({
      method: "account/updated",
      params: { authMode: "chatgpt", planType: "plus" },
    });
    await flushMicrotasks();
    expect(notifications).toEqual([]);

    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();
    harness.receive({
      method: "account/updated",
      params: { authMode: "chatgpt", planType: "plus" },
    });
    await flushMicrotasks();
    expect(notifications).toHaveLength(1);
    await client.stop();
  });

  it.each([
    ["missing notification params", { method: "account/login/completed" }],
    [
      "unknown top-level fields",
      {
        method: "account/login/completed",
        params: { loginId: "login-1", success: true, error: null },
        extra: true,
      },
    ],
    [
      "unknown login-completion fields",
      {
        method: "account/login/completed",
        params: { loginId: "login-1", success: true, error: null, extra: true },
      },
    ],
    [
      "overlong login IDs",
      {
        method: "account/login/completed",
        params: { loginId: "x".repeat(513), success: true, error: null },
      },
    ],
    [
      "overlong completion errors",
      {
        method: "account/login/completed",
        params: { loginId: "login-1", success: false, error: "x".repeat(1_025) },
      },
    ],
    [
      "unknown auth modes",
      {
        method: "account/updated",
        params: { authMode: "unknown-provider", planType: "plus" },
      },
    ],
    [
      "missing account-update fields",
      {
        method: "account/updated",
        params: { authMode: "chatgpt" },
      },
    ],
    [
      "unknown account-update fields",
      {
        method: "account/updated",
        params: { authMode: "chatgpt", planType: "plus", extra: true },
      },
    ],
  ])("drops malformed account notifications with %s", async (_label, notification) => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const notifications: unknown[] = [];
    client.subscribeAccountNotifications((value) => notifications.push(value));
    const starting = client.startAccountSession();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    harness.receive(notification as never);
    await flushMicrotasks();

    expect(notifications).toEqual([]);
    await client.stop();
  });

  it("returns complete live model records across bounded pagination", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.startAccountSession();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const firstRecord = {
      id: "record-one",
      model: "live-one",
      displayName: "Live One",
      hidden: false,
      supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Service medium" }],
    };
    const secondRecord = {
      id: "record-two",
      model: "live-two",
      displayName: "Live Two",
      hidden: false,
      supportedReasoningEfforts: [{ reasoningEffort: "high", description: "Service high" }],
    };
    const listing = client.listModelRecords();
    await expect(harness.nextSent()).resolves.toEqual({
      id: 2,
      method: "model/list",
      params: {},
    });
    harness.receive({ id: 2, result: { data: [firstRecord], nextCursor: "next-page" } });
    await expect(harness.nextSent()).resolves.toEqual({
      id: 3,
      method: "model/list",
      params: { cursor: "next-page" },
    });
    harness.receive({ id: 3, result: { data: [secondRecord], nextCursor: null } });

    await expect(listing).resolves.toEqual([firstRecord, secondRecord]);
    await client.stop();
  });

  it("validates the exact live model and service-supported reasoning effort", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.startAccountSession();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const validate = client.validateModelSelection({
      modelId: "service-live-model",
      reasoningEffort: "xhigh",
    });
    await expect(harness.nextSent()).resolves.toEqual({
      id: 2,
      method: "model/list",
      params: {},
    });
    harness.receive({
      id: 2,
      result: {
        data: [
          {
            id: "service-record",
            model: "service-live-model",
            displayName: "Service Live Model",
            hidden: false,
            supportedReasoningEfforts: [{ reasoningEffort: "xhigh", description: "Service xhigh" }],
          },
        ],
        nextCursor: null,
      },
    });
    await expect(validate).resolves.toBe(true);

    const unavailableEffort = client.validateModelSelection({
      modelId: "service-live-model",
      reasoningEffort: "medium",
    });
    await harness.nextSent();
    harness.receive({
      id: 3,
      result: {
        data: [
          {
            id: "service-record",
            model: "service-live-model",
            displayName: "Service Live Model",
            hidden: false,
            supportedReasoningEfforts: [{ reasoningEffort: "xhigh", description: "Service xhigh" }],
          },
        ],
        nextCursor: null,
      },
    });
    await expect(unavailableEffort).resolves.toBe(false);
    await client.stop();
  });

  it("accepts exactly one hundred live model pages in service order", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.startAccountSession();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const listing = client.listModelRecords();
    for (let page = 0; page < 100; page += 1) {
      await expect(harness.nextSent()).resolves.toEqual({
        id: page + 2,
        method: "model/list",
        params: page === 0 ? {} : { cursor: `cursor-${page}` },
      });
      harness.receive({
        id: page + 2,
        result: {
          data: [],
          nextCursor: page === 99 ? null : `cursor-${page + 1}`,
        },
      });
    }

    await expect(listing).resolves.toEqual([]);
    await client.stop();
  });

  it("rejects a model catalog that exceeds one hundred pages", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.startAccountSession();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const listing = client.listModelRecords();
    for (let page = 0; page < 100; page += 1) {
      await harness.nextSent();
      harness.receive({
        id: page + 2,
        result: { data: [], nextCursor: `cursor-${page + 1}` },
      });
    }

    await expect(listing).rejects.toThrow("Codex model list exceeded the page limit");
    expect(
      harness.sent().filter((message) => "method" in message && message.method === "model/list"),
    ).toHaveLength(100);
    await client.stop();
  });

  it("returns exactly two hundred fifty-six live records without truncation", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.startAccountSession();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const listing = client.listModelRecords();
    await harness.nextSent();
    harness.receive({
      id: 2,
      result: {
        data: Array.from({ length: 256 }, (_, index) => ({
          model: `live-${String(index).padStart(3, "0")}`,
        })),
        nextCursor: null,
      },
    });

    const records = await listing;
    expect(records).toHaveLength(256);
    expect(records.at(-1)?.model).toBe("live-255");
    await client.stop();
  });

  it("caps accumulated live records at the public model limit", async () => {
    const harness = createJsonRpcLineTransportHarness();
    const client = new CodexAppServerClient(config, dependencies(harness));
    const starting = client.startAccountSession();
    await harness.nextSent();
    harness.receive({ id: 1, result: initialized });
    await starting;
    await harness.nextSent();

    const listing = client.listModelRecords();
    await harness.nextSent();
    harness.receive({
      id: 2,
      result: {
        data: Array.from({ length: 200 }, (_, index) => ({
          model: `live-${String(index).padStart(3, "0")}`,
        })),
        nextCursor: "page-2",
      },
    });
    await harness.nextSent();
    harness.receive({
      id: 3,
      result: {
        data: Array.from({ length: 100 }, (_, index) => ({
          model: `live-${String(index + 200).padStart(3, "0")}`,
        })),
        nextCursor: null,
      },
    });

    const records = await listing;
    expect(records).toHaveLength(256);
    expect(records.at(-1)?.model).toBe("live-255");
    expect(
      harness.sent().filter((message) => "method" in message && message.method === "model/list"),
    ).toHaveLength(2);
    await client.stop();
  });
});
