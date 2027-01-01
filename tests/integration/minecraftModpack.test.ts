import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const source = new URL("../../scripts/build-minecraft-modpack.mjs", import.meta.url);
const { buildMinecraftModpack: build } = (await import(source.href)) as {
  buildMinecraftModpack(options: {
    root: string;
    verify?: boolean;
    input?: string;
  }): Promise<{ path: string; sha256: string; bytes: number }>;
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

// Standalone fixture. The public source tree does not ship the built JARs.
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "whitelily-modpack-"));
  roots.push(root);
  const components = join(root, "build", "minecraft-components");
  const rules = join(root, "packaging", "electron");
  await mkdir(components, { recursive: true });
  await mkdir(rules, { recursive: true });
  const runtime = JSON.parse(
    await readFile(join(repository, "packaging", "electron", "runtime-manifest.json"), "utf8"),
  );
  const pins = runtime.allowlist.exactFiles.filter((f: { target: string | null }) =>
    f.target?.startsWith("minecraft-components/"),
  ) as Array<{ target: string; bytes: number; sha256: string }>;
  const files = [];
  const artifacts = [];
  const licenses = [];
  const expected = new Map<string, Buffer>();
  const manifest = "minecraft-components-manifest.json";
  for (const pin of pins) {
    const fileName = basename(pin.target);
    if (fileName === manifest) continue;
    const data = Buffer.from("verified fixture " + fileName);
    expected.set(fileName, data);
    const row = { fileName, bytes: data.length, sha256: hash(data) };
    const mod = /^whitelily-(bridge|avatar)-fabric-1\.21\.5-(.+)\.jar$/.exec(fileName);
    if (mod)
      artifacts.push({
        ...row,
        modId: "whitelily_" + mod[1],
        component: mod[1],
        version: mod[2],
        prior: [],
      });
    else if (fileName.startsWith("fabric-api-"))
      artifacts.push({
        ...row,
        modId: "fabric-api",
        component: "avatar",
        version: fileName.slice(11, -4),
        prior: [],
      });
    else licenses.push(row);
  }
  const json = Buffer.from(
    JSON.stringify({ schemaVersion: 1, minecraftVersion: "1.21.5", artifacts, licenses }),
  );
  for (const pin of pins) {
    const name = basename(pin.target);
    const bytes = name === manifest ? json : expected.get(name)!;
    pin.sha256 = hash(bytes);
    pin.bytes = bytes.length;
    files.push({ name, bytes: pin.bytes, sha256: pin.sha256 });
    await writeFile(join(components, name), bytes);
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "2.3.4-beta.1" }));
  await writeFile(join(rules, "runtime-manifest.json"), JSON.stringify(runtime));
  await writeFile(
    join(rules, "minecraft-component-pack.json"),
    JSON.stringify({ schemaVersion: 1, files }),
  );
  return { root, components, expected };
}

// Independently read the ZIP central directory and each stored local entry.
function unpack(bytes: Buffer) {
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(bytes.readUInt32LE(offset)).toBe(0x02014b50);
    expect(bytes.readUInt16LE(offset + 10)).toBe(0);
    const length = bytes.readUInt16LE(offset + 28);
    const name = bytes.toString("utf8", offset + 46, offset + 46 + length);
    const local = bytes.readUInt32LE(offset + 42);
    expect(bytes.readUInt32LE(local)).toBe(0x04034b50);
    expect(bytes.toString("utf8", local + 30, local + 30 + bytes.readUInt16LE(local + 26))).toBe(
      name,
    );
    const start = local + 30 + length + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + bytes.readUInt32LE(offset + 24));
    expect(crc32(data)).toBe(bytes.readUInt32LE(offset + 16));
    expect(entries.has(name)).toBe(false);
    entries.set(name, data);
    offset += 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }
  expect(offset).toBe(end);
  return entries;
}

describe("standalone Minecraft modpack", () => {
  it("reproduces the exact reviewed client files without downloads or instance data", async () => {
    const { root, expected } = await fixture();
    await writeFile(join(root, "options.txt"), "private");
    const result = await build({ root });
    expect(result.path).toMatch(/WhiteLily-2\.3\.4-beta\.1-Minecraft-1\.21\.5-Fabric\.mrpack$/);
    const data = await readFile(result.path);
    expect(result.sha256).toBe(hash(data));
    expect(result.bytes).toBe(data.length);
    const entries = unpack(data);
    expect(entries.size).toBe(8);
    const index = JSON.parse(entries.get("modrinth.index.json")!.toString());
    expect(index).toMatchObject({
      game: "minecraft",
      formatVersion: 1,
      dependencies: { minecraft: "1.21.5", "fabric-loader": "0.16.14" },
      files: [],
    });
    expect(index.versionId).toMatch(/^2\.3\.4-beta\.1-mc1\.21\.5-/);
    expect(entries.get("overrides/WhiteLily/README.txt")?.toString()).toContain("Java 21");
    for (const [name, bytes] of expected) {
      const folder = name.endsWith(".jar") ? "mods" : "WhiteLily";
      expect(entries.get("overrides/" + folder + "/" + name)).toEqual(bytes);
    }
    expect(await build({ root, verify: true })).toEqual(result);
    expect(await build({ root })).toEqual(result);
  }, 30000);

  it("rejects changed or extended archives and never overwrites them", async () => {
    const { root } = await fixture();
    const { path } = await build({ root });
    const bytes = await readFile(path);
    bytes[65] = bytes[65]! ^ 1;
    await writeFile(path, bytes);
    await expect(build({ root, verify: true, input: path })).rejects.toThrow();
    await expect(build({ root })).rejects.toThrow();
    expect(await readFile(path)).toEqual(bytes);
    await writeFile(path, Buffer.concat([bytes, Buffer.from("tail")]));
    await expect(build({ root, verify: true })).rejects.toThrow();
  }, 30000);

  it("rejects extra instance files, unreviewed JAR bytes and missing licenses", async () => {
    const { root, components, expected } = await fixture();
    const extra = join(components, "options.txt");
    await writeFile(extra, "private");
    await expect(build({ root })).rejects.toThrow();
    await rm(extra);
    const jar = [...expected.keys()].find((k) => k.endsWith(".jar"))!;
    await writeFile(join(components, jar), Buffer.alloc(expected.get(jar)!.length));
    await expect(build({ root })).rejects.toThrow();
    await writeFile(join(components, jar), expected.get(jar)!);
    await rm(join(components, "Fabric-API-LICENSE.txt"));
    await expect(build({ root })).rejects.toThrow();
  }, 30000);
});
