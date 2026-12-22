import { z } from "zod";

// Display only. Local block coordinates describe the model. The site note
// is plain text and never supplies coordinates or commands to game tools.
const plainText = (length: number) =>
  z
    .string()
    .max(length)
    .regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u);
const reference = z
  .object({
    title: plainText(160).min(1),
    url: plainText(1024).refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    }),
  })
  .strict();
const cell = z
  .object({
    x: z.number().int().min(0).max(24),
    y: z.number().int().min(0).max(19),
    z: z.number().int().min(0).max(24),
    block: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u),
  })
  .strict();
const schema = z
  .object({
    version: z.literal(1),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    title: plainText(128).min(1),
    status: z.enum(["preview", "building", "paused", "completed"]),
    note: plainText(1024),
    siteReady: z.boolean().optional(),
    expiresAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    width: z.number().int().min(7).max(25),
    depth: z.number().int().min(7).max(25),
    height: z.number().int().min(6).max(20),
    blocks: z
      .array(cell)
      .min(1)
      .max(25 * 25 * 20),
    built: z.number().int().nonnegative(),
    references: z.array(reference).max(16),
  })
  .strict()
  .refine(({ width, height, depth, blocks, built }) => {
    if (built > blocks.length || blocks.length > width * depth * height) return false;
    const occupied = new Set<number>();
    const materials = new Set<string>();
    for (const { x, y, z, block } of blocks) {
      if (x >= width || y >= height || z >= depth) return false;
      const index = x + width * (z + depth * y);
      if (occupied.has(index)) return false;
      occupied.add(index);
      materials.add(block);
    }
    return materials.size <= 64;
  });

export type HousePreview = z.infer<typeof schema>;
export type HouseBlock = z.infer<typeof cell>;

export function parseHousePreview(input: unknown): HousePreview | null {
  if (input === null) return null;
  // Bound the work before zod allocates per-entry validation errors.
  const candidate = input as Partial<HousePreview>;
  if (
    !Array.isArray(candidate?.blocks) ||
    candidate.blocks.length > 12500 ||
    !Array.isArray(candidate.references) ||
    candidate.references.length > 16
  ) {
    throw new Error("invalid house preview");
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Error("invalid house preview");
  return parsed.data;
}
