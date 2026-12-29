import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diagnosticLog } from "../../src/diagnostics/diagnosticLogSummary.js";
import { supportTrace } from "../../src/diagnostics/supportEvents.js";
import {
  SafeLogger,
  COMPANION_LOG_MAX_BYTES,
  COMPANION_LOG_RETAINED_FILES,
} from "../../src/logging/safeLogger.js";

async function logPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "whitelily-log-"));
  return join(directory, "events.jsonl");
}

describe("SafeLogger", () => {
  it("keeps a bounded rejection bit and leaves historical approach rows unknown", async () => {
    const path = await logPath();
    const logger = new SafeLogger(path);
    const writes: Promise<void>[] = [];
    const trace = supportTrace({
      info(event, fields) {
        const write = logger.info(event, fields);
        writes.push(write);
        return write;
      },
    });
    const event = "timber_approach";
    const invalid = [-1, 2, 0.5, "1", true, "PRIVATE", NaN, Infinity];
    trace(event, { movedLegs: 0 });
    for (const hadHazardRejection of [0, 1, ...invalid])
      trace(event, { movedLegs: 0, hadHazardRejection, x: 1, owner: "PRIVATE", path: "PRIVATE" });
    await Promise.all(writes);
    const persisted = await readFile(path, "utf8");
    const expected = [undefined, 0, 1, ...invalid.map(() => undefined)];
    for (const text of [persisted, diagnosticLog(persisted, false).log.value]) {
      expect(text).not.toMatch(/PRIVATE|"x"|"owner"|"path"/u);
      const bits = text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).hadHazardRejection);
      expect(bits).toEqual(expected);
    }
    const edited = invalid.map((hadHazardRejection) =>
      JSON.stringify({ event, hadHazardRejection }),
    );
    expect(diagnosticLog(edited.join("\n"), false).log.value).not.toContain("hadHazardRejection");
  });

  it("persists bounded timber leg counts without changing telephone redaction", async () => {
    const path = await logPath();
    const logger = new SafeLogger(path);
    const writes: Promise<void>[] = [];
    const trace = supportTrace(
      {
        info(event, fields) {
          const write = logger.info(event, fields);
          writes.push(write);
          return write;
        },
      },
      0,
    );
    const event = "timber_approach";
    const invalid = [-1, 129, 1.5, "10", "PRIVATE", Number.NaN, Infinity];
    for (const plannedLegs of [0, 10, 128, ...invalid])
      trace(event, { plannedLegs, movedLegs: 1, phone: "PRIVATE", PlannedLegs: 5 });
    await Promise.all(writes);
    const persisted = await readFile(path, "utf8");
    const counts = (text: string) =>
      text
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as Record<string, unknown>).plannedLegs);
    const expected = [0, 10, 128, ...invalid.map(() => undefined)];
    expect(counts(persisted)).toEqual(expected);
    expect(persisted).not.toMatch(/PRIVATE|PlannedLegs|phone/u);
    expect(counts(diagnosticLog(persisted, false).log.value)).toEqual(expected);

    // Revalidate untrusted rows, including an already masked legacy value.
    const edited = [
      ...invalid.map((plannedLegs) => ({ event, plannedLegs })),
      { event, routeLegs: "[REDACTED_PHONE]" },
      { event: "unknown_event", plannedLegs: 10 },
      { event: "game_session", plannedLegs: 10 },
    ];
    const text = edited.map((row) => JSON.stringify(row)).join("\n");
    expect(diagnosticLog(text, false).log.value).not.toMatch(/plannedLegs|routeLegs|PRIVATE/u);
    for (const name of [event, "unknown_event", "game_session"]) {
      const other = await logPath();
      await new SafeLogger(other).info(name, { routeLegs: 10, tel: "PRIVATE", phone: 10 });
      const marker = "[REDACTED_PHONE]";
      expect(JSON.parse(await readFile(other, "utf8"))).toMatchObject({
        routeLegs: marker,
        tel: marker,
        phone: marker,
      });
    }
  });

  it("bounds the companion log and all four histories across concurrent instances", async () => {
    expect(COMPANION_LOG_RETAINED_FILES).toBe(5);
    expect(COMPANION_LOG_MAX_BYTES).toBe(5 * 1024 * 1024);
    const dir = await mkdtemp(join(tmpdir(), "whitelily-rotation-"));
    const path = join(dir, "companion.log");
    const writers = [
      new SafeLogger(path, { maxBytes: 155 }),
      new SafeLogger(path, { maxBytes: 155 }),
    ];
    await Promise.all(
      Array.from({ length: 12 }, (_, counter) =>
        writers[counter % 2]!.info("mining_scan", {
          counter,
          chat: "private chat",
          email: "user@example.invalid",
        }),
      ),
    );
    expect((await readdir(dir)).sort()).toEqual([
      "companion.log",
      "companion.log.1",
      "companion.log.2",
      "companion.log.3",
      "companion.log.4",
    ]);
    for (let i = 0; i < 5; i++) {
      const name = i === 0 ? path : path + "." + i;
      const raw = await readFile(name, "utf8");
      expect(raw.endsWith("\n")).toBe(true);
      expect(raw).not.toContain("private chat");
      expect(raw).not.toContain("user@example.invalid");
      expect((await stat(name)).size).toBeLessThanOrEqual(155);
      expect(JSON.parse(raw)).toMatchObject({ event: "mining_scan", counter: 11 - i });
    }
  });
  it("rotates by UTF-8 bytes, preserves exact fits and refuses oversize lines without rotation", async () => {
    const path = await logPath();
    const fields = { note: "白百合" };
    const bytes = Buffer.byteLength(
      JSON.stringify({ ...fields, at: new Date().toISOString(), level: "info", event: "ore" }) +
        "\n",
    );
    const logger = new SafeLogger(path, { maxBytes: bytes * 2, retainedFiles: 2 });
    await logger.info("ore", fields);
    await logger.info("ore", fields);
    const previous = await readFile(path, "utf8");
    expect(Buffer.byteLength(previous)).toBe(bytes * 2);
    await expect(logger.info("ore", { note: "白".repeat(bytes) })).rejects.toThrow(
      "log append failed",
    );
    expect(await readFile(path, "utf8")).toEqual(previous);
    await expect(stat(path + ".1")).rejects.toMatchObject({ code: "ENOENT" });
    await logger.info("ore", fields);
    expect(await readFile(path + ".1", "utf8")).toEqual(previous);
    expect((await stat(path)).size).toBe(bytes);
  });
  it("rejects untrusted log directories, hard links and linked histories before any write", async () => {
    const dir = await mkdtemp(join(tmpdir(), "whitelily-log-links-"));
    const outside = join(dir, "outside");
    await mkdir(outside);
    const secret = join(outside, "companion.log");
    await writeFile(secret, "untouched");
    const junction = join(dir, "junction");
    await symlink(outside, junction, "junction");
    await expect(new SafeLogger(join(junction, "companion.log")).info("test")).rejects.toThrow(
      "log append failed",
    );
    const path = join(dir, "companion.log");
    const logger = new SafeLogger(path, { maxBytes: 128 });
    await link(secret, path);
    await expect(logger.info("test")).rejects.toThrow("log append failed");
    await unlink(path);
    await writeFile(path, "x".repeat(128));
    await link(secret, path + ".4");
    await expect(logger.info("test")).rejects.toThrow("log append failed");
    expect(await readFile(path, "utf8")).toBe("x".repeat(128));
    await unlink(path + ".4");
    await logger.error("recovered");
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
      level: "error",
      event: "recovered",
    });
    expect(await readFile(secret, "utf8")).toBe("untouched");
  });
  it("redacts secrets and drops root full chat fields", async () => {
    const path = await logPath();
    const logger = new SafeLogger(path);
    await logger.info("turn_failed", {
      message: "玩家的完整消息",
      chat: "完整聊天转录",
      token: "sk-test-abcdefghijklmnopqrstuvwxyz123456",
      code: "quota_exhausted",
    });

    const output = await readFile(path, "utf8");
    expect(output).not.toContain("玩家的完整消息");
    expect(output).not.toContain("完整聊天转录");
    expect(output).not.toContain("sk-test-abcdefghijklmnopqrstuvwxyz123456");
    expect(output).toContain("[REDACTED_OPENAI_KEY]");
    expect(output).toContain("quota_exhausted");
  });

  it("drops nested chat and message fields while preserving safe context", async () => {
    const path = await logPath();
    const logger = new SafeLogger(path);
    await logger.error("tool_failed", {
      details: {
        message: "nested player message",
        CHAT: "nested transcript",
        code: "tool_timeout",
        retry: { raw_message: "deeper chat", attempt: 2 },
      },
      history: [{ Message: "array chat", code: "old_failure" }],
    });

    const output = await readFile(path, "utf8");
    expect(output).not.toContain("nested player message");
    expect(output).not.toContain("nested transcript");
    expect(output).not.toContain("deeper chat");
    expect(output).not.toContain("array chat");
    expect(output).toContain("tool_timeout");
    expect(output).toContain("old_failure");
  });

  it("redacts every retained string field and produces valid JSONL for both levels", async () => {
    const path = await logPath();
    const logger = new SafeLogger(path);
    await logger.info("state_changed", {
      note: "PASSWORD=hunter2",
      nested: { email: "player@example.invalid" },
      values: ["phone=13800138000", "safe"],
    });
    await logger.error("connection_failed", { reason: "Bearer abcdefghijklmnopqrstuvwxyz.123456" });

    const lines = (await readFile(path, "utf8")).trim().split("\n");
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.level)).toEqual(["info", "error"]);
    expect(events.map((event) => event.event)).toEqual(["state_changed", "connection_failed"]);
    expect(lines.join("\n")).not.toContain("hunter2");
    expect(lines.join("\n")).not.toContain("player@example.invalid");
    expect(lines.join("\n")).not.toContain("13800138000");
    expect(lines.join("\n")).not.toContain("abcdefghijklmnopqrstuvwxyz.123456");
  });

  it("writes a valid safe line for circular, BigInt, array, and Error fields", async () => {
    const path = await logPath();
    const logger = new SafeLogger(path);
    const circular: { self?: unknown } = {};
    circular.self = circular;
    const error = Object.assign(new Error("raw error message"), { code: "E_SECRET" });

    await expect(
      logger.info("the player said a full chat message", {
        circular,
        count: 1n,
        values: [2n, error],
        error,
      }),
    ).resolves.toBeUndefined();

    const output = await readFile(path, "utf8");
    const event = JSON.parse(output) as Record<string, unknown>;
    expect(event.event).toBe("invalid_event");
    expect(output).not.toContain("the player said a full chat message");
    expect(output).not.toContain("raw error message");
    expect(event).toHaveProperty("count");
  });

  it("redacts nested JSON environment URLs without breaking JSONL", async () => {
    const path = await logPath();
    await new SafeLogger(path).info("config_loaded", {
      config: { DATABASE_URL: "postgres://player:db-password@localhost/world" },
      cache: { REDIS_URL: "redis://cache-user:redis-password@localhost:6379/0" },
    });

    const output = await readFile(path, "utf8");
    expect(() => JSON.parse(output)).not.toThrow();
    expect(output).not.toContain("db-password");
    expect(output).not.toContain("redis-password");
  });

  it("keeps repeated non-circular objects at each path", async () => {
    const path = await logPath();
    const shared = { code: "same_value" };
    await new SafeLogger(path).info("shared_context", { from: shared, to: shared });

    const event = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    expect(event.from).toEqual({ code: "same_value" });
    expect(event.to).toEqual({ code: "same_value" });
  });

  it("does not leak marker-bypassing secrets or empty-userinfo URLs", async () => {
    const path = await logPath();
    await new SafeLogger(path).info("credentials_seen", {
      nested: { TOKEN: "actual-secret [REDACTED] suffix" },
      endpoint: "redis://:redis-password@localhost:6379/0",
    });

    const output = await readFile(path, "utf8");
    expect(() => JSON.parse(output)).not.toThrow();
    expect(output).not.toContain("actual-secret");
    expect(output).not.toContain("redis-password");
  });

  it("does not leak marker-prefix or non-string sensitive values", async () => {
    const path = await logPath();
    await new SafeLogger(path).info("credentials_seen", {
      note: "TOKEN=[REDACTED]suffix actual-secret",
      TOKEN: { value: "actual-secret" },
      nested: { password: ["actual-secret"] },
    });

    const output = await readFile(path, "utf8");
    expect(() => JSON.parse(output)).not.toThrow();
    expect(output).not.toContain("actual-secret");
  });

  it("fully redacts token68 and URI userinfo credential forms", async () => {
    const path = await logPath();
    await new SafeLogger(path).info("credentials_seen", {
      bearerShort: "Authorization: Bearer abc+def==",
      bearerPlus: "Bearer abcdefghijklmnop+private==",
      bearerSlash: "authorization: bearer abcdefghijklmnop/private=",
      firstEndpoint: "https://opaque-access-token@example.invalid/world",
      secondEndpoint: "redis://cache-user%3Aprivate-password@example.invalid/0",
      thirdEndpoint: "https://first-private@second-private:password@[::1]/world",
    });

    const output = await readFile(path, "utf8");
    expect(() => JSON.parse(output)).not.toThrow();
    for (const sensitive of [
      "abc+def==",
      "+private==",
      "/private=",
      "opaque-access-token",
      "cache-user%3Aprivate-password",
      "first-private",
      "second-private:password",
    ]) {
      expect(output).not.toContain(sensitive);
    }
    expect(output).toContain("[REDACTED_TOKEN]");
    expect(output).toContain("[REDACTED_URI_CREDENTIALS]");
  });

  it("redacts local paths from retained structured fields without dropping safe data", async () => {
    const path = await logPath();
    await new SafeLogger(path).error("filesystem_failed", {
      windows: String.raw`ENOENT opening C:\Users\Owner\AppData\Local\White Lily\state.json`,
      unc: String.raw`failed at \\workstation\Owner Share\private\audit.jsonl`,
      unix: "permission denied at /home/owner/.whitelily/private.log",
      counter: 7,
      reason: "audit_write_failed",
    });

    const output = await readFile(path, "utf8");
    const event = JSON.parse(output) as Record<string, unknown>;
    for (const sensitive of [
      String.raw`C:\Users\Owner\AppData\Local\White Lily`,
      String.raw`\\workstation\Owner Share`,
      "/home/owner",
    ]) {
      expect(output).not.toContain(sensitive);
    }
    expect(output).toContain("[REDACTED_PATH]");
    expect(event).toMatchObject({ counter: 7, reason: "audit_write_failed" });
  });
});
