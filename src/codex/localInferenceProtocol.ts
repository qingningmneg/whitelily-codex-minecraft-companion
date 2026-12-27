// Keep byte parity with the validated non-thinking Qwen3 / Hermes evaluation template.
export const localModel = "qwen3:8b";
export const localContext = 32768;
export const localMaxTokens = 1500;
export const localMaxBytes = 4 * 1024 * 1024;

export const localBatchSize = 512;

export type LocalSequence = {
  evaluateWithoutGeneratingNewTokens(tokens: readonly number[]): Promise<void>;
  clearHistory(): Promise<void>;
};

/** Prepare Vulkan's batched and single-token paths with fixed data before accepting a request. */
export async function warmLocalSequence(seq: LocalSequence, token: number) {
  try {
    await seq.evaluateWithoutGeneratingNewTokens(Array<number>(localBatchSize).fill(token));
    await seq.evaluateWithoutGeneratingNewTokens(Array<number>(localBatchSize / 4).fill(token));
    await seq.evaluateWithoutGeneratingNewTokens([token]);
  } finally {
    await seq.clearHistory();
  }
}

type ObjectValue = Record<string, unknown>;
function object(value: unknown): value is ObjectValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function invalid(): never {
  throw Error("LOCAL_MODEL_REQUEST");
}

export function prompt(body: string) {
  if (Buffer.byteLength(body) > localMaxBytes) invalid();
  const req: unknown = JSON.parse(body);
  if (
    !object(req) ||
    req.model !== localModel ||
    req.temperature !== 0 ||
    req.max_tokens !== localMaxTokens ||
    !Array.isArray(req.messages) ||
    !req.messages.length
  )
    invalid();
  const tools = req.tools ?? [];
  if (!Array.isArray(tools)) invalid();
  const names = new Set<string>();
  for (const t of tools) {
    if (
      !object(t) ||
      t.type !== "function" ||
      !object(t.function) ||
      typeof t.function.name !== "string" ||
      !t.function.name
    )
      invalid();
    names.add(t.function.name);
  }
  if (!names.size && (!object(req.response_format) || req.response_format.type !== "json_object"))
    invalid();
  const chat = (role: string, text: string) => "<|im_start|>" + role + "\n" + text + "<|im_end|>\n";
  let out = "";
  if (names.size) {
    out += chat(
      "system",
      "# Tools\n\nYou may call one or more functions to assist with the user query.\n\nYou are provided with function signatures within <tools></tools> XML tags:\n<tools>\n" +
        tools.map((t) => JSON.stringify(t)).join("\n") +
        '\n</tools>\n\nFor each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:\n<tool_call>\n{"name": <function-name>, "arguments": <args-json-object>}\n</tool_call>',
    );
  }
  const messages: unknown[] = req.messages;
  let inTools = false;
  for (const msg of messages) {
    if (!object(msg)) invalid();
    let text = msg.content ?? "";
    if (typeof text !== "string") invalid();
    if (msg.role === "tool") {
      out +=
        (inTools ? "\n" : "<|im_start|>user\n") + "<tool_response>\n" + text + "\n</tool_response>";
      inTools = true;
      continue;
    }
    if (inTools) out += "<|im_end|>\n";
    inTools = false;
    if (msg.role !== "assistant" && msg.role !== "user") invalid();
    const calls = msg.tool_calls ?? [];
    if (!Array.isArray(calls)) invalid();
    for (const c of calls) {
      if (
        !object(c) ||
        !object(c.function) ||
        typeof c.function.name !== "string" ||
        typeof c.function.arguments !== "string"
      )
        invalid();
      if (text) text += "\n";
      text +=
        "<tool_call>\n" +
        JSON.stringify({ name: c.function.name, arguments: JSON.parse(c.function.arguments) }) +
        "\n</tool_call>";
    }
    out += chat(msg.role, text);
  }
  if (inTools) out += "<|im_end|>\n";
  return { text: out + "<|im_start|>assistant\n<think>\n\n</think>\n\n", names };
}

export function localMessage(raw: string, names: ReadonlySet<string>) {
  if (!names.size || !raw.includes("<tool_call>")) return { content: raw };
  const calls = [];
  let rest = raw.trim();
  while (rest) {
    const match = /^<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/u.exec(rest);
    if (!match) invalid();
    const op: unknown = JSON.parse(match[1]!);
    if (!object(op) || typeof op.name !== "string" || !names.has(op.name) || !object(op.arguments))
      invalid();
    calls.push({
      id: "call_" + calls.length,
      type: "function",
      function: { name: op.name, arguments: JSON.stringify(op.arguments) },
    });
    rest = rest.slice(match[0].length).trim();
  }
  return { content: "", tool_calls: calls };
}
