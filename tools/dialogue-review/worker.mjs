import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { insist } from "./review.mjs";
import { finished } from "./memory-fs.mjs";

async function setup() {
  insist(process.send && process.argv.length === 2 && process.env.TSX_DISABLE_CACHE === "1");
  const folder = process.cwd();
  let attempts = 0,
    done = 0;
  const deny = async () => {
    attempts++;
    throw Error("Offline only");
  };
  globalThis.fetch = deny;
  const { register } = await import("tsx/esm/api");
  register();
  const { readDialogues, runOne, scoreTurn } =
    await import("../../scripts/white-lily-dialogue-eval.ts");
  const cases = readDialogues();
  const prefix = pathToFileURL(folder).href + "/";
  const adapter = new URL("./memory-fs.mjs", import.meta.url).href;
  const seen = new Set();
  // Redirect disposable state and memory only in this worker's exact archived revision.
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "node:fs/promises" && context.parentURL?.startsWith(prefix)) {
        const path = context.parentURL.slice(prefix.length).split("?")[0];
        if (
          [
            "tests/support/companionHarness.ts",
            "src/storage/atomicJsonFile.ts",
            "src/memory/stateStore.ts",
            "src/memory/memoryStore.ts",
          ].includes(path)
        ) {
          seen.add(path);
          return { url: adapter, shortCircuit: true };
        }
      }
      return next(specifier, context);
    },
  });
  process.on("message", async (id) => {
    try {
      const row = cases[done % 60];
      insist(row.id === id && done < 180);
      const inputs = row.turns.map(({ speaker, text, event }) => ({ speaker, text, event }));
      const observed = await runOne(
        folder,
        { inputs, config: { live: false, model: "deepseek-chat", cap: 0, limit: 0, price: 1 } },
        deny,
      );
      done++;
      insist(!attempts && seen.size === 4 && finished(done) && !readdirSync(tmpdir()).length);
      insist(!observed.exhausted && observed.turns.length === inputs.length);
      const turns = observed.turns.map((t, i) => {
        insist((t.measures ?? []).every((m) => m.model === "mock"));
        const { passed, review, injected } = scoreTurn(row.turns[i].expect, t);
        return { ...inputs[i], reply: t.reply, passed, review, injected };
      });
      process.send({ turns, calls: observed.calls });
    } catch (error) {
      // No exception messages or raw records can leave via stderr/stdout.
      const origin = /^.*worker\.mjs:(\d+):/m.exec(error?.stack)?.[1];
      process.send({
        error: true,
        origin: Number(origin) || 0,
        seen: seen.size,
        clean: finished(done),
        attempts,
      });
    }
  });
}
setup().catch(() => process.exit(2));
