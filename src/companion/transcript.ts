/**
 * Bounded recent conversation between the owner and the companion. Owner lines
 * come from game chat or the desktop composer; companion lines are the chunks
 * sent to Minecraft chat and local confirmation details. In memory only.
 */
export interface CompanionTranscriptEntry {
  readonly role: "owner" | "companion";
  readonly text: string;
  /** Epoch milliseconds. */
  readonly at: number;
}

export const MAX_TRANSCRIPT_ENTRIES = 40;
const MAX_TRANSCRIPT_TEXT = 400;

export class TranscriptBuffer {
  #entries: CompanionTranscriptEntry[] = [];

  append(role: CompanionTranscriptEntry["role"], text: string, at: number = Date.now()): void {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    const entry: CompanionTranscriptEntry = {
      role,
      text: trimmed.slice(0, MAX_TRANSCRIPT_TEXT),
      at,
    };
    this.#entries = [...this.#entries, entry].slice(-MAX_TRANSCRIPT_ENTRIES);
  }

  snapshot(): readonly CompanionTranscriptEntry[] {
    return this.#entries.map((entry) => ({ ...entry }));
  }
}
