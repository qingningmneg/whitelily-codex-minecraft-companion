import { execFileSync, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { insist, protocol, validateProtocol } from "./review.mjs";
import { here, checkDir, clearRun } from "./storage.mjs";

const root = resolve(here, "../..");
const hash = (path) =>
  createHash("sha256")
    .update(readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n"))
    .digest("hex");
const environment = () =>
  Object.fromEntries(
    [
      "PATH",
      "SystemRoot",
      "windir",
      "ComSpec",
      "SystemDrive",
      "PATHEXT",
      "PROCESSOR_ARCHITECTURE",
      "NUMBER_OF_PROCESSORS",
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
function archive(version, work) {
  const env = {
    ...environment(),
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  };
  const opts = {
    cwd: root,
    env,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  };
  const rev = protocol[version];
  insist(
    execFileSync("git", ["rev-parse", "--verify", rev + "^{commit}"], opts)
      .toString()
      .trim() === rev,
  );
  const content = execFileSync(
    "git",
    ["archive", "--format=tar", rev, "src", "tests/support", "package.json", "tsconfig.json"],
    opts,
  );
  const folder = mkdtempSync(join(work, "tree-"));
  execFileSync("tar", ["-xf", "-", "-C", folder], { ...opts, input: content });
  return folder;
}
function spawnWorker(work, version) {
  const folder = archive(version, work),
    tmp = mkdtempSync(join(work, "empty-"));
  const child = fork(join(here, "worker.mjs"), [], {
    cwd: folder,
    execArgv: [],
    windowsHide: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: {
      ...environment(),
      HOME: tmp,
      USERPROFILE: tmp,
      APPDATA: tmp,
      LOCALAPPDATA: tmp,
      TEMP: tmp,
      TMP: tmp,
      TMPDIR: tmp,
      TSX_DISABLE_CACHE: "1",
    },
  });
  const exited = once(child, "exit").catch(() => []);
  return {
    async run(id) {
      const controller = new AbortController(),
        timeout = setTimeout(() => controller.abort(), 90000);
      try {
        const failure = () => controller.abort();
        child.once("exit", failure);
        try {
          const response = once(child, "message", { signal: controller.signal });
          child.send(id, (err) => {
            if (err) failure();
          });
          const [message] = await response;
          if (message.error)
            throw Error(
              "Replay worker failed at " +
                message.origin +
                " adapters " +
                message.seen +
                " closed " +
                message.clean,
            );
          return message;
        } finally {
          child.off("exit", failure);
        }
      } finally {
        clearTimeout(timeout);
      }
    },
    async stop() {
      if (child.connected) child.disconnect();
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill();
      }, 2000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
export async function replay() {
  const fixture = "tests/fixtures/owner-dialogues.jsonl";
  insist(
    hash(fixture) === protocol.fixture &&
      hash("scripts/white-lily-dialogue-eval.ts") === protocol.evaluator,
  );
  const ids = readFileSync(join(root, fixture), "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line).id);
  const work = mkdtempSync(join(here, ".run-"));
  checkDir(work);
  const workers = {},
    groups = [];
  let seed = protocol.seed,
    requests = 0;
  try {
    for (const version of ["base", "candidate"]) workers[version] = spawnWorker(work, version);
    for (let trial = 1; trial <= protocol.repeat; trial++)
      for (const id of ids) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        for (const version of seed < 0x80000000 ? ["base", "candidate"] : ["candidate", "base"]) {
          const { turns, calls } = await workers[version].run(id);
          requests += calls;
          groups.push({ version, trial, id, turns });
        }
      }
    validateProtocol(protocol, groups);
    insist(requests === 924);
    return groups;
  } finally {
    await Promise.all(Object.values(workers).map((child) => child.stop()));
    clearRun(work);
  }
}
