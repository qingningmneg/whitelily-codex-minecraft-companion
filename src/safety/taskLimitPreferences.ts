import { z } from "zod";
import type { TaskLimits } from "./taskBudget.js";

// Shared by the desktop editor and the authoritative child. Keep this module browser-safe.
export const TASK_LIMIT_CAPS: Readonly<TaskLimits> = Object.freeze({
  maxToolCalls: 128,
  maxBlockChanges: 256,
  maxHorizontalTravel: 1_024,
  maxDurationMs: 20 * 60 * 1_000,
  maxDangerousOperations: 8,
});

export const TASK_LIMIT_MINIMUMS: Readonly<TaskLimits> = Object.freeze({
  maxToolCalls: 1,
  maxBlockChanges: 0,
  maxHorizontalTravel: 0,
  maxDurationMs: 1_000,
  maxDangerousOperations: 0,
});

const field = (key: keyof TaskLimits) =>
  z.number().int().min(TASK_LIMIT_MINIMUMS[key]).max(TASK_LIMIT_CAPS[key]);

export const completeTaskLimitsSchema = z
  .object({
    maxToolCalls: field("maxToolCalls"),
    maxBlockChanges: field("maxBlockChanges"),
    maxHorizontalTravel: field("maxHorizontalTravel"),
    maxDurationMs: field("maxDurationMs"),
    maxDangerousOperations: field("maxDangerousOperations"),
  })
  .strict();

export type TaskLimitOverrides = Partial<TaskLimits>;

export const taskLimitOverridesSchema = completeTaskLimitsSchema
  .partial()
  .refine((value) => Object.values(value).every((entry) => entry !== undefined), {
    message: "Omit automatic limits",
  })
  .transform((limits): TaskLimitOverrides => limits as TaskLimitOverrides);

export const taskLimitAdjustmentSchema = z
  .object({
    taskId: z
      .string()
      .max(128)
      .regex(/^task_[a-z0-9_-]+$/u),
    limits: taskLimitOverridesSchema.refine((limits) => Object.keys(limits).length > 0),
  })
  .strict();

export type TaskLimitAdjustment = z.infer<typeof taskLimitAdjustmentSchema>;
