import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { matchesResourceSelector } from "../resources/resourceCatalog.js";
import {
  resourceCandidateSchema,
  resourceGroupSchema,
  resourceSearchPageSchema,
  searchResourcesInputSchema,
  type ResourceGroup,
  type ResourceReadPort,
  type ResourceSearchPage,
} from "../resources/resourceTypes.js";

const requestSchema = z.strictObject({
  group: resourceGroupSchema,
  radius: searchResourcesInputSchema.shape.radius.unwrap(),
});
export type LocalResourceSearch = Readonly<z.infer<typeof requestSchema>>;

const names: Record<ResourceGroup, string> = {
  wheat: "小麦",
  mature_wheat: "成熟小麦",
  iron_ore: "铁矿石",
  coal_ore: "煤矿石",
};
const aliases = new Map<string, ResourceGroup>([
  ["小麦", "wheat"],
  ["麦子", "wheat"],
  ["成熟小麦", "mature_wheat"],
  ["成熟的小麦", "mature_wheat"],
  ["铁矿石", "iron_ore"],
  ["铁矿", "iron_ore"],
  ["煤矿石", "coal_ore"],
  ["煤矿", "coal_ore"],
  ...resourceGroupSchema.options.map((group) => [group, group] as const),
]);
const readOnlyClause =
  /^(?:找到一(?:株|处|个|块)就停|只(?:说|回答)是否找到|(?:不要|别|不|无需)(?:报(?:告)?坐标|移动(?:或采收)?|采收|采集|挖掘))$/u;
const question =
  /^(?:白百合|WhiteLily)?(?:请[你问]?|麻烦你?)?(?:帮我)?(?:用(?:物资|资源)搜索)?(?:查(?:看)?(?:一下|下)?|搜(?:索)?(?:一下|下)?|看看)?(已加载的?区块[里内中]?)?(附近|周围|周边|这里|这边|方圆)?(?:([1-9]\d{0,3})格(?:范围内|以内|内)?)?(?:有没有(.+?)(?:呢|啊)?|有(.+?)吗)$/iu;

/** Match the whole owner utterance. A suffix outside the read-only grammar
 * belongs to the regular intent router, even if the first clause is a query. */
export function parseLocalResourceSearch(text: string): LocalResourceSearch | null {
  if (text.length > 180 || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(text)) return null;
  const line = text.trim();
  const command = /^!find +([a-z_一-龥]+)(?: +([1-9]\d{0,3}))?$/iu.exec(line);
  let resource = command?.[1];
  let radius = command?.[2];
  if (!command) {
    if (/\d[ \u3000]+\d/u.test(line)) return null;
    const [first, ...rest] = line
      .replace(/[ \u3000]/gu, "")
      .replace(/^(白百合|WhiteLily)[，,]/iu, "$1")
      .replace(/[。？?!！.]+$/u, "")
      .split(/[，,。？?！!；;、]+/u);
    if (!first || !rest.every((part) => readOnlyClause.test(part))) return null;
    const match = question.exec(first);
    if (!match || !(match[1] || match[2] || match[3])) return null;
    resource = match[4] ?? match[5];
    radius = match[3];
  }
  const group = resource && aliases.get(resource.toLowerCase());
  const parsed = requestSchema.safeParse({ group, radius: Number(radius ?? 32) });
  return parsed.success ? parsed.data : null;
}

const maxPages = 8;
const maxTimeMs = 5000;

export async function searchLoadedResource(
  request: LocalResourceSearch,
  reader: ResourceReadPort,
  signal: AbortSignal,
  onPage: (page: ResourceSearchPage) => void,
): Promise<string> {
  signal.throwIfAborted();
  const parsed = requestSchema.safeParse(request);
  if (!parsed.success) return "这次查询的范围或资源不明确。";
  const { group, radius } = parsed.data;
  const selector = { group };
  const label = names[group];
  const incomplete = "还没查完，暂时不能确定有没有" + label + "。";
  const unavailable = "现在还不能确定附近有没有" + label + "。";
  const deadline = performance.now() + maxTimeMs;
  const timeout = new AbortController();
  const combined = AbortSignal.any([signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(), maxTimeMs);
  const check = () => {
    if (performance.now() >= deadline) timeout.abort();
    combined.throwIfAborted();
  };
  async function scan() {
    reader.bindTurn("local-search-" + randomUUID());
    let cursor: string | null = null;
    const cursors = new Set<string>();
    const pages: ResourceSearchPage[] = [];
    let observedAt = Date.now();
    for (let index = 0; index < maxPages; index++) {
      check();
      const raw = await reader.searchResources(
        { scope: "loaded", selector, radius, maxResults: 1, cursor },
        combined,
      );
      check();
      const page = resourceSearchPageSchema.parse(raw);
      const at = Date.parse(page.observedAt);
      const columns = page.coverage.loadedColumnsAtStart;
      if (
        (page.status !== "ready" && page.status !== "partial") ||
        !columns ||
        !page.coverage.scannedBlocks ||
        (pages.length && columns !== pages[0]!.coverage.loadedColumnsAtStart) ||
        at < observedAt ||
        at > Date.now() ||
        page.candidates.length > 1 ||
        (page.nextCursor !== null && cursors.has(page.nextCursor))
      )
        return unavailable;
      reader.assertSearchPage(raw);
      const candidate = page.candidates[0];
      if (candidate) {
        if (candidate.distance > radius || !matchesResourceSelector(selector, candidate))
          return unavailable;
        const fresh = resourceCandidateSchema.parse(
          await reader.inspectCandidate(candidate.candidateId, combined),
        );
        check();
        if (!isDeepStrictEqual(candidate, fresh)) return unavailable;
        reader.assertSearchPage(raw);
      }
      check();
      onPage(raw);
      check();
      if (candidate) return "找到" + label + "了。";
      if (page.status === "ready") {
        // A complete negative depends on the entire cursor chain remaining live.
        for (const previous of pages) reader.assertSearchPage(previous);
        check();
        return "附近已加载的区块里没找到" + label + "。";
      }
      if (page.nextCursor === null) return unavailable;
      pages.push(raw);
      observedAt = at;
      cursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
    return incomplete;
  }

  // Bound even a reader that fails to settle on abort. The delayed continuation
  // checks the same signal before exposing any facts or starting the next page.
  let stop!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(combined.reason);
    combined.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([scan(), cancelled]);
  } catch {
    signal.throwIfAborted();
    return timeout.signal.aborted ? incomplete : unavailable;
  } finally {
    clearTimeout(timer);
    combined.removeEventListener("abort", stop);
  }
}
