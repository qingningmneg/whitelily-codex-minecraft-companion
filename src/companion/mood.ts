/**
 * A tiny affective state for the companion. It is deliberately not a simulation:
 * a valence (how she feels) and an energy (how lively she is) that move with
 * what happens to her and drift back to baseline with a half-life of 20 minutes.
 * It is in-memory only; a fresh runtime starts from the same calm baseline.
 */
export type MoodEventKind = "task_completed" | "task_failed" | "owner_stop" | "owner_message";

export interface MoodSnapshot {
  /** -1 (very down) .. 1 (very bright) */
  readonly valence: number;
  /** 0 (drained) .. 1 (lively) */
  readonly energy: number;
  /** Most recent causes, newest first. Bounded. */
  readonly causes: readonly MoodEventKind[];
}

export const MOOD_HALF_LIFE_MS = 20 * 60_000;
const BASELINE_VALENCE = 0.05;
const BASELINE_ENERGY = 0.6;

const valenceDeltas: Record<MoodEventKind, number> = {
  task_completed: 0.35,
  task_failed: -0.3,
  owner_stop: -0.15,
  owner_message: 0.06,
};

const energyDeltas: Record<MoodEventKind, number> = {
  task_completed: -0.08,
  task_failed: -0.12,
  owner_stop: -0.05,
  owner_message: 0.04,
};

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export class MoodTracker {
  #valence = BASELINE_VALENCE;
  #energy = BASELINE_ENERGY;
  #at: number;
  #causes: MoodEventKind[] = [];

  constructor(private readonly now: () => number = () => Date.now()) {
    this.#at = this.now();
  }

  record(kind: MoodEventKind): void {
    const at = this.now();
    this.#decay(at);
    this.#valence = clamp(this.#valence + valenceDeltas[kind], -1, 1);
    this.#energy = clamp(this.#energy + energyDeltas[kind], 0, 1);
    this.#causes = [kind, ...this.#causes.filter((cause) => cause !== kind)].slice(0, 3);
  }

  snapshot(): MoodSnapshot {
    this.#decay(this.now());
    return {
      valence: round(this.#valence),
      energy: round(this.#energy),
      causes: [...this.#causes],
    };
  }

  #decay(at: number): void {
    const elapsed = Math.max(0, at - this.#at);
    this.#at = at;
    const factor = Math.pow(0.5, elapsed / MOOD_HALF_LIFE_MS);
    this.#valence = BASELINE_VALENCE + (this.#valence - BASELINE_VALENCE) * factor;
    this.#energy = BASELINE_ENERGY + (this.#energy - BASELINE_ENERGY) * factor;
  }
}

export const NEUTRAL_MOOD: MoodSnapshot = Object.freeze({
  valence: BASELINE_VALENCE,
  energy: BASELINE_ENERGY,
  causes: [],
});

/** A few plain words the prompt can use; the model phrases the rest itself. */
export function describeMood(mood: MoodSnapshot): string {
  const feeling =
    mood.valence >= 0.35
      ? "bright and cheerful"
      : mood.valence > 0.08
        ? "content"
        : mood.valence > -0.08
          ? "even"
          : mood.valence > -0.35
            ? "a little low"
            : "downhearted";
  const liveliness = mood.energy >= 0.7 ? "lively" : mood.energy < 0.35 ? "tired" : "steady";
  return `${feeling}, ${liveliness}`;
}
