import type { ModelReason } from "./modelIssue.js";
export interface CodexTurnResult {
  threadId: string;
  turnId: string;
  text: string;
  status: "completed" | "failed" | "interrupted";
  failureKind?: "server_overloaded" | "usage_limit" | "other";
  modelReason?: ModelReason;
}

/** Account-bound, read-only recovery evidence; contains no authentication material. */
export interface CodexUsageRecoveryProbe {
  canCheck?(): boolean;
  isCurrent(): boolean;
  readAvailable(): Promise<boolean>;
}

/** Local, tool-free requests only. Intermediate prompts and replies are private to this turn. */
export type LocalFollowUp = (
  complete: (prompt: string) => Promise<string>,
  repairSpeech?: (prompt: string) => Promise<string>,
) => Promise<string>;

export interface CodexPort {
  captureUsageRecovery?(): CodexUsageRecoveryProbe | undefined;
  start(): Promise<void>;
  listModels(): Promise<string[]>;
  validateModelSelection(selection: { modelId: string; reasoningEffort: string }): Promise<boolean>;
  startThread(input: {
    cwd: string;
    model: string;
    reasoningEffort: string;
    toolAccess?: "none" | "minecraft";
  }): Promise<string>;
  sendTurn(
    threadId: string,
    text: string,
    onStarted?: (turnId: string) => void,
    localFollowUp?: LocalFollowUp,
  ): Promise<CodexTurnResult>;
  interrupt(threadId: string, turnId: string): Promise<void>;
  closeThread(threadId: string): Promise<void>;
  stop(): Promise<void>;
}
