import { describe, expect, it } from "vitest";
import { MINECRAFT_EXECUTION_TOOL_NAMES } from "../../src/mcp/toolRegistry.js";
import { createMinecraftDynamicTools } from "../../src/codex/minecraftDynamicTools.js";
import type { JsonValue } from "../../src/codex/generated/serde_json/JsonValue.js";
import type { DynamicToolCallParams } from "../../src/codex/generated/v2/DynamicToolCallParams.js";
import { GAME_ACTION_KINDS } from "../../src/domain/types.js";
import { createToolRegistryHarness } from "../support/toolRegistryHarness.js";

function callParams(
  tool: string,
  argumentsValue: JsonValue,
  namespace: string | null = null,
): DynamicToolCallParams {
  return {
    threadId: "thread-execution",
    turnId: "turn-1",
    callId: "call-1",
    namespace,
    tool,
    arguments: argumentsValue,
  };
}

describe("Minecraft dynamic tools", () => {
  it("exposes reads, chat, and bounded queue controls without direct physical actions", () => {
    const harness = createToolRegistryHarness();
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

    expect(dynamicTools.specs.map((spec) => spec.name)).toEqual(MINECRAFT_EXECUTION_TOOL_NAMES);
    expect(dynamicTools.specs.map((spec) => spec.name)).toEqual(
      expect.arrayContaining([
        "minecraft_inspect_block",
        "minecraft_find_blocks",
        "minecraft_get_furnace_state",
        "minecraft_get_crafting_plan",
      ]),
    );
    expect(dynamicTools.specs.map((spec) => spec.name)).not.toContain("minecraft_move_to");
    expect(dynamicTools.specs.map((spec) => spec.name)).not.toEqual(
      expect.arrayContaining(["minecraft_fish", "minecraft_till_soil", "minecraft_sleep_in_bed"]),
    );
    const enqueue = dynamicTools.specs.find(
      (spec) => spec.type === "function" && spec.name === "minecraft_enqueue_actions",
    );
    expect(enqueue).toMatchObject({
      type: "function",
      name: "minecraft_enqueue_actions",
      deferLoading: false,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["actions", "turnLease"],
      },
    });
  });

  it("exposes only the three planning inputs and the turn lease", () => {
    const tools = createMinecraftDynamicTools(createToolRegistryHarness().dependencies);
    const plan = tools.specs.find((spec) => spec.name === "minecraft_get_crafting_plan");
    expect(plan).toBeDefined();
    if (plan?.type !== "function") throw new Error("expected crafting plan function");
    expect(plan!.inputSchema).toMatchObject({ additionalProperties: false });
    expect(Object.keys((plan!.inputSchema as { properties: object }).properties).sort()).toEqual([
      "count",
      "itemName",
      "origin",
      "turnLease",
    ]);
    expect(plan!.description).toContain("current trusted task progress");
    expect(plan!.description.length).toBeLessThanOrEqual(4096);
  });

  it("publishes each deferred tool input contract in the model-visible description", () => {
    const harness = createToolRegistryHarness();
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

    for (const spec of dynamicTools.specs) {
      if (spec.type !== "function") continue;
      expect(
        spec.description.length,
        `${spec.name} description exceeds its bounded budget`,
      ).toBeLessThanOrEqual(4_096);
      if (spec.name === "minecraft_enqueue_actions") {
        expect(spec.description).toContain(
          "Harvest and replant of the same plot require separate batches",
        );
        expect(spec.description).toContain("\nINPUT_CONTRACT=");
        expect(spec.description).not.toContain("\nINPUT_JSON_SCHEMA=");
        expect(spec.description).toContain('"turnLease":"<43-char base64url>"');
        expect(spec.description).toContain("Every ACTION requires summary:string(1..160)");
        expect(spec.description).toContain(
          '"destination":one-of("hand","head","torso","legs","feet")',
        );
        expect(spec.description).not.toContain('"destination":"hand|head|torso|legs|feet"');
        for (const kind of GAME_ACTION_KINDS.filter((value) => value !== "say")) {
          expect(spec.description).toContain(`"kind":"${kind}"`);
        }
        continue;
      }
      const marker = "\nINPUT_JSON_SCHEMA=";
      const markerIndex = spec.description.lastIndexOf(marker);
      expect(markerIndex, `${spec.name} is missing its visible input contract`).toBeGreaterThan(-1);
      expect(JSON.parse(spec.description.slice(markerIndex + marker.length))).toEqual(
        spec.inputSchema,
      );
    }
  });

  it("tells the model that empty furnace fuel slots can use supported inventory fuel", () => {
    const harness = createToolRegistryHarness();
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

    const furnaceState = dynamicTools.specs.find(
      (spec) => spec.type === "function" && spec.name === "minecraft_get_furnace_state",
    );
    const enqueueActions = dynamicTools.specs.find(
      (spec) => spec.type === "function" && spec.name === "minecraft_enqueue_actions",
    );

    expect(furnaceState?.description).toContain(
      "An empty furnace fuel slot does not mean the inventory lacks fuel",
    );
    expect(furnaceState?.description).toContain("supportedInventoryFuel");
    expect(enqueueActions?.description).toContain(
      "smelt_item automatically inserts the minimum supported fuel from inventory",
    );
    expect(enqueueActions?.description).toContain("oak_planks");
    expect(enqueueActions?.description).toContain("bamboo_planks");
  });

  it("keeps exact block-search radius and incomplete empty results visible to the model", () => {
    const harness = createToolRegistryHarness();
    const specs = createMinecraftDynamicTools(harness.dependencies).specs;
    const single = specs.find((spec) => spec.name === "minecraft_find_block");
    const many = specs.find((spec) => spec.name === "minecraft_find_blocks");

    expect(single?.description).toContain("exact current bot position");
    expect(single?.description).toContain("incomplete");
    expect(many?.description).toContain("exact current bot position");
    expect(many?.description).toContain("truncated:true");
    expect(many?.description).toContain("empty");
    expect(many?.description).toContain("not proof of absence");
  });

  it("defines immediate FIFO execution and diagnostic-only action summaries", () => {
    const harness = createToolRegistryHarness();
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);
    const enqueueActions = dynamicTools.specs.find(
      (spec) => spec.type === "function" && spec.name === "minecraft_enqueue_actions",
    );

    expect(enqueueActions?.description).toContain(
      "Successfully accepted actions execute immediately in FIFO order",
    );
    expect(enqueueActions?.description).toContain(
      "summary is diagnostic text only and is never parsed",
    );
    expect(enqueueActions?.description).toContain(
      "cannot wait for time, weather, or daylight, express a condition, schedule future work, or satisfy an action prerequisite",
    );
    expect(enqueueActions?.description).toContain(
      "only when its prerequisites are already satisfied by the current trusted observation",
    );
    expect(enqueueActions?.description).toContain(
      "first use authorized actions to satisfy them and observe again, or stop this execution turn",
    );
  });

  it("publishes turn-scoped placement observations and recovery within the tool budget", () => {
    const tools = createMinecraftDynamicTools(createToolRegistryHarness().dependencies);
    const enqueue = tools.specs.find((spec) => spec.name === "minecraft_enqueue_actions");

    expect(enqueue?.description).toContain(
      "Block observations are scoped to the current turnLease",
    );
    expect(enqueue?.description).toContain(
      "new turns (including after queue completion) require fresh queries",
    );
    expect(enqueue?.description).toContain("target cells and initial six-face-adjacent support");
    expect(enqueue?.description).toContain("order extensions from that support");
    expect(enqueue?.description).toContain(
      "minecraft_get_state without nearbyBlocks supplies no block evidence",
    );
    expect(enqueue?.description).toContain(
      "On unsupported block placement order, re-inspect before changing or retrying the batch",
    );
    expect(enqueue?.description).toContain("old observations are invalid");
    expect(enqueue!.description.length).toBeLessThanOrEqual(4096);
  });

  it("exposes asynchronous receipt and active-yield semantics without weakening stops", () => {
    const harness = createToolRegistryHarness();
    const tools = createMinecraftDynamicTools(harness.dependencies);
    const enqueue = tools.specs.find((spec) => spec.name === "minecraft_enqueue_actions");
    const queue = tools.specs.find((spec) => spec.name === "minecraft_get_action_queue");

    expect(enqueue?.description).toContain(
      "A queued receipt confirms admission, not physical completion",
    );
    expect(enqueue?.description).toContain('return status:"active"');
    expect(enqueue?.description).toContain("completed/stopped cancels unfinished work");
    expect(queue?.description).toContain("waiting/running is in progress, not failure");
    expect(queue?.description).toContain(
      "do not busy-poll, enqueue waits, reissue actions, or reset the original deadline",
    );
    expect(queue?.description).toContain("Independent stop and safety conditions still apply");
    expect(enqueue!.description.length).toBeLessThanOrEqual(4096);
    expect(queue!.description.length).toBeLessThanOrEqual(4096);
  });

  it("executes a valid queue call through the safe tool registry", async () => {
    const harness = createToolRegistryHarness();
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

    await expect(
      dynamicTools.call(
        callParams("minecraft_enqueue_actions", {
          actions: [{ kind: "jump", summary: "跳一下" }],
          turnLease: harness.turnLease,
        }),
      ),
    ).resolves.toMatchObject({ success: true });
    expect(harness.actionQueue.snapshot().items).toMatchObject([
      { kind: "jump", status: "waiting" },
    ]);
    expect(harness.budget.snapshot()).toMatchObject({ totalCalls: 1 });
  });

  it("exposes the conservative current farming reach prerequisite within the tool budget", () => {
    const h = createToolRegistryHarness();
    const spec = createMinecraftDynamicTools(h.dependencies).specs.find(
      (s) => s.type === "function" && s.name === "minecraft_enqueue_actions",
    );
    expect(spec?.description).toContain(
      "till_soil and plant_crop require current feet-to-target-block-center distance <=3",
    );
    expect(spec?.description).toContain("move closer and observe again in a separate batch");
    expect(spec?.description.length).toBeLessThanOrEqual(4096);
  });

  it("exposes block-cell arrival and fresh displacement checks to the queued-action model", () => {
    const harness = createToolRegistryHarness();
    const enqueue = createMinecraftDynamicTools(harness.dependencies).specs.find(
      (spec) => spec.type === "function" && spec.name === "minecraft_enqueue_actions",
    );

    expect(enqueue?.description).toContain("radius-1 block-cell goal");
    expect(enqueue?.description).toContain("not an exact endpoint");
    expect(enqueue?.description).toContain("not proof of actual displacement");
    expect(enqueue?.description).toContain("re-observe position and interaction prerequisites");
    expect(enqueue?.description.length).toBeLessThanOrEqual(4096);
  });

  it("executes bounded observation calls through the safe tool registry", async () => {
    const harness = createToolRegistryHarness();
    harness.minecraft.findBlocksResult = { blocks: [], truncated: false };
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

    await expect(
      dynamicTools.call(
        callParams("minecraft_find_blocks", {
          tag: "water",
          maxDistance: 16,
          maxResults: 8,
          turnLease: harness.turnLease,
        }),
      ),
    ).resolves.toEqual({
      contentItems: [{ type: "inputText", text: '{"blocks":[],"truncated":false}' }],
      success: true,
    });
    expect(harness.minecraft.calls).toContainEqual({
      method: "findBlocks",
      args: [{ tag: "water", maxDistance: 16, maxResults: 8 }],
    });
  });

  it.each([
    { block: 0, sky: 15 },
    { block: 0, sky: 0 },
    { block: null, sky: 15 },
    { block: null, sky: null },
  ])(
    "delivers validated block light to the model without any physical action: $block/$sky",
    async (light) => {
      const harness = createToolRegistryHarness();
      const position = { x: 1, y: 64, z: 1 };
      harness.minecraft.world.botPosition = { x: 0, y: 64, z: 0 };
      harness.minecraft.inspectBlockResult = {
        name: "air",
        position,
        properties: {},
        light,
      } as unknown as typeof harness.minecraft.inspectBlockResult;
      const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

      expect(
        await dynamicTools.call(
          callParams("minecraft_inspect_block", {
            ...position,
            turnLease: harness.turnLease,
          }),
        ),
      ).toEqual({
        success: true,
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({ block: { name: "air", position, properties: {}, light } }),
          },
        ],
      });
      expect(harness.actionQueue.snapshot().items).toEqual([]);
      expect(
        harness.minecraft.calls.every((call) => ["snapshot", "inspectBlock"].includes(call.method)),
      ).toBe(true);
    },
  );

  it("preserves validated light on nearby search results without adding a physical action", async () => {
    const harness = createToolRegistryHarness();
    const position = { x: 1, y: 64, z: 1 };
    harness.minecraft.world.botPosition = { x: 0, y: 64, z: 0 };
    harness.minecraft.findBlocksResult = {
      blocks: [{ name: "air", position, properties: {}, light: { block: 0, sky: 15 } }],
      truncated: false,
    } as unknown as typeof harness.minecraft.findBlocksResult;
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

    expect(
      await dynamicTools.call(
        callParams("minecraft_find_blocks", {
          names: ["air"],
          maxDistance: 16,
          maxResults: 8,
          turnLease: harness.turnLease,
        }),
      ),
    ).toEqual({
      success: true,
      contentItems: [
        {
          type: "inputText",
          text: JSON.stringify({
            blocks: [{ name: "air", position, properties: {}, light: { block: 0, sky: 15 } }],
            truncated: false,
          }),
        },
      ],
    });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
    expect(
      harness.minecraft.calls.every((call) => ["snapshot", "findBlocks"].includes(call.method)),
    ).toBe(true);
  });

  it.each([
    { block: -1, sky: 15 },
    { block: 0, sky: 16 },
    { block: "0", sky: 15 },
    { block: 0.5, sky: 15 },
    { block: 0, sky: NaN },
    { block: 0, sky: Infinity },
    { block: undefined, sky: 15 },
    { block: 0, sky: 15, secret: "not public" },
    { block: 0 },
    null,
    [],
    15,
  ])("rejects malformed light observations rather than publishing them: %j", async (light) => {
    const harness = createToolRegistryHarness();
    const position = { x: 1, y: 64, z: 1 };
    harness.minecraft.world.botPosition = { x: 0, y: 64, z: 0 };
    harness.minecraft.inspectBlockResult = {
      name: "air",
      position,
      properties: {},
      light,
    } as unknown as typeof harness.minecraft.inspectBlockResult;
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

    expect(
      await dynamicTools.call(
        callParams("minecraft_inspect_block", {
          ...position,
          turnLease: harness.turnLease,
        }),
      ),
    ).toEqual({
      success: false,
      contentItems: [
        { type: "inputText", text: '{"error":"trusted block inspection is unavailable"}' },
      ],
    });
    expect(harness.actionQueue.snapshot().items).toEqual([]);
  });

  it("describes inspected light as bounded current facts, not permission or placement proof", () => {
    const harness = createToolRegistryHarness();
    const spec = createMinecraftDynamicTools(harness.dependencies).specs.find(
      (tool) => tool.name === "minecraft_inspect_block",
    );
    expect(spec?.description).toContain("light.block and light.sky");
    expect(spec?.description).toContain("null or missing means unknown");
    expect(spec?.description).toContain("not permission or proof of successful planting");
  });

  it("rejects malformed arguments before they reach Minecraft", async () => {
    const harness = createToolRegistryHarness();
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

    await expect(
      dynamicTools.call(
        callParams("minecraft_enqueue_actions", {
          actions: [{ kind: "jump", summary: "跳一下", unexpected: true }],
          turnLease: harness.turnLease,
        }),
      ),
    ).resolves.toEqual({
      contentItems: [{ type: "inputText", text: '{"error":"invalid Minecraft tool arguments"}' }],
      success: false,
    });
    expect(harness.minecraft.calls).toEqual([]);
    expect(harness.budget.snapshot()).toMatchObject({ totalCalls: 0 });
  });

  it("rejects unknown or namespaced calls without executing anything", async () => {
    const harness = createToolRegistryHarness();
    const dynamicTools = createMinecraftDynamicTools(harness.dependencies);

    const expected = {
      contentItems: [{ type: "inputText", text: '{"error":"Minecraft tool is unavailable"}' }],
      success: false,
    };
    await expect(dynamicTools.call(callParams("shell", {}))).resolves.toEqual(expected);
    await expect(
      dynamicTools.call(callParams("minecraft_enqueue_actions", {}, "mcp__minecraft")),
    ).resolves.toEqual(expected);
    await expect(
      dynamicTools.call(
        callParams("minecraft_move_to", { x: 1, y: 64, z: 1, turnLease: harness.turnLease }),
      ),
    ).resolves.toEqual(expected);
    expect(harness.minecraft.calls).toEqual([]);
  });
});
