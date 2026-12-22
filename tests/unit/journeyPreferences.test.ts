import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { JourneyPreferences } from "../../src/storage/journeyPreferences.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "wl-journey-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("starts with both confirmations on and preserves all independent combinations across restarts", async () => {
  const store = new JourneyPreferences(root);
  expect(await store.read()).toEqual({ travel: "standard", mining: "ask", logging: "ask" });
  for (const travel of ["high", "standard", "low"] as const) {
    for (const mining of ["ask", "auto"] as const) {
      for (const logging of ["ask", "auto"] as const) {
        const value = { travel, mining, logging };
        expect(await store.save(value)).toEqual(value);
        expect(await new JourneyPreferences(root).read()).toEqual(value);
      }
    }
  }
});

it("rejects partial, ambiguous or unknown settings without changing owner consent", async () => {
  const store = new JourneyPreferences(root);
  const safe = { travel: "high", mining: "ask", logging: "ask" } as const;
  await store.save(safe);
  for (const invalid of [
    null,
    [],
    { travel: "low" },
    { ...safe, mining: true },
    { ...safe, logging: "yes" },
    { ...safe, travel: "auto" },
    { ...safe, cave: "bridge" },
    { ...safe, override: true },
  ]) {
    await expect(store.save(invalid as never)).rejects.toThrow();
  }
  expect(await store.read()).toEqual(safe);
});

it("remembers each cave preference across restarts", async () => {
  const store = new JourneyPreferences(root);
  const initial = await store.read();
  for (const cave of ["fastest", "none", "fewest"] as const) {
    const next = { ...initial, cave };
    await store.save(next);
    expect(await new JourneyPreferences(root).read()).toEqual(next);
  }
});

it("does not restore an older automatic approval from backup on damage", async () => {
  const store = new JourneyPreferences(root);
  await store.save({ travel: "low", mining: "auto", logging: "auto" });
  await store.save({ travel: "high", mining: "ask", logging: "ask" });
  await writeFile(join(root, "journey-preferences.json"), "{");
  await expect(new JourneyPreferences(root).read()).rejects.toThrow();
});
