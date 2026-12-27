import { get } from "node:https";
import type { HouseSpec } from "./houseDesign.js";

type Style = HouseSpec["style"];
export type HouseReference = { title: string; url: string };
export type HouseInspiration = {
  references: HouseReference[];
  online: boolean;
  ideas: Partial<HouseSpec>;
};
const sections: Record<Style, string> = {
  starter: "starter-houses",
  cottage: "houses",
  chalet: "medieval-houses",
  modern: "modern-houses",
  sakura: "wooden-houses",
};
const base = "https://www.grabcraft.com/minecraft/";
const cache = new Map<string, { expires: number; slugs: string[] }>();
// Public category listings only. No owner text, world data, cookies, credentials,
// redirects, third-party scripts or downloaded schematics enter the planner.
function listing(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = get(
      url,
      {
        agent: false,
        headers: {
          "user-agent": "WhiteLily/1.0 (Minecraft design catalogue)",
          accept: "text/html",
        },
        signal: AbortSignal.timeout(4200),
      },
      (res) => {
        if (res.statusCode !== 200 || !res.headers["content-type"]?.startsWith("text/html")) {
          res.destroy();
          reject(Error("catalogue unavailable"));
          return;
        }
        let size = 0;
        const parts: Buffer[] = [];
        res.on("error", reject);
        res.on("data", (buf: Buffer) => {
          size += buf.length;
          if (size > 1024 * 1024) {
            res.destroy();
            reject(Error("oversize"));
            return;
          }
          parts.push(buf);
        });
        res.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
      },
    );
    req.on("error", reject);
  });
}
export async function findHouseReferences(style: Style, read = listing): Promise<HouseInspiration> {
  const url = base + sections[style];
  let slugs: string[] = [];
  try {
    const hit = read === listing ? cache.get(url) : undefined;
    if (hit && hit.expires > Date.now()) slugs = hit.slugs;
    else {
      const html = await read(url);
      slugs = [
        ...new Set(
          Array.from(
            html.matchAll(/href=["']\/minecraft\/([a-z0-9][a-z0-9-]{2,94})#blueprints["']/gu),
            (m) => m[1]!,
          ).filter((slug) =>
            /house|cottage|cabin|chalet|bungalow|villa|lodge|home|hut|mansion/u.test(slug),
          ),
        ),
      ].slice(0, 100);
      if (slugs.length && read === listing)
        cache.set(url, { slugs, expires: Date.now() + 3600000 });
    }
  } catch {
    /* a catalogue outage must not prevent offline designs */
  }
  const terms: Record<Style, string[]> = {
    starter: ["small", "starter", "survival"],
    cottage: ["cottage", "porch", "wooden"],
    chalet: ["spruce", "medieval", "chalet"],
    modern: ["modern", "quartz", "villa"],
    sakura: ["japan", "asian", "cherry", "wooden"],
  };
  const rank = (slug: string) =>
    terms[style].reduce((score, term, i) => score + (slug.includes(term) ? 5 - i : 0), 0);
  slugs.sort((a, b) => rank(b) - rank(a));
  const first = slugs[0] ?? "";
  const ideas: Partial<HouseSpec> = {};
  if (/balcony|terrace|veranda/u.test(first)) ideas.balcony = true;
  // A porch describes the entrance. It does not imply a planted garden.
  if (/garden|flower/u.test(first)) ideas.garden = true;
  if (/glass|skylight/u.test(first)) ideas.skylight = true;
  if (/fireplace|chimney/u.test(first)) ideas.chimney = true;
  if (style === "cottage" && /spruce|chalet/u.test(first)) ideas.style = "chalet";
  return {
    online: !!first,
    ideas,
    references: slugs.slice(0, 3).map((slug) => ({
      title: slug
        .split("-")
        .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
        .join(" "),
      url: base + slug + "#blueprints",
    })),
  };
}
