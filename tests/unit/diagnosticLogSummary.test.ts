import { expect, it } from "vitest";
import { createDiagnosticEntries } from "../../src/diagnostics/diagnosticManifest.js";

function exportFailures(event: string, codes: readonly unknown[]) {
  const entries = createDiagnosticEntries({
    appVersion: "test",
    osSummary: {},
    dependencyVersions: {},
    compatibilityManifest: {},
    configSchemaSummary: {},
    auditLog: "",
    appLog: codes
      .map((code) =>
        JSON.stringify({
          event,
          level: "error",
          code,
          error: "PRIVATE_EXCEPTION",
          stack: "fixtures/saves/PrivateOwner/World",
          message: "private chat",
          detail: { token: "sk-private", owner: "PrivateOwner" },
        }),
      )
      .join("\n"),
  });
  const content = (name: string) =>
    entries.find((entry) => entry.logicalName === name)!.content.toString("utf8");
  const app = content("app-log.jsonl");
  const summary = content("issue-summary.json");
  expect(app + summary).not.toMatch(/PRIVATE|PrivateOwner|private chat|sk-private|Users|saves/u);
  return {
    rows: app
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    failures: JSON.parse(summary).recentFailures,
  };
}

it.each([
  {
    event: "companion_turn_failed",
    codes: ["intent_world_unavailable", "intent_memory_unavailable", "intent_context_unavailable"],
  },
  {
    event: "companion_task_turn_failed",
    codes: [
      "execution_limits_failed",
      "execution_world_failed",
      "execution_memory_failed",
      "execution_maintenance_failed",
      "execution_permission_failed",
      "execution_preparation_failed",
      "execution_action_failed",
      "execution_result_failed",
    ],
  },
])("exports only the known $event codes in the log and issue summary", ({ event, codes }) => {
  const { rows, failures } = exportFailures(event, codes);
  expect(rows).toEqual(codes.map((code) => ({ event, level: "error", code })));
  expect(failures).toEqual(codes.map((code) => ({ event, code })));
});

it("rejects unlisted codes, including forged stage names and decorated valid values", () => {
  const event = "companion_task_turn_failed";
  const codes = [
    "execution_unknown_failed",
    "execution_PrivateOwner_failed",
    "intent_world_unavailable\nsk-private",
    "execution_memory_failed fixtures/saves/PrivateOwner",
    "execution_action_failed ",
    ["execution_world_failed"],
    { code: "execution_limits_failed", token: "sk-private" },
  ];
  const { rows, failures } = exportFailures(event, codes);
  expect(rows).toEqual(codes.map(() => ({ event, level: "error" })));
  expect(failures).toEqual(codes.map(() => ({ event })));
});
