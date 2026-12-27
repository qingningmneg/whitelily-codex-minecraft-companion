import { z } from "zod";

// Main inventory and hotbar only. Java 1.21 allows up to 99 items in a custom stack.
const slots = 36;
const maxStack = 99;
const nameSchema = z
  .string()
  .max(64)
  .regex(/^(?!minecraft:)[a-z0-9_]+(?::[a-z0-9_]+)?$/u);
export const backpackSchema = z
  .array(
    z.strictObject({
      name: nameSchema,
      count: z
        .number()
        .int()
        .positive()
        .max(slots * maxStack),
    }),
  )
  .max(slots)
  .refine((items) => new Set(items.map(({ name }) => name)).size === items.length)
  .readonly();
export type Backpack = z.infer<typeof backpackSchema>;

/** Omit an unavailable or inconsistent read. Only a known empty backpack returns []. */
export function summarizeBackpack(stacks: Backpack | undefined): Backpack | undefined {
  if (!Array.isArray(stacks) || stacks.length > slots) return undefined;
  const totals = new Map<string, number>();
  for (const { name, count } of stacks) {
    if (!Number.isInteger(count) || count < 1 || count > maxStack) return undefined;
    const id = name.replace(/^minecraft:/u, "");
    if (!nameSchema.safeParse(id).success) return undefined;
    totals.set(id, (totals.get(id) ?? 0) + count);
  }
  return Array.from(totals, ([name, count]) => ({ name, count }));
}
