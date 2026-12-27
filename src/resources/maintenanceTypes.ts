import { z } from "zod";

// Shared data contracts only: safe for both the private desktop UI and storage.
const integer = z.number().int().safe();
export const maintenanceRecordSchema = z.strictObject({
  id: z.string().min(1).max(128),
  worldId: z.string().min(1).max(160),
  plot: z.strictObject({ x: integer, y: integer, z: integer }),
  sourceGoalId: z.string().min(1).max(160),
  status: z.enum(["prepared", "needs_inspection", "needs_replant", "restored", "blocked"]),
  revision: integer.min(1),
  updatedAt: z.string().datetime(),
});
export type MaintenanceRecord = z.infer<typeof maintenanceRecordSchema>;
export const maintenanceRecordsSchema = z
  .array(maintenanceRecordSchema)
  .superRefine((records, context) => {
    const plots = new Set<string>();
    const ids = new Set<string>();
    const worlds = new Map<string, number>();
    for (const record of records) {
      const key = JSON.stringify([record.worldId, record.plot.x, record.plot.y, record.plot.z]);
      const count = (worlds.get(record.worldId) ?? 0) + 1;
      if (plots.has(key) || ids.has(record.id) || count > 256)
        context.addIssue({
          code: "custom",
          message: "maintenance records must be unique and bounded per world",
        });
      plots.add(key);
      ids.add(record.id);
      worlds.set(record.worldId, count);
    }
  });
export const legacyDecisionKindSchema = z.enum([
  "associate_current",
  "release_legacy",
  "reinstate_blocking",
]);
