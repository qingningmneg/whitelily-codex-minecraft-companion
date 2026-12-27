// Offline evaluation of the owner-intent router against the real DeepSeek API.
// Runs the exact prompt built by buildOwnerIntentTurn (from the built child) on
// the labelled fixtures in tests/fixtures/owner-intent-eval.jsonl and reports
// accuracy / mismatches. Requires DEEPSEEK_API_KEY in the environment.
//
// Usage: node scripts/white-lily-intent-eval.mjs [--filter=start] [--model=deepseek-chat] [--concurrency=4]

import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const built = pathToFileURL(
  path.join(repo, ".dev-child", "src", "companion", "intentRouter.js"),
).href;
const intent = await import(built);

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/u, "").split("=");
    return [key, rest.join("=") || "true"];
  }),
);
const model = args.get("model") ?? "deepseek-chat";
const concurrency = Number(args.get("concurrency") ?? 4);
const filter = args.get("filter") ?? "";
const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) throw new Error("DEEPSEEK_API_KEY is missing");

const raw = await readFile(path.join(repo, "tests", "fixtures", "owner-intent-eval.jsonl"), "utf8");
const cases = raw
  .split(/\r?\n/u)
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.parse(line))
  .filter((item) => filter === "" || item.id.startsWith(filter));

const WORLD = {
  botPosition: { x: 189.5, y: 63, z: 127.5 },
  ownerPosition: { x: 191, y: 63, z: 127.6 },
  health: 20,
  food: 18,
  timeOfDay: 13000,
  weather: "rain",
  inventorySummary: [
    { name: "stone_sword", count: 1 },
    { name: "bread", count: 3 },
  ],
  nearbyHostiles: [],
};
const PROFILE = { language: "zh-CN" };
const LIMITS = {
  maxToolCalls: 8,
  maxBlockChanges: 256,
  maxHorizontalTravel: 32,
  maxDurationMs: 120000,
  maxDangerousOperations: 8,
};
const CONTEXTS = {
  none: {
    activeTask: null,
    farmingPermission: { status: "unknown", pending: false },
  },
  active: {
    activeTask: {
      goal: "走到主人身边",
      allowedActions: ["move_to", "follow_owner", "get_state"],
      limits: LIMITS,
    },
    farmingPermission: { status: "unknown", pending: false },
  },
  farm_pending: {
    activeTask: {
      goal: "在空地上种小麦",
      allowedActions: ["till_soil", "plant_crop", "get_state"],
      limits: LIMITS,
    },
    farmingPermission: { status: "unknown", pending: true },
  },
};

function stripFences(content) {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/u.exec(trimmed);
  return fenced ? fenced[1] : trimmed;
}

async function classify(item) {
  const context = CONTEXTS[item.ctx] ?? CONTEXTS.none;
  const prompt = intent.buildOwnerIntentTurn({
    ownerMessage: item.text,
    mode: "balanced",
    profile: PROFILE,
    world: WORLD,
    memories: [],
    activeTask: context.activeTask,
    farmingPermission: context.farmingPermission,
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0,
          response_format: { type: "json_object" },
          max_tokens: 1500,
        }),
      });
      if (!response.ok) {
        const body = await response.text();
        if (response.status === 429 || response.status >= 500) {
          await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
          continue;
        }
        return { kind: "__http_error__", error: `${response.status} ${body.slice(0, 200)}` };
      }
      const data = await response.json();
      const content = data.choices?.[0]?.message?.content ?? "";
      let decision;
      try {
        decision = intent.parseOwnerIntentDecision(JSON.parse(stripFences(content)));
      } catch (error) {
        return {
          kind: "__unparseable__",
          error: String(error).slice(0, 200),
          raw: content.slice(0, 300),
        };
      }
      return {
        kind: decision.kind,
        detail:
          decision.kind === "chat"
            ? decision.reply
            : decision.kind === "clarify"
              ? decision.question
              : (decision.naturalReply ?? decision.reply ?? ""),
      };
    } catch (error) {
      if (attempt === 2) return { kind: "__network_error__", error: String(error).slice(0, 200) };
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  return { kind: "__exhausted__" };
}

const queue = [...cases];
const results = [];
async function worker() {
  for (;;) {
    const item = queue.shift();
    if (!item) return;
    const outcome = await classify(item);
    const ok = outcome.kind === item.expect;
    results.push({
      ...item,
      got: outcome.kind,
      ok,
      detail: outcome.detail,
      error: outcome.error,
      raw: outcome.raw,
    });
    process.stdout.write(
      `${ok ? "ok " : "BAD"} ${item.id} expected=${item.expect} got=${outcome.kind}\n`,
    );
  }
}
await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));

results.sort((a, b) => a.id.localeCompare(b.id));
const total = results.length;
const correct = results.filter((entry) => entry.ok).length;
const byExpect = {};
for (const entry of results) {
  const bucket = (byExpect[entry.expect] ??= { total: 0, correct: 0 });
  bucket.total += 1;
  if (entry.ok) bucket.correct += 1;
}
const lines = [];
lines.push(
  `model=${model} cases=${total} correct=${correct} accuracy=${((correct / total) * 100).toFixed(1)}%`,
);
for (const [kind, bucket] of Object.entries(byExpect)) {
  lines.push(`  ${kind}: ${bucket.correct}/${bucket.total}`);
}
const mismatches = results.filter((entry) => !entry.ok);
lines.push(`mismatches=${mismatches.length}`);
for (const entry of mismatches) {
  lines.push(
    `- ${entry.id} [${entry.ctx}] "${entry.text}" expected=${entry.expect} got=${entry.got}` +
      (entry.detail ? ` :: ${String(entry.detail).replace(/\s+/gu, " ").slice(0, 120)}` : "") +
      (entry.error ? ` error=${entry.error}` : ""),
  );
}
const report = lines.join("\n");
const outFile = path.join(os.tmpdir(), `whitelily-intent-eval-${model}.json`);
await writeFile(outFile, JSON.stringify(results, null, 2), "utf8");
process.stdout.write(`\n${report}\n\nresults: ${outFile}\n`);
