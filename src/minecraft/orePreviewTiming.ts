// One value per notch. Keep decimal seconds at the display boundary only.
export const ORE_REVEAL_MIN = 3;
export const ORE_REVEAL_MAX = 50;
export const ORE_REVEAL_DEFAULT = 24;

export function isOreRevealTenths(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= ORE_REVEAL_MIN &&
    value <= ORE_REVEAL_MAX
  );
}
