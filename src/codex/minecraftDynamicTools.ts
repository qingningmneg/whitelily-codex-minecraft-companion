import * as z from "zod/v4";
import {
  createToolRegistry,
  MINECRAFT_EXECUTION_TOOL_NAMES,
  type MinecraftExecutionToolName,
  type ToolDefinition,
  type ToolRegistryDependencies,
} from "../mcp/toolRegistry.js";
import { SUPPORTED_SMELTING_FUEL_NAMES } from "../minecraft/smeltingFuel.js";
import type { JsonValue } from "./generated/serde_json/JsonValue.js";
import type { DynamicToolCallParams } from "./generated/v2/DynamicToolCallParams.js";
import type { DynamicToolCallResponse } from "./generated/v2/DynamicToolCallResponse.js";
import type { DynamicToolSpec } from "./generated/v2/DynamicToolSpec.js";

export interface MinecraftDynamicTools {
  readonly specs: readonly DynamicToolSpec[];
  call(params: DynamicToolCallParams): Promise<DynamicToolCallResponse>;
}

const MAX_MODEL_VISIBLE_TOOL_DESCRIPTION_CHARS = 4_096;
const ENQUEUE_ACTION_INPUT_CONTRACT = [
  '{"turnLease":"<43-char base64url>","actions":[ACTION,...]} is strict; use 1..64 ACTIONs and no extra fields. ',
  "Successfully accepted actions execute immediately in FIFO order. ",
  "summary is diagnostic text only and is never parsed; it cannot wait for time, weather, or daylight, express a condition, schedule future work, or satisfy an action prerequisite. ",
  "Enqueue an action only when its prerequisites are already satisfied by the current trusted observation; otherwise first use authorized actions to satisfy them and observe again, or stop this execution turn when that cannot be done safely. ",
  "Block observations are scoped to the current turnLease; new turns (including after queue completion) require fresh queries. Before place_block, use authorized queries for target cells and initial six-face-adjacent support; order extensions from that support. minecraft_get_state without nearbyBlocks supplies no block evidence. On unsupported block placement order, re-inspect before changing or retrying the batch; old observations are invalid. ",
  "Every ACTION requires summary:string(1..160) and exactly one shape: ",
  '{"kind":"move_to","x":number,"y":number,"z":number,"summary":string}; ',
  '{"kind":"follow_owner","distance":integer(2..16),"summary":string}; ',
  '{"kind":"look_at","x":number,"y":number,"z":number,"summary":string}; ',
  '{"kind":"jump","summary":string}; ',
  '{"kind":"dig_block","x":number,"y":number,"z":number,"blockName":identifier,"summary":string}; ',
  '{"kind":"place_block","x":number,"y":number,"z":number,"blockName":identifier,"summary":string}; ',
  '{"kind":"craft_item","itemName":identifier,"count":integer(1..64),"summary":string}; ',
  '{"kind":"smelt_item","itemName":identifier,"count":integer(1..64),"summary":string}; ',
  `smelt_item automatically inserts the minimum supported fuel from inventory (${SUPPORTED_SMELTING_FUEL_NAMES.join(",")}). `,
  '{"kind":"collect_dropped","entityId":nonnegative-safe-integer,"summary":string}; ',
  '{"kind":"equip_item","itemName":identifier,"destination":one-of("hand","head","torso","legs","feet"),"summary":string}; ',
  '{"kind":"attack_hostile","entityId":nonnegative-safe-integer,"summary":string}; ',
  '{"kind":"approach_food_fish","entityId":nonnegative-safe-integer,"summary":string}; ',
  '{"kind":"attack_food_fish","entityId":nonnegative-safe-integer,"summary":string}; ',
  '{"kind":"wait","milliseconds":integer(100..10000),"summary":string}; ',
  '{"kind":"fish","summary":string}; ',
  '{"kind":"consume_item","itemName":identifier,"summary":string}; ',
  '{"kind":"sleep_in_bed","x":number,"y":number,"z":number,"summary":string}; ',
  '{"kind":"wake_up","summary":string}; ',
  '{"kind":"till_soil","x":number,"y":number,"z":number,"summary":string}; ',
  '{"kind":"plant_crop","x":number,"y":number,"z":number,"seedName":"wheat_seeds","summary":string}; ',
  '{"kind":"harvest_crop","x":number,"y":number,"z":number,"cropName":"wheat","summary":string}. ',
  "identifier is 1..64 lowercase characters matching [a-z0-9_.:-]+.",
].join("");

function modelVisibleDescription(
  name: MinecraftExecutionToolName,
  description: string,
  inputSchema: JsonValue,
): string {
  const contract =
    name === "minecraft_enqueue_actions"
      ? `INPUT_CONTRACT=${ENQUEUE_ACTION_INPUT_CONTRACT}`
      : `INPUT_JSON_SCHEMA=${JSON.stringify(inputSchema)}`;
  const visible = `${description}\n${contract}`;
  if (visible.length > MAX_MODEL_VISIBLE_TOOL_DESCRIPTION_CHARS) {
    throw new Error("Minecraft dynamic tool description exceeds its bounded budget");
  }
  return visible;
}

function failure(message: string): DynamicToolCallResponse {
  return {
    contentItems: [{ type: "inputText", text: JSON.stringify({ error: message }) }],
    success: false,
  };
}

function isMinecraftToolName(value: string): value is MinecraftExecutionToolName {
  return (MINECRAFT_EXECUTION_TOOL_NAMES as readonly string[]).includes(value);
}

export function createMinecraftDynamicTools(
  dependencies: ToolRegistryDependencies,
): MinecraftDynamicTools {
  const registry = createToolRegistry(dependencies) as unknown as Record<
    MinecraftExecutionToolName,
    ToolDefinition<unknown>
  >;
  const specs = Object.freeze(
    MINECRAFT_EXECUTION_TOOL_NAMES.map((name): DynamicToolSpec => {
      const tool = registry[name];
      const inputSchema = z.toJSONSchema(tool.schema) as unknown as JsonValue;
      return Object.freeze({
        type: "function" as const,
        name,
        description: modelVisibleDescription(name, tool.description, inputSchema),
        inputSchema,
        deferLoading: false,
      });
    }),
  );

  return Object.freeze({
    specs,
    async call(params: DynamicToolCallParams): Promise<DynamicToolCallResponse> {
      if (params.namespace !== null || !isMinecraftToolName(params.tool)) {
        return failure("Minecraft tool is unavailable");
      }
      const tool = registry[params.tool];
      const parsed = tool.schema.safeParse(params.arguments);
      if (!parsed.success) return failure("invalid Minecraft tool arguments");
      try {
        const result = await tool.execute(parsed.data);
        return {
          contentItems: [{ type: "inputText", text: result.text }],
          success: result.isError !== true,
        };
      } catch {
        return failure("Minecraft tool execution failed");
      }
    },
  });
}
