import { createRequire } from "node:module";
import { afterEach, expect, it } from "vitest";
import { parseOwnerIntentDecision } from "../../src/companion/intentRouter.js";
import {
  resourceGoalSchema,
  resourceSelectorSchema,
  type ResourceReadPort,
} from "../../src/resources/resourceTypes.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));

function proposal(itemName: string, kind = "start_task", count = 6) {
  return {
    kind,
    naturalReply: null,
    task: {
      goal: "只查看目标物品",
      resourceGoal: { itemName, count, origin: "have", maintenance: "none" },
      constraints: { noHarvest: true },
      allowedActions: ["get_inventory", "search_resources"],
      requestedLimits: { maxBlockChanges: 0 },
    },
    memoryCandidates: [],
  };
}

it.each([
  ["redstone_dust", "redstone", "start_task"],
  ["minecraft:raw_cod", "minecraft:cod", "continue_task"],
  ["block_of_copper", "copper_block", "replace_task"],
  ["steak", "cooked_beef", "priority_task"],
])("canonicalizes only the inventory target %s after validation", (item, expected, kind) => {
  const input = proposal(item, kind);
  const original = structuredClone(input);
  const decision = parseOwnerIntentDecision(input);
  expect(decision).toEqual(proposal(expected, kind));
  expect(input).toEqual(original);
  expect("task" in decision && Object.isFrozen(decision.task.resourceGoal)).toBe(true);
});

it.each(["music_disc", "minecraft:music_disc"])(
  "asks for a specific item when %s has multiple matches",
  (name) => {
    const decision = parseOwnerIntentDecision(proposal(name));
    expect(decision).toEqual({ kind: "clarify", question: expect.stringMatching(/哪/) });
  },
);

it.each([
  "map",
  "minecraft:map",
  "redstone_ore",
  "other:redstone_dust",
  "other:music_disc",
  "unknown_dust",
  "constructor",
  "__proto__",
])("leaves exact identifiers and unknown or modded names untouched (%s)", (name) =>
  expect(parseOwnerIntentDecision(proposal(name))).toEqual(proposal(name)),
);

it("keeps shared block and resource schemas literal and never repairs invalid authority", () => {
  const input = proposal("redstone_dust");
  expect(resourceGoalSchema.parse(input.task.resourceGoal)).toEqual(input.task.resourceGoal);
  const selector = { names: ["redstone_dust", "redstone_wire"] };
  expect(resourceSelectorSchema.parse(selector)).toEqual(selector);
  input.task.resourceGoal.origin = "self_craft";
  expect(() => parseOwnerIntentDecision(input)).toThrow("invalid owner intent decision");
  expect(() => parseOwnerIntentDecision(proposal("Redstone Dust"))).toThrow(
    "invalid owner intent decision",
  );
  expect(() => parseOwnerIntentDecision(proposal("music_disc", "start_task", 100))).toThrow(
    "invalid owner intent decision",
  );
});

it("preserves every Java 1.21.5 item ID and resolves only unambiguous English labels", () => {
  const require = createRequire(import.meta.url);
  const items: {
    name: string;
    displayName: string;
  }[] = require("minecraft-data/minecraft-data/data/pc/1.21.5/items.json");
  const names = new Set(items.map((item) => item.name));
  const labels = Map.groupBy(items, (item) => item.displayName.toLowerCase().replaceAll(" ", "_"));
  for (const id of names) {
    const input = proposal(id);
    expect(parseOwnerIntentDecision(input), id).toEqual(input);
  }
  for (const [label, matches] of labels) {
    if (names.has(label) || !/^[a-z0-9_]+$/.test(label)) continue;
    const parsed = parseOwnerIntentDecision(proposal(label));
    if (matches.length > 1) expect(parsed.kind, label).toBe("clarify");
    else expect(parsed, label).toEqual(proposal(matches[0]!.name));
  }
});

it("keeps the corrected inventory target, lease and no-harvest rule on a count-only edit", async () => {
  const h = await createCompanionHarness({
    deferredTurns: [0, 1],
    intentResponses: [
      JSON.stringify(proposal("hay_bale")),
      JSON.stringify(proposal("hay_block", "continue_task", 3)),
    ],
  });
  active.push(h);
  await h.start();
  h.minecraft.resourceReader = {
    inventory: async () => ({
      items: [{ name: "hay_block", count: 2 }],
      equipment: [],
      complete: true,
      observedAt: new Date().toISOString(),
    }),
  } as unknown as ResourceReadPort;
  await h.emitOwnerText("只找六个干草捆，不要采集");
  await h.untilCodexTurns(1);
  const first = h.taskController.current()!;
  expect(first.disclosure.resourceGoal).toMatchObject({ itemName: "hay_block", count: 6 });
  await h.emitOwnerText("改成三个");
  await h.untilIntentSettled();
  await h.untilCodexTurns(2);
  expect(h.taskController.current()).toMatchObject({
    lease: first.lease,
    constraints: { noHarvest: true },
    disclosure: { resourceGoal: { itemName: "hay_block", count: 3 } },
  });
  expect(h.taskController.allowsTaskAction(first.lease, "dig_block")).toBe(false);
  expect(h.codex.turnsFor("execution")[1]?.text).toContain("还需 1");
});
