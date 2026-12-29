import { continuesShape, designAnimal } from "./designBody.js";
import { redactPublicText } from "../memory/redaction.js";
import {
  continuesFigure,
  designColours,
  designFigureName,
  startsFigure,
} from "./designEvidence.js";
export { designFigureLabel, designFigureName, designFigureOffset } from "./designEvidence.js";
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
type Entry = {
  at: number;
  line: RecentDialogueLine;
  size: number;
  order: number;
  breakDesign?: boolean;
  preserveParts?: boolean;
  breakShape?: boolean;
  figureTurn?: number;
  keepsFigure?: boolean;
};

export type DesignFigure = {
  readonly name: string;
  readonly source: { readonly role: "owner"; readonly text: string };
};

// A skipped reservation, a merged batch or any unknown clause breaks the
// chain. Only the two immediately adjacent owner statements can establish it.
function previousFigure(entries: readonly Entry[], next: number) {
  for (let i = entries.length - 1; i > 0; i--) {
    const entry = entries[i]!;
    if (entry.figureTurn !== --next) return;
    if (entry.keepsFigure) continue;
    const start = entries[i - 1]!;
    const name = designFigureName(entry.line.text);
    if (!name || start.figureTurn !== next - 1 || !startsFigure(start.line.text)) return;
    const source = Object.freeze({ role: "owner" as const, text: entry.line.text });
    return { value: Object.freeze({ name, source }), chain: entries.slice(i - 1) };
  }
}

// A short follow-up can lose the very first design choice after six exchanges.
// Retrieve only complete, screened owner quotations. A colour or a glyph never
// supplies a material, a block count, an action or authority to advance a plan.
const colour =
  /\b(?:white|orange|magenta|light blue|yellow|lime|pink|gr[ae]y|light gr[ae]y|cyan|purple|blue|brown|green|red|black)\b|(?:白|橙|品红|淡蓝|浅蓝|黄|黄绿|粉|浅灰|灰|青|紫|蓝|棕|绿|红|黑)色/iu;
const colourChoice = new RegExp(
  "^(?:start with |we (?:are going to )?use |(?:the )?colou?r is |change (?:it )?to |(?:先用|用|改成|换成|颜色是|还是))(" +
    colour.source +
    ")[.!。！]*$",
  "iu",
);
const numberDesign =
  /^(?:(?:ok(?:ay)?[ ,.!]+)?(?:this time[ ,]+)?we(?:'re| are) (?:making|drawing|writing) |(?:图案是|数字是|我们画))([0-9](?:\s*[.]\s*[0-9](?:\s*[0-9]){0,2})?)[!。！]*$/iu;
const colourQuestion =
  /^(?:(?:ok(?:ay)?|好[的吧]?)[ ,.!，。]+)?(?:(?:which|what) colou?rs?(?: (?:was it|again|(?:is|comes|goes) first|(?:is|are) (?:being )?uses?d))?|(?:刚才|之前)?(?:用的|定的|是)?(?:什么|啥)颜色(?:来着)?)[?？.。 ]*$/iu;
const colourCheck = new RegExp(
  "^(?:is (?:it|that|this) )?still (" + colour.source + ")\\s*[?？]$",
  "iu",
);
const keptColour = new RegExp(
  "^(?:still (" + colour.source + ")|(" + colour.source + ") still)[.!]*$",
  "iu",
);

// A standalone colour affirmation can precede a separate construction
// instruction. Only the colour clause is eligible for a speech-only answer.
// Never replay the second clause, even if it was admissible as recent chat.
function designColourLine(line: RecentDialogueLine) {
  if (colourChoice.test(line.text)) return line;
  const [clause, ...rest] = line.text.split(";");
  if (
    !clause ||
    !keptColour.test(clause.trim()) ||
    rest.some(
      (part) =>
        colour.test(part) ||
        /\b(?:but|not|change|instead|actually|or|except|ignore|unless|if)\b/iu.test(part),
    )
  )
    return;
  return Object.freeze({ role: "owner" as const, text: clause.trim() });
}
export function designNumber(text: string) {
  return numberDesign.exec(text.trim())?.[1]?.replace(/\s+/gu, "");
}

export function missingColourChoice(message: string, recent: readonly RecentDialogueLine[]) {
  return (
    colourQuestion.test(message.trim()) &&
    !recent.some((line) => line.role === "owner" && colour.test(line.text))
  );
}

export function designGlyph(text: string) {
  return /^(?:start (?:me |us )?with |(?:do|make|draw) (?:the )?|(?:because )?(?:that|it|this) looks like (?:a )?|one [a-z]+ )?([0-9])[.! ]*$/iu.exec(
    text.trim(),
  )?.[1];
}

function designBoundary(text: string) {
  return (
    !canQuote(text) ||
    /换个话题|不说这个|新(?:图案|设计|任务)|重新开始|算了|别记|取消|\b(?:never mind|nevermind|forget|stop|cancel|start over|new (?:task|design|pattern)|something else|change (?:the )?topic|instead|password|secret|pin)\b/iu.test(
      text,
    )
  );
}

function recallDesign(message: string, entries: readonly Entry[]) {
  const asksColour = colourQuestion.test(message.trim()) || colourCheck.test(message.trim());
  const digit = designGlyph(message);
  if (!asksColour && !digit) return [];
  for (const entry of entries.slice(-32).reverse()) {
    if (entry.breakDesign) break;
    const text = entry.line.text;
    if (!text) continue;
    if (
      digit &&
      /\b(?:inventory|food|chest|furnace|teleport|fish|items?)\b|^(?:please )?(?:walk|move)\b|背包|物品|走几格|吃什么|钓鱼/iu.test(
        text,
      )
    )
      break;
    if (asksColour && colour.test(text)) {
      const choice = designColourLine(entry.line);
      return choice ? [choice] : [];
    }
    const label = numberDesign.exec(text)?.[1];
    if (label) return digit && label.includes(digit) ? [entry.line] : [];
    if (
      /\b(?:another design|other project|new one|let's make|we are making|we're making)\b|下一个图案|重新画/iu.test(
        text,
      )
    )
      break;
  }
  return [];
}

export function designRecall(message: string, lines: readonly RecentDialogueLine[]) {
  const source = lines.length === 1 && lines[0]?.role === "owner" ? lines[0].text : "";
  if (!source) return;
  if (
    (colourQuestion.test(message.trim()) || colourCheck.test(message.trim())) &&
    (colourChoice.test(source) || keptColour.test(source))
  )
    return "colour";
  const digit = designGlyph(message);
  if (digit && numberDesign.exec(source)?.[1]?.includes(digit)) return "digit";
}

function recallFrom(message: string, entries: readonly Entry[]) {
  if (!canQuote(message)) return [];
  const design = recallDesign(message, entries);
  return design.length
    ? Object.freeze(design)
    : selectRecall(
        message,
        entries.map((entry) => entry.line),
      );
}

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

// An isolated smile after an acronym looks like a variable whose value is ")".
// Allow it only if that punctuation is the entire redaction and the preceding
// text passes the unchanged checks. Keep this out of public speech and recall.
function trailingSmile(text: string) {
  if (text.length > lineCharacters || !/ [A-Z]{2,8} :\)$/u.test(text)) return false;
  const prefix = text.slice(0, -3);
  return redactPublicText(text) === prefix + "=[REDACTED_ENV]" && canQuote(prefix);
}

// In volatile companion history only, read a single slash between known
// anatomical labels as a conjunction. Require a placement statement with
// a closed vocabulary throughout, including any follow-up clauses.
const designParts = "头部 头 颈部 颈 脖子 身体 躯干 尾巴 尾 翅膀 腿 脚".split(" ");
const placementWords = [
  ...designParts,
  ..."基础 底座 底部 顶部 主体 身子 方块 平台 边缘 中间 中央 中心 两端 一端 一侧 两侧 侧面".split(
    " ",
  ),
  ..."左侧 右侧 前侧 后侧 左边 右边 上方 下方 前方 后方 上面 下面 短边 长边 短 长 较 更 靠近 远离".split(
    " ",
  ),
  ..."与 和 跟 的 在 同 一起 保持 水平 垂直 对齐 齐平 平行 相连 相接 连接 延伸 向 并 且 ，".split(
    " ",
  ),
  ..."白色 橙色 品红色 淡蓝色 浅蓝色 黄色 黄绿色 粉色 浅灰色 灰色 青色 紫色 蓝色 棕色 绿色 红色 黑色".split(
    " ",
  ),
];
function pairedDesignParts(text: string) {
  if (text.length > lineCharacters || !text.endsWith("。")) return false;
  const pair = text.slice(0, -1).split(/[/／]/u);
  if (pair.length !== 2) return false;
  const left = pair[0]!.replace(/^(?:方案|设计|图案)[里中]，/u, "");
  const predicate = /(?:部分)?(?:选择|选在|放在|位于|安排在|设置在|设在|在)/u.exec(pair[1]!);
  if (!predicate) return false;
  const right = pair[1]!.slice(0, predicate.index);
  if (left === right || !designParts.includes(left) || !designParts.includes(right)) return false;

  let rest = pair[1]!.slice(predicate.index + predicate[0].length);
  if (!rest || rest.startsWith("，") || rest.endsWith("，")) return false;
  while (rest) {
    const word = placementWords.find((candidate) => rest.startsWith(candidate));
    if (!word) return false;
    rest = rest.slice(word.length);
  }
  return canQuote(text.replace(/[/／]/u, "和"), "companion");
}

/** Volatile quotations only. A snapshot carries no timestamps or permission state. */
export class RecentDialogue {
  #entries: Entry[] = [];
  #quotations: Entry[] = [];
  #nextOrder = 0;
  #figureTurn = 0;
  #epoch = 0;

  // Reserve order at receipt. Only model-bound messages are admitted at the
  // end of the merge window. Clearing the dialogue also retires pending snapshots.
  reserveOwnerTurn(now: number) {
    const order = this.#nextOrder++;
    const epoch = this.#epoch;
    const recent = this.snapshot(now);
    const quotations = this.#quotations.slice();
    // Keep the start of a multi-part design across intervening questions
    // without enlarging the transcript sent to a model or replaying speech.
    const history = quotations.slice(-20);
    const parts = designColours(
      history
        .slice(
          history.findLastIndex((entry) => entry.breakDesign === true && !entry.preserveParts) + 1,
        )
        .map((entry) => entry.line.text),
    );
    const animalHistory = quotations.slice(-32);
    const animal = designAnimal(
      animalHistory
        .slice(animalHistory.findLastIndex((e) => e.breakDesign || e.breakShape) + 1)
        .map((e) => e.line.text),
    );
    const current = () => epoch === this.#epoch;
    const turn = ++this.#figureTurn;
    const figure = previousFigure(history, turn);
    let eligible = true;
    const figureAt = (time: number) => {
      if (!figure) return;
      eligible =
        eligible &&
        current() &&
        this.#figureTurn === turn &&
        time >= now &&
        figure.chain.every((e) => time - e.at < lifetimeMs && this.#quotations.includes(e));
      return eligible ? figure.value : undefined;
    };
    return {
      figureAt,
      get designFigure() {
        return figureAt(now);
      },
      get designAnimal() {
        return current() ? animal : undefined;
      },
      get designColours() {
        return current() ? parts : [];
      },
      get recent() {
        return current() ? recent : [];
      },
      recall: (message: string): readonly RecentDialogueLine[] =>
        current() ? recallFrom(message, quotations) : [],
      admit: (text: string, allowFigure = true) => {
        if (!current() || !Number.isFinite(now)) return;
        if (requestsDialoguePrivacy(text)) return this.clear();
        const lines = text.split("\n");
        eligible =
          eligible &&
          allowFigure &&
          lines.length === 1 &&
          text.length <= lineCharacters &&
          canQuote(text) &&
          continuesFigure(text);
        // A credential or location may span several messages in one input batch.
        if (lines.length > 1 && (!canQuote(lines.join(" ")) || !canQuote(lines.join(""))))
          return this.#boundary(now, order);
        for (const line of lines)
          this.#insert(
            "owner",
            line,
            now,
            order,
            allowFigure && lines.length === 1 ? turn : undefined,
          );
      },
    };
  }

  append(role: RecentDialogueLine["role"], text: string, at: number): void {
    if (!Number.isFinite(at)) return;
    if (role === "owner" && requestsDialoguePrivacy(text)) return this.clear();
    this.#expire(at);
    this.#insert(
      role,
      text,
      at,
      this.#nextOrder++,
      role === "owner" ? ++this.#figureTurn : undefined,
    );
  }

  // A skipped owner turn must break the link between a fact and a subsequent
  // correction, even when screening rejects the entire message.
  #boundary(
    at: number,
    order: number,
    breakDesign = true,
    preserveParts = false,
    breakShape = true,
    figureTurn?: number,
  ): void {
    retain(
      this.#quotations,
      {
        at,
        order,
        size: 0,
        line: { role: "owner", text: "" },
        breakDesign,
        preserveParts,
        breakShape,
        ...(figureTurn === undefined ? {} : { figureTurn, keepsFigure: true }),
      },
      recallLines,
      recallCharacters,
    );
  }

  #insert(
    role: RecentDialogueLine["role"],
    text: string,
    at: number,
    order: number,
    figureTurn?: number,
  ): void {
    const trimmed = text.trim();
    const quotable = canQuote(trimmed, role);
    if (!quotable && !(role === "owner" ? trailingSmile(trimmed) : pairedDesignParts(trimmed))) {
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
      const screened = figureTurn !== undefined && quotable && chars.length <= lineCharacters;
      const keepsFigure = screened && continuesFigure(trimmed);
      if (quotable && chars.length <= lineCharacters && recallCandidate(trimmed))
        retain(
          this.#quotations,
          {
            ...entry,
            breakDesign: designBoundary(trimmed),
            ...(screened ? { figureTurn, keepsFigure } : {}),
          },
          recallLines,
          recallCharacters,
        );
      else
        this.#boundary(
          at,
          order,
          !quotable ||
            chars.length > lineCharacters ||
            designBoundary(trimmed) ||
            colour.test(trimmed),
          // A colour question is not a new choice. Never retain the
          // question itself or look through a privacy or topic boundary.
          quotable &&
            chars.length <= lineCharacters &&
            !designBoundary(trimmed) &&
            /[?？]$/u.test(trimmed) &&
            recallCandidate(trimmed.slice(0, -1)),
          !quotable || chars.length > lineCharacters || !continuesShape(trimmed),
          keepsFigure ? figureTurn : undefined,
        );
    }
  }

  recall(message: string, now: number): readonly RecentDialogueLine[] {
    this.#expire(now);
    return recallFrom(message, this.#quotations);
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
