import { execFile as nodeExecFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, win32 } from "node:path";
import { promisify } from "node:util";
import { loadConfig } from "../../../../src/config/loadConfig.js";
import type { ConfirmedWorldBinding } from "../../../../src/world/worldProfileStore.js";
import type { ConfirmedConnectionProof, LanDetector } from "./lanDetector.js";
import type { LanObservation } from "./lanCandidateStore.js";
import { prismEvidenceScript, resolveTrustedWindowsPowerShell } from "./fixedWindowsProbe.js";
import { assertWindowsPathsAreOrdinary } from "./windowsReparseProbe.js";

export { assertWindowsPathsAreOrdinary } from "./windowsReparseProbe.js";

const execFile = promisify(nodeExecFile);
const MAX_JAVA_PROCESS_SNAPSHOT_BYTES = 1_048_576;
const JAVA_PROCESS_SNAPSHOT_TIMEOUT_MS = 10_000;
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

export interface JavaProcessSnapshot {
  readonly pid: number;
  readonly processStartedAt: number;
  readonly executablePath: string;
  readonly commandLine: string;
}

export type JavaProcessSnapshotExecFile = (
  file: string,
  args: readonly string[],
  options: {
    readonly encoding: "buffer";
    readonly maxBuffer: number;
    readonly shell: false;
    readonly timeout: number;
    readonly windowsHide: true;
  },
) => Promise<{ readonly stdout: Buffer }>;

export interface WorldBindingAuthorityOptions {
  configPath: string;
  lanDetector: Pick<LanDetector, "redeemConfirmedProof">;
  readJavaProcessSnapshot?: (pid: number) => Promise<JavaProcessSnapshot>;
  resolveInstancePath?: (snapshot: JavaProcessSnapshot) => Promise<string>;
  /** Main-process-only child-boundary port; production composition uses the fixed default. */
  snapshotExecFile?: JavaProcessSnapshotExecFile;
}

export interface ResolvedJavaInstance {
  readonly canonicalInstancePath: string;
  readonly javaSession: Readonly<LanObservation>;
  readonly snapshot: Readonly<JavaProcessSnapshot>;
  /** Private, read-only component evidence. Never passed to the renderer or the child. */
  readonly prism?: Readonly<{ loaderPath: string | null; loaderVersion: string | null }>;
}

/** Main-process-only authority derivation. Neither path nor owner enters IPC input. */
export class WorldBindingAuthority {
  readonly #configPath: string;
  readonly #lanDetector: Pick<LanDetector, "redeemConfirmedProof">;
  readonly #readJavaProcessSnapshot: (pid: number) => Promise<JavaProcessSnapshot>;
  readonly #resolveInstancePath: (snapshot: JavaProcessSnapshot) => Promise<string>;
  readonly #snapshotExecFile: JavaProcessSnapshotExecFile;

  constructor(options: WorldBindingAuthorityOptions) {
    this.#configPath = options.configPath;
    this.#lanDetector = options.lanDetector;
    const snapshotExecFile: JavaProcessSnapshotExecFile = options.snapshotExecFile ?? execFile;
    this.#snapshotExecFile = snapshotExecFile;
    this.#readJavaProcessSnapshot =
      options.readJavaProcessSnapshot ?? ((pid) => readJavaProcessSnapshot(pid, snapshotExecFile));
    this.#resolveInstancePath = options.resolveInstancePath ?? resolveJavaGameDirectory;
  }

  async redeem(proof: ConfirmedConnectionProof): Promise<ConfirmedWorldBinding> {
    const session = await this.#lanDetector.redeemConfirmedProof(proof);
    const [config, instance] = await Promise.all([
      loadConfig(this.#configPath),
      this.resolveJavaInstance(session),
    ]);
    return Object.freeze({
      canonicalInstancePath: instance.canonicalInstancePath,
      javaSession: instance.javaSession,
      ownerUsername: config.minecraft.ownerUsername,
      proof: { ...proof },
    });
  }

  /** Main-process-only Java identity and canonical game-directory derivation. */
  async resolveJavaInstance(observation: LanObservation): Promise<ResolvedJavaInstance> {
    const snapshot = await this.#readJavaProcessSnapshot(observation.pid);
    assertExactJavaSession(snapshot, observation);
    const prism = snapshot.commandLine.includes("org.prismlauncher.EntryPoint")
      ? await inspectPrismInstance(snapshot, observation.version, this.#snapshotExecFile)
      : undefined;
    const canonicalInstancePath = prism?.path ?? (await this.#resolveInstancePath(snapshot));
    // A process can exit and its PID be reused while resolving a filesystem path.
    // Re-read the complete process identity before derived authority leaves main.
    const revalidated = await this.#readJavaProcessSnapshot(observation.pid);
    assertExactJavaSession(revalidated, observation);
    if (!sameJavaSnapshot(snapshot, revalidated)) {
      throw new Error("Java process identity changed while resolving the Minecraft instance path");
    }
    await prism?.revalidate();
    return Object.freeze({
      canonicalInstancePath,
      ...(prism && { prism: prism.loader }),
      javaSession: Object.freeze({ ...observation }),
      snapshot: Object.freeze({ ...snapshot }),
    });
  }
}

function assertExactJavaSession(
  snapshot: JavaProcessSnapshot,
  session: { pid: number; processStartedAt: number },
): void {
  if (
    snapshot.pid !== session.pid ||
    snapshot.processStartedAt !== session.processStartedAt ||
    !isJavaExecutable(snapshot.executablePath) ||
    snapshot.commandLine.length === 0
  ) {
    throw new Error("redeemed LAN session no longer identifies the same Java process");
  }
}

function sameJavaSnapshot(left: JavaProcessSnapshot, right: JavaProcessSnapshot): boolean {
  return (
    left.pid === right.pid &&
    left.processStartedAt === right.processStartedAt &&
    left.executablePath === right.executablePath &&
    left.commandLine === right.commandLine
  );
}

function isJavaExecutable(executablePath: string): boolean {
  const filename = basename(executablePath).toLowerCase();
  return filename === "java.exe" || filename === "javaw.exe";
}

async function readJavaProcessSnapshot(
  pid: number,
  snapshotExecFile: JavaProcessSnapshotExecFile = execFile,
): Promise<JavaProcessSnapshot> {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("invalid Java process id");
  const command = [
    "$WhiteLilyUtf8NoBom = [System.Text.UTF8Encoding]::new($false)",
    "[Console]::OutputEncoding = $WhiteLilyUtf8NoBom",
    "$OutputEncoding = $WhiteLilyUtf8NoBom",
    "$p = Get-CimInstance Win32_Process -Filter 'ProcessId = " + pid + "'",
    "if ($null -eq $p) { exit 3 }",
    "$started = [DateTimeOffset](Get-Process -Id $p.ProcessId).StartTime.ToUniversalTime()",
    "[pscustomobject]@{pid=$p.ProcessId;processStartedAt=$started.ToUnixTimeMilliseconds();executablePath=$p.ExecutablePath;commandLine=$p.CommandLine}|ConvertTo-Json -Compress",
  ].join("; ");
  let stdout: Buffer;
  try {
    ({ stdout } = await snapshotExecFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {
        encoding: "buffer",
        maxBuffer: MAX_JAVA_PROCESS_SNAPSHOT_BYTES,
        shell: false,
        timeout: JAVA_PROCESS_SNAPSHOT_TIMEOUT_MS,
        windowsHide: true,
      },
    ));
  } catch {
    throw new Error("Java process snapshot unavailable");
  }
  if (!Buffer.isBuffer(stdout)) throw new Error("invalid Java process snapshot encoding");
  return parseJavaProcessSnapshotOutput(stdout);
}

export function parseJavaProcessSnapshotOutput(output: Uint8Array): JavaProcessSnapshot {
  const parsed = parseSnapshotRecord(output);
  return Object.freeze({
    pid: parsed.pid,
    processStartedAt: parsed.processStartedAt,
    executablePath: parsed.executablePath,
    commandLine: parsed.commandLine,
  });
}

function parseSnapshotRecord(output: Uint8Array): JavaProcessSnapshot & Record<string, unknown> {
  if (output.byteLength < 1 || output.byteLength > MAX_JAVA_PROCESS_SNAPSHOT_BYTES) {
    throw new Error("invalid Java process snapshot");
  }
  if (output[0] === 0xef && output[1] === 0xbb && output[2] === 0xbf) {
    throw new Error("invalid Java process snapshot encoding");
  }
  let decoded: string;
  try {
    decoded = strictUtf8Decoder.decode(output);
  } catch {
    throw new Error("invalid Java process snapshot encoding");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    throw new Error("invalid Java process snapshot");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !Number.isSafeInteger((parsed as { pid?: unknown }).pid) ||
    !Number.isSafeInteger((parsed as { processStartedAt?: unknown }).processStartedAt) ||
    typeof (parsed as { executablePath?: unknown }).executablePath !== "string" ||
    typeof (parsed as { commandLine?: unknown }).commandLine !== "string"
  ) {
    throw new Error("invalid Java process snapshot");
  }
  return parsed as JavaProcessSnapshot & Record<string, unknown>;
}

// Prism supplies game arguments over stdin. Only a second, independently verified
// view of the same live JVM can identify the instance; never accept a renderer path.
async function inspectPrismInstance(
  snapshot: JavaProcessSnapshot,
  version: string,
  run: JavaProcessSnapshotExecFile,
) {
  const invalid = () => new Error("MINECRAFT_PRISM_INSTANCE_UNVERIFIED");
  try {
    const powershell = await resolveTrustedWindowsPowerShell();
    if (!powershell || process.platform !== "win32" || snapshot.commandLine.includes("--gameDir")) {
      throw invalid();
    }
    const { stdout } = await run(
      powershell,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", prismEvidenceScript(snapshot.pid)],
      {
        encoding: "buffer",
        maxBuffer: MAX_JAVA_PROCESS_SNAPSHOT_BYTES,
        shell: false,
        timeout: JAVA_PROCESS_SNAPSHOT_TIMEOUT_MS,
        windowsHide: true,
      },
    );
    const evidence = parseSnapshotRecord(stdout);
    const { natives, loaderPath, loaderVersion } = evidence;
    if (
      !sameJavaSnapshot(snapshot, evidence) ||
      evidence.version !== version ||
      !ordinaryDrivePath(natives) ||
      basename(natives).toLowerCase() !== "natives" ||
      (loaderPath !== null && !ordinaryDrivePath(loaderPath)) ||
      (loaderVersion !== null &&
        (typeof loaderVersion !== "string" || !/^\d+\.\d+\.\d+$/u.test(loaderVersion))) ||
      (loaderPath === null) !== (loaderVersion === null)
    ) {
      throw invalid();
    }
    const root = dirname(natives);
    const before = await prismLayout(root);
    return {
      path: before.path,
      loader: Object.freeze({ loaderPath, loaderVersion }),
      async revalidate() {
        try {
          const after = await prismLayout(root);
          if (before.path !== after.path || before.identity !== after.identity) throw invalid();
        } catch {
          throw invalid();
        }
      },
    };
  } catch {
    // PowerShell errors or filesystem failures can contain account names and private paths.
    throw invalid();
  }
}

function ordinaryDrivePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 1024 &&
    /^[a-z]:\\/iu.test(value) &&
    win32.normalize(value) === value &&
    !/[:*?"<>|\u0000-\u001f\u007f]/u.test(value.slice(2)) &&
    !value.split("\\").some((part) => /[. ]$/u.test(part))
  );
}

async function prismLayout(root: string) {
  // Old instances may use .minecraft. Never guess when both names are present.
  const pack = join(root, "mmc-pack.json");
  await assertWindowsPathsAreOrdinary([root, pack]);
  const candidates: string[] = [];
  const identities: string[] = [];
  for (const path of [
    root,
    pack,
    join(root, "natives"),
    join(root, "minecraft"),
    join(root, ".minecraft"),
  ]) {
    const info = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" && path !== root && path !== pack) return undefined;
      throw error;
    });
    // Recent game libraries can leave the native directory uncreated.
    if (!info) continue;
    if (
      info.isSymbolicLink() ||
      !info.ino ||
      (path === pack ? !info.isFile() || info.nlink !== 1n : !info.isDirectory())
    ) {
      throw new Error("Invalid Prism instance");
    }
    identities.push(
      [info.dev, info.ino, info.birthtimeNs, path === pack ? info.mtimeNs : 0n].join(":"),
    );
    if (path !== root && path !== pack && basename(path) !== "natives") candidates.push(path);
    await assertWindowsPathsAreOrdinary([path]);
    if (!samePath(await realpath(path), path)) throw new Error("Invalid Prism path");
  }
  if (candidates.length !== 1) throw new Error("Ambiguous Prism game directory");
  return { path: candidates[0]!, identity: identities.join("|") };
}

async function resolveJavaGameDirectory(snapshot: JavaProcessSnapshot): Promise<string> {
  const matches = [
    ...snapshot.commandLine.matchAll(/(?:^|\s)--gameDir(?:=|\s+)(?:"([^"]+)"|([^\s]+))(?=\s|$)/gu),
  ];
  const requested = matches[0]?.[1] ?? matches[0]?.[2];
  if (
    matches.length !== 1 ||
    !requested ||
    requested.includes("\u0000") ||
    !isAbsolute(requested)
  ) {
    throw new Error("Minecraft instance path is unavailable");
  }
  const resolved = resolve(requested);
  const metadata = await lstat(resolved);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error("Minecraft instance path is invalid");
  }
  await assertWindowsPathsAreOrdinary([resolved]);
  const canonical = await realpath(requested);
  if (!samePath(resolve(canonical), resolved)) {
    throw new Error("Minecraft instance path is invalid");
  }
  await assertWindowsPathsAreOrdinary([resolved]);
  return resolve(canonical);
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}
