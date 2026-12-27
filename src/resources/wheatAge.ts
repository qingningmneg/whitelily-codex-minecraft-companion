/** Normalize only the numeric/string ages already supported by trusted block observations. */
export function trustedWheatAge(value: unknown): number | undefined {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value >= 0 && value <= 7 ? value : undefined;
  if (typeof value === "string" && /^[0-7]$/.test(value)) return Number(value);
  return undefined;
}
