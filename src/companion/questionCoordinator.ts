import { randomUUID } from "node:crypto";
import { z } from "zod";

export const questionPurposeSchema = z.enum([
  "location_hint",
  "material_help",
  "target_clarification",
]);
const instant = z.number().nonnegative().int().safe();
export const questionInputSchema = z.strictObject({
  goalId: z.string().min(1).max(160),
  ownerRevision: instant,
  worldGeneration: instant,
  openedAt: instant,
  originalDeadline: instant,
  purpose: questionPurposeSchema,
  question: z.string().min(1).max(240),
});
export type QuestionInput = z.infer<typeof questionInputSchema>;
export interface QuestionView extends QuestionInput {
  id: string;
  expiresAt: number;
  status: "pending" | "answered" | "expired" | "invalidated";
}
export interface TrustedQuestionAnswer {
  questionId: string;
  ownerRevision: number;
  worldGeneration: number;
  receivedAt: number;
  kind: "answer" | "stop" | "replace_goal" | "chat" | "permission_decision" | "ambiguous";
}
export interface AnswerDecision {
  resume: boolean;
  reasonCode: string | null;
}

/** A high-level coordination ticket, never an authentication or action lease. */
export class QuestionCoordinator {
  private current: QuestionView | null = null;
  private timer: unknown;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, delay: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  constructor(
    private readonly dependencies: {
      now?: () => number;
      setTimer?: (callback: () => void, delay: number) => unknown;
      clearTimer?: (timer: unknown) => void;
      onExpired?: () => void;
    } = {},
  ) {
    this.now = dependencies.now ?? Date.now;
    this.setTimer = dependencies.setTimer ?? setTimeout;
    this.clearTimer =
      dependencies.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }
  open(raw: QuestionInput): QuestionView {
    if (this.snapshot()?.status === "pending") throw new Error("QUESTION_ALREADY_PENDING");
    const input = questionInputSchema.parse(raw);
    if (input.openedAt > this.now()) throw new Error("QUESTION_TIME_INVALID");
    const expiresAt = Math.min(input.openedAt + 300000, input.originalDeadline);
    if (expiresAt <= this.now() || expiresAt <= input.openedAt)
      throw new Error("QUESTION_DEADLINE_EXPIRED");
    const question: QuestionView = { ...input, id: randomUUID(), expiresAt, status: "pending" };
    this.current = question;
    try {
      this.timer = this.setTimer(
        () => {
          if (this.current?.id !== question.id || this.current.status !== "pending") return;
          this.expire();
        },
        Math.max(0, expiresAt - this.now()),
      );
    } catch (error) {
      this.current = null;
      throw error;
    }
    return structuredClone(question);
  }
  answer(input: TrustedQuestionAnswer): AnswerDecision {
    const q = this.snapshot();
    if (!q || q.status !== "pending" || input.questionId !== q.id)
      return { resume: false, reasonCode: "QUESTION_NOT_PENDING" };
    if (input.ownerRevision !== q.ownerRevision || input.worldGeneration !== q.worldGeneration)
      return { resume: false, reasonCode: "QUESTION_AUTHORITY_CHANGED" };
    if (
      !Number.isSafeInteger(input.receivedAt) ||
      input.receivedAt < q.openedAt ||
      input.receivedAt > this.now() ||
      input.receivedAt >= q.expiresAt
    ) {
      return { resume: false, reasonCode: "QUESTION_ANSWER_OUTSIDE_WINDOW" };
    }
    if (input.kind === "stop" || input.kind === "replace_goal") {
      this.invalidate(input.kind);
      return { resume: false, reasonCode: "QUESTION_INVALIDATED" };
    }
    if (input.kind !== "answer") return { resume: false, reasonCode: "QUESTION_NEEDS_INFORMATION" };
    this.current!.status = "answered";
    this.clear();
    return { resume: true, reasonCode: null };
  }
  invalidate(_reason: string): void {
    if (this.current?.status === "pending") this.current.status = "invalidated";
    this.clear();
  }
  snapshot(): QuestionView | null {
    if (this.current?.status === "pending" && this.now() >= this.current.expiresAt) this.expire();
    return this.current ? structuredClone(this.current) : null;
  }
  private expire(): void {
    if (this.current?.status !== "pending") return;
    this.current.status = "expired";
    this.clear();
    try {
      this.dependencies.onExpired?.();
    } catch {
      /* Observers cannot resurrect expired tickets or escape the timer. */
    }
  }
  private clear(): void {
    if (this.timer !== undefined) {
      const timer = this.timer;
      this.timer = undefined;
      this.clearTimer(timer);
    }
  }
}
