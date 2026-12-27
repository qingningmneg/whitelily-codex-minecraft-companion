import { z } from "zod";
import type { ToolDefinition, TrustedResourceObservationBoundary } from "./toolRegistry.js";
import type { TurnToolBudget, ToolActionKind } from "./toolBudget.js";
import {
  craftingPlanRequestSchema,
  craftingPlanResultSchema,
  type CraftingPlanRequest,
  type CraftingPlanProgress,
} from "../resources/craftingPlan.js";
import {
  acquisitionAssessmentSchema,
  inventoryViewSchema,
  recipeQueryResultSchema,
  resourceCandidateSchema,
  resourceIdentifierSchema,
  resourceReferenceSchema,
  resourceSearchPageSchema,
  searchResourcesInputSchema,
  type ResourceReadPort,
} from "../resources/resourceTypes.js";

export const RESOURCE_TOOL_NAMES = [
  "minecraft_search_resources",
  "minecraft_assess_resources",
  "minecraft_get_inventory",
  "minecraft_get_recipe",
  "minecraft_get_crafting_plan",
] as const;
export type ResourceToolName = (typeof RESOURCE_TOOL_NAMES)[number];
const lease = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export function createResourceTools(input: {
  reader: () => ResourceReadPort;
  budget: TurnToolBudget;
  observeTrusted: TrustedResourceObservationBoundary;
  craftingProgress?: (request: CraftingPlanRequest, turnLease: string) => CraftingPlanProgress;
  reportQuery?: (
    kind: string,
    args: unknown,
    result: unknown,
    turnLease: string,
    isFresh: () => boolean,
  ) => void;
}): Readonly<Record<ResourceToolName, ToolDefinition<unknown>>> {
  function tool<T extends { turnLease: string }>(
    kind: ToolActionKind,
    schema: z.ZodType<T>,
    description: string,
    read: (
      data: T,
      reader: ResourceReadPort,
      signal: AbortSignal,
      token: ReturnType<TrustedResourceObservationBoundary["capture"]>,
      deferPublish: (callback: () => void) => void,
      requireFresh: (callback: () => void) => void,
    ) => Promise<unknown>,
  ): ToolDefinition<unknown> {
    return {
      schema: schema as z.ZodType<unknown>,
      description,
      execute: async (raw: unknown) => {
        const parsed = schema.safeParse(raw);
        if (!parsed.success)
          return { text: JSON.stringify({ error: "invalid resource arguments" }), isError: true };
        const data = parsed.data;
        const consumed = input.budget.consume(kind, data.turnLease);
        if (!consumed.ok)
          return { text: JSON.stringify({ error: consumed.reason }), isError: true };
        const controller = new AbortController();
        const unsubscribe = input.budget.onInvalidated(() => controller.abort());
        try {
          const token = input.observeTrusted.capture(data.turnLease);
          let publish: (() => void) | undefined;
          let checkFresh = () => {};
          const result = await read(
            data,
            input.reader(),
            controller.signal,
            token,
            (callback) => {
              publish = callback;
            },
            (callback) => {
              checkFresh = callback;
            },
          );
          controller.signal.throwIfAborted();
          input.observeTrusted.assertCurrent(token);
          checkFresh();
          publish?.();
          controller.signal.throwIfAborted();
          input.observeTrusted.assertCurrent(token);
          checkFresh();
          input.reportQuery?.(`minecraft_${kind}`, data, result, data.turnLease, () => {
            try {
              checkFresh();
              return true;
            } catch {
              return false;
            }
          });
          return { text: JSON.stringify(result) };
        } catch (error) {
          const message =
            error instanceof Error &&
            /^(RESOURCE_[A-Z_]+|QUERY_CAPACITY|QUERY_BUSY)$/.test(error.message)
              ? error.message
              : "RESOURCE_QUERY_UNAVAILABLE";
          return { text: JSON.stringify({ error: message }), isError: true };
        } finally {
          unsubscribe();
        }
      },
    };
  }
  return {
    minecraft_get_crafting_plan: tool(
      "get_crafting_plan",
      craftingPlanRequestSchema.extend({ turnLease: lease }),
      "Read bounded multi-step crafting dependencies, external material deficits and table requirements from one trusted inventory snapshot. have counts final holdings; self_craft also uses current trusted task progress and must match the active resource goal. planned describes a bounded dependency plan; missing materials still need acquisition. partial means knowledge or search is incomplete. SDK recipes remain unverified server knowledge. This is read-only advice. Before each action, satisfy its prerequisites using authorized actions and observe again; accepted queued actions execute immediately.",
      async ({ turnLease, ...request }, reader, signal, _token, _publish, requireFresh) => {
        const readProgress = () =>
          request.origin === "self_craft"
            ? (input.craftingProgress?.(request, turnLease) ?? { confirmedCraftCount: null })
            : { confirmedCraftCount: null };
        const progress = readProgress();
        const confirmed = progress.confirmedCraftCount;
        requireFresh(() => {
          try {
            if (readProgress().confirmedCraftCount === confirmed) return;
          } catch {
            /* A changed task or retired scope invalidates the captured plan. */
          }
          throw new Error("RESOURCE_REFERENCE_STALE");
        });
        return craftingPlanResultSchema.parse(await reader.craftingPlan(request, progress, signal));
      },
    ),
    minecraft_search_resources: tool(
      "search_resources",
      searchResourcesInputSchema.extend({ turnLease: lease }),
      "Search block resources only, not entities, in server-sent currently loaded chunks, including offscreen/underground data. Use separately authorized minecraft_get_state for currently tracked cod/salmon; it is not a full loaded-entity search. Never loads chunks or changes the world. partial means coverage is unfinished, not absence. nextCursor is optional continuation: use it only when more coverage is needed and the original budget permits, reserving calls for other requested queries. Otherwise report the bounded partial result without claiming an exhaustive total. References expire or become stale after related changes. Page ordering is not globally optimal.",
      async (
        { turnLease: _lease, ...search },
        reader,
        signal,
        token,
        deferPublish,
        requireFresh,
      ) => {
        const rawPage = await reader.searchResources(search, signal);
        const page = resourceSearchPageSchema.parse(rawPage);
        input.observeTrusted.assertCurrent(token);
        if (page.status === "ready" || page.status === "partial") {
          for (const candidate of page.candidates) {
            const fresh = resourceCandidateSchema.parse(
              await reader.inspectCandidate(candidate.candidateId, signal),
            );
            input.observeTrusted.assertCurrent(token);
            if (JSON.stringify(fresh) !== JSON.stringify(candidate))
              throw new Error("RESOURCE_REFERENCE_STALE");
          }
          reader.assertSearchPage(rawPage);
          requireFresh(() => reader.assertSearchPage(rawPage));
          await input.observeTrusted.observeCandidates?.(token, page);
          input.observeTrusted.assertCurrent(token);
          deferPublish(() => {
            reader.assertSearchPage(rawPage);
            input.observeTrusted.rememberCandidates(token, page);
            if (
              "group" in search.selector &&
              search.selector.group === "mature_wheat" &&
              (page.coverage.complete || page.candidates.length > 0)
            )
              input.observeTrusted.reportMatureWheatSearch(token);
          });
        }
        return page;
      },
    ),
    minecraft_assess_resources: tool(
      "assess_resources",
      z.strictObject({
        candidateIds: z
          .array(resourceReferenceSchema)
          .min(1)
          .max(8)
          .refine((ids) => new Set(ids).size === ids.length),
        turnLease: lease,
      }),
      "Read bounded acquisition facts for up to 8 current opaque candidates, without movement or pathfinder changes. Dry-path estimates are not mining plans; unknown does not mean impossible. Unchecked hazards remain unknown. Compare candidates yourself; distance alone is not path cost.",
      async ({ candidateIds }, reader, signal) => {
        const rows = z
          .array(acquisitionAssessmentSchema)
          .max(8)
          .parse(await reader.assessResources(candidateIds, signal));
        if (
          rows.length !== candidateIds.length ||
          new Set(rows.map((row) => row.candidateId)).size !== candidateIds.length ||
          rows.some((row) => !candidateIds.includes(row.candidateId))
        )
          throw new Error("RESOURCE_REFERENCE_STALE");
        return rows;
      },
    ),
    minecraft_get_inventory: tool(
      "get_inventory",
      z.strictObject({ turnLease: lease }),
      "Read the complete supported usable player inventory, with aggregated stacks and separate equipment/offhand. No chest access. complete:false means unknown slots or unusable state, not proof of available materials.",
      async (_data, reader, signal) => inventoryViewSchema.parse(await reader.inventory(signal)),
    ),
    minecraft_get_recipe: tool(
      "get_recipe",
      z.strictObject({
        itemName: resourceIdentifierSchema,
        requestedOutput: z.number().int().min(1).max(64),
        turnLease: lease,
      }),
      "Read up to 8 registered crafting options, output multiplicity, table requirement and material deficits even when materials are missing. sdk_registry/serverVerified:false is not proof of custom server recipes. No crafting or item transfer; unavailable recipes must not be invented.",
      async ({ itemName, requestedOutput }, reader, signal) =>
        recipeQueryResultSchema.parse(await reader.recipes(itemName, requestedOutput, signal)),
    ),
  };
}
