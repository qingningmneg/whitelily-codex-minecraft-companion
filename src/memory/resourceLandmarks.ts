import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Vec3 } from "../domain/types.js";
import type { InspectedBlock } from "../minecraft/minecraftPort.js";
import { matchesResourceSelector } from "../resources/resourceCatalog.js";
import {
  resourceIdentifierSchema,
  resourceSearchPageSchema,
  resourceSelectorSchema,
  type ResourceSearchPage,
  type ResourceSelector,
} from "../resources/resourceTypes.js";
import { trustedWheatAge } from "../resources/wheatAge.js";
import {
  AtomicJsonFile,
  AtomicJsonFileError,
  nodeAtomicJsonFileIo,
  type AtomicJsonFileIo,
} from "../storage/atomicJsonFile.js";
import { isSaveResourceScope } from "../world/saveIdentity.js";

/** Captured by the runtime from the live save, actor and dimension, never from tool input. */
export interface ResourceLandmarkScope {
  readonly worldId: string;
  isCurrent(): boolean;
}
export interface ResourceLandmarkHint {
  readonly blockName: string;
  readonly position: Vec3;
  readonly observedAt: string;
  readonly distance: number;
  readonly requiresReobservation: true;
}
export interface ResourceLandmarkQuery {
  readonly selector?: ResourceSelector;
  readonly radius?: number;
  readonly limit?: number;
}

const day = 86_400_000;
const pageLifetime = 60_000;
const capacity = 512;
const crops = new Set([
  "wheat",
  "carrots",
  "potatoes",
  "beetroots",
  "melon",
  "pumpkin",
  "sugar_cane",
  "sweet_berry_bush",
  "cocoa",
  "bamboo",
  "cactus",
  "nether_wart",
  "kelp",
]);
const useful = new Set([
  ...crops,
  "ancient_debris",
  "nether_gold_ore",
  "nether_quartz_ore",
  "amethyst_cluster",
  "hay_block",
  "farmland",
  "bee_nest",
  "beehive",
  "water",
  "clay",
  "obsidian",
  "crafting_table",
  "furnace",
  "blast_furnace",
  "smoker",
  "anvil",
  "grindstone",
  "stonecutter",
  "smithing_table",
  "enchanting_table",
  "brewing_stand",
  "campfire",
  "crimson_stem",
  "warped_stem",
]);
function valuable(name: string): boolean {
  return (
    useful.has(name) ||
    /^(?:deepslate_)?(?:coal|iron|copper|gold|redstone|lapis|diamond|emerald)_ore$/u.test(name) ||
    /^(?:oak|spruce|birch|jungle|acacia|dark_oak|cherry|mangrove|pale_oak)_log$/u.test(name)
  );
}
const horizontal = z.number().min(-30_000_000).max(30_000_000);
const vertical = z.number().min(-2048).max(2048);
const position = z.strictObject({ x: horizontal.int(), y: vertical.int(), z: horizontal.int() });
const originSchema = z.object({ x: horizontal, y: vertical, z: horizontal });
const querySchema = z.strictObject({
  selector: resourceSelectorSchema.optional(),
  radius: z.number().min(0).max(4096).default(1024),
  limit: z.number().int().min(1).max(16).default(6),
});
const digest = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const timestamp = z.number().int().safe().nonnegative();
const recordSchema = z.strictObject({
  scope: digest,
  blockName: resourceIdentifierSchema.refine(valuable),
  position,
  at: timestamp,
  mature: z.boolean(),
});
const cacheSchema = z.strictObject({
  version: z.literal(1),
  records: z.array(recordSchema).max(capacity),
  // Short-lived hashes prevent a slower search from reinstating a deleted point.
  removed: z.array(z.strictObject({ key: digest, at: timestamp })).max(capacity),
});
type Cache = z.infer<typeof cacheSchema>;
type Landmark = z.infer<typeof recordSchema>;
const hash = (key: string) => createHash("sha256").update(key).digest("base64url");
const canonical = (name: string) => name.replace(/^minecraft:/u, "");
const cell = (point: Vec3) => [point.x, point.y, point.z].join(",");
const fresh = (record: Landmark, now: number) =>
  record.at <= now && now - record.at < (crops.has(record.blockName) ? day : 7 * day);

// Preserve admission order across tool calls and runtime replacements using this cache.
const pending = new Map<string, Promise<unknown>>();

export class ResourceLandmarkStore {
  private readonly key: string;
  private readonly now: () => number;
  constructor(
    private readonly path: string,
    private readonly options: { now?: () => number; fileIo?: AtomicJsonFileIo } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.key = process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  }

  /** Only call after the reader has validated the exact page and all its candidate references. */
  async observe(scope: ResourceLandmarkScope, page: ResourceSearchPage): Promise<boolean> {
    try {
      const result = resourceSearchPageSchema.parse(page);
      if (result.status !== "ready" && result.status !== "partial") return false;
      const at = timestamp.parse(Date.parse(result.observedAt));
      const now = this.now();
      if (at > now || now - at >= pageLifetime) return false;
      if (!result.candidates.length)
        return isSaveResourceScope(scope.worldId) && scope.isCurrent() === true;
      if (
        !result.coverage.loadedColumnsAtStart ||
        result.coverage.scannedBlocks < result.candidates.length
      )
        return false;
      const points = result.candidates.map((candidate) => {
        const blockName = canonical(candidate.blockName);
        return {
          position: position.parse(candidate.position),
          blockName,
          at,
          mature: blockName === "wheat" && trustedWheatAge(candidate.properties.age) === 7,
        };
      });
      return this.edit(scope, (records, removed, key) => {
        for (const point of points) {
          const id = cell(point.position);
          if ((removed.get(key) ?? -1) >= at || (removed.get(hash(key + id)) ?? -1) >= at) continue;
          const previous = records.get(id);
          if (previous && previous.at > at) continue;
          if (valuable(point.blockName)) records.set(id, { ...point, scope: key });
          else if (previous) {
            records.delete(id);
            removed.set(hash(key + id), at);
          }
        }
      });
    } catch {
      return false;
    }
  }

  /** Historical search suggestions only. Does not refresh ages, issue references or touch Minecraft. */
  async nearby(
    scope: ResourceLandmarkScope,
    origin: Vec3,
    options: ResourceLandmarkQuery = {},
  ): Promise<readonly ResourceLandmarkHint[]> {
    try {
      const from = originSchema.parse(origin);
      const { selector, radius, limit } = querySchema.parse(options);
      return this.access<readonly ResourceLandmarkHint[]>(scope, [], async (cache, key, now) => {
        const sorted = cache.records
          .filter(
            (row) =>
              row.scope === key &&
              fresh(row, now) &&
              (!selector ||
                matchesResourceSelector(selector, {
                  blockName: row.blockName,
                  properties: row.mature ? { age: 7 } : {},
                })),
          )
          .map(({ position, blockName, at }) => ({
            blockName,
            position: { ...position },
            observedAt: new Date(at).toISOString(),
            distance: Math.hypot(position.x - from.x, position.y - from.y, position.z - from.z),
            requiresReobservation: true as const,
          }))
          .filter((hint) => hint.distance <= radius)
          .sort((a, b) => a.distance - b.distance || b.observedAt.localeCompare(a.observedAt));
        if (sorted.length <= limit) return sorted;
        // A single nearby patch should not crowd out other useful resources.
        const seen = new Set<string>();
        const selected = new Set<ResourceLandmarkHint>();
        for (const hint of sorted) {
          if (seen.has(hint.blockName)) continue;
          selected.add(hint);
          seen.add(hint.blockName);
          if (selected.size === limit) break;
        }
        for (const hint of sorted) {
          if (selected.size === limit) break;
          selected.add(hint);
        }
        return sorted.filter((hint) => selected.has(hint));
      });
    } catch {
      return [];
    }
  }

  /** A missing/unloaded block is unknown. Only a positive differing observation removes a point. */
  async reobserve(
    scope: ResourceLandmarkScope,
    block: Pick<InspectedBlock, "name" | "position"> & Partial<Pick<InspectedBlock, "properties">>,
    observedAt?: number,
  ): Promise<boolean> {
    try {
      return this.reobserveMany(
        scope,
        [{ ...block, properties: block.properties ?? {} }],
        observedAt ?? this.now(),
      );
    } catch {
      return false;
    }
  }

  /** Validate and snapshot the entire query before starting a single cache transaction. */
  async reobserveMany(
    scope: ResourceLandmarkScope,
    blocks: readonly InspectedBlock[],
    observedAt: number,
  ): Promise<boolean> {
    try {
      const checks = blocks.map((block) => {
        const name = canonical(resourceIdentifierSchema.parse(block.name));
        const age = trustedWheatAge(block.properties?.age);
        return {
          point: block.position,
          changed: (row: Landmark) =>
            row.blockName !== name || (row.mature && age !== undefined && age !== 7),
        };
      });
      return this.remove(scope, checks, observedAt);
    } catch {
      return false;
    }
  }

  async invalidate(
    scope: ResourceLandmarkScope,
    point: Vec3,
    observedAt?: number,
  ): Promise<boolean> {
    return this.remove(scope, [{ point }], observedAt);
  }

  private async remove(
    scope: ResourceLandmarkScope,
    checks: readonly { point: Vec3; changed?: (row: Landmark) => boolean }[],
    observedAt?: number,
  ): Promise<boolean> {
    try {
      const now = this.now();
      const at = timestamp.parse(observedAt ?? now);
      if (at > now) return false;
      if (!checks.length) return isSaveResourceScope(scope.worldId) && scope.isCurrent() === true;
      const targets = checks.map(({ point, changed }) => ({
        id: cell(position.parse(point)),
        changed,
      }));
      return this.edit(scope, (records, removed, key) => {
        for (const { id, changed } of targets) {
          const old = records.get(id);
          if ((old && old.at > at) || (changed && (!old || !changed(old)))) continue;
          const pointKey = hash(key + id);
          if ((removed.get(pointKey) ?? -1) >= at) continue;
          records.delete(id);
          removed.set(pointKey, at);
        }
      });
    } catch {
      return false;
    }
  }

  async clear(scope: ResourceLandmarkScope): Promise<boolean> {
    return this.edit(scope, (records, removed, key, now) => {
      records.clear();
      removed.set(key, now);
    });
  }

  private async edit(
    scope: ResourceLandmarkScope,
    change: (
      records: Map<string, Landmark>,
      removed: Map<string, number>,
      key: string,
      now: number,
    ) => void,
  ): Promise<boolean> {
    return this.access(scope, false, async (cache, key, now, file) => {
      const current = cache.records.filter((record) => fresh(record, now));
      const records = new Map(
        current.filter((row) => row.scope === key).map((row) => [cell(row.position), row]),
      );
      const removed = new Map(
        cache.removed
          .filter((entry) => entry.at <= now && now - entry.at < pageLifetime)
          .map((entry) => [entry.key, entry.at]),
      );
      change(records, removed, key, now);

      // Keep a common vein, crop field or lake from evicting the whole map.
      const counts = new Map<string, number>();
      const retained = [...records.values()]
        .sort((a, b) => b.at - a.at)
        .filter(({ blockName }) => {
          const count = (counts.get(blockName) ?? 0) + 1;
          counts.set(blockName, count);
          return count <= 32;
        })
        .slice(0, 128);
      const next: Cache = {
        version: 1,
        records: [...retained, ...current.filter((row) => row.scope !== key)]
          .sort((a, b) => b.at - a.at)
          .slice(0, capacity),
        removed: [...removed]
          .map(([key, at]) => ({ key, at }))
          .sort((a, b) => b.at - a.at)
          .slice(0, capacity),
      };
      if (!isDeepStrictEqual(next, cache)) await file.replaceCache(next);
      return true;
    });
  }

  private async access<T>(
    scope: ResourceLandmarkScope,
    fallback: T,
    operation: (cache: Cache, key: string, now: number, file: AtomicJsonFile<Cache>) => Promise<T>,
  ): Promise<T> {
    try {
      const worldId = scope.worldId;
      if (!isSaveResourceScope(worldId)) return fallback;
      const current = () => scope.worldId === worldId && scope.isCurrent() === true;
      if (!current()) return fallback;
      const io = this.options.fileIo ?? nodeAtomicJsonFileIo;
      const file = new AtomicJsonFile<Cache>({
        path: this.path,
        rootDirectory: dirname(this.path),
        maxBytes: 256 * 1024,
        recoverFromBackup: false,
        validate: (raw) => cacheSchema.parse(raw),
        io: {
          ...io,
          rename: async (from, to) => {
            if (!current()) throw new Error("RESOURCE_REFERENCE_STALE");
            await io.rename(from, to);
          },
        },
      });
      const prior = pending.get(this.key) ?? Promise.resolve();
      const run = prior
        .catch(() => undefined)
        .then(async () => {
          if (!current()) return fallback;
          // A torn cache is replaceable by a new observation. Never rewrite it during
          // a query or treat an unknown schema or access failure as an empty cache.
          const stored = await file.read().catch((error: unknown) => {
            if (
              error instanceof AtomicJsonFileError &&
              error.code === "ATOMIC_JSON_INVALID" &&
              error.cause instanceof SyntaxError
            )
              return undefined;
            throw error;
          });
          const cache = stored ?? { version: 1 as const, records: [], removed: [] };
          if (!current()) return fallback;
          const result = await operation(cache, hash(worldId), timestamp.parse(this.now()), file);
          return current() ? result : fallback;
        });
      pending.set(this.key, run);
      try {
        return await run;
      } finally {
        if (pending.get(this.key) === run) pending.delete(this.key);
      }
    } catch {
      return fallback;
    }
  }
}
