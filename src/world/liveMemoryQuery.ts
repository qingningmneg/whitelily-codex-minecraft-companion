import { ScopedMemoryStore, type MemoryContextScope } from "../memory/scopedMemoryStore.js";
import type { MemoryStore } from "../memory/memoryStore.js";

export async function searchLiveMemories(
  memories: MemoryStore | ScopedMemoryStore,
  query: string,
  scope: MemoryContextScope,
  captureWorld?: (worldId: string) => () => boolean,
) {
  if (!(memories instanceof ScopedMemoryStore)) return memories.search(query);
  let guard = () => true;
  try {
    if (scope.worldId !== undefined && captureWorld) guard = captureWorld(scope.worldId);
  } catch {
    guard = () => false;
  }
  const current = () => {
    try {
      return guard();
    } catch {
      return false;
    }
  };
  const effective = current() ? scope : { mode: "global" as const };
  const results = (await memories.search(query, effective)).filter((record) => !record.preference);
  if (!current())
    return scope.mode === "world" ? [] : results.filter((row) => row.scope === "global");
  return results;
}
