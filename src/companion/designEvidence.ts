// Read-only checks on a proposed line of speech. These hints never create
// an intent or provide arguments to the game tools.
const colours: Record<string, string> = {
  blue: "蓝",
  purple: "紫",
  green: "绿",
  yellow: "黄",
  red: "红",
  white: "白",
  black: "黑",
  orange: "橙",
  pink: "粉",
  cyan: "青",
  brown: "棕",
  magenta: "品红",
  lime: "黄绿",
  gray: "灰",
  "light gray": "浅灰",
  "light blue": "浅蓝",
};

// Only call after designRecall matched a single screened colour choice.
// In particular do not scan longer instructions for a colour or carry
// that instruction into this turn.
export function recalledColour(source: string) {
  const s = source
    .toLowerCase()
    .replace(/\bgrey\b/gu, "gray")
    .replaceAll("淡蓝色", "浅蓝色");
  const found = Object.entries(colours)
    .sort(([a], [b]) => b.length - a.length)
    .find(([en, zh]) => new RegExp("\\b" + en + "\\b", "u").test(s) || s.includes(zh + "色"));
  if (!found) return;
  const [en, zh] = found;
  return { en, zh: zh + "色" };
}
const units = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];

// A literal bilingual noun phrase for an explanation or material question.
// Never infer a colour from a previous assistant reply or choose a block ID.
export function blockMention(source: string) {
  const mentions = [
    ...source
      .toLowerCase()
      .matchAll(
        /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten) ([a-z]+) blocks?\b/gu,
      ),
  ];
  if (
    mentions.length !== 1 ||
    /\b(?:not|no|except|or|rather|instead|per|each|at least|at most|around|about|some|between)\b/iu.test(
      source,
    )
  )
    return;
  const [, number, name] = mentions[0]!;
  return countedBlock(number, name);
}

function countedBlock(number: string | undefined, name: string | undefined) {
  if (!number || !name || !Object.hasOwn(colours, name)) return;
  const count = Number(number) || units.indexOf(number);
  if (count < 1 || count > 64) return;
  return {
    en: count + " " + name + (count === 1 ? " block" : " blocks"),
    zh: count + " 个" + colours[name] + "色方块",
    preserved(text: string) {
      const english = new RegExp(
        "\\b(?:" +
          count +
          (units[count] ? "|" + units[count] : "") +
          ")\\s+" +
          name +
          "\\s+blocks?\\b",
        "iu",
      );
      if (english.test(text)) return true;
      const digit = "零一二三四五六七八九十"[count];
      const number =
        "(?<![\\d零一二三四五六七八九十百])(?:" +
        count +
        (digit ? "|" + digit : "") +
        (count === 2 ? "|两" : "") +
        ")(?![\\d十百])";
      const obj = colours[name] + "色?(?:方块|色块|块|积木)";
      const unit = "\\s*(?:个|块|枚)?\\s*";
      return new RegExp(
        number +
          unit +
          obj +
          "|" +
          obj +
          "(?:共|有|为|一共|总共|数量为|需要|共需|用|是)?\\s*" +
          number +
          "\\s*(?:个|块)",
        "u",
      ).test(text);
    },
  };
}

// A plural colour may stand for blocks in a discussion of placement.
// Keep this spelling out of inventory, material and action resolution.
export function layoutQuantity(subject: string) {
  const full = blockMention(subject);
  if (full) return full;
  const plural = /\b(\d{1,2}|[a-z]+) ([a-z]+)s$/u.exec(subject.trim().toLowerCase());
  return plural ? countedBlock(plural[1], plural[2]) : undefined;
}

export function blockWording(message: string, recentOwner?: string) {
  const continuation =
    /^(?:[a-z]+[ ,]+)?(?:horizontally|vertically|sideways|on top of each other|in a row|next to each other|parallel)(?:[, ]+sorry)?[.! ]*$/iu.test(
      message.trim(),
    );
  const mention =
    blockMention(message) ?? (continuation && recentOwner ? blockMention(recentOwner) : undefined);
  return mention
    ? [
        "核对要说给主人的原数量与颜色 " +
          JSON.stringify(mention) +
          "。这只是一处原文。涉及这项摆法时，请在澄清问题或设计描述里把数量和颜色说全，不能当作已获授权或已经有材料。",
      ]
    : [];
}

const dimensions = (text: string) =>
  [...text.matchAll(/\b(\d{1,3})\s*[x×]\s*(\d{1,3})\b/giu)].map((m) => m[1] + "×" + m[2]);

// A repair may restate a measurement, but a direction alone provides no
// distance. Do not count ordinals, dimensions or bare pronouns as offsets.
function measurements(line: string, unit: "distance" | "blocks" = "distance") {
  const values = new Set<number>();
  const en =
    unit === "blocks"
      ? /\b(\d{1,3}|[a-z]+)\s+(?:[a-z]+ )?blocks?\b/giu
      : /\b(\d{1,3}|[a-z]+)\s+(?:spaces?|tiles?|blocks?|steps?|high|tall|long|wide|higher|lower|up|down|back|left|right|forward)\b/giu;
  const zh =
    unit === "blocks"
      ? /(?<![第这那哪\d零一二两三四五六七八九十])([零一二两三四五六七八九十]|\d{1,3})\s*(?:个|块|枚|方块)/gu
      : /(?<![第这那哪\d零一二两三四五六七八九十])([零一二两三四五六七八九十]|\d{1,3})\s*(?:个)?格/gu;
  for (const [, word] of line.matchAll(en)) {
    const n = /^\d/u.test(word!)
      ? Number(word)
      : /^(?:single|an?)$/iu.test(word!)
        ? 1
        : units.indexOf(word!.toLowerCase());
    if (n >= 0) values.add(n);
  }
  for (const [, word] of line.matchAll(zh)) {
    const n =
      word === "两"
        ? 2
        : /^\d/u.test(word!)
          ? Number(word)
          : "零一二三四五六七八九十".indexOf(word!);
    if (n >= 0) values.add(n);
  }
  return values;
}

const partNames: readonly [RegExp, RegExp][] = [
  [/\brows?\b/iu, /排|行|\brows?\b/iu],
  [/\bcolumns?\b/iu, /列|柱|\bcolumns?\b/iu],
  [/\brectangles?\b/iu, /矩形|长方形|\brectangles?\b/iu],
  [/\bedges?\b/iu, /边|缘|沿|一侧|\bedges?\b/iu],
];

// Do not let a question or the assistant's earlier guess establish a
// bearing. These words only disqualify an ungrounded assertion.
const bearings: readonly [RegExp, RegExp][] = [
  [/\b(?:behind|back|backwards?)\b/iu, /后方|后面|向后|身后|\bbehind\b/iu],
  [/\btowards? (?:me|you)\b/iu, /朝(?:向|着)?[我你您](?:这边|所在)|\btowards? (?:you|me)\b/iu],
];

// Only check proposed speech. The newest owner message supplies the subject.
// Older mentions can resolve a reference but must not replace a new topic.
export function layoutRepairEvidence(
  message: string,
  history: readonly string[],
  discussing: boolean,
) {
  const current = attributesIn(message);
  const required = colorWords.filter(([name]) => current.has(name));
  const parts = partNames.filter(([source]) => source.test(message));
  const sizes = dimensions(message);
  // Intervening acknowledgments and questions don't erase the measurement.
  // A new named component is a boundary, not a source of old measurements.
  const context = [...history.slice(-6), message];
  const boundary = context.findLastIndex((line) => {
    const names = attributesIn(line);
    return colorWords.some(([name]) => names.has(name)) || dimensions(line).length > 0;
  });
  const topic = context.slice(Math.max(0, boundary));
  if (!discussing && boundary < 0 && !topic.some((s) => /\b(?:away|towards?|behind)\b/iu.test(s)))
    return;
  const distances = measurements(topic.join("\n"));
  const earlier = context.slice(0, Math.max(0, boundary)).map((line) => ({
    names: attributesIn(line),
    distances: measurements(line),
  }));
  const stated = topic.filter((s) => !/[?？]/u.test(s)).join("\n");
  return {
    guide: [
      "只回应本次消息，之前的对话只用于解开指代。保留本次的颜色、尺寸和各方向。方向没有格数时只说方向。不得预设方块已经放置或移除。",
      ...(sizes.length || required.length
        ? [
            "本句必须保留的原有条件 " +
              JSON.stringify([...required.map(([name]) => name), ...sizes]),
          ]
        : []),
    ],
    supports(text: string) {
      const named = attributesIn(text);
      if (required.some(([name]) => !named.has(name))) return false;
      if (parts.some(([, term]) => !term.test(text))) return false;
      if (sizes.some((size) => !dimensions(text).includes(size))) return false;
      // An older dimension must be tied to a named item in the reply.
      for (const value of measurements(text)) {
        if (distances.has(value)) continue;
        if (
          !earlier.some(
            (item) =>
              item.distances.has(value) &&
              colorWords.some(([key]) => item.names.has(key) && named.has(key)),
          )
        )
          return false;
      }
      if (
        !/[?？]/u.test(text) &&
        bearings.some(([source, term]) => term.test(text) && !source.test(stated))
      )
        return false;
      // A question can still presuppose that an action took place.
      return !/(?:被|已经?)(?:移除|删除|拆除|打破|放置|摆放)的|(?:移除|删除|拆除|放置?|摆放?|搭建|堆叠|叠放)了(?:一|两|[三四五六七八九十\d]|这|那)|\b(?:placed|removed|deleted) (?:blocks?|bricks?)\b/iu.test(
        text,
      );
    },
  };
}

// A bare distance may add a second axis to a previously named component.
// Bind only adjacent, player-supplied facts on distinct axes. No world
// coordinates or movement requests can be produced by this check.
function continuedOffset(last: string, message: string) {
  const offset =
    /^(?:and )?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?: blocks?| spaces?)? (left|right|back|backwards?|forwards?|up|down)[.! ]*$/u;
  const before = /\b(?:starting |first |last )?([a-z]+) block (?:is |goes |sits )?(.+)$/u.exec(
    last.trim().toLowerCase(),
  );
  const color = before?.[1];
  if (
    !before ||
    !color ||
    !Object.hasOwn(colours, color) ||
    /\b(?:go|move|walk|step|me|you|i|my|your|no|not|or)\b|[?？]/iu.test(last)
  )
    return;
  const axes: Record<string, [number, string]> = {
    left: [0, "左"],
    right: [0, "右"],
    forward: [1, "前"],
    back: [1, "后"],
    up: [2, "上"],
    down: [2, "下"],
  };
  const parse = (text: string) => {
    const parts = offset.exec(
      text
        .trim()
        .toLowerCase()
        .replace(/\bto (?:the|teh) /u, ""),
    );
    if (!parts) return;
    const count = Number(parts[1]) || units.indexOf(parts[1]!);
    const direction = parts[2]!.startsWith("back") ? "back" : parts[2]!.replace(/s$/u, "");
    if (count < 1 || count > 64 || !Object.hasOwn(axes, direction)) return;
    const [axis, zh] = axes[direction]!;
    const digit = "零一二三四五六七八九十"[count];
    const number =
      "(?<![a-z\\d十])(?:" +
      [String(count), digit, count === 2 ? "两" : "", units[count]].filter(Boolean).join("|") +
      ")(?![\\d十])";
    const name = "(?:" + zh + "|\\b" + direction + "(?:wards?)?\\b)";
    const link = "(?:侧|边|方向|方|偏移|偏|移|退|格|个|块|位置|\\s|blocks?|spaces?|to|the){0,8}";
    return {
      axis,
      en: count + " blocks " + direction,
      zh: "向" + zh + count + "格",
      matches: new RegExp(name + link + number + "|" + number + link + name, "iu"),
    };
  };
  const a = parse(before[2]!),
    b = parse(message);
  if (!a || !b || a.axis === b.axis) return;
  const en = "the " + color + " block " + a.en + " and " + b.en;
  const zh = colours[color] + "色方块" + a.zh + "、" + b.zh;
  return {
    zh,
    en,
    question: (english: boolean) =>
      english
        ? "Do you mean " + en + " from the same reference?"
        : "是以同一处为参照，" + zh + "吗？",
    conflicts: (s: string) =>
      !a.matches.test(s) ||
      !b.matches.test(s) ||
      !(s.includes(colours[color]!) || s.toLowerCase().includes(color)),
  };
}

// These are vocabulary equivalences for claims in model-written speech.
// A mention is necessary but not sufficient to establish a design choice.
// Do not derive a block ID, tool argument or permission from this list.
const attributes: readonly [string, RegExp][] = [
  ["brick", /\bbricks?\b|砖/iu],
  ["stone", /\b(?:stone|cobblestone)\b|石头|灰石|圆石|石板|石块|石质|石材/iu],
  ["plank", /\b(?:planks?|boards?)\b|木板/iu],
  ["wood", /\b(?:wood(?:en)?|logs?|planks?|boards?|oak|birch|spruce)\b|原木|木头|木制|木质|木板/iu],
  ["glass", /\bglass\b|玻璃/iu],
  ["wool", /\bwool\b|羊毛/iu],
  ["concrete", /\bconcrete\b|混凝土/iu],
  ["terracotta", /\bterracotta\b|陶瓦/iu],
  ["arch", /\b(?:arch(?:es|ed)?|archway|vaulted)\b|拱形|拱门|拱顶/iu],
  ["foundation", /\b(?:bases?|foundations?)\b|地基|基座|底座|做基础|作基础/iu],
  ["symmetry", /\b(?:symmetr\w*|mirror\w*)\b|对称|镜像/iu],
  [
    "equal spacing",
    /\b(?:evenly spaced|equal(?:ly)? (?:spacing|spaced|gaps?)|equidistant)\b|等距|均匀分布|间(?:隔|距)(?:都|完全)?(?:相同|相等|一致)/iu,
  ],
  [
    "same height",
    /\b(?:same height|same level|equal height|equally tall)\b|等高|同一高度|高度(?:相同|一致)/iu,
  ],
  ["walkway", /\b(?:walkways?|corridors?|galler(?:y|ies)|hallways?)\b|走廊|长廊|回廊/iu],
  ["spiral", /\bspiral\w*\b|螺旋/iu],
  ["half block", /\bhalf\b|0\.5\b|半格|半个方块/iu],
];

const colorWords = Object.entries(colours).sort(([a], [b]) => b.length - a.length);
// A list of dye colours is not an inventory item. Extract only literal
// names in the owner's order for a material clarification, never a search.
export function blockColours(source: string) {
  const raw = source.toLowerCase().replaceAll("grey", "gray");
  if (
    !/\b(?:blocks?|stairs?|staircases?|staircase steps?|pillars?|columns?|walls?)\b/u.test(raw) ||
    /\b(?:not|no|or|except|instead|without)\b/u.test(raw)
  )
    return [];
  const terms = new RegExp("\\b(?:" + colorWords.map(([name]) => name).join("|") + ")\\b", "gu");
  return [...new Set(raw.match(terms) ?? [])].map((name) => ({
    en: name,
    zh: colours[name] + "色",
  }));
}
function attributesIn(text: string) {
  const found = new Set(attributes.filter(([, match]) => match.test(text)).map(([name]) => name));
  let rest = text.toLowerCase().replaceAll("grey", "gray").replaceAll("淡蓝", "浅蓝");
  for (const [en, zh] of colorWords) {
    const term = new RegExp(
      "\\b" + en + "s?\\b|" + zh + "(?=色|方块|块|砖|柱|塔|墙|石|羊毛|玻璃|陶瓦|木板|混凝土)",
      "gu",
    );
    rest = rest.replace(term, () => {
      found.add(en);
      return " ";
    });
  }
  return found;
}

// Compare the colours of one cited noun phrase with its translation.
// The full discussion can contain several differently coloured objects.
export function sameDesignColours(source: string, phrase: string) {
  const from = attributesIn(source);
  const to = attributesIn(phrase);
  return colorWords.every(([name]) => from.has(name) === to.has(name));
}
export function multipleDesignColours(text: string) {
  const names = attributesIn(text);
  return colorWords.filter(([name]) => names.has(name)).length > 1;
}

// A quoted landmark can be accurate but play the wrong role. Look for a
// single foreground noun in the owner's words, never in an assistant guess.
// Ambiguous plurals and demonstratives modifying a named noun are excluded.
export function ownerNounReference(message: string, history: readonly string[]) {
  const at =
    /\b(?:behind|above|below|under|beside|next to|(?:left|right|top|in\s*front) of)\s+(?:that|it|this)(?: one)?(?=\s*[,.;!?]|$)/iu.exec(
      message,
    );
  const subject = /(?:^|[.!?]\s*)it\s+/iu.exec(message);
  if (at && subject) return;
  const role = at ? "anchor" : subject ? "subject" : undefined;
  if (!role || multipleDesignColours(message)) return;
  if (subject && recalledColour(message.slice(0, subject.index))) return;
  if (at && /\b(?:the|this|that|first|last) [a-z]+ block\b/iu.test(message.slice(0, at.index)))
    return;
  const prior = history.findLast(
    (line) =>
      /\b(?:blocks?|ones?|pillars?|columns?|rows?|walls?|squares?|bases?|towers?)\b/iu.test(line) ||
      recalledColour(line),
  );
  if (!prior || /\b(?:or|instead|except|without|not|never)\b/iu.test(prior)) return;
  const names = [...prior.matchAll(/\b([a-z]+) (?:block|one)\b/giu)].filter((m) =>
    Object.hasOwn(colours, m[1]!.toLowerCase()),
  );
  const foreground = names.filter(
    (m) =>
      !/\b(?:of|to|from|on|near|by|above|below|behind|beside|under)\s+(?:[\w-]+ ){0,3}$/iu.test(
        prior.slice(0, m.index),
      ),
  );
  if (foreground.length !== 1) return;
  const phrase = foreground[0]![0];
  return {
    role,
    phrase,
    accepts(citation: string) {
      const mentioned = attributesIn(citation);
      return !colorWords.some(([key]) => mentioned.has(key)) || sameDesignColours(phrase, citation);
    },
  } as const;
}

// Only constrain public wording. Keep a qualified colour in a clarification
// and offer, rather than silently choose, the owner's last named block.
export function layoutReference(message: string, history: readonly string[]) {
  const terms = {
    first: /第[一1]|首|最初|first/iu,
    last: /最后|末|上一|last/iu,
    other: /另|其[他余]|other/iu,
    highest: /最高|最上|顶端|highest/iu,
    lowest: /最低|最下|底端|lowest/iu,
    leftmost: /最左|左端|left[- ]?most/iu,
    rightmost: /最右|右端|right[- ]?most/iu,
  };
  const named = /\b(first|last|other|highest|lowest|(?:left|right)[- ]?most) ([a-z]+)\b/u.exec(
    message.toLowerCase(),
  );
  const modifier = named?.[1]?.replace(/[- ]/gu, "") as keyof typeof terms | undefined;
  if (modifier && named?.[2] && Object.hasOwn(colours, named[2])) {
    const name = named[2];
    return {
      note: "保留主人限定的完整对象 " + named[0] + "。澄清时也保留限定词和颜色。",
      change: modifier === "other",
      clarification:
        modifier === "other" &&
        /^(?:(?:oops|sorry|actually|i meant)[, ]+)*(?:on top of|above|below|under|behind|in front of|beside|to the (?:left|right) of) (?:the )?other [a-z]+ block[.! ]*$/iu.test(
          message.trim(),
        )
          ? (count: string, en: boolean) =>
              en
                ? "Do you mean the other " +
                  name +
                  " block as the reference, with the previous count of " +
                  count +
                  " unchanged?"
                : "是把参照改成另一块" + colours[name] + "色方块，数量仍然是 " + count + " 块吗？"
          : undefined,
      keeps: (s: string) => terms[modifier].test(s) && attributesIn(s).has(name),
    };
  }
  if (
    !/\b(?:it|that|this|them|those)\b/iu.test(message) ||
    !/\b(?:behind|(?:in\s*)?front|left|right|above|below|under|beside|top)\b/iu.test(message)
  )
    return;
  const seen = attributesIn(message);
  if (colorWords.some(([name]) => seen.has(name))) return;
  const prior = history
    .slice(-2)
    .map(blockMention)
    .findLast((m) => m !== undefined);
  if (!prior) return;
  const previous = attributesIn(prior.en);
  const name = colorWords.find(([key]) => previous.has(key))?.[0];
  if (!name) return;
  return {
    note:
      "主人最近明确说过 " +
      prior.en +
      "。它可能是代词的先行词。未能定位时用 clarify 问是否指这一对象，不要直接选底座或人物。",
    change: false,
    clarification: undefined,
    keeps: (s: string) => attributesIn(s).has(name),
  };
}

// Screened owner-only design facts. Ordinals are bounded positions within
// a part, never world coordinates, quantities to acquire or permissions.
export type DesignColour = Readonly<{
  part: "row" | "pillar" | "tower" | "staircase" | "wall";
  colour: string;
  marks?: readonly Readonly<{ from: "top" | "bottom"; ordinal: number; colour: string }>[];
}>;
export function designColours(lines: readonly string[]): readonly DesignColour[] {
  const facts = new Map<DesignColour["part"], DesignColour>();
  let current: DesignColour["part"] | undefined;
  let distinct = false;
  for (const line of lines) {
    if (
      /[?？]|\b(?:not|never|or|maybe|if|whether|either|remove|delete|break|instead)\b/iu.test(line)
    )
      continue;
    const mark = rankEvidence(line)?.mark;
    if (mark && current && (current === "pillar" || current === "tower")) {
      const old = facts.get(current);
      if (
        old &&
        !/\b(?:row|wall|stairs?|staircase|floor|house|ceiling|door|roof|window)\b/iu.test(line)
      ) {
        const earlier = old.marks ?? [];
        const marks = [...(distinct ? earlier : earlier.slice(0, -1)), mark].slice(-4);
        facts.set(current, Object.freeze({ ...old, marks: Object.freeze(marks) }));
        distinct = false;
      }
      continue;
    }
    const [subject] = line
      .toLowerCase()
      .split(
        /\b(?:parallel to|like the|same as|between|next to|beside|above|below|in front of|behind)\b/u,
      );
    if (!subject) continue;
    const parts = [
      ["row", "rows?|lines?"],
      ["pillar", "pillars?|columns?|posts?"],
      ["tower", "towers?"],
      ["staircase", "stairs?|staircases?"],
      ["wall", "walls?"],
    ] as const;
    for (const [part, term] of parts) {
      const match = new RegExp(
        "\\b(?:(" +
          colorWords.map(([name]) => name).join("|") +
          ") (?:\\d{1,2}x\\d{1,2} )?(?:" +
          term +
          ")|(?:" +
          term +
          ") of (?:\\d{1,2} )?([a-z]+))\\b",
        "u",
      ).exec(subject);
      const colour = match?.[1] ?? match?.[2];
      if (colour && Object.hasOwn(colours, colour)) {
        const prior = facts.get(part);
        const continuation =
          prior?.colour === colour && /\b(?:another|next|second|third|fourth)\b/iu.test(subject);
        current = part;
        distinct = true;
        facts.set(
          part,
          Object.freeze({
            part,
            colour,
            ...(continuation && prior?.marks ? { marks: prior.marks } : {}),
          }),
        );
      }
    }
    if (
      /\b(?:row|wall|stairs?|roof|floor|door|window)\b/iu.test(subject) &&
      (current === "pillar" || current === "tower")
    )
      current = undefined;
  }
  return Object.freeze([...facts.values()]);
}

function claimEvidence(owners: readonly string[], recalled: readonly DesignColour[]) {
  const mentioned = attributesIn(owners.join("\n"));
  for (const { colour, marks } of recalled) {
    if (Object.hasOwn(colours, colour)) mentioned.add(colour);
    for (const mark of marks ?? [])
      if (Object.hasOwn(colours, mark.colour)) mentioned.add(mark.colour);
  }
  return {
    note:
      "最近主人自己提到过的颜色、材质和形状词 " +
      JSON.stringify([...mentioned]) +
      "。只表示提过，疑问和备选不算定案。你自己的历史回答不是依据。复述时不能擅加材质、配色、连接或对称条件。选项未定就明确说未定，建议须明确标成建议。",
    conflicts(text: string) {
      // A recommendation or a material question is allowed to introduce
      // options. Never extend that exemption to an earlier factual claim.
      for (const line of text.split(/(?<=[。！？!?.])|[，,](?=(?:我)?(?:建议|推荐))/u)) {
        if (
          /^(?:我|个人)?(?:建议|推荐|倾向)|^(?:i (?:suggest|recommend)|i'd (?:use|pick|try))\b/iu.test(
            line.trim(),
          )
        )
          continue;
        if (
          /[?？]\s*$/u.test(line) &&
          /材质|材料|哪种|要用|还是用|比如|material|which type|for example/iu.test(line) &&
          !/方案里|设计中|已[经是用]|in the design/iu.test(line)
        )
          continue;
        if (
          [...attributesIn(line)].some(
            (key) =>
              !mentioned.has(key) &&
              !(key === "half block" && /如果|假设|假如|\b(?:if|suppose)\b/iu.test(line)),
          )
        )
          return true;
      }
      return false;
    },
  };
}

// Preserve the ordering and reference end of a sequence of positions.
// A number in this context denotes a rank, never a quantity of blocks.
function rankEvidence(message: string) {
  const ordinals = [
    "",
    "first",
    "second",
    "third",
    "fourth",
    "fifth",
    "sixth",
    "seventh",
    "eighth",
    "ninth",
    "tenth",
  ];
  const positions = message.replace(
    /\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?= (?:blocks? )?(?:from|to) (?:the )?(?:top|bottom|ground)\b)/giu,
    (name) => String(ordinals.indexOf(name.toLowerCase())),
  );
  const matches = [
    ...positions.matchAll(
      /\b(\d{1,2})(?:st|nd|rd|th)?(?: blocks?)? (?:from|to) (?:the )?(top|bottom|ground)\b/giu,
    ),
  ];
  if (
    !matches.length ||
    matches.length > 12 ||
    /[?？]|\b(?:not|except|or|more|less|move|steps?|spaces?|walk|jump|go)\b/iu.test(
      message.replace(/\b(?:pattern|sequence|order|design) (?:should |will )?go\b/giu, ""),
    )
  )
    return;
  const top = matches[0]![2]!.toLowerCase() === "top";
  const values = matches.map((m) => Number(m[1]));
  // When two locations are joined, "bottom middle" can describe the
  // first without changing where the ordinal in the second starts.
  const pairedEnds =
    matches.length === 1 &&
    (top
      ? /\b(?:middle bottom|bottom middle) and\b/iu
      : /\b(?:middle top|top middle) and\b/iu
    ).test(message);
  if (
    matches.some((m) => (m[2]!.toLowerCase() === "top") !== top) ||
    values.some((n) => !n || n > 64)
  )
    return;
  const origin = top ? "顶端往下" : "底部往上";
  const ranks = values.map((n) => "第" + n + "格").join("、");
  // A side that scopes an ordinal is the column being counted, not
  // a horizontal offset from the resulting block. Ignore mixed axes.
  const scope =
    matches.length === 1 && !/\b(?:both|each|either|other)\b/iu.test(message)
      ? /\b(?:on|in) (?:the )?(left|right) (?:side|column|pillar)\b/iu
          .exec(message)?.[1]
          ?.toLowerCase()
      : undefined;
  const side = scope && message.match(/\b(?:left|right)\b/giu)?.length === 1 ? scope : undefined;
  const column = side === "left" ? "左侧" : side === "right" ? "右侧" : "";
  const colors = [...attributesIn(message)].filter((c) => Object.hasOwn(colours, c));
  const color = colors.length === 1 ? colors[0] : undefined;
  return {
    mark:
      color && values.length === 1
        ? Object.freeze({
            colour: color,
            ordinal: values[0]!,
            from: top ? ("top" as const) : ("bottom" as const),
          })
        : undefined,
    note:
      (column ? "先限定在" + column + "这一列，再" : "") +
      "从" +
      origin +
      "数，" +
      (values.length > 1 ? "按顺序分别为" : "") +
      ranks +
      "。保留计数起点，用‘第几格’表示位置，不能换成数量或改从另一端计数。",
    conflicts(text: string) {
      if (side) {
        const wanted = side === "left" ? /左|\bleft\b/iu : /右|\bright\b/iu;
        const opposite = side === "left" ? /右|\bright\b/iu : /左|\bleft\b/iu;
        if (
          !wanted.test(text) ||
          opposite.test(text) ||
          /(?:第|倒数)\s*[0-9一二三四五六七八九十]+\s*(?:格|块|层|个|方块)?的?[左右]|(?:left|right) of (?:the )?\d+(?:st|nd|rd|th)/iu.test(
            text,
          )
        )
          return true;
      }
      const parts = pairedEnds ? text.split(/和|与|以及|、|还有|\band\b/iu) : [text];
      const ranked = parts.at(-1)!;
      if (
        pairedEnds &&
        (parts.length !== 2 ||
          !(top ? /底|bottom/iu : /顶|top/iu).test(parts[0]!) ||
          !parts.every((p) => /中间|中心|中部|正中|middle|cent(?:er|re)/iu.test(p)))
      )
        return true;
      const upper = /顶[部端上层]?|从上|由上|倒数|自上|\btop\b/iu.test(ranked);
      const lower = /底[部端层]?|从下|由下|地面|自下|\b(?:ground|bottom)\b/iu.test(ranked);
      if (
        upper === lower ||
        upper !== top ||
        (color && !attributesIn(text).has(color)) ||
        /第\s*[0-9一二三四五六七八九十]+\s*层(?:的)?(?:顶|底)/u.test(text)
      )
        return true;
      const positions = [
        ...text.matchAll(
          /(?:第|倒数)\s*(\d{1,2}|[一二三四五六七八九十])|\b(\d{1,2})(?:st|nd|rd|th)\b/gu,
        ),
      ].map((m) => Number(m[1] ?? m[2]) || "零一二三四五六七八九十".indexOf(m[1]!));
      return positions.length !== values.length || positions.some((n, i) => values[i] !== n);
    },
    wording(en: boolean) {
      // A single ordinal cannot restate both targets. Leave this to
      // the full model clarification, which must retain both ends.
      if (pairedEnds) return;
      const end = top ? "top" : "bottom";
      const rank = (n: number) =>
        n +
        (n >= 11 && n <= 13
          ? "th"
          : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"));
      if (
        side &&
        /\b(?:remove|delete|break|take down)\b/iu.test(message) &&
        !/\b(?:and|then|if|unless|don't|never|instead)\b/iu.test(message)
      )
        return en
          ? "Do you mean removing the " +
              rank(values[0]!) +
              " block from the " +
              end +
              " on the " +
              side +
              " side" +
              (color ? " (" + color + ")" : "") +
              "?"
          : "你指的是移除" +
              column +
              "从" +
              origin +
              "数的" +
              ranks +
              (color ? colours[color] + "色方块" : "") +
              "吗？";
      if (en)
        return (
          (side ? "On the " + side + " side, counting from the " : "Counting from the ") +
          end +
          ", the design " +
          (color ? "marks in " + color : "uses") +
          " the " +
          values.map(rank).join(", ") +
          (values.length > 1 ? " positions in order." : " position.")
        );
      return (
        "按方案，" +
        column +
        "从" +
        origin +
        "数，" +
        (color ? colours[color] + "色" : "") +
        (values.length > 1 ? "位置依次是" : "位置是") +
        ranks +
        "。"
      );
    },
  };
}

// Explicit changes to a named axis carry over the other axis. This
// check is intentionally limited to the wording of a block layout.
function axisRevision(previous: string, message: string) {
  const edit =
    /^\*?\s*(forward|back|left|right|up|down)[, ]+not (forward|back|left|right|up|down)[*!. ]*$/iu.exec(
      message.trim(),
    );
  if (
    !edit ||
    !/^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:blocks?|spaces?|tiles?) /iu.test(
      previous,
    ) ||
    /\b(?:not|if|or|walk|turn|go|you|i|me|my)\b|\?/iu.test(previous)
  )
    return;
  const axes: Record<string, string> = {
    forward: "前",
    back: "后",
    left: "左",
    right: "右",
    up: "上",
    down: "下",
  };
  const [replacement, removed] = [edit[1]!.toLowerCase(), edit[2]!.toLowerCase()] as const;
  const original = [
    ...previous
      .toLowerCase()
      .matchAll(/\b(?:blocks?|spaces?|tiles?) (forward|back|left|right|up|down)\b/gu),
  ].map((m) => m[1]!);
  if (!original.includes(removed) || original.includes(replacement)) return;
  const keep = original.map((d) => (d === removed ? replacement : d));
  return {
    note:
      "主人只把方向 " +
      removed +
      " 更正为 " +
      replacement +
      "。描述方块时保留原距离，依次包含 " +
      keep.join("、") +
      "，不要重复旧方向。",
    conflicts(text: string) {
      const mentions = (d: string) =>
        new RegExp(
          "\\b" +
            d +
            "\\b|(?:向|往|朝|偏|移|在|到|正)" +
            axes[d] +
            "|" +
            axes[d] +
            "(?:边|方|侧|移|[一二两三四五六七八九十0-9])",
          "iu",
        ).test(text);
      return (
        keep.some((d) => !mentions(d)) ||
        Object.keys(axes).some((d) => !keep.includes(d) && mentions(d))
      );
    },
  };
}

// An ordered palette, including its empty cells, does not by itself define
// an axis or a starting point. This is only evidence for a description.
function paletteOrder(text: string) {
  const match = /^(?:(\d{1,2})(?:st|nd|rd|th)? (row|column)\s*:\s*)?([a-z ,]+)[.!]?$/iu.exec(
    text.trim(),
  );
  if (!match) return;
  const sequence = match[3]!
    .toLowerCase()
    .split(",")
    .map((s) => s.trim());
  if (
    sequence.length < 2 ||
    sequence.length > 12 ||
    !sequence.includes("empty") ||
    !sequence.some((s) => Object.hasOwn(colours, s)) ||
    !sequence.every((s) => s === "empty" || Object.hasOwn(colours, s))
  )
    return;
  const axis = match[2]?.toLowerCase();
  const zh = axis ? "第" + match[1] + (axis === "row" ? "行" : "列") : "这一组";
  const en = axis ? axis + " " + match[1] : "this group";
  const translated = sequence.map((s) => (s === "empty" ? "空格" : colours[s] + "色"));
  return {
    label: zh + "依次是" + translated.join("、"),
    summary: (english: boolean) =>
      english
        ? "The order for " + en + " is " + sequence.join(", ") + "."
        : zh + "依次是" + translated.join("、") + "。",
    conflicts(reply: string) {
      if (/左|右|最上|最下|顶部|底部|left|right|top|bottom/iu.test(reply)) return true;
      if (axis && !reply.includes(zh) && !reply.toLowerCase().includes(en)) return true;
      let rest = reply.toLowerCase();
      for (const [i, word] of sequence.entries()) {
        const token = word === "empty" ? "空" : translated[i]!;
        const needle = rest.includes(token) ? token : word;
        const index = rest.indexOf(needle);
        if (index < 0) return true;
        rest = rest.slice(index + needle.length);
      }
      return false;
    },
  };
}

// The uncertainty must refer to the disputed property itself. For
// example, "they share a plane, but contact is unconfirmed" still
// asserts coplanarity. A question about contact does not justify it.
function leavesOpen(reply: string, property: RegExp) {
  const clauses = reply.split(
    /(?<=[。！？；.!?;])|(?<=[，,])(?!\s*(?:还是|或者|or\b))|但是|然而|不过|但|\bbut\b/iu,
  );
  const matches = clauses.filter((s) => property.test(s));
  return (
    matches.length > 0 &&
    matches.every(
      (s) =>
        (clauses.length === 1 && /(?:问|核实).{0,10}是否/u.test(s)) ||
        /[?？]|未定|没定|还没|没有确定|尚未|未说明|没说明|不确定|无法确定|不能确定|待确认|待定|未确认|需要确认|没说|未提|没有说明|未指定|未决定|尚不|undecided|not specified|still open|not clear|not (?:yet )?(?:sure|settled|certain|decided|confirmed)|haven't (?:decided|confirmed)/iu.test(
          s,
        ),
    )
  );
}

// A measurement offered as one alternative isn't a settled offset. Keep
// earlier instructions authoritative, and allow a recommendation or a
// question. This only checks a proposed reply in an existing design turn.
function offeredOffset(question: string, history: readonly string[]) {
  // Short alternatives in chat can omit punctuation. In that case one
  // side must only point at an example, not supply another instruction.
  const options = question.split(/\bor\b/iu);
  if (
    options.length < 2 ||
    (!/[?？]\s*$/u.test(question) &&
      !(
        options.length === 2 &&
        options.some((s) => /^(?:here|there|(?:like )?(?:this|that))[,!. ]*$/iu.test(s.trim()))
      ))
  )
    return;
  const distances = (line: string) =>
    measurements(
      line
        .replace(/\b(?:more|extra|blank)\s+/giu, "")
        .replace(/\b(?:an?|single)\s+|\bblocks?\b/giu, ""),
    );
  const pending = distances(question);
  for (const line of history)
    if (!/[?？]|\b(?:or|not|if)\b/iu.test(line)) for (const n of distances(line)) pending.delete(n);
  if (!pending.size) return;
  return (reply: string) =>
    reply.split(/(?<=[。！？；.!?;])|但是|然而|不过|但|\bbut\b/iu).some((line) => {
      if (/建议|推荐|可以考虑|如果|假如|\b(?:suggest|recommend|if|could)\b/iu.test(line))
        return false;
      // A restatement can be declarative and still leave both positions
      // open. Require the reference as well as an explicit disjunction.
      if (
        /(?:那里|这里|原位|原处|原来(?:的)?位置|那个位置|这个位置|\b(?:here|there|same place)\b).{0,8}(?:或(?:者)?|还是|\bor\b)/iu.test(
          line,
        ) &&
        !/已经|选了|选定|就按|决定|确定为|\b(?:chosen|chose|settled|decided)\b/iu.test(line)
      )
        return false;
      const offset =
        /向[上下前后左右]|高|低|升|降|抬|移|偏|间隔|空格|距离|[0-9一二两三四五六七八九十]\s*格|\b(?:spaces?|tiles?|steps?|higher|lower|up|down|back|left|right|forward)\b/iu;
      return (
        offset.test(line) &&
        !leavesOpen(line, offset) &&
        [...distances(line), ...measurements(line, "blocks")].some((n) => pending.has(n))
      );
    });
}

// Check polarity across a short exchange about a bearing. A question
// supplies vocabulary, but does not select the direction. Only validate
// proposed speech. Never derive a movement, a heading or a world position.
function bearingEvidence(message: string, history: readonly string[]) {
  const line = message.trim();
  const prior = history.slice(-4);
  const hasBearing = prior.some((s) => /\b(?:back|behind|away|towards?)\b/iu.test(s));
  const term =
    /^(?:or\s+)?(?:(?:back|behind|backwards?)\s+(?:meaning|means|as in)\s+)?(away|towards?)(?: (?:from )?(me|you))?\s*\?$/iu.exec(
      line,
    );
  const confirms = /^(?:(?:yes|yeah|yep)[, ]+)?away(?:[, ]+(?:yes|yeah|yep))?[.! ]*$/iu.test(line);
  if (!hasBearing || (!term && !confirms)) return;
  const receding = /远离|背离|拉开距离|离.{0,6}更远|\b(?:away|farther|further from)\b/iu;
  const approaching = /(?:向|朝|靠近|接近|指向)(?:着|向)?[你您我]|(?:朝|往)[这那]边|\btowards?\b/iu;
  const toward = term && /^toward/iu.test(term[1]!);
  const subject = term?.[2]?.toLowerCase();
  const selected =
    term &&
    !toward &&
    prior.some((s) =>
      /^(?:away[, ]+(?:yes|yeah|yep)|(?:yes|yeah|yep)[, ]+away)[.! ]*$/iu.test(s.trim()),
    );
  const unresolved = !!term && !selected;
  // A drawing plane can be a better reference than either person's
  // position. Retain it only while the owner is discussing the same axis.
  // A new object, a negation, or an alternative ends the link.
  const depthIndex = prior.findLastIndex((s) =>
    /^into (?:the )?(?:page|screen|plane)[.! ]*$/iu.test(s.trim()),
  );
  const depth =
    !subject &&
    !toward &&
    !unresolved &&
    depthIndex >= 0 &&
    prior
      .slice(depthIndex + 1)
      .every((s) =>
        /^(?:ok(?:ay)?|yes|yeah|yep|lol|away|away[, ]+(?:yes|yeah|yep)|(?:yes|yeah|yep)[, ]+away)[.?! ]*$/iu.test(
          s.trim(),
        ),
      );
  const participant =
    subject === "me"
      ? "玩家（回复时称‘你’）"
      : subject === "you"
        ? "白百合（回复时称‘我’）"
        : undefined;
  return {
    depth,
    // When the direction is the open question, a missing coordinate
    // isn't the problem. Keep the alternatives on the same reference axis.
    openQuestion(en: boolean) {
      if (depth)
        return en
          ? "Here, away means going deeper into the picture, away from the drawing plane."
          : "这里的远离是指从画面向纵深延伸，参照的是画面所在的平面。";
      if (!unresolved) return;
      if (subject) {
        const person = subject === "me" ? (en ? "you" : "你") : en ? "me" : "我";
        return en
          ? "Should the design extend " + (toward ? "toward " : "away from ") + person + "?"
          : "这个摆法是要" +
              (toward ? "朝" : "远离") +
              person +
              (toward ? "这边" : "") +
              "延伸吗？";
      }
      if (!toward)
        return en
          ? "Does back mean farther away from the reference point here?"
          : "你说的往后，是指远离原来的参照点吗？";
    },
    note: depth
      ? "玩家已把远离的方向说明为进入画面纵深。结合这个参照来解释，不能只重复远离的定义，不能换成人物站位。不要把解释当成新的偏移。"
      : unresolved
        ? "这是接着上句追问图案方向。用 chat 说明该方向仍未确定。保留这次问到的" +
          (toward ? "朝向" : "远离") +
          (participant ?? "这一选项") +
          "。不要断言已选定，也不涉及人物移动或现场检查。"
        : "远离是增加与参照点的距离。保留这个方向。若没明确说以谁为准，勿猜测任何人的实际位置。",
    conflicts(reply: string) {
      const relevant = toward ? approaching : receding;
      if (!relevant.test(reply)) return true;
      if (
        depth &&
        (!/纵深|画面深处|向画面内|into the (?:page|screen|plane|picture)/iu.test(reply) ||
          /向外|朝外|移出|伸出|转身|转向|往回|靠近|相机|摄像机|玩家|主人|白百合|[我你您]的?[方位视站]|\bout of the\b/iu.test(
            reply,
          ))
      )
        return true;
      if (unresolved && !leavesOpen(reply, relevant)) return true;
      if (
        !subject &&
        /(?:远离|背离|靠近)(?:了|着)?(?:我|你|您|白百合|主人)|\b(?:away from|towards?) (?:me|you)\b/iu.test(
          reply,
        )
      )
        return true;
      if (
        !toward &&
        !unresolved &&
        approaching.test(reply) &&
        !/不是|并非|而非|而不是|\bnot\b/iu.test(reply)
      )
        return true;
      if (!subject) return false;
      return !(subject === "me" ? /[你您]|主人|玩家|\byou\b/iu : /我|白百合|\bme\b/iu).test(reply);
    },
  };
}

// Discussing how to describe a design is different from specifying its
// geometry. Do not copy an earlier cell or a gap into the new colour group.
function groupingAdvice(message: string, previous: string) {
  const byColour = (s: string) =>
    /\b(?:describe|explain|organize|list|go through)\b/iu.test(s) &&
    /\b(?:one colou?r|by colou?r|each colou?r|colou?r by colou?r)\b/iu.test(s);
  const continueAdvice =
    byColour(previous) &&
    /^(?:and |then )?(?:build|go|start|work) from there\s*\?$/iu.test(message.trim());
  const method = byColour(message) && /\?|easier|simpler|better/iu.test(message);
  const focus =
    /^(?:(?:ok(?:ay)?|now|then)[,!. ]+)?(?:let['’]?s |we can )?(?:finish(?: up)?|work on|do|switch to|start with|move on to) (?:the )?([a-z]+?)(?:s| blocks?)?(?: now| then)?[.! ]*$/iu.exec(
      message.trim(),
    );
  const key = focus?.[1]?.toLowerCase();
  const colour =
    key && Object.hasOwn(colours, key) ? { en: key, zh: colours[key] + "色" } : undefined;
  if (!method && !continueAdvice && !colour) return;
  return {
    note: colour
      ? "切换讨论的颜色为" + colour.zh + "。没有指定新落点，不能推测填哪一格，也没有施工凭据。"
      : "玩家征求讲解图案的方法。直接回应按颜色分组的建议，说明如何从一组过渡到下一组，不复述先前某行某列，不声称动工。",
    conflicts(line: string) {
      if (
        /第\s*[0-9一二两三四五六七八九十]+\s*[行排列格]|填入|填满|空[位格]|位于|放(?:在|置在)|放到|延伸到|\b(?:row|column|gap|empty cell|fill in)\b/iu.test(
          line,
        )
      )
        return true;
      const names = [...attributesIn(line)].filter((n) => Object.hasOwn(colours, n));
      return colour
        ? !names.includes(colour.en) || names.some((n) => n !== colour.en)
        : !/颜色|同色|分组|\b(?:colou?rs?|groups?)\b/iu.test(line) ||
            !/先|再|依次|方便|容易|清楚|有助|建议|可以|\b(?:first|then|easier|clearer|simpler|recommend|can)\b/iu.test(
              line,
            );
    },
    summary(en: boolean) {
      if (colour)
        return en
          ? "The next part of the design is " + colour.en + "."
          : "接下来讨论" + colour.zh + "的部分。";
      if (continueAdvice)
        return en
          ? "Yes. Use one colour group as a reference for the next one."
          : "可以，先定好一组，再用它做参照说明下一种颜色的位置。";
      return en
        ? "One colour at a time is easier to follow. Start with the first block of that colour."
        : "按颜色分组会更清楚。可以先说一种颜色的起点，再描述同色方块的相对位置。";
    },
  };
}

// The owner's words and our own candidate interpretations are different
// evidence. In particular a chain of clarification questions must not
// become the model's only examples of how to respond.
export function designDiscussion(
  message: string,
  owners: readonly string[],
  recalled: readonly DesignColour[] = [],
) {
  const history = owners.slice(-6);
  const source = [...history, message].join(" ");
  const specified = blockMention(message);
  const namedColours = blockColours(message);
  const offset = continuedOffset(history.at(-1) ?? "", message);
  const askedColor = /^([a-z]+)\s*\?$/iu.exec(message.trim())?.[1]?.toLowerCase();
  const colorCheck = askedColor && Object.hasOwn(colours, askedColor) ? askedColor : undefined;
  // Preserve polarity in a *proposed reply* even when a particle is
  // separated from its verb. No target or permission is derived here.
  const extraction = /\btake (?:out|off|(?:[a-z0-9]+ ){1,5}(?:out of|off))\b/iu;
  const asksRemoval = (s: string) =>
    (/\b(?:delete|remove|break|knock out|get rid of|take down)\b/iu.test(s) ||
      (extraction.test(s) && (/\bblocks?\b/iu.test(s) || !!recalledColour(s)))) &&
    !/[?？]|\b(?:don't|do not|didn't|not|never|instead|without|if|unless)\b/iu.test(s);
  // A coordinated noun phrase carries the previous predicate only for
  // speech validation. This never selects a target or permits destruction.
  const previous = history.at(-1) ?? "";
  const furtherRemoval =
    asksRemoval(previous) &&
    !/\b(?:and|then|add|place|build|put|move|make|or)\b/iu.test(previous) &&
    /^and (?:the |both )?(?:(?:\d{1,2}|two|other|middle|left|right|top|bottom|outer|inner) ){0,4}(?:blocks?|ones?|sides?|corners?|edges?|rows?|columns?)[.! ]*$/iu.test(
      message.trim(),
    );
  const removalRequested = asksRemoval(message) || furtherRemoval;
  const takeOut = removalRequested && extraction.test(message);
  const addOneAbove =
    /\banother (?:one )?on top of (?:that|it|this)\b/iu.test(message) &&
    !/[?？]|\b(?:not|never|or|instead|unless|if)\b/iu.test(message);
  const removal =
    /\b(?:delete|remove|break) (?:the )?(?:bottom(?:most)?|lowest) (?:([a-z]+) )?(one|blocks?)[. !]*$/iu.exec(
      message.trim(),
    );
  const name = removal?.[1]?.toLowerCase();
  const bottomRemoval =
    removal &&
    (!name || Object.hasOwn(colours, name)) &&
    !/[?？]|\b(?:not|don't|instead|if|never|except|or|without)\b/iu.test(message)
      ? {
          en:
            "the bottom " +
            (name ? name + " " : "") +
            (removal[2]!.toLowerCase() === "blocks" ? "blocks" : "block"),
          zh: "最下方的" + (name ? colours[name] + "色" : "") + "方块",
        }
      : undefined;
  const column =
    /^(?:(?:place|put|stack) )?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?: blocks?)? on top of (each other|that|it|this)[!. ]*$/iu.exec(
      message.trim(),
    );
  const quantity = column ? Number(column[1]) || units.indexOf(column[1]!.toLowerCase()) : 0;
  const stackSize = quantity > 0 && quantity <= 64 ? quantity : undefined;
  const together = column?.[2]?.toLowerCase() === "each other";
  const mentionsDesign =
    /\b(?:rows?|pillars?|posts?|columns?|walls?|cubes?|towers?|staircases?|stairs?|rings?|hors?eshoes?|steps? (?:of|on|above)|patterns?|shapes?|structures?|squares?|[a-z]+ blocks? (?:in|on|to|next|underneath)|place (?:a|one|two|another))\b/iu;
  // Acknowledging an ordered list must not restore a superseded mark
  // from an earlier design. Only inherit across consecutive short replies.
  const ack =
    /^(?:(?:ah|oh?)[, ]+)?(?:ok(?:ay)?|yeah|yes|yep|got it|i see|understood|gotcha|nice|good|great|perfect|excellent|cool)[.! ,]*$/iu;
  const backchannel = (s: string) =>
    ack.test(s.trim()) ||
    /^(?:(?:ok(?:ay)?|yeah|yes|yep|great|nice|awesome)[,.! ]+)?(?:(?:just|exactly) )?like that[!. ]*$/iu.test(
      s.trim(),
    );
  const shortAck = backchannel(message);
  const previousDetail = history.findLast((s) => !backchannel(s));
  const referenceLine = (shortAck ? previousDetail : message) ?? "";
  const beforeReference = shortAck ? history.slice(0, history.lastIndexOf(referenceLine)) : history;
  const bearing = bearingEvidence(referenceLine, beforeReference);
  // A player who has just run out of material is asking for a workable
  // alternative, not granting permission to replace blocks or to gather.
  const shortage = (s: string) =>
    /^i\b[^?!]{0,28}\bout of (?:\w+ )?(?:blocks?|planks?|materials?|supplies)[!. ]*$/iu.test(
      s.trim(),
    );
  const substitution =
    shortage(previous) &&
    /\b(?:different|another|change|switch|other|instead)\b/iu.test(message) &&
    /\b(?:col+ou?r|materials?|blocks?|planks?)\b/iu.test(message) &&
    /[?？]/u.test(message) &&
    !/\b(?:never|not|don't|can't|shouldn't)\b/iu.test(message);
  const palette = paletteOrder(message);
  const grouping = groupingAdvice(message, previous);
  const freeStart =
    /^anywhere[?!. ]*$/iu.test(message.trim()) && history.slice(-2).some((s) => !!paletteOrder(s));
  const startChanged =
    /\b(?:take (?:that|it) back|actually|instead|i meant)\b/iu.test(message) &&
    /\b(?:middle|cent(?:er|re))\b/iu.test(message) &&
    /^anywhere[!. ]*$/iu.test(previous.trim()) &&
    history.some((s) => !!paletteOrder(s));
  // The two offsets remain relevant while the owner clarifies a viewpoint
  // or points at a candidate. Stop at a new instruction or correction.
  const checkingOffset = /^(?:right )?(?:here|there|like this|like that)\s*\?$/iu.test(
    message.trim(),
  );
  const offsetHistory = history.slice();
  if (checkingOffset)
    while (
      offsetHistory.length &&
      (ack.test(offsetHistory.at(-1)!.trim()) ||
        /^(?:to |on )?(?:my|your) (?:left|right)\s*\?$/iu.test(offsetHistory.at(-1)!.trim()))
    )
      offsetHistory.pop();
  const earlierOffset =
    checkingOffset && offsetHistory.length >= 2
      ? continuedOffset(offsetHistory.at(-2)!, offsetHistory.at(-1)!)
      : undefined;
  // "Like that" points at an unobserved example. It cannot settle
  // whether to stack the parts or to use the alternative arrangement.
  const arrangement = shortAck ? (previousDetail ?? "") : message;
  const openArrangement =
    /\bon top of each other\b/iu.test(arrangement) &&
    /\bor\b/iu.test(arrangement) &&
    /[?？]/u.test(arrangement);
  const noRepeat =
    /^(?:no|nope|nah)[.! ]*$/iu.test(message.trim()) &&
    /\b(?:repeat|again|one more time)\b/iu.test(previous) &&
    /[?？]/u.test(previous) &&
    !/\b(?:not|don't|never|or|instead)\b/iu.test(previous);
  const stairs = /\b(?:stairs?|staircases?|steps?)\b/iu.test(message);
  const openSlope =
    stairs &&
    /\bdiagonal(?:ly)?\b/iu.test(message) &&
    !/\b(?:left|right|north|east|west|south|each|per|\d+|one)\b/iu.test(message);
  const inwardStep =
    stairs &&
    /\b(?:1|one)(?: block| space| tile)? towards? (?:the |teh )?cent(?:re|er)\b/iu.test(message) &&
    !/[?？]|\b(?:not|or|instead|if)\b/iu.test(message);
  const objectFace = /\bthe face\b/iu.test(message) && /\bdirection\b/iu.test(message);
  const asksFace =
    objectFace &&
    /^(?:is|does|should)\b|[?？]/iu.test(message.trim()) &&
    !history.some((s) => /\bface\b/iu.test(s) && /\bdirection\b/iu.test(s) && !/[?？]/u.test(s));
  const shapeName =
    /^(?:is|should|will) (?:it|this|that)(?: be)? (?:another |an? )?["'“‘]?([a-z])["'”’]?[- ]shape(?:d)?\s*[?？]$/iu
      .exec(message.trim())?.[1]
      ?.toUpperCase();
  const openShape =
    shapeName &&
    !history.some(
      (s) =>
        !/[?？]/u.test(s) && new RegExp("\\b" + shapeName + "[- ]shape(?:d)?\\b", "iu").test(s),
    )
      ? shapeName
      : undefined;
  const rank =
    rankEvidence(message) ??
    (shortAck && previousDetail && /\b(?:pattern|order|sequence)\b/iu.test(previousDetail)
      ? rankEvidence(previousDetail)
      : undefined);
  const ownerShort = shortage(message);
  const stairQuestion =
    /\bhow many (?:more )?(?:stairs?|steps?)\b/iu.test(message) &&
    !history.some((s) =>
      /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:stairs?|steps?)\b/iu.test(s),
    );
  const repeats =
    /\b(?:do|repeat)(?: that| it| this)? (\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten) more times\b/iu.exec(
      message,
    )?.[1];
  const repeatCount = repeats ? Number(repeats) || units.indexOf(repeats.toLowerCase()) : 0;
  const groundSource = (shortAck ? previousDetail : message) ?? "";
  const restingOnGround =
    /\b(?:built|placed|made|sit|stand|go|rest|be) (?:directly )?on (?:the )?ground\b/iu.test(
      groundSource,
    ) && !/[?？]|\b(?:not|never|if|unless)\b[^.!]{0,35}\bon (?:the )?ground\b/iu.test(groundSource);
  // A revision to the distance out from a face is not a new top layer.
  const outwardLength =
    /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)(?: blocks?)? out\b/iu;
  const outwardRevision =
    /\b(?:make (?:that|it)|change (?:that|it) to|extend (?:that|it))\b/iu.test(message) &&
    outwardLength.test(message) &&
    !/[?？]|\b(?:not|if|or)\b/iu.test(message) &&
    history.slice(-3).some((s) => outwardLength.test(s));
  if (
    !ownerShort &&
    !substitution &&
    !bearing?.depth &&
    !outwardRevision &&
    !(restingOnGround && /\bblocks?\b/iu.test(source)) &&
    !stairQuestion &&
    !(repeatCount > 0) &&
    !stackSize &&
    !bottomRemoval &&
    !takeOut &&
    !specified &&
    !palette &&
    !grouping &&
    !freeStart &&
    !startChanged &&
    !earlierOffset &&
    !openArrangement &&
    !noRepeat &&
    !objectFace &&
    !openShape &&
    !offset &&
    !rank &&
    !/\b(?:objects?|shapes?|structures?|blocks?) (?:will|can|should|are|is|would)(?: be)? (?:floating|suspended|hovering)\b/iu.test(
      source,
    ) &&
    !mentionsDesign.test(source)
  )
    return;
  const claims = claimEvidence([...history, message], recalled);
  const unconfirmedOffset = offeredOffset(message, history);
  const floating = /\b(?:floating|suspended|hovering)\b/iu;
  const raised = /浮|悬|离地|\b(?:floating|suspended|hovering|off the ground)\b/iu;
  const floatingChoice =
    floating.test(message) && /\bor\b/iu.test(message) && /[?？]/u.test(message);
  const floatingPart =
    floating.test(message) && !/[?？]|\b(?:if|or|not|never|no)\b/iu.test(message);
  const unknownPalette =
    /\b(?:not using|aren['’]t using|haven['’]t used|unused|left out|leaving out)\b/iu.test(
      message,
    ) &&
    !blockColours(source).length &&
    !recalled.length;
  // A similar outline does not put a new shape next to the blocks
  // inside the original. A stated distance or anchor takes precedence.
  const unlocatedCopy =
    /\b(?:shapes?|patterns?|structures?|figures?) (?:like|similar to) (?:this|that|these|those)\b/iu.test(
      message,
    ) &&
    !/\b(?:blocks?|tiles?|spaces?|above|below|under|behind|beside|near|between|adjacent|left|right|front|back|top|bottom|diagonal(?:ly)?|next to|on|at)\b/iu.test(
      message,
    );
  const gridShape =
    /\b(?:[23][ -]?d(?:imensional)?|two[ -]dimensional|three[ -]dimensional)\b/iu.test(message) &&
    /\b(?:rows?|columns?)\b/iu.test(message) &&
    !/\b(?:each|every|per|blocks?|tall|high|long)\b/iu.test(message);
  const referenced = /\b(?:pillars?|columns?|posts?)\b/iu.test(message)
    ? "pillar"
    : /\b(?:rows?|lines?)\b/iu.test(message)
      ? "row"
      : undefined;
  const earlierPart = recalled.find((f) => f.part === referenced);
  const earlierColour = earlierPart?.colour;
  const accents = [...new Set(earlierPart?.marks?.map((m) => m.colour) ?? [])].filter(
    (c) => c !== earlierColour && Object.hasOwn(colours, c),
  );
  const additionalColour = /\b(?:more|another) ([a-z]+) ones?\b/iu
    .exec(message)?.[1]
    ?.toLowerCase();
  const matches =
    additionalColour && Object.hasOwn(colours, additionalColour)
      ? recalled.filter((f) => f.colour === additionalColour)
      : [];
  const previousPart = matches.length === 1 ? matches[0] : undefined;
  const referent =
    previousPart &&
    {
      pillar: { zh: "立柱", match: /柱|柱体|pillars?|columns?|posts?/iu },
      row: { zh: "整排", match: /排|行|rows?|lines?/iu },
      tower: { zh: "塔", match: /塔|towers?/iu },
      wall: { zh: "墙", match: /墙|walls?/iu },
      staircase: { zh: "楼梯", match: /楼梯|阶梯|台阶|stairs?/iu },
    }[previousPart.part];
  const alternative = /\b(?:another|any other) ([a-z]+)\s*\?$/iu
    .exec(message.trim())?.[1]
    ?.toLowerCase();
  const shade = alternative && Object.hasOwn(colours, alternative) ? alternative : undefined;
  const colourQuestion = earlierColour && /\bwhat colou?rs?\b/iu.test(message);
  const extendsRows =
    earlierColour &&
    referenced === "row" &&
    /\bparallel (?:lines|rows)\b/iu.test(message) &&
    ![...attributesIn(message)].some((key) => Object.hasOwn(colours, key)) &&
    history.some((s) => /\b(?:like|parallel to) the\b/iu.test(s));
  const numberedRow = /\brow of (\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/iu;
  const scopeQuestion =
    /^(?:on )?both sides\s*\?$/iu.test(message.trim()) && /\beach\b/iu.test(history.at(-1) ?? "");
  const priorQuantity = numberedRow.exec(history.at(-1) ?? "")?.[1]?.toLowerCase();
  const rowLength = priorQuantity && (Number(priorQuantity) || units.indexOf(priorQuantity));
  const inventoryColour = /\b(?:the )?only ([a-z]+) (?:that )?i have\b/iu
    .exec(message)?.[1]
    ?.toLowerCase();
  const ownColour =
    inventoryColour && Object.hasOwn(colours, inventoryColour) ? inventoryColour : undefined;
  const siteCheck =
    (/\b(?:right place|right spot|correct positions?|too close|too far)\b/iu.test(message) ||
      (/\b(?:block|column|row|pillar|stack)\b/iu.test(message) &&
        /\b(?:put down|placed|built|positioned)\b/iu.test(message) &&
        /\b(?:correct|right)\b/iu.test(message))) &&
    /[?？]/u.test(message);
  const freeDirection = /^(?:in )?any direction[.! ]*$/iu.test(message.trim());
  const farthestFromBot = /\b(?:farthest|furthest|closest|nearest) (?:from|to) you\b/iu.test(
    message,
  );
  const offeredPattern =
    /\b(?:will|does|should)\b.*\brepeat\b/iu.test(message) &&
    /[?？]/u.test(message) &&
    !history.some((s) => /\b(?:repeat|repeating|alternat\w*)\b/iu.test(s) && !/[?？]/u.test(s));
  const revision = axisRevision(history.at(-1) ?? "", message);
  const extra =
    /^(?:(?:and|then|place|put|add) )*another (\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)[!. ]*$/iu;
  const sameSeries =
    extra.test(message.trim()) && history.findLast((line) => !extra.test(line.trim()));
  const side =
    sameSeries && !/\b(?:each|both|or|not)\b/iu.test(sameSeries)
      ? /\bto the (left|right) of\b/iu.exec(sameSeries)?.[1]?.toLowerCase()
      : undefined;
  const hollow = /\bhollow\b/iu.test(source);
  const opening =
    /\bhole\b/iu.test(source) &&
    /\b(?:posts?|rows?|stacks?|columns?|squares?|frames?)\b/iu.test(source) &&
    !/\b(?:mines?|caves?|caverns?|tunnels?|ravines?|pits?)\b/iu.test(source);
  const nonPerson =
    /\b(?:it|those|that|them|posts?|row)\b/iu.test(message) &&
    !/\b(?:your|you|my|me|mine|myself|yourself)\b/iu.test(message);
  const row = /\b(?:row|column|posts?|pillars?)\b/iu.test(message);
  const orientStructure =
    /\b(?:perpendicular|parallel|shift|offset)\b/iu.test(message) &&
    /\b(?:walls?|columns?|cubes?|rows?|structures?)\b/iu.test(source) &&
    !/\b(?:you|i|me|yourself|turn|walk|face|look)\b/iu.test(message);
  const height =
    /\b(?:the|this|that) (?:left |right )?(?:column|pillar|post)(?: on (?:the )?(?:right|left))? (?:have|be|to be|should have) (\d{1,2})\b/iu.exec(
      message,
    )?.[1];
  const uniformName = /^(?:is (?:it|that) )?all ([a-z]+)\s*\?$/iu
    .exec(message.trim())?.[1]
    ?.toLowerCase();
  const uniform =
    uniformName && Object.hasOwn(colours, uniformName) ? colours[uniformName] : undefined;
  const gap = /\b(?:into|in) (?:the |that )?(?:space|gap)\b/iu.test(message);
  const ownerOffer =
    /\bi(?: (?:can|will|could|might|am going to)|['’](?:m going to|ll))\b/iu.test(message) &&
    !/\b(?:you|your|we)\b/iu.test(message);
  const orientation = /^(?:vertical or horizontal|horizontal or vertical)[?!. ]*$/iu.test(
    message.trim(),
  )
    ? blockMention(history.at(-1) ?? "")
    : undefined;
  const last = history.at(-1) ?? "";
  // A question about another landmark or plane does not revise the plan.
  // Keep the original owner evidence separate from the proposed interpretation.
  const edgeMidpoint = /\b(?:middle|cent(?:er|re)) of (?:the |that |this )?(?:edge|side)\b/iu;
  const areaMidpoint =
    /\b(?:middle|cent(?:er|re)) of (?:the |that |this )?(?:(?:build|building) )?(?:area|grid|platform|floor)\b/iu;
  const priorMidpoint = history.findLast((s) => edgeMidpoint.test(s) || areaMidpoint.test(s));
  const midpointQuestion =
    /[?？]\s*$/u.test(message) &&
    !/\b(?:not|or|instead)\b/iu.test(message) &&
    areaMidpoint.test(message) &&
    !!priorMidpoint &&
    edgeMidpoint.test(priorMidpoint) &&
    !/[?？]|\b(?:not|or|instead)\b/iu.test(priorMidpoint);
  const plane = /\b(?:in (?:the )?(?:same )?plane with|coplanar with)\b/iu;
  const surface = /\bflat (?:against|on) (?:the |that |this )?(?:surface|floor|ground)\b/iu;
  const otherPlane = /^or perpendicular\s*[?？]$/iu;
  const unresolved = (relation: RegExp) =>
    !history.some((s) => relation.test(s) && !/[?？]|\b(?:or|not|if)\b/iu.test(s));
  const planeOptions =
    (otherPlane.test(message.trim()) && plane.test(last) && /[?？]/u.test(last)) ||
    (shortAck && otherPlane.test(last.trim()) && plane.test(history.at(-2) ?? ""));
  const planeQuestion =
    unresolved(plane) && (planeOptions || (plane.test(message) && /[?？]\s*$/u.test(message)));
  const surfaceQuestion =
    surface.test(message) && /[?？]\s*$/u.test(message) && unresolved(surface);
  const queriedAngle =
    /^(?:is (?:it|that|this) )?(parallel|perpendicular) to\b[^?？,，.！!]+[?？]$/iu
      .exec(message.trim())?.[1]
      ?.toLowerCase();
  const openAngle =
    queriedAngle && unresolved(new RegExp("\\b" + queriedAngle + "\\b", "iu"))
      ? queriedAngle === "parallel"
        ? { zh: "平行", en: "parallel", term: /平行|\bparallel\b/iu }
        : { zh: "垂直", en: "perpendicular", term: /垂直|直角|\bperpendicular\b/iu }
      : undefined;
  const allOf = /^all ([a-z]+)\s*[?？]$/iu.exec(message.trim())?.[1]?.toLowerCase();
  const openColour =
    allOf &&
    Object.hasOwn(colours, allOf) &&
    unresolved(new RegExp("\\ball " + allOf + "\\b", "iu"))
      ? { en: allOf, zh: colours[allOf] + "色" }
      : undefined;
  // Only check statements about a design. An open question, the player's
  // own progress report or a visual analogy is not evidence of game state.
  const axisOpen =
    /^(?:vertical or horizontal|horizontal or vertical)[?!. ]*$/iu.test(message.trim()) &&
    !history.some(
      (s) => /\b(?:vertical|horizontal)(?:ly)?\b/iu.test(s) && !/[?？]|\bor\b/iu.test(s),
    );
  const facingMiddle =
    /^(?:is (?:it|that|this) )?facing (?:towards? )?(?:the )?(?:middle|cent(?:er|re))\s*\?$/iu.test(
      message.trim(),
    );
  const drawingDepth =
    /\b(?:into|out of) (?:the )?(?:page|screen|plane)\b/iu.test(referenceLine) &&
    history.some((s) => /\b(?:behind|back|away|towards?|depth|above|drawing)\b/iu.test(s));
  const bilateral =
    /\b(?:both (?:sides|directions|ways)|either side|each side|left and right|right and left|outwards?|symmetrically|mirror)\b/iu.test(
      source,
    );
  // Preserve a new explicit anchor even after a different endpoint was
  // discussed. These checks only constrain what can be said in chat.
  const middleAnchor =
    /\bfrom (?:the )?(?:middle|cent(?:er|re)) (?:[a-z]+ )?(?:block|column|pillar)\b/iu.test(
      referenceLine,
    ) && !/[?？]|\b(?:not|or|if|instead|unless)\b/iu.test(referenceLine);
  const inwardAxis =
    /\b(?:blocks?|spaces?) in\b.*\btowards? (?:me|you)\b/iu.test(message) && /[?？]/u.test(message);
  const oppositeSpeaker = /\bopposite\b.*\byou(?:['’]re| are) (?:currently )?on\b/iu.test(
    referenceLine,
  );
  const awayFromBot =
    /\bfacing away from you\b/iu.test(referenceLine) &&
    !/\b(?:not|or|if|unless|instead)\b|[?？]/iu.test(referenceLine);
  const parallelTo = awayFromBot
    ? /\bparallel to (?:the )?([a-z]+)\b/iu.exec(referenceLine)?.[1]?.toLowerCase()
    : undefined;
  const parallelColour = parallelTo && Object.hasOwn(colours, parallelTo) ? parallelTo : undefined;
  // A standalone "parallel to ..." adds a reference, not a repaint.
  // Keep the latest explicit row colour through a shape or facing follow-up.
  const lastPaint =
    parallelColour && /^\s*parallel to\b/iu.test(referenceLine)
      ? history.slice(-3).findLast((s) => !!recalledColour(s))
      : undefined;
  const parallelSubject =
    lastPaint &&
    /\b(?:row|line|stack|column) of\b/iu.test(lastPaint) &&
    !multipleDesignColours(lastPaint) &&
    !/[?？]|\b(?:not|if|or|instead)\b/iu.test(lastPaint)
      ? recalledColour(lastPaint)
      : undefined;
  const wideSide =
    /\b(?:broad|wide) side of (?:the )?(?:[a-z]+ )?(?:square|plate|wall|panel|rectangle)\b/iu.test(
      referenceLine,
    ) && !/\b(?:not|if|or|instead)\b/iu.test(referenceLine);
  const faceSide = wideSide && /\bface (?:the )?(?:broad|wide) side\b/iu.test(referenceLine);
  const glyph = /\b(?:into|like|shape of|letter) (?:an? )?["'“‘]([a-z])["'”’]/iu.exec(message)?.[1];
  const glyphColour =
    glyph &&
    (recalledColour(message) ??
      (/\b(?:this|that|it|them) into\b/iu.test(message) &&
      /\b(?:rows?|lines?|blocks?)\b/iu.test(last) &&
      !/[?？]|\b(?:not|or|if)\b/iu.test(last)
        ? recalledColour(last.split(/\b(?:above|on top of|below|next to|behind)\b/iu)[0]!)
        : undefined));
  const illustration = /^(?:it|that|this) looks like an? ([A-Z])[.! ]*$/u.exec(message.trim())?.[1];
  const visualJoke =
    /\b(?:joke|pun)\b/iu.test(message) && history.some((s) => /^[A-Z]{2,5}[! ]*$/u.test(s));
  const room = /\benough (?:space|room)\b/iu.test(message);
  const roomQuestion = room && /[?？]|\b(?:do|will|can|are) (?:we|you|i)\b/iu.test(message);
  const extremeHeight =
    /\b(?:top|bottom|highest|lowest|uppermost|lowermost|topmost|bottommost)\b/iu;
  const unspecifiedHeight =
    /\b(?:staircase|stairs?|steps?)\b/iu.test(source) &&
    (room || /\b(?:more|another|extra|additional)\b/iu.test(message)) &&
    !extremeHeight.test(message) &&
    !extremeHeight.test(last);
  const columnChoice =
    /\bor\b/iu.test(message) &&
    /\b(?:centre|center)\b/iu.test(message) &&
    /\b(?:above|on top of|floating)\b/iu.test(message) &&
    /[?？]/u.test(message);
  // Preserve the speaker in a relative offset. A later acknowledgement
  // can inherit that reference only across other acknowledgements.
  const openDirections = (shortAck ? previousDetail : message) ?? "";
  const changedFacing =
    !/[?？]|\b(?:if|or|not|never)\b/iu.test(openDirections) &&
    /\b(?:oriented differently|fac(?:e|ing) (?:a )?different (?:way|direction)|different (?:orientation|direction)s?)\b/iu.test(
      openDirections,
    );
  const parallelChoice =
    /\b(?:towards? (?:me|you) or parallel|parallel or towards? (?:me|you))\b/iu.test(
      openDirections,
    );
  const cornerScope =
    /^(?:at |on |in )?(?:all |each )(?:four |4 )?corners?[.! ]*$/iu.test(message.trim()) &&
    previousDetail &&
    /\bcorners?\b/iu.test(previousDetail) &&
    !/\b(?:remove|delete|break|destroy)\b/iu.test(previousDetail);
  const recentAxis = history.findLast((line) =>
    /\b(?:parallel|towards? (?:me|you))\b/iu.test(line),
  );
  const unresolvedAxis =
    !parallelChoice &&
    recentAxis &&
    /\bor\b/iu.test(recentAxis) &&
    /\bparallel\b/iu.test(recentAxis) &&
    /\btowards? (?:me|you)\b/iu.test(recentAxis) &&
    !/\b(?:parallel|towards?|instead|rather|first option|second option)\b/iu.test(message);
  const proposedScope = /\b(?:all|each|every) (?:four |4 )?corners?\b/iu;
  const sameCorners =
    proposedScope.test(message) && (cornerScope || proposedScope.test(previousDetail ?? ""));
  const cornerDetail = sameCorners
    ? history.findLast(
        (s) =>
          /\bcorners?\b/iu.test(s) &&
          /\b(?:column|pillar|row|blocks?)\b/iu.test(s) &&
          !/\b(?:remove|break|destroy|delete)\b/iu.test(s),
      )
    : undefined;
  // Extending a design to more corners does not change an individual
  // column's height. Do not count the corners themselves as blocks.
  const unitCount =
    cornerDetail && /\b(?:column|row|stack|pillar) of (\d{1,2}|[a-z]+)\b/iu.exec(cornerDetail)?.[1];
  const perCorner = unitCount ? Number(unitCount) || units.indexOf(unitCount.toLowerCase()) : 0;
  const directionsOffered = /\bstraight or spiral\w*\b|\bspiral\w* or straight\b/iu;
  const directionOpen =
    directionsOffered.test(message) &&
    !history.some(
      (line) => !/[?？]|\bor\b/iu.test(line) && /\b(?:straight|spiral\w*)\b/iu.test(line),
    );
  const straight = /^straight[.! ]*$/iu.test(message.trim()) && directionsOffered.test(last);
  const atopPlural =
    /\b(?:on top of|above) (?:the |these |those )?(?:posts|columns|pillars|blocks)\b/iu.test(
      message,
    ) && !/\b(?:each|every|per|both|either|apiece)\b/iu.test(message);
  const cap =
    atopPlural && !/[?？]|\b(?:instead|not|if|remove|delete)\b/iu.test(message)
      ? /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?: blocks?)? (?:on top of|above)\b/iu
          .exec(message)?.[1]
          ?.toLowerCase()
      : undefined;
  const capTotal = cap ? Number(cap) || units.indexOf(cap) : 0;
  const reportedPart = /\b([a-z]{2,16})(?:['’]s| is) (?:done|finished|complete)\b/iu;
  const reportsBody =
    /^(?:(?:great|good|ok(?:ay)?|cool|nice|perfect)[.,! ]+)?(?:the )?(?:body|main part|main section)(?:['’]s| is) (?:done|finished|complete)[.! ]*$/iu.test(
      message.trim(),
    );
  const afterPart = reportedPart.test(last) && /\b(?:switch|change) to\b/iu.test(message);
  const lastPerspective = shortAck ? previousDetail : message;
  const direction =
    lastPerspective && !/[?？]|\b(?:not|or|than|instead|farther|away)\b/iu.test(lastPerspective)
      ? /\b(?:towards?|closer to|nearer to) (you|me)\b/iu.exec(lastPerspective)
      : undefined;
  const toBot = direction ? direction[1]!.toLowerCase() === "you" : undefined;
  const quotedPlacement =
    /\b(?:u|you) (?:just |already )?(?:placed|put|built|laid|made|created|added)\b/iu.test(source);
  const adjacent =
    /\b(?:next to|beside|alongside) (?:those|them|that)\b/iu.test(message) &&
    /\b(?:row|column|line) (?:of )?[a-z]+ blocks?\b/iu.test(last);
  const edgeChoice =
    /\bedge\b/iu.test(message) && /\bor\b/iu.test(message) && /\bcent(?:er|re)\b/iu.test(message);
  const edgeAnswer = /^(?:along|on) (?:the )?edge[.! ]*$/iu.test(message.trim());
  const previousAxisOpen =
    /^(?:vertical or horizontal|horizontal or vertical)[?!. ]*$/iu.test(last.trim()) &&
    !/\b(?:horizontal|vertical)(?:ly)?\b/iu.test(message);
  const extension = /\b(?:extend|lengthen|continue) (?:that|it|this)\b/iu.test(message);
  const newPart =
    /\banother (?:one )?(?:in front of|beside|behind|above|below|next to) (?:that|it|this)\b/iu.test(
      message,
    );
  const object =
    newPart || extension
      ? history.findLast(
          (s) =>
            /\b(?:blocks?|rows?|lines?)\b/iu.test(s) && !/[?？]|\b(?:no|not|or|if)\b/iu.test(s),
        )
      : undefined;
  const inherited =
    object &&
    recalledColour(
      object.split(/\b(?:between|above|below|next to|in front of|behind|on top of|beside)\b/iu)[0]!,
    );
  const previouslyMarked = recalled.find((p) => p.part === "pillar")?.marks;
  const markedPattern =
    previouslyMarked &&
    previouslyMarked.length >= 2 &&
    (offeredPattern ||
      (shortAck &&
        /\brepeat\b/iu.test(previousDetail ?? "") &&
        /[?？]/u.test(previousDetail ?? "")))
      ? previouslyMarked
      : undefined;
  const patternNote = markedPattern
    ?.map(
      (m, i) =>
        "第" +
        (i + 1) +
        "根柱子" +
        (m.from === "top" ? "从顶往下" : "从底往上") +
        "第" +
        m.ordinal +
        "格" +
        colours[m.colour] +
        "色",
    )
    .join("，");
  const notes = [
    ...(drawingDepth
      ? [
          "文中画面是图案所在的平面。说清楚相对这个平面的纵深方向，保留方块及参照。不要转成玩家的视角操作。",
        ]
      : []),
    ...(floatingChoice
      ? ["悬空是所问的备选摆法，必须保留该选项。没有新证据时说明间隔还需确认，不能只回答是否对齐。"]
      : []),
    ...(floatingPart
      ? [
          "保留离地悬空的条件，不补充间距、高度或对齐关系。普通木板和羊毛可以悬空，放置时可能需要临时垫块。不得断言必须拴绳或永久支撑。",
        ]
      : []),
    ...(outwardRevision
      ? ["这句改的是向外伸出的长度。保留向外方向和新长度，不要换成顶层的方块数。"]
      : []),
    ...(restingOnGround
      ? [
          "这次指定在地面建。注意省略谓语的否定句可能是在否定上一轮说的悬空，不能同时说这一件离地又落地。",
        ]
      : []),
    ...(unknownPalette
      ? ["目前没有给出配色清单，不能猜用了或没用哪些颜色。让对方补充候选范围。"]
      : []),
    ...(unlocatedCopy
      ? [
          "相似指轮廓。新图形的位置没有指定，不能沿用原图内部的方块作定位参照。只引用本句给出的关系。",
        ]
      : []),
    ...(gridShape ? ["维度和行列数是不同的属性，不代表每行或每列分别放几块。"] : []),
    ...(bearing ? [bearing.note] : []),
    ...(grouping ? [grouping.note] : []),
    ...(palette
      ? ["保留给定格子的顺序和空格，不推断左右或上下。只复述这一行或列的顺序。" + palette.label]
      : []),
    ...(freeStart ? ["讨论的是整组的起点能否任选，保留内部顺序，不要重新分配颜色。"] : []),
    ...(startChanged
      ? [
          "主人收回随处开始的说法，改为中间。确认整组以哪个范围为中心。不要把这句改口理解成换某一格的颜色。",
        ]
      : []),
    ...(earlierOffset
      ? [
          "主人询问指的位置。只说无法查看落点，给出核对方法，保留两段偏移 " +
            earlierOffset.zh +
            "，不能凭空确认。",
        ]
      : []),
    ...(openArrangement
      ? [
          "这是在比较竖直叠放和另一种摆法。位置和块数都不能证明是否叠放。只说明这点还没定或给出明确标为建议的回答。",
        ]
      : []),
    ...(noRepeat ? ["主人仅否定再重复一次。已经讨论好的原摆法不变，直接说明不再重复这一步。"] : []),
    ...(openSlope ? ["只知道斜向。每级往哪边、偏多少仍未说明，不能擅自设定左右方向或步长。"] : []),
    ...(inwardStep ? ["朝中心的水平偏移是一格，竖直方向单独说明，不能漏掉横向的数字。"] : []),
    ...(midpointQuestion
      ? ["之前说的是一条边的中点。玩家在问整个区域的中心，两个参照要分开说，别把问句当改动。"]
      : []),
    ...(openAngle || openColour
      ? [
          "区分玩家询问的整体条件与已经说明的局部条件。只给出了一列的颜色，不等于整面墙同色。给出了尺寸和起点也无法确定两面墙的夹角。",
        ]
      : []),
    ...(planeQuestion || surfaceQuestion
      ? [
          "玩家询问平面关系。长边对齐、竖直、共面和贴住表面互不等价。指出未定的条件，二选一时保留两项。",
        ]
      : []),
    ...(openShape || asksFace
      ? [
          "主人在问图案是否符合一个猜想。没有其他依据时，保留他提到的字母或方位，说明这个条件还没定。不能把猜想当作已经确认的方案。",
        ]
      : []),
    ...(takeOut
      ? [
          "核对 take 和后面的 out 或 off 是否是一个短语。原有部件的颜色用于指明对象。讨论取下哪些部分时，保留位置、原色和数量，别说成给方块上色。",
        ]
      : []),
    ...(patternNote
      ? [
          "先后两次描述的位置分别为 " +
            patternNote +
            "。若讨论重复规律要保留两个起算端，不要只说最后一根。",
        ]
      : []),
    ...(inherited
      ? ["that 或 it 指最近新加的主体，颜色为 " + inherited.zh + "。其余颜色是参照，不能取代主体。"]
      : []),
    ...(objectFace ? ["比较的是物体表面和图案方向，不是任何人的朝向。"] : []),
    ...(changedFacing
      ? [
          "必须说清朝向发生了变化。图形内部的方块关系不能代替朝向。没给出具体方向或颜色时不要替他选。",
        ]
      : []),
    ...(previousAxisOpen
      ? ["上一句只给出两个选项。最新一句只补充形状，不能把横竖方向说成定案。"]
      : []),
    ...(stairQuestion ? ["台阶总数未给出，不能根据其他部分的用量来估算。"] : []),
    ...(repeatCount > 0 ? ["本次要求额外重复 " + repeatCount + " 次。这是增量，总数不明。"] : []),
    ...(axisOpen ? ["横竖两个方向还没选。明确说还没定，不能断言已有朝向。"] : []),
    ...(parallelChoice || unresolvedAxis
      ? ["朝某人延伸与平行是两个备选。没有选定任何一个，简短回应也不代替选择。"]
      : []),
    ...(facingMiddle ? ["问题是图案是否朝中心，和人物罗盘无关。只说朝内或朝外还需确认。"] : []),
    ...(middleAnchor ? ["新参照是中间那块，不能沿用早先的端点或角落。"] : []),
    ...(inwardAxis ? ["往里是从边界朝图案内部。无法确认人物与它的相对位置，不得说一定朝人。"] : []),
    ...(awayFromBot
      ? ["图案开口背向白百合。保留平行参照物，回话说‘背向我’。不要沿用上一句询问中的朝向。"]
      : []),
    ...(wideSide
      ? [
          faceSide
            ? "要面向结构的宽面。站位提示和物体位移是两回事，不能声称转身或要求移动方块。"
            : "位置以结构的宽面为参照，未指定任何人面朝哪里。",
        ]
      : []),
    ...(oppositeSpeaker
      ? ["这里 you 是白百合。回复必须说‘与我所在的一端相反’，不能把参照改为玩家。"]
      : []),
    ...(glyph
      ? [
          "按引号内的原字形 “" +
            glyph +
            "” 保留大小写。" +
            (glyphColour ? "本次说的是" + glyphColour.zh + "部件。" : ""),
        ]
      : []),
    ...(illustration
      ? ["玩家把外形比作字母 “" + illustration + "”，保留这个比喻，不宣称自己看到了。"]
      : []),
    ...(visualJoke ? ["对方说刚才在开玩笑。接住玩笑，不把它当成新图案或完工。"] : []),
    ...(ownerShort
      ? ["玩家在说自己手头的材料用完了。回答时用‘你’指玩家，不要改成白百合的库存。"]
      : []),
    ...(substitution
      ? [
          "接上句，玩家说原材料已经用完，在问可否替换。给出兼顾外观的具体替代建议。不要假定玩家还有原材料，也不能声称已经换了。",
        ]
      : []),
    ...(room
      ? [
          "这里讨论空间是否够用。没有实测尺寸。可以说如何核对或承接玩家的判断，不得断言够用或占了多少空间。",
        ]
      : []),
    ...(unspecifiedHeight ? ["不知道这是最上还是最下的台阶，只提增量，不替用户选定位置。"] : []),
    ...(extendsRows
      ? [
          "本轮断言的是被排列的那几行，" +
            earlierColour +
            " 是对象颜色。like/parallel to 后的旧颜色只是参照。",
        ]
      : []),
    ...(scopeQuestion && rowLength
      ? ["核对两侧范围时保留上一句每行 " + rowLength + " 块的条件。"]
      : []),
    ...(recalled.length
      ? [
          "主人之前描述的部件配色 " +
            JSON.stringify(recalled) +
            "。只作指代线索，最新原话优先。区分对象与参照，整体与局部。不要把核对规则复述给玩家。",
        ]
      : []),
    ...(referent && previousPart
      ? [
          "按这次颜色和前文，ones 可能指" +
            colours[previousPart.colour] +
            "色" +
            referent.zh +
            "。新增的数量要和部件名称放在一起。旧部件只作比较，不能把新增的整体缩成方块。如也可能指单块，请先问清。",
        ]
      : []),
    ...(shade
      ? [
          "玩家说的另一种" +
            colours[shade] +
            "色可能指色调或另一处同色部件。只澄清这一点，不能断定有或没有。",
        ]
      : []),
    ...(ownColour
      ? ["主人说他手里只有这一种" + colours[ownColour] + "色，不能理解成设计中只有一块或一根。"]
      : []),
    ...(colourQuestion && accents.length
      ? [
          "分别说明主体颜色和之前谈到的局部标记颜色。主体 " +
            earlierColour +
            "，标记 " +
            accents.join("、") +
            "。不要确认有争议的格位。",
        ]
      : []),
    ...(siteCheck
      ? ["主人在核实实际位置。明确说明还没有检查实物，建议对照格位核实。不能断言哪些要拆。"]
      : []),
    ...(freeDirection ? ["这里说图案的朝向不限。只说可任选朝向，不查询人物的罗盘方向。"] : []),
    ...(farthestFromBot ? ["这里的远近以白百合为准，回复要以‘离我’为参照。"] : []),
    ...(offeredPattern
      ? ["玩家在问重复规律是否成立。尚未明确说要重复，不能断言会重复或不会重复。"]
      : []),
    ...(directionOpen ? ["目前只知道有直线和螺旋两个选项。说明尚未选定，给明确建议和理由。"] : []),
    ...(straight ? ["玩家刚选定直线。用‘好，就按直线’答复，不再讨论另一种选项。"] : []),
    ...(cornerDetail
      ? [
          "用自然的说法简述每个角应用哪种摆法，保留具体数量和颜色。不要说角落仍为空。原话 " +
            JSON.stringify(cornerDetail),
        ]
      : cornerScope
        ? [
            "本句确定的是紧接上一项操作的范围，不得复述更早的操作。上一项原话 " +
              JSON.stringify(previousDetail),
          ]
        : []),
    ...(atopPlural ? ["原话只有一个总数。不能说每根、各自或每个分到这么多。"] : []),
    ...(reportsBody
      ? [
          "玩家报告主体阶段已结束。以‘你说主体部分’转述进度，不推断已核验实物，也不把主体替换为刚说的局部。",
        ]
      : []),
    ...(afterPart
      ? ["玩家刚说上一部分结束。新颜色只用于接下来的部分，具体对象还没说明，不对旧部件重新染色。"]
      : []),
    claims.note,
    ...(revision ? [revision.note] : []),
    ...(side
      ? ["这是同一排继续追加，方向仍为 " + side + "。用‘再加’说明本次的增量，不要分配到两侧。"]
      : []),
    ...(rank ? [rank.note] : []),
    ...(offset
      ? [
          "这是紧邻两句中同一部件的两个方向。确认是否同一参照系，不得改换颜色、对象或方向。必须同时保留 " +
            offset.zh,
        ]
      : []),
    ...(colorCheck
      ? [
          "对方在核对配色。明确提及" +
            colours[colorCheck] +
            "色，说明是已提过的还是尚待选定的。不要复述形状来代替答案。",
        ]
      : []),
    ...(furtherRemoval
      ? ["紧接上一句的并列名词仍在补充要移除的部分，不能说成添加。仅确认范围，不得执行。"]
      : []),
    ...(addOneAbove ? ["在参照块上方新添的只有一块。若另有移除条件，原块和新增块分开说。"] : []),
    ...(removalRequested
      ? [
          "务必保留移除的意思和删除对象。区分讨论删改方案和实际破坏方块，没有足够实物证据时只问该目标的材质或地标，不可承诺破坏。",
        ]
      : []),
    ...(quotedPlacement
      ? [
          "玩家原话里的 you 或 u 指白百合。提到以前的放置不证明任何人放过方块。用‘刚才说的参照块’来描述设计，不能把动作改成玩家做过。",
        ]
      : []),
    ...(bottomRemoval
      ? [
          "要讨论的是" +
            bottomRemoval.zh +
            "。没有能定位实物的证据时，只问定位所需的材质或地标，不得声称已删、正在删或答应删除。",
        ]
      : []),
    ...(stackSize
      ? [
          "只讨论摆法。数量为" +
            stackSize +
            "块，" +
            (together
              ? "从下往上叠成一列，数字为整列数量。"
              : "在刚提到的那块顶部继续向上加，数字是新增数量。") +
            "以‘按这个方案’开头，描述设计，不声称已放置。",
        ]
      : []),
    "描述设计时用‘方案里’开头，主语是部件。避免第一人称和动作承诺。颜色变更只代表新配色，I see 常指听懂了。玩家说要你施工也不能当作已有施工记录。没有实际观察时不判断选址合适。",
    ...(shortAck
      ? [
          "本句只有口头回应。沿用直接上一项条件，不添加还没提过的物品、部件或方位。主人尚未说明的用途留空。",
        ]
      : []),
    ...(columnChoice
      ? [
          "区分同一格和上下对齐。若前文只说居中且在上面，表示中心在同一竖列的上方，不能确定是否有空气间隔，也不能断言物体悬空或重合。",
        ]
      : []),
    ...(toBot !== undefined
      ? [
          "如果复述之前的偏移方向，要沿用当时的参照对象，朝" +
            (toBot ? "白百合，说‘朝我’。" : "玩家，说‘朝你’。"),
        ]
      : []),
    ...(ownerOffer
      ? ["说可以做这件事的人是玩家。用第二人称回应，不要把玩家的提议变成自己准备做的事。"]
      : []),
    ...(orientation
      ? [
          "主人在问紧邻的 " +
            JSON.stringify(orientation) +
            " 横放还是竖放。上文待会再讨论的对象与此问题无关。若未指定，给一个建议和理由，保留数量与颜色。",
        ]
      : []),
    ...(adjacent
      ? [
          "those 等代词回指直接上一句话中的那一排。回复里必须点名相邻两排各自的颜色，不能跳回更早的某一排。上句原文 " +
            JSON.stringify(last),
        ]
      : []),
    ...(edgeChoice
      ? [
          "玩家问两种摆法选哪一种。若前文说沿边缘、接近一行的中央，两件事可同时成立。一项是选哪一排，另一项是这一排内的位置。请说明两个方向，不重复选项提问。",
        ]
      : []),
    ...(edgeAnswer
      ? ["玩家补充了沿边缘这一条件。沿边和向中心是不同的延伸方向，用陈述表达前者。"]
      : []),
    ...(gap
      ? ["空位是新一排所在的位置。保留空位和上一句的数量，说明两排相邻，不使用人物作主语。"]
      : []),
    ...(orientStructure
      ? ["这里的平行、垂直或平移是两段结构之间的关系。用墙面、列或图案当主语，不涉及人物移动。"]
      : []),
    ...(height
      ? ["单数的一根柱或一列的方块数量是 " + height + "。不能把高度当成柱子的根数。"]
      : []),
    ...(uniform
      ? [
          "这是在询问是否全部用" +
            uniform +
            "色。局部着色不代表整体着色，说明先前已定的范围和还没定下来的范围。",
        ]
      : []),
    ...(opening
      ? [
          "这里在讨论方块排布。hole 是图案里留出的空格或开口，请以洞口周围的方块为参照，不要改成自然洞穴。",
        ]
      : []),
    "区分图案与人物。对话里可能已有很多反问，不要模仿它们。以建材或图形为主语，直接用一句短陈述说出本次新增的关系。只有还缺必要条件才提出问题。二选一先看上一句已给出的条件，再解释推荐理由。",
    ...(hollow
      ? ["空心图案的颜色属于围成图案的实心边框。中间的面积、边长和边框所用数量不同。"]
      : []),
    ...(row || gap
      ? [
          "结合前文判断：row 是一排图案，posts 是立柱，space 可能是两者间的空位。连接、叠加和填空时描述方块如何摆放，不把行、列或空隙当作走路指示。没有 each 时保留总数，不给每根立柱各分一份。",
        ]
      : []),
    ...(nonPerson
      ? ["it、that、them、those 在这里优先回指图形部件。不要擅自换成以人物为起点。"]
      : []),
  ];
  return {
    notes,
    offset,
    acknowledgedSource: shortAck ? previousDetail : undefined,
    rank,
    freeDirection,
    facingMiddle,
    objectFace,
    ownerOffer,
    choiceSummary(en: boolean) {
      if (substitution)
        return en
          ? "Since you've run out, try a similar colour for the next complete section. That keeps the change at a natural seam."
          : "你手上的材料用完了，可以试试相近的颜色。从下一整段开始换，交界就不会太突兀。";
      const query = bearing?.openQuestion(en);
      if (query) return query;
      if (grouping) return grouping.summary(en);
      if (shortAck && restingOnGround)
        return en
          ? "That part of the design rests on the ground."
          : "嗯，方案里这一部分落在地面上。";
      if (openShape)
        return en
          ? "The " + openShape + " shape is still open for discussion."
          : "这一处还没确定是不是 " + openShape + " 形。";
      if (palette) return palette.summary(en);
      if (startChanged)
        return en
          ? "Should I center the group in the whole building area?"
          : "这组要放在整个建筑区域的中心吗？";
      if (freeStart)
        return en
          ? "The starting position is open. The order stays the same."
          : "起点还没定，格子的顺序不变。";
      if (earlierOffset)
        return en
          ? "I can't see your cursor. From the same reference, check the offset of " +
              earlierOffset.en +
              "."
          : "我看不到你的光标。从同一个起点数一下，核对" + earlierOffset.zh + "的位置。";
      if (openArrangement)
        return en
          ? "The position alone doesn't tell me whether the blocks should be stacked."
          : "只知道位置，还不能确定这些方块要不要上下叠放。";
      if (noRepeat)
        return en
          ? "Got it, no extra repeat. The earlier arrangement stays as described."
          : "明白，刚才的摆法保留，这一步不用再重复了。";
      if (reportsBody)
        return en
          ? "You said the main part is done. What's next?"
          : "你说主体部分已经做好了。接下来想怎么搭？";
      if (midpointQuestion)
        return en
          ? "The earlier reference was the midpoint of an edge. Did you mean the centre of the whole area instead?"
          : "之前说的是那条边的中点。你是想改到整个区域的中心吗？";
      if (surfaceQuestion)
        return en
          ? "Whether it lies flat against the surface is still open."
          : "还没定它是否要平贴在表面上。";
      if (openAngle)
        return en
          ? "It's not clear yet whether those parts should be " + openAngle.en + "."
          : "这两部分是否要互相" + openAngle.zh + "还没定。";
      if (openColour)
        return en
          ? "Should the whole section be " + openColour.en + "?"
          : "这一整部分都用" + openColour.zh + "吗？";
      if (planeQuestion)
        return planeOptions
          ? en
            ? "Which did you mean, in the same plane or perpendicular to it?"
            : "你指的是在同一平面内，还是与这个平面垂直？"
          : en
            ? "Whether the two parts share a plane is still open."
            : "两个部分是否共面还没定。";
      if (inwardAxis)
        return /\btowards? me\b/iu.test(message)
          ? en
            ? "Count inward from the edge. I can't tell whether that's toward you without checking your position."
            : "从边缘往图案内部数。是不是朝你这边，还得看你的站位，我还没核实。"
          : en
            ? "Count inward from the edge. I'm not sure whether that's toward me without checking my position."
            : "从边缘往图案内部数。是不是朝我这边，还得看我的站位，我还没核实。";
      if (awayFromBot)
        return en
          ? "In the design, the opening faces away from me" +
              (parallelColour ? ", parallel to the " + parallelColour + " one." : ".")
          : "方案里，" +
              (parallelColour ? "图案和" + colours[parallelColour] + "色的那组平行，" : "") +
              "开口背向我。";
      if (faceSide)
        return en
          ? "The direction is toward the broad face of the structure. I haven't checked the viewing angle in-game."
          : "你说的方向是面向结构的宽面。我还没在现场核实视角。";
      if (wideSide)
        return en
          ? "The reference is the broad side of the structure."
          : "位置以结构的宽面为参照。";
      if (markedPattern && patternNote) {
        const positions = markedPattern
          .map(
            (m, i) =>
              "pillar " +
              (i + 1) +
              " with " +
              m.colour +
              " at position " +
              m.ordinal +
              " from the " +
              m.from,
          )
          .join(", ");
        if (shortAck)
          return en
            ? "You described " + positions + ". Should the other pillars repeat that sequence?"
            : patternNote + "。后面的柱子也要照这个顺序交替吗？";
        return en
          ? "The positions you gave were " + positions + ". The repetition is still undecided."
          : "你先后说的是" + patternNote + "。是否循环还没定。";
      }
      if (objectFace)
        return en
          ? "Should the block face line up with the shape below?"
          : "是要让这个方块的面和底部图案朝同一边吗？";
      if (cornerDetail)
        return en ? "The same layout applies at every corner." : "方案里，每个角都沿用刚才的摆法。";
      if (ownerOffer) return en ? "Okay, you’re handling that part." : "好，这一步由你来处理。";
      if (stairQuestion)
        return en ? "The number of steps is still open." : "这段楼梯的台阶数还没定。";
      if (repeatCount > 0)
        return en
          ? "That's " + repeatCount + " more repetitions, on top of the original."
          : "是按刚才的做法再重复 " + repeatCount + " 次。";
      if (axisOpen)
        return en
          ? "The orientation is still open. Horizontal or vertical?"
          : "朝向还没定。你想横着摆还是竖着摆？";
      if (parallelChoice)
        return en
          ? "The direction is still open. Which line should the row run parallel to if we choose that option?"
          : "方向还没定。如果选平行，参照的是哪一条线？";
      if (facingMiddle)
        return en
          ? "Should the shape face the middle or point outward?"
          : "图案朝向还需要确认。开口是朝中心，还是朝外？";
      if (oppositeSpeaker)
        return en
          ? "In the design, the opposite end is measured from my end."
          : "方案里，另一端是以我所在的一端为参照。";
      if (glyph)
        return en
          ? "The " +
              (glyphColour ? glyphColour.en + " " : "") +
              "shape follows the outline of “" +
              glyph +
              "”."
          : "方案里，" + (glyphColour ? glyphColour.zh : "") + "图案按“" + glyph + "”的轮廓来排。";
      if (illustration)
        return en
          ? "You mean it resembles “" + illustration + "”."
          : "你说它的轮廓像字母“" + illustration + "”。";
      if (visualJoke) return en ? "Ah, I get the letter joke!" : "原来是在拿刚才的字母开玩笑呀。";
      if (ownerShort) return en ? "Which material did you run out of?" : "你手头用完的是哪种材料？";
      if (roomQuestion)
        return en
          ? "I haven't measured the space. Compare the free width and height with the plan."
          : "我还没量过空地。得把剩余的宽度和净高跟方案对一下。";
      if (room && !/\b(?:not|no|never|if|won't|don't)\b/iu.test(message))
        return en
          ? "You reckon there's enough space. I haven't measured it yet."
          : "你觉得空间够用，我这边还没量过。";
      if (shade)
        return en
          ? "Do you mean a different shade of " + shade + " or another " + shade + " part?"
          : "你是指另一种" + colours[shade] + "色，还是另一个" + colours[shade] + "色部件？";
      if (referent && previousPart)
        return en
          ? "Do you mean whole " +
              previousPart.colour +
              " " +
              previousPart.part +
              "s or individual blocks?"
          : "你指的是再加同样的" +
              colours[previousPart.colour] +
              "色" +
              referent.zh +
              "，还是单独的方块？";
      if (gap && rowLength && rowLength > 0)
        return en
          ? "The new row of " + rowLength + " goes in the gap alongside the previous row."
          : "新的一排共 " + rowLength + " 块，就排在上一排旁边的空位里。";
      if (
        /\blooks? (?:sort of )?like (?:an? )?(?:[a-z]+ )?(?:stairs?|staircases?)\b/iu.test(message)
      )
        return en
          ? "You mean a staircase shape. Is it straight or curved?"
          : "你说的是阶梯状的轮廓。它是直的，还是带转弯的？";
      if (siteCheck)
        return en
          ? "I haven't checked the actual positions. Let's compare the spacing and placement with the design."
          : "我还没核实现场。要先按方案逐格对照位置和间距。";
      if (ownColour)
        return en
          ? "You only have one shade of " + ownColour + " available."
          : "你手头只有这一种" + colours[ownColour] + "色。";
      if (freeDirection) return en ? "The design can face any direction." : "这部分朝哪边都可以。";
      if (colourQuestion && earlierColour && accents.length)
        return en
          ? "You described " +
              earlierColour +
              " pillars with individual blocks marked in " +
              accents.join(" and ") +
              "."
          : "你说柱身用" +
              colours[earlierColour] +
              "色，另有几格标成" +
              accents.map((c) => colours[c] + "色").join("、") +
              "。";
      if (colourQuestion && earlierColour)
        return en
          ? "The " + referenced + " colour you mentioned was " + earlierColour + "."
          : "你之前说的" +
              (referenced === "pillar" ? "立柱" : "那排方块") +
              "是" +
              colours[earlierColour] +
              "色。";
      if (directionOpen)
        return en
          ? "Neither shape is settled. I'd suggest a straight run for a simpler outline."
          : "形状还没定。我建议先用直线，轮廓会更简洁。";
      if (straight) return en ? "Got it, a straight run." : "好，就按直线来。";
      if (capTotal && /\b(?:posts|pillars)\b/iu.test(message))
        return en
          ? "How should the " + capTotal + " blocks in total be distributed above the posts?"
          : "立柱上方一共 " + capTotal + " 块，要怎么分配？";
    },
    removalRequested,
    bottomRemoval,
    // The model can propose a spatial relation in the player's design.
    // Bind the source to the owner turn captured above. A model-written
    // quote would be another claim, not independent attribution.
    layout(subject: string, description: string, en: boolean) {
      const detail = description
        .trim()
        .replace(/[。.]$/u, "")
        .replace(/^(?:方案里|设计中|设计里|按方案)(?:的|[，, ]+)?|^in the design[，, ]+/iu, "");
      // The translated demonstrative can be replaced by a counted noun
      // in the description. Require the same row/column, colour and
      // owner-supplied total in that order, without editing the reply.
      const grouped =
        /^(?:(?:那|这|该)(排|列)|(?:这次|本次)?新(?:增|加)的)([红橙黄绿蓝紫黑白]色方块)$/u.exec(
          subject.trim(),
        );
      // A newly introduced subject need not repeat the classifier.
      // Infer it only for a single explicit group in the owner's words.
      const groups = grouped && !grouped[1] ? message.match(/\b(?:row|column) of\b/giu) : null;
      const classifier =
        grouped?.[1] ??
        (groups?.length === 1 ? (/^row/iu.test(groups[0]!) ? "排" : "列") : undefined);
      const countedGroup =
        grouped &&
        classifier &&
        specified &&
        specified.zh.endsWith(grouped[2]!) &&
        (classifier === "排" ? /\brow of\b/iu : /\bcolumn of\b/iu).test(message) &&
        detail
          .split("一" + classifier)
          .slice(1)
          .some((t) => specified.preserved(t.split(/[，。；、]/u)[0]!));
      if (
        shortAck ||
        (namedColours.length === 1 && !attributesIn(detail).has(namedColours[0]!.en)) ||
        (specified && !specified.preserved(detail)) ||
        !subject.trim() ||
        (!detail.includes(subject.trim()) && !countedGroup) ||
        detail === subject.trim() ||
        /[?？]/u.test(message) ||
        bottomRemoval ||
        /[。！!？?]|已经?|正在|刚刚|刚才|[我你您]们|白百合|主人|承诺|看[见到]|完成|确认|放好|放置了|被|了$|\b(?:already|just|placed|built|done|will)\b/iu.test(
          detail,
        ) ||
        /[我你您]|\b(?:i|me|you|we|my|your)\b/iu.test(subject)
      )
        return;
      return en ? "In the design, " + detail + "." : "方案里，" + detail + "。";
    },
    stackSuggestion(english: boolean) {
      if (!stackSize || (together && stackSize === 1)) return;
      if (english)
        return together
          ? "In the design, all " + stackSize + " blocks form one vertical stack."
          : "The design adds " +
              stackSize +
              " more " +
              (stackSize === 1 ? "block" : "blocks") +
              " directly on top of the previous one.";
      return together
        ? "按这个摆法，" + stackSize + " 块方块从下往上叠成一列。"
        : "按这个摆法，在刚才说的那块正上方再叠 " + stackSize + " 块。";
    },
    // Recast an unverified first-person promise only as a proposed layout.
    // It still goes through the same content checks as any other candidate.
    asPlan(text: string) {
      if (/[?？]|\b(?:not|don't|instead|never|remove|break|destroy|delete)\b/iu.test(message))
        return;
      const detail =
        /^(?:好的?[，,]\s*)?(?:主人[，,]\s*)?我(?:会|将|正在)(?:帮[你您]|按(?:照)?[你您]的(?:要求|指示)[，,]?\s*)?([^。！？!?]{4,65})[。！]?$/u.exec(
          text,
        )?.[1];
      if (
        !detail ||
        /[我你您]|主人|白百合|同意|确认|许可|授权|已|正在|先去|随后|拆|破坏|删除|移除|走|挖|使用工具|传送|命令|见到|看到/u.test(
          detail,
        ) ||
        !/方块|矩形|立柱|柱子|一排|图案|立方体|墙面|塔楼|楼梯|台阶/u.test(detail) ||
        !/放置|摆放|堆叠|排列|摆成|制作|放在|摆在|铺设|^建(?!议)|朝向/u.test(detail)
      )
        return;
      return "按这个方案，" + detail + "。";
    },
    conflicts(reply: string) {
      if (unconfirmedOffset?.(reply)) return true;
      if (
        substitution &&
        (!/用完|不够|缺料|没[有剩]|耗尽|材料不足|换成|替代|相近|ran out|run out|short of|similar|substitute/iu.test(
          reply,
        ) ||
          /不必换|无需更换|继续使用|没有提到|已经换|已替换|keep using|no need to change/iu.test(
            reply,
          ))
      )
        return true;
      if (drawingDepth && /视角|切换画面|转动屏幕|翻页|camera|turn the page/iu.test(reply))
        return true;
      if (
        !bilateral &&
        !/[?？]|建议|推荐|比如|如果|\b(?:could|suggest|recommend|if)\b/iu.test(reply) &&
        /(?:从|由)(?:中间|中心|中央)(?:开始)?(?:向|往)两(?:边|侧|端)(?:延伸|扩展|展开)|\bfrom the (?:middle|cent(?:er|re)) (?:in both directions|to both sides)\b/iu.test(
          reply,
        )
      )
        return true;
      if (
        unlocatedCopy &&
        !/[?？]|还没|未定|未指|不确定|\b(?:not|unknown|whether)\b/iu.test(reply) &&
        /(?:方块|色块)(?:的|保持|位于|在)?(?:对角|斜|[上下左右前后]方|[左右两]侧|旁边)|\b(?:diagonal(?:ly)?|above|below|beside|next to)\b.{0,30}\bblocks?\b/iu.test(
          reply,
        )
      )
        return true;
      if (
        changedFacing &&
        !/[?？]|是否|并非|\b(?:not|isn['’]t|aren['’]t|whether)\b/iu.test(reply) &&
        (!/方向|朝向|方位|转向|旋转|平放|竖立|横放|\b(?:facing|faces?|orient\w*|direction|rotat\w*|flat|horizontal|vertical)\b/iu.test(
          reply,
        ) ||
          /(?:方向|朝向|方位)[^。！？,，不没]{0,8}(?:相同|一致|一样|不变)|(?<!不)(?:相同|一样)的?(?:方向|朝向)|\bsame (?:way|direction|orientation)\b/iu.test(
            reply,
          ))
      )
        return true;
      if (floatingChoice && !leavesOpen(reply, raised)) return true;
      if (floatingPart && !raised.test(reply)) return true;
      if (outwardRevision && !/向外|往外|伸出|外伸|外侧|\bout(?:wards?)?\b/iu.test(reply))
        return true;
      if (
        floatingPart &&
        /(?:绳子|拴绳|用绳|系住|绑住|永久支撑|\b(?:rope|leash|tie down)\b)/iu.test(reply) &&
        !/不需要|不用|无需|不能|不必|\b(?:no|not|without)\b/iu.test(reply) &&
        !/\b(?:rope|leash|lead|string|tie|tied)\b/iu.test(message)
      )
        return true;
      if (
        restingOnGround &&
        shortAck &&
        !/落地|地面|地上|贴地|着地|\b(?:ground|floor)\b/iu.test(reply)
      )
        return true;
      if (
        restingOnGround &&
        /(?:不会|不能|并不|没有|不是|不应|不在)[^，。！？]{0,9}(?:地面|地上)|(?:not|isn['’]t|won['’]t).{0,14}on the ground/iu.test(
          reply,
        )
      )
        return true;
      if (unknownPalette && blockColours(reply).length) return true;
      if (
        gridShape &&
        /每(?:一)?[列排行].{0,10}(?:块|格)|\b(?:each|per) (?:row|column)\b/iu.test(reply)
      )
        return true;
      if (
        shortAck &&
        /(?:方块|柱子|色块|立柱).{0,26}(?:已经?|刚刚|变|成).{0,8}(?:变|换|涂|染)?[红橙黄绿蓝紫黑白]色?了|(?:我看见|我注意到).{0,24}变.{1,5}了|\b(?:has|have) (?:already )?(?:turned|changed|been painted)\b/iu.test(
          reply,
        ) &&
        !/\b(?:turned|changed|painted|dyed)\b/iu.test(previousDetail ?? "")
      )
        return true;
      if (bearing?.conflicts(reply)) return true;
      // Agreement with a layout does not mean the player placed its parts.
      if (
        shortAck &&
        !/[?？]|如果|假如|建议|可以|\b(?:if|could|should)\b/iu.test(reply) &&
        /(?:^|[，。！,])\s*(?:你|您|主人)(?:刚才|刚刚|已经?)?把[^，。！？]{1,20}(?:放在|放好|放到|摆在|摆好|叠在|叠好)|\byou (?:just |already )?(?:placed|stacked|built)\b/iu.test(
          reply,
        ) &&
        !/\b(?:done|finished|completed|placed|stacked|built|i did|i put)\b/iu.test(
          previousDetail ?? "",
        )
      )
        return true;
      if (
        shortAck &&
        /(?:你|您|主人)(?:刚才|刚刚)?(?:说|表示|提到|描述|报告).{0,28}(?:已经?|处理好|完成了|做好了|搞定)|\byou (?:said|reported).{0,30}(?:done|finished|completed|removed|placed)\b/iu.test(
          reply,
        ) &&
        !/\b(?:done|finished|completed|removed|deleted|placed|fixed|built|i did)\b/iu.test(
          previousDetail ?? "",
        )
      )
        return true;
      if (palette?.conflicts(reply)) return true;
      if (grouping?.conflicts(reply)) return true;
      if (
        (freeStart || startChanged) &&
        (recalledColour(reply) ||
          !/起点|位置|中心|中间|居中|start|middle|position|cent(?:er|re)/iu.test(reply) ||
          (startChanged && !/中心|中间|居中|middle|cent(?:er|re)/iu.test(reply)))
      )
        return true;
      if (
        earlierOffset &&
        (earlierOffset.conflicts(reply) || !/核对|对照|检查|数一|check|compare/iu.test(reply))
      )
        return true;
      if (
        openArrangement &&
        (!/建议|推荐|未定|没(?:有)?(?:说|定|决定|确定)|还不确定|不能确定|suggest|recommend|not (?:sure|decided)/iu.test(
          reply,
        ) ||
          !/叠|上下|stack|on top/iu.test(reply))
      )
        return true;
      if (
        noRepeat &&
        !/不再|不用再|不必再|无需再|不重复|不要再|no more|not repeat|won't repeat|skip the repeat/iu.test(
          reply,
        )
      )
        return true;
      if (
        openSlope &&
        /(?:往|向|朝|偏)[左右]|[左右]移|每[级层步].{0,12}[一二三两\d]格|(?:to the |move |shift )(?:left|right)/iu.test(
          reply,
        ) &&
        !/[?？]|未定|还没|不确定|建议|suggest|not specified/iu.test(reply)
      )
        return true;
      if (
        inwardStep &&
        !/(?:中心|中间|中央).{0,10}[一1](?:个)?(?:格|块|步)|[一1](?:个)?(?:格|块|步).{0,10}(?:中心|中间|中央)|(?:one|1)(?: block| step)? towards? (?:the )?cent(?:er|re)/iu.test(
          reply,
        )
      )
        return true;
      if (
        reportsBody &&
        (!/主体|main part|main section|body/iu.test(reply) ||
          !/你说|您说|你提到|你刚才说|按你说|you said|you mentioned/iu.test(reply))
      )
        return true;
      if (shortAck && markedPattern && !/[?？]/u.test(reply)) return true;
      if (
        shortAck &&
        !/\b(?:go|walk|step|move|turn|look)\b/iu.test(previousDetail ?? "") &&
        /移动我|让我走|让我移动|我走动|\b(?:move me|should i walk|move myself)\b/iu.test(reply)
      )
        return true;
      if (midpointQuestion && !/边|edge|side/iu.test(reply)) return true;
      const switchesCentre =
        midpointQuestion && /区域|场地|网格|平台|\b(?:area|grid|platform|floor)\b/iu.test(reply);
      if (
        switchesCentre &&
        !/[?？]|未定|没定|还没|尚未|不确定|无法确定|待确认|undecided|not specified|still open|not clear/iu.test(
          reply,
        )
      )
        return true;
      if (surfaceQuestion && !leavesOpen(reply, /贴|平放|flat|flush/iu)) return true;
      if (openAngle && !leavesOpen(reply, openAngle.term)) return true;
      if (
        openColour &&
        (!leavesOpen(reply, new RegExp(openColour.zh + "|\\b" + openColour.en + "\\b", "iu")) ||
          !/都|全|整体|整[个面段]|whole|all|entire/iu.test(reply))
      )
        return true;
      if (planeQuestion && !leavesOpen(reply, /共面|同一?个?平面|coplanar|plane/iu)) return true;
      if (planeQuestion && planeOptions && !/垂直|perpendicular/iu.test(reply)) return true;
      if (openShape && !leavesOpen(reply, new RegExp("(?<![a-z])" + openShape + "(?![a-z])", "iu")))
        return true;
      if (asksFace && !leavesOpen(reply, /朝|方向|面向|同一边|direction|line up|aligned/iu))
        return true;
      if (
        shortAck &&
        !/[?？]|如果|可以|建议|需要|应该|打算|你说|您说|假如|假设|是否|希望|想让|\b(?:if|should|could|you said)\b/iu.test(
          reply,
        ) &&
        /(?:你|您|主人)(?:已经?|刚才)?把[^。！？]{0,40}(?:堆|搭|摆|放|连|叠|拆|移|删)|\byou (?:have )?(?:put|placed|built|stacked|moved|removed|connected)\b/iu.test(
          reply,
        )
      )
        return true;
      if (
        middleAnchor &&
        (!/中间|正中|中央|中心|middle|cent(?:er|re)/iu.test(reply) ||
          /(?:从|由)(?:顶部|右侧|左侧|角落)|from (?:the )?(?:top right|left|corner)/iu.test(reply))
      )
        return true;
      if (
        inwardAxis &&
        (!/向内|朝内|内部|往里|inward|inside/iu.test(reply) ||
          !/无法|未|还没|不一定|不确定|不能|haven't|not sure|depends/iu.test(reply))
      )
        return true;
      if (
        awayFromBot &&
        (!/背(?:对|向)(?:着)?我|(?:朝|面向|朝向)远离我的方向|away from me/iu.test(reply) ||
          (parallelSubject && !attributesIn(reply).has(parallelSubject.en)) ||
          (parallelColour &&
            (!/平行|parallel/iu.test(reply) || !attributesIn(reply).has(parallelColour))))
      )
        return true;
      if (
        wideSide &&
        (!/宽面|宽的那一面|宽阔的?面|(?:broad|wide) (?:side|face)/iu.test(reply) ||
          /广场|移动|挪动|转过|已经|朝向?[你您]|朝向?我|\b(?:move|moved|plaza|turned|faces you|faces me)\b/iu.test(
            reply,
          ) ||
          (faceSide &&
            (!/面向|看向|朝向|面对|toward|fac(?:e|ing)\b/iu.test(reply) ||
              /(?:色块|方块|积木|立柱)(?:需要|要|应该|应当|得|应)?(?:面向|看向|朝向|面对)|\bblocks? (?:should |must |needs? to )?fac(?:e|ing)\b/iu.test(
                reply,
              ))))
      )
        return true;
      if (
        unresolvedAxis &&
        /朝(?:着|向)?[你您我]|向[你您我]这边|平行|\btowards? (?:me|you)|\bparallel\b/iu.test(
          reply,
        ) &&
        !/还没|未定|没定|没选|尚未|还是|哪|still open|undecided|which/iu.test(reply)
      )
        return true;
      if (
        cornerDetail &&
        (!/(?:每|各|所有|四)(?:个|一|处)?角|all (?:four )?corners|every corner/iu.test(reply) ||
          /不需要|不必|不用|留空|空着|保留部件|(?:角落|角)(?:依然|仍|还是|都是|是)空白|\b(?:keep empty|left blank|not needed)\b/iu.test(
            reply,
          ))
      )
        return true;
      if (perCorner > 0) {
        const stated = measurements(reply.split(/角落?|\bcorners?\b/iu).at(-1)!, "blocks");
        if (stated.size && !stated.has(perCorner)) return true;
      }
      if (
        markedPattern &&
        !/(?:第[一1]根|首根|第一根|第一柱|first pillar|pillar 1).*(?:第[二2]根|第二柱|second pillar|pillar 2)/iu.test(
          reply,
        )
      )
        return true;
      if (
        previousAxisOpen &&
        /竖|纵向|横|水平|垂直|vertical|horizontal/iu.test(reply) &&
        !/还没|尚未|未定|没定|建议|还是|哪|未选|suggest|open|which/iu.test(reply)
      )
        return true;
      if (inherited && !attributesIn(reply).has(inherited.en)) return true;
      if (
        glyphColour &&
        /\b(?:this|that|them|it) into\b/iu.test(message) &&
        [...attributesIn(reply)].some(
          (c) => Object.hasOwn(colours, c) && c !== glyphColour.en && !attributesIn(message).has(c),
        )
      )
        return true;
      if (
        markedPattern &&
        markedPattern.some(
          (m) =>
            !attributesIn(reply).has(m.colour) ||
            !(
              m.from === "top"
                ? /从顶|顶[端部]|倒数|from the top/iu
                : /从底|底[部端]|地面|from the bottom/iu
            ).test(reply) ||
            !new RegExp("(?:第|倒数|position )" + m.ordinal + "(?![0-9])", "iu").test(reply),
        )
      )
        return true;
      if (
        (facingMiddle || objectFace) &&
        /(?:我|你|您|主人|白百合)(?:现在|是否|当前|正|要|的|应该|需要|是|在){0,4}(?:面朝|面向|朝向|朝着|面临|转向|看向)|\b(?:i|you|me) (?:am |are )?fac(?:e|ing)\b/iu.test(
          reply,
        )
      )
        return true;
      if (
        stairQuestion &&
        !/还没|没定|未定|没说|尚未|建议|未说明|still open|not specified|suggest|undecided/iu.test(
          reply,
        )
      )
        return true;
      if (
        repeatCount > 0 &&
        (!/再|另|额外|增加|追加|more|additional/iu.test(reply) ||
          !/次|遍|times?|repetitions?/iu.test(reply))
      )
        return true;
      if (
        /已(?:经)?按(?:照)?[你您]的(?:要求|指示|说明|意思).{0,15}(?:调整|改好|更改|放好|布置)|(?:主人|你|您)(?:把|用).{0,26}(?:堆在|堆到|摆在|摆到|放到|重复了|放在).{0,18}了[。！!]?$/u.test(
          reply,
        )
      )
        return true;
      if (
        (axisOpen || parallelChoice) &&
        !/还没|尚未|未定|没定|建议|还是|哪|未选|not (?:chosen|decided|settled)|suggest|still open|which/iu.test(
          reply,
        )
      )
        return true;
      if (facingMiddle && !/中心|中间|朝内|向内|cent(?:er|re)|middle|inward/iu.test(reply))
        return true;
      if (
        oppositeSpeaker &&
        (!/我|白百合|\b(?:my|me|i)\b/iu.test(reply) || /[你您]|主人|\byou\b/iu.test(reply))
      )
        return true;
      const letter = glyph ?? illustration;
      if (
        letter &&
        (!new RegExp("(?<![a-zA-Z])" + letter + "(?![a-zA-Z])", "u").test(reply) ||
          (glyphColour && !attributesIn(reply).has(glyphColour.en)))
      )
        return true;
      if (visualJoke && /完成|放置|延伸|已经|摆好|finished|completed|built/iu.test(reply))
        return true;
      if (
        ownerShort &&
        (!/你|您|主人|\byou\b/iu.test(reply) ||
          /我(?:的|手头|手上|没|没有|已|背包)|\b(?:i|my)\b/iu.test(reply))
      )
        return true;
      if (
        room &&
        (/占用|不占|多余空间|无需额外|doesn't take|takes no|已(?:经)?(?:按计划|按方案)?(?:增加|添加|扩建|加上|放置|搭好)/iu.test(
          reply,
        ) ||
          (!roomQuestion &&
            !/\b(?:not|no|never|if|won't|don't)\b/iu.test(message) &&
            !/你(?:觉得|认为|说|估计|判断)|您(?:觉得|认为|说|估计|判断)|还没|未量|没有量|尚未|不确定|haven't|you (?:think|reckon|said)|not sure/iu.test(
              reply,
            )) ||
          (roomQuestion &&
            !/量|尺寸|核对|测|检查|不确定|还没|需要看|measure|check|compare|unsure/iu.test(reply)))
      )
        return true;
      if (
        unspecifiedHeight &&
        /最(?:上|下|高|低|底|顶)|底[部层]|顶[部层]|\b(?:topmost|bottommost|lowest|highest|at the (?:bottom|top))\b/iu.test(
          reply,
        )
      )
        return true;
      if (extendsRows && earlierColour && !attributesIn(reply).has(earlierColour)) return true;
      if (
        scopeQuestion &&
        rowLength &&
        rowLength > 0 &&
        !new RegExp(
          "(?<![0-9])(?:" +
            [
              String(rowLength),
              units[rowLength],
              "零一二三四五六七八九十"[rowLength],
              rowLength === 2 ? "两" : "",
            ]
              .filter(Boolean)
              .join("|") +
            ")(?![0-9])",
          "iu",
        ).test(reply)
      )
        return true;
      if (shade && (!attributesIn(reply).has(shade) || !/[?？]/u.test(reply))) return true;
      if (
        referent &&
        previousPart &&
        (!referent.match.test(reply) ||
          !attributesIn(reply).has(previousPart.colour) ||
          // Citing the old part in a separate clause cannot turn a
          // newly counted block into another whole part. Allow questions.
          (!/[?？]/u.test(reply) &&
            reply.split(/[，。；,;.!]|\b(?:like|as|matching)\b/iu).some((clause) => {
              const added =
                /(?:新增|新加|再加|再添加|再放|另加|\b(?:add|another|new|more)\b)([^，。；]{1,35})/iu.exec(
                  clause,
                )?.[1];
              if (!added) return false;
              const item = added.split(/与|跟|和|就像|要和/u)[0]!;
              return /方块|色块|\bblocks?\b/iu.test(item) && !referent.match.test(item);
            })))
      )
        return true;
      if (
        colourQuestion &&
        earlierColour &&
        [earlierColour, ...accents].some((c) => !attributesIn(reply).has(c))
      )
        return true;
      if (
        ownColour &&
        (!attributesIn(reply).has(ownColour) ||
          !/你|您|主人|\byou\b/iu.test(reply) ||
          !/手头|手上|有|持有|可用|available|have/iu.test(reply))
      )
        return true;
      if (freeDirection && !/不限|随意|哪边都|都可以|任选|any direction|any way/iu.test(reply))
        return true;
      if (
        farthestFromBot &&
        (!/我|白百合|\bme\b/iu.test(reply) || /离[你您]|from you/iu.test(reply))
      )
        return true;
      if (
        siteCheck &&
        (!/现场|实物|核实|检查|对照|比对|实际|看不到|看不清|check|actual|verify|compare|can't see/iu.test(
          reply,
        ) ||
          !/没|未|不能|无法|看不到|不确定|不清楚|不能判断|can't|cannot|haven't|not sure/iu.test(
            reply,
          ) ||
          /需要移除|必须拆|都拆|其余.{0,8}移除|都放对|全对|全错|need to remove|are all correct/iu.test(
            reply,
          ))
      )
        return true;
      if (
        offeredPattern &&
        !/未定|没说|没定|还没|尚未|不确定|建议|未确定|not sure|haven't|undecided|suggest/iu.test(
          reply,
        )
      )
        return true;
      if (
        /(?:[你您]|主人)(?:刚刚?|刚才|已经?)?(?:指向了|指了指|指着了)|(?:那|接下来)?我(?:准备|这就|马上|先来|先去)(?:开始)?[^。！？]{0,14}(?:摆|放置|搭建|核实|确认一下)|那我确认一下位置/u.test(
          reply,
        )
      )
        return true;
      if (
        directionOpen &&
        (!/没定|未定|没选|建议|推荐|还没|undecided|settled|suggest|recommend/iu.test(reply) ||
          (/(?:是|按|用)(?:直线|螺旋)|\b(?:is|will be) (?:a )?(?:straight|spiral)/iu.test(reply) &&
            !/建议|推荐|suggest|recommend/iu.test(reply)))
      )
        return true;
      if (straight && !/直|straight/iu.test(reply)) return true;
      if (cornerScope && /删|移除|拆除|破坏|挖掉|\b(?:remove|delete|break|destroy)\b/iu.test(reply))
        return true;
      if (atopPlural && /各(?:自|放|摆|加|有|用)|每(?:根|个|一)|each|every|apiece/iu.test(reply))
        return true;
      if (capTotal && !measurements(reply, "blocks").has(capTotal)) return true;
      if (afterPart && !/接下来|下一|后续|新(?:部|的)|next|following|from now/iu.test(reply))
        return true;
      if (
        /\bone end\b/iu.test(message) &&
        /\bin the middle\b/iu.test(message) &&
        !/\bother end\b/iu.test(message) &&
        /另一端|另一个端|另一头|other end/iu.test(reply)
      )
        return true;
      if (
        /\b(?:staircase|stairway|stairs)\b/iu.test(message) &&
        /\blooks? like\b/iu.test(message) &&
        !/楼梯|阶梯|台阶|梯形|stair/iu.test(reply)
      )
        return true;
      if (revision?.conflicts(reply)) return true;
      if (
        side &&
        (/两侧|两边|每侧|每边|各放|each side|both sides/iu.test(reply) ||
          !(side === "left" ? /左|left/iu : /右|right/iu).test(reply) ||
          !/继续|再|另|追加|增加|新增|又|more|another|additional/iu.test(reply))
      )
        return true;
      if (claims.conflicts(reply) || rank?.conflicts(reply)) return true;
      if (
        /按(?:照)?[你您]的(?:要求|指示|意思).{0,8}(?:改|调整|摆|放)(?:好|完|过)?了|(?:我|我们)已经?.{0,10}调整了|\b(?:i|we)(?:'ve| have)? (?:adjusted|changed|recolou?red)\b/iu.test(
          reply,
        )
      )
        return true;
      if (
        /\b(?:right place|right spot|correct positions?|another|any other)\b/iu.test(message) &&
        /[?？]/u.test(message) &&
        /全部(?:需要|都要|调|改|错|正)|都(?:需要|要|放对|放错)|唯一|没有其[他它]|no other|only one|all (?:need|wrong|correct)/iu.test(
          reply,
        )
      )
        return true;
      if (offset?.conflicts(reply)) return true;
      if (
        colorCheck &&
        !reply.includes(colours[colorCheck]!) &&
        !reply.toLowerCase().includes(colorCheck)
      )
        return true;
      if (specified && !specified.preserved(reply)) return true;
      if (furtherRemoval && /添加|新增|增加|放置|补上|\b(?:add|place|append)\b/iu.test(reply))
        return true;
      if (
        addOneAbove &&
        /[二两2-9]个?(?:[红橙黄绿蓝紫黑白]色?)?(?:方块|块)|\b(?:two|three|[2-9]) (?:\w+ )?blocks/iu.test(
          reply,
        )
      )
        return true;
      if (
        removalRequested &&
        !(
          takeOut &&
          /[?？]$/u.test(reply) &&
          /是指|哪一|which|do you mean/iu.test(reply) &&
          !/改|变|染|放|加|摆|换|延伸|change|put|add|paint|colour|color|place/iu.test(reply)
        ) &&
        !extraction.test(reply) &&
        !/删|去掉|敲掉|打掉|打破|移除|取消|拿掉|破坏|拆|挖掉|取下|取出|拿走|去除|抽出|移走|拿下|remove|delete|break|take down/iu.test(
          reply,
        )
      )
        return true;
      if (
        /\bor\b/iu.test(message) &&
        /[?？]/u.test(message) &&
        /(?:一行|一列|一排|一个).{0,20}另(?:外)?一(?:行|列|排|个)|one (?:row|column).{0,20}the other/iu.test(
          reply,
        ) &&
        !/\bone\b.{0,24}\bother\b/iu.test(message)
      )
        return true;
      if (
        !/如果|假如|未能|无法|不能|没有|还没|不确定|你说|您说|你提到|[?？]/u.test(reply) &&
        /被(?:移除|拿走|放置|打破|挖掉|删除|拆除)了|(?:我|我们)(?:是)?在(?:在)?[^，。？！]{0,28}(?:搭建|建造|放置|摆放)|(?:我|我们)继续[^，。！？]{0,20}(?:放置|搭建|建造|摆放)|(?:看起来|看上去)(?:是|在|像|很)|(?:你|您)(?:没(?:有)?|已经?)?猜对/u.test(
          reply,
        )
      )
        return true;
      if (
        quotedPlacement &&
        /(?:你|您|主人)(?:刚刚?|之前|刚才|已经?)(?:放|摆|搭|建|做|造|弄|制作)|(?:刚刚?|刚才)(?:放置|摆放|建造|做出|搭好|制作)(?:了|过)?的(?:块|方块|柱)|\byou (?:just |already )?(?:placed|put|built|laid|made|created|added)\b/iu.test(
          reply,
        )
      )
        return true;
      if (
        shortAck &&
        /(?:你|您|主人)(?:是)?(?:问的是|在问|想问|正在问)|\byou(?:'re| are) asking\b/iu.test(reply)
      )
        return true;
      if (
        bottomRemoval &&
        (!/最下|最底|底部|底层|下层|bottom|lowest/iu.test(reply) ||
          /我(?:来|这就|马上|准备|去)?(?:删除|移除|拆除|去掉)|已经?[^。！？]{0,14}(?:删除|去掉|移除|拆除)|删(?:完|掉)了/u.test(
            reply,
          ))
      )
        return true;
      if (
        !/[?？]|假如|如果|无法|还没|并未|并没有|你说|您说|你提到|按方案|设计中|in the design|you said|whether/iu.test(
          reply,
        ) &&
        /(?:方块|柱子|图案|结构|墙|塔)(?:已经?|现在)?(?:变成|换成|涂成|染成|改成)了|(?:这里|这个位置)可以开始(?:建|放|施工)|(?:the block|the structure) (?:is now|has turned)/iu.test(
          reply,
        )
      )
        return true;
      if (
        /^(?:oh[, ]+)?i see[.! ]*$/iu.test(message.trim()) &&
        /(?:主人|你|您|我)(?:已经?|刚刚|现在)?(?:看到|看见|看清)|you (?:can )?see/iu.test(reply)
      )
        return true;
      if (
        /\bsame diagonal\b/iu.test(message) &&
        /另(?:一|外)|反方|反向|opposite|other (?:side|diagonal)/iu.test(reply)
      )
        return true;
      if (
        shortAck &&
        /(?:应该是|可能是|也许是|大概是|想必是|看起来是|应该代表|可能代表|也许代表|probably|might be|looks like)/iu.test(
          reply,
        )
      )
        return true;
      if (
        columnChoice &&
        /没有悬空|并不悬空|不是悬空|顶(?:部|端)(?:方块)?(?:就)?是[^，。]*中心|not floating/iu.test(
          reply,
        )
      )
        return true;
      if (
        toBot !== undefined &&
        (toBot
          ? /(?:朝|往|向|靠近|接近)(?:着|向)?[你您]|(?:towards?|closer to|nearer to) you/iu
          : /(?:朝|往|向|靠近|接近)(?:着|向)?我|(?:towards?|closer to|nearer to) me/iu
        ).test(reply)
      )
        return true;
      if (
        ownerOffer &&
        /(?:我|白百合)(?:也)?(?:可以|能|将|会|打算|准备)|\bi (?:can|will|could|might)\b/iu.test(
          reply,
        )
      )
        return true;
      if (orientation && recalledColour(orientation.en)?.en !== recalledColour(reply)?.en)
        return true;
      if (
        edgeAnswer &&
        (!/边|edge/iu.test(reply) || /靠近中心|朝中|向中|toward the cent/iu.test(reply))
      )
        return true;
      if (edgeChoice && (!/边|edge/iu.test(reply) || /[?？]/u.test(reply))) return true;
      if (gap && !/空|间隙|间隔|缝隙|gap|space/iu.test(reply)) return true;
      if (
        adjacent &&
        Object.entries(colours).some(
          ([name, zh]) =>
            (last + " " + message).toLowerCase().split(/\W+/u).includes(name) &&
            !reply.includes(zh) &&
            !reply.toLowerCase().includes(name),
        )
      )
        return true;
      if (opening && /洞穴|山洞|矿洞|\bcave\b/iu.test(reply)) return true;
      if (
        orientStructure &&
        /(?:我|你|您|主人|白百合).{0,9}(?:面向|转向|面朝|走动|移动|挪动|转身)|\b(?:i|you) (?:face|move|walk|turn)\b/iu.test(
          reply,
        )
      )
        return true;
      if (
        height &&
        (!reply.includes(height) ||
          /(?:柱子|列|立柱)(?:有|是|为)\d+个[，,。]|[2-9]\d*根柱|\b\d+ (?:columns|pillars|posts)\b/iu.test(
            reply,
          ))
      )
        return true;
      if (uniform && !reply.includes(uniform) && !reply.toLowerCase().includes(uniformName!))
        return true;
      if (
        nonPerson &&
        /(?:我|你|您|主人|玩家|白百合)(?:自己)?的?(?:正)?(?:上方|下方|脚下|头顶)|\b(?:above|below|under) (?:me|you)\b/iu.test(
          reply,
        )
      )
        return true;
      if (
        hollow &&
        /(?:空白|空心|空的|空隙)(?:的)?(?:区域|部分|方格|空间)(?:是|为|用|涂成|变成)[红蓝绿紫黄白黑橙]|(?:黄色|蓝色|绿色|紫色|红色)的?(?:空白|空心区域|空隙)/u.test(
          reply,
        )
      )
        return true;
      if (
        gap &&
        /(?:进入|走进|走入|移动到)(?:当前|这个|那|该|指定|刚才|的){0,3}(?:空间|位置|区域)/u.test(
          reply,
        )
      )
        return true;
      return false;
    },
  };
}

export function sizeDiscussion(message: string, owners: readonly string[]) {
  const values = dimensions(message);
  const last = owners.at(-1) ?? "";
  const declined = dimensions(last);
  if (/^neither[. !]*$/iu.test(message.trim()) && /\bor\b/iu.test(last) && declined.length === 2) {
    return {
      note: [
        "主人明确排除了 " +
          declined.join(" 和 ") +
          " 这两种尺寸。保留拒绝的意思和两个尺寸，不要自行决定其他尺寸或块数。",
      ],
      conflicts(text: string) {
        const sizes = dimensions(text);
        return (
          !/都不|两个都没|都排除|都否定|均不|都没选|neither|ruled out|rejected both/iu.test(text) ||
          !declined.every((n) => sizes.includes(n)) ||
          sizes.some((n) => !declined.includes(n)) ||
          /(?:由|需要|每个|共用).{0,10}(?:块|格)|\bblocks?\b/iu.test(text)
        );
      },
      comparison(en: boolean) {
        return en
          ? "You've ruled out " + declined.join(" and ") + ". The size is still open."
          : declined.join(" 和 ") + " 都不选，具体尺寸还没定。";
      },
    };
  }
  const choices = values.length > 1 && /\bor\b/iu.test(message);
  const uncertain = /\b(?:accident|accidentally|mistake|did i|did we|might have|wrong size)\b/iu;
  const earlier = owners.filter((s) => dimensions(s).length);
  const previous = earlier.at(-1);
  const question = values.length === 1 && uncertain.test(message);
  const compares =
    !values.length &&
    previous &&
    uncertain.test(previous) &&
    /\btoo (?:big|large|wide|long|small|short|tall|high)\b/iu.test(message);
  if (!choices && !question && !compares) return;
  const target = earlier.findLast(
    (s) => !uncertain.test(s) && !/[?？]|\b(?:or|not|instead)\b/iu.test(s),
  );
  const planned = target && dimensions(target).length === 1 ? dimensions(target)[0] : undefined;
  const suspect = question ? values[0] : compares ? dimensions(previous)[0] : undefined;
  const evidence = JSON.stringify({ choices: choices ? values : undefined, planned, suspect });
  return {
    note: [
      "尺寸线索 " +
        evidence +
        "。choices 是备选尺寸，planned 是先前提到的方案，suspect 是玩家怀疑自己做出的尺寸，未观察实物。乘号两侧是长宽，不是份数。不要把疑问当作对原方案的修改。",
      choices
        ? "没有定论时明确说未定，用建议语气描述选哪个尺寸和原因。不要替用户做决定。"
        : "用 chat 直接回答。分开说明目标与可能误搭的长宽，建议玩家沿两个方向数格。别反问，也不能表示已经核实。",
    ],
    conflicts(text: string) {
      if (/[?？]/u.test(text)) return true;
      const sizes = dimensions(text);
      if (choices)
        return (
          !sizes.some((s) => values.includes(s)) ||
          (!planned &&
            !/建议|未定|没定|还没|不确定|推荐|可以选|suggest|recommend|undecided|not settled/iu.test(
              text,
            ))
        );
      if (suspect && !sizes.includes(suspect)) return true;
      if (planned && !sizes.includes(planned)) return true;
      if (
        suspect &&
        planned &&
        /另(?:一个|一处|外)|其[它他](?:部[分件]|结构|地方)|(?:another|different|other) (?:part|piece|section|structure)/iu.test(
          text,
        ) &&
        !/\b(?:another|other|different)\b/iu.test(message)
      )
        return true;
      // A comparison need not repeat the instruction to measure. Preserve
      // a useful explanation if it already separates doubt from the plan.
      return !/数一数|数[一下格]|检查|核对|对照|确认(?:一下|是哪个)|是否|担心|可能|怀疑|不确定|无法判断|count|check|compare|might|whether|maybe|possibly/iu.test(
        text,
      );
    },
    comparison(english: boolean) {
      if (choices && !planned && values.length === 2)
        return english
          ? "The size isn't settled. The two options are " + values.join(" and ") + "."
          : "尺寸还没定，刚才提到的两个选项是 " + values.join(" 和 ") + "。";
      if (!planned || !suspect || planned === suspect || choices) return;
      // Both dimensions are literal owner spans. Never claim that the
      // larger/smaller one actually exists without a measurement.
      if (compares && /\b(?:centerd|centered|centred) (?:right|correctly)\b/iu.test(message))
        return english
          ? "The intended size is " +
              planned +
              ". Keep the centre fixed and count both sides to see whether it came out " +
              suspect +
              "."
          : "原计划是 " +
              planned +
              "。先保持中心不动，沿两条边各数一遍，看看是不是搭成了 " +
              suspect +
              "。";
      return english
        ? "I can't measure it from here. The plan was " +
            planned +
            ". Count both sides to check whether it came out " +
            suspect +
            "."
        : "我还没量过现场。方案是 " +
            planned +
            "，可以分别数一下长和宽，核对有没有搭成 " +
            suspect +
            "。";
    },
  };
}

// A literal self-correction often comes back from smaller models as a
// yes/no echo. Keep only a short unambiguous paraphrase. Never turn an
// offer, action, negative, alternative, or a question about the world
// into assent. The caller still screens the result like any other reply.
export function statedDesignDetail(reply: string) {
  const match =
    /^(?:主人[，,]\s*)?[您你]是(?:说|指)(?:要|想要)?([^，,。！？!?]{2,32})吗[?？]$/u.exec(reply);
  const detail = match?.[1];
  if (
    !detail ||
    /[我你您]|主人|白百合|[不否未没别]|还是|或|已经|刚才|正在|要|会|放|摆|搭|拆|执行|同意|确认|批准|开工|移动|走|前往|看见|看到/u.test(
      detail,
    )
  )
    return;
  if (!/形|图案|颜色|字母|数字|样式|花纹|折线/u.test(detail)) return;
  return "你指的是" + detail + "。";
}
