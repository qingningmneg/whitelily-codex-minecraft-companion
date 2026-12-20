import { z } from "zod";

export const autoConnectPreferenceValueSchema = z
  .object({
    enabled: z.boolean(),
    safetyPreset: z.enum(["conservative", "standard"]),
  })
  .strict();

export const autoConnectPreferenceSchema = autoConnectPreferenceValueSchema
  .extend({
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    requiresSafetyReview: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (value) =>
      !value.requiresSafetyReview || (!value.enabled && value.safetyPreset === "conservative"),
    {
      message: "safety review cannot authorize automatic connection",
    },
  );

export const autoConnectPreferenceInputSchema = autoConnectPreferenceValueSchema
  .extend({
    expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();

export type AutoConnectPreference = z.infer<typeof autoConnectPreferenceSchema>;
export type AutoConnectPreferenceInput = z.infer<typeof autoConnectPreferenceInputSchema>;
