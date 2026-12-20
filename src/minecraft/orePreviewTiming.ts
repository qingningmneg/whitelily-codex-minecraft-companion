// One value per notch. Keep decimal seconds at the display boundary only.
export const ORE_REVEAL_MIN = 3;
export const ORE_REVEAL_MAX = 50;
export const ORE_REVEAL_DEFAULT = 24;

export interface OreReviewOptions {
  readonly focus: boolean;
  readonly freeze: boolean;
}

export function isOreReviewOptions(value: unknown): value is OreReviewOptions {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, "focus") &&
    Object.hasOwn(value, "freeze") &&
    "focus" in value &&
    "freeze" in value &&
    typeof value.focus === "boolean" &&
    typeof value.freeze === "boolean"
  );
}

export function isOreRevealTenths(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= ORE_REVEAL_MIN &&
    value <= ORE_REVEAL_MAX
  );
}
