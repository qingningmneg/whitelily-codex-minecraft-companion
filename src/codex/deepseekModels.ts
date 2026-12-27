import type { Model } from "./generated/v2/Model.js";

/**
 * DeepSeek exposes an OpenAI-compatible chat API, so it has no Codex model
 * service to enumerate. Keep existing selection IDs on disk. The transport
 * maps these profiles to Flash with thinking off or on, respectively.
 */
function deepSeekModel(input: {
  readonly model: string;
  readonly displayName: string;
  readonly efforts: readonly string[];
  readonly isDefault?: boolean;
}): Model {
  const first = input.efforts[0];
  if (first === undefined) throw new Error("a DeepSeek model needs at least one reasoning effort");
  return {
    id: `deepseek:${input.model}`,
    model: input.model,
    upgrade: null,
    upgradeInfo: null,
    availabilityNux: null,
    displayName: input.displayName,
    description: "DeepSeek open platform model served over the OpenAI-compatible API.",
    hidden: false,
    supportedReasoningEfforts: input.efforts.map((reasoningEffort) => ({
      reasoningEffort,
      description: reasoningEffort,
    })),
    defaultReasoningEffort: first,
    inputModalities: ["text"],
    supportsPersonality: false,
    additionalSpeedTiers: [],
    serviceTiers: [],
    defaultServiceTier: null,
    isDefault: input.isDefault === true,
  };
}

export const DEEPSEEK_MODEL_RECORDS: readonly Model[] = Object.freeze([
  deepSeekModel({
    model: "deepseek-chat",
    displayName: "DeepSeek Flash · Chat",
    efforts: ["low", "medium", "high"],
    isDefault: true,
  }),
  deepSeekModel({
    model: "deepseek-reasoner",
    displayName: "DeepSeek Flash · Reasoner",
    efforts: ["medium", "high"],
  }),
]);
