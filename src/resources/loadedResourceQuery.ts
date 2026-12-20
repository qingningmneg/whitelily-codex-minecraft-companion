import { randomUUID } from "node:crypto";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import type { Vec3 } from "../domain/types.js";
import type { InspectedBlock } from "../minecraft/minecraftPort.js";
import { expandResourceSelector, matchesResourceSelector } from "./resourceCatalog.js";
import {
  resourceCandidateSchema,
  searchResourcesInputSchema,
  type ResourceCandidate,
  type ResourceSearchPage,
  type SearchResourcesInput,
} from "./resourceTypes.js";

export interface LoadedColumn {
  x: number;
  z: number;
  minY: number;
  height: number;
  identity: object;
}
export interface LoadedResourceSource {
  columns(): readonly LoadedColumn[];
  position(): Vec3;
  registryNames(): ReadonlySet<string>;
  isCurrent(): boolean;
  isColumnCurrent(column: LoadedColumn): boolean;
  readBlock(position: Vec3): InspectedBlock | null;
}
interface Query {
  id: string;
  key: string;
  input: SearchResourcesInput;
  columns: readonly LoadedColumn[];
  position: Vec3;
  expires: number;
  epoch: number;
  columnIndex: number;
  offset: number;
  cursor: string | null;
  busy: boolean;
  refs: Set<string>;
}

export class LoadedResourceQuery {
  private readonly queries = new Map<string, Query>();
  private readonly cursors = new Map<string, Query>();
  private readonly candidates = new Map<string, { query: Query; candidate: ResourceCandidate }>();
  private readonly pages = new WeakMap<ResourceSearchPage, Query>();
  private epoch = 0;
  private closed = false;
  private readonly now: () => number;
  private readonly yieldControl: () => Promise<void>;

  constructor(
    private readonly source: LoadedResourceSource,
    options: { now?: () => number; yieldControl?: () => Promise<void> } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.yieldControl = options.yieldControl ?? (() => yieldImmediate());
  }

  invalidate(): void {
    this.epoch++;
    this.queries.clear();
    this.cursors.clear();
    this.candidates.clear();
  }
  invalidateColumn(x: number, z: number): void {
    for (const query of this.queries.values()) {
      if (query.columns.some((column) => column.x === x && column.z === z)) this.release(query);
    }
  }
  close(): void {
    this.closed = true;
    this.invalidate();
  }

  async searchResources(
    rawInput: SearchResourcesInput,
    signal: AbortSignal,
  ): Promise<ResourceSearchPage> {
    if (this.closed) throw new Error("RESOURCE_QUERY_UNAVAILABLE");
    signal.throwIfAborted();
    const input = searchResourcesInputSchema.parse(rawInput);
    const start = this.now();
    this.expire(start);
    const key = JSON.stringify({ ...input, cursor: null });
    let query: Query;
    if (input.cursor !== null) {
      const found = this.cursors.get(input.cursor);
      if (!found || !this.current(found)) return this.stale(found);
      // A station may shrink its last page to the remaining number of candidates.
      // The immutable selector, radius, scope and initial ceiling still bind the cursor.
      if (
        found.key !== key &&
        !(
          input.maxResults === found.input.maxResults - found.refs.size &&
          JSON.stringify({ ...input, maxResults: found.input.maxResults, cursor: null }) ===
            found.key
        )
      )
        throw new Error("RESOURCE_CURSOR_QUERY_MISMATCH");
      if (found.busy) throw new Error("QUERY_BUSY");
      query = found;
      this.cursors.delete(input.cursor);
    } else {
      if (!this.source.isCurrent()) return this.stale();
      if (this.queries.size >= 4) throw new Error("QUERY_CAPACITY");
      expandResourceSelector(input.selector, this.source.registryNames());
      const position = { ...this.source.position() };
      if (![position.x, position.y, position.z].every(Number.isFinite))
        throw new Error("RESOURCE_QUERY_UNAVAILABLE");
      const columns = this.source
        .columns()
        .map((column) => ({ ...column }))
        .filter(
          (column) => input.radius === null || columnDistance(column, position) <= input.radius,
        );
      columns.sort(
        (a, b) =>
          columnDistance(a, position) - columnDistance(b, position) || a.x - b.x || a.z - b.z,
      );
      query = {
        id: randomUUID(),
        key,
        input,
        columns,
        position,
        expires: start + 60000,
        epoch: this.epoch,
        columnIndex: 0,
        offset: 0,
        cursor: null,
        busy: false,
        refs: new Set(),
      };
      this.queries.set(query.id, query);
    }
    query.busy = true;
    const result: ResourceCandidate[] = [];
    let scanned = 0;
    try {
      while (query.columnIndex < query.columns.length) {
        signal.throwIfAborted();
        if (!this.current(query, query.columns[query.columnIndex])) {
          this.release(query);
          return this.stale(query);
        }
        if (scanned >= 65536 || this.now() - start >= 2000 || result.length >= input.maxResults)
          break;
        const column = query.columns[query.columnIndex]!;
        const offset = query.offset++;
        const position = {
          x: column.x * 16 + (Math.floor(offset / 16) % 16),
          y: column.minY + Math.floor(offset / 256),
          z: column.z * 16 + (offset % 16),
        };
        scanned++;
        if (query.offset === column.height * 256) {
          query.columnIndex++;
          query.offset = 0;
        }
        const distance = Math.hypot(
          position.x - query.position.x,
          position.y - query.position.y,
          position.z - query.position.z,
        );
        if (input.radius === null || distance <= input.radius) {
          const block = this.source.readBlock(position);
          if (!block) {
            this.release(query);
            return this.stale(query);
          }
          if (
            matchesResourceSelector(input.selector, {
              blockName: block.name,
              properties: block.properties,
            })
          ) {
            if (this.candidates.size >= 128) throw new Error("QUERY_CAPACITY");
            const candidate = resourceCandidateSchema.parse({
              candidateId: randomUUID(),
              blockName: block.name,
              position,
              properties: { ...block.properties },
              distance,
              exposed: "unknown",
            });
            query.refs.add(candidate.candidateId);
            this.candidates.set(candidate.candidateId, { query, candidate });
            result.push(candidate);
          }
        }
        if (scanned % 4096 === 0) {
          await this.yieldControl();
          signal.throwIfAborted();
        }
      }
      if (!this.current(query)) {
        this.release(query);
        return this.stale(query);
      }
      const complete = query.columnIndex >= query.columns.length;
      query.cursor = complete ? null : randomUUID();
      if (query.cursor) this.cursors.set(query.cursor, query);
      result.sort(
        (a, b) =>
          a.distance - b.distance ||
          a.position.x - b.position.x ||
          a.position.y - b.position.y ||
          a.position.z - b.position.z,
      );
      const page: ResourceSearchPage = {
        status: complete ? "ready" : "partial",
        candidates: structuredClone(result),
        coverage: { loadedColumnsAtStart: query.columns.length, scannedBlocks: scanned, complete },
        nextCursor: query.cursor,
        observedAt: new Date(start).toISOString(),
      };
      this.pages.set(page, query);
      return page;
    } catch (error) {
      this.release(query);
      throw error;
    } finally {
      query.busy = false;
    }
  }

  async inspectCandidate(
    candidateId: string,
    signal: AbortSignal,
  ): Promise<ResourceCandidate | null> {
    return this.readCurrentCandidate(candidateId, signal);
  }
  capturedColumns(page: ResourceSearchPage): readonly string[] {
    this.assertSearchPage(page);
    return this.pages.get(page)!.columns.map(({ x, z }) => [x, z].join(","));
  }
  assertSearchPage(page: ResourceSearchPage): void {
    const query = this.pages.get(page);
    if (!query || !this.current(query)) throw new Error("RESOURCE_REFERENCE_STALE");
  }
  assertCandidatesCurrent(candidateIds: readonly string[], signal: AbortSignal): void {
    for (const id of candidateIds) this.readCurrentCandidate(id, signal);
  }
  private readCurrentCandidate(candidateId: string, signal: AbortSignal): ResourceCandidate | null {
    signal.throwIfAborted();
    const found = this.candidates.get(candidateId);
    if (!found || !this.current(found.query)) throw new Error("RESOURCE_REFERENCE_STALE");
    const block = this.source.readBlock(found.candidate.position);
    if (
      !block ||
      block.name !== found.candidate.blockName ||
      JSON.stringify(block.properties) !== JSON.stringify(found.candidate.properties)
    ) {
      this.release(found.query);
      throw new Error("RESOURCE_REFERENCE_STALE");
    }
    return structuredClone(found.candidate);
  }
  private current(query: Query, activeColumn?: LoadedColumn): boolean {
    return (
      !this.closed &&
      query.epoch === this.epoch &&
      this.queries.get(query.id) === query &&
      this.now() < query.expires &&
      this.source.isCurrent() &&
      (activeColumn
        ? this.source.isColumnCurrent(activeColumn)
        : query.columns.every((column) => this.source.isColumnCurrent(column)))
    );
  }
  private expire(now: number): void {
    for (const query of this.queries.values()) if (now >= query.expires) this.release(query);
  }
  private release(query: Query): void {
    this.queries.delete(query.id);
    if (query.cursor) this.cursors.delete(query.cursor);
    for (const ref of query.refs) this.candidates.delete(ref);
  }
  private stale(query?: Query): ResourceSearchPage {
    return {
      status: "stale",
      candidates: [],
      coverage: {
        loadedColumnsAtStart: query?.columns.length ?? 0,
        scannedBlocks: 0,
        complete: false,
      },
      nextCursor: null,
      observedAt: new Date(this.now()).toISOString(),
    };
  }
}

function columnDistance(column: LoadedColumn, position: Vec3): number {
  const x = Math.max(column.x * 16, Math.min(position.x, column.x * 16 + 15));
  const z = Math.max(column.z * 16, Math.min(position.z, column.z * 16 + 15));
  return Math.hypot(position.x - x, position.z - z);
}
