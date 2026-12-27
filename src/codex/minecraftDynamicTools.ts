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
  specsForTurn?(lease: string): readonly DynamicToolSpec[];
  call(params: DynamicToolCallParams): Promise<DynamicToolCallResponse>;
}

function record(value: JsonValue | undefined) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

// Narrow the generated action union for direct providers. A model sees the
// current task's permitted choices. Admission still checks the live lease,
// queue, observations, confirmation and budget on every individual call.
function actionsForTurn(schema: JsonValue, allowed: ReadonlySet<string>) {
  const copy = structuredClone(schema);
  const properties = record(record(copy)?.properties);
  const items = record(record(properties?.actions)?.items);
  if (!items || !Array.isArray(items.oneOf)) return;
  items.oneOf = items.oneOf.filter((branch) => {
    const fields = record(record(branch)?.properties);
    const kind = record(fields?.kind)?.const;
    return typeof kind === "string" && allowed.has(kind);
  });
  return items.oneOf.length ? copy : undefined;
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
  const selector =
    name === "minecraft_find_blocks" || name === "minecraft_find_block"
      ? [
          "For Java 1.21.5 query only the requested material. Use dirt for 泥土, grass_block for 草方块, short_grass for 矮草丛, tall_grass for 高草丛. These are distinct. There is no grass ID. Never add another material for an exact request.",
          "A specified dye and material form a single ID. For an unspecified decorative material, use a bounded plural search over several matching dyed building materials (wool, concrete, stained_glass, terracotta) or ask which material. Never guess a single material, ore, or a colour_block ID. A result does not identify who placed a block.",
        ].join(" ") + "\n"
      : "";
  const visible = `${description}\n${selector}${contract}`;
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
    specsForTurn(lease: string) {
      if (!dependencies.budget.currentTaskLease(lease)) return [];
      const allowed = new Set<string>(dependencies.budget.authorizedActions(lease));
      const visible: DynamicToolSpec[] = [];
      for (const spec of specs) {
        if (spec.type !== "function") continue;
        if (spec.name === "minecraft_enqueue_actions") {
          const inputSchema = actionsForTurn(spec.inputSchema, allowed);
          if (inputSchema) visible.push({ ...spec, inputSchema });
        } else if (
          spec.name === "minecraft_get_action_queue" ||
          spec.name === "minecraft_cancel_queued_actions" ||
          allowed.has(spec.name.slice("minecraft_".length))
        ) {
          visible.push(spec);
        }
      }
      return visible;
    },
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
