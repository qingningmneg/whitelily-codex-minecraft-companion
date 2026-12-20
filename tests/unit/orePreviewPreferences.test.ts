import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it, expect } from "vitest";
import { OrePreviewPreferences } from "../../src/storage/orePreviewPreferences.js";
import { isOreRevealTenths } from "../../src/minecraft/orePreviewTiming.js";

const dirs: string[] = [];
async function root() {
  const dir = await mkdtemp(join(tmpdir(), "wl-ore-preview-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

it("persists each of the 48 slider positions as exact integer tenths across restarts", async () => {
  const dir = await root();
  const store = new OrePreviewPreferences(dir);
  expect(await store.read()).toBe(24);
  for (let t = 3; t <= 50; t++) {
    expect(await store.save(t)).toBe(t);
    expect(await new OrePreviewPreferences(dir).read()).toBe(t);
  }
  expect(await new OrePreviewPreferences(await root()).read()).toBe(24);
}, 30_000);
it("rejects out-of-range, fractional or coerced values without overwriting a good preference", async () => {
  const store = new OrePreviewPreferences(await root());
  await store.save(17);
  for (const v of [2, 51, -1, 4.8, Infinity, NaN, "8", null, true, {}, undefined]) {
    expect(isOreRevealTenths(v)).toBe(false);
    await expect(store.save(v as number)).rejects.toThrow();
  }
  expect(await store.read()).toBe(17);
});
it("reports a damaged document to settings instead of silently overwriting it", async () => {
  const dir = await root();
  await writeFile(join(dir, "ore-preview-preferences.json"), "{");
  await expect(new OrePreviewPreferences(dir).read()).rejects.toThrow();
});
