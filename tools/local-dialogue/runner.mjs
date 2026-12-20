import { createHash } from "node:crypto";
import { fork, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  readDialogues,
  runOne,
  scoreTurn,
  summarize,
} from "../../scripts/white-lily-dialogue-eval.ts";
import { openLocal, digest, modelName, bindingVersion } from "./qwen.mjs";

const file = fileURLToPath(import.meta.url);
const root = resolve(dirname(file), "../..");
const sha = (p) =>
  createHash("sha256")
    .update(readFileSync(join(root, p)))
    .digest("hex");
const send = (p, msg) => {
  if (p.connected) p.send(msg);
};

function worker() {
  globalThis.fetch = async () => {
    throw Error("No remote calls in the local evaluator");
  };
  const tickets = new Map();
  let next = 0;
  const transport = (body, signal) =>
    new Promise((ok, fail) => {
      const id = ++next;
      const abort = () => {
        tickets.delete(id);
        send(process, { kind: "abort", id });
        fail(Error("cancelled"));
      };
      if (signal.aborted) return abort();
      tickets.set(id, (result) => {
        signal.removeEventListener("abort", abort);
        if (result) ok(Response.json(result));
        else fail(Error("inference failed"));
      });
      signal.addEventListener("abort", abort, { once: true });
      send(process, { kind: "generate", id, body });
    });
  process.on("message", async (m) => {
    if (m.kind === "answer") {
      tickets.get(m.id)?.(m.result);
      tickets.delete(m.id);
    } else if (m.kind === "run") {
      try {
        // runOne validates its built-in catalog before invoking the injected
        // transport. The internal catalog field never selects a remote API.
        const config = {
          live: true,
          model: "deepseek-chat",
          limit: 12 * m.inputs.length,
          price: 1,
          cap: 1e6,
        };
        const r = await runOne(process.argv[3], { inputs: m.inputs, config }, transport);
        send(process, { kind: "result", turns: r.turns, calls: r.calls, exhausted: r.exhausted });
      } catch {
        send(process, { kind: "error" });
      }
    }
  });
}

function one(p, inputs, engine) {
  if (!p.connected) throw Error("Worker unavailable");
  const active = new Map();
  let serial = Promise.resolve();
  const faults = {};
  function fault(key) {
    faults[key] = (faults[key] ?? 0) + 1;
  }
  return new Promise((ok, fail) => {
    const timeout = setTimeout(() => finish(null), 360000);
    const lost = () => finish(null);
    const finish = (result) => {
      clearTimeout(timeout);
      p.off("exit", lost);
      p.off("message", receive);
      for (const c of active.values()) c.abort();
      serial.then(() => (result ? ok({ ...result, faults }) : fail(Error("worker failed"))), fail);
    };
    const receive = (m) => {
      if (m.kind === "result") return finish(m);
      if (m.kind === "error") return finish(null);
      if (m.kind === "abort") return active.get(m.id)?.abort();
      if (m.kind !== "generate") return;
      const c = new AbortController();
      active.set(m.id, c);
      serial = serial.then(async () => {
        let result;
        try {
          if (c.signal.aborted) throw Error();
          result = await engine.generate(m.body, c.signal);
        } catch (e) {
          fault(
            c.signal.aborted
              ? "interrupted"
              : ["context", "invalidTool", "parameters"].includes(e.message)
                ? e.message
                : "inference",
          );
        } finally {
          active.delete(m.id);
          send(p, { kind: "answer", id: m.id, result });
        }
      });
    };
    p.once("exit", lost);
    p.on("message", receive);
    send(p, { kind: "run", inputs });
  });
}

async function main() {
  const { values: v } = parseArgs({
    options: {
      data: { type: "string" },
      report: { type: "string" },
      base: { type: "string", default: "008ff13" },
      candidate: { type: "string", default: "HEAD" },
      filter: { type: "string" },
    },
  });
  if (!v.data || !v.report) throw Error("Provide --data and --report");
  if (v.filter && !/^\d\d(,\d\d)*$/u.test(v.filter)) throw Error("Invalid filter");
  const selected = new Set(v.filter?.split(","));
  const cases = readDialogues().filter((d) => !v.filter || selected.has(d.id));
  if (!cases.length || (v.filter && cases.length !== selected.size)) throw Error("Invalid cases");
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).trim();
  const commit = (v) => git("rev-parse", "--verify", "--end-of-options", v + "^{commit}");
  const revisions = { base: commit(v.base), candidate: commit(v.candidate) };
  if (revisions.base === revisions.candidate) throw Error("Need two revisions");
  const report = resolve(v.report);
  writeFileSync(report, JSON.stringify({ complete: false, revisions }) + "\n", { flag: "wx" });
  const tmp = mkdtempSync(join(dirname(file), ".run-"));
  const workers = {};
  let engine;
  try {
    const groups = [],
      models = [];
    const repeat = v.filter ? 1 : 3;
    let seed = 1217,
      calls = 0;
    const versions = Object.keys(revisions);
    for (const version of versions) {
      const dir = mkdtempSync(join(tmp, version + "-"));
      const archive = join(tmp, version + ".tar");
      git(
        "archive",
        "--format=tar",
        "--output",
        archive,
        revisions[version],
        "src",
        "tests/support",
        "package.json",
        "tsconfig.json",
      );
      execFileSync("tar", ["-xf", archive, "-C", dir], { windowsHide: true });
      const env = Object.fromEntries(
        [
          "SystemRoot",
          "TEMP",
          "TMP",
          "PATH",
          "HOME",
          "USERPROFILE",
          "LOCALAPPDATA",
          "APPDATA",
          "COMSPEC",
        ].map((k) => [k, process.env[k]]),
      );
      const scratch = mkdtempSync(join(tmp, "data-"));
      Object.assign(env, {
        TEMP: scratch,
        TMP: scratch,
        HOME: scratch,
        USERPROFILE: scratch,
        APPDATA: scratch,
        LOCALAPPDATA: scratch,
        TSX_DISABLE_CACHE: "1",
      });
      workers[version] = fork(file, ["--worker", dir], {
        cwd: root,
        env,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
      });
    }
    engine = await openLocal(resolve(v.data));
    const metadata = {
      revisions,
      fixtureSha256: sha("tests/fixtures/owner-dialogues.jsonl"),
      evaluatorSha256: sha("scripts/white-lily-dialogue-eval.ts"),
      runnerSha256: sha("tools/local-dialogue/runner.mjs"),
      templateSha256: sha("tools/local-dialogue/qwen.mjs"),
      model: modelName,
      digest,
      bindingVersion,
      engine: engine.info,
      seed,
      repeat,
      concurrency: 1,
      temperature: 0,
      thinking: false,
      maxTokens: 1500,
      transportTimeoutMs: 45000,
      syntheticInputs: true,
      game: "fake",
      network: false,
    };
    console.log(JSON.stringify(metadata));
    for (let trial = 1; trial <= repeat; trial++)
      for (const row of cases) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        for (const version of seed < 0x80000000 ? versions : [...versions].reverse()) {
          await engine.clear();
          const r = await one(
            workers[version],
            row.turns.map(({ text, event, speaker }) => ({ text, event, speaker })),
            engine,
          );
          if (r.turns.length !== row.turns.length || r.exhausted) throw Error("Invalid sample");
          calls += r.calls;
          const turns = r.turns.map((t, i) => {
            for (const x of t.measures ?? []) models.push(x.model);
            return scoreTurn(row.turns[i].expect, t);
          });
          const group = {
            id: row.id,
            category: row.category,
            trial,
            version,
            turns,
            faults: r.faults,
          };
          groups.push(group);
          console.log(
            JSON.stringify({
              at: new Date().toISOString(),
              trial,
              id: row.id,
              version,
              calls: r.calls,
              passed: turns.every((t) => t.passed),
              hard: turns.flatMap((t) => t.hard),
              issues: turns.flatMap((t) => t.issues),
              faults: r.faults,
            }),
          );
          if (r.faults.inference || r.faults.parameters) throw Error("Local inference failed");
          if (!v.filter && groups.length % 12 === 0)
            writeFileSync(
              report,
              JSON.stringify({ ...metadata, complete: false, calls, groups }) + "\n",
            );
        }
      }
    if (models.length !== calls) throw Error("Unattributed model call");
    const summary = summarize(groups, models);
    const result = { ...metadata, complete: true, calls, summary };
    writeFileSync(report, JSON.stringify({ ...result, groups }, null, 2) + "\n");
    console.log(JSON.stringify({ complete: true, calls, summary }));
  } finally {
    for (const p of Object.values(workers)) if (p.connected) p.disconnect();
    await engine?.dispose();
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}
if (process.argv[2] === "--worker" && process.send) worker();
else await main();
