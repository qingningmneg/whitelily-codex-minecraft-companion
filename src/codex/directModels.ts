import { statSync } from "node:fs";
import { join } from "node:path";
import type { Model } from "./generated/v2/Model.js";
import type { ModelProviderId } from "./jsonRpcProcess.js";
import { DEEPSEEK_MODEL_RECORDS } from "./deepseekModels.js";

export const LOCAL_MODEL = "qwen3:8b";
export type DirectProvider = Exclude<ModelProviderId, "openai">;
export const LOCAL_MODEL_RECORDS: readonly Model[] = [
  {
    id: "local:" + LOCAL_MODEL,
    model: LOCAL_MODEL,
    displayName: "Qwen3 8B · GGUF",
    description: "Local Qwen3 8B inference, without cloud fallback.",
    upgrade: null,
    upgradeInfo: null,
    availabilityNux: null,
    hidden: false,
    supportedReasoningEfforts: [{ reasoningEffort: "low", description: "Non-thinking" }],
    defaultReasoningEffort: "low",
    inputModalities: ["text"],
    supportsPersonality: false,
    additionalSpeedTiers: [],
    defaultServiceTier: null,
    serviceTiers: [],
    isDefault: true,
  },
];

export function directModels(id: DirectProvider) {
  return id === "local" ? LOCAL_MODEL_RECORDS : DEEPSEEK_MODEL_RECORDS;
}
export function requireDeepSeekKey(value: string | undefined): string {
  if (!value || value.length > 512 || !/^[\x21-\x7E]{8,}$/u.test(value))
    throw Error("DeepSeek key unavailable");
  return value;
}
export function installedModels(id: DirectProvider, localDirectory: string) {
  if (id === "deepseek") requireDeepSeekKey(process.env.DEEPSEEK_API_KEY);
  else {
    for (const name of ["Qwen3-8B.gguf", "node_modules/node-llama-cpp/package.json"]) {
      try {
        if (statSync(join(localDirectory, name)).isFile()) continue;
      } catch {
        /* Show one actionable status without exposing a path. */
      }
      throw Error("Local Qwen3 package unavailable");
    }
  }
  return directModels(id);
}
