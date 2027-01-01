import { createHash, randomBytes } from "node:crypto";
import {
  isJavaRelease,
  supportsMinecraftVersion,
} from "../../../../src/minecraft/javaCompatibility.js";
import {
  FIXED_PROBE_TIMEOUT_MS,
  isValidListenerCreatedAt,
  runFixedJavaIdentityProbe,
  type Pcl2ProbeDiagnosticCode,
  runFixedJavaListenerProbe,
  type FixedJavaListenerProbeResult,
  type JavaListenerProbeRecord,
} from "./fixedWindowsProbe.js";
import {
  isSameLanObservation,
  isSameListener,
  LanCandidateStore,
  type LanCandidate,
  type LanObservation,
} from "./lanCandidateStore.js";

export type { LanCandidate };

export interface ConfirmedConnectionProof {
  readonly nonce: string;
  readonly port: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface ConfiguredConnectionResult {
  readonly status: "configured";
  readonly port: number;
  readonly confirmedAt: number;
}

export interface ConfirmedLanSession {
  readonly status: "confirmed";
  readonly port: number;
  readonly version: string;
  readonly confirmedAt: number;
}

type MonitorDiagnostic = (
  event: "LAN_PROBE_RETRY" | "LAN_PROBE_FAILED" | "LAN_LISTENER_CHANGED",
  code?: Pcl2ProbeDiagnosticCode,
) => void;

export interface LanDetectorOptions {
  readonly verifyProtocol?: (port: number, version: string) => Promise<boolean>;
  readonly identityProbe?: (timeoutMs: number) => Promise<FixedJavaListenerProbeResult>;
  readonly diagnostic?: MonitorDiagnostic;
  readonly probe?: () => Promise<FixedJavaListenerProbeResult>;
  readonly now?: () => number;
  readonly idFactory?: () => string;
  readonly nonceFactory?: () => string;
}

const CONFIRMATION_PROOF_TTL_MS = 10_000;

export class LanDetector {
  readonly #verifyProtocol: LanDetectorOptions["verifyProtocol"];
  readonly #probe: () => Promise<FixedJavaListenerProbeResult>;
  readonly #identityProbe: (timeoutMs: number) => Promise<FixedJavaListenerProbeResult>;
  readonly #diagnostic: MonitorDiagnostic;
  readonly #now: () => number;
  readonly #nonceFactory: () => string;
  readonly #store: LanCandidateStore;
  #confirmedObservation: LanObservation | undefined;
  #operationTail: Promise<void> = Promise.resolve();
  #stopped = false;

  constructor(options: LanDetectorOptions = {}) {
    // The production probe always requires a LAN protocol verifier. A test
    // double may supply its own preverified observations without network I/O.
    this.#verifyProtocol =
      options.verifyProtocol ?? (options.probe ? undefined : async () => false);
    this.#probe = options.probe ?? runFixedJavaListenerProbe;
    this.#identityProbe = options.identityProbe ?? options.probe ?? runFixedJavaIdentityProbe;
    this.#diagnostic = (...args) => {
      try {
        options.diagnostic?.(...args);
      } catch {
        // Diagnostics cannot prevent revocation or prolong the verification budget.
      }
    };
    this.#now = options.now ?? Date.now;
    this.#nonceFactory =
      options.nonceFactory ?? (() => `proof_${randomBytes(18).toString("base64url")}`);
    this.#store = new LanCandidateStore({
      now: this.#now,
      ...(options.idFactory ? { idFactory: options.idFactory } : {}),
    });
  }

  detectLanCandidates(): Promise<readonly LanCandidate[]> {
    return this.#serialize(async () => {
      this.#assertRunning();
      const result = await this.#probe();
      this.#assertRunning();
      return this.#store.refresh(normalizeProbeRecords(result.records));
    });
  }

  confirmLanCandidate(
    candidateId: string,
    applyProof: (
      proof: ConfirmedConnectionProof,
      lanSessionFingerprint?: string,
    ) => Promise<ConfiguredConnectionResult>,
  ): Promise<ConfirmedLanSession> {
    return this.#serialize(async () => {
      this.#assertRunning();
      const candidate = this.#store.resolve(candidateId);
      if (!candidate) throw new Error("LAN_CANDIDATE_EXPIRED");
      if (!supportsMinecraftVersion(candidate.version))
        throw new Error("MINECRAFT_VERSION_UNVERIFIED");
      const observations = normalizeProbeRecords((await this.#probe()).records);
      this.#assertRunning();
      const current = observations.find((observation) =>
        isSameLanObservation(observation, candidate),
      );
      if (!current) {
        this.#store.clear();
        throw new Error("LAN_CANDIDATE_CHANGED");
      }
      const consumed = this.#store.consume(candidateId, current);
      if (!consumed) throw new Error("LAN_CANDIDATE_EXPIRED");
      if (this.#verifyProtocol) {
        let verified = false;
        try {
          verified = (await this.#verifyProtocol(consumed.port, consumed.version)) === true;
        } catch {
          // Never expose raw server text or transport details to the renderer.
        }
        this.#assertRunning();
        if (!verified) throw new Error("MINECRAFT_VERSION_UNVERIFIED");
      }
      const issuedAt = this.#safeNow();
      if (issuedAt < consumed.observedAt || issuedAt >= consumed.expiresAt) {
        throw new Error("LAN_CANDIDATE_EXPIRED");
      }
      const nonce = this.#nonceFactory();
      if (!/^[A-Za-z0-9_-]{16,64}$/u.test(nonce)) throw new Error("LAN_CONFIRMATION_FAILED");
      const proof = Object.freeze({
        nonce,
        port: consumed.port,
        issuedAt,
        expiresAt: Math.min(consumed.expiresAt, issuedAt + CONFIRMATION_PROOF_TTL_MS),
      });
      const configured = current.listenerFingerprint
        ? await applyProof(proof, current.listenerFingerprint)
        : await applyProof(proof);
      this.#assertRunning();
      if (
        configured.status !== "configured" ||
        configured.port !== consumed.port ||
        configured.confirmedAt < issuedAt ||
        configured.confirmedAt >= proof.expiresAt
      ) {
        throw new Error("LAN_CONFIRMATION_FAILED");
      }
      if (!this.#store.retainConfirmedProof(proof, current)) {
        throw new Error("LAN_CONFIRMATION_FAILED");
      }
      this.#confirmedObservation = Object.freeze({ ...current });
      return Object.freeze({
        status: "confirmed",
        port: consumed.port,
        version: consumed.version,
        confirmedAt: configured.confirmedAt,
      });
    });
  }

  validateConfirmedSession(): Promise<boolean> {
    return this.#serialize(async () => {
      this.#assertRunning();
      const confirmed = this.#confirmedObservation;
      if (!confirmed) return false;
      const deadline = performance.now() + FIXED_PROBE_TIMEOUT_MS;
      let result = await this.#readIdentity(FIXED_PROBE_TIMEOUT_MS);
      this.#assertRunning();
      const code = result?.diagnostic?.code;
      // A successful but different observation is final. An early transport error can
      // be retried only if the original socket had a verifiable creation time.
      if (
        confirmed.listenerFingerprint &&
        result?.records.length === 0 &&
        (code === "PROBE_FAILED" || code === "TIMED_OUT") &&
        performance.now() < deadline
      ) {
        this.#diagnostic("LAN_PROBE_RETRY", code);
        result = await this.#readIdentity(Math.floor(deadline - performance.now()));
        this.#assertRunning();
      }
      if (
        result &&
        !result.diagnostic &&
        performance.now() < deadline &&
        normalizeProbeRecords(result.records).some(
          (observation) =>
            // The lightweight monitor deliberately omits launch metadata.
            isSameListener(observation, confirmed) &&
            (observation.version === "unknown" || observation.version === confirmed.version),
        )
      )
        return true;

      this.#confirmedObservation = undefined;
      this.#store.clear();
      if (!result || result.diagnostic)
        this.#diagnostic("LAN_PROBE_FAILED", result?.diagnostic?.code ?? "PROBE_FAILED");
      else if (performance.now() >= deadline) this.#diagnostic("LAN_PROBE_FAILED", "TIMED_OUT");
      else this.#diagnostic("LAN_LISTENER_CHANGED");
      return false;
    });
  }

  async #readIdentity(timeoutMs: number): Promise<FixedJavaListenerProbeResult | undefined> {
    const timeout = { records: [], diagnostic: { code: "TIMED_OUT" } } as const;
    if (timeoutMs < 1) return timeout;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        new Promise<FixedJavaListenerProbeResult>((resolve) => {
          timer = setTimeout(() => resolve(timeout), timeoutMs);
        }),
        this.#identityProbe(timeoutMs),
      ]);
    } catch {
      // Only classified transient failures are eligible for a second probe.
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Main-process-only, non-consuming authority for component inspection. */
  inspectCandidate(candidateId: string): Promise<JavaSession> {
    return this.#serialize(async () => {
      this.#assertRunning();
      const candidate = this.#store.resolve(candidateId);
      if (!candidate) throw new Error("LAN_CANDIDATE_EXPIRED");
      const current = normalizeProbeRecords((await this.#probe()).records).find((observation) =>
        isSameLanObservation(observation, candidate),
      );
      this.#assertRunning();
      if (!current) throw new Error("LAN_CANDIDATE_CHANGED");
      return javaSession(current);
    });
  }

  /** Main-process-only proof validation for bound-world authorization. */
  isCurrentConfirmedProof(proof: ConfirmedConnectionProof): boolean {
    return this.#store.isCurrentConfirmedProof(proof);
  }

  redeemConfirmedProof(proof: ConfirmedConnectionProof): Promise<JavaSession> {
    return this.#serialize(async () => {
      this.#assertRunning();
      const retained = this.#store.currentConfirmedObservation(proof);
      if (!retained) throw new Error("LAN_CONFIRMATION_FAILED");
      const current = normalizeProbeRecords((await this.#probe()).records).find((observation) =>
        isSameLanObservation(observation, retained),
      );
      this.#assertRunning();
      if (!current) {
        this.#confirmedObservation = undefined;
        this.#store.clear();
        throw new Error("LAN_CONFIRMATION_FAILED");
      }
      if (!this.#store.redeemCurrentConfirmedProof(proof)) {
        throw new Error("LAN_CONFIRMATION_FAILED");
      }
      return javaSession(current);
    });
  }

  stop(): void {
    this.#stopped = true;
    this.#store.clear();
    this.#confirmedObservation = undefined;
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.#operationTail.then(operation);
    this.#operationTail = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  #assertRunning(): void {
    if (this.#stopped) throw new Error("LAN_DETECTOR_STOPPED");
  }

  #safeNow(): number {
    const now = this.#now();
    if (!Number.isSafeInteger(now) || now < 0) throw new Error("LAN_CLOCK_INVALID");
    return now;
  }
}

type JavaSession = Omit<LanObservation, "listenerFingerprint">;

function javaSession({ port, pid, processStartedAt, version }: LanObservation): JavaSession {
  return Object.freeze({ port, pid, processStartedAt, version });
}

function normalizeProbeRecords(
  records: readonly JavaListenerProbeRecord[],
): readonly LanObservation[] {
  const observations: LanObservation[] = [];
  for (const record of records) {
    if (
      !(
        record.localAddress === "127.0.0.1" ||
        record.localAddress === "::1" ||
        record.localAddress === "0.0.0.0" ||
        record.localAddress === "::"
      ) ||
      !(record.processName === "java.exe" || record.processName === "javaw.exe") ||
      !Number.isSafeInteger(record.localPort) ||
      record.localPort < 1 ||
      record.localPort > 65_535 ||
      !Number.isSafeInteger(record.pid) ||
      record.pid < 1 ||
      !Number.isSafeInteger(record.processStartedAt) ||
      record.processStartedAt < 1
    ) {
      continue;
    }
    // One JVM can reopen the same port for a different world. Without a
    // listener creation time, the connection cannot authorize position reuse.
    const listenerFingerprint = isValidListenerCreatedAt(
      record.listenerCreatedAt,
      record.processStartedAt,
    )
      ? createHash("sha256")
          .update(
            JSON.stringify([
              record.pid,
              record.processStartedAt,
              record.localPort,
              record.listenerCreatedAt,
            ]),
          )
          .digest("base64url")
      : undefined;
    observations.push(
      Object.freeze({
        port: record.localPort,
        pid: record.pid,
        processStartedAt: record.processStartedAt,
        ...(listenerFingerprint ? { listenerFingerprint } : {}),
        version: record.version && isJavaRelease(record.version) ? record.version : "unknown",
      }),
    );
  }
  // Conflicting rows for a dual-stack listener must not let address order select the version.
  const versions = new Map<string, string>();
  const key = (o: LanObservation) => o.pid + ":" + o.processStartedAt + ":" + o.port;
  for (const row of observations) {
    const previous = versions.get(key(row));
    versions.set(key(row), previous && previous !== row.version ? "unknown" : row.version);
  }
  return Object.freeze(
    observations.map((row) =>
      versions.get(key(row)) === row.version ? row : Object.freeze({ ...row, version: "unknown" }),
    ),
  );
}
