import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { localMaxBytes } from "./localInferenceProtocol.js";

const aborted = () => new DOMException("Local generation aborted", "AbortError");
const unavailable = () => Error("LOCAL_MODEL_UNAVAILABLE");

function launch(temp: string) {
  const source = import.meta.url.endsWith(".ts");
  const file = new URL(
    source ? "./localInferenceWorker.ts" : "./localInferenceWorker.js",
    import.meta.url,
  );
  const env: NodeJS.ProcessEnv = {
    HOME: temp,
    USERPROFILE: temp,
    LOCALAPPDATA: temp,
    APPDATA: temp,
    TMP: temp,
    TEMP: temp,
    TSX_DISABLE_CACHE: "1",
    NODE_LLAMA_CPP_SKIP_DOWNLOAD: "true",
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
  };
  for (const key of [
    "WINDIR",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "COMSPEC",
    "PATHEXT",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "PROGRAMFILES",
    "PROGRAMDATA",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (env.SYSTEMROOT) env.PATH = join(env.SYSTEMROOT, "System32") + ";" + env.SYSTEMROOT;
  const execArgv = source ? ["--import", import.meta.resolve("tsx")] : [];
  const child = spawn(process.execPath, [...execArgv, fileURLToPath(file)], {
    cwd: dirname(process.execPath),
    windowsHide: true,
    env,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    serialization: "json",
  });
  return child;
}

type Pending = {
  id: number;
  finish: (error?: Error, result?: unknown) => void;
};

/** One request at a time over a private parent/child IPC pipe. */
class Session {
  readonly ready: Promise<void>;
  readonly exited: Promise<void>;
  private readonly child: ChildProcess;
  private pending: Pending | undefined;
  private closing = false;
  private running = false;
  private nextId = 0;

  constructor(directory: string, onExit: () => void) {
    const temp = mkdtempSync(join(tmpdir(), "whitelily-local-"));
    const cleanup = () => {
      try {
        rmSync(temp, { recursive: true, force: true });
      } catch {
        /* No prompt data is written here. */
      }
    };
    try {
      this.child = launch(temp);
    } catch {
      cleanup();
      throw unavailable();
    }
    const child = this.child;
    const kill = () => this.kill();
    process.once("exit", kill);
    // On Windows, explicitly disconnecting an IPC pipe can suppress "close"
    // after the OS has reported "exit". Spawn failures may only emit "close".
    this.exited = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.once("close", () => resolve());
    }).then(() => {
      this.closing = true;
      this.running = false;
      this.pending?.finish(unavailable());
      process.off("exit", kill);
      cleanup();
      onExit();
    });
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.kill();
        reject(unavailable());
      }, 90_000);
      child.once("error", kill);
      child.once("disconnect", () => {
        if (!this.closing) this.kill();
      });
      child.on("message", (reply: unknown) => {
        if (this.closing) return;
        if (!reply || typeof reply !== "object" || !("kind" in reply)) return this.kill();
        if (!this.running && reply.kind === "ready") {
          clearTimeout(timer);
          this.running = true;
          resolve();
          return;
        }
        const current = this.pending;
        if (!current || !("id" in reply) || reply.id !== current.id) return this.kill();
        if (reply.kind === "failed") current.finish(Error("LOCAL_MODEL_GENERATION"));
        else if (reply.kind === "result" && "value" in reply)
          current.finish(undefined, reply.value);
        else this.kill();
      });
      void this.exited.then(() => {
        clearTimeout(timer);
        reject(unavailable());
      });
      this.send({ kind: "open", directory });
    });
  }

  private send(packet: object) {
    try {
      this.child.send(packet, (error) => {
        if (error) this.kill();
      });
    } catch {
      this.kill();
    }
  }

  private kill() {
    this.closing = true;
    try {
      this.child.kill("SIGKILL");
    } catch {
      /* The IPC disconnect also terminates the worker. */
    }
    try {
      if (this.child.connected) this.child.disconnect();
    } catch {
      /* Already closed. */
    }
  }

  async complete(body: string, signal: AbortSignal) {
    if (signal.aborted) throw aborted();
    if (!this.running || this.closing) throw unavailable();
    if (this.pending) throw Error("LOCAL_MODEL_BUSY");
    if (typeof body !== "string" || Buffer.byteLength(body) > localMaxBytes)
      throw Error("LOCAL_MODEL_REQUEST");
    const id = ++this.nextId;
    return new Promise<unknown>((resolve, reject) => {
      let cancelled: Error | undefined;
      let grace: NodeJS.Timeout | undefined;
      const finish = (error?: Error, result?: unknown) => {
        if (this.pending?.id !== id) return;
        this.pending = undefined;
        clearTimeout(grace);
        clearTimeout(timeout);
        signal.removeEventListener("abort", cancel);
        if (cancelled || error) reject(cancelled ?? error);
        else resolve(result);
      };
      const interrupt = (error: Error) => {
        if (cancelled || this.pending?.id !== id) return;
        cancelled = error;
        this.send({ kind: "cancel", id });
        grace = setTimeout(() => {
          this.kill();
          finish(error);
        }, 1000);
      };
      const cancel = () => interrupt(aborted());
      const timeout = setTimeout(() => interrupt(Error("LOCAL_MODEL_TIMEOUT")), 120_000);
      this.pending = { id, finish };
      signal.addEventListener("abort", cancel, { once: true });
      this.send({ kind: "complete", body, id });
    });
  }

  get willExit(): boolean {
    return this.closing;
  }
  async close() {
    if (!this.closing) {
      this.closing = true;
      if (this.pending || !this.running) this.kill();
      else this.send({ kind: "stop" });
      this.pending?.finish(aborted());
    }
    let hard: NodeJS.Timeout | undefined;
    const grace = setTimeout(() => this.kill(), 2000);
    try {
      await Promise.race([
        this.exited,
        new Promise<never>((_, reject) => {
          hard = setTimeout(() => reject(unavailable()), 4000);
        }),
      ]);
    } finally {
      clearTimeout(grace);
      clearTimeout(hard);
    }
  }
}

export class LocalInference {
  private session: Session | undefined;
  private stopping: Promise<void> | undefined;
  private readonly directory: string;
  constructor(directory: string) {
    this.directory = directory;
  }

  async start(): Promise<void> {
    if (this.stopping) throw unavailable();
    if (this.session?.willExit) await this.stop();
    if (!this.session) {
      try {
        const current = new Session(this.directory, () => {
          if (this.session === current) this.session = undefined;
        });
        this.session = current;
      } catch {
        throw unavailable();
      }
    }
    await this.session.ready;
  }

  async complete(body: string, signal: AbortSignal): Promise<unknown> {
    if (signal.aborted) throw aborted();
    if (!this.session || this.stopping) throw unavailable();
    return this.session.complete(body, signal);
  }

  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.session) return;
    this.stopping = this.session.close().finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }
}
