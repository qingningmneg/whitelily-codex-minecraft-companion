import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { LocalInference } from "../../src/codex/localInference.js";
import { fileHash, verifyInstallation } from "../../src/codex/localInferenceIntegrity.js";

const temps = new Set<string>();
async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), "local-inference-test-"));
  temps.add(root);
  return root;
}
afterEach(async () => {
  for (const temp of temps) await rm(temp, { force: true, recursive: true });
  temps.clear();
});

it("rejects a hard-linked library and a changed native tree", async () => {
  const dir = await sandbox();
  const dll = join(dir, "backend.dll");
  await writeFile(dll, "invalid");
  await expect(verifyInstallation(dir)).rejects.toThrow("LOCAL_MODEL_RUNTIME");
  await link(dll, join(dir, "alias.dll"));
  await expect(fileHash(dll)).rejects.toThrow("LOCAL_MODEL_FILE");
});
it("a real worker rejects a substituted package before running any of its code", async () => {
  const root = await sandbox();
  const marker = join(root, "must-not-run");
  const model = join(root, "do-not-disclose");
  const folder = join(model, "node_modules", "node-llama-cpp", "dist");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "index.js"),
    "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ",'executed')",
  );
  const app = new LocalInference(model);
  try {
    await expect(app.start()).rejects.toThrow(/^LOCAL_MODEL_UNAVAILABLE$/u);
    expect(existsSync(marker)).toBe(false);
    await expect(app.start()).rejects.toThrow(/^LOCAL_MODEL_UNAVAILABLE$/u);
  } finally {
    await app.stop();
  }
}, 15_000);
it("the installer refuses a nonempty destination and does not copy evaluation inputs", async () => {
  const root = await sandbox();
  const existing = join(root, "local-model");
  await mkdir(existing);
  const marker = join(existing, "keep-me");
  await writeFile(marker, "existing");
  await writeFile(join(root, "private.json"), "not for deployment");
  const script = join(process.cwd(), "scripts", "prepare-local-qwen.mjs");
  await expect(
    promisify(execFile)(process.execPath, [script, existing, root], { windowsHide: true }),
  ).rejects.toThrow();
  expect(existsSync(marker)).toBe(true);
  expect(existsSync(join(existing, "private.json"))).toBe(false);
  const next = join(root, "next");
  await expect(
    promisify(execFile)(process.execPath, [script, next, root], { windowsHide: true }),
  ).rejects.toThrow();
  expect(existsSync(next)).toBe(false);
}, 15_000);

it("the worker exits when its parent IPC channel disappears without a stop command", async () => {
  const worker = pathToFileURL(join(process.cwd(), "src/codex/localInferenceWorker.ts")).href;
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      "--input-type=module",
      "--eval",
      "await import(" + JSON.stringify(worker) + ");process.send('idle')",
    ],
    {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
      env: {
        SYSTEMROOT: process.env.SYSTEMROOT,
        TEMP: tmpdir(),
        TMP: tmpdir(),
        TSX_DISABLE_CACHE: "1",
      },
    },
  );
  const closed = once(child, "exit");
  const watchdog = setTimeout(() => child.kill("SIGKILL"), 5000);
  try {
    expect(await Promise.race([once(child, "message").then(([msg]) => msg), closed])).toBe("idle");
    child.disconnect();
    const [code, signal] = await closed;
    expect([code, signal]).toEqual([0, null]);
  } finally {
    clearTimeout(watchdog);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}, 10_000);
it("explicitly stopping a loader before startup finishes promptly rejects readiness", async () => {
  const app = new LocalInference(await sandbox());
  const starting = expect(app.start()).rejects.toThrow(/^LOCAL_MODEL_UNAVAILABLE$/u);
  await Promise.all([app.stop(), starting]);
  await expect(app.start()).rejects.toThrow(/^LOCAL_MODEL_UNAVAILABLE$/u);
  await app.stop();
}, 8_000);
