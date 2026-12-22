// @vitest-environment node

import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HouseStudio, housePublisher } from "../../../src/companion/houseStudio.js";
import { createHousePreviewReader } from "./housePreview.js";
import { parseHousePreview } from "../src/housePreview.js";

const block = { x: 0, y: 0, z: 0, block: "oak_planks" };
const plan = {
  version: 1,
  revision: 1,
  title: "河畔小屋",
  status: "preview",
  note: "保留门前空地",
  width: 15,
  depth: 16,
  height: 12,
  built: 0,
  blocks: [block],
  references: [{ title: "设计参考", url: "https://example.com/plan" }],
};

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "wl-preview-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("accepts the real core's offline proposal, revised site and explicit clear", async () => {
  const publish = housePublisher(root);
  const studio = new HouseStudio(publish, async () => ({
    online: false,
    ideas: {},
    references: [],
  }));
  const read = createHousePreviewReader(root);
  await studio.propose(
    { style: "cottage", width: 15, depth: 16, height: 12 },
    false,
    undefined,
    () => undefined,
    () => true,
  );
  const draft = parseHousePreview(await read());
  expect(draft).toMatchObject({ status: "preview", revision: 1, siteReady: false, built: 0 });
  await studio.propose(
    { chimney: true },
    true,
    { x: 0, y: 70, z: 0 },
    ({ y }) => ({ ground: y < 70, clear: y >= 70, sky: 15, name: y < 70 ? "grass_block" : "air" }),
    () => true,
  );
  const revised = parseHousePreview(await read());
  expect(revised).toMatchObject({ status: "preview", revision: 2, siteReady: true, built: 0 });
  expect(revised!.blocks).not.toEqual(draft!.blocks);
  await publish(null);
  expect(await read()).toBeNull();
});

it("follows revisions and removals without creating files or recovering a backup", async () => {
  const read = createHousePreviewReader(root);
  await expect(read()).resolves.toBeNull();
  expect(await readdir(root)).toEqual([]);
  const path = join(root, "data", "house-preview.json");
  await mkdir(join(root, "data"));
  await writeFile(path + ".backup", JSON.stringify(plan));
  await expect(read()).resolves.toBeNull();
  await writeFile(path, JSON.stringify(plan));
  await expect(read()).resolves.toEqual(plan);
  const revised = { ...plan, revision: 2, built: 1, status: "completed" };
  await writeFile(path, JSON.stringify(revised));
  await expect(read()).resolves.toEqual(revised);
  await writeFile(path, "{");
  await expect(read()).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe("{");
  await rm(path);
  await expect(read()).resolves.toBeNull();
});

it("rejects oversized files, links and redirected data directories", async () => {
  const read = createHousePreviewReader(root);
  const dir = join(root, "data");
  const path = join(dir, "house-preview.json");
  await mkdir(dir);
  await writeFile(path, JSON.stringify(plan) + " ".repeat(2 * 1024 * 1024));
  await expect(read()).rejects.toThrow();
  await rm(path);
  const original = join(root, "house-preview.json");
  await writeFile(original, JSON.stringify(plan));
  await link(original, path);
  await expect(read()).rejects.toThrow();
  await rm(dir, { recursive: true });
  await symlink(root, dir, "junction");
  await expect(read()).rejects.toThrow();
});

it("limits dimensions, cells, material identifiers, text, progress and reference URLs", () => {
  for (const patch of [
    { width: 26 },
    { depth: 6 },
    { height: 21 },
    { revision: 0 },
    { version: 2 },
    { built: -1 },
    { built: 2 },
    { status: "approved" },
    { siteReady: 1 },
    { title: "text\u202E" },
    { blocks: [block, block] },
    { blocks: [] },
    { blocks: [{ ...block, y: 12 }] },
    { blocks: [{ ...block, x: -1 }] },
    { blocks: [{ ...block, z: 0.5 }] },
    { blocks: [{ ...block, block: "../texture" }] },
    { blocks: [{ ...block, extra: "data" }] },
    { references: [{ title: "bad", url: "javascript:alert(1)" }] },
    { references: [{ title: "bad", url: "https://user:pw@example.org" }] },
  ])
    expect(() => parseHousePreview({ ...plan, ...patch })).toThrow();
  expect(parseHousePreview(null)).toBeNull();
});
