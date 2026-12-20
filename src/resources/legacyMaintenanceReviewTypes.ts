import { z } from "zod";
import { legacyDecisionKindSchema, maintenanceRecordSchema } from "./maintenanceTypes.js";
import { isoUtcTimestampSchema } from "../storage/schemas.js";

export const legacyReviewTokenSchema = z.string().regex(/^[0-9a-f]{32}$/u);
export const legacyReviewReasonSchema = z.enum([
  "LEGACY_REVIEW_UNAVAILABLE",
  "LEGACY_REVIEW_NOT_IDLE",
  "LEGACY_REVIEW_STALE",
  "LEGACY_REVIEW_EXPIRED",
  "LEGACY_REVIEW_INVALID",
  "LEGACY_REVIEW_CONFLICT",
  "LEGACY_REVIEW_CAPACITY",
  "MAINTENANCE_ACTIVATION_INCOMPLETE",
  "MAINTENANCE_SOURCE_CHANGED",
  "MAINTENANCE_STORAGE_UNAVAILABLE",
]);
export type LegacyReviewReason = z.infer<typeof legacyReviewReasonSchema>;
export class LegacyMaintenanceReviewError extends Error {
  constructor(readonly code: LegacyReviewReason) {
    super(code);
    this.name = "LegacyMaintenanceReviewError";
  }
}
export const legacyMaintenancePreviewInputSchema = z.strictObject({
  cursor: legacyReviewTokenSchema.optional(),
});
export const legacyMaintenanceCancelInputSchema = z.strictObject({
  previewId: legacyReviewTokenSchema,
});
export const legacyMaintenancePreviewRowSchema = z.strictObject({
  rowToken: legacyReviewTokenSchema,
  plot: maintenanceRecordSchema.shape.plot,
  originalStatus: maintenanceRecordSchema.shape.status,
  resolution: z.enum(["unresolved", "associated", "released_by_owner"]),
  canAssociate: z.boolean(),
  canRelease: z.boolean(),
  canReinstate: z.boolean(),
});
export const legacyMaintenancePreviewResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("ready"),
    previewId: legacyReviewTokenSchema,
    expiresAt: isoUtcTimestampSchema,
    rows: z.array(legacyMaintenancePreviewRowSchema).max(16),
    nextCursor: legacyReviewTokenSchema.nullable(),
  }),
  z.strictObject({ status: z.literal("empty") }),
  z.strictObject({ status: z.literal("unavailable"), reason: legacyReviewReasonSchema }),
]);
const commitFields = { previewId: legacyReviewTokenSchema, rowToken: legacyReviewTokenSchema };
export const legacyMaintenanceCommitInputSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    ...commitFields,
    decision: z.literal("associate_current"),
    acknowledgement: z.literal("ownership_is_my_judgment"),
  }),
  z.strictObject({
    ...commitFields,
    decision: z.literal("release_legacy"),
    acknowledgement: z.literal("released_is_not_restored"),
  }),
  z.strictObject({
    ...commitFields,
    decision: z.literal("reinstate_blocking"),
    acknowledgement: z.literal("blocking_will_return"),
  }),
]);
export const legacyMaintenanceCommitResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.enum(["applied", "committed_stale"]),
    decision: legacyDecisionKindSchema,
    remainingUnknown: z.number().int().safe().min(0),
  }),
  z.strictObject({ status: z.literal("rejected"), reason: legacyReviewReasonSchema }),
  z.strictObject({
    status: z.literal("indeterminate"),
    reason: z.enum([
      "MAINTENANCE_STORAGE_UNAVAILABLE",
      "MAINTENANCE_ACTIVATION_INCOMPLETE",
      "MAINTENANCE_SOURCE_CHANGED",
    ]),
  }),
]);
export type LegacyMaintenancePreviewInput = z.infer<typeof legacyMaintenancePreviewInputSchema>;
export type LegacyMaintenancePreviewResult = z.infer<typeof legacyMaintenancePreviewResultSchema>;
export type LegacyMaintenanceCommitInput = z.infer<typeof legacyMaintenanceCommitInputSchema>;
export type LegacyMaintenanceCommitResult = z.infer<typeof legacyMaintenanceCommitResultSchema>;
export type LegacyMaintenanceCancelInput = z.infer<typeof legacyMaintenanceCancelInputSchema>;
export interface LegacyMaintenanceReviewPort {
  preview(input: LegacyMaintenancePreviewInput): Promise<LegacyMaintenancePreviewResult>;
  commit(input: LegacyMaintenanceCommitInput): Promise<LegacyMaintenanceCommitResult>;
  cancel(input: LegacyMaintenanceCancelInput): Promise<void>;
}
export const unavailableLegacyMaintenanceReview: LegacyMaintenanceReviewPort = Object.freeze({
  preview: async () => ({
    status: "unavailable" as const,
    reason: "LEGACY_REVIEW_UNAVAILABLE" as const,
  }),
  commit: async () => ({
    status: "rejected" as const,
    reason: "LEGACY_REVIEW_UNAVAILABLE" as const,
  }),
  cancel: async () => undefined,
});
