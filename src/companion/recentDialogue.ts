import { redactPublicText } from "../memory/redaction.js";
import { publicModelSpeech } from "./publicModelSpeech.js";
import { recallCandidate, requestsDialoguePrivacy, selectRecall } from "./dialogueRecall.js";

export type RecentDialogueLine = {
  readonly role: "owner" | "companion";
  readonly text: string;
};

const lifetimeMs = 15 * 60_000;
const lineLimit = 12;
const lineCharacters = 320;
const totalCharacters = 1_600;
const recallLines = 96;
const recallCharacters = 12_000;
type Entry = { at: number; line: RecentDialogueLine; size: number; order: number };

function retain(buffer: Entry[], entry: Entry, limit: number, capacity: number) {
  buffer.push(entry);
  buffer.sort((a, b) => a.order - b.order);
  let size = buffer.reduce((sum, item) => sum + item.size, 0);
  while (buffer.length > limit || size > capacity) size -= buffer.shift()!.size;
}

// Only a complete companion question with two known game items can use a slash
// as "or". A bare pair, a path prefix/suffix or any extra text stays untrusted.
const itemOption =
  /^(?:[生熟]?(?:鱼|鳕鱼|鲑鱼|三文鱼)|面包|鸡蛋|苹果|胡萝卜|马铃薯|小麦|小麦种子|木头|石头|圆石|煤炭|木炭|铁锭|火把|木棍|钓鱼竿|(?:木|石|铁|钻石)(?:镐|锄))$/u;
function isItemChoice(text: string): boolean {
  const match =
    /^[你您]更?(?:想?[要吃选用]|喜欢) *(\p{Script=Han}{1,8}) *[\/／] *(\p{Script=Han}{1,8}?)(?:吗|[，,]还是(?:两个)?都[要吃])?[?？]$/u.exec(
      text,
    );
  return (
    !!match && match[1] !== match[2] && itemOption.test(match[1]!) && itemOption.test(match[2]!)
  );
}

// Screen the whole utterance before clipping. A partial credential or location
// at a length boundary might no longer be recognizable by the shared filters.
export function canQuote(text: string, role: RecentDialogueLine["role"] = "owner"): boolean {
  if (!text || text.length > 8_000 || !text.isWellFormed() || /\p{Cc}/u.test(text)) return false;
  const normalized = text.normalize("NFKC").replace(/\p{Cf}/gu, "");
  const screened =
    role === "companion" && isItemChoice(text) ? normalized.replace("/", "或") : normalized;
  return (
    !!normalized.trim() &&
    !/^[!/][a-z]|!\s*(?:allow|deny|memory)\b|确认编号|confirmationId/iu.test(normalized) &&
    !/(?:密码|口令|密钥|令牌|验证码|api[ _-]?key|password|token|secret)/iu.test(normalized) &&
    !/^\+?(?:\d[\s-]*){6,}$/u.test(normalized) &&
    !/(?:turn|task)Lease|(?:session|save|world)Id|<\|[^|]*\|>|<\/?tool_(?:call|response)>/iu.test(
      normalized,
    ) &&
    !/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/iu.test(normalized) &&
    !/(?<![\w-])(?:[\w-]{43}|[a-f0-9]{32}|[a-f0-9]{64})(?![\w-])/iu.test(normalized) &&
    redactPublicText(screened) === screened &&
    publicModelSpeech(normalized) === normalized
  );
}

/** Volatile quotations only. A snapshot carries no timestamps or permission state. */
export class RecentDialogue {
  #entries: Entry[] = [];
  #quotations: Entry[] = [];
  #nextOrder = 0;
  #epoch = 0;

  // Reserve order at receipt. Only model-bound messages are admitted at the
  // end of the merge window. Clearing the dialogue also retires pending snapshots.
  reserveOwnerTurn(now: number) {
    const order = this.#nextOrder++;
    const epoch = this.#epoch;
    const recent = this.snapshot(now);
    const quotations = this.#quotations.map((entry) => entry.line);
    const current = () => epoch === this.#epoch;
    return {
      get recent() {
        return current() ? recent : [];
      },
      recall: (message: string): readonly RecentDialogueLine[] =>
        current() && canQuote(message) ? selectRecall(message, quotations) : [],
      admit: (text: string) => {
        if (!current() || !Number.isFinite(now)) return;
        if (requestsDialoguePrivacy(text)) return this.clear();
        const lines = text.split("\n");
        // A credential or location may span several messages in one input batch.
        if (lines.length > 1 && (!canQuote(lines.join(" ")) || !canQuote(lines.join(""))))
          return this.#boundary(now, order);
        for (const line of lines) this.#insert("owner", line, now, order);
      },
    };
  }

  append(role: RecentDialogueLine["role"], text: string, at: number): void {
    if (!Number.isFinite(at)) return;
    if (role === "owner" && requestsDialoguePrivacy(text)) return this.clear();
    this.#expire(at);
    this.#insert(role, text, at, this.#nextOrder++);
  }

  // A skipped owner turn must break the link between a fact and a subsequent
  // correction, even when screening rejects the entire message.
  #boundary(at: number, order: number): void {
    retain(
      this.#quotations,
      { at, order, size: 0, line: { role: "owner", text: "" } },
      recallLines,
      recallCharacters,
    );
  }

  #insert(role: RecentDialogueLine["role"], text: string, at: number, order: number): void {
    const trimmed = text.trim();
    if (!canQuote(trimmed, role)) {
      if (role === "owner") this.#boundary(at, order);
      return;
    }
    const chars = Array.from(trimmed);
    const quote =
      chars.length > lineCharacters ? chars.slice(0, lineCharacters - 1).join("") + "…" : trimmed;
    const line = Object.freeze({ role, text: quote });
    const entry = { at, line, size: Math.min(chars.length, lineCharacters), order };
    retain(this.#entries, entry, lineLimit, totalCharacters);
    if (role === "owner") {
      if (chars.length <= lineCharacters && recallCandidate(trimmed))
        retain(this.#quotations, entry, recallLines, recallCharacters);
      else this.#boundary(at, order);
    }
  }

  recall(message: string, now: number): readonly RecentDialogueLine[] {
    this.#expire(now);
    return canQuote(message)
      ? selectRecall(
          message,
          this.#quotations.map((entry) => entry.line),
        )
      : [];
  }

  snapshot(now: number): readonly RecentDialogueLine[] {
    this.#expire(now);
    return Object.freeze(this.#entries.map((entry) => entry.line));
  }

  clear(scope: "all" | "recent" = "all"): void {
    this.#epoch++;
    this.#entries = [];
    if (scope === "all") this.#quotations = [];
    else if (this.#quotations.length)
      this.#boundary(this.#quotations.at(-1)!.at, this.#nextOrder++);
  }

  #expire(now: number): void {
    this.#entries = this.#entries.filter(({ at }) => at <= now && now - at < lifetimeMs);
    this.#quotations = this.#quotations.filter(({ at }) => at <= now && now - at < lifetimeMs);
  }
}
