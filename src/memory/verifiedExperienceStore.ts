import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { z } from "zod";
import type { GoalVerification } from "../companion/goalEvidenceVerifier.js";
import { GAME_ACTION_KINDS } from "../domain/types.js";
import {
  resourceGoalSchema,
  resourceIdentifierSchema,
  type ResourceGoal,
} from "../resources/resourceTypes.js";
import type { AtomicJsonFileIo } from "../storage/atomicJsonFile.js";
import { DocumentStore, DocumentStoreError } from "../storage/documentStore.js";

export const EXPERIENCE_SKILL_VERSION = 1;
const maximumSteps = 128;
const integer = z.number().int().nonnegative().safe();
const taskIdSchema = z.string().min(1).max(256);
const versionSchema = z
  .string()
  .regex(/^\d+\.\d+(?:\.\d+)?$/)
  .max(32);
const stepSchema = z.strictObject({
  kind: z.enum(GAME_ACTION_KINDS),
  itemName: resourceIdentifierSchema.optional(),
  count: integer.min(1).optional(),
});
const preconditionSchema = z.enum([
  "current_world",
  "current_inventory",
  "current_permissions",
  "current_recipe_and_workstation",
]);
const completedSchema = z.strictObject({
  // Older verified chains lack a count. New checks must cover the entire goal.
  verifiedCount: integer.optional(),
  status: z.literal("completed"),
  itemGoalMet: z.literal(true),
  maintenanceGoalMet: z.literal(true),
  reasonCodes: z.array(z.string()).length(0),
});
const inputSchema = z
  .strictObject({
    taskId: taskIdSchema,
    resourceGoal: resourceGoalSchema,
    verification: completedSchema,
    gameVersion: versionSchema,
    skillVersion: integer.min(1),
    steps: z.array(stepSchema).min(1).max(maximumSteps),
    resultChain: z.strictObject({
      taskId: taskIdSchema,
      complete: z.literal(true),
      completedActionCount: integer.min(1).max(maximumSteps),
    }),
  })
  .refine(
    (input) =>
      (input.verification.verifiedCount === undefined ||
        input.verification.verifiedCount >= input.resourceGoal.count) &&
      input.taskId === input.resultChain.taskId &&
      input.steps.length === input.resultChain.completedActionCount,
  );
const outcomeSchema = z.enum([
  "verified_success",
  "method_failure",
  "interrupted",
  "service_unavailable",
]);
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const experienceSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: hashSchema,
  goal: resourceGoalSchema,
  gameVersion: versionSchema,
  skillVersion: integer.min(1),
  preconditions: z.array(preconditionSchema).max(4),
  steps: z.array(stepSchema).min(1).max(maximumSteps),
  evidence: z.strictObject({
    taskReference: hashSchema,
    status: z.literal("completed"),
    itemGoalMet: z.literal(true),
    maintenanceGoalMet: z.literal(true),
    completedActionCount: integer.min(1).max(maximumSteps),
  }),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  successCount: integer.min(1),
  failureCount: integer,
});
const advice = z.enum(["recheck", "alternative_first"]);
const projectedSchema = experienceSchema.extend({ reuseAdvice: advice.optional() });
const storedSchema = experienceSchema.extend({
  uses: z.array(z.strictObject({ taskReference: hashSchema, outcome: outcomeSchema })),
});
const documentSchema = z.strictObject({ records: z.array(storedSchema).max(100) });
type ExperienceDocument = z.infer<typeof documentSchema>;
const querySchema = z.strictObject({
  goal: resourceGoalSchema,
  gameVersion: versionSchema,
  skillVersion: integer.min(1),
});
const useSchema = z.strictObject({
  experienceId: hashSchema,
  taskId: taskIdSchema,
  outcome: outcomeSchema,
});
const canonical = (name: string) => name.replace(/^minecraft:/, "");
const taskReference = (taskId: string) => createHash("sha256").update(taskId).digest("hex");

export type ExperienceStep = z.infer<typeof stepSchema>;
export interface VerifiedExperienceInput {
  taskId: string;
  resourceGoal: ResourceGoal;
  verification: GoalVerification;
  gameVersion: string;
  skillVersion: number;
  steps: readonly ExperienceStep[];
  resultChain: { taskId: string; complete: boolean; completedActionCount: number };
}
export interface VerifiedExperience {
  schemaVersion: 1;
  id: string;
  goal: ResourceGoal;
  gameVersion: string;
  skillVersion: number;
  preconditions: string[];
  steps: ExperienceStep[];
  evidence: {
    taskReference: string;
    status: "completed";
    itemGoalMet: true;
    maintenanceGoalMet: true;
    completedActionCount: number;
  };
  createdAt: string;
  updatedAt: string;
  successCount: number;
  failureCount: number;
  /** Computed only when querying, never accepted from a task or written into evidence. */
  reuseAdvice?: z.infer<typeof advice>;
}
export interface ExperienceQuery {
  goal: ResourceGoal;
  gameVersion: string;
  skillVersion: number;
}
export interface ExperienceUse {
  experienceId: string;
  taskId: string;
  outcome: "verified_success" | "method_failure" | "interrupted" | "service_unavailable";
}

/** Read-time projection. Ordinary memory documents never participate in this commit. */
export function projectVerifiedExperiences(records: readonly VerifiedExperience[]): unknown[] {
  return records.slice(0, 3).flatMap((record) => {
    const parsed = projectedSchema.safeParse(record);
    if (!parsed.success) return [];
    const value = parsed.data;
    return [
      {
        experienceId: value.id,
        category: "experience",
        goal: value.goal,
        gameVersion: value.gameVersion,
        skillVersion: value.skillVersion,
        preconditions: value.preconditions,
        steps: value.steps.slice(0, 16),
        stepsTruncated: value.steps.length > 16,
        successCount: value.successCount,
        failureCount: value.failureCount,
        ...(value.reuseAdvice ? { reuseAdvice: value.reuseAdvice } : {}),
      },
    ];
  });
}
// Match the action attribution rules in CompanionService. Quantities vary with
// the new goal and must not make an identical method look like a fresh route.
function methodKey(record: VerifiedExperience): string {
  return JSON.stringify(record.steps.map((step) => [step.kind, step.itemName]));
}

type StoredExperience = z.infer<typeof storedSchema>;

function recentMethodFailures(records: readonly StoredExperience[]): number {
  let failures = 0;
  // Each use cites one verified entry. Several entries may describe the same
  // method. A later verified completion can clear an older warning for all of them.
  for (const entry of [...records].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    for (let index = entry.uses.length - 1; index >= 0; index--) {
      const outcome = entry.uses[index]!.outcome;
      if (outcome === "verified_success") return failures;
      if (outcome === "method_failure" && ++failures === 2) return failures;
    }
    // An entry with no failures is itself fresh verified evidence.
    if (entry.failureCount === 0) break;
  }
  return failures;
}

export class VerifiedExperienceStore {
  readonly #documents: DocumentStore<ExperienceDocument>;
  readonly #clock: () => Date;

  constructor(path: string, options: { clock?: () => Date; fileIo?: AtomicJsonFileIo } = {}) {
    this.#clock = options.clock ?? (() => new Date());
    this.#documents = new DocumentStore({
      path,
      rootDirectory: dirname(path),
      schemaVersion: 1,
      valueSchema: documentSchema,
      defaultValue: () => ({ records: [] }),
      clock: this.#clock,
      maxBytes: 16 * 1024 * 1024,
      ...(options.fileIo === undefined ? {} : { fileIo: options.fileIo }),
    });
  }

  /** Internal completion boundary only. No model tool accepts this input. */
  async commitVerified(
    raw: VerifiedExperienceInput,
  ): Promise<"stored" | "duplicate" | "rejected" | "capacity"> {
    const parsed = inputSchema.safeParse(raw);
    if (!parsed.success) return "rejected";
    const input = parsed.data;
    const reference = taskReference(input.taskId);
    return this.#mutate((current) => {
      if (current.records.some((record) => record.evidence.taskReference === reference))
        return { result: "duplicate" };
      if (current.records.length >= 100) return { result: "capacity" };
      const timestamp = this.#clock().toISOString();
      const preconditions: z.infer<typeof preconditionSchema>[] = [
        "current_world",
        "current_inventory",
        "current_permissions",
      ];
      if (input.steps.some((step) => step.kind === "craft_item" || step.kind === "smelt_item"))
        preconditions.push("current_recipe_and_workstation");
      const record: z.infer<typeof storedSchema> = {
        schemaVersion: 1,
        id: reference,
        goal: { ...input.resourceGoal, itemName: canonical(input.resourceGoal.itemName) },
        gameVersion: input.gameVersion,
        skillVersion: input.skillVersion,
        preconditions,
        steps: input.steps.map((step) => ({
          ...step,
          ...(step.itemName === undefined ? {} : { itemName: canonical(step.itemName) }),
        })),
        evidence: {
          taskReference: reference,
          status: "completed",
          itemGoalMet: true,
          maintenanceGoalMet: true,
          completedActionCount: input.resultChain.completedActionCount,
        },
        createdAt: timestamp,
        updatedAt: timestamp,
        successCount: 1,
        failureCount: 0,
        uses: [],
      };
      return { result: "stored", value: { records: [...current.records, record] } };
    });
  }

  async query(raw: ExperienceQuery): Promise<readonly VerifiedExperience[]> {
    const parsed = querySchema.safeParse(raw);
    if (!parsed.success) return [];
    const input = parsed.data;
    const document = await this.#documents.read();
    const matching = document.value.records
      .filter(
        (record) =>
          record.gameVersion === input.gameVersion &&
          record.skillVersion === input.skillVersion &&
          canonical(record.goal.itemName) === canonical(input.goal.itemName) &&
          record.goal.origin === input.goal.origin &&
          record.goal.maintenance === input.goal.maintenance,
      )
      .sort((left, right) => {
        const leftScore = left.successCount / (left.successCount + left.failureCount);
        const rightScore = right.successCount / (right.successCount + right.failureCount);
        return (
          rightScore - leftScore ||
          right.successCount - left.successCount ||
          left.id.localeCompare(right.id)
        );
      });

    const methods = new Map<string, StoredExperience[]>();
    for (const record of matching) {
      const key = methodKey(record);
      const entries = methods.get(key);
      if (entries) entries.push(record);
      else methods.set(key, [record]);
    }
    // Prefer different routes within the three-entry budget. Only use duplicate
    // histories if the goal has fewer than three distinct observed methods.
    const ranked = Array.from(methods.values(), (entries) => {
      const failures = recentMethodFailures(entries);
      return { entries, failures };
    }).sort((a, b) => a.failures - b.failures);
    const distinct: VerifiedExperience[] = [];
    const duplicates: VerifiedExperience[] = [];
    for (const { entries, failures } of ranked) {
      for (const [index, { uses: _uses, ...entry }] of entries.entries()) {
        const record: VerifiedExperience = entry;
        if (failures > 0) record.reuseAdvice = failures === 1 ? "recheck" : "alternative_first";
        (index === 0 ? distinct : duplicates).push(record);
      }
    }
    return [...distinct, ...duplicates].slice(0, 3);
  }

  async recordUse(raw: ExperienceUse): Promise<"updated" | "duplicate" | "unavailable"> {
    const parsed = useSchema.safeParse(raw);
    if (!parsed.success) return "unavailable";
    const input = parsed.data;
    const reference = taskReference(input.taskId);
    return this.#mutate((current) => {
      const index = current.records.findIndex((record) => record.id === input.experienceId);
      if (index < 0) return { result: "unavailable" };
      const record = current.records[index]!;
      if (
        record.evidence.taskReference === reference ||
        record.uses.some((use) => use.taskReference === reference)
      )
        return { result: "duplicate" };
      const successCount = record.successCount + Number(input.outcome === "verified_success");
      const failureCount = record.failureCount + Number(input.outcome === "method_failure");
      if (!Number.isSafeInteger(successCount) || !Number.isSafeInteger(failureCount))
        return { result: "unavailable" };
      const records = [...current.records];
      records[index] = {
        ...record,
        successCount,
        failureCount,
        // Neutral interruptions are deduplicated but never refresh a method.
        updatedAt:
          input.outcome === "interrupted" || input.outcome === "service_unavailable"
            ? record.updatedAt
            : this.#clock().toISOString(),
        uses: [...record.uses, { taskReference: reference, outcome: input.outcome }],
      };
      return { result: "updated", value: { records } };
    });
  }

  async #mutate<Result extends string>(
    change: (current: ExperienceDocument) => { result: Result; value?: ExperienceDocument },
  ): Promise<Result> {
    for (;;) {
      const before = await this.#documents.read();
      const next = change(before.value);
      if (!next.value) return next.result;
      try {
        await this.#documents.update(before.revision, () => next.value!);
        return next.result;
      } catch (error) {
        if (!(error instanceof DocumentStoreError) || error.code !== "DOCUMENT_CONFLICT")
          throw error;
      }
    }
  }
}
