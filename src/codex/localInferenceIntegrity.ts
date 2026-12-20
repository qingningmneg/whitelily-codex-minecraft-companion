import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

export const modelFile = "Qwen3-8B.gguf";
export const modelHash = "a3de86cd1c132c822487ededd47a324c50491393e6565cd14bafa40d0b8e686f";
export const licenseHash = "d18a5cc71b84bc4af394a31116bd3932b42241de70c77d2b76d69a314ec8aa12";
// Pinned Windows x64 Vulkan build of node-llama-cpp 3.22.4, including its
// transitive JS modules, all native DLLs, grammar, package metadata and licenses.
// A manifest installed under the user's writable profile is not a trust anchor.
export const runtimeHash = "4275227c2416e864ee7b5ede2f928e9e83ae75cda2f8cb7c8f97de39cb08b456";

export async function directory(path: string): Promise<void> {
  if (
    !isAbsolute(path) ||
    (process.platform === "win32" && !/^[a-z]:[\\/]/iu.test(path)) ||
    !(await lstat(path)).isDirectory() ||
    (await realpath(path)) !== resolve(path)
  )
    throw Error("LOCAL_MODEL_DIRECTORY");
}

export async function fileHash(path: string): Promise<string> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || (await realpath(path)) !== resolve(path))
    throw Error("LOCAL_MODEL_FILE");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 }))
    hash.update(chunk);
  return hash.digest("hex");
}

export async function treeHash(root: string, files: string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const name of files.sort()) {
    hash
      .update(name)
      .update("\0")
      .update(await fileHash(join(root, name)))
      .update("\0");
  }
  return hash.digest("hex");
}

export async function verifyInstallation(root: string): Promise<void> {
  await directory(root);
  const files: string[] = [];
  async function scan(folder: string): Promise<void> {
    const dir = join(root, folder);
    await directory(dir);
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const name = folder + item.name;
      if (item.isDirectory()) await scan(name + "/");
      else if (item.isFile() && name !== modelFile) files.push(name);
      else if (!item.isFile()) throw Error("LOCAL_MODEL_LINK");
    }
  }
  await scan("");
  if ((await treeHash(root, files)) !== runtimeHash) throw Error("LOCAL_MODEL_RUNTIME");
  const path = join(root, modelFile);
  if ((await lstat(path)).size !== 5_225_374_496 || (await fileHash(path)) !== modelHash)
    throw Error("LOCAL_MODEL_WEIGHTS");
}
