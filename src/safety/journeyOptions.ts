import { z } from "zod";

const confirmation = z.enum(["ask", "auto"]);
export const journeyOptionsSchema = z.strictObject({
  travel: z.enum(["high", "standard", "low"]),
  cave: z.enum(["fewest", "fastest", "none"]).optional(),
  mining: confirmation,
  logging: confirmation,
});

export type JourneyOptions = z.infer<typeof journeyOptionsSchema>;

export function parseJourneyOptions(value: unknown, expected?: JourneyOptions): JourneyOptions {
  const saved = journeyOptionsSchema.parse(value);
  if (
    expected &&
    (saved.travel !== expected.travel ||
      saved.cave !== expected.cave ||
      saved.mining !== expected.mining ||
      saved.logging !== expected.logging)
  ) {
    throw Error("unexpected journey settings");
  }
  return saved;
}
