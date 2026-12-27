import type { ResourceCandidate, ResourceGroup, ResourceSelector } from "./resourceTypes.js";
import { trustedWheatAge } from "./wheatAge.js";

const groups: Readonly<Record<ResourceGroup, readonly string[]>> = {
  wheat: ["wheat"],
  mature_wheat: ["wheat"],
  iron_ore: ["iron_ore", "deepslate_iron_ore"],
  coal_ore: ["coal_ore", "deepslate_coal_ore"],
};

export function expandResourceSelector(
  selector: ResourceSelector,
  registryNames: ReadonlySet<string>,
): readonly string[] {
  const names = "names" in selector ? selector.names.map(canonicalName) : groups[selector.group];
  if (names.some((name) => !registryNames.has(name))) throw new Error("RESOURCE_QUERY_UNAVAILABLE");
  return [...names];
}

export function matchesResourceSelector(
  selector: ResourceSelector,
  candidate: Pick<ResourceCandidate, "blockName" | "properties">,
): boolean {
  const names = "names" in selector ? selector.names.map(canonicalName) : groups[selector.group];
  return (
    names.includes(candidate.blockName) &&
    (!("group" in selector) ||
      selector.group !== "mature_wheat" ||
      trustedWheatAge(candidate.properties.age) === 7)
  );
}

function canonicalName(name: string): string {
  return name.startsWith("minecraft:") ? name.slice("minecraft:".length) : name;
}
