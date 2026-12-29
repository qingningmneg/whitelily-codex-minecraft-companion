import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { apiReason, ModelTransportError, networkReason } from "./modelIssue.js";
import type { CodexPort, CodexTurnResult, LocalFollowUp } from "./codexPort.js";
import type { MinecraftDynamicTools } from "./minecraftDynamicTools.js";
import type { JsonValue } from "./generated/serde_json/JsonValue.js";
import { directModels, requireDeepSeekKey, type DirectProvider } from "./directModels.js";

export interface CompletionEngine {
  start(): Promise<void>;
  complete(body: string, signal: AbortSignal): Promise<unknown>;
  stop(): Promise<void>;
}

const maxResponseBytes = 1024 * 1024;
class TransportStatus extends Error {
  constructor(readonly status: number) {
    super("model transport rejected");
  }
}

/** No OAuth account, model discovery request, redirects or completion retries. */
export class DeepSeekInference implements CompletionEngine {
  constructor(private readonly key: string | undefined) {}
  async start() {
    requireDeepSeekKey(this.key);
  }
  async stop() {}
  async complete(body: string, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    const response = await fetch("https://api.deepseek.com/v1/chat/completions", {
      method: "POST",
      redirect: "error",
      signal,
      body,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + requireDeepSeekKey(this.key),
      },
    });
    if (
      !response.ok ||
      !response.body ||
      Number(response.headers.get("content-length")) > maxResponseBytes
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new TransportStatus(response.status);
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let count = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        count += value.byteLength;
        if (count > maxResponseBytes) {
          await reader.cancel();
          throw new TransportStatus(0);
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
}

const toolCall = z.object({
  id: z.string().min(1).max(256),
  type: z.literal("function"),
  function: z.object({ name: z.string().min(1).max(128), arguments: z.string().max(131072) }),
});
const completion = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.enum(["stop", "tool_calls"]),
        message: z.object({
          role: z.literal("assistant").optional(),
          content: z.string().max(131072).nullish(),
          tool_calls: z.array(toolCall).max(16).nullish(),
          reasoning_content: z.string().max(524288).nullish(),
        }),
      }),
    )
    .length(1),
});
type Thread = {
  model: string;
  effort: string;
  tools: boolean;
  repair?: { task: string; answer: string };
  history: { role: "user" | "assistant"; content: string }[];
};
type Flight = { id: string; controller: AbortController };
const leaseMarker = "\n本回合工具租约\n";
const leaseTail =
  /\n每次 minecraft_ 工具调用都必须把 turnLease 设置为 "([A-Za-z0-9_-]{43})"。\n这个随机租约只授权本回合；不要在回复、任务或记忆候选中复述它。$/u;
const invalid = () => new Error("model transport rejected");
function currentLease(text: string): string | undefined {
  const offset = text.lastIndexOf(leaseMarker);
  return offset < 0 ? undefined : leaseTail.exec(text.slice(offset))?.[1];
}
const repairRequest =
  /^(?:只返回符合既定结构的 JSON|Correct the previous assistant JSON response)/u;
// A self-contained game prompt already includes the public conversation.
// Replaying prior decision JSON would bypass filtering and resurrect stale choices.
function hasDialogue(prompt: string): boolean {
  if (prompt.includes("\nDIALOGUE\n") && prompt.includes("\nEND_DIALOGUE\n")) return true;
  // Studio turns carry a filtered history and the current draft even when
  // that draft has been cancelled. A previous design is not part of either.
  return (
    prompt.includes("\n近期对话 [") &&
    prompt.includes("\nOWNER_MESSAGE\n") &&
    prompt.includes("\nEND_OWNER_MESSAGE\n")
  );
}
function remember(t: Thread, prompt: string, content: string) {
  // Never keep a tool lease, raw tool result or private reasoning across turns.
  if (repairRequest.test(prompt)) return;
  const lease = t.tools ? currentLease(prompt) : undefined;
  const task = lease ? prompt.slice(0, prompt.lastIndexOf(leaseMarker)) : prompt;
  const answer = lease ? content.replaceAll(lease, "[expired]") : content;
  const bytes = Buffer.byteLength(task) + Buffer.byteLength(answer);
  // Full owner prompts already include dialogue context. Keep at most one large
  // pair, only for the immediately following structural correction.
  if (lease || hasDialogue(prompt) || bytes > 18000) {
    t.history = [];
    if (bytes <= 96000) t.repair = { task, answer };
    return;
  }
  t.history.push({ role: "user", content: task }, { role: "assistant", content: answer });
  while (t.history.length > 12 || Buffer.byteLength(JSON.stringify(t.history)) > 20000)
    t.history.splice(0, 2);
}

function messagesFor(t: Thread, prompt: string, tools: boolean) {
  const prior = t.repair;
  delete t.repair;
  if (prior && repairRequest.test(prompt)) {
    // A format retry is not a replay. The prior answer is untrusted quoted data,
    // never a synthetic assistant tool call or a source of new permissions.
    return [
      {
        role: "user",
        content:
          prior.task +
          "\n请只修正上一次答复的格式，不要重复已经执行的动作。上一次答复仅作数据参考：" +
          JSON.stringify(prior.answer) +
          "\n" +
          prompt,
      },
    ];
  }
  return [...(tools || hasDialogue(prompt) ? [] : t.history), { role: "user", content: prompt }];
}

// Only single, read-only local queries can form a consecutive validation failure.
const retryCheckedQueries = new Set([
  "minecraft_get_state",
  "minecraft_find_block",
  "minecraft_find_blocks",
  "minecraft_inspect_block",
  "minecraft_get_furnace_state",
  "minecraft_get_action_queue",
]);
const invalidArguments = JSON.stringify({ error: "invalid Minecraft tool arguments" });

class RepeatedQueryArguments extends Error {
  constructor(readonly missingLimit: boolean) {
    super("Repeated invalid query arguments");
  }
}

function badReply() {
  return Object.assign(new Error("Invalid model response"), { name: "CodexInvalidStructureError" });
}

function interrupted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(invalid());
    else signal.addEventListener("abort", () => reject(invalid()), { once: true });
  });
}

// Preserve the typed reason used by the companion, but never count a local
// callback contract violation as a failed connection to the model service.
class LocalFollowUpError extends ModelTransportError {
  constructor(reason: "local_order" | "local_limit") {
    super(reason);
    this.name = "LocalFollowUpError";
    this.message = "local follow-up rejected";
  }
}

async function runLocalFollowUp(
  followUp: LocalFollowUp,
  execute: (prompt: string) => Promise<string>,
  signal: AbortSignal,
): Promise<string> {
  let remaining = 2;
  let pending: Promise<void> | undefined;
  const settled = () => {
    pending = undefined;
  };
  let repairAvailable = true;
  let closed = false;
  const requestOnce = (prompt: string, repair: boolean) => {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (closed || pending || (repair && remaining !== 0))
      return Promise.reject(new LocalFollowUpError("local_order"));
    if (repair ? !repairAvailable : remaining === 0)
      return Promise.reject(new LocalFollowUpError("local_limit"));
    if (repair) repairAvailable = false;
    else remaining--;
    const request = execute(prompt);
    pending = request.then(settled, settled);
    return request;
  };
  const complete = (prompt: string) => requestOnce(prompt, false);
  // Classification and speech can spend both normal calls. A single correction
  // stays inside the original tool-free flight, interruption and deadline.
  const repairSpeech = (prompt: string) => requestOnce(prompt, true);
  try {
    const content = await Promise.race([followUp(complete, repairSpeech), interrupted(signal)]);
    if (pending) throw new LocalFollowUpError("local_order");
    if (typeof content !== "string" || !content.trim() || content.length > 131072) throw badReply();
    return content;
  } finally {
    // Close retained callbacks and drain any unfinished inference before releasing the queue.
    closed = true;
    await pending;
  }
}

/** Direct providers share the game's ordinary typed tool registry and lease checks. */
export class ChatCompletionClient implements CodexPort {
  private readonly threads = new Map<string, Thread>();
  private readonly active = new Map<string, Flight>();
  private tools?: MinecraftDynamicTools;
  private ready = false;
  private epoch = 0;
  private queue: Promise<void> = Promise.resolve();
  constructor(
    readonly provider: DirectProvider,
    private readonly engine: CompletionEngine,
  ) {}
  configureRuntime(_options: { workspacePath: string; reasoningEffort: string }) {
    if (this.threads.size) throw Error("provider in use");
  }
  configureDynamicTools(tools: MinecraftDynamicTools) {
    if (this.threads.size) throw Error("provider in use");
    this.tools = tools;
  }
  async start() {
    if (this.ready) return;
    const epoch = this.epoch;
    await this.engine.start();
    if (epoch !== this.epoch) throw invalid();
    this.ready = true;
  }
  async listModels() {
    return directModels(this.provider).map((m) => m.model);
  }
  async validateModelSelection(input: { modelId: string; reasoningEffort: string }) {
    return directModels(this.provider).some(
      (m) =>
        m.model === input.modelId &&
        m.supportedReasoningEfforts.some((r) => r.reasoningEffort === input.reasoningEffort),
    );
  }
  async startThread(input: Parameters<CodexPort["startThread"]>[0]) {
    const epoch = this.epoch;
    if (
      !this.ready ||
      !(await this.validateModelSelection({
        modelId: input.model,
        reasoningEffort: input.reasoningEffort,
      })) ||
      !this.ready ||
      epoch !== this.epoch
    )
      throw Error("Selected model is unavailable");
    const id = randomUUID();
    this.threads.set(id, {
      model: input.model,
      effort: input.reasoningEffort,
      tools: input.toolAccess === "minecraft",
      history: [],
    });
    return id;
  }
  async sendTurn(
    threadId: string,
    text: string,
    onStarted?: (turnId: string) => void,
    localFollowUp?: LocalFollowUp,
  ): Promise<CodexTurnResult> {
    const thread = this.threads.get(threadId);
    if (!this.ready || !thread || this.active.has(threadId)) throw invalid();
    const id = randomUUID(),
      controller = new AbortController(),
      flight = { id, controller };
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300000)]);
    this.active.set(threadId, flight);
    const result = { threadId, turnId: id, text: "" };
    try {
      onStarted?.(id);
      // One inference at a time. The game can cancel even while a turn is waiting for the GPU.
      const run = this.queue.then(async () => {
        signal.throwIfAborted();
        if (this.provider === "local" && !thread.tools && localFollowUp) {
          // Each private prompt is self-contained, even when the original turn has prior history.
          delete thread.repair;
          const isolated: Thread = {
            model: thread.model,
            effort: thread.effort,
            tools: false,
            history: [],
          };
          return runLocalFollowUp(
            localFollowUp,
            (prompt) => this.execute(isolated, threadId, id, prompt, signal),
            signal,
          );
        }
        return this.execute(thread, threadId, id, text, signal);
      });
      this.queue = run.then(
        () => undefined,
        () => undefined,
      );
      const answer = await Promise.race([run, interrupted(signal)]);
      signal.throwIfAborted();
      remember(thread, text, answer);
      return { ...result, status: "completed", text: answer };
    } catch (error) {
      if (controller.signal.aborted) return { ...result, status: "interrupted" };
      if (this.provider === "local" && signal.aborted) throw new ModelTransportError("timeout");
      if (error instanceof LocalFollowUpError) throw error;
      if (error instanceof RepeatedQueryArguments) {
        // Preserve only a bounded cause. Never send tool arguments or leases to chat.
        throw Object.assign(badReply(), {
          queryProblem: error.missingLimit ? "missingSearchLimit" : "invalidQueryArguments",
        });
      }
      if (
        this.provider === "local" &&
        error instanceof Error &&
        error.message === "LOCAL_MODEL_UNAVAILABLE"
      ) {
        throw Object.assign(new Error("Local model stopped"), { code: "CODEX_PROCESS_EXITED" });
      }
      if (
        error instanceof z.ZodError ||
        error instanceof SyntaxError ||
        (error instanceof Error && error.name === "CodexInvalidStructureError")
      )
        throw badReply();
      if (error instanceof TransportStatus) {
        const modelReason = apiReason(error.status);
        if (error.status === 402)
          return { ...result, status: "failed", failureKind: "usage_limit", modelReason };
        if ([429, 503].includes(error.status))
          return { ...result, status: "failed", failureKind: "server_overloaded", modelReason };
        throw new ModelTransportError(modelReason);
      }
      // An isolated inference worker can retain the HTTP status across
      // IPC, but not the Error subclass. Accept only a bounded status code.
      if (
        this.provider === "deepseek" &&
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string"
      ) {
        const status = /^DEEPSEEK_HTTP_([45]\d{2})$/u.exec(error.code);
        if (status) throw new ModelTransportError(apiReason(Number(status[1])));
      }
      if (this.provider === "deepseek")
        throw new ModelTransportError(
          signal.aborted ? "timeout" : (networkReason(error) ?? "unavailable"),
        );
      throw invalid();
    } finally {
      if (this.active.get(threadId) === flight) this.active.delete(threadId);
    }
  }
  private async execute(
    thread: Thread,
    threadId: string,
    turnId: string,
    prompt: string,
    signal: AbortSignal,
  ): Promise<string> {
    const lease = thread.tools ? currentLease(prompt) : undefined;
    const registry = this.tools;
    const specs =
      lease && registry
        ? (registry.specsForTurn?.(lease) ?? registry.specs).flatMap((t) =>
            t.type === "function"
              ? [
                  {
                    type: "function",
                    function: {
                      name: t.name,
                      description: t.description.split(/\nINPUT_(?:JSON_SCHEMA|CONTRACT)=/u)[0],
                      parameters: t.inputSchema,
                    },
                  },
                ]
              : [],
          )
        : undefined;
    if (lease && !specs?.length) throw invalid();
    // JSON mode requires an explicit JSON instruction even on an isolated
    // review turn. Braces or an example object alone do not satisfy it.
    const content =
      this.provider === "deepseek" && !specs && !/\bjson\b/iu.test(prompt)
        ? "Reply with a single JSON object.\n" + prompt
        : prompt;
    const messages: unknown[] = messagesFor(thread, content, !!specs);
    const issued = new Set<string>();
    let previousInvalid: { tool: string; arguments: JsonValue } | undefined;
    for (let step = 0; step < 12; step++) {
      signal.throwIfAborted();
      const reasoning = thread.model === "deepseek-reasoner";
      const body = JSON.stringify({
        // Preserve installed profile IDs. The old Chat/Reasoner API aliases
        // were retired in July 2026 in favor of Flash's two thinking modes.
        model: this.provider === "local" ? thread.model : "deepseek-flash",
        ...(this.provider === "deepseek"
          ? { thinking: { type: reasoning ? "enabled" : "disabled" } }
          : {}),
        ...(reasoning
          ? { reasoning_effort: thread.effort === "medium" ? "high" : thread.effort }
          : {}),
        messages,
        ...(reasoning ? { max_tokens: 8192 } : { temperature: 0, max_tokens: 1500 }),
        ...(specs ? { tools: specs } : { response_format: { type: "json_object" } }),
      });
      if (Buffer.byteLength(body) > maxResponseBytes) throw invalid();
      const response = await this.engine.complete(body, signal);
      signal.throwIfAborted();
      const { message, finish_reason } = completion.parse(response).choices[0]!;
      const calls = message.tool_calls;
      if (finish_reason === "stop") {
        if (calls?.length || !message.content?.trim()) throw badReply();
        return message.content;
      }
      if (!specs || !lease || !registry || !calls?.length || step === 11) throw badReply();
      // Validate the complete tool envelope before dispatch. Arguments are never repaired.
      const requests = calls.map((call) => {
        const name = call.function.name;
        if (!specs.some((t) => t.function.name === name)) throw badReply();
        const args: JsonValue = JSON.parse(call.function.arguments);
        if (!args || typeof args !== "object" || Array.isArray(args) || args.turnLease !== lease)
          throw badReply();
        const key = this.provider === "local" ? step + ":" + call.id : call.id;
        if (issued.has(key)) throw badReply();
        issued.add(key);
        return { threadId, turnId, callId: call.id, namespace: null, tool: name, arguments: args };
      });
      messages.push({
        role: "assistant",
        content: message.content ?? "",
        tool_calls: calls,
        ...(reasoning && message.reasoning_content != null
          ? { reasoning_content: message.reasoning_content }
          : {}),
      });
      for (const request of requests) {
        signal.throwIfAborted();
        const result = await registry.call(request);
        signal.throwIfAborted();
        const item = result.contentItems[0];
        const invalidQuery =
          this.provider === "local" &&
          requests.length === 1 &&
          retryCheckedQueries.has(request.tool) &&
          result.success === false &&
          result.contentItems.length === 1 &&
          item?.type === "inputText" &&
          item.text === invalidArguments;
        const missingLimit =
          invalidQuery &&
          request.tool === "minecraft_find_blocks" &&
          !Object.hasOwn(request.arguments, "maxResults");
        if (
          invalidQuery &&
          previousInvalid?.tool === request.tool &&
          isDeepStrictEqual(previousInvalid.arguments, request.arguments)
        )
          throw new RepeatedQueryArguments(missingLimit);
        previousInvalid = invalidQuery ? request : undefined;
        const content = result.contentItems
          .map((i) => (i.type === "inputText" ? i.text : ""))
          .join("\n");
        messages.push({
          role: "tool",
          tool_call_id: request.callId,
          content: missingLimit
            ? JSON.stringify({
                error: "invalid Minecraft tool arguments",
                hint: "maxResults is required (integer 1–32).",
              })
            : content || '{"error":"unavailable"}',
        });
      }
    }
    throw invalid();
  }
  async interrupt(threadId: string, turnId: string) {
    const flight = this.active.get(threadId);
    if (flight?.id === turnId) flight.controller.abort();
  }
  async closeThread(threadId: string) {
    this.threads.delete(threadId);
    this.active.get(threadId)?.controller.abort();
  }
  async stop() {
    this.epoch++;
    this.ready = false;
    for (const flight of this.active.values()) flight.controller.abort();
    this.active.clear();
    this.threads.clear();
    this.queue = Promise.resolve();
    await this.engine.stop();
  }
}
