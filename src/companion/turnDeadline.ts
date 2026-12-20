type Role = "intent" | "execution";
type Phase = "queue" | "model" | "tool" | "validation";

export function turnWaitMs(role: Role, remainingMs?: number): number {
  const ceiling = role === "intent" ? 20_000 : 45_000;
  if (remainingMs === undefined) return ceiling;
  return Number.isFinite(remainingMs) ? Math.max(0, Math.min(ceiling, remainingMs - 1000)) : 0;
}

/** Only the wait for the provider is timed here. Task and action deadlines stay armed. */
export class TurnDeadline {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private tools = 0;
  private phase: Phase = "queue";
  private at = Date.now();
  private readonly elapsed = { queue: 0, model: 0, tool: 0, validation: 0 };
  constructor(
    private readonly role: Role,
    private readonly expiresAt: number | undefined,
    private readonly expire: () => void,
  ) {}
  private account(next: Phase) {
    const now = Date.now();
    this.elapsed[this.phase] += Math.max(0, now - this.at);
    this.at = now;
    this.phase = next;
  }
  metrics() {
    if (!this.closed) this.account(this.phase);
    return {
      phase: this.phase,
      queuedMs: this.elapsed.queue,
      modelWaitMs: this.elapsed.model,
      toolMs: this.elapsed.tool,
    };
  }
  acknowledge() {
    if (!this.closed && this.phase === "queue") this.account("model");
  }
  start(): boolean {
    if (this.closed || this.tools > 0) return false;
    const ms = turnWaitMs(
      this.role,
      this.expiresAt === undefined ? undefined : this.expiresAt - Date.now(),
    );
    const timeout = () => {
      if (this.closed || this.tools > 0) return;
      this.close();
      this.expire();
    };
    if (ms === 0) {
      timeout();
      return false;
    }
    this.timer = setTimeout(timeout, ms);
    this.timer.unref?.();
    return true;
  }
  enterTool(): () => void {
    if (this.closed) return () => {};
    if (this.tools++ === 0) {
      clearTimeout(this.timer);
      this.account("tool");
    }
    let released = false;
    return () => {
      if (released || this.closed) return;
      released = true;
      if (--this.tools === 0) {
        this.account("model");
        this.start();
      }
    };
  }
  close(validating = false) {
    if (this.closed) return;
    this.account(validating ? "validation" : this.phase);
    this.closed = true;
    clearTimeout(this.timer);
  }
}
