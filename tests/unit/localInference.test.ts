import { EventEmitter } from "node:events";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalInference } from "../../src/codex/localInference.js";
import {
  localBatchSize,
  localMessage,
  prompt,
  warmLocalSequence,
} from "../../src/codex/localInferenceProtocol.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
const request = {
  model: "qwen3:8b",
  temperature: 0,
  max_tokens: 1500,
  messages: [{ role: "user", content: "read current state" }],
  response_format: { type: "json_object" },
};
const tools = [
  { type: "function", function: { name: "read_state", parameters: { type: "object" } } },
];
const body = JSON.stringify(request);

describe("offline startup warmup", () => {
  it("evaluates only fixed tokens and blocks readiness until the sequence is empty", async () => {
    const clearing = Promise.withResolvers<void>();
    const finished = vi.fn();
    const seq = {
      evaluateWithoutGeneratingNewTokens: vi.fn(async (_tokens: readonly number[]) => {}),
      clearHistory: vi.fn(() => clearing.promise),
    };
    const starting = warmLocalSequence(seq, 42).then(finished);
    await vi.waitFor(() => expect(seq.clearHistory).toHaveBeenCalledTimes(1));
    expect(finished).not.toHaveBeenCalled();
    expect(seq.evaluateWithoutGeneratingNewTokens.mock.calls.map(([tokens]) => tokens)).toEqual([
      Array(localBatchSize).fill(42),
      Array(localBatchSize / 4).fill(42),
      [42],
    ]);
    clearing.resolve();
    await starting;
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it.each(["batch", "single", "clear"])("fails closed after %s failure", async (failure) => {
    const seq = {
      evaluateWithoutGeneratingNewTokens: vi.fn(async (tokens: readonly number[]) => {
        if ((tokens.length === 1 ? "single" : "batch") === failure) throw Error(failure);
      }),
      clearHistory: vi.fn(async () => {
        if (failure === "clear") throw Error(failure);
      }),
    };
    await expect(warmLocalSequence(seq, 42)).rejects.toThrow(failure);
    expect(seq.clearHistory).toHaveBeenCalledTimes(1);
  });
});

describe("pinned Qwen3 protocol", () => {
  it("matches the evaluated template and Hermes response, including grouped tool replies", async () => {
    const file = join(process.cwd(), "tools/local-dialogue/qwen.mjs");
    const reference = await import(pathToFileURL(file).href);
    const call = { type: "function", function: { name: "read_state", arguments: "{}" } };
    const dialog = {
      ...request,
      tools,
      messages: [
        ...request.messages,
        { role: "assistant", content: "checking", tool_calls: [call, call] },
        { role: "tool", content: "first" },
        { role: "tool", content: "second" },
        { role: "user", content: "again" },
        { role: "assistant", content: null, tool_calls: [call] },
        { role: "tool", content: "third" },
      ],
    };
    const { text, names } = prompt(JSON.stringify(dialog));
    expect(text).toBe(reference.template(dialog));
    expect(prompt(body).text).toBe(reference.template(request));
    const raw = '<tool_call>{"name":"read_state","arguments":{}}</tool_call>';
    for (const reply of ["hello", raw, raw + "\n" + raw])
      expect(localMessage(reply, names)).toEqual(reference.parseCompletion(reply, tools));
  });

  it.each([
    { temperature: 1 },
    { max_tokens: 100 },
    { model: "remote" },
    { messages: [] },
    { messages: [{ role: "system" }] },
    { response_format: null },
    { response_format: null, tools: [] },
    { tools: [{ type: "not_a_tool" }] },
  ])("rejects unsupported parameters", (patch) => {
    expect(() => prompt(JSON.stringify({ ...request, ...patch }))).toThrow();
  });
  it.each([
    '<tool_call>{"name":"write","arguments":{}}</tool_call>',
    '<tool_call>{"name":"read_state","arguments":[]}</tool_call>',
    'answer <tool_call>{"name":"read_state","arguments":{}}</tool_call>',
    '<tool_call>{"name":"read_state","arguments":{}}</tool_call> trailing',
    "<tool_call>{bad JSON}</tool_call>",
  ])("rejects invalid or unlisted tool calls", (input) => {
    expect(() => localMessage(input, new Set(["read_state"]))).toThrow();
  });
});

class Child extends EventEmitter {
  connected = true;
  send = vi.fn((message: { kind: string }) => {
    if (message.kind === "stop") queueMicrotask(() => this.close());
    return true;
  });
  close() {
    if (!this.connected) return;
    this.connected = false;
    this.emit("close", 0);
  }
  kill = vi.fn(() => {
    this.close();
    return true;
  });
  disconnect() {
    this.close();
  }
  ready() {
    this.emit("message", { kind: "ready" });
  }
}
const stopList = new Set<LocalInference>();
function session() {
  const fake = new Child();
  spawn.mockReturnValueOnce(fake);
  const api = new LocalInference("model-only");
  stopList.add(api);
  const starting = api.start();
  return { fake, api, starting };
}
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all([...stopList].map((app) => app.stop()));
  stopList.clear();
  vi.unstubAllEnvs();
  spawn.mockReset();
});

describe("local process lifetime", () => {
  it("uses a private pipe and does not inherit provider keys, Node options, stdin or prompt arguments", async () => {
    vi.stubEnv("OPENAI_API_KEY", "do-not-copy");
    vi.stubEnv("DEEPSEEK_API_KEY", "do-not-copy");
    vi.stubEnv("NODE_OPTIONS", "do-not-copy");
    const { fake, api, starting } = session();
    fake.ready();
    await Promise.all([starting, api.start()]);
    expect(spawn).toHaveBeenCalledTimes(1);
    const [exe, args, options] = spawn.mock.calls[0]!;
    expect(exe).toBe(process.execPath);
    expect(options.stdio).toEqual(["ignore", "ignore", "ignore", "ipc"]);
    expect(options.windowsHide).toBe(true);
    expect(JSON.stringify([args, options])).not.toMatch(
      /do-not-copy|model-only|read current state/,
    );
    const c = new AbortController();
    const p = api.complete(body, c.signal);
    await expect(api.complete(body, c.signal)).rejects.toThrow("LOCAL_MODEL_BUSY");
    fake.emit("message", { kind: "result", id: 1, value: { choices: [] } });
    await expect(p).resolves.toEqual({ choices: [] });
    await Promise.all([api.stop(), api.stop()]);
    expect(fake.send.mock.calls.map(([m]) => m.kind)).toEqual(["open", "complete", "stop"]);
    const replacement = new Child();
    spawn.mockReturnValueOnce(replacement);
    const restart = api.start();
    replacement.ready();
    await restart;
    expect(spawn).toHaveBeenCalledTimes(2);
  });
  it("never submits a pre-cancelled prompt and rejects a late result after cancellation", async () => {
    const { fake, api, starting } = session();
    fake.ready();
    await starting;
    await expect(api.complete(body, AbortSignal.abort("private reason"))).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fake.send).toHaveBeenCalledTimes(1);
    const c = new AbortController();
    const p = api.complete(body, c.signal);
    c.abort("private reason");
    expect(fake.send).toHaveBeenLastCalledWith({ kind: "cancel", id: 1 }, expect.any(Function));
    fake.emit("message", { kind: "result", id: 1, value: { sensitive: true } });
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    const next = api.complete(body, new AbortController().signal);
    fake.emit("message", { kind: "failed", id: 2, detail: "private prompt" });
    await expect(next).rejects.toThrow(/^LOCAL_MODEL_GENERATION$/u);
  });
  it("force-closes unresponsive cancellation within one second", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { fake, api, starting } = session();
    fake.ready();
    await starting;
    const c = new AbortController();
    const result = expect(api.complete(body, c.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    c.abort();
    vi.advanceTimersByTime(1000);
    await result;
    expect(fake.kill).toHaveBeenCalledTimes(1);
  });
  it("fails closed when the model never becomes ready", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { api, fake, starting } = session();
    const rejected = expect(starting).rejects.toThrow(/^LOCAL_MODEL_UNAVAILABLE$/u);
    vi.advanceTimersByTime(90_000);
    await rejected;
    expect(fake.kill).toHaveBeenCalledTimes(1);
    await expect(api.complete(body, new AbortController().signal)).rejects.toThrow(
      /^LOCAL_MODEL_UNAVAILABLE$/u,
    );
  });
  it("stops active inference and never resolves a late worker reply", async () => {
    const { api, fake, starting } = session();
    fake.ready();
    await starting;
    const done = expect(api.complete(body, new AbortController().signal)).rejects.toThrow();
    await api.stop();
    fake.emit("message", { kind: "result", id: 1, value: "stale" });
    await done;
    expect(fake.kill).toHaveBeenCalledTimes(1);
  });
  it("times out an unresponsive generation and refuses to process another command on the broken pipe", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { api, fake, starting } = session();
    fake.ready();
    await starting;
    const done = expect(api.complete(body, new AbortController().signal)).rejects.toThrow(
      /^LOCAL_MODEL_TIMEOUT$/u,
    );
    vi.advanceTimersByTime(121000);
    await done;
    expect(fake.kill).toHaveBeenCalledTimes(1);
  });
});

it("terminates a stuck graceful shutdown within the grace window", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { api, fake, starting } = session();
  fake.ready();
  await starting;
  fake.send.mockImplementation(() => true);
  const pending = api.stop();
  vi.advanceTimersByTime(2000);
  await pending;
  expect(fake.kill).toHaveBeenCalledTimes(1);
});
