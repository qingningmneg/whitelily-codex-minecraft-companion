import { ZipArchive } from "archiver";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { buffer } from "node:stream/consumers";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyMinecraftComponentPack } from "./verify-minecraft-component-pack.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MANIFEST = "minecraft-components-manifest.json";
const LICENSES = ["WhiteLily-LICENSE.txt", "WhiteLily-NOTICE.txt", "Fabric-API-LICENSE.txt"];
const MINECRAFT = "1.21.5";
const LOADER = "0.16.14";
const sha = (b) => createHash("sha256").update(b).digest("hex");

function check(ok) {
  if (!ok) throw new Error("Minecraft modpack verification failed");
}

async function ordinary(path, directory = false) {
  const stat = await lstat(path, { bigint: true });
  check(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n);
  check(!stat.isSymbolicLink() && resolve(await realpath(path)) === resolve(path));
  return stat;
}

async function read(path, limit) {
  const before = await ordinary(path);
  check(before.size > 0n && before.size <= BigInt(limit));
  const handle = await open(path, "r");
  try {
    const opened = await handle.stat({ bigint: true });
    check(before.dev === opened.dev && before.ino === opened.ino && opened.size === before.size);
    const data = await handle.readFile();
    const after = await ordinary(path);
    check(
      after.dev === opened.dev && after.ino === opened.ino && BigInt(data.length) === before.size,
    );
    return data;
  } finally {
    await handle.close();
  }
}

async function components(root) {
  const rules = join(root, "packaging", "electron");
  const policyPath = join(rules, "minecraft-component-pack.json");
  const policy = await read(policyPath, 8192);
  await verifyMinecraftComponentPack(root, join(rules, "runtime-manifest.json"));
  check(policy.equals(await read(policyPath, 8192)));
  const allowed = new Map(JSON.parse(policy).files.map((file) => [file.name, file]));
  async function verified(name, entry) {
    const pin = allowed.get(name);
    check(pin && (!entry || (pin.bytes === entry.bytes && pin.sha256 === entry.sha256)));
    const bytes = await read(join(root, "build", "minecraft-components", name), pin.bytes);
    check(bytes.length === pin.bytes && sha(bytes) === pin.sha256);
    allowed.delete(name);
    return bytes;
  }
  const manifest = await verified(MANIFEST);
  const { schemaVersion, minecraftVersion, artifacts, licenses } = JSON.parse(manifest);
  check(schemaVersion === 1 && minecraftVersion === MINECRAFT);
  check(artifacts.length === 3 && licenses.length === LICENSES.length);
  const entries = [];
  for (const id of ["whitelily_bridge", "whitelily_avatar", "fabric-api"]) {
    const row = artifacts.find((file) => file.modId === id);
    check(row && typeof row.version === "string");
    const api = id === "fabric-api";
    const short = id.slice("whitelily_".length);
    const version = api ? row.version.split("+")[0] : row.version;
    check(/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/iu.test(version) && !version.includes(".."));
    const name = api
      ? `fabric-api-${version}+${MINECRAFT}.jar`
      : `whitelily-${short}-fabric-${MINECRAFT}-${version}.jar`;
    check(row.component === (api ? "avatar" : short) && row.fileName === name);
    if (api) check(row.version === `${version}+${MINECRAFT}`);
    entries.push([`overrides/mods/${name}`, await verified(name, row)]);
  }
  for (const name of LICENSES) {
    const row = licenses.find((file) => file.fileName === name);
    check(row);
    entries.push([`overrides/WhiteLily/${name}`, await verified(name, row)]);
  }
  check(allowed.size === 0);
  return { entries, revision: sha(manifest).slice(0, 12) };
}

// Modrinth v1: files lists remote downloads only. All three Apache-2.0 JARs
// are bundled intact in overrides with their license texts and notices.
// https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack
async function render(root) {
  const { entries, revision } = await components(root);
  const { version } = JSON.parse(await read(join(root, "package.json"), 131072));
  check(
    typeof version === "string" &&
      /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/iu.test(version) &&
      !version.includes(".."),
  );
  const fileName = `WhiteLily-${version}-Minecraft-${MINECRAFT}-Fabric.mrpack`;
  const index = {
    formatVersion: 1,
    game: "minecraft",
    versionId: `${version}-mc${MINECRAFT}-${revision}`,
    name: `WhiteLily ${MINECRAFT} Fabric`,
    summary: "WhiteLily Bridge, WhiteLily Avatar and Fabric API for Minecraft Java Edition.",
    files: [],
    dependencies: { minecraft: MINECRAFT, "fabric-loader": LOADER },
  };
  const guide = `白百合 WhiteLily · Minecraft Java ${MINECRAFT} · Fabric Loader ${LOADER}
在支持 Modrinth 下载的启动器中导入整个 .mrpack 文件，选择独立的新实例及 Java 21。
PCL 2.99.2.0 停止提供游戏下载，可改用 Prism Launcher。
请使用正版游戏账号。启动器需下载游戏和 Fabric Loader。整合包自带 Bridge、Avatar 与 Fabric API，无需重复安装。
启动游戏后，另行打开白百合桌面程序，按引导设置模型和主人，进入自己的世界并开放局域网。
配置、模型和存档由你自行管理。请勿将登录信息、密钥或私人存档放进分享包。

Import the .mrpack into a new launcher instance and use Java 21. Sign in with a licensed Minecraft account.
The launcher downloads Minecraft and Fabric Loader. Bridge, Avatar and Fabric API are included.
Install the WhiteLily desktop app separately. Configure your model and owner, then open your own world to LAN.
See the accompanying Apache-2.0 licenses and WhiteLily notice.
`;
  const zip = new ZipArchive({ store: true });
  const output = buffer(zip);
  zip.on("warning", (error) => zip.destroy(error));
  const append = (name, bytes) =>
    zip.append(bytes, { name, mode: 0o644, date: new Date("2000-01-01T00:00:00Z") });
  append("modrinth.index.json", Buffer.from(JSON.stringify(index, null, 2) + "\n"));
  for (const [name, bytes] of entries) append(name, bytes);
  append("overrides/WhiteLily/README.txt", Buffer.from(guide));
  const [data] = await Promise.all([output, zip.finalize()]);
  return { fileName, data, versionId: index.versionId };
}

export async function buildMinecraftModpack({ root = ROOT, verify = false, input } = {}) {
  root = resolve(root);
  check(input === undefined || (verify && input.endsWith(".mrpack")));
  const { fileName, data, versionId } = await render(root);
  const path = input === undefined ? join(root, "build", "modpack", fileName) : resolve(input);
  if (!verify) {
    try {
      await mkdir(dirname(path));
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    await ordinary(dirname(path), true);
    let handle;
    try {
      handle = await open(path, "wx");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (handle) {
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
  }
  // Compare the complete canonical ZIP, including both headers, central directory
  // and EOF. Never extract or trust paths in a supplied archive.
  check((await read(path, data.length)).equals(data));
  return {
    status: "ok",
    path,
    fileName,
    bytes: data.length,
    sha256: sha(data),
    minecraftVersion: MINECRAFT,
    loaderVersion: LOADER,
    versionId,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    check(args.length === 0 || (args[0] === "--verify" && args.length <= 2));
    console.log(
      JSON.stringify(await buildMinecraftModpack({ verify: args.length > 0, input: args[1] })),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
