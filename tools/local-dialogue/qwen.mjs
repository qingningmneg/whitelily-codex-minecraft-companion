import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const digest = "a3de86cd1c132c822487ededd47a324c50491393e6565cd14bafa40d0b8e686f";
export const modelName = "qwen3:8b";
export const contextSize = 32768;
export const bindingVersion = "3.22.4";

// Qwen3 chat template, with the non-thinking prefix and Hermes tool protocol.
// The dialogue evaluator supplies synthetic messages only. No network transport.
export function template({ messages, tools }) {
  const chat = (role, text) => "<|im_start|>" + role + "\n" + text + "<|im_end|>\n";
  let out = "";
  if (tools?.length) {
    out += chat(
      "system",
      "# Tools\n\nYou may call one or more functions to assist with the user query.\n\nYou are provided with function signatures within <tools></tools> XML tags:\n<tools>\n" +
        tools.map((t) => JSON.stringify(t)).join("\n") +
        '\n</tools>\n\nFor each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:\n<tool_call>\n{"name": <function-name>, "arguments": <args-json-object>}\n</tool_call>',
    );
  }
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    let text = m.content ?? "";
    if (m.role === "tool") {
      text = "<tool_response>\n" + text + "\n</tool_response>";
      while (messages[i + 1]?.role === "tool")
        text += "\n<tool_response>\n" + messages[++i].content + "\n</tool_response>";
      out += chat("user", text);
    } else {
      if (m.role !== "assistant" && m.role !== "user") throw Error("role");
      for (const c of m.tool_calls ?? []) {
        if (text) text += "\n";
        text +=
          "<tool_call>\n" +
          JSON.stringify({ name: c.function.name, arguments: JSON.parse(c.function.arguments) }) +
          "\n</tool_call>";
      }
      out += chat(m.role, text);
    }
  }
  return out + "<|im_start|>assistant\n<think>\n\n</think>\n\n";
}
export function parseCompletion(raw, tools) {
  if (!tools?.length || !raw.includes("<tool_call>")) return { content: raw };
  const calls = [];
  let remaining = raw.trim();
  while (remaining.length) {
    const match = /^<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/u.exec(remaining);
    if (!match) throw Error("invalidTool");
    const op = JSON.parse(match[1]);
    if (
      !tools.some((t) => t.function.name === op.name) ||
      !op.arguments ||
      typeof op.arguments !== "object" ||
      Array.isArray(op.arguments)
    )
      throw Error("invalidTool");
    calls.push({
      id: "call_" + calls.length,
      type: "function",
      function: { name: op.name, arguments: JSON.stringify(op.arguments) },
    });
    remaining = remaining.slice(match[0].length).trim();
  }
  return { content: "", tool_calls: calls };
}

export async function openLocal(folder) {
  const modelPath = join(folder, "Qwen3-8B.gguf");
  const h = createHash("sha256");
  for await (const b of createReadStream(modelPath)) h.update(b);
  if (h.digest("hex") !== digest) throw Error("Unexpected weights");
  const binding = join(folder, "node_modules", "node-llama-cpp");
  if (JSON.parse(await readFile(join(binding, "package.json"), "utf8")).version !== bindingVersion)
    throw Error("Unexpected binding");
  const { getLlama, LlamaCompletion } = await import(
    pathToFileURL(join(binding, "dist", "index.js")).href
  );
  const llama = await getLlama({ gpu: "vulkan", build: "never", logLevel: "error" });
  const model = await llama.loadModel({ modelPath, gpuLayers: "max" });
  const ctx = await model.createContext({
    contextSize,
    batchSize: 512,
    threads: 3,
    sequences: 1,
    flashAttention: "auto",
  });
  const seq = ctx.getSequence();
  const completion = new LlamaCompletion({ contextSequence: seq });
  const grammar = await llama.getGrammarFor("json");
  const info = {
    backend: llama.gpu,
    flashAttention: ctx.flashAttention,
    contextSize: ctx.contextSize,
    gpuLayers: model.gpuLayers,
  };
  if (ctx.contextSize !== contextSize) throw Error("Wrong context length");
  const generate = async (body, signal) => {
    const req = JSON.parse(body);
    if (
      req.temperature !== 0 ||
      req.max_tokens !== 1500 ||
      (!req.tools && req.response_format?.type !== "json_object")
    )
      throw Error("parameters");
    const tokens = model.tokenize(template(req), true);
    if (tokens.length + req.max_tokens + 2 > ctx.contextSize) throw Error("context");
    let count = 0;
    const { response, metadata } = await completion.generateCompletionWithMeta(tokens, {
      signal,
      temperature: 0,
      maxTokens: req.max_tokens,
      contextShiftSize: 1,
      disableContextShift: true,
      seed: 1217,
      repeatPenalty: false,
      grammar: req.tools ? undefined : grammar,
      onToken: (ts) => {
        count += ts.length;
      },
    });
    let message;
    try {
      message = parseCompletion(response, req.tools);
    } catch {
      throw Error("invalidTool");
    }
    return {
      model: modelName,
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
  };
  return {
    info,
    generate,
    clear: () => seq.clearHistory(),
    async dispose() {
      completion.dispose();
      await ctx.dispose();
      await model.dispose();
      await llama.dispose();
    },
  };
}
