// Dedicated process, never imported by the desktop or the dialogue client.
import { isBuiltin, registerHooks } from "node:module";
import { join, sep } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { modelFile, verifyInstallation } from "./localInferenceIntegrity.js";
import {
  localBatchSize,
  localContext,
  type LocalSequence,
  warmLocalSequence,
  localMaxTokens,
  localMessage,
  localModel,
  prompt,
} from "./localInferenceProtocol.js";

type Disposable = { dispose(): Promise<void> };
interface Bindings {
  getLlama(options: object): Promise<
    Disposable & {
      gpu: string | false;
      getGrammarFor(kind: "json"): Promise<unknown>;
      loadModel(options: object): Promise<
        Disposable & {
          gpuLayers: number;
          tokenize(text: string, special: boolean): readonly number[];
          createContext(options: object): Promise<
            Disposable & {
              contextSize: number;
              getSequence(): LocalSequence;
            }
          >;
        }
      >;
    }
  >;
  LlamaCompletion: new (opts: object) => {
    dispose(): void;
    generateCompletionWithMeta(
      tokens: readonly number[],
      options: object,
    ): Promise<{ response: string; metadata: { stopReason: string } }>;
  };
}

async function open(directory: string) {
  await verifyInstallation(directory);
  const modules = join(directory, "node_modules") + sep;
  // Do not resolve a missing optional dependency against an ancestor's node_modules.
  registerHooks({
    resolve(name, context, next) {
      const result = next(name, context);
      if (
        !isBuiltin(result.url) &&
        (!result.url.startsWith("file:") || !fileURLToPath(result.url).startsWith(modules))
      )
        throw Error("LOCAL_MODEL_DEPENDENCY");
      return result;
    },
  });
  const path = pathToFileURL(join(modules, "node-llama-cpp", "dist", "index.js")).href;
  const { getLlama, LlamaCompletion }: Bindings = await import(path);
  const llama = await getLlama({
    gpu: "vulkan",
    build: "never",
    skipDownload: true,
    logLevel: "error",
    logger: () => {},
    progressLogs: false,
  });
  if (llama.gpu !== "vulkan") throw Error("LOCAL_MODEL_GPU");
  const model = await llama.loadModel({ modelPath: join(directory, modelFile), gpuLayers: "max" });
  const ctx = await model.createContext({
    contextSize: localContext,
    batchSize: localBatchSize,
    threads: 3,
    sequences: 1,
    flashAttention: "auto",
  });
  if (ctx.contextSize !== localContext || !(model.gpuLayers > 0))
    throw Error("LOCAL_MODEL_CAPACITY");
  const seq = ctx.getSequence();
  const token = model.tokenize("0", false)[0];
  if (token === undefined) throw Error("LOCAL_MODEL_TOKEN");
  await warmLocalSequence(seq, token);
  const completion = new LlamaCompletion({ contextSequence: seq });
  const grammar = await llama.getGrammarFor("json");
  return {
    async generate(body: string, signal: AbortSignal) {
      signal.throwIfAborted();
      const { text, names } = prompt(body);
      const tokens = model.tokenize(text, true);
      if (tokens.length + localMaxTokens + 2 > ctx.contextSize) throw Error("LOCAL_MODEL_CONTEXT");
      signal.throwIfAborted();
      let count = 0;
      try {
        const { response, metadata } = await completion.generateCompletionWithMeta(tokens, {
          signal,
          temperature: 0,
          maxTokens: localMaxTokens,
          contextShiftSize: 1,
          disableContextShift: true,
          seed: 1217,
          repeatPenalty: false,
          grammar: names.size ? undefined : grammar,
          onToken: (ts: readonly number[]) => {
            count += ts.length;
          },
        });
        signal.throwIfAborted();
        const message = localMessage(response, names);
        return {
          model: localModel,
          usage: { total_tokens: tokens.length + count },
          choices: [
            {
              finish_reason:
                metadata.stopReason === "maxTokens"
                  ? "length"
                  : message.tool_calls
                    ? "tool_calls"
                    : "stop",
              message,
            },
          ],
        };
      } finally {
        // The caller supplies the entire history. Never carry KV state into a new request.
        await seq.clearHistory();
      }
    },
    async dispose() {
      completion.dispose();
      await ctx.dispose();
      await model.dispose();
      await llama.dispose();
    },
  };
}

if (!process.send || !process.connected) process.exit(1);
process.once("disconnect", () => process.exit(0));
process.once("uncaughtException", () => process.exit(1));
process.once("unhandledRejection", () => process.exit(1));
// Do not propagate a development TS loader to the native binding's own compatibility probe.
process.execArgv = [];
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let loading = false;
let active: { id: number; controller: AbortController } | undefined;
function send(packet: object) {
  if (!process.connected) process.exit(0);
  process.send!(packet, (error: Error | null) => {
    if (error) process.exit(1);
  });
}
async function handle(packet: unknown) {
  if (!packet || typeof packet !== "object" || !("kind" in packet)) process.exit(1);
  if (
    packet.kind === "open" &&
    "directory" in packet &&
    typeof packet.directory === "string" &&
    !loading &&
    !runtime
  ) {
    loading = true;
    runtime = await open(packet.directory);
    loading = false;
    send({ kind: "ready" });
    return;
  }
  if (packet.kind === "stop") {
    if (!runtime || active) process.exit(0);
    await runtime.dispose();
    process.exit(0);
  }
  if (!runtime || !("id" in packet) || typeof packet.id !== "number") process.exit(1);
  const id = packet.id;
  if (packet.kind === "cancel") {
    if (active?.id === id) active.controller.abort();
    return;
  }
  if (
    packet.kind !== "complete" ||
    active ||
    !("body" in packet) ||
    typeof packet.body !== "string"
  )
    process.exit(1);
  const controller = new AbortController();
  active = { id, controller };
  try {
    const value = await runtime.generate(packet.body, controller.signal);
    controller.signal.throwIfAborted();
    send({ kind: "result", id, value });
  } catch {
    send({ kind: "failed", id });
  } finally {
    active = undefined;
  }
}
process.on("message", (packet: unknown) => void handle(packet).catch(() => process.exit(1)));
