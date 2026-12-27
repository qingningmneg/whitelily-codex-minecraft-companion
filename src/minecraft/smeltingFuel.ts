export const SMELTING_FUEL_OUTPUT_CAPACITY: Readonly<Record<string, number>> = Object.freeze({
  coal: 8,
  charcoal: 8,
  oak_planks: 1.5,
  spruce_planks: 1.5,
  birch_planks: 1.5,
  jungle_planks: 1.5,
  acacia_planks: 1.5,
  dark_oak_planks: 1.5,
  mangrove_planks: 1.5,
  cherry_planks: 1.5,
  pale_oak_planks: 1.5,
  bamboo_planks: 1.5,
});

export const SUPPORTED_SMELTING_FUEL_NAMES = Object.freeze(
  Object.keys(SMELTING_FUEL_OUTPUT_CAPACITY),
);

function canonicalIdentifier(value: string): string {
  return value.replace(/^minecraft:/, "");
}

export function smeltingFuelOutputCapacity(itemName: string): number | undefined {
  return SMELTING_FUEL_OUTPUT_CAPACITY[canonicalIdentifier(itemName)];
}

export function supportedSmeltingFuelInInventory(
  inventorySummary: readonly { readonly name: string; readonly count: number }[],
): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of inventorySummary) {
    const name = canonicalIdentifier(item.name);
    if (smeltingFuelOutputCapacity(name) === undefined) continue;
    if (!Number.isSafeInteger(item.count) || item.count < 1) continue;
    counts.set(name, Math.min(64, (counts.get(name) ?? 0) + item.count));
  }
  return SUPPORTED_SMELTING_FUEL_NAMES.flatMap((name) => {
    const count = counts.get(name);
    return count === undefined ? [] : [{ name, count }];
  });
}
