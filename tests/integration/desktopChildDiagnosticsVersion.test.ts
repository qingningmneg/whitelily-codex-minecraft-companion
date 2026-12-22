import { PassThrough } from "node:stream";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runDesktopChild } from "../../src/desktop/childMain.js";
import { DESKTOP_PROTOCOL_VERSION } from "../../src/desktop/desktopProtocol.js";
import { validConfig } from "../support/appHarness.js";

const repositoryRoot = resolve(import.meta.dirname, "..", "..");
const require = createRequire(import.meta.url);
const unzipper = require("unzipper") as {
  Open: {
    file(path: string): Promise<{
      files: Array<{ path: string; buffer(): Promise<Buffer> }>;
    }>;
  };
};
const temporaryRoots: string[] = [];

afterEach(async () => {
  delete process.env.WHITELILY_APP_VERSION;
  await Promise.all(
    temporaryRoots.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("desktop child diagnostic version composition", () => {
  it("exports the one release version agreed by root, desktop, and runtime manifests", async () => {
    const [rootPackage, desktopPackage, runtimeManifest] = await Promise.all([
      readJson(join(repositoryRoot, "package.json")),
      readJson(join(repositoryRoot, "apps", "desktop", "package.json")),
      readJson(join(repositoryRoot, "packaging", "electron", "runtime-manifest.json")),
    ]);
    expect(rootPackage.version).toBe("0.2.0-beta.3");
    expect(desktopPackage.version).toBe(rootPackage.version);
    expect(runtimeManifest.productVersion).toBe(rootPackage.version);

    const dataRoot = await mkdtemp(join(tmpdir(), "whitelily-version-diagnostic-"));
    temporaryRoots.push(dataRoot);
    await writeFile(join(dataRoot, "config.toml"), validConfig, "utf8");
    const logs = join(dataRoot, "logs");
    await mkdir(logs);
    const stale = JSON.stringify({ event: "ore_scan", ready: 998877 }) + "\n" + "私".repeat(360000);
    const privateValue = "SyntheticPrivatePlayer";
    const at = "2026-12-20T11:08:37.000Z";
    await writeFile(join(logs, "companion.log.1"), stale + '\n{"event":"ore_scan","ready":7}\n');
    const rows = [
      {
        event: "connection_invalidated",
        at,
        reason: "lan_changed",
        port: 58999,
        address: privateValue,
      },
      {
        event: "autonomous_outcome_rejected",
        at,
        reason: "schema",
        attempt: 2,
        summary: privateValue,
      },
      {
        event: "turn_timing",
        at,
        provider: "deepseek",
        role: "intent",
        modelWaitMs: 6088,
        toolMs: 1,
        queuedMs: 10,
      },
      {
        event: "model_failure",
        at,
        provider: "deepseek",
        reason: "timeout",
        token: "sk-test-synthetic-private-key",
      },
      {
        event: "ore_scan",
        at,
        ready: 2,
        path: 3,
        waterAdjacent: 1,
        deferred: 1,
        hidden: 4,
        ownerUsername: privateValue,
      },
      { event: "ore_preview", at, status: "waiting", targets: 2, reply: privateValue },
      {
        event: "ore_recall",
        at,
        status: "denied",
        reason: privateValue,
        code: privateValue,
        path: privateValue,
      },
      {
        event: privateValue,
        action: privateValue,
        modelWaitMs: privateValue,
        status: privateValue,
        at: privateValue,
      },
    ];
    await writeFile(
      join(logs, "companion.log"),
      rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
    );
    await writeFile(
      join(logs, "audit.jsonl"),
      stale +
        "\n" +
        JSON.stringify({
          kind: "task_stopped",
          timestamp: at,
          taskId: privateValue,
          worldIdHash: privateValue,
          detail: {
            reason: "failed",
            ownerUsername: privateValue,
            action: privateValue,
            code: privateValue,
          },
        }) +
        "\n",
    );
    process.env.WHITELILY_APP_VERSION = rootPackage.version;

    const input = new PassThrough();
    const output = new PassThrough();
    let rawOutput = "";
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => {
      rawOutput += chunk;
    });
    const running = runDesktopChild([], { input, output, cwd: dataRoot });
    const issue = { area: "mining", symptom: "missing_preview", frequency: "sometimes" };
    input.write(`${request("preview", { kind: "preview_diagnostics", issue })}\n`);
    await vi.waitFor(() => expect(rawOutput).toContain('"id":"preview"'));
    const preview = response(rawOutput, "preview");
    expect(preview.ok).toBe(true);
    expect(preview.result).toMatchObject({ release: "R32.0" });
    const exportId = (preview.result as { exportId: string }).exportId;

    input.write(`${request("archive", { kind: "prepare_diagnostic_archive", exportId })}\n`);
    await vi.waitFor(() => expect(rawOutput).toContain('"id":"archive"'));
    const archive = await unzipper.Open.file(join(dataRoot, "diagnostics", `${exportId}.zip`));
    const entries = new Map(
      await Promise.all(
        archive.files.map(async (f) => [f.path, (await f.buffer()).toString("utf8")] as const),
      ),
    );
    const everything = [...entries.values()].join("\n");
    expect(everything).not.toMatch(
      /SyntheticPrivatePlayer|sk-test-synthetic-private-key|998877|�|私/u,
    );
    expect(entries.get("app-log.jsonl")).toContain('"ready":7');
    expect(entries.get("app-log.jsonl")).toContain('"path":3');
    expect(entries.get("app-log.jsonl")).toContain('"reason":"lan_changed"');
    expect(entries.get("app-log.jsonl")).toContain('"reason":"schema"');
    expect(entries.get("app-log.jsonl")).not.toContain("58999");
    expect(entries.get("audit-log.jsonl")).toContain('"reason":"failed"');
    expect(JSON.parse(entries.get("issue-summary.json")!)).toMatchObject({
      release: "R32.0",
      issue,
      app: { truncated: true, events: { ore_scan: 2, ore_preview: 1, model_failure: 1 } },
      audit: { truncated: true, events: { task_stopped: 1 } },
      timing: { deepseek: { turns: 1, maxModelWaitMs: 6088 } },
      recentFailures: expect.arrayContaining([
        expect.objectContaining({ event: "ore_recall", status: "denied" }),
      ]),
    });
    const versionEntry = archive.files.find((entry) => entry.path === "app-version.json");
    expect(versionEntry).toBeDefined();
    expect(JSON.parse((await versionEntry!.buffer()).toString("utf8"))).toEqual({
      version: rootPackage.version,
    });

    input.end();
    await running;
  });
});

function request(id: string, command: Record<string, unknown>): string {
  return JSON.stringify({ version: DESKTOP_PROTOCOL_VERSION, id, command });
}

function response(rawOutput: string, id: string): Record<string, unknown> {
  const line = rawOutput
    .trim()
    .split("\n")
    .find((candidate) => (JSON.parse(candidate) as { id?: unknown }).id === id);
  if (!line) throw new Error(`response ${id} was not emitted`);
  return JSON.parse(line) as Record<string, unknown>;
}

async function readJson(path: string): Promise<Record<string, string>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, string>;
}
