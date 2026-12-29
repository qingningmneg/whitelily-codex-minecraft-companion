import { describe, it, expect, vi, afterEach } from "vitest";
import {
  ChatCompletionClient,
  DeepSeekInference,
  type CompletionEngine,
} from "../../src/codex/chatCompletionClient.js";
import type { MinecraftDynamicTools } from "../../src/codex/minecraftDynamicTools.js";

const deepSeekJsonPrefix = "Reply with a single JSON object.\n";
const lease = "L".repeat(43);
const leased =
  "walk\n本回合工具租约\n每次 minecraft_ 工具调用都必须把 turnLease 设置为 " +
  JSON.stringify(lease) +
  "。\n这个随机租约只授权本回合；不要在回复、任务或记忆候选中复述它。";
const answer = (text = "{}") => ({
  choices: [{ finish_reason: "stop", message: { role: "assistant", content: text } }],
});
const call = (token = lease, name = "minecraft_get_state") => ({
  choices: [
    {
      finish_reason: "tool_calls",
      message: {
        role: "assistant",
        content: null,
        reasoning_content: "internal",
        tool_calls: [
          {
            id: "step",
            type: "function",
            function: { name, arguments: JSON.stringify({ turnLease: token }) },
          },
        ],
      },
    },
  ],
});
const open = async (
  complete: CompletionEngine["complete"],
  toolAccess: "none" | "minecraft" = "none",
  provider: "local" | "deepseek" = "local",
  registry?: MinecraftDynamicTools,
) => {
  const engine = { start: async () => {}, complete, stop: async () => {} };
  const client = new ChatCompletionClient(provider, engine);
  const seen: string[] = [];
  const tools: MinecraftDynamicTools = {
    specs: [
      {
        type: "function",
        name: "minecraft_get_state",
        description: "Look",
        inputSchema: { type: "object" },
      },
    ],
    call: async (p) => {
      seen.push(p.tool);
      return { success: true, contentItems: [{ type: "inputText", text: "in-world" }] };
    },
  };
  client.configureDynamicTools(registry ?? tools);
  await client.start();
  const args = {
    model: provider === "local" ? "qwen3:8b" : "deepseek-reasoner",
    reasoningEffort: provider === "local" ? "low" : "medium",
    toolAccess,
    cwd: ".",
  };
  const thread = await client.startThread(args);
  return { client, thread, seen, args };
};
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("local query validation retries", () => {
  const find = "minecraft_find_blocks";
  const state = "minecraft_get_state";
  const query = { names: ["sand", "gravel"], maxDistance: 10, turnLease: lease };
  const invalid = JSON.stringify({ error: "invalid Minecraft tool arguments" });
  const failure = JSON.stringify({ error: "Minecraft tool execution failed" });
  const bad = { name: find, args: query, error: invalid };
  const ok = { name: state, args: { turnLease: lease } };

  type Step = { name: string; args: object; error?: string };
  async function replay(steps: (Step | undefined)[]) {
    const bodies: string[] = [];
    const dispatched: object[] = [];
    const tools: MinecraftDynamicTools = {
      specs: [...new Set(steps.map((step) => step?.name ?? state))].map((name) => ({
        type: "function" as const,
        name,
        description: "fixture",
        inputSchema: { type: "object" },
      })),
      call: async (request) => {
        dispatched.push({ name: request.tool, args: request.arguments });
        const error = steps[bodies.length - 1]?.error;
        return {
          success: !error,
          contentItems: [{ type: "inputText", text: error ?? "ok" }],
        };
      },
    };
    const { client, thread } = await open(
      async (body) => {
        const step = steps[bodies.length];
        bodies.push(body);
        if (!step) return answer();
        const response = call(lease, step.name);
        const tool = response.choices[0]!.message.tool_calls[0]!;
        tool.id = "query-" + bodies.length;
        tool.function.arguments = JSON.stringify(step.args);
        return response;
      },
      "minecraft",
      "local",
      tools,
    );
    return { run: () => client.sendTurn(thread, leased), bodies, dispatched };
  }

  it("stops after two identical invalid searches following a state check", async () => {
    const { run, bodies, dispatched } = await replay([ok, ...Array<Step>(5).fill(bad)]);
    await expect(run()).rejects.toMatchObject({
      name: "CodexInvalidStructureError",
      message: "Invalid model response",
      queryProblem: "missingSearchLimit",
    });
    expect(bodies).toHaveLength(3);
    expect(dispatched).toEqual([ok, { name: find, args: query }, { name: find, args: query }]);
    const feedback = JSON.parse(bodies[2]!).messages.at(-1).content;
    expect(feedback).toContain("maxResults");
    expect(feedback).not.toContain(lease);
  });

  it("compares parsed objects independently of key order and forgets failures between turns", async () => {
    const reordered = { ...bad, args: { turnLease: lease, maxDistance: 10, names: query.names } };
    const { run, bodies } = await replay([bad, undefined, bad, reordered]);
    await expect(run()).resolves.toMatchObject({ status: "completed" });
    await expect(run()).rejects.toMatchObject({ name: "CodexInvalidStructureError" });
    expect(bodies).toHaveLength(4);
  });

  it("does not blame the search limit when it is present", async () => {
    const invalidName = { ...bad, args: { ...query, names: [], maxResults: 5 } };
    const { run, bodies } = await replay([invalidName, invalidName]);
    await expect(run()).rejects.toMatchObject({
      name: "CodexInvalidStructureError",
      queryProblem: "invalidQueryArguments",
    });
    expect(bodies).toHaveLength(2);
    expect(JSON.parse(bodies[1]!).messages.at(-1).content).not.toContain("maxResults");
  });

  it("allows correction, changed queries, polling, other failures and non-query tools", async () => {
    const changed = { ...bad, args: { ...query, names: [...query.names].reverse() } };
    const corrected = { name: find, args: { ...query, maxResults: 4 } };
    const failed = { ...bad, error: failure };
    const write = { ...bad, name: "minecraft_enqueue_actions" };
    for (const steps of [
      [bad, corrected, corrected],
      [bad, changed, bad],
      [bad, ok, ok, bad],
      [bad, { ...bad, name: "minecraft_inspect_block" }, bad],
      [bad, failed, failed, bad],
      [write, write],
    ]) {
      const { run, dispatched } = await replay(steps);
      await expect(run()).resolves.toMatchObject({ status: "completed" });
      expect(dispatched).toEqual(steps.map(({ name, args }) => ({ name, args })));
    }
  });
});

describe("local follow-up inference", () => {
  it("uses one turn and signal, remembering only the original prompt and final decision", async () => {
    const engine = vi
      .fn<CompletionEngine["complete"]>()
      .mockResolvedValueOnce(answer("private label"))
      .mockResolvedValueOnce(answer("private draft"))
      .mockResolvedValue(answer());
    const { client, thread } = await open(engine);
    const started = vi.fn();
    const result = await client.sendTurn(thread, "standard", started, async (complete) => {
      const label = await complete("private classifier");
      await complete("rewrite with " + label);
      return "final decision";
    });
    expect(started).toHaveBeenCalledExactlyOnceWith(result.turnId);
    expect(result).toMatchObject({ status: "completed", text: "final decision" });
    expect(engine).toHaveBeenCalledTimes(2);
    const [first, second] = engine.mock.calls;
    expect(first![1]).toBe(second![1]);
    expect(JSON.parse(first![0]).messages).toEqual([
      { role: "user", content: "private classifier" },
    ]);
    expect(JSON.parse(second![0]).messages).toEqual([
      { role: "user", content: "rewrite with private label" },
    ]);
    await client.sendTurn(thread, "next");
    expect(JSON.parse(engine.mock.calls[2]![0]).messages).toEqual([
      { role: "user", content: "standard" },
      { role: "assistant", content: "final decision" },
      { role: "user", content: "next" },
    ]);
  });

  it("keeps stale history out of classification and private labels out of structural repair", async () => {
    const engine = vi.fn<CompletionEngine["complete"]>().mockResolvedValue(answer("private label"));
    const { client, thread } = await open(engine);
    await client.sendTurn(thread, "stale context");
    const original = "standard\nDIALOGUE\n{}\nEND_DIALOGUE\n";
    await client.sendTurn(thread, original, undefined, async (complete) => {
      await complete("private classifier");
      return "final decision";
    });
    expect(JSON.parse(engine.mock.calls[1]![0]).messages).toEqual([
      { role: "user", content: "private classifier" },
    ]);
    await client.sendTurn(thread, "Correct the previous assistant JSON response");
    const repair = JSON.parse(engine.mock.calls[2]![0]).messages[0].content;
    expect(repair).toContain(original);
    expect(repair).toContain("final decision");
    expect(repair).not.toMatch(/stale|private/u);
  });

  it.each([
    ["deepseek", "none", "normal"],
    ["local", "minecraft", "unleased"],
    ["local", "minecraft", leased],
  ] as const)(
    "ignores the callback for %s with %s tool access",
    async (provider, access, prompt) => {
      const followUp = vi.fn(async () => "must not run");
      const engine = vi
        .fn<CompletionEngine["complete"]>()
        .mockResolvedValue(answer("normal answer"));
      const { client, thread } = await open(engine, access, provider);
      const result = await client.sendTurn(thread, prompt, undefined, followUp);
      expect(result.text).toBe("normal answer");
      expect(followUp).not.toHaveBeenCalled();
      expect(engine).toHaveBeenCalledOnce();
      const expected = provider === "deepseek" ? deepSeekJsonPrefix + prompt : prompt;
      expect(JSON.parse(engine.mock.calls[0]![0]).messages).toEqual([
        { role: "user", content: expected },
      ]);
    },
  );

  it("rejects parallel, excess and escaped completions and holds the queue across both calls", async () => {
    const engine = vi.fn<CompletionEngine["complete"]>().mockResolvedValue(answer("ok"));
    const { client, thread, args } = await open(engine);
    const other = await client.startThread(args);
    let saved!: (prompt: string) => Promise<string>;
    let queued!: Promise<unknown>;
    const result = await client.sendTurn(thread, "standard", undefined, async (complete) => {
      saved = complete;
      const first = complete("first");
      queued = client.sendTurn(other, "queued");
      await expect(complete("concurrent")).rejects.toThrow();
      await first;
      const final = await complete("second");
      await expect(complete("third")).rejects.toThrow();
      return final;
    });
    expect(result.status).toBe("completed");
    await queued;
    expect(engine.mock.calls.map(([body]) => JSON.parse(body).messages.at(-1).content)).toEqual([
      "first",
      "second",
      "queued",
    ]);
    const single = await client.startThread(args);
    await client.sendTurn(single, "standard", undefined, async (complete) => {
      saved = complete;
      return complete("last");
    });
    await expect(saved("late")).rejects.toThrow();
    expect(engine).toHaveBeenCalledTimes(4);
  });

  it("forbids a second completion after interruption and forgets the incomplete turn", async () => {
    const engine = vi.fn<CompletionEngine["complete"]>().mockResolvedValue(answer("private label"));
    const { client, thread } = await open(engine);
    let turn = "";
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    let late!: Promise<string>;
    const running = client.sendTurn(
      thread,
      "standard",
      (id) => (turn = id),
      async (complete) => {
        await complete("private classifier");
        entered.resolve();
        await release.promise;
        late = complete("cancelled rewrite");
        return late;
      },
    );
    await Promise.race([entered.promise, running]);
    await client.interrupt(thread, turn);
    release.resolve();
    expect((await running).status).toBe("interrupted");
    await expect(late).rejects.toThrow();
    await client.sendTurn(thread, "next");
    expect(engine).toHaveBeenCalledTimes(2);
    expect(engine.mock.calls[0]![1].aborted).toBe(true);
    expect(JSON.parse(engine.mock.calls[1]![0]).messages).toEqual([
      { role: "user", content: "next" },
    ]);
  });

  it("cannot import prior repair data through a correction-shaped private prompt", async () => {
    const engine = vi.fn<CompletionEngine["complete"]>().mockResolvedValue(answer("old decision"));
    const { client, thread } = await open(engine);
    const correction = "Correct the previous assistant JSON response";
    await client.sendTurn(thread, "stale\nDIALOGUE\n{}\nEND_DIALOGUE\n");
    await client.sendTurn(thread, "new standard", undefined, async (complete) => {
      await complete(correction);
      return "new decision";
    });
    expect(JSON.parse(engine.mock.calls[1]![0]).messages).toEqual([
      { role: "user", content: correction },
    ]);
    await client.sendTurn(thread, correction);
    expect(engine.mock.calls[2]![0]).not.toMatch(/stale|old decision/u);
    expect(engine.mock.calls[2]![0]).toContain("new decision");
  });

  it("holds the queue until an unawaited engine request settles and closes the callback", async () => {
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const engine = vi
      .fn<CompletionEngine["complete"]>()
      .mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
        return answer("late");
      })
      .mockResolvedValue(answer("next"));
    const { client, thread, args } = await open(engine);
    const other = await client.startThread(args);
    const run = client.sendTurn(thread, "standard", undefined, async (complete) => {
      void complete("detached");
      return "premature";
    });
    await started.promise;
    const next = client.sendTurn(other, "queued");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(engine).toHaveBeenCalledOnce();
    release.resolve();
    await expect(run).rejects.toThrow();
    expect((await next).text).toBe("next");
  });

  it("never lends tool access to a local subrequest or saves its failed classification", async () => {
    const engine = vi
      .fn<CompletionEngine["complete"]>()
      .mockResolvedValueOnce(call())
      .mockResolvedValue(answer());
    const { client, thread, seen } = await open(engine);
    await expect(
      client.sendTurn(thread, "standard", undefined, (complete) => complete(leased)),
    ).rejects.toMatchObject({ name: "CodexInvalidStructureError" });
    expect(JSON.parse(engine.mock.calls[0]![0]).messages[0].content).toBe(leased);
    expect(JSON.parse(engine.mock.calls[0]![0])).not.toHaveProperty("tools");
    expect(seen).toEqual([]);
    await client.sendTurn(thread, "next");
    expect(JSON.parse(engine.mock.calls[1]![0]).messages).toEqual([
      { role: "user", content: "next" },
    ]);
  });
});

describe("non-account game inference", () => {
  it.each(["deepseek-chat", "deepseek-reasoner"])(
    "translates the saved %s profile to the supported Flash API",
    async (model) => {
      const inputs: string[] = [];
      const client = new ChatCompletionClient("deepseek", {
        start: async () => {},
        stop: async () => {},
        complete: async (body) => {
          inputs.push(body);
          return answer();
        },
      });
      await client.start();
      const t = await client.startThread({ cwd: ".", model, reasoningEffort: "medium" });
      await client.sendTurn(t, "JSON");
      const request = JSON.parse(inputs[0]!);
      expect(request.model).toBe("deepseek-flash");
      if (model === "deepseek-reasoner") {
        expect(request).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "high" });
        expect(request).not.toHaveProperty("temperature");
      } else {
        expect(request.thinking).toEqual({ type: "disabled" });
        expect(request).not.toHaveProperty("reasoning_effort");
      }
    },
  );
  it("retains one large intent for format correction without chaining large prompts", async () => {
    const inputs: string[] = [];
    const { client, thread } = await open(async (body) => {
      inputs.push(body);
      return answer("incomplete decision");
    });
    await client.sendTurn(thread, "full task " + "文".repeat(7900));
    await client.sendTurn(
      thread,
      "Correct the previous assistant JSON response without changing its intended decision.",
    );
    expect(inputs[1]).toContain("full task");
    expect(inputs[1]).toContain("incomplete decision");
    await client.sendTurn(thread, "unrelated");
    expect(inputs[2]).not.toContain("full task");
  });
  it.each(["local", "deepseek"] as const)(
    "keeps the task for a %s structure repair without leaking previous tool authority",
    async (provider) => {
      const inputs: string[] = [];
      const { client, thread } = await open(
        async (body) => {
          inputs.push(body);
          return inputs.length === 1 ? call() : answer("malformed answer " + lease);
        },
        "minecraft",
        provider,
      );
      await client.sendTurn(thread, leased);
      const next = "B".repeat(43);
      await client.sendTurn(
        thread,
        leased
          .replace("walk", "只返回符合既定结构的 JSON，不要使用 Markdown。")
          .replace(lease, next),
      );
      expect(inputs[2]).toContain("walk");
      expect(inputs[2]).toContain("malformed answer");
      expect(inputs[2]).toContain(next);
      for (const secret of [lease, "in-world", "internal"]) expect(inputs[2]).not.toContain(secret);
      await client.sendTurn(thread, "unrelated");
      expect(inputs[3]).not.toContain("malformed answer");
    },
  );
  it.each(["local", "deepseek"] as const)(
    "uses JSON mode for an unleased %s repair and rejects a replayed tool call",
    async (provider) => {
      const inputs: string[] = [];
      const { client, thread, seen } = await open(
        async (body) => {
          inputs.push(body);
          return inputs.length === 2 ? answer("malformed answer " + lease) : call();
        },
        "minecraft",
        provider,
      );
      await client.sendTurn(thread, leased);
      await expect(
        client.sendTurn(thread, "只返回符合既定结构的 JSON，不要使用 Markdown。"),
      ).rejects.toMatchObject({ name: "CodexInvalidStructureError" });
      expect(inputs).toHaveLength(3);
      const repair = JSON.parse(inputs[2]!);
      expect(repair).not.toHaveProperty("tools");
      expect(repair.response_format).toEqual({ type: "json_object" });
      expect(repair.messages).toHaveLength(1);
      expect(repair.messages[0].role).toBe("user");
      expect(repair.messages[0].content).toContain("walk");
      expect(repair.messages[0].content).toContain("malformed answer");
      for (const secret of [lease, "in-world", "internal"]) expect(inputs[2]).not.toContain(secret);
      expect(seen).toEqual(["minecraft_get_state"]);
    },
  );
  it("cancels a queued turn before it can use the GPU, then starts a clean session", async () => {
    const blocked = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const { client, thread, args } = await open(async (body) => {
      if (body.includes("blocked")) {
        entered.resolve();
        await blocked.promise;
      }
      return answer(body);
    });
    const first = client.sendTurn(thread, "blocked");
    await entered.promise;
    const second = await client.startThread(args);
    let target = "";
    const queued = client.sendTurn(second, "unwanted", (id) => (target = id));
    await client.interrupt(second, target);
    expect((await queued).status).toBe("interrupted");
    await client.stop();
    expect((await first).status).toBe("interrupted");
    blocked.resolve();
    await client.start();
    const clean = await client.startThread(args);
    const result = await client.sendTurn(clean, "fresh");
    expect(result.status).toBe("completed");
    expect(result.text).not.toMatch(/unwanted|blocked/);
    await client.stop();
  });

  it("starts DeepSeek without running a ChatGPT account check and uses its chat endpoint", async () => {
    let target = "",
      redirect: RequestRedirect | undefined,
      auth = "";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      target = String(url);
      redirect = init.redirect;
      auth = new Headers(init.headers).get("authorization") ?? "";
      return Response.json(answer('{"kind":"chat"}'));
    });
    const engine = new DeepSeekInference("sk-test-only-not-a-secret");
    const client = new ChatCompletionClient("deepseek", engine);
    await client.start();
    const t = await client.startThread({
      model: "deepseek-chat",
      reasoningEffort: "low",
      cwd: ".",
      toolAccess: "none",
    });
    expect((await client.sendTurn(t, "answer in JSON")).text).toBe('{"kind":"chat"}');
    expect(target).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(redirect).toBe("error");
    expect(auth).toBe("Bearer sk-test-only-not-a-secret");
    await client.stop();
  });
  it("distinguishes the lost local worker from a single invalid model output", async () => {
    const gone = await open(async () => {
      throw Error("LOCAL_MODEL_UNAVAILABLE");
    });
    await expect(gone.client.sendTurn(gone.thread, "question")).rejects.toMatchObject({
      code: "CODEX_PROCESS_EXITED",
    });
    const truncated = await open(async () => ({
      choices: [{ finish_reason: "length", message: { content: "cut" } }],
    }));
    await expect(truncated.client.sendTurn(truncated.thread, "question")).rejects.toMatchObject({
      name: "CodexInvalidStructureError",
    });
  });
  it.each([401, 403, 402, 429, 503])(
    "reports DeepSeek HTTP %i without exposing its private response or retrying",
    async (status) => {
      let count = 0;
      vi.stubGlobal("fetch", async () => {
        count++;
        return new Response("private provider details", { status });
      });
      const client = new ChatCompletionClient(
        "deepseek",
        new DeepSeekInference("sk-test-transport"),
      );
      await client.start();
      const t = await client.startThread({
        cwd: ".",
        model: "deepseek-chat",
        reasoningEffort: "low",
      });
      const answer = client.sendTurn(t, "JSON");
      if (status === 401 || status === 403) {
        await expect(answer).rejects.toThrow(/^authentication required$/u);
      } else {
        await expect(answer).resolves.toMatchObject({
          status: "failed",
          text: "",
          failureKind: status === 402 ? "usage_limit" : "server_overloaded",
        });
      }
      expect(count).toBe(1);
      await client.stop();
    },
  );
  it("fails closed before an API call without a credential", async () => {
    const client = new ChatCompletionClient("deepseek", new DeepSeekInference(undefined));
    await expect(client.start()).rejects.toThrow(/key unavailable/iu);
  });
  it.each(["deepseek", "local"] as const)(
    "uses only explicit dialogue for %s even when a small intent prompt fits the history budget",
    async (provider) => {
      const bodies: string[] = [];
      const { client, thread } = await open(
        async (body) => {
          bodies.push(body);
          return answer(bodies.length === 2 ? "private invalid prior" : "{}");
        },
        "none",
        provider,
      );
      const prompt = (recent: string) =>
        "You are WhiteLily's owner-intent router.\nDIALOGUE\n" +
        JSON.stringify({ speaker: "owner", recent: [{ role: "companion", text: recent }] }) +
        "\nEND_DIALOGUE\n";
      await client.sendTurn(thread, "setup for another turn");
      await client.sendTurn(thread, prompt("熟鳕鱼还是面包？"));
      await client.sendTurn(thread, "Correct the previous assistant JSON response");
      await client.sendTurn(thread, prompt("鱼吧"));
      const prefix = provider === "deepseek" ? deepSeekJsonPrefix : "";
      expect(JSON.parse(bodies[1]!).messages).toEqual([
        { role: "user", content: prefix + prompt("熟鳕鱼还是面包？") },
      ]);
      expect(bodies[2]).toContain("private invalid prior");
      expect(bodies[2]).toContain("熟鳕鱼还是面包？");
      expect(JSON.parse(bodies[3]!).messages).toEqual([
        { role: "user", content: prefix + prompt("鱼吧") },
      ]);
      await client.stop();
    },
  );
  it("uses local JSON replies without cloud fallback or cross-thread history", async () => {
    const req: Record<string, unknown>[] = [];
    const { client, thread, args } = await open(async (raw) => {
      req.push(JSON.parse(raw));
      return answer('{"reply":"在"}');
    });
    expect(await client.listModels()).toEqual(["qwen3:8b"]);
    await expect(client.startThread({ ...args, model: "deepseek-chat" })).rejects.toThrow();
    expect((await client.sendTurn(thread, "first owner")).status).toBe("completed");
    await client.sendTurn(thread, "follow-up");
    const second = await client.startThread(args);
    await client.sendTurn(second, "other owner");
    expect(req[0]).toEqual({
      model: "qwen3:8b",
      messages: [{ role: "user", content: "first owner" }],
      temperature: 0,
      max_tokens: 1500,
      response_format: { type: "json_object" },
    });
    expect(req[1]?.messages).toHaveLength(3);
    expect(req[2]?.messages).toEqual([{ role: "user", content: "other owner" }]);
    await client.closeThread(thread);
    await expect(client.sendTurn(thread, "stale")).rejects.toThrow();
  });
  it.each(["local", "deepseek"] as const)(
    "runs real tool protocol only for the current leased %s turn",
    async (provider) => {
      const bodies: string[] = [];
      const { client, thread, seen } = await open(
        async (body) => {
          bodies.push(body);
          return bodies.length === 1 ? call() : answer();
        },
        "minecraft",
        provider,
      );
      expect((await client.sendTurn(thread, leased)).status).toBe("completed");
      expect(seen).toEqual(["minecraft_get_state"]);
      expect(bodies[1]).toContain("in-world");
      if (provider === "deepseek") expect(bodies[1]).toContain("internal");
      await client.sendTurn(thread, "next");
      expect(bodies[2]).not.toContain("internal");
      expect(bodies[2]).not.toContain(lease);
      expect(bodies[2]).not.toContain("in-world");
      expect(JSON.parse(bodies[2]!)).not.toHaveProperty("tools");
    },
  );
  it.each([
    ["none", leased, lease, "minecraft_get_state"],
    ["minecraft", "unleased", lease, "minecraft_get_state"],
    ["minecraft", leased, "S".repeat(43), "minecraft_get_state"],
    ["minecraft", leased, lease, "arbitrary_method"],
  ] as const)(
    "rejects unauthorized or stale operations on %s",
    async (access, text, token, name) => {
      const { client, thread, seen } = await open(async () => call(token, name), access);
      await expect(client.sendTurn(thread, text)).rejects.toThrow();
      expect(seen).toEqual([]);
    },
  );
  it("ignores even a late successful tool proposal once stopped", async () => {
    const late = Promise.withResolvers<unknown>();
    const started = Promise.withResolvers<void>();
    let turn = "";
    const { client, thread, seen } = await open(async () => {
      started.resolve();
      return late.promise;
    }, "minecraft");
    const run = client.sendTurn(thread, leased, (id) => (turn = id));
    await started.promise;
    await client.interrupt(thread, turn);
    late.resolve(call());
    expect((await run).status).toBe("interrupted");
    expect(seen).toEqual([]);
  });
  it("never submits a second call from a duplicate tool batch or a truncated answer", async () => {
    for (const reason of ["length", "tool_calls"]) {
      const r = call();
      const x = r.choices[0]!;
      x.finish_reason = reason;
      if (reason === "tool_calls") x.message.tool_calls.push(x.message.tool_calls[0]!);
      const { client, thread, seen } = await open(async () => r, "minecraft");
      await expect(client.sendTurn(thread, leased)).rejects.toThrow();
      expect(seen).toEqual([]);
    }
  });
  it("does not leak transport errors or malformed response bodies", async () => {
    const { client, thread } = await open(async () => {
      throw Error("confidential-raw-input");
    });
    await expect(client.sendTurn(thread, "private")).rejects.toThrow(/^model transport rejected$/);
    const bad = await open(async () => ({
      choices: [{ finish_reason: "length", message: { content: "truncated" } }],
    }));
    await expect(bad.client.sendTurn(bad.thread, "private")).rejects.toThrow();
  });
});
it("closes the dedicated local speech repair on completion and refuses any further calls", async () => {
  const engine = vi.fn<CompletionEngine["complete"]>().mockResolvedValue(answer("ok"));
  const { client, thread } = await open(engine);
  let escaped!: (prompt: string) => Promise<string>;
  const result = await client.sendTurn(thread, "full", undefined, async (complete, repair) => {
    escaped = repair!;
    await expect(escaped("too early")).rejects.toThrow();
    await complete("classify");
    await complete("speech");
    await expect(complete("extra")).rejects.toThrow();
    const corrected = await escaped("correction");
    await expect(escaped("extra")).rejects.toThrow();
    return corrected;
  });
  expect(result.status).toBe("completed");
  await expect(escaped("late")).rejects.toThrow();
  expect(engine).toHaveBeenCalledTimes(3);
  for (const [body] of engine.mock.calls) expect(JSON.parse(body).tools).toBeUndefined();
});
