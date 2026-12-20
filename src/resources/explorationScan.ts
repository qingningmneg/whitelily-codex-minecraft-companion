import { isDeepStrictEqual } from "node:util";
import { matchesResourceSelector } from "./resourceCatalog.js";
import {
  resourceSearchPageSchema,
  type ResourceSelector,
  type ResourceCandidate,
  type ResourceReadPort,
  type ResourceSearchPage,
} from "./resourceTypes.js";
export const SCAN_RADIUS = 7;
export interface Scan {
  state: "found" | "partial" | "empty_loaded" | "unknown";
  complete: boolean;
  columns: readonly string[];
  candidates: readonly ResourceCandidate[];
}
const unknown: Scan = { state: "unknown", complete: false, columns: [], candidates: [] };

/** Runs on the calling station's existing turn. Never rebind or close a borrowed reader. */
export async function scanHere(
  reader: ResourceReadPort,
  selector: ResourceSelector,
  signal: AbortSignal,
  admit: () => boolean,
  publish: (page: ResourceSearchPage) => void,
  isRevisit?: (candidate: ResourceCandidate) => boolean,
): Promise<Scan> {
  signal.throwIfAborted();
  if (!reader.capturedColumns) return unknown;
  const timeout = new AbortController();
  const deadline = performance.now() + 5000;
  const timer = setTimeout(() => timeout.abort(), 5000);
  const active = AbortSignal.any([signal, timeout.signal]);
  const check = () => {
    if (performance.now() >= deadline) timeout.abort();
    active.throwIfAborted();
  };
  const candidates: ResourceCandidate[] = [];
  const pages: ResourceSearchPage[] = [];
  const seen = new Set<string>();
  const ids = new Set<string>();
  let columns: readonly string[] = [];
  let cursor: string | null = null;
  let at = Date.now();
  function result(complete: boolean): Scan {
    for (const page of pages) reader.assertSearchPage(page);
    check();
    return {
      state: candidates.length ? "found" : complete ? "empty_loaded" : "partial",
      complete,
      columns,
      candidates,
    };
  }
  async function scan(): Promise<Scan> {
    for (let i = 0; i < 8; i++) {
      check();
      if (!admit()) break;
      check();
      const maxResults = 8 - candidates.length;
      const raw: ResourceSearchPage = await reader.searchResources(
        { selector, scope: "loaded", radius: SCAN_RADIUS, maxResults, cursor },
        active,
      );
      check();
      const page = resourceSearchPageSchema.parse(raw);
      const now = Date.parse(page.observedAt);
      if (
        (page.status !== "ready" && page.status !== "partial") ||
        now < at ||
        now > Date.now() ||
        !page.coverage.scannedBlocks ||
        page.candidates.length > maxResults ||
        page.candidates.length > page.coverage.scannedBlocks ||
        (page.nextCursor !== null && seen.has(page.nextCursor))
      )
        return unknown;
      at = now;
      reader.assertSearchPage(raw);
      const keys = reader.capturedColumns!(raw);
      if (
        !keys.length ||
        keys.length !== page.coverage.loadedColumnsAtStart ||
        new Set(keys).size !== keys.length ||
        keys.some((key) => !/^(-?\d+),(-?\d+)$/.test(key)) ||
        (i > 0 && !isDeepStrictEqual(keys, columns))
      )
        return unknown;
      columns = [...keys];
      for (const candidate of page.candidates) {
        const p = candidate.position;
        if (
          ids.has(candidate.candidateId) ||
          candidate.distance > SCAN_RADIUS ||
          !matchesResourceSelector(selector, candidate) ||
          !columns.includes([Math.floor(p.x / 16), Math.floor(p.z / 16)].join(","))
        )
          return unknown;
        ids.add(candidate.candidateId);
        const fresh = await reader.inspectCandidate(candidate.candidateId, active);
        check();
        if (!isDeepStrictEqual(candidate, fresh)) return unknown;
      }
      reader.assertSearchPage(raw);
      check();
      publish(raw);
      check();
      pages.push(raw);
      candidates.push(...page.candidates);
      if (page.status === "ready" || candidates.length === 8)
        return result(page.status === "ready");
      cursor = page.nextCursor;
      if (cursor === null) return unknown;
      seen.add(cursor);
      // An exact re-sighting can finish a lookup, never certify the rest of the station.
      // Each candidate above was re-read using the current turn's live reference.
      if (isRevisit && page.candidates.some(isRevisit)) return result(false);
    }
    return result(false);
  }
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(active.reason);
    active.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([scan(), stopped]);
  } catch {
    signal.throwIfAborted();
    return timeout.signal.aborted
      ? { state: "partial", complete: false, columns: [], candidates: [] }
      : unknown;
  } finally {
    clearTimeout(timer);
    active.removeEventListener("abort", cancel);
  }
}
