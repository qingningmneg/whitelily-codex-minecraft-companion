import { animalIntroduction } from "./designBody.js";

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

// Only ask for confirmation. The model's malformed draft supplies no facts.
export function singleDesignBlock(source: string) {
  const [colour, other] = blockColours(source);
  if (!colour || other) return;
  const words = source.trim().toLowerCase().replace(/[.!]$/u, "").split(" ");
  if (["ok", "then", "now", "and"].includes(words[0]!)) words.shift();
  if (
    !["put", "place", "add"].includes(words[0]!) ||
    !["a", "one"].includes(words[1]!) ||
    words[2] !== colour.en ||
    words[3] !== "block"
  )
    return;
  return { colour, relation: words.slice(4).join(" ") };
}

// An unanswered "below which block?" breaks the chain of references. The
// next turn can still name a new block and a side, but not the landmark.
export function sideAfterOpenHeight(
  source: string,
  prior: string,
  question: string,
  english: boolean,
) {
  if (
    !/^(?:and |then )?(?:underneath|below|above|beneath)[.!]?$/iu.test(prior.trim()) ||
    !/^(?:(?:你|您)(?:指的是|说的是|是指))?哪一?(?:块(?:方块)?|个方块)的?(?:正)?[上下](?:面|方)[？?]$|^(?:which block (?:should it go )?(?:under|below|above)|(?:under|below|above) which block)\?$/iu.test(
      question.trim(),
    )
  )
    return;
  const added = singleDesignBlock(source);
  if (!added) return;
  const side = /^(?:to the )?(left|right) of (?:that|this|it)(?: one)?$/u.exec(added.relation)?.[1];
  if (!side) return;
  const { en, zh } = added.colour;
  const direction = side === "left" ? "左侧" : "右侧";
  const opposite = side === "left" ? /右|\bright\b/iu : /左|\bleft\b/iu;
  const openEnglish = new RegExp(
    "\\b(?:which block should (?:the )?(?:new )?" +
      en +
      " block go (?:to the )?" +
      side +
      " of|(?:new )?" +
      en +
      " block (?:go |be placed )(?:to the )?" +
      side +
      " of which block)\\?",
    "iu",
  );
  const openChinese = new RegExp(
    zh + "方块(?:应该|要|应当)?(?:摆|放|摆放)在哪一?块(?:方块)?的?" + direction + "[？?]$",
    "u",
  );
  return {
    guide: "上次没确定参照块。保留新" + zh + "方块和" + direction + "，只问以哪一块为参照。",
    question: english
      ? "In the design, which block should the new " + en + " block go to the " + side + " of?"
      : "方案里，新的" + zh + "方块要放在哪一块" + direction + "？",
    keeps(line: string) {
      return (
        /[？?]$/u.test(line) &&
        sameDesignColours(source, line) &&
        !opposite.test(line) &&
        (openChinese.test(line) || openEnglish.test(line))
      );
    },
  };
}

// Resolve the two roles only for two adjacent singular suggestions from the
// owner. No proposed position is an observation of a block in the world.
export function sameColourSide(message: string, previous: string | undefined) {
  if (!previous) return;
  const added = singleDesignBlock(message);
  const prior = singleDesignBlock(previous);
  if (!added || !prior || added.colour.en !== prior.colour.en) return;
  const side = /^(?:to the )?(left|right) of (?:that|this|it)(?: one)?$/u.exec(added.relation);
  if (
    !side ||
    !/^(?:(?:to the )?(?:left|right) of|on top of|above|below|under) (?:that|this|it)(?: one)?$/u.test(
      prior.relation,
    )
  )
    return;
  const { en, zh } = added.colour;
  const left = side[1] === "left";
  function roles(line: string) {
    const text = line.toLowerCase();
    const english = text.split(en + " block");
    const chinese = text.split(zh + "方块");
    const parts = english.length === 3 ? english : chinese;
    // A generic object in place of the reference is not a second role.
    // Leave other paraphrases and genuine questions about the anchor alone.
    if (
      (english.length === 2 || chinese.length === 2) &&
      /所指的?(?:物体|对象|方块)的?[左右]|\b(?:left|right) of (?:the )?(?:indicated|referenced) (?:object|block)\b/u.test(
        text,
      )
    )
      return false;
    if (parts.length !== 3) return;
    const [start, between, end] = parts as [string, string, string];
    const fresh =
      /(?:新(?:添加|增|放置|放|加)?|另)(?:的|一块|的那块)?$|\b(?:new|added|additional|another|second) $/u;
    const known =
      /(?:已有|现有|此前|之前|先前|上[一1]|前[一1]|原[有来]|旧|刚(?:才)?(?:提到|说)?|第[一1]|那|这)(?:的|一)?(?:那|这)?(?:块|个)?$|\b(?:old|existing|earlier|previous|last|first|prior|original|other) $/u;
    const knownAfter =
      /^\s*(?:you (?:just |previously )?mentioned|already there|from before|that was already there)\b/u;
    const referenceFirst = known.test(start) || knownAfter.test(between) || fresh.test(between);
    const addedFirst = fresh.test(start) || known.test(between) || knownAfter.test(end);
    const saysLeft = /左|\bleft\b/u.test(text),
      saysRight = /右|\bright\b/u.test(text);
    if (addedFirst === referenceFirst || saysLeft === saysRight) return false;
    if (
      /\b(?:zero|two|three|four|five|six|seven|eight|nine|ten|both|pair|blocks|spaces|tiles)\b|[二两俩三四五六七八九十\d]|[一1]\s*格/u.test(
        text,
      )
    )
      return false;
    return addedFirst === (left === saysLeft);
  }
  return {
    hint:
      "区分新" +
      zh +
      "方块和上一句提出的" +
      zh +
      "方块。询问新块是否在上一块" +
      (left ? "左侧" : "右侧") +
      "，不假定已经放置",
    question(english: boolean) {
      return english
        ? "In the design, should the new " +
            en +
            " block go to the " +
            side![1] +
            " of the " +
            en +
            " block you just mentioned?"
        : "方案里，新的" +
            zh +
            "方块是要放在刚提到的" +
            zh +
            "方块" +
            (left ? "左侧" : "右侧") +
            "吗？";
    },
    ambiguous: (line: string) => roles(line) === false,
    // In a question, singular noun phrases can preserve 'one' without a
    // numeral. Never relax literal counts for another number or a task.
    singularQuestion: (line: string) => /[?？]\s*$/u.test(line) && roles(line) === true,
  };
}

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

// Keeping the far end of a row identifies a region, not a quantity.
// A plural does not say how many blocks each individual row retains.
function rowEnds(message: string, history: readonly string[]) {
  if (
    !history.some((s) => /\b(?:rows?|blocks?)\b/iu.test(s)) ||
    !/^(?:(?:now|then|please|and|only|just)[, ]+)*(?:leave|keep|retain) (?:only |just )?(?:the )?far[ -]end (?:ones|blocks) (?:out of|in|of|from|on) (?:each|every) row[.! ]*$/iu.test(
      message.trim(),
    )
  )
    return;
  return {
    note: "每一排都只保留远端的方块。没有指定每排的保留数量，不要补为一块或两块。",
    summary: (en: boolean) =>
      en
        ? "The design keeps only the blocks at the far end of each row."
        : "方案里，每排只保留远端的方块。",
    conflicts(line: string) {
      return (
        !/每(?:一)?[排行]|各排|\b(?:each|every) row\b/iu.test(line) ||
        !/远端|最远|远处|\bfar(?:thest|[ -]end)\b/iu.test(line) ||
        !/保留|留下|只留|留着|\b(?:keeps?|leav(?:e|es|ing)|retains?)\b/iu.test(line) ||
        /(?:[\d零一二两三四五六七八九十百]+)\s*[个块枚]|两端|近端|去掉远端|不保留|\b(?:both|near|one|two|three|four|five|six|seven|eight|nine|ten|\d+|not)\b/iu.test(
          line,
        )
      );
    },
  };
}
// Layout labels can be quoted in the source language. Only accept an
// exact owner noun phrase when all its constraints survive translation.
function suspendedOutline(message: string) {
  const m =
    /^(?:(?:so|now|then|please)[, ]+)*(?:make|build|draw|create) (?:a |an )?((\d{1,3})\s*[x×]\s*(\d{1,3}) (?:empty|hollow) ((?:light )?[a-z]+) square) (?:suspended|floating|hovering) in (?:the )?air[.! ]*$/iu.exec(
      message.trim(),
    );
  if (!m?.[1] || !m[2] || m[2] !== m[3] || +m[2] < 3 || !m[4]) return;
  const colour = recalledColour(m[4]);
  if (!colour || colour.en !== m[4].toLowerCase().replace("grey", "gray")) return;
  const size = m[2] + "×" + m[3];
  return {
    label: m[1],
    note: "保留边长、空心、颜色和悬空这四个条件，未看到实物。",
    summary: (en: boolean) =>
      en
        ? "The design is a floating " + size + " hollow " + colour.en + " square."
        : "方案里，" + size + " 的空心" + colour.zh + "正方形悬在空中。",
    conflicts(line: string) {
      const sizes = dimensions(line);
      return (
        sizes.length !== 1 ||
        sizes[0] !== size ||
        !sameDesignColours(colour.en, line) ||
        !/正方形|方框|\bsquare\b/iu.test(line) ||
        !/空心|中空|中心留空|\b(?:empty|hollow)\b/iu.test(line) ||
        !/悬空|悬在空中|浮在空中|\b(?:suspended|floating|hovering|in the air)\b/iu.test(line) ||
        /没有悬|不悬|实心|填满|并非|不是|落地|\b(?:solid|filled|not|never)\b/iu.test(line)
      );
    },
  };
}

// Counts on another row don't identify the blocks selected by "the middle".
// This evidence only constrains discussion. It never selects blocks to break.
function middleRemoval(message: string) {
  const match =
    /^(?:(?:[hm]+|ok(?:ay)?|now|then|please|and)[, ]+)*(?:remove|delete|break|take out) (?:the )?(?:middle|central|cent(?:er|re)) (?:blocks|ones) (?:in|on|from|of) (?:the )?(top|bottom|upper|lower) row(?: of ((?:light )?[a-z]+)(?: blocks)?)?[.! ]*$/iu.exec(
      message.trim(),
    );
  if (!match) return;
  const top = /^(?:top|upper)$/iu.test(match[1]!);
  const colour = match[2] ? recalledColour(match[2]) : undefined;
  if (match[2] && !colour) return;
  const enRow = (top ? "top" : "bottom") + " row";
  const zhRow = (top ? "顶" : "底") + "排";
  return {
    note: "只指定了" + zhRow + "中间的部分。追问要删几块，不能沿用别排的数量或预设数量。",
    summary: (en: boolean) =>
      en
        ? "How many " +
          (colour ? colour.en + " " : "") +
          "blocks should we remove from the middle of the " +
          enRow +
          " in the design?"
        : "方案里，" + zhRow + "中间要去掉几个" + (colour?.zh ?? "") + "方块？",
    // Asking which middle blocks repeats the ambiguity. Ask for the missing count.
    asksSelection(line: string) {
      if (
        !/^[^。！？.!?\n]+[?？]$/u.test(line) ||
        !sameDesignColours(message, line) ||
        /旁边|边上|紧挨|相邻|靠近|\b(?:next to|beside|adjacent|nearby|near)\b/iu.test(line) ||
        /保留|留下|不删|不移除|是否|哪排|哪一排|已|刚才|了|\b(?:keep|leave|not|already|did|have|had)\b/iu.test(
          line,
        )
      )
        return false;
      const text = colour
        ? line
            .toLowerCase()
            .replace(/\bgrey\b/gu, "gray")
            .replaceAll("淡蓝色", "浅蓝色")
            .replaceAll(colour.en + " ", "")
            .replaceAll(colour.zh, "")
            .replaceAll(colour.zh.slice(0, -1) + "方块", "方块")
        : line;
      return (
        (/排|行/u.test(text) &&
          /(?:删除?|去掉|移除|拆掉?|拿掉|敲掉|打掉|取下|去除|拿走)(?:几[块个格]|多少[块个格]?)(?:方块|块|格|(?=[?？呢]))/u.test(
            text,
          )) ||
        (/\brow\b/iu.test(text) &&
          /\bhow many (?:(?:middle|central|cent(?:er|re)) )?blocks\b/iu.test(text) &&
          /\b(?:(?:should|shall) (?:i|we|you)|(?:would you like|do you want) (?:me |us )?to|(?:do (?:i|we) )?need to) (?:remove|delete|break|take (?:out|away))\b|\b(?:should|need to) be (?:removed|deleted|taken (?:out|away))\b/iu.test(
            text,
          ))
      );
    },
    conflicts(line: string) {
      const upper = /顶部|最上|上面|顶排|顶行|上排|\b(?:top|upper)\b/iu.test(line);
      const lower = /底部|最下|下面|底排|底行|下排|\b(?:bottom|lower)\b/iu.test(line);
      if (
        (top ? !upper || lower : !lower || upper) ||
        !/中间|中央|中心|\b(?:middle|central|cent(?:er|re))\b/iu.test(line)
      )
        return true;
      if (colour && !attributesIn(line).has(colour.en)) return true;
      // “一部分” leaves the selection open. A pair, an offset or a
      // direction picks particular blocks the owner never identified.
      return (
        measurements(line, "blocks").size > 0 ||
        /[左右俩]|(?:一|这|那|成)对|双[个块]|\d|(?:中间|中央|中心)(?:的)?(?:一(?!部分)|[二两三四五六七八九十])|(?:这|那)[一二两三四五六七八九十]+[个块]|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|both|pair|left|right)\b/iu.test(
          line,
        )
      );
    },
  };
}

// A count in a clarification can silently turn the owner's general request
// into a request for a subset. Check only an unqualified, plural target.
// A footprint, an earlier unrelated pair, or our own guess cannot select it.
function unspecifiedCorners(message: string, history: readonly string[]) {
  if (
    !/^(?:(?:now|please|then|and|can you|could you|would you)[, ]+)*(?:remove|delete|break|take out|knock out|take away|get rid of) (?:the |those |these )?(?:corner blocks|blocks (?:at|in|on) (?:the )?corners|corners)(?:[, ]+please)?[.! ]*$/iu.test(
      message.trim(),
    ) ||
    !history.some((s) =>
      /\b(?:squares?|rectangles?|shapes?|frames?|platforms?|walls?|patterns?|structures?|cubes?|roofs?|buildings?)\b/iu.test(
        s,
      ),
    ) ||
    history.some((s) => /\bcorners?\b/iu.test(s))
  )
    return;
  return {
    note: "主人说移除角上的方块，没有指定只移除其中几个。不要在问句里预设数量。先核对范围，不能声称已拆。",
    summary: (en: boolean) =>
      en
        ? "I haven't verified the blocks in the world. Should we remove the blocks at every corner of the design, or only at certain corners?"
        : "我还没核实现场的角块。方案里要去掉所有角上的方块，还是只去掉指定角上的方块？",
    conflicts(reply: string) {
      if (!/角|\bcorners?\b/iu.test(reply)) return true;
      const cn =
        /(?:[零一二两三四五六七八九十百\d]+|一对)\s*(?:个|块|处|枚)?(?:的)?(?:[红黄绿蓝紫白黑橙]色?)?(?:角|方块)|(?:这|那|哪|其中|移除|去掉|拆掉)[零一二两三四五六七八九十百\d]+\s*(?:个|块|处)/u;
      const en =
        /\b(?:both|a pair of|(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+) (?:of (?:the |these |those )?|(?:[a-z]+ )?)(?:corners?|blocks?))\b/iu;
      const subset =
        /\b(?:which|these|those|only|just|remove|delete|break) (?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b/iu;
      const singular = /哪一?(?:个|处|边的)?角|\b(?:which|what) corner\b/iu;
      return cn.test(reply) || en.test(reply) || subset.test(reply) || singular.test(reply);
    },
  };
}

// In an ongoing design, a bare colour can add an explicitly uncounted
// detail. Validate only that colour, not the sizes of unrelated components.
function centreColour(
  message: string,
  history: readonly string[],
  ack: boolean,
  lastReply?: string,
) {
  const context = ack ? history.slice(0, -1) : history;
  if (
    !context.some((s) => /\b(?:blocks?|squares?|shapes?|patterns?|structures?|towers?)\b/iu.test(s))
  )
    return;
  const part = ack ? history.at(-1) : message;
  const match =
    /^(?:(?:yes|yeah|ok|right)[, ]+)?(?:(?:but|and) )?(?:there (?:will be|is)|add|put|use) some ((?:light )?[a-z]+)(?: blocks?)? (?:in|at) the (?:middle|cent(?:er|re))[.! ]*$/iu.exec(
      part?.trim() ?? "",
    );
  const en = match?.[1]?.toLowerCase().replace("grey", "gray");
  if (!en || !Object.hasOwn(colours, en)) return;
  const zh = colours[en] + "色";
  // Only an explicit answer to a future outline question can establish
  // a target. Neither a later acknowledgement nor a draft supplies one.
  const goal =
    !ack && /^(?:yes|yeah)[, ]/iu.test(message.trim())
      ? outlineQuestion(context.at(-1) ?? "", context.at(-2) ?? "")?.confirmedGoal(lastReply)
      : undefined;
  const exact = new RegExp(
    "(?:[零一二两三四五六七八九十百半\\d]+\\s*(?:个|块|枚)?(?:的)?" +
      zh +
      "|" +
      zh +
      "(?:方块|块)?(?:有|是|为|共|和)?[零一二两三四五六七八九十百\\d]+(?:个|块)|\\b(?:a|one|two|three|four|five|six|seven|eight|nine|ten|\\d+) " +
      en +
      "\\b)",
    "iu",
  );
  return {
    confirmedOutline: !!goal,
    note:
      (goal ? "保留对最终形状的确认，目标是" + goal.zh + "。不能声称已经完成。" : "") +
      "最新补充是中间有一些" +
      zh +
      "，没有给这种颜色的具体块数。不要把之前的数量搬过来。",
    summary(english: boolean) {
      if (goal)
        return english
          ? "The goal is a " + goal.en + " with some " + en + " in the middle."
          : "最终要围成" + goal.zh + "，中间有一些" + zh + "。";
      return english
        ? "The design includes some " + en + " in the middle."
        : "方案里，中间有一些" + zh + "。";
    },
    conflicts(s: string) {
      if (ack && /^(?:嗯|明白了?|好的?|收到|了解|ok(?:ay)?|got it)[。.!！ ]*$/iu.test(s.trim()))
        return false;
      const statements = s.split(/[，,。.；;！!？?]/u);
      return (
        exact.test(s) ||
        (goal !== undefined && !goal.retained(s)) ||
        !statements.some(
          (line) =>
            /中间|中央|中心|\b(?:middle|cent(?:er|re))\b/iu.test(line) &&
            attributesIn(line).has(en) &&
            !/没有|不是|不要|不放|不在|\b(?:no|not|without)\b/iu.test(line),
        )
      );
    },
  };
}

// "The left one" of a newly described pair is not the globally leftmost
// block. Bind the reference to the prior pair and the added colour to the
// current request. A model's former description is not owner evidence.
function pairedStack(message: string, owners: readonly string[]) {
  const normalize = (s: string) => s.trim().toLowerCase().replaceAll("grey", "gray");
  // Only an explicit, reference-only correction may reuse the previous stack.
  const correction =
    /^(?:oops|sorry|actually|i meant)[, ]+(?:on top of|above) (?:the )?other ((?:light )?[a-z]+) block[.!]*$/u.exec(
      normalize(message),
    );
  const stack = correction ? owners.at(-1) : message;
  if (!stack) return;
  const [first, second] = (correction ? owners.slice(0, -1) : owners).slice(-2).map(normalize);
  if (
    !first ||
    !second ||
    /[?？]|\b(?:not|never|if|or|unless|instead|without|don't|no)\b/u.test(first)
  )
    return;
  const pair =
    /^(?:and )?(?:to (?:the )?(?:left|right) of (?:that|it)|beside (?:that|it)),? (?:put|place|add) another ((?:light )?[a-z]+) (?:one|block)[.!]*$/u.exec(
      second,
    );
  const prior = /\b(?:put|place|add) (?:a|one|1) ((?:light )?[a-z]+) (?:one|block)[.!]*$/u.exec(
    first,
  );
  if (!pair?.[1] || pair[1] !== prior?.[1] || !Object.hasOwn(colours, pair[1])) return;
  const edit =
    /^(?:(?:add|put|place|stack) )?([a-z]+|\d{1,2}) more ((?:light )?[a-z]+)(?: blocks?)? (?:on top of|above) the (left|right) (?:one|block)[.!]*$/u.exec(
      normalize(stack),
    );
  if (!edit || !edit[3]) return;
  const added = countedBlock(edit[1], edit[2]);
  if (!added) return;
  const name = pair[1];
  if (correction) {
    if (correction[1] !== name || !edit[2]) return;
    if (!prior) return;
    // The original first-block match only checks the suffix. Resolve a side
    // only for a single placement with an optional known block as landmark.
    const landmark =
      /^(?:on top of|above) the (?:(?:left|right)[ -]?most )?((?:light )?[a-z]+) block,? $/u.exec(
        first.slice(0, prior.index),
      );
    if (prior.index !== 0 && (!landmark?.[1] || !Object.hasOwn(colours, landmark[1]))) return;
    // "That" can also refer to a matching landmark, so do not choose a
    // side or copy a stack count when the intended pair itself is unclear.
    if (landmark?.[1] === name) return;
    const directed = /^(?:and )?to (?:the )?(?:left|right) of /u.test(second);
    const opposite = edit[3] === "left" ? "right" : "left";
    const target = colours[name] + "色方块";
    const supportZh = directed
      ? "这两块中" + (opposite === "right" ? "右" : "左") + "边那块" + target
      : "另一块" + target;
    const supportEn = directed
      ? "the " + opposite + "-hand " + name + " block in the pair"
      : "the other " + name + " block";
    const countZh =
      "[零一二两三四五六七八九十百\\d]+\\s*(?:个|块|枚)?\\s*" + colours[edit[2]] + "色?方块";
    // "The other" is a valid restatement of the owner's correction. When
    // asking about a pair relative to a third block, name the side as well.
    const otherZh = "另(?:外)?一(?:块|个)" + target;
    const refZh =
      (directed ? "(?:" + supportZh + "|" + otherZh + ")" : otherZh) + "(?:的)?上(?:方|面)?";
    const otherEn = "the other " + name + " block";
    const zhRelation = new RegExp(
      "^(?:(?:在)?方案里[，,]?)?(?:你是想|是要|是想|是)?(?:在方案里)?" +
        "(?:(?:改成|改为|改)?在?" +
        refZh +
        "(?:再|继续)?(?:加|放置|放|叠放|增加)" +
        countZh +
        "|" +
        countZh +
        "(?:改为|改成)?(?:位于|放在|叠在|加在)" +
        refZh +
        ")(?:吗)?[。？?]?$",
      "u",
    );
    const enRelation = new RegExp(
      "^(?:in the design, )?(?:do you mean )?(?:add(?:ing)?|put(?:ting)?|stack(?:ing)?|place|placing) " +
        "(?:[a-z]+|\\d+) " +
        edit[2] +
        " blocks? (?:above|on top of) " +
        (directed ? "(?:" + supportEn + "|" + otherEn + ")" : otherEn) +
        "[.?]?$",
      "iu",
    );
    return {
      note:
        "主人只改了参照。改在" +
        supportZh +
        "上方加" +
        added.zh +
        "，保留原数量和颜色，只核对这一处方案。",
      summary: (english: boolean) =>
        english
          ? "Do you mean adding " + added.en + " above " + supportEn + "?"
          : "是要改在" + supportZh + "上方再加" + added.zh + "吗？",
      conflicts(line: string) {
        const text = line.trim().replace(/\s+/gu, " ");
        if (
          directed &&
          landmark &&
          /[?？]$|吗[。.]?$|^do you mean\b/iu.test(text) &&
          !text.replaceAll(" ", "").includes(supportZh) &&
          !text.toLowerCase().includes(supportEn)
        )
          return true;
        return (
          !added.preserved(text) ||
          (!zhRelation.test(text.replaceAll(" ", "")) && !enRelation.test(text))
        );
      },
    };
  }
  const side = edit[3];
  const zh = (side === "left" ? "左" : "右") + "边那块" + colours[name] + "色方块";
  const en = "the " + name + " block on the " + side;
  const anchor = new RegExp(
    (side === "left" ? "左" : "右") +
      "(?:边|侧|面)(?:的|那|一|个|块){0,4}" +
      colours[name] +
      "色?方块(?:的)?上|\\b(?:above|on top of) (?:the )?(?:" +
      side +
      " " +
      name +
      " block|" +
      name +
      " block on the " +
      side +
      ")\\b",
    "iu",
  );
  return {
    note:
      "前两句说的是一对方块。这次要核对的是在" +
      zh +
      "上方增加" +
      added.zh +
      "，不是在整个图形最外侧。只核对方案。",
    summary: (english: boolean) =>
      english
        ? "In the design, do you mean adding " + added.en + " above " + en + "?"
        : "你是想在方案里" + zh + "上方再加 " + added.zh + "吗？",
    conflicts(line: string) {
      return (
        !added.preserved(line) ||
        !anchor.test(line) ||
        /最[左右]|下方|下面|底下|不在|\b(?:(?:left|right)[ -]?most|below|under|not)\b/iu.test(line)
      );
    },
  };
}

// A corner layout describes the footprint, not a count of filled cells.
// Correct only the shape name attached to the same explicit measurement.
export function cornerWording(message: string, text: string): string {
  if (
    !/\bcorners?\b/iu.test(message) ||
    !/\bblocks?\b/iu.test(message) ||
    !/\b\d{1,3}\s*[x×]\s*\d{1,3}\s+square\b(?![ -]+(?:blocks?|tiles?|units?|feet|metres?|meters?)\b)/iu.test(
      message,
    ) ||
    /[“”"‘’「」?？]|\b(?:not|quote|called|named|song|title)\b/iu.test(message + "\n" + text) ||
    /不是|并非|不算|称为|叫做|还是|或者|原话/u.test(text)
  )
    return text;
  const [size, other] = dimensions(message);
  if (!size || other || dimensions(text).length !== 1) return text;
  const [a, b] = size.split("×").map(Number);
  if (!a || !b || a === b) return text;
  return text.replace(
    /(\b(\d{1,3})\s*[x×]\s*(\d{1,3})\s*(?:的\s*)?)(正方形|广场(?=的?四个?角)|square\b)/iu,
    (whole, prefix, x, y, shape) =>
      x + "×" + y === size ? prefix + (/^square$/iu.test(shape) ? "rectangle" : "长方形") : whole,
  );
}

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

// Bind a single owner-reported count to its landmark. This evidence
// only narrows speech. It does not identify inventory or a world cell.
function countedLocation(message: string, history: readonly string[]) {
  const correction =
    /^(?:(?:i meant?|make that|actually|sorry|no)[,\s]+)+(\d{1,2}|[a-z]+)[.!]*$/iu.exec(
      message.trim(),
    );
  const original = (correction ? history.at(-1) : message)?.toLowerCase().trim();
  if (!original) return;
  const claim =
    /^(?:you know how |remember (?:how |that )?)?there(?:['’](?:s|re)| (?:is|are)) (\d{1,2}|[a-z]+) ([a-z]+) blocks? (?:on|at|in) (?:the )?(top|bottom|base|middle|roof|floor|ground)(?: right now)?[.!]*$/u.exec(
      original,
    );
  if (!claim || !blockMention(original)) return;
  const counted = countedBlock(correction ? correction[1]?.toLowerCase() : claim[1], claim[2]);
  if (!counted) return;
  const map = {
    top: ["顶部", /顶(?:部|端|层)|\btop\b/iu],
    bottom: ["底部", /底部|底端|底层|\bbottom\b/iu],
    base: ["底座", /底座|基座|\bbase\b/iu],
    middle: ["中间", /中间|中央|\bmiddle\b/iu],
    roof: ["屋顶", /屋顶|房顶|\broof\b/iu],
    floor: ["地板", /地板|\bfloor\b/iu],
    ground: ["地面", /地面|地上|\bground\b/iu],
  } as const;
  const place = claim[3] as keyof typeof map;
  const [label, present] = map[place];
  return {
    note:
      "只回述玩家描述的位置、数量和颜色。数量更正只改数字，不能当成已经检查过现场或要你收集材料。当前描述 " +
      label +
      "有" +
      counted.zh +
      "。",
    summary: (en: boolean) =>
      en
        ? "You mean " +
          counted.en +
          (place === "top" || place === "bottom" || place === "base"
            ? " at the "
            : place === "middle"
              ? " in the "
              : " on the ") +
          place +
          "."
        : "你说的是" + label + "的 " + counted.zh + "。",
    conflicts(text: string, scope: "reply" | "topic" = "reply") {
      // A repair topic is checked for content. Public speech must also
      // distinguish an owner's reminder from an observation of the world.
      const echo =
        /^that['’]s right,\s+(?:\d+|[a-z]+) [a-z]+ blocks? (?:at|on|in) (?:the )?[a-z]+[.!]?$/iu.test(
          text.trim(),
        );
      if (
        scope === "reply" &&
        !echo &&
        /^(?:you know how|remember)\b/u.test(original) &&
        !/^[^。！？.!?]+[?？]$/u.test(text.trim()) &&
        !/^(?:(?:好|好的|明白|原来如此)[，, ]*)?(?:(?:按|在)?(?:方案|设计|计划)|(?:你|您|主人)(?:刚才)?(?:说|提到|指的|描述)|(?:in (?:the|your|our) (?:plan|design)|you (?:mean|said|mentioned|described)|do you mean)\b)/iu.test(
          text.trim(),
        )
      )
        return true;
      // Require all three facts together. A separate, even contradictory
      // clause must never be used to supply the missing landmark.
      const line = text.replace(/(?<=[块个])左右的?(?=[红橙黄绿蓝紫黑白粉青棕灰品浅])/gu, "");
      if (
        !line
          .split(/[，,。！？.!?；;\n]/u)
          .some((part) => present.test(part) && counted.preserved(part)) ||
        !sameDesignColours(original, line) ||
        measurements(line, "blocks").size > 1 ||
        Object.values(map).some(([, term]) => term !== present && term.test(line)) ||
        /材料|材质|没有|没(?:有|放|摆|见|看)|不是|并非|不存在|我(?:已|看到|看见|核实|检查|确认)|\b(?:materials?|no|not|none|never|isn['’]t|aren['’]t|verified|checked|confirmed|i (?:see|saw|found))\b/iu.test(
          line,
        )
      )
        return true;
      return line
        .split(/(?<=[。！？.!?；;])/u)
        .some(
          (part) =>
            !(
              /^[^。！？.!?]+[?？]$/u.test(part.trim()) &&
              /^(?:(?:你|您|主人)(?:指|说)的是|(?:do you mean|are you (?:saying|referring to))\b)/iu.test(
                part.trim(),
              )
            ) &&
            /(?:在|往|朝|向|偏|靠|最)[前后左右]|[左右](?:侧|边|面|方|上|下|端|角)|\b(?:left|right) (?:side|edge|corner|of)\b|\b(?:top|bottom|upper|lower)[ -](?:left|right)\b(?!\s+now\b)/iu.test(
              part,
            ),
        );
    },
  };
}

// Speech evidence only. A state description can end with a complete
// location followed by a time adjunct. Do not rewrite the owner's words.
function temporalLocation(message: string, history: readonly string[]) {
  const count = /^(?:(?:i meant?|make that|actually|sorry|no)[,\s]+)*(\d+|[a-z]+)[.!]*$/iu
    .exec(message.trim())?.[1]
    ?.toLowerCase();
  const revised = count && (/^\d+$/u.test(count) || units.includes(count));
  const line = revised ? (history.at(-1) ?? "") : message;
  if (revised && !measurements(line, "blocks").size) return;
  const location =
    /\b(?:on|at|in)\s+(?:the\s+)?(?:top|bottom|middle|center|centre|base|roof|floor|ground|wall|platform|edge|front|back)\s+right\s+now[.!?]*\s*$/iu.exec(
      line,
    );
  if (!location) return;
  const before = line.slice(0, location.index);
  if (
    !/\b(?:is|are|there['’]s|there['’]re|sits?|stands?|lies?|remains?)\b/iu.test(before) ||
    /\b(?:right(?:most|wards?)?|move|go|turn|shift|slide|put|place|add|build|walk|face|rotate)\b|右/iu.test(
      before,
    )
  )
    return;
  return {
    note: "状态描述末尾的 right now 可表示时间。只复述有依据的位置，不自行补出右侧。若只更正数量，以玩家的原话为准。",
    conflicts(text: string) {
      return text
        .split(/(?<=[。！？.!?；;])/u)
        .some(
          (clause) =>
            !/[?？]\s*$/u.test(clause) &&
            /(?<!左)右(?:边|侧|方|面|上|下|端|角)|(?:偏|靠|向|往|朝)右|\b(?:top|bottom|upper|lower)[ -]right\b(?!\s+now\b)|\bright(?:most|wards?)\b|\b(?:(?:the|my|your|its|at|on|to) right|right (?:side|edge|corner|of))\b(?!\s+now\b)/iu.test(
              clause,
            ),
        );
    },
  };
}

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
  const time = temporalLocation(message, history);
  const report = countedLocation(message, history);
  const stated = topic.filter((s) => !/[?？]/u.test(s)).join("\n");
  return {
    guide: [
      ...(time ? [time.note] : []),
      ...(report ? [report.note] : []),
      "只回应本次消息，之前的对话只用于解开指代。保留本次的颜色、尺寸和各方向。方向没有格数时只说方向。不得预设方块已经放置或移除。",
      ...(sizes.length || required.length
        ? [
            "本句必须保留的原有条件 " +
              JSON.stringify([...required.map(([name]) => name), ...sizes]),
          ]
        : []),
    ],
    supports(text: string) {
      if (time?.conflicts(text) || report?.conflicts(text, "topic")) return false;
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
const colourName = "(" + colorWords.map(([word]) => word).join("|") + ")";
// Both languages can have a shorter name embedded in a longer one.
// Match 黄绿 before 绿 as well as light blue before blue.
const recognitionOrder = [...colorWords].sort((a, b) => b[1].length - a[1].length);

// Only a speech check. A definite landmark followed by a new, indefinite
// object can resolve "it" within one sentence. This does not locate either
// block, establish a viewing direction or give permission to act.
const indicatedBlock = new RegExp(
  "^(?:(?:ok(?:ay)?|then|now|please)[, ]+)*(?:go|walk|move) to (?:the|that|this) " +
    colourName +
    " block[, ]+and (?:place|put|set) (?:an?|one) " +
    colourName +
    " block behind (it|me)[.!?]*$",
  "u",
);
const reportedBlock = new RegExp(
  "^(?:i(?:'m| am) confused[.! ,]+)?i (?:went|walked|moved) to (?:the|that|this) " +
    colourName +
    " block[, ]+and (?:placed|put|set) (?:an?|one) " +
    colourName +
    " block behind (it)[.! ,]+(?:what (?:am i doing|did i do) wrong|what went wrong|is (?:that|this|it) right)[?!.]*$",
  "u",
);
/** “你想让我走到” describes a request. Keep any separate claim of movement intact. */
export function withoutRequestedWalker(line: string) {
  return line.replace(/([你您](?:想让|希望))我(?=先?走到)/gu, "$1");
}

export function placementReference(source: string, history: readonly string[]) {
  const text = source
    .trim()
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/\s+/gu, " ")
    .replace(/\bgrey\b/gu, "gray");
  const report = reportedBlock.exec(text);
  const match = report ?? indicatedBlock.exec(text);
  if (!match) return;
  const [, reference, subject, pronoun] = match;
  if (!reference || !subject) return;
  const player = pronoun === "me";
  const base = colours[reference] + "色方块";
  const piece = colours[subject] + "色方块";
  const phrase = player ? piece + "在玩家身后" : piece + "在原来那块" + base + "后方";
  const same = subject === reference;
  // A convention about an unrelated object, a question, or an earlier
  // instruction withdrawn in a later turn cannot settle the current view.
  const lastOwner = history.at(-1)?.trim() ?? "";
  const sideKnown =
    /^(?:please )?(?:use (?:my|your|the same) (?:view|perspective|orientation|point of view)|from (?:my|your|the same) (?:perspective|point of view|view)|(?:let's )?(?:both )?face (?:north|south|west|east))[.!]*$/iu.test(
      lastOwner,
    ) ||
    /^(?:请)?(?:用|按|按照|从|以)(?:你|您|我|同一)(?:的|个)?(?:视角|朝向)(?:看|来算|为准)?[。！!]*$/u.test(
      lastOwner,
    );
  const originZh = "(?:原(?:来|先|有|本|始)?(?:的)?(?:那块|那一块)?|第一块|首块|最初的|之前的)";
  const originEn = "(?:original |first |existing )";
  const targetZh = player
    ? "(?:你|您|玩家|主人)的?(?:身后|后方|后面)"
    : originZh + (same ? "" : "?") + colours[reference] + "色?(?:方块|块)(?:的)?(?:正)?后[面方侧]";
  const targetEn = player
    ? "you"
    : "(?:the |that |this )?" + originEn + (same ? "" : "?") + reference + " block";
  const relationship = new RegExp(
    "(?:" +
      colours[subject] +
      "色?(?:方块|块)(?:要|应当|应该|是否|是|应|需要)?(?:放置?|摆放?|位|设)?在" +
      targetZh +
      "|\\b" +
      subject +
      " block\\b(?: (?:is|goes|sits|placed|should be|would be|is placed))? (?:directly )?behind " +
      targetEn +
      "\\b)",
    "iu",
  );
  const perspective =
    /视角|朝向|面朝|面向|观察方向|站位|\b(?:perspective|viewpoint|facing|orientation|direction|view)\b/iu;
  // A location question can mention the agreed view without asking to choose it again.
  const asksPerspective = (line: string) =>
    (line.match(/[^。.!！?？]+[?？]/gu) ?? []).some((question) => {
      const clauses = question.split(/[,，;；]|\band\b/iu);
      return clauses.some((part, index) => {
        if (!perspective.test(part)) return false;
        const tag = clauses[index + 1]?.trim() ?? "";
        if (/^(?:对吗|是吗|可以吗|right|correct)[?？]$/iu.test(tag)) return true;
        const choice =
          /谁|哪一?(?:个|种|边)?(?:视角|朝向|方向|站位)|还是|要不要|(?:视角|朝向)(?:来|看|算|为准)?吗|\b(?:whose|(?:which|what) (?:perspective|viewpoint|orientation|direction|view)|or (?:mine|yours))\b/iu;
        const confirmation =
          /^(?:是按|是否|要按|应该按|(?:should|shall|do|are) (?:you|we|i)\b|is (?:it|that|this)\b)/iu;
        return choice.test(part) || confirmation.test(part.trim());
      });
    });
  const location =
    /(?:地标|坐标|在哪里|在哪儿|哪一处|\b(?:where|which landmark|what landmark|coordinates)\b)[^。.!！?？]*[?？]/iu;
  const walk = new RegExp(
    "(?:走到|前往)(?:原来的|那块|原来那块)?" +
      base +
      "|\\b(?:walk|go|move) to (?:the |that |this )?(?:original )?" +
      reference +
      " block\\b",
    "iu",
  );
  const afterWalk = new RegExp(
    piece +
      "放在" +
      (player ? "你身后" : "它后方") +
      "|\\b" +
      subject +
      " block behind " +
      (player ? "you" : "it") +
      "\\b",
    "iu",
  );
  const note = report
    ? "玩家在自查自己描述的摆法 " +
      phrase +
      "。不要判断谁放错。建议双方先统一朝向，再核对原方块后方，不能把自述说成你动过手。"
    : "主人要先走到原来的" +
      base +
      "旁，再按以下关系摆放。先问原方块附近的地标，不承诺行动。" +
      phrase +
      (player || sideKnown ? "。" : "。还需确认按谁的视角判断后方。");
  const keeps = (s: string) => {
    // Exclude a piece count and a view confirmation tag from the offset check.
    const rest = s
      .replace(new RegExp("\\b(?:one|1) (?=" + subject + " block\\b)", "iu"), "")
      .replace(/\b(viewpoint|view|perspective|orientation),\s*right(?=[?？])/giu, "$1");
    if (!sameDesignColours(text, s)) return false;
    if (report) {
      if (!relationship.test(s)) return false;
    } else {
      const destination = walk.exec(s);
      // Matching both landmarks inside a negated request reverses the owner's instruction.
      const negated =
        /(?:不|并非|别|没)[^，。？！；\n]{0,18}(?:放|摆|走|前往)|\b(?:not|never|without|[a-z]+n['’]t)\b[^,.?!;\n]{0,36}\b(?:walk(?:ing)?|go(?:ing)?|mov(?:e|ing)|put(?:ting)?|plac(?:e|ing)|set(?:ting)?)\b/iu.test(
          s,
        );
      if (
        !destination ||
        negated ||
        !location.test(s) ||
        /我(?:会|将|这就|马上|现在就)|\bi(?: will|['’]ll| am going to)\b/iu.test(s)
      )
        return false;
      const rest = s.slice(destination.index + destination[0].length);
      if (!relationship.test(rest) && !afterWalk.test(rest)) return false;
    }
    if (
      /指代不清|不能改为|只确认|我(?:已经?|刚刚|刚)?(?:把|放|摆|移|走|过去|去了|到了|动了)|我(?:看[到见]|发现|确认了)|你(?:一定|肯定|确实)?放(?:错|反)|\bi (?:see|saw|placed|moved|put)|\byou (?:misplaced|did it wrong)/iu.test(
        report ? s : withoutRequestedWalker(s),
      )
    )
      return false;
    if (
      /向[东西南北左右]|[左右][侧边方]|[零一二两三四五六七八九十百\d]+(?:个)?格|\b(?:north|south|east|west|left|right|one|two|three|four|five|six|seven|eight|nine|ten|\d+)s?(?:wards?)?\b/iu.test(
        rest,
      )
    )
      return false;
    if (player) return /[?？]/u.test(s);
    if (
      /(?:[你我您]|主人|玩家|白百合)的?(?:身|正)?后|前面|前方|前侧|身后|\b(?:in front|behind (?:me|you))\b/iu.test(
        s,
      )
    )
      return false;
    if (report)
      return (
        !/[?？]/u.test(s) &&
        perspective.test(s) &&
        /核对|对照|统一|比较|对齐|检查|相同|一致|同一|\b(?:check|compare|align|same)\b/iu.test(s)
      );
    return sideKnown ? !asksPerspective(s) : asksPerspective(s);
  };
  return {
    note,
    keeps,
    fallback(en: boolean, askCoordinates = false) {
      const origin = "the original " + reference + " block";
      const relation = subject + " block behind " + (player ? "you" : origin);
      if (report)
        return {
          kind: "chat",
          reply: en
            ? "I haven't checked the placement. Face the same direction and check for the " +
              relation +
              "."
            : "我还没核实现场。先统一朝向，再核对" + piece + "是否在原来那块" + base + "后方。",
        };
      const askView = !player && !sideKnown;
      const place = askCoordinates
        ? "What are the original block's coordinates"
        : "What landmark is near the original block";
      const where = askCoordinates ? "原来那块的坐标是多少" : "原来那块附近有什么地标";
      return {
        kind: "clarify",
        question: en
          ? "You want me to walk to " +
            origin +
            ", then place a new " +
            subject +
            " block behind " +
            (player ? "you" : "it") +
            ". " +
            place +
            (askView ? ", and whose view defines the back?" : "?")
          : "你想让我先走到原来的" +
            base +
            "旁，再把新的" +
            piece +
            "放在" +
            (player ? "你身后" : "它后方") +
            "。" +
            where +
            (askView ? "，后方按谁的视角算？" : "？"),
      };
    },
  };
}

const connector = new RegExp(
  "^(?:(?:great|perfect|nice|ok|okay|now|then|and)[ ,.!]+)*(?:connect|join|link) (?:the )?" +
    colourName +
    " (?:and|to) (?:the )?" +
    colourName +
    " (?:towers|walls|pillars|columns|rows|stacks|blocks) (?:with|using) (?:a|one|an) " +
    colourName +
    " (?:block|blcok)[.!]*$",
  "u",
);
const relativeSide = new RegExp(
  "^(?:to )?(?:the )?(left|right) of (?:the )?(highest|lowest|top|bottom) " +
    colourName +
    "(?: block)?([?]?)$",
  "u",
);

// Only the instrument of the link supplies the subject. The colour in
// "right of ..." labels the landmark, even when both colours coincide.
export function connectionSide(message: string, history: readonly string[], en: boolean) {
  const clean = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/\s+/gu, " ")
      .replace(/\bgrey\b/gu, "gray");
  const words = history.slice(-6).map(clean);
  const current = clean(message);
  const ack = /^(?:ok(?:ay)?|kk|got it|yes|yep)[.!]*$/u.test(current);
  const side = relativeSide.exec(ack ? (words.pop() ?? "") : current);
  if (!side || (ack && side[4])) return;
  const [, direction, rank, landmark, question] = side;
  while (words.length) {
    const prior = words.pop()!;
    if (/^(?:sorry|my b(?:ad)?|oops|no worries|no problem)[.!]*$/u.test(prior)) continue;
    const previous = relativeSide.exec(prior);
    if (previous && previous[2] === rank && previous[3] === landmark) continue;
    const link = connector.exec(prior);
    if (!link || (landmark !== link[1] && landmark !== link[2])) return;
    const subject = link[3]!;
    const height = rank === "highest" || rank === "top" ? "最高" : "最低";
    const object = en ? "the " + subject + " connecting block" : colours[subject] + "色连接块";
    const location = en
      ? "to the " + direction + " of the " + rank + " " + landmark + " block"
      : "在" +
        height +
        "的" +
        colours[landmark!] +
        "色方块" +
        (direction === "left" ? "左侧" : "右侧");
    const body = object + (en ? " goes " : "") + location;
    const planPrefixes = en ? ["In the plan, "] : ["方案里，", "设计里，"];
    const prefixes = question
      ? en
        ? ["Do you mean ", "Did you mean "]
        : ["你是说", "你指的是", "您的意思是"]
      : ack
        ? en
          ? ["Got it, "]
          : ["好的，"]
        : planPrefixes;
    const end = question ? (en ? "?" : "吗？") : en ? "." : "。";
    const render = (prefix: string) => prefix + body + end;
    return {
      question: !!question,
      lines: prefixes.map(render),
      acknowledgedPlans: ack ? planPrefixes.map(render) : undefined,
    };
  }
}

// Account for the entire utterance. A number found somewhere in a layout,
// correction or question is insufficient evidence of a remaining count.
// No previous turn can supply a direction or a missing colour here.
export function remainingBlocks(message: string) {
  const line = message.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
  const english =
    /^(?:(?:ok(?:ay)?|great|good|nice|thanks|so|and|now|got it)[,! .]+){0,4}(there (?:are|is) |(?:we|i) have )?(only |just )?([a-z]+|[1-9]\d?) (?:([a-z]+(?: [a-z]+)?) )?blocks? (left over|left|remain|remains|remaining)[.!]*$/u.exec(
      line,
    );
  const chinese =
    /^(?:(?:嗯|好(?:的|了)?|太好了|明白了?|现在|目前|那就)[,.!。 ]*){0,3}(?:只|就|还|还只)?剩(?:下|余)?(?:了|有)? *([1-9]\d?|[一二两三四五六七八九十]) *(?:个|块)? *(?:([\p{Script=Han}]{1,2}?)色?)?方块了?[。.!]*$/u.exec(
      line,
    );
  if (!english && !chinese) return;
  const amount = english?.[3] ?? chinese![1]!;
  const count =
    Number(amount) ||
    (english
      ? units.indexOf(amount)
      : "零一二三四五六七八九十".indexOf(amount.replace("两", "二")));
  if (count < 1 || count > 64) return;
  const name = english?.[4]?.replace(/\bgrey$/u, "gray") ?? chinese?.[2];
  const colour = name && colorWords.find(([en, zh]) => name === (english ? en : zh));
  if (name && !colour) return;
  const en = count + (colour ? " " + colour[0] : "") + (count === 1 ? " block" : " blocks");
  const zh = count + " 个" + (colour ? colour[1] + "色" : "") + "方块";
  // A bare distance may answer an offset question. Don't supply a verb.
  const ambiguous = !!english && !english[1] && !english[2] && !colour && english[5] === "left";
  return {
    count,
    en,
    zh,
    ambiguous,
    possession: english?.[1]?.endsWith("have "),
    language: english ? "en" : "zh",
  };
}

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
  for (const [en, zh] of recognitionOrder) {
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

// A fronted support and a single new block can be checked separately.
// The qualifier comes from layoutReference, never from a failed draft.
function supportCheck(source: string, landmark: string, side: string, base: string) {
  if (side !== "leftmost" && side !== "rightmost") return;
  const line = source.toLowerCase().trim();
  const prefix = "on top of the " + landmark + " block,";
  if (!line.startsWith(prefix)) return;
  const tail = line.slice(prefix.length).trim().replace(/[.!]$/u, "");
  // Resolve the noun substitute only inside this question. Keep the
  // original owner text for all citations and for the action router.
  const clause = tail
    .replace(/ one$/u, " block")
    .replace(/\ban (?=orange\b)/u, "a ")
    .replace(/\bgrey\b/u, "gray");
  const item = singleDesignBlock(clause);
  if (!item || item.relation || item.colour.en === base) return;
  const edge = side === "leftmost" ? "最左侧的" : "最右侧的";
  return (en: boolean) =>
    en
      ? "In the design, does one " +
        item.colour.en +
        " block go on top of the " +
        landmark +
        " block?"
      : "方案里，一块" + item.colour.zh + "方块放在" + edge + colours[base] + "色方块上方吗？";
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
      supportCheck: supportCheck(message, named[0], modifier, name),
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
    supportCheck: undefined,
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
function rankEvidence(message: string) {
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
function groupingAdvice(message: string, history: readonly string[], ack: boolean) {
  const previous = history.at(-1) ?? "";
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
  // A colour transition after a layout states just the palette. Use the
  // adjacent owner turns only. A short acknowledgement cannot authorize
  // quantities or positions invented by the preceding assistant response.
  const context = ack ? history.at(-2) : previous;
  const transition =
    context &&
    /\b(?:blocks?|corners?|platforms?|towers?|stairs?|rows?|columns?|squares?|patterns?|shapes?)\b/iu.test(
      context,
    ) &&
    !/[?？]|\b(?:inventory|need|collect|mine|don't|not|if|unless)\b/iu.test(context)
      ? /^(?:(?:great|good|nice|ok(?:ay)?|perfect)[,!. ]+)?(?:now|next) (?:use )?((?:light )?[a-z]+)(?: blocks?)?[.! ]*$/iu
          .exec((ack ? previous : message).trim())?.[1]
          ?.toLowerCase()
          .replace("grey", "gray")
      : undefined;
  const key = transition ?? focus?.[1]?.toLowerCase();
  const colour =
    key && Object.hasOwn(colours, key) ? { en: key, zh: colours[key] + "色" } : undefined;
  if (!method && !continueAdvice && !colour) return;
  return {
    transition: !!transition,
    note: colour
      ? "切换讨论的颜色为" + colour.zh + "。没有指定新落点，不能推测填哪一格，也没有施工凭据。"
      : "玩家征求讲解图案的方法。直接回应按颜色分组的建议，说明如何从一组过渡到下一组，不复述先前某行某列，不声称动工。",
    conflicts(line: string) {
      if (transition && colour) {
        if (
          ack &&
          /^(?:嗯|明白了?|好的?|收到|了解|ok(?:ay)?|got it)[。.!！ ]*$/iu.test(line.trim())
        )
          return false;
        const details = attributesIn(line);
        if (
          !details.has(colour.en) ||
          details.size !== 1 ||
          /[\d零二两三四五六七八九十]|一\s*[个块枚格层排列]|顶部|底部|上方|下方|左侧|右侧|两侧|中间|四角|(?:不|没有|别)(?:是|选|要|用|放)|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|each|both|left|right|top|bottom|middle|above|below|under|not|no|without)\b/iu.test(
            line,
          )
        )
          return true;
        if (
          /(?:放在|放置在|放到)哪(?:里|儿|一格|个位置)[?？]$/u.test(line.trim()) &&
          !/[，,；;。]/u.test(line)
        )
          return false;
      }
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

// The immediately preceding owner fragment may supply both endpoints.
// Do not infer an endpoint from an older sketch or from our own question.
function diagonalCorners(fragment: string | undefined) {
  const endpoints =
    /^(?:(?:now|then|please)[, ]+)*from (?:the )?(upper|lower|top|bottom)[ -](left|right)(?: corner)? to (?:the )?(upper|lower|top|bottom)[ -](left|right)(?: corner)?(,? as you face(?: it)?)?[.!]*$/iu.exec(
      fragment?.trim() ?? "",
    );
  if (!endpoints) return;
  function corner(vertical: string, horizontal: string) {
    const top = /^(?:top|upper)$/iu.test(vertical);
    const left = /^left$/iu.test(horizontal);
    return {
      zh: (left ? "左" : "右") + (top ? "上" : "下"),
      en: (top ? "top" : "bottom") + (left ? " left" : " right"),
    };
  }
  const start = corner(endpoints[1]!, endpoints[2]!);
  const end = corner(endpoints[3]!, endpoints[4]!);
  if (start.zh[0] === end.zh[0] || start.zh[1] === end.zh[1]) return;
  const view = !!endpoints[5];
  return {
    start,
    end,
    view,
    conflicts(reply: string) {
      const found = Array.from(
        reply.matchAll(/([左右])(?:侧)?([上下])|\b(top|bottom|upper|lower)[ -](left|right)\b/giu),
        (m) => (m[1] ? m[1] + m[2] : corner(m[3]!, m[4]!).zh),
      );
      if (found.length !== 2 || found[0] !== start.zh || found[1] !== end.zh) return true;
      if (!view) return false;
      // Require a positive frame of reference, not simply the pronoun "I".
      return (
        !/^(?:(?:按|从|依照|以)我(?:面对图形时?)?的?(?:角度|视角|朝向)|我面对图形时|as i face\b|from my (?:viewpoint|perspective|point of view)\b)/iu.test(
          reply.trim(),
        ) ||
        /[?？你您]|主人|还是|或者|不|没|忽略|无视|取消|略过|跳过|反向|移动|走到|拆|移除|放弃|忘掉|无需|改为|删掉|\b(?:you|your|yours|or|ignore|skip|without|never|not|move|walk|remove)\b/iu.test(
          reply,
        ) ||
        !/(?:从|由)[左右](?:侧)?[上下]角?(?:斜)?(?:到|至|向)[左右]|\bfrom (?:the )?(?:top|bottom|upper|lower)[ -](?:left|right)(?: corner)? to (?:the )?(?:top|bottom|upper|lower)\b/iu.test(
          reply,
        )
      );
    },
  };
}

function diagonalSpan(message: string, previous: string | undefined) {
  const current = diagonalCorners(message);
  if (current?.view) {
    const { start, end } = current;
    return {
      note:
        "本句按白百合面对图形的视角，从" +
        start.en +
        "到" +
        end.en +
        "。只确认视角和有序方向，不反问视角，不补构件或动作。",
      summary(en: boolean) {
        return en
          ? "As I face the design, the direction is from the " +
              start.en +
              " to the " +
              end.en +
              "."
          : "按我面对图形的视角，方向是从" + start.zh + "角到" + end.zh + "角。";
      },
      conflicts(reply: string) {
        return (
          current.conflicts(reply) ||
          !sameDesignColours(message, reply) ||
          /线|方块|摆放|放置|搭建|\b(?:line|blocks?|place|build)\b/iu.test(reply)
        );
      },
    };
  }
  if (current) return;
  const prior = diagonalCorners(previous);
  if (!prior) return;
  const { start, end, view } = prior;
  const component =
    /^(?:(?:now|then|please)[, ]+)*(?:make|draw|build|add) (?:a|one) (?:diagonal ([a-z]+(?: [a-z]+)?)|([a-z]+(?: [a-z]+)?) diagonal) line[.!]*$/iu.exec(
      message.trim(),
    );
  const color = (component?.[1] ?? component?.[2])?.toLowerCase().replace("grey", "gray");
  if (!color || !Object.hasOwn(colours, color)) return;
  return {
    note:
      "上一句指定了斜线两端。按原顺序从" +
      start.en +
      "到" +
      end.en +
      "。" +
      (view ? "按白百合面对图形的视角。" : "不补人物视角。"),
    summary(en: boolean) {
      return en
        ? (view ? "As I face the design, " : "In the design, ") +
            "the " +
            color +
            " line runs diagonally from the " +
            start.en +
            " corner to the " +
            end.en +
            " corner."
        : (view ? "按我面对图形的视角，" : "按方案，") +
            colours[color] +
            "色线条从" +
            start.zh +
            "角斜向" +
            end.zh +
            "角。";
    },
    conflicts(reply: string) {
      return (
        prior.conflicts(reply) ||
        !sameDesignColours(message, reply) ||
        !/线|\bline\b/iu.test(reply) ||
        /不是|并非|反过来|\b(?:not|instead|reversed)\b/iu.test(reply)
      );
    },
  };
}

// Only adjacent owner turns can carry this relation. Neither assistant
// guesses nor an older structure establish the current endpoints.
function blockConnection(source: string) {
  const relation =
    /^(?:(?:now|then|please) ){0,2}(?:connect|link|join) (?:the )?(?:(far|near|outer|inner) )?([a-z]+(?: [a-z]+)?) blocks (?:with|using) a (line|row|platform) of ([a-z]+(?: [a-z]+)?) blocks( on top)?[.! ]*$/u.exec(
      source.toLowerCase().replaceAll("grey", "gray"),
    );
  if (!relation) return;
  const [, position, target, shape, material, top] = relation;
  if ((shape === "platform") !== !!top) return;
  if (!target || !material || !Object.hasOwn(colours, target) || !Object.hasOwn(colours, material))
    return;
  const location: Record<string, string> = {
    far: "远处",
    near: "近处",
    inner: "内侧",
    outer: "外侧",
  };
  const end = (position ? position + " " : "") + target + " blocks";
  const endZh = (position ? location[position] + "的" : "") + colours[target] + "色方块";
  return { source, end, endZh, shape, material };
}

// Only a complete affirmative design statement establishes this relation.
// No quoted, optional or imperative clause can supply it from history.
function interlockingRings(message: string) {
  const [size] = dimensions(message);
  if (
    !size ||
    !/^(?:(?:these|those|they) (?:will be|are) |(?:the|these|those) )?[1-9]\d{0,2}\s*[x×]\s*[1-9]\d{0,2} rings (?:(?:that|which) )?(?:(?:must|will) )?interlock(?: with (?:each other|one another))?[.!]?$/iu.test(
      message.trim(),
    )
  )
    return;
  return {
    note: "每个环的尺寸是 " + size + "。interlock 表示环环相扣，这是确定的设计要求。",
    summary: (en: boolean) =>
      en
        ? "In the design, the " + size + " rings interlock."
        : "方案里，每个环都是 " + size + "，环环相扣。",
    conflicts(line: string) {
      const sizes = dimensions(line);
      if (sizes.length !== 1 || sizes[0] !== size) return true;
      // Match the complete assertion so that negation or a second clause
      // cannot slip through on the strength of a single positive keyword.
      const detail = line
        .trim()
        .replace(/^(?:方案里|设计中|设计里|按方案)[，, ]+|^in the (?:design|plan),? +/iu, "")
        .replace(/[。.!！]$/u, "")
        .replace(/\b\d{1,3}\s*[x×]\s*\d{1,3}\b/iu, "#");
      if (
        /^(?:(?:the |these |those )?# rings|each ring is #,? and (?:the rings|they)) (?:(?:will|must) )?interlock(?: with (?:one another|each other))?$/iu.test(
          detail,
        )
      )
        return false;
      const zh = detail.replace(/\s+/gu, "");
      const subject =
        /^(?:(?:这些|每个|各个)?(?:圆环|环)(?:都)?(?:是|为|尺寸为|大小为)#的?[，,]|(?:这些|每个)?#的?(?:圆环|环)[，,]?)/u.exec(
          zh,
        );
      return (
        !subject ||
        !/^(?:环与环(?:之间)?)?(?:要|必须|应)?(?:环环相扣|(?:彼此|相互|互相)?(?:相扣|扣住|扣在一起|扣合|互扣))$/u.test(
          zh.slice(subject[0].length),
        )
      );
    },
  };
}

// In "join X using Y", Y spans the endpoints. A colour check alone also
// accepts a different design in which X and Y are the two endpoints.
function initialConnection(message: string) {
  const relation = blockConnection(message.trim());
  if (!relation) return;
  if (relation.shape !== "platform") {
    const { end, endZh, shape, material } = relation;
    const blocks = colours[material] + "色方块";
    // Match the whole proposal. Quoted fragments or extra claims about
    // approval and placement cannot establish the intended connection.
    const line = new RegExp(
      "^(?:(?:明白|好的|按设计|按方案|方案里|设计中)[，, ]*)?用(?:一排|一行|一条)" +
        blocks +
        "(?:来)?(?:连接|连起)" +
        endZh +
        "(?:起来)?[。！!.]?$",
      "u",
    );
    return {
      singleLine: true,
      note:
        "保留端点的相对位置和颜色，说明用什么颜色的方块排成一线连接。不要推测两侧或块数。" +
        JSON.stringify({ endpoints: end, connector: shape, material }),
      summary: (en: boolean) =>
        en
          ? "The plan is to connect the " +
            end +
            " with a " +
            shape +
            " of " +
            material +
            " blocks."
          : "方案里，用一排" + blocks + "连接" + endZh + "。",
      conflicts(reply: string) {
        const text = reply.trim();
        if (line.test(text)) return false;
        const candidate = blockConnection(text.replace(/^the plan is to /iu, ""));
        return (
          !candidate ||
          candidate.shape !== shape ||
          candidate.end !== end ||
          candidate.material !== material
        );
      },
    };
  }
  const { end, endZh, material } = relation;
  const deck = colours[material] + "色方块";
  const zh = new RegExp(
    "(?:用|通过)(?:顶部|上方|顶上)的?" +
      colours[material] +
      "色(?:方块)?平台(?:来)?(?:连接|连起)" +
      endZh +
      "(?:起来)?(?:吗|对吗)?[。？?! ]*$",
    "u",
  );
  return {
    note:
      "区分连接的端点和用来跨接的构件，保留构件的位置。" +
      JSON.stringify({ endpoints: end, connector: "platform", material, position: "on top" }),
    summary: (en: boolean) =>
      en
        ? "The plan is to connect the " +
          end +
          " with a platform of " +
          material +
          " blocks on top."
        : "方案里，用顶部的" + deck + "平台连接" + endZh + "。",
    conflicts(reply: string) {
      if (!sameDesignColours(message, reply) || /不|别|\b(?:not|never)\b/iu.test(reply))
        return true;
      if (zh.test(reply)) return false;
      const candidate = blockConnection(reply.trim().replace(/^the plan is to /iu, ""));
      return (
        candidate?.shape !== "platform" || candidate.end !== end || candidate.material !== material
      );
    },
  };
}

const checkDirection = /^(?:like (?:this|that)|(?:this|that) (?:way|direction))\s*[?？]$/iu;
const sideScope =
  /^(?:(?:yes|yeah|right|correct|exactly|ok(?:ay)?)[,!. ]+)?(?:on )?(both sides|each side|every side)[.! ]*$/iu;
const additionalGroup =
  /^(?:do|should|can|shall) (?:i|we) (?:also (?:join|link|connect) (?:these|those)|(?:join|link|connect) (?:these|those) (?:too|as well|also))\s*[?？]$/iu;
const excludeGroup =
  /^(?:no[,!. ]+)?(?:do not|don['’]t|never) (?:join|link|connect) (?:these|those)[.! ]*$/iu;

function repeatedConnection(message: string, history: readonly string[]) {
  const current = message.trim();
  const scope = sideScope.exec(current);
  const direction = checkDirection.test(current);
  const extra = additionalGroup.test(current);
  const excluded = excludeGroup.test(current);
  if (!scope && !direction && !extra && !excluded) return;
  const prior = history.map((s) => s.trim());
  if (excluded && !additionalGroup.test(prior.pop() ?? "")) return;
  if ((extra || excluded) && sideScope.test(prior.at(-1) ?? "")) prior.pop();
  if (!direction && checkDirection.test(prior.at(-1) ?? "")) prior.pop();
  const relation = blockConnection(prior.at(-1) ?? "");
  if (!relation || relation.shape === "platform") return;
  const { source, end, endZh, shape, material } = relation;
  if (extra || excluded)
    return {
      note:
        "追加的一组没有指定颜色或位置，不能绑定到原来的端点。" +
        (excluded ? "否定只适用于追加组，不改变原方案。" : "只询问追加组的识别信息。"),
      summary: (en: boolean) =>
        excluded
          ? en
            ? "The additional blocks stay separate in the plan."
            : "方案里，另外这组方块不连接。"
          : en
            ? "Which other blocks do you mean?"
            : "另外这组指的是哪些方块？",
      conflicts(reply: string) {
        if (!sameDesignColours("", reply)) return true;
        return excluded
          ? /[?？]/u.test(reply) ||
              !/另|额外|这组|这些|那组|那些|\b(?:additional|extra|other|these|those)\b/iu.test(
                reply,
              ) ||
              !/不连|不相连|分开|不接|separate|unconnected|not (?:be )?(?:link|connect|join)|don't (?:link|connect|join)/iu.test(
                reply,
              )
          : !/[?？]/u.test(reply) || !/哪|什么|何处|which|what|where/iu.test(reply);
      },
    };
  const note = "连接关系 " + JSON.stringify({ end, shape, material });
  if (direction)
    return {
      note: note + "。方向没有现场证据。只就当前端点询问方向或参照物，不沿用其他结构。",
      summary: (en: boolean) =>
        en
          ? "Which direction should the " +
            shape +
            " of " +
            material +
            " blocks run between the " +
            end +
            "?"
          : "连接" + endZh + "的这排" + colours[material] + "色方块要朝哪个方向延伸？",
      conflicts(reply: string) {
        const text = reply.toLowerCase().replaceAll("grey", "gray");
        return (
          !/[?？]/u.test(text) ||
          !/方向|朝哪|往哪|哪边|哪侧|参照|地标|\b(?:direction|way|towards?|landmark|where)\b/iu.test(
            text,
          ) ||
          !sameDesignColours(source, text) ||
          !(
            (text.includes(endZh) && text.includes("排" + colours[material] + "色")) ||
            (text.includes(end) && text.includes(shape + " of " + material + " blocks"))
          )
        );
      },
    };
  if (!scope) return;
  const sides = scope[1]!.toLowerCase();
  const zh =
    "按设计，" +
    (sides === "both sides" ? "两侧" : "每一侧") +
    "都用一排" +
    colours[material] +
    "色方块连接" +
    endZh +
    "。";
  const en =
    "The plan for " +
    sides +
    " is to connect the " +
    end +
    " with a " +
    shape +
    " of " +
    material +
    " blocks.";
  // The line repeats as a unit. Consume the entire assertion so the
  // quantifiers for the side and the row cannot license an extra length.
  const both = sides === "both sides";
  const scopeZh = both ? "两[侧边]" : "(?:每一?|各)[侧边]";
  const scopeEn = both ? "both sides" : "(?:each|every) side";
  const row = "一(?:排|行|条)" + colours[material] + "色方块";
  const line = new RegExp(
    "^(?:(?:明白|好的|按设计|按方案|方案里|设计中)[，, ]*)?(?:在)?" +
      scopeZh +
      "[，, ]*(?:都|各|分别)?(?:用" +
      row +
      "(?:来)?(?:连接|连起)" +
      endZh +
      "(?:起来)?|" +
      endZh +
      "(?:都)?用" +
      row +
      "(?:连接|相连|连起来))[。！!.]?$",
    "u",
  );
  const prefix = new RegExp(
    "^(?:the plan for " +
      scopeEn +
      " is to |(?:in the (?:design|plan),? )?(?:on )?" +
      scopeEn +
      ",? )",
    "u",
  );
  const suffix = new RegExp(" on " + scopeEn + "[.!]?$", "u");
  return {
    scoped: true,
    note:
      note + "。本轮范围适用于完整的连接线。保留端点、线材和相对位置，不补充块数、长度或延伸方向。",
    summary: (english: boolean) => (english ? en : zh),
    conflicts(reply: string) {
      const text = reply.trim().toLowerCase();
      if (line.test(text)) return false;
      const detail = prefix.test(text)
        ? text.replace(prefix, "")
        : suffix.test(text)
          ? text.replace(suffix, "").replace(/^the plan is to /u, "")
          : undefined;
      const candidate = detail && blockConnection(detail);
      return (
        !candidate ||
        candidate.shape !== shape ||
        candidate.end !== end ||
        candidate.material !== material
      );
    },
  };
}

// The owner's words and our own candidate interpretations are different
// evidence. In particular a chain of clarification questions must not
// become the model's only examples of how to respond.
// Validate the unit of an elliptical count in a design discussion. Only
// bind an increment to one explicit component in the same owner sentence.
// This is speech evidence and cannot approve or create a build action.
function componentIncrement(message: string, history: readonly string[]) {
  const line = message.trim().toLowerCase();
  if (/[?？]|\b(?:if|or|never|not|don't|walk|move|run|recipe|tutorial|instructions)\b/u.test(line))
    return;
  const phrase =
    /\b(?:first|second|third|fourth|fifth|last|next|\d+(?:st|nd|rd|th)) (step|row|layer|column|pillar)[.,! ]+(?:we |i )?(?:need|want|add|plan|require) (\d{1,2}|[a-z]+) more[!. ]*$/u.exec(
      line,
    );
  if (!phrase) return;
  const noun = phrase[1]!;
  if (
    noun === "step" &&
    ![...history.slice(-2), line].some((s) =>
      /\b(?:staircases?|stairways?|stairs|steps)\b|楼梯|台阶/iu.test(s),
    )
  )
    return;
  const amount = Number(phrase[2]) || units.indexOf(phrase[2]!);
  if (amount < 1 || amount > 64) return;
  const types: Record<string, [string, string]> = {
    step: ["级台阶", "阶|级|层台阶"],
    row: ["排", "排|行"],
    column: ["列", "列|柱"],
    layer: ["层", "层"],
    pillar: ["根柱子", "(?:根|个)?(?:柱子|立柱)"],
  };
  const [unit, label] = types[noun]!;
  const digits =
    amount <= 10 ? "|" + "零一二三四五六七八九十"[amount] + (amount === 2 ? "|两" : "") : "";
  const english = units[amount] ? "|" + units[amount] : "";
  const binds = new RegExp(
    "(?:^|[^0-9零一二两三四五六七八九十百第])(?:" +
      amount +
      digits +
      ")\\s*(?:" +
      label +
      ")|\\b(?:" +
      amount +
      english +
      ") (?:more |additional )?" +
      noun +
      "s?\\b",
    "iu",
  );
  return {
    note:
      "最新一句 more 数的是新增的 " +
      amount +
      " " +
      unit +
      "，不要把序数当用量，也不要沿用早先方块的颜色、位置或数量。",
    conflicts: (reply: string) =>
      !binds.test(reply) ||
      !/再|增加|还需|还要|还差|追加|另|多|more|additional|add|another/iu.test(reply) ||
      /(?:两|[一二三四五六七八九十\d]+)\s*(?:个|块)?(?:[红橙黄绿青蓝紫黑白灰]色?)?方块|\bblocks?\b/iu.test(
        reply,
      ),
    summary: (en: boolean) =>
      en
        ? "The plan needs " + amount + " more " + noun + (amount === 1 ? "" : "s") + "."
        : "按这个方案，还要再加 " + amount + " " + unit + "。",
  };
}

// A distance from an edge has no sign. Restrict only existing design
// speech, and leave explicit inside/outside directions to the normal path.
function unsignedEdgePlacement(message: string) {
  const source =
    /^(?:please )?(\d{1,2}|[a-z]+) (?:blocks?|spaces?|tiles?) (?:away )?from (?:the |an )?edge,? (?:place|put|add) (?:a|one|1) ((?:light )?[a-z]+) block[.!]?$/u.exec(
      message.trim().toLowerCase(),
    );
  if (!source) return;
  const n = Number(source[1]) || units.indexOf(source[1]!);
  const piece = countedBlock("one", source[2]!);
  if (!piece || n < 1 || n > 64) return;
  const side =
    /边(?:缘|界)?(?:的|以)?[内外]|[内外](?:侧|面|部)|(?:向|往|朝|偏)[里内外]|\b(?:inside|outside|inwards?|outwards?|inner|outer|beyond)\b/iu;
  return {
    conflicts: (line: string) => side.test(line) && !leavesOpen(line, side),
    detail: (en: boolean) =>
      en
        ? {
            subject: piece.en,
            description:
              piece.en + " is " + n + (n === 1 ? " block" : " blocks") + " from the edge",
          }
        : { subject: piece.zh, description: piece.zh + "距边缘 " + n + " 格" },
  };
}

// A counted subject and a measured displacement are separate claims.
// Bind both to this turn only. The demonstrative is not evidence of a
// particular world position, even if a previous reply named one.
function measuredPlacement(message: string) {
  const text = message.trim().toLowerCase().replace(/\s+/gu, " ");
  const en =
    /^(?:please )?(?:place|put|add) (\w+ [a-z]+ blocks?) (\w+) (?:blocks?|spaces?|tiles?) (?:away (?:and )?)?(?:to (?:the )?)?(left|right) of (?:that (?:one|block)|this (?:one|block)|it)[.!]?$/u.exec(
      text,
    );
  const zh =
    /^(?:请)?(?:把|将)?([一二两三四五六七八九十\d]+)\s*(?:个|块)?\s*([\u4e00-\u9fff]{1,2}?)色?方块(?:放置|放|摆)在(?:那块|那个方块|它|这块|这个方块)的?([左右])(?:侧|边|方)?\s*([一二两三四五六七八九十\d]+)\s*格(?:处)?[。！!]?$/u.exec(
      text,
    );
  if (!en && !zh) return;
  const value = (s: string) => {
    if (/^[1-9]\d?$/u.test(s)) return Number(s);
    if (s === "两") return 2;
    return s.length === 1 ? "零一二三四五六七八九十".indexOf(s) : units.indexOf(s);
  };
  const block = en
    ? blockMention(en[1]!)
    : countedBlock(String(value(zh![1]!)), colorWords.find(([, c]) => c === zh![2])?.[0]);
  const n = value(en?.[2] ?? zh![4]!);
  if (!block || n < 1 || n > 64) return;
  const left = en ? en[3] === "left" : zh![3] === "左";
  const side = left ? "left" : "right";
  const dir = left ? "左" : "右";
  const distance = n + (n === 1 ? " block" : " blocks") + " to the " + side;
  const offset = dir + "侧 " + n + " 格";
  return {
    block,
    offset,
    distance,
    // A one-unit "away" can describe a displacement or an empty cell.
    // Keep both readings for speech only, without changing any coordinates.
    askGap: !!en && n === 1 && /\baway\b/u.test(text),
    side,
    dir,
    note:
      "本轮摆放的是" +
      block.zh +
      "，位置在所指那块的" +
      offset +
      "。正文与引文都要保留方向和格数。参照不清只问是哪块。",
    summary: (english: boolean) =>
      english
        ? "In the design, " +
          block.en +
          (block.en.endsWith("blocks") ? " go " : " goes ") +
          distance +
          " of which block?"
        : "按方案，" + block.zh + "放在哪一块的" + offset + "？",
    conflicts(reply: string) {
      if (
        /不|没|改为|间隔|隔开|空出|上方|下方|上面|下面|前方|后方|\b(?:not|never|instead|gap|above|below|under|behind|front)\b/iu.test(
          reply,
        )
      )
        return true;
      // Require one contiguous axis and measurement. A quantity elsewhere
      // in the sentence cannot stand in for the missing displacement.
      const axes = reply.match(/[左右]|\b(?:left|right)\b/giu);
      if (axes?.length !== 1) return true;
      const cn =
        /(?:那块|这块|那一块|这一块|哪一块|哪块|哪一个方块|那个方块|这个方块|它|其)的?([左右])(?:侧|边|方)?\s*([一二两三四五六七八九十\d]+)\s*(?:格|个?方块)/u.exec(
          reply,
        );
      if (cn) {
        const head = reply.slice(0, cn.index).trim();
        return (
          !/^(?:(?:按(?:这个)?方案|方案里|设计里)[，,]\s*)?[一二两三四五六七八九十\d]+\s*[个块]?\s*[\p{Script=Han}]{1,2}?色?方块(?:放置|摆放|放|摆|位)?在$/u.test(
            head,
          ) ||
          !block.preserved(head) ||
          cn[1] !== dir ||
          value(cn[2]!) !== n ||
          !/^(?:处|的位置)?[。！!?？. ]*$/u.test(reply.slice(cn.index + cn[0].length))
        );
      }
      const eng =
        /\b(\w+)\s+(?:blocks?|spaces?|tiles?)\s+(?:away (?:and )?)?(?:to (?:the )?)?(left|right) of (?:that (?:one|block)|this (?:one|block)|which block|it)\b/u.exec(
          reply.toLowerCase(),
        );
      return (
        !eng ||
        !/^(?:in the design,\s*)?\w+ [a-z]+ blocks? (?:go|goes|sit|sits|are|is)$/iu.test(
          reply.slice(0, eng.index).trim(),
        ) ||
        !/^[.!? ]*$/u.test(reply.slice(eng.index + eng[0].length)) ||
        !block.preserved(reply.slice(0, eng.index)) ||
        eng[2] !== side ||
        value(eng[1]!) !== n
      );
    },
  };
}

// These words describe the design only. They are never a block target.
function ordinalPlacement(message: string) {
  const first = message.toLowerCase().trim();
  const anchor =
    /^(?:please )?(?:place|put|add) (?:one|1) ([a-z]+) block (under|below|above|behind) the (first|last) ([a-z]+) (step|block)\.?$/u.exec(
      first,
    );
  if (!anchor) return;
  const [, colour, relation, ordinal, landmark, part] = anchor;
  if (
    landmark === colour ||
    !landmark ||
    !Object.hasOwn(colours, landmark) ||
    !colour ||
    !Object.hasOwn(colours, colour)
  )
    return;
  const position = relation === "above" ? "上方" : relation === "behind" ? "后方" : "下方";
  const location =
    (ordinal === "last" ? "最后" : "第") +
    (part === "step" ? "一级" : "一块") +
    colours[landmark] +
    "色" +
    (part === "step" ? "台阶" : "方块") +
    position;
  const name = colours[colour] + "色方块";
  const label = [relation, "the", ordinal, landmark, part].join(" ");
  return { colour, name, location, label };
}

// An end-relative landmark and a counted stack are both explicit here.
// The supporting surface, compass direction and actual placement are not.
function ordinalSideStack(prior: string) {
  const parsed =
    /^(?:now |then |please )?from the ([a-z]+) ([a-z]+) block from the end,? (?:off )?to the side,? (?:build|make|place|put) a stack of (\w+ [a-z]+ blocks?)[.!]?$/u.exec(
      prior.trim().toLowerCase(),
    );
  if (!parsed) return;
  const order = parsed[1]!,
    colour = parsed[2]!;
  const index = ordinals.indexOf(order);
  const blocks = blockMention(parsed[3]!);
  if (!blocks || index <= 0 || !Object.hasOwn(colours, colour)) return;
  const landmark = "第" + "零一二三四五六七八九十"[index] + "块" + colours[colour] + "色方块";
  const english = order + " " + colour + " block from the end";
  // Match a complete relation. A second clause about an empty side must
  // never qualify a stack above the landmark. Keep rank and quantity distinct.
  const enSide = "beside the " + english;
  const zhSide = "从末端数到" + landmark + "，在它侧边";
  const enStack = "a stack of " + blocks.en;
  const enPlan = enStack + " goes " + enSide;
  const zhPlan = zhSide + "把 " + blocks.zh + " 叠成一摞";
  // The plan locates the stack, but it cannot verify the block being pointed at.
  const enQuestion =
    "I can't tell which block you're pointing at. Do you mean " + enStack + " " + enSide;
  const enPoint = enQuestion.toLowerCase();
  const zhPoint = "我无法确认你指的是哪一格。你是指" + zhSide + "叠 " + blocks.zh + "吗";
  const compact = (s: string) => s.replace(/[ \t]/gu, "");
  return {
    blocks,
    landmark,
    english,
    detail(en: boolean) {
      return en
        ? { subject: blocks.en, description: enPlan }
        : { subject: blocks.zh, description: zhPlan };
    },
    question(en: boolean) {
      return en ? enQuestion + "?" : zhPoint + "？";
    },
    conflicts(text: string, point?: string) {
      const line = text.trim().toLowerCase();
      if (point) {
        if (!/[?？]$/u.test(line)) return true;
        const body = line.slice(0, -1).trim();
        return (
          compact(body) !== compact(zhPoint) &&
          body !== enPoint &&
          body !== enPoint + " right " + point &&
          body !== "right " + point + ", " + enPoint
        );
      }
      const plan = line
        .replace(/^(?:方案里|设计中|设计里|按方案)[，, ]+|^in the design[，, ]+/u, "")
        .replace(/[。.]$/u, "");
      return (
        plan !== enPlan &&
        compact(plan) !== compact(zhPlan) &&
        compact(plan) !== compact(zhSide + "堆叠" + blocks.zh)
      );
    },
  };
}

// A spatial correction can qualify a previously counted stack. Scope a
// possible spelling repair to the surface word in this clarification only.
// Neither the quote nor the owner's instruction is rewritten.
function stackFooting(line: string, history: readonly string[], answered?: string) {
  const surface = /^(?:off )?to the side,? start(?:s|ing)? on (?:the )?([a-z]+)[.!]?$/iu
    .exec(line.trim())?.[1]
    ?.toLowerCase();
  if (!surface || surface.length !== 6) return;
  const ground = "ground";
  if (
    surface !== ground &&
    !Array.from(surface).some(
      (c, i) =>
        i > 0 && surface.slice(0, i - 1) + c + surface[i - 1] + surface.slice(i + 1) === ground,
    )
  )
    return;
  const prior = /^(?:right )?(?:here|there)\s*\?$/iu.test(history.at(-1)?.trim() ?? "")
    ? history.at(-2)
    : history.at(-1);
  if (!prior) return;
  const stack = ordinalSideStack(prior);
  if (!stack) return;
  const { blocks, landmark, english } = stack;
  const enDetail = "stack of " + blocks.en;
  const zhDetail = "从端头数到" + landmark + "，在它侧边从地面开始往上叠 " + blocks.zh;
  const askEn = "Should the " + enDetail + " start on the ground beside the " + english + "?";
  const askZh = zhDetail + "，对吗？";
  // A model may frame the same design as a meaning question. Compare its
  // entire proposition with owner evidence, including the count as one token.
  const meaning = /^(?:您|你)?是指(.+)吗[?？]$/u.exec(answered?.trim() ?? "")?.[1];
  const detail = meaning
    ?.replace(/^从末端数到/u, "从端头数到")
    .replace(/从地面开始叠/u, "从地面开始往上叠")
    .replace(/叠[ \t]*(\d+)[ \t]*个/u, "叠 $1 个");
  // A clarification can put the ground condition after the stack. Match
  // the entire proposal so an unrelated clause cannot confirm a new design.
  const groundLast = "从端头数到" + landmark + "，在它侧边叠 " + blocks.zh + "，且这叠是从地面开始";
  const settled =
    answered === askZh || answered === askEn || detail === zhDetail || detail === groundLast;
  return {
    stack,
    note:
      "从端头数" +
      landmark +
      "是参照，侧边一叠共" +
      blocks.zh +
      (settled
        ? "。玩家已确认从地面开始。只陈述设计，不复问，不表示已施工或获准行动。"
        : "。请确认这叠是否从地面开始，不猜哪一端或左右。"),
    question: (en: boolean) =>
      settled
        ? en
          ? "In the design, the " + enDetail + " starts on the ground beside the " + english + "."
          : "按方案，" + zhDetail + "。"
        : en
          ? askEn
          : askZh,
    conflicts: (reply: string) =>
      !blocks.preserved(reply) ||
      /[?？]/u.test(reply) === settled ||
      !(
        (reply.includes(landmark) &&
          /端头|末端|从一端/u.test(reply) &&
          /地面|贴地/u.test(reply) &&
          /侧|旁/u.test(reply)) ||
        (reply.toLowerCase().includes(english) &&
          /\bground\b/iu.test(reply) &&
          /\b(?:beside|side|next to)\b/iu.test(reply))
      ) ||
      /左|右|哪一块|已放|已经|悬空|不在|\b(?:left|right|already|floating|not)\b/iu.test(reply),
  };
}

// A design clarification may name the neighbouring block, never select it.
// Both singular nouns must be supplied by adjacent owner turns. In particular
// do not search past a correction or use the companion's last guess.
function adjacentBlockQuestion(
  message: string,
  prior: string | undefined,
  placement: ReturnType<typeof measuredPlacement>,
) {
  if (!prior) return;
  const normal = (line: string) => line.toLowerCase().trim().replace(/\s+/gu, " ");
  const before = normal(prior);
  const current = normal(message);
  const ref = ownerNounReference(current, [before]);
  if (ref?.role !== "anchor" || !sameDesignColours(current, ref.phrase)) return;
  const previous =
    ordinalPlacement(before)?.colour ??
    /^(?:(?:then|now|and|please) )?(?:place|put|add) (?:one|a|another) ([a-z]+) (?:block|one) (?:on top of|above|below|under|behind) (?:that|this|it)(?: one)?[.!]?$/u.exec(
      before,
    )?.[1] ??
    /^(?:on top of|above|under|below) the (?:left|right)-most [a-z]+ block, (?:place|put|add) (?:a|one) ([a-z]+) (?:one|block)[.!]?$/u.exec(
      before,
    )?.[1];
  if (!previous || !Object.hasOwn(colours, previous) || !ref.phrase.startsWith(previous + " "))
    return;
  const block = previous + " block";
  const name = colours[previous] + "色方块";
  let distance: string, offset: string;
  if (placement) {
    if (placement.block.en !== "1 " + block || !/\b(?:one|1) [a-z]+ block\b/u.test(current)) return;
    ({ distance, offset } = placement);
  } else {
    const after =
      /^(?:(?:then|and|ok|now|please) )?(?:place|put|add) (?:a|one|another) [a-z]+ (?:block|one) (?:to the )?(left|right) of (?:that|this|it)(?: one)?[.!]?$/u.exec(
        current,
      );
    const leading =
      /^(?:and )?(?:to the )?(left|right) of (?:that|this|it)(?: one)?, (?:place|put|add) (?:a|one|another) [a-z]+ (?:block|one)[.!]?$/u.exec(
        current,
      );
    const side = after?.[1] ?? leading?.[1];
    if (!side) return;
    distance = "to the " + side;
    offset = side === "left" ? "左侧" : "右侧";
  }
  if (placement) {
    const subject = placement.block;
    if (placement.askGap)
      return (en: boolean) =>
        en
          ? "When you say " +
            subject.en +
            " " +
            distance +
            " of the previous " +
            block +
            ", should they touch or have a one-block gap?"
          : "你说再放的 " +
            subject.zh +
            "在刚才那块" +
            name +
            "的" +
            offset +
            "，是紧挨着，还是中间空 1 格？";
    return (en: boolean) =>
      en
        ? "In the design, should " +
          subject.en +
          " go " +
          distance +
          " of the previous " +
          block +
          "?"
        : "按方案，再放的 " + subject.zh + "在刚才那块" + name + "的" + offset + "吗？";
  }
  return (en: boolean) =>
    en
      ? "In the design, does the new " +
        block +
        " go " +
        distance +
        " of the previous " +
        block +
        "?"
      : "按方案，新的" + name + "放在刚才那块" + name + "的" + offset + "吗？";
}

// When two identically coloured blocks are in focus, "it" is not a
// unique identifier. Use only adjacent, complete owner clauses. Never
// resolve a placement or infer a world coordinate from these labels.
export function floorAlternatives(
  message: string,
  owners: readonly string[],
  previousQuestion?: string,
) {
  const followUp = /^which (?:one|block)\s*\?$/iu.test(message.trim());
  if (
    followUp &&
    (!previousQuestion || !/贴地|地面|地板|\b(?:ground|floor)\b/iu.test(previousQuestion))
  )
    return;
  const constraint = followUp ? owners.at(-1) : message;
  if (
    !constraint ||
    !/^(?:it|that one|that block) (?:should be|must be|goes|needs to be) (?:directly )?on (?:the )?(?:floor|ground)[.!]?$/iu.test(
      constraint.trim(),
    )
  )
    return;
  const history = followUp ? owners.slice(0, -1) : owners;
  const first = history.at(-2)?.toLowerCase().trim();
  const next = history.at(-1);
  if (!first || !next) return;
  const relative = measuredPlacement(next);
  const anchor = ordinalPlacement(first);
  if (!relative || !anchor || !relative.block.en.startsWith("1 ")) return;
  const { colour, name, location, label } = anchor;
  const ref = ownerNounReference(next, [first]);
  if (
    ref?.role !== "anchor" ||
    ref.phrase !== colour + " block" ||
    relative.block.en !== "1 " + ref.phrase
  )
    return;
  // A bare "it" doesn't pick a member of the pair. Re-open the more
  // specific question only when the previous turn actually proposed it.
  const secondQuestion = (en: boolean) =>
    en
      ? "Should the second " +
        ref.phrase +
        " sit on the floor, to the " +
        relative.side +
        " of the one " +
        label +
        "?"
      : "你是说第二块" + name + "要贴地，放在" + location + "那块的" + relative.dir + "侧吗？";
  const proposed = followUp ? secondQuestion : adjacentBlockQuestion(next, first, relative);
  const focused =
    relative.askGap &&
    ((!followUp && /^that (?:one|block)\b/iu.test(constraint.trim())) ||
      (proposed && [proposed(false), proposed(true)].includes(previousQuestion ?? "")));
  return {
    followUp,
    question(en: boolean) {
      if (focused) return secondQuestion(en);
      return en
        ? "Which " +
            ref.phrase +
            " should sit on the floor, the one " +
            label +
            " or the one " +
            relative.distance +
            "?"
        : "要贴地的是" +
            location +
            "的" +
            name +
            "，还是刚才说的偏" +
            relative.offset.replace("侧", "") +
            "的那块？";
    },
    explain(en: boolean) {
      if (focused)
        return en
          ? "I meant the second " +
              ref.phrase +
              ", to the " +
              relative.side +
              " of the one " +
              label +
              ". I'm checking whether it should touch the floor and whether the blocks " +
              "should touch or have a one-block gap."
          : "我问的是第二块" +
              name +
              "，也就是按方案在" +
              location +
              "那块" +
              relative.dir +
              "侧的那块。想确认它是否贴地，以及两块是紧挨着还是中间空 1 格。";
      return en
        ? "The design mentions two " +
            ref.phrase +
            "s, one " +
            label +
            " and one " +
            relative.distance +
            ". I still need to confirm the reference for the offset and which block touches the floor."
        : "我指的是方案里的两块" +
            name +
            "。一块在" +
            location +
            "，另一块提到了" +
            relative.offset +
            "，参照还没确认。还没确定哪块贴地。";
    },
  };
}

const axisPair = /^(?:vertical or horizontal|horizontal or vertical)[?!. ]*$/iu;
const axisWords = /竖|纵向|横|水平|垂直|\b(?:vertical|horizontal)(?:ly)?\b/iu;
const stairTopic = /\b(?:stairs?|staircases?|stairways?|steps)\b|台阶|楼梯/iu;
const asksRise =
  /\b(?:which (?:way|direction)|what direction)\b.*\b(?:ascend\w*|ris(?:e|ing)\w*|go(?:es|ing)? up)\b|(?:台阶|楼梯).{0,5}(?:朝|向|往)哪.{0,6}(?:上|升)/iu;

// A shape comparison supplies no pitch. A new step can change the run
// independently of the previous flight's ascent. Keep these as speech only.
const sameFacing =
  /(?:方向|朝向|方位)[^。！？,，不没]{0,8}(?:相同|一致|一样|不变)|(?<!不)(?:相同|一样)的?(?:方向|朝向)|\bsame (?:way|direction|orientation)\b/iu;

// A heading and a step count are not measurements of the horizontal run.
// These checks only govern a reply reduced to a single spatial relation.
const stairSpacing =
  /[零一二两三四五六七八九十半\d]\s*(?:个)?(?:格|块|米)|等距|(?:偏移|间距|距离|跨度|高度差|步长|间隔).{0,12}(?:相同|一样|一致|不变|保持)|(?:相同|一样|一致|不变|保持|沿用).{0,12}(?:偏移|间距|距离|跨度|高度差|步长|间隔)|\b(?:(?:a|an|half|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s*[- ]?(?:blocks?|tiles?|spaces?|meters?|metres?)|(?:same|unchanged|equal|constant|identical) (?:spacing|distance|offset|pitch|gap|stride)|evenly spaced)\b/iu;

function stairRelation(message: string, history: readonly string[], explicitStepReference = false) {
  if (
    stairSpacing.test(message) ||
    /[?？]|\b(?:not|never|no|don't|instead|if|or|walk|take|move|remove|left|right|up|north|south|east|west|spacing|pitch|offset|distance|gap)\b/iu.test(
      message,
    )
  )
    return;
  const lateralRun =
    /(?:朝|向|往)(?:侧面|侧边|旁边|一侧)|\b(?:sideways|laterally|to (?:the |one )?side)\b/iu;
  const unsupported =
    /[?？左右]|向内|往内|内缩|缩进|退进|[一二两三四五六七八九十\d]\s*(?:格|块)|\b(?:left|right|inset|inwards?|set back|north|south|east|west|blocks?|tiles?|spaces?)\b/iu;
  if (
    /\blike (?:a )?(?:stairs|staircase|stairway)\b/iu.test(message) &&
    !/\b(?:one|two|three|four|five|back|down|diagonal|straight|curved|center|centre)\b|\d/iu.test(
      message,
    )
  ) {
    const sideways = lateralRun.test(message);
    return {
      shapeOnly: !sideways,
      note: sideways
        ? "楼梯轮廓向侧面延伸。不要补充间距或左右方向。"
        : "只说明轮廓像楼梯，未给出每一级的偏移量或方向。",
      summary: (en: boolean) =>
        sideways
          ? en
            ? "The staircase extends sideways."
            : "台阶排成楼梯状，向侧面延伸。"
          : en
            ? "The design has a staircase shape."
            : "方案里的台阶排成楼梯状。",
      conflicts: (s: string) =>
        unsupported.test(s) ||
        !/(?:台阶|楼梯|阶梯)|\b(?:stairs?|staircases?|stairway|steps)\b/iu.test(s) ||
        (lateralRun.test(s) && !sideways) ||
        /升高|下降|向后|往后|向前|往前|\b(?:rise|descend|forward|back)\b/iu.test(s),
    };
  }
  if (
    !/\b(?:another|one more|one additional) (?:stair|step)\b/iu.test(message) ||
    !(
      explicitStepReference ||
      history.some((s) => stairTopic.test(s) || asksRise.test(s)) ||
      stairTopic.test(message) ||
      /\b(?:last|previous) step\b/iu.test(message)
    )
  )
    return;
  const away = /\baway from (you|me)\b/iu.exec(message);
  if (away && /\bback(?:wards?)?\b/iu.test(message) && !/\bdown(?:wards?)?\b/iu.test(message)) {
    const fromBot = away[1]!.toLowerCase() === "you";
    const person = fromBot ? "我" : "你";
    return {
      note: "新一级向后延伸，远离" + person + "。不要沿用前段的方向或假定偏移距离相同。",
      summary: (en: boolean) =>
        en
          ? "The next step extends back, away from " + (fromBot ? "me." : "you.")
          : "方案里再加一级台阶，向后延伸，远离" + person + "。",
      conflicts: (s: string) =>
        unsupported.test(s) ||
        stairSpacing.test(s) ||
        sameFacing.test(s) ||
        /升高|上升|下降|向前|往前|靠近|不远离|\b(?:not|up|down|ris\w*|forward|towards?)\b/iu.test(
          s,
        ) ||
        !(fromBot ? /远离我|\baway from me\b/iu : /远离[你您]|\baway from you\b/iu).test(s) ||
        !/台阶|楼梯|\b(?:step|stair)\b/iu.test(s),
    };
  }
  if (
    /\bdown(?:wards?)? from (?:the )?(?:last|previous) (?:step|stair)\b/iu.test(message) &&
    (sameFacing.test(message) ||
      /\bkeeping (?:the|its) (?:orientation|heading)(?: unchanged)?[.! ]*$/iu.test(message)) &&
    !/\b(?:opposite|reversed?|different|turn|rotate|change|rotated|other|without|avoid)\b/iu.test(
      message,
    )
  )
    return {
      note: "新一级比上一级低，朝向与上一级一致。只复述相对关系，不断言实际放置。",
      summary: (en: boolean) =>
        en
          ? "The next step is lower than the previous step and faces the same way."
          : "方案里，新一级台阶比上一级低，朝向不变。",
      conflicts: (s: string) =>
        unsupported.test(s) ||
        stairSpacing.test(s) ||
        !sameFacing.test(s) ||
        !/(?:上|前|最后)一(?:级|阶|个?台阶|步)|\b(?:last|previous) (?:step|stair)\b/iu.test(s) ||
        !/低|往下|向下|下降|\b(?:lower|below|down)\b/iu.test(s) ||
        /升高|更高|向上|不同|相反|不低|(?:上|前|最后)一级比新|(?:last|previous) (?:step|stair) is (?:lower|below)|\b(?:higher|up|different|opposite|not)\b/iu.test(
          s,
        ),
    };
}

// A correction can name the previous step without repeating the whole flight.
// When a draft does repeat a spatial relation, check it against the owner's
// adjacent instruction with the same viewpoint and spacing rules as before.
export function stairReferenceConflicts(prior: string, reply: string) {
  if (stairSpacing.test(reply) || (sameFacing.test(reply) && !sameFacing.test(prior))) return true;
  const axes = [
    /左|\bleft(?:wards?)?\b/iu,
    /右|\bright(?:wards?)?\b/iu,
    /升高|上升|向上|往上|更高|\b(?:up|upwards?|rises?|ascending|higher|above)\b/iu,
    /下降|向下|往下|更低|\b(?:down|downwards?|descending|lower|below)\b/iu,
    /向前|往前|靠近|\b(?:forwards?|towards?)\b/iu,
    /向后|往后|远离|\b(?:back(?:wards?)?|away from (?:you|me))\b/iu,
    /向北|往北|朝北|\bnorth(?:wards?)?\b/iu,
    /向南|往南|朝南|\bsouth(?:wards?)?\b/iu,
    /向东|往东|朝东|\beast(?:wards?)?\b/iu,
    /向西|往西|朝西|\bwest(?:wards?)?\b/iu,
  ];
  const claims = axes.filter((axis) => axis.test(reply));
  if (claims.some((axis) => !axis.test(prior))) return true;
  if (!claims.length && !sameFacing.test(reply)) return false;
  // The current correction already identifies the component. The earlier
  // introduction of the staircase may have left the context window.
  return stairRelation(prior, [], true)?.conflicts(reply) ?? false;
}

// A reply about an orientation must keep the property being discussed.
// Only the owner can supply its value. No compass heading is inferred.
function designOrientation(message: string, history: readonly string[]) {
  const previous = history.at(-1)?.trim() ?? "";
  const pick = /^(horizontal|vertical)(?:ly)?[.!]*$/iu.exec(message.trim());
  if (pick && axisPair.test(previous)) {
    const prior = history.at(-2) ?? "";
    if (
      !/\b(?:blocks?|letters?|shapes?|patterns?|rows?|columns?|walls?|\d{1,3}\s*(?:by|[x×])\s*\d{1,3})\b/iu.test(
        prior,
      ) ||
      /\b(?:screen|monitor|video|camera|resolution)\b/iu.test(prior)
    )
      return;
    const vertical = pick[1]!.toLowerCase() === "vertical";
    const upright = /竖|纵向|垂直|\bvertical(?:ly)?\b/iu;
    const across = /横|水平|\bhorizontal(?:ly)?\b/iu;
    return {
      note:
        "刚才的横竖二选一已有答案。确认" +
        (vertical ? "竖向" : "横向") +
        "，不要复问，不改变尺寸。只说明选定的轴向，不分配长宽，不推断起点和延伸方向。",
      summary: (en: boolean) =>
        en
          ? "The design is " + (vertical ? "vertical." : "horizontal.")
          : "明白，方案里" + (vertical ? "竖着摆。" : "横着摆。"),
      conflicts: (s: string) =>
        /[?？]|未定|不|没|\b(?:not|undecided|maybe)\b/iu.test(s) ||
        // A dimension pair alone does not bind either number to height or width.
        /底部|底端|基座|起点|参照|延伸|高度|宽度|长度|[数几一二两三四五六七八九十\d]\s*(?:格|层|块)|\b(?:base|bottom|origin|reference|height|width|length|high|tall|wide|extends?|from)\b/iu.test(
          s,
        ) ||
        !(vertical ? upright : across).test(s) ||
        (vertical ? across : upright).test(s),
    };
  }
  if (
    !asksRise.test(previous) ||
    !history.slice(-4).some((s) => stairTopic.test(s)) ||
    /\b(?:we|you|i|should|could|can|suggest|recommend|not)\b/iu.test(previous)
  )
    return;
  const step = /^(?:up )?(?:(?:to|towards?) (?:the )?)?(left|right)[.!]*$/iu.exec(message.trim());
  if (!step) return;
  const left = step[1]!.toLowerCase() === "left";
  const side = left ? "left" : "right";
  const label = left ? "左" : "右";
  return {
    note:
      "上一句问楼梯上升方向，主人刚回答向" +
      label +
      "。只说明往这边逐级升高，不推测每级偏移多少格。",
    summary: (en: boolean) =>
      en ? "The stairs rise to the " + side + "." : "方案里的台阶向" + label + "逐级升高。",
    conflicts(s: string) {
      if (
        stairSpacing.test(s) ||
        /[?？]|降低|下[降行]|同一?高度|高度(?:相同|一致|不变)|平移|等高|不是|没有|不升|\b(?:not|down|descend\w*|same height|level)\b/iu.test(
          s,
        )
      )
        return true;
      if ((left ? /右|\bright\b/iu : /左|\bleft\b/iu).test(s)) return true;
      return !s
        .split(/[。！!.,，;；]/u)
        .some(
          (clause) =>
            (left ? /左|\bleft\b/iu : /右|\bright\b/iu).test(clause) &&
            /升高|上升|递增|向上|往上|\b(?:up|ascend\w*|ris(?:e|es|ing))\b/iu.test(clause),
        );
    },
  };
}

// A stroke through a figure establishes a relation, not a direction.
// Only carry it into a quotation via an adjacent sign analogy from the owner.
function strokeEvidence(
  message: string,
  history: readonly string[],
  backchannel: (s: string) => boolean,
) {
  const example = /^(?:"[^"]+"|“[^”]+”|'[^']+'|‘[^’]+’)[.!]?$/u.test(message.trim());
  let source = message.trim();
  if (example) {
    const details = history.filter(
      (s) => !backchannel(s) && !/^¡?(?:hi|hey|hello|hola|bonjour)[!. ]*$/iu.test(s.trim()),
    );
    const analogy = details.at(-1)?.trim() ?? "";
    if (
      !/^(?:it|this|that)(?: is|'s| looks)? like (?:a |the )?(?:warning |prohibition )?(?:sign|symbol)(?: that (?:tells|warns|means) [a-z ]+)?[.!]*$/iu.test(
        analogy,
      )
    )
      return;
    source = details.at(-2)?.trim() ?? "";
  }
  const shape =
    /\b(circle|ring|oval|square|triangle|rectangle) with (?:a |one )?(?:strike[ -]?through|(?:line|bar|stroke) (?:going |running )?through)(?: it| the (?:middle|center|centre))?[.!]*$/iu.exec(
      source,
    );
  if (
    !shape ||
    /\b(?:not|never|if|or|text|font|word|write|label|print|inscribe)\b|[?？]/iu.test(source)
  )
    return;
  const noun = shape[1]!.toLowerCase();
  const names: Record<string, string> = {
    circle: "圆圈",
    ring: "圆环",
    oval: "椭圆",
    square: "正方形",
    triangle: "三角形",
    rectangle: "长方形",
  };
  const prefix = source.slice(0, shape.index).trim();
  const colour = recalledColour(prefix.split(/\s+/u).slice(-2).join(" "));
  const tint = colour && prefix.toLowerCase().endsWith(colour.en) ? colour : undefined;
  return {
    example,
    note: example
      ? "引语是标志含义的例子，没有要求写在图案上，也没有指定穿线方向。"
      : "只说明有线穿过图形，方向未定，不推断横竖或斜向。",
    summary(en: boolean) {
      if (example)
        return en
          ? "That sounds like an example of what the sign means."
          : "明白了，你是在举例说明这个标志的含义。";
      return en
        ? "A line passes through the " + (tint ? tint.en + " " : "") + noun + "."
        : "有一条线穿过" + (tint?.zh ?? "") + names[noun] + "。";
    },
    conflicts(reply: string) {
      const prose = reply.replace(/“[^”]*”|‘[^’]*’|"[^"]*"|'[^']*'/gu, "…");
      return prose.split(/(?<=[。！？.!?])|[,，;；]/u).some((part) => {
        if (
          /[?？]$/u.test(part) ||
          /可能|也许|尚未确定|未定|没定|没(?:有)?说|不确定|还没确定|未指定|未确定|没指定|没有写|没写|并非|不是|\b(?:maybe|perhaps|might|could|unspecified|undecided|unclear|not specified)\b/iu.test(
            part,
          )
        )
          return false;
        // Check asserted edits outside the quoted words. Leave room for a
        // paraphrase of the warning, or a question about actual lettering.
        if (example) {
          const embellishment =
            /(?:配有|带有|加上|加了|多了|附有|出现|新增|加印|加写|增添|印上|写下|有).{0,16}(?:字样|字幕|题词|文字|标语|口号|斜杠|边框)|\b(?:has|bears|features|includes|with|added|adds|contains|displays)\b.{0,45}\b(?:lettering|text|captions?|slogans?|inscriptions?|borders?)\b/iu;
          if (embellishment.test(part)) return true;
          const component =
            /方块|砖块|木板|羊毛|混凝土|玻璃|石块|[一二三四五六七八九十\d]+格|\b(?:blocks?|bricks?|tiles?|planks?|wool|concrete|glass)\b/iu;
          const placement =
            /(?:位于|放在|摆在|置于|移到|加在|放置|摆放|添加|改成|换成|挪到|排成|居中|对齐)|(?:在|是|有)(?:图案|标志|圆圈|圆环|图形)?的?(?:正?中间|中心|中央|左侧|右侧|上方|下方|顶部|底部)|(?:用作|作为|构成).{0,12}(?:主体|底座|边框)|\b(?:placed|added|moved|aligned|replaced|(?:place|put|add|move|align|replace) (?:a|the|one|two|it)|cent(?:ered|red)|(?:in|at|on|to) the (?:cent(?:er|re)|middle|left|right|top|bottom))\b/iu;
          if (
            placement.test(part) ||
            (component.test(part) &&
              /在|位于|用作|用来|作为|组成|构成|主体|做成|铺成|需要|采用|使用|有|是|用|\b(?:is|are|forms?|make[sd]?|made|uses?|used|needs?|at|in|on|above|below|under|beside)\b/iu.test(
                part,
              ))
          )
            return true;
        }
        const lettering =
          /写着|写有|标着|写上|刻着|刻有|印着|印有|标有|\b(?:reads|inscribed|written|printed|lettered)\b/iu.test(
            part,
          );
        const direction =
          /(?:左|右)[上下](?:角)?到(?:左|右)[上下]|(?:横|竖|纵|斜|水平|垂直)(?:向|直|着)?的?(?:线|杠|条)|(?:横向?|竖向?|水平|垂直|斜着?)穿过?|(?:线|杠)(?:是|为|呈)(?:横|竖|斜|水平|垂直)|\b(?:horizontal|vertical|diagonal) (?:line|bar|stroke|strike)|\b(?:line|bar|stroke|strike) (?:is|runs|goes|passes|cuts|crosses) (?:horizontal|vertical|diagonal)|\bslash\b/iu.test(
            part,
          );
        return direction || (example && lettering);
      });
    },
  };
}

const crossingChoice =
  /^(?:should (?:it|the (arrow|shape|pattern|row)) )?(?:go |run )?(into|through|across|cross|intersect) (?:the |that )?(strike[ -]?through|diagonal(?: line)?|line|slash),? or (?:run |go )?parallel(?: to(?: it)?)?\s*\?$/iu;
function crossingEvidence(message: string, history: readonly string[]) {
  // A proposed relation names a line, but chooses neither an axis nor an endpoint.
  const choice = crossingChoice;
  const current = choice.exec(message.trim());
  const ref = current ?? choice.exec(history.at(-1)?.trim() ?? "");
  if (
    !ref ||
    !history
      .slice(-5)
      .some((s) =>
        /\b(?:blocks?|shapes?|design|arrow|pattern|structure|suspended in the air)\b/iu.test(s),
      )
  )
    return;
  const line = ref[3]!.toLowerCase();
  const plain = line === "line";
  if (current && current[2]!.toLowerCase() === "into") {
    // Approaching a line doesn't establish contact. Only carry an arrow
    // through a continuous description by the owner, never across topics.
    const subject = current[1]?.toLowerCase();
    const last = history.findLastIndex((s) => !!designFigureName(s));
    const arrow = subject
      ? subject === "arrow"
      : last >= 0 &&
        designFigureName(history[last]!) === "arrow" &&
        history.slice(last + 1).every(continuesFigure);
    const target = plain || line.startsWith("strike") ? "那条线" : "那条斜线";
    const zh =
      (arrow ? "箭头要朝向" : "要朝着") +
      target +
      (arrow ? "" : "延伸") +
      "，还是与它平行？需要和线接触吗？";
    const en =
      (arrow ? "Should the arrow point toward the " : "Should it extend toward the ") +
      line +
      " or run parallel to it? Should they touch?";
    return {
      pendingOrientation: true,
      note: "主人在询问朝向和平行两种可能。接触与否未定，先问清楚，不能把靠近当成相交。",
      summary: (english: boolean) => (english ? en : zh),
      conflicts: (s: string) => s !== zh && s !== en,
    };
  }
  const mark = plain ? "那条线" : line.startsWith("strike") ? "删除线" : "斜线";
  const unsupported =
    /尾部|箭尾|尖端|箭尖|朝向|指向|斜上|斜下|我|已经|看见|看到|授权|同意|确认|完成|放好|摆好|\b(?:tip|tail|pointing|facing|I|already)\b/iu;
  if (current)
    return {
      note: "相交和平行是对同一条线的两种备选关系。保留两种选择，不补朝向、颜色或端点。",
      summary: (en: boolean) =>
        en
          ? "Crossing the " +
            line +
            " and running parallel to it are both options. The choice is still open."
          : "可以和" + mark + "相交，也可以与它平行，目前还没定。",
      conflicts: (s: string) =>
        unsupported.test(s) ||
        !!recalledColour(s) ||
        !/相交|穿过|交叉|\b(?:cross|intersect)(?:ing)?\b/iu.test(s) ||
        !/还是|或者|也可以|\bor\b|both options/iu.test(s) ||
        !/平行|\bparallel\b/iu.test(s) ||
        !(plain ? /线|\bline\b/iu : /斜线|斜杠|删除线|strike[ -]?through|diagonal|slash/iu).test(
          s,
        ) ||
        !/还没定|未定|still open|[?？]$/iu.test(s.trim()),
    };
  // A following offset does not confirm an earlier assistant suggestion.
  const distance = figureOffset(message);
  if (!distance) return;
  return {
    note:
      "这是两项独立的相对距离，后者的颜色只描述参照物。不要从上一句回复推断朝向或端点。" +
      JSON.stringify(distance.facts),
    summary: (en: boolean) => distance.summary(en),
    conflicts: (s: string) => s !== distance.summary(false) && s !== distance.summary(true),
  };
}

function figureOffset(message: string) {
  const offset =
    /^(up|down) (\w+) blocks?,? (?:and )?(\w+) blocks? (?:away )?from (?:the )?([a-z]+) (object|shape|block)[.!]?$/iu.exec(
      message.trim().toLowerCase(),
    );
  if (!offset || !Object.hasOwn(colours, offset[4]!)) return;
  const count = (s: string) =>
    s === "a" ? 1 : /^[1-9]\d?$/u.test(s) ? Number(s) : units.indexOf(s);
  const rise = count(offset[2]!);
  const gap = count(offset[3]!);
  if (rise < 1 || gap < 1) return;
  const label =
    colours[offset[4]!] +
    "色" +
    (offset[5] === "block" ? "方块" : offset[5] === "shape" ? "图形" : "物体");
  const cells = (n: number) => (n === 1 ? "一" : n) + "格";
  const zh =
    "方案里，向" +
    (offset[1] === "up" ? "上" : "下") +
    cells(rise) +
    "，距" +
    label +
    cells(gap) +
    "。";
  const english = "In the design, " + message.trim().replace(/[.!]$/u, "") + ".";
  return {
    facts: { direction: offset[1], rise, gap, landmark: [offset[4], offset[5]] },
    summary: (en: boolean) => (en ? english : zh),
    location: (en: boolean) =>
      en ? english.slice("In the design, ".length, -1) : zh.slice("方案里，".length, -1),
  };
}

// A change of subject is a boundary for evidence, not an instruction to build.
// Only carry a named figure through short, unambiguous owner descriptions.
// Never turn an answer proposed by the companion into an owner-supplied fact.
const figures: Record<string, string> = {
  arrow: "箭头",
  triangle: "三角形",
  square: "正方形",
  rectangle: "长方形",
  circle: "圆形",
  diamond: "菱形",
  star: "星形",
  cross: "十字形",
  heart: "心形",
};
const figureStart =
  /^(?:(?:now|then|and|ok|okay)[, ]+)*(?:(?:for|on to|onto|moving on to) )?(?:the |a )?(next|new|second|third|fourth|last|other) (?:shape|figure|pattern|design)[.!, ]*$/u;
const suspendedFigure =
  /^(?:it|this(?: one)?|that(?: one)?)(?:'s|’s| is| will be) (?:floating|suspended|hovering)(?: in (?:the )?air)?[.! ]*$/u;
const figureQuestions = /^(?:\s*(?:what colou?r|where|how long)\s*\?)+$/u;
export function startsFigure(text: string) {
  return figureStart.test(text.trim().toLowerCase());
}

export function designFigureLabel(name: string) {
  return Object.hasOwn(figures, name) ? figures[name] : undefined;
}

export function isDesignFigureLabel(label: string) {
  return Object.values(figures).includes(label);
}

export function designFigureName(text: string) {
  const name =
    /^(?:(?:this|that)(?: one| shape| figure)?|it)(?:'s|’s| is| will be) (?:an? )?([a-z]+)[!. ]*$/u.exec(
      text.trim().toLowerCase(),
    )?.[1];
  return name && Object.hasOwn(figures, name) ? name : undefined;
}

function figureShade(text: string) {
  const shade =
    /^(?:it|this(?: one)?|that(?: one)?)(?:'s|’s| is| will be) ([a-z]+(?: [a-z]+)?)[!. ]*$/u
      .exec(text)?.[1]
      ?.replace(/\bgrey$/u, "gray");
  return shade && Object.hasOwn(colours, shade) ? shade : undefined;
}

export function designFigureOffset(owner: string):
  | {
      distance: number;
      colour: string;
      side?: "left" | "right";
    }
  | undefined {
  const match =
    /^(?:and )?([1-9]\d?|[a-z]+) blocks? (?:closer|nearer) to (?:the )?(?:(left|right) side of (?:the )?)?((?:light )?[a-z]+)(?: shape| figure| object)?[.!]?$/u.exec(
      owner
        .trim()
        .toLowerCase()
        .replace(/\bgrey\b/gu, "gray"),
    );
  if (!match) return;
  const distance = Number(match[1]) || units.indexOf(match[1]!);
  const side = match[2];
  const colour = match[3]!;
  if (distance < 1 || !Object.hasOwn(colours, colour)) return;
  return side === "left" || side === "right" ? { distance, colour, side } : { distance, colour };
}

// A question may preserve identity without entering ordinary quotation recall.
// Never treat the alternatives as a settled relation or the steps as permission.
export function continuesFigure(text: string) {
  const s = text.trim().toLowerCase();
  const rise =
    /^(?:so |then )?(?:start by )?(?:building|placing|stacking) ([1-9]\d?|[a-z]+) blocks? (?:up|down)[.!]?$/u.exec(
      s,
    );
  return (
    suspendedFigure.test(s) ||
    figureQuestions.test(s) ||
    (crossingChoice.test(s) && !/\bthe (?:arrow|shape|pattern|row)\b/u.test(s)) ||
    !!figureShade(s) ||
    !!figureOffset(s) ||
    !!designFigureOffset(s) ||
    (!!rise && (Number(rise[1]) || units.indexOf(rise[1]!)) > 0) ||
    /^(?:correct|right|yes)[, ]+except[.!]?$/u.test(s) ||
    /^(?:(?:whoops|oops|sorry)(?:,? (?:my bad|sorry))?|my bad)[.!]?$/u.test(s)
  );
}

function figureEvidence(message: string, history: readonly string[]) {
  const lines = [...history, message].map((s) => s.trim().toLowerCase());
  const start = figureStart;
  const index = lines.findLastIndex((s) => start.test(s));
  if (index < 0) return;
  const [boundary, ...parts] = lines.slice(index);
  const ordinal = start.exec(boundary!)![1]!;
  const order: Record<string, string> = {
    second: "第二个",
    third: "第三个",
    fourth: "第四个",
    last: "最后一个",
    other: "另一个",
    new: "新的",
    next: "下一个",
  };
  const caption = order[ordinal]!;
  const first = parts[0] ?? "";
  const name = designFigureName(first);
  if (parts.length && !name) return;
  const label = name ? figures[name]! : undefined;
  const suspended = suspendedFigure;
  const questions = figureQuestions;
  const latest = lines.at(-1)!;
  const shade = figureShade(latest);
  const colour = parts.length >= 2 ? shade : undefined;
  const hovering = parts.length === 2 && suspended.test(latest);
  const details =
    questions.test(latest) &&
    /colou?r/u.test(latest) &&
    /where/u.test(latest) &&
    /how long/u.test(latest);
  if (parts.length >= 2 && !hovering && !colour && !details) return;
  // Unrecognised intervening instructions may introduce a different referent.
  const between = parts.slice(1, -1);
  if (
    !between.every(
      (s) =>
        suspended.test(s) ||
        questions.test(s) ||
        figureOffset(s) ||
        (/\bparallel\b/u.test(s) &&
          /\bor\b/u.test(s) &&
          s.endsWith("?") &&
          /\b(?:line|diagonal|strike[ -]?through|slash)\b/u.test(s)),
    )
  )
    return;
  const distance = figureOffset(between.at(-1) ?? "");
  if (details && !distance) return;
  const facts = {
    ordinal,
    figure: name,
    colour,
    hovering: parts.some((s) => suspended.test(s)),
    offset: distance?.facts,
  };
  return {
    note:
      "已切换到另一个图形。只依据主人对新图形的描述。旧图形的属性和参照物的颜色不能移给它。没有给出的数量、连接、长度和排布不要猜。" +
      JSON.stringify(facts),
    summary(en: boolean) {
      if (!label)
        return en
          ? "What should the " + ordinal + " shape look like?"
          : caption + "图形想做成什么样？";
      if (details && distance)
        return en
          ? "The " +
              name +
              " goes " +
              distance.location(true) +
              ". Its colour and length are still open."
          : label + "的位置是" + distance.location(false) + "，颜色和长度还没定。";
      if (colour)
        return en
          ? "In the design, the " + name + " is " + colour + "."
          : "方案里，" + label + "是" + colours[colour] + "色。";
      if (hovering)
        return en ? "The " + name + " floats in the air." : "方案里的" + label + "悬在空中。";
      return en
        ? "The " + ordinal + " shape is " + (/^[aeiou]/u.test(name!) ? "an " : "a ") + name + "."
        : caption + "图形是" + label + "。";
    },
    conflicts(reply: string) {
      const containsFigure = (key: string) =>
        reply.includes(figures[key]!) || new RegExp("\\b" + key + "\\b", "iu").test(reply);
      if (Object.keys(figures).some((key) => key !== name && containsFigure(key))) return true;
      if (!facts.hovering && /悬空|漂浮|浮空|\b(?:floating|hovering|suspended)\b/iu.test(reply))
        return true;
      if (
        (colour || hovering) &&
        /[?？]|不是|不用|不悬|并非|不选|不要|不确定|没定|未定|\b(?:not|isn['’]t|unsure|undecided)\b/iu.test(
          reply,
        )
      )
        return true;
      if (!label) {
        if (
          !reply.includes(caption.replace("个", "")) &&
          !reply.toLowerCase().includes(ordinal) &&
          !/接下来|下一个|\bnext\b/iu.test(reply)
        )
          return true;
      } else if (!containsFigure(name!)) return true;
      if (details && distance) {
        // Require both distances and separate them from the unknown attributes.
        const location = [distance.location(true), distance.location(false)].find((s) =>
          reply.includes(s),
        );
        if (
          !location ||
          !/颜色|colou?r/iu.test(reply) ||
          !/长度|length/iu.test(reply) ||
          !/未定|还没定|未确定|still open|undecided/iu.test(reply)
        )
          return true;
        reply = reply.replace(location, "");
      }
      if (!sameDesignColours(colour ?? "", reply)) return true;
      if (hovering && !/悬|浮|float|hover|suspend/iu.test(reply)) return true;
      // A whole-figure attribute does not identify any particular part.
      if (
        (hovering || colour) &&
        /尾部|尾端|尖端|头部|一端|一角|局部|部分|边缘|一侧|\b(?:tail|tip|head|end|edge|corner|part|section|side)\b/iu.test(
          reply,
        )
      )
        return true;
      return /左|右|斜|顶|底|两侧|中间|相连|连接|排列|朝向|指向|堆叠|上方|下方|[一二两三四五六七八九十\d]+(?:个)?(?:方?块|格|排)|\b(?:left|right|top|bottom|diagonal|connect\w*|joined|middle|above|below|stack\w*|blocks?|rows?)\b/iu.test(
        reply,
      );
    },
  };
}

// Only the immediately preceding owner description identifies the outline.
// A question about the end result supplies neither the plan nor a block count.
function outlineQuestion(message: string, previous: string) {
  if (
    !/^(?:will|does|would) (?:this|it|that) (?:form|make|become) a (square|rectangle)\s*[?？]$/iu.test(
      message.trim(),
    ) ||
    /[?？]|\b(?:not|never|if|or|might|maybe|instead|another|doubt|unsure)\b|n['’]t\b/iu.test(
      previous,
    )
  )
    return;
  const letter = /\b(?:it|this|that) looks like an? ["'“‘]?([a-z])["'”’]?[.! ]*$/iu
    .exec(previous)?.[1]
    ?.toUpperCase();
  if (!letter) return;
  const square = /\bsquare\b/iu.test(message);
  const en = square ? "square" : "rectangle";
  const zh = square ? "正方形" : "长方形";
  const mark = new RegExp("(?<![a-z])" + letter + "(?![a-z])", /^[AI]$/u.test(letter) ? "u" : "iu");
  const target = new RegExp(zh + "|\\b" + en + "\\b", "iu");
  const open = /^[CLTUVXYZ]$/u.test(letter);
  const future = /^(?:will|would)\b/iu.test(message.trim());
  function unsupportedClaim(clause: string) {
    const at = clause.search(target);
    if (at < 0) return false;
    const before = clause.slice(0, at);
    if (
      /还没|尚未|不是|并非|不确定|未定|没定|\b(?:not|unclear|undecided|unsure)\b|n['’]t\b/iu.test(
        before,
      )
    )
      return false;
    return (
      !/[?？]/u.test(clause) ||
      /已经|就是|确实|\b(?:forms|makes|already|yes)\b|\b[a-z] is an?\s*$/iu.test(before)
    );
  }
  return {
    forecast: open && future,
    confirmedGoal(lastReply?: string) {
      // An intervening question can change what "yes" refers to.
      if (!open || !/^will\b/iu.test(message.trim())) return;
      if (
        lastReply !== undefined &&
        (/[?？]/u.test(lastReply) || !mark.test(lastReply) || !target.test(lastReply))
      )
        return;
      return {
        en,
        zh,
        retained(reply: string) {
          if (
            /[?？]/u.test(reply) ||
            (square ? /长方形|\brectangle\b/iu : /正方形|\bsquare\b/iu).test(reply)
          )
            return false;
          const claims = reply.split(/[，,。.!！；;]/u).filter((line) => target.test(line));
          return (
            claims.length > 0 &&
            claims.every(
              (line) =>
                /目标|最终|最后|计划|方案|要围成|将会|\b(?:goal|plan|design|eventually|will|aiming for)\b/iu.test(
                  line,
                ) &&
                !/不是|并非|没有|已经|完成|未确认|未确定|也许|可能|不确定|\b(?:not|never|already|finished|built|completed|might|maybe|possibly|could)\b|n['’]t\b/iu.test(
                  line,
                ),
            )
          );
        },
      };
    },
    summary(english: boolean) {
      if (open) {
        const now = english
          ? "The " + letter + " shape you described does not form a " + en + " yet."
          : "按你的描述，目前是 " + letter + " 形，还没围成" + zh + "。";
        if (!future) return now;
        return (
          now +
          (english
            ? " It could if the outline closes with four right angles" +
              (square ? " and equal sides." : ".")
            : "最后能否围成，要看轮廓能否闭合、四个角是否都是直角" +
              (square ? "、四条边是否等长。" : "。"))
        );
      }
      return english
        ? "You described the letter " + letter + ". Is a " + en + " the goal?"
        : "你描述的是 " + letter + " 形，最后想围成" + zh + "吗？";
    },
    conflicts(reply: string) {
      return (
        !mark.test(reply) ||
        !target.test(reply) ||
        /(?:差|缺|补|加|要|需|剩)[^。？，,]{0,6}(?<!哪)[一二两三四五六七八九十\d]+(?!边)|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|an?)(?: more| extra| additional)? (?:blocks?|tiles?)\b|\b(?:one|two|three|four|five|\d+) (?:more|short|away)\b/iu.test(
          reply,
        ) ||
        reply.split(/(?<=[。.!！?？])|[，,]/u).some(unsupportedClaim)
      );
    },
  };
}

// Evidence for speech only. A fronted location applies to the new blocks,
// not just to the landmark at the end of a sentence. Preserve the owner's
// complete noun phrase as a citation candidate, without translating its key.
function floorAddition(line: string) {
  const source = line.trim();
  const lead =
    /^on (?:the )?(?:ground|floor)[, ]+((\d{1,2}|[a-z]+) (?:more )?([a-z]+) blocks?)\b/iu.exec(
      source,
    );
  if (
    !lead ||
    /[?？;]|\b(?:if|or|not|no|never|except|without|unless|instead|each|per|but|either|rather|quote|named)\b/iu.test(
      source,
    )
  )
    return;
  const mention = countedBlock(lead[2]?.toLowerCase(), lead[3]?.toLowerCase());
  if (
    !mention ||
    /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:more )?[a-z]+ blocks?\b/iu.test(
      source.slice(lead[0].length),
    )
  )
    return;
  // Only a complete relation in this turn can supply a fallback question.
  // Do not fill a missing landmark or letter from earlier drafts.
  const extension =
    /^ (?:going |extending )?to the (left|right) of (?:the )?bottom block,? (?:so it looks like|forming|to form) an? (?:'([a-z])'|"([a-z])")[.!]?$/iu.exec(
      source.slice(lead[0].length),
    );
  const side = extension?.[1]?.toLowerCase();
  const letter = extension?.[2] ?? extension?.[3];
  return {
    question:
      side && letter && /\bmore\b/iu.test(lead[1]!)
        ? (en: boolean) =>
            en
              ? "In the design, should we add " +
                mention.en +
                " along the ground to the " +
                side +
                " of the bottom block to form a '" +
                letter +
                "'?"
              : "设计里，是在地面上从底部方块的" +
                (side === "left" ? "左" : "右") +
                "侧再加 " +
                mention.zh +
                "，形成“" +
                letter +
                "”形吗？"
        : undefined,
    note:
      "本句开头指定贴地。保留地面、数量、颜色和相对方向。若填写 links，subject 左边逐字摘取 " +
      JSON.stringify(lead[1]) +
      "，右边摘自实际答复。只在讨论方案时使用。",
    conflicts(s: string) {
      return (
        !/(?:落地|地面|地上|贴地|着地|地板|\b(?:ground|floor)\b)/iu.test(s) ||
        /(?:不在|不贴|离开|远离)(?:地面|地板|地上)|悬空|浮空|\b(?:off the ground|floating|suspended|not on (?:the )?(?:ground|floor))\b/iu.test(
          s,
        ) ||
        !mention.preserved(s.replace(/\bmore (?=[a-z]+ blocks?\b)/giu, ""))
      );
    },
  };
}

// A flat surface is not a statement that the surface and its supporting
// base are at the same height. Compare only the named support itself.
function flatLayer(line: string) {
  const support =
    /^(?:(?:build|add|put|place|make) )?(?:a |the )?flat (?:platform|layer|slab) (?:on top of|above) (?:the |a )?([a-z]+) (?:base|foundation|platform|blocks?)[.! ]*$/iu.exec(
      line.trim(),
    );
  const name = support?.[1]?.toLowerCase();
  if (!name || !Object.hasOwn(colours, name)) return;
  const zh = new RegExp(
    "(?:与|跟|和)" +
      colours[name] +
      "色?(?:方块|底座|基础|底层|平台)(?:的高度)?(?:相同高度|高度一致|齐平|等高|同高|在同一高度|处于同一层)",
    "u",
  );
  const en = new RegExp(
    "\\b(?:flush with|level with|at the same (?:height|level) as) (?:the |a )?" +
      name +
      " (?:base|foundation|platform|blocks?)\\b",
    "iu",
  );
  return {
    note: "上层自身表面平整。它在指定底座上方，不要说两者同高。",
    conflicts(s: string) {
      const plain = s.replace(
        /(?:不|并非|不是|没有)(?:会|要|能)?(?:与|和|跟)[^，。！？]{1,12}(?:齐平|等高|同高)|\b(?:not|never) (?:flush with|level with|at the same (?:height|level) as)\b/giu,
        "",
      );
      return zh.test(plain) || en.test(plain);
    },
  };
}

// A new layer can cover the full surface above a corner-only support.
// Bind both dimensions to the declaration, never to a previous footprint.
function filledLayer(line: string, support: string, acknowledged: boolean) {
  const match =
    /^(?:it['’]s|it is|this is|that is) a (?:([1-9]\d{0,2} *[x×] *[1-9]\d{0,2}) )?filled[ -]in (?:slab|layer|platform)(?: ([1-9]\d{0,2} *[x×] *[1-9]\d{0,2}))?[.!]?$/iu.exec(
      line.trim().replace(/ +/gu, " "),
    );
  if (!match || !!match[1] === !!match[2] || !flatLayer(support)) return;
  const size = dimensions(line)[0];
  if (!size) return;
  const zh = acknowledged
    ? "按方案，平台的 " + size + " 区域仍要全部铺满。"
    : "方案里，平台的 " + size + " 区域要全部铺满。";
  const en = acknowledged
    ? "The plan still calls for filling the entire " + size + " platform."
    : "In the design, the entire " + size + " platform is filled in.";
  const normalize = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/(\d) *[x×] *(?=\d)/gu, "$1×")
      .replace(/[。.]$/u, "");
  return {
    note: "主人明确指定上层平台的尺寸和覆盖范围。只陈述方案，不推断材质、朝向或施工状态。" + zh,
    summary: (english: boolean) => (english ? en : zh),
    conflicts: (s: string) => normalize(s) !== normalize(zh) && normalize(s) !== normalize(en),
  };
}

// Read only explicitly named owner evidence. A question about an offset does
// not authorize placement and does not establish the observer's viewpoint.
function designEditEvidence(
  message: string,
  history: readonly string[],
  backchannel: (line: string) => boolean,
) {
  const line = message.trim().replace(/\s+/gu, " ");
  const side = /^(?:to the )?(left|right) of (?:the )?(last|previous) block\s*[?？]$/iu.exec(line);
  if (side && history.slice(-2).some((s) => /\b(?:blocks?|steps?|rows?|columns?)\b/iu.test(s))) {
    const left = side[1]!.toLowerCase() === "left";
    const last = side[2]!.toLowerCase() === "last";
    const anchor = last
      ? /最后一(?:个|块)|末块|\blast block\b/iu
      : /上一(?:个|块)|前一块|\bprevious block\b/iu;
    const given = left ? /左(?:侧|边|方)|\bleft\b/iu : /右(?:侧|边|方)|\bright\b/iu;
    const opposite = left ? /右|\bright\b/iu : /左|\bleft\b/iu;
    return {
      note:
        "这是相对位置的询问。参照物是" +
        (last ? "最后一块" : "上一块") +
        "，方向是" +
        (left ? "左侧" : "右侧") +
        "。答复要同时保留参照物的先后限定和方向。只在视角未定时核对视角。不能重问侧别、让人物移动或断言已放置。",
      conflicts(reply: string) {
        return (
          !anchor.test(reply) ||
          !given.test(reply) ||
          opposite.test(reply) ||
          /不是|不在|不对|并非|错误|\b(?:not|never|wrong|isn['’]t)\b/iu.test(reply) ||
          /哪(?:一?个|一)?(?:边|侧|方|方向)|(?:which|what) (?:side|direction|way)\b/iu.test(
            reply,
          ) ||
          /(?:向|往|朝)[左右](?:移|走|转)|\b(?:walk|turn|move) (?:to the )?(?:left|right)\b/iu.test(
            reply,
          )
        );
      },
    };
  }

  const edit =
    /^(?:now[, ]+)?(?:with|using) (\d{1,2}|[a-z]+) ([a-z]+) blocks?[, ]+(?:make (?:it|this|that) look like|turn (?:it|this|that) into) (?:an? )?["'“‘]?([a-z])["'”’]?[.! ]*$/iu.exec(
      line,
    );
  const addition = edit && blockMention(line);
  const lateral = (text: string) => {
    const [prefix, adjustment, ...extra] = text.split(/\s+but\s+/iu);
    if (extra.length) return;
    if (adjustment && !backchannel(prefix!.replace(/^that['’]?s /iu, ""))) return;
    return /^(?:can you |please )?(build|extend|shift) (a (?:bit|little) )?(?:to the )?(left|right)[?!. ]*$/iu.exec(
      adjustment ?? prefix!,
    );
  };
  const change = lateral(line);
  if (!change && (!edit || !addition)) return;
  let original: string | undefined;
  for (const turn of history.slice().reverse()) {
    const prior = turn.trim();
    const size = /^(?:[Tt]he )?([A-Z]) is \d{1,3}\s*(?:by|x|×)\s*\d{1,3}[.! ]*$/u.exec(prior);
    const glyph = /^(?:it looks like|the shape is|we are making) (?:an? )?([A-Z])[.! ]*$/u.exec(
      prior,
    );
    original = size?.[1] ?? glyph?.[1];
    if (original) break;
    // Cross brief acknowledgements, orientation and lateral adjustment only.
    if (
      backchannel(prior) ||
      /^(?:horizontal|vertical)(?: or (?:horizontal|vertical))?[.?! ]*$/iu.test(prior)
    )
      continue;
    if (!lateral(prior)) return;
  }
  if (!original) return;
  const mark = (c: string) => new RegExp("(?<![a-zA-Z])" + c + "(?![a-zA-Z])", "u");
  if (change) {
    const shape = mark(original);
    const left = change[3]!.toLowerCase() === "left";
    const slight = !!change[2];
    const extend = change[1]!.toLowerCase() === "extend";
    const zh =
      "方案里，" +
      original +
      (slight ? "稍" : "") +
      "往" +
      (left ? "左" : "右") +
      (extend ? "延伸" : "偏") +
      "。";
    const en =
      "In the design, " +
      original +
      (extend ? " extends" : " sits") +
      (slight ? " slightly" : "") +
      " to the " +
      (left ? "left" : "right") +
      ".";
    return {
      note: zh + "只描述方案，不补格数、视角或施工进度。",
      summary: (english: boolean) => (english ? en : zh),
      conflicts(reply: string) {
        return (
          !shape.test(reply) ||
          [...reply.matchAll(/(?<![a-zA-Z])[A-Z](?![a-zA-Z])/gu)].some(
            ([letter]) => letter !== original,
          ) ||
          /你|您|我|视角|站在|已经|没有|并不|不是|\b(?:your|yours|my|mine|our|their|viewpoint|already|moved|placed)\b/iu.test(
            reply,
          ) ||
          !(left ? /左|\bleft\b/iu : /右|\bright\b/iu).test(reply) ||
          (left ? /右|\bright\b/iu : /左|\bleft\b/iu).test(reply) ||
          slight !== /稍|略|一点|一些|\b(?:slightly|a bit|a little)\b/iu.test(reply) ||
          extend !== /延伸|延长|扩展|\bextend(?:s|ing)?\b/iu.test(reply) ||
          measurements(reply).size > 0 ||
          measurements(reply, "blocks").size > 0 ||
          /[?？]|不往|不向|不要|\b(?:not|never|walk|turn)\b/iu.test(reply)
        );
      },
    };
  }
  if (!edit || !addition) return;
  const goal = edit[3]!.toUpperCase();
  if (original === goal) return;
  const from = mark(original);
  const to = mark(goal);
  return {
    note:
      "原轮廓为 " +
      original +
      "，目标轮廓为 " +
      goal +
      "。保留增量 " +
      addition.zh +
      "。先写原轮廓，再写添加的数量及颜色，最后写要改成的目标轮廓。表达设计目标，不说看起来像。不要把添加的数量当成整图用量，不猜颜色、左右侧或施工进度。",
    conflicts(reply: string) {
      const start = reply.search(from);
      const end = reply.search(to);
      return (
        start < 0 ||
        end <= start ||
        !addition.preserved(reply) ||
        // The requested change names the amount and target, not which
        // flank to extend. A previous adjustment is a separate operation.
        /[左右](?:侧|边|方)|(?:往|向|靠)[左右]|\b(?:on|at|to|from) (?:the )?(?:left|right)\b|\b(?:left|right)(?:-hand)? side\b/iu.test(
          reply,
        ) ||
        !/加上|补上|添加|增添|追加|增加|新增|加到|添上|加[一二两三四五六七八九十\d]|\b(?:add|adding|append|augment|extend)\b/iu.test(
          reply,
        ) ||
        /(?:总共|一共|总计|仅需|只用|换掉|移除|不加|不添加)|\b(?:total|only|replace|remove|without|not)\b/iu.test(
          reply,
        )
      );
    },
  };
}

// A report of a discrepancy is not a placement instruction. Keep the
// reported side and the rejected alternative in that order, without turning
// "you placed" into a claim that either participant changed the world.
function placementContrast(message: string) {
  const report =
    /^(?:you|u) (?:just )?(?:placed|put|laid) (?:a|one|the) ([a-z]+) block (.+?) (?:it|that|that one|that block),? (?:not|rather than) (.+?)[.!]?$/iu.exec(
      message.trim(),
    );
  if (!report) return;
  const colour = report[1]!.toLowerCase();
  if (!Object.hasOwn(colours, colour)) return;
  const axes = [
    ["in front", "前方", /前(?:面|方|边|侧)|\bin front\b/iu],
    ["behind", "后方", /后(?:面|方|边|侧)|\bbehind\b/iu],
    ["above", "上方", /上(?:面|方|边|侧)|\babove\b/iu],
    ["below", "下方", /下(?:面|方|边|侧)|\b(?:below|under)\b/iu],
    ["left", "左侧", /左(?:侧|边|方)|\bleft\b/iu],
    ["right", "右侧", /右(?:侧|边|方)|\bright\b/iu],
  ] as const;
  const axis = (s: string) =>
    axes.findIndex(
      ([dir]) =>
        dir ===
        s
          .toLowerCase()
          .replace(/^to the | of$/gu, "")
          .replace(/^under$/u, "below"),
    );
  const index = axis(report[2]!);
  if (index < 0 || axis(report[3]!) !== (index ^ 1)) return;
  const [en, zh, first] = axes[index]!,
    [other, opposite, second] = axes[index ^ 1]!;
  const name = colours[colour] + "色方块";
  // Even without 了 or a trailing 的, a 把/将 clause assigns the
  // placement to someone. A question mark does not undo that claim.
  const creditsAction = (s: string) =>
    /(?:我|你|您|主人|白百合)(?:刚才|刚刚|已经|之前|却)?(?:把|将)[^，。；！？,!?]{1,16}(?:放置?|摆放?|搭)在/u.test(
      s,
    ) ||
    /(?:我|你|您|主人|白百合)(?:刚才|刚刚|已经|之前|却)?(?:把|将)?[^，。；！？,!?]{0,16}?(?:放|放置|摆|摆放|搭)(?:错|到|了|的|好|在了|在[^，。；！？,!?]{0,12}的)|\b(?:you|i|we|whitelily)(?:['’]ve| have| has)? (?:just |already )?(?:placed|put|laid|built)\b/iu.test(
      s,
    );
  return {
    note:
      "区分报告与修改。玩家指出" +
      name +
      "在" +
      zh +
      "而非" +
      opposite +
      "。复核这两个位置，不认领实际放置、不归责玩家、不推断要改动。",
    creditsAction,
    question: (english: boolean) =>
      english
        ? "Do you mean the " +
          colour +
          " block is " +
          (index >= 4 ? "to the " : "") +
          en +
          ([0, 4, 5].includes(index) ? " of it" : " it") +
          ", not " +
          other +
          "?"
        : "你说的是" + name + "在参照块的" + zh + "，而不是" + opposite + "，对吗？",
    conflicts(s: string) {
      const a = s.search(first),
        b = s.search(second);
      return (
        creditsAction(s) ||
        !sameDesignColours(message, s) ||
        a < 0 ||
        b <= a ||
        /不是|并非|不在|\bnot\b/iu.test(s.slice(0, a)) ||
        /不是(?:也|还|同样|又)|不也|\bnot (?:also|both)\b/iu.test(s.slice(a, b)) ||
        !/不是|而非|并非|不在|\b(?:not|rather than)\b/iu.test(s.slice(a, b))
      );
    },
  };
}

// A statement about the player's supplies is evidence of what the player
// said. It does not describe the bot's bag, request an item or start a task.
function depletedSupplies(text: string) {
  const s = text
    .trim()
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/\bgrey\b/gu, "gray")
    .replace(/\s+/gu, " ");
  const en =
    /^i(?:'m| am|'ve run| have run| ran) (?:now )?out of (?:([a-z]+(?: [a-z]+)?) )?(blocks?|planks?|materials?|supplies)(?: now)?[.!]*$/u.exec(
      s,
    );
  const zh =
    /^我(?:手头|手上)?的(?:([一-龥]{1,2}色))?(方块|木板|材料|物资)(?:现在)?(?:已经|都)?用(?:完|光)了[。!.]*$/u.exec(
      s,
    );
  const m = en ?? zh;
  if (!m) return;
  const colour = m[1] && recalledColour(m[1]);
  if (m[1] && (!colour || (en ? colour.en : colour.zh) !== m[1])) return;
  const noun = m[2]!;
  const [kind, type] = /^(?:blocks?|方块)$/u.test(noun)
    ? ["blocks", "方块"]
    : /^(?:planks?|木板)$/u.test(noun)
      ? ["planks", "木板"]
      : /^(?:supplies|物资)$/u.test(noun)
        ? ["supplies", "物资"]
        : ["materials", "材料"];
  const english = (colour ? colour.en + " " : "") + kind;
  const chinese = (colour ? colour.zh : "") + type;
  // Both forms come entirely from the fixed vocabulary above.
  const keepsEnglish = new RegExp(
    "^(?:(?:ok(?:ay)?|got it|right)[,! .]+)?you(?:'re| are|'ve run| have run| ran) (?:now )?out of " +
      english +
      "(?: now)?[.!]*$",
    "u",
  );
  const keepsChinese = new RegExp(
    "^(?:(?:明白了?|知道了|嗯|好)[,。! ]*)?(?:你|您|主人)(?:手上|手头)?的?" +
      chinese +
      "(?:现在)?(?:已经|都)?用(?:完|光)了[。!.]*$",
    "u",
  );
  return {
    summary: (englishReply: boolean) =>
      englishReply ? "You've run out of " + english + "." : "你手头的" + chinese + "用完了。",
    keeps(reply: string) {
      const line = reply
        .normalize("NFKC")
        .trim()
        .toLowerCase()
        .replaceAll("’", "'")
        .replace(/\bgrey\b/gu, "gray");
      return keepsEnglish.test(line) || keepsChinese.test(line);
    },
  };
}

// Recover a single owner-specified piece through direction-only turns.
// "One more" can count an addition or a change in distance. Neither
// interpretation has been confirmed by asking about the opposite side.
function pendingAdjustment(message: string, history: readonly string[]) {
  const mirror = /^(?:the )?same on the (?:other|opposite) side\s*\?$/iu.test(message.trim());
  let i = history.length - 1;
  const change = mirror ? history[i--] : message;
  const target = /^(?:one|1) more (?:closer|nearer) to the ([a-z]+)[.!]?$/iu
    .exec(change?.trim() ?? "")?.[1]
    ?.toLowerCase();
  if (!target || recalledColour(target)) return;
  for (; i >= 0; --i) {
    const turn = history[i]!.trim().toLowerCase();
    if (/^(?:(?:but )?yes,? )?towards? (?:me|you)[.!?]?$/u.test(turn)) continue;
    const focus = /^(?:closer|nearer) to the ([a-z]+)[.!]?$/u.exec(turn);
    if (focus && focus[1] === target) continue;
    // Stop at the first other utterance, even a bare acknowledgement.
    if (!/^(?:one|1) (?:light )?[a-z]+ block (?:outwards?|inwards?)[.!]?$/u.test(turn)) return;
    const label = turn.replace(/^(?:one|1) | block .+$/gu, "").replace("grey", "gray");
    const piece = recalledColour(label);
    if (!piece || piece.en !== label) return;
    // Offer symmetry as an option. It does not settle which edit to mirror.
    const question = (en: boolean) => {
      const edit = en
        ? "Do you mean adding one " + piece.en + " block or moving the original a block closer?"
        : "是再加一个" + piece.zh + "方块，还是把原块挪近一格？";
      if (!mirror) return edit;
      return en
        ? "If the other side is still undecided, I'd make the same change there for balance. " +
            edit
        : "如果另一侧还没定，我建议照着这边改，保持对称。" + edit;
    };
    return {
      mirror,
      target,
      continuesAfter(prior: string | undefined) {
        // The owner's first edit is ambiguous on its own. For a mirror request,
        // make sure the last question was still about this block.
        if (!mirror) return true;
        if (!prior || !/方块|原块|\b(?:blocks?|original)\b/iu.test(prior)) return false;
        const samePiece = sameDesignColours(piece.en, prior);
        if (/加|增|添|挪|移动|移近|\b(?:add(?:ing)?|mov(?:e|ing)|shift(?:ing)?)\b/iu.test(prior))
          return samePiece || sameDesignColours("", prior);
        return samePiece && /(?:朝|向)(?:您|你|我)|\btowards? (?:me|you)\b/iu.test(prior);
      },
      note:
        "方案中的" +
        piece.zh +
        "方块可能是新增一块，也可能是原块挪近一格。先澄清，不沿用旧距离。" +
        (mirror
          ? "另一侧是否照做仍未定。先回答对称问题，说明想保持对称就可以照做，再问是哪种改法。不要说两侧已经改好。"
          : ""),
      question,
      conflicts(line: string) {
        const s = line.normalize("NFKC").trim();
        // Only our complete suggestion and its original two choices may span two sentences.
        const suggested =
          mirror &&
          (s === question(true).normalize("NFKC") || s === question(false).normalize("NFKC"));
        return (
          (!suggested && !/^[^?!.。]+\?$/u.test(s)) ||
          (!sameDesignColours("", s) && !sameDesignColours(piece.en, s)) ||
          [...measurements(s), ...measurements(s, "blocks")].some((n) => n !== 1) ||
          (mirror && !/另一?侧|另一边|对面|\b(?:other|opposite) side\b/iu.test(s))
        );
      },
    };
  }
}

// Resolve a plural colour only against the immediately preceding owner stack.
// One acknowledgement can intervene. Neither line is evidence of work done.
const stackBasePattern = new RegExp(
  "^on the (left|right)[ -]?most " +
    colourName +
    " block,? stack (" +
    units.slice(2).join("|") +
    "|[2-9]|10) " +
    colourName +
    " blocks[.!]?$",
  "u",
);
const stackCapPattern = new RegExp(
  "^(?:(?:now|then|and),? )?(?:(?:put|place|add) )?(?:a|an|one) " +
    colourName +
    " (?:one|block) on top of (?:these|those) " +
    colourName +
    "(?: blocks| ones)?[.!]?$",
  "u",
);

function stackCapEvidence(message: string, prior: string) {
  const clean = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/\bgrey\b/gu, "gray");
  const cap = stackCapPattern.exec(clean(message));
  if (!cap) return;
  const base = stackBasePattern.exec(clean(prior));
  if (!base || base[4] !== cap[2]) return;
  const side = base[1]!;
  const anchor = base[2]!;
  const count = Number(base[3]) || units.indexOf(base[3]!);
  const stack = base[4]!;
  const top = cap[1]!;
  const zh =
    "方案里，最" +
    (side === "left" ? "左" : "右") +
    "侧" +
    colours[anchor] +
    "色方块上叠着 " +
    count +
    " 个" +
    colours[stack] +
    "色方块，这一摞顶部再加 1 个" +
    colours[top] +
    "色方块。";
  const en =
    "In the design, the " +
    side +
    "most " +
    anchor +
    " block supports " +
    count +
    " stacked " +
    stack +
    " blocks with one " +
    top +
    " block on top.";
  const compact = (s: string) =>
    clean(s)
      .replace(
        /^(?:好的[，, ]*|明白[，, ]*|ok(?:ay)?[, ]+)?(?:按方案|方案里|设计里|in the design|in the plan)[,， ]*/u,
        "design:",
      )
      .replace(/(?:方块上面|方块上方)/gu, "方块上")
      .replace(/(?:最右边|最左边)/gu, (m) => m.slice(0, 2) + "侧")
      .replace(/(?:这一摞的顶部|这摞顶部)/gu, "这一摞顶部")
      .replace(/[ \t，,]/gu, "")
      .replace(/[.。!！]$/u, "");
  return {
    zh,
    summary: (english: boolean) => (english ? en : zh),
    conflicts: (line: string) => compact(line) !== compact(zh) && compact(line) !== compact(en),
  };
}

// "And" adds a part, while "and then" also specifies its order. Neither
// tells us its material, shape or position relative to the first part.
function keepsUnnamedPart(
  reply: string,
  letter: string,
  tint: { en: string; zh: string },
  extra: "also" | "next" | undefined,
) {
  if (!extra)
    return !/还有(?:一部分|其他|别的)|另有|\b(?:something else|another (?:\w+ )?part)\b/iu.test(
      reply,
    );
  // Match only the attributed comparison. A true suffix cannot justify
  // an invented description earlier in the same reply.
  const text = reply
    .trim()
    .replace(/\bgrey\b/giu, "gray")
    .replaceAll("淡蓝色", "浅蓝色");
  const comparison = new RegExp(
    "^(?:you (?:said|say|think|mean) (?:it|this|that) (?:looks like|resembles) (?:an? )?" +
      tint.en +
      " |(?:你|您)(?:说|觉得|提到)(?:它|这|那)?(?:的?轮廓|的?外形)?(?:看起来)?像(?:一个)?" +
      tint.zh +
      '的?\\s*)[“「"]?' +
      letter +
      '[”」"]?\\s*[,，]?\\s*',
    "iu",
  ).exec(text);
  if (!comparison) return false;
  const tail = text.slice(comparison[0].length);
  const en =
    /^(?:(and then|followed by|then)|and|plus) (?:something else|another (?:unspecified |unidentified )?part)(?: (?:you (?:did not|didn['’]t) describe|that (?:was not|wasn['’]t) specified))?[.!]?$/iu.exec(
      tail,
    );
  const zh =
    /^(接着|然后|之后|随后)?还有(?:一部分|其他部分|别的部分|别的东西)(?:没细说|没说是什么|没有具体说明)?[。！!]?$/u.exec(
      tail,
    );
  const part = en ?? zh;
  return !!part && !!part[1] === (extra === "next");
}

export function designDiscussion(
  message: string,
  owners: readonly string[],
  recalled: readonly DesignColour[] = [],
  adjacentQuestion?: string,
  lastReply?: string,
) {
  const history = owners.slice(-6);
  const source = [...history, message].join(" ");
  const pending = pendingAdjustment(message, history);
  const time = temporalLocation(message, history);
  const report = countedLocation(message, history);
  const crossing = crossingEvidence(message, history);
  const figure = figureEvidence(message, history);
  const animal = animalIntroduction(message.trim());
  const floor = floorAddition(message);
  const platform = flatLayer(message);
  const suspended = suspendedOutline(message);
  const ends = rowEnds(message, history);
  const span = diagonalSpan(message, history.at(-1));
  // An explicit change in distance must also survive a clarification.
  // Do not infer an absolute axis or turn the offset into a walking order.
  const closer =
    /^(?:and )?(?:[a-z]+|\d{1,3}) (?:blocks?|spaces?|tiles?) (?:closer|nearer) to (?:the )?(?:(?:left|right) side of (?:the )?)?(?:light )?[a-z]+(?: shape| object| blocks?| tower)?[.! ]*$/iu.test(
      message.trim(),
    ) &&
    history.some((s) => /\b(?:blocks?|shapes?|patterns?|arrows?|towers?)\b/iu.test(s)) &&
    recalledColour(message)
      ? [...measurements(message)][0]
      : undefined;
  const flank = closer ? /\b(left|right) side of\b/iu.exec(message)?.[1]?.toLowerCase() : undefined;
  const landmarkColour = flank && recalledColour(message);
  const sideTerm = flank === "left" ? "左" : "右";
  const losesFlank = (s: string) =>
    !!flank &&
    (/(?:向|朝|往)[左右]|[左右](?:移|走|挪)|\b(?:leftward|rightward|(?:move|shift|go|blocks?) (?:to the )?(?:left|right)(?! side))\b/iu.test(
      s,
    ) ||
      !(
        s.includes(sideTerm + "侧") ||
        s.includes(sideTerm + "边") ||
        s.toLowerCase().includes(flank + " side")
      ) ||
      s.match(/[左右]|\b(?:left|right)\b/giu)?.length !== 1);
  const losesOffset = (s: string) =>
    !!closer &&
    (losesFlank(s) ||
      !measurements(s).has(closer) ||
      measurements(s).size !== 1 ||
      !sameDesignColours(message, s) ||
      /远离|更远|\b(?:away|farther|further from)\b/iu.test(s) ||
      !/靠近|接近|朝|向|\b(?:nearer|closer|towards?)\b/iu.test(s));
  const cornerSize =
    /\bcorners?\b/iu.test(message) &&
    /\bblocks?\b/iu.test(message) &&
    !/[?？]|\b(?:not|instead|if|except|or|without|named|quote)\b/iu.test(message) &&
    dimensions(message).length === 1
      ? dimensions(message)[0]
      : undefined;
  const losesCornerSize = (s: string) => !!cornerSize && !dimensions(s).includes(cornerSize);
  const outline = outlineQuestion(message, history.at(-1) ?? "");
  const followUp = repeatedConnection(message, history);
  const rings = interlockingRings(message);
  const connection = followUp ?? initialConnection(message);
  const increment = componentIncrement(message, history);
  const placement = measuredPlacement(message);
  const referenceQuestion = adjacentBlockQuestion(message, history.at(-1), placement);
  const anchored = ordinalPlacement(message);
  // Do not guess a compass heading from an ordinal or an earlier,
  // unrelated structure. A prior question isn't a selected direction.
  const reference = history.findLastIndex((s) => stairTopic.test(s));
  const ascentQuestion =
    asksRise.test(message) &&
    (stairTopic.test(message) || reference >= 0) &&
    !/\b(?:we|you|i|should|could|can|suggest|recommend)\b/iu.test(message);
  const unchosenAscent =
    ascentQuestion &&
    ![...history.slice(reference < 0 ? history.length : reference), message].some(
      (s) =>
        !/[?？]|\b(?:not|never|or|if|which|whether|what)\b/iu.test(s) &&
        /\b(?:left|right(?! now)|north|south|east|west|forward|backward|towards?|away)\b|(?:向|往|朝)[东西南北左右前后]/iu.test(
          s,
        ),
    );
  const specified = blockMention(message);
  const singularSide = specified?.en.startsWith("1 ")
    ? sameColourSide(message, history.at(-1))
    : undefined;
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
  const middle = removalRequested ? middleRemoval(message) : undefined;
  const corners = removalRequested ? unspecifiedCorners(message, history) : undefined;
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
    /\b(?:rows?|pillars?|posts?|columns?|walls?|cubes?|towers?|staircases?|stairs?|rings?|hors?eshoes?|steps? (?:of|on|above)|patterns?|shapes?|structures?|squares?|[a-z]+ blocks? (?:in|on|to|next|underneath)|place (?:a|an|one|two|another))\b/iu;
  // Acknowledging an ordered list must not restore a superseded mark
  // from an earlier design. Only inherit across consecutive short replies.
  const ack =
    /^(?:(?:ah|oh?)[, ]+)?(?:ok(?:ay)?|yeah|yes|yep|got it|i see|understood|gotcha|nice|good|great|perfect|excellent|awesome|wonderful|cool)[.! ,]*$/iu;
  const backchannel = (s: string) =>
    ack.test(s.trim()) ||
    /^(?:(?:ok(?:ay)?|yeah|yes|yep|great|nice|awesome)[,.! ]+)?(?:(?:just|exactly) )?like that[!. ]*$/iu.test(
      s.trim(),
    );
  const shortAck = backchannel(message);
  const latest = history.at(-1) ?? "";
  const stackCap = stackCapEvidence(
    message,
    ack.test(latest.trim()) ? (history.at(-2) ?? "") : latest,
  );
  const stroke = strokeEvidence(message, history, backchannel);
  const designEdit = designEditEvidence(message, history, backchannel);
  const contrast = placementContrast(message);
  const centre = centreColour(message, history, shortAck, lastReply);
  const paired = pairedStack(message, history);
  const previousDetail = history.findLast((s) => !backchannel(s));
  // A short colour change after a layout can lead to a question about
  // alignment. Do not infer where either player is standing or confirm a site.
  const details = history.filter((s) => !ack.test(s.trim()));
  const colourCue = details.at(-1)?.trim() ?? "";
  const previousLayout = details.at(-2) ?? "";
  const sameLayout =
    /^(?:in )?(?:the )?same (?:place|position|spot)\s*\?$/iu.test(message.trim()) &&
    /^(?:(?:good|great|ok|okay)[, ]+)?(?:now|next|then) (?:use )?(?:light )?[a-z]+(?: blocks?)?[.! ]*$/iu.test(
      colourCue,
    ) &&
    /\b(?:blocks?|columns?|rows?|platforms?|pillars?)\b/iu.test(previousLayout) &&
    /\b(?:corners?|in|on|to the|row|stack|column|across|under|above|below|behind|beside|around)\b/iu.test(
      previousLayout,
    ) &&
    !/[?？]|\b(?:not|never|if|or|go|walk|come|stand|follow|move|look|find|mine|need|bring|inventory|have|give)\b/iu.test(
      previousLayout,
    )
      ? recalledColour(colourCue)
      : undefined;
  const referenceLine = (shortAck ? previousDetail : message) ?? "";
  const beforeReference = shortAck ? history.slice(0, history.lastIndexOf(referenceLine)) : history;
  const coverage = filledLayer(referenceLine, beforeReference.at(-1) ?? "", shortAck);
  // Only the adjacent owner can supply a landmark for a pointed location.
  // Repetition asks for a new landmark and stays on its separate path.
  const currentStack = ordinalSideStack(message);
  const point = /^(?:right )?(here|there)\s*\?$/iu.exec(message.trim())?.[1]?.toLowerCase();
  const pointedStack = point ? ordinalSideStack(previous) : undefined;
  const footing = stackFooting(
    referenceLine,
    beforeReference,
    shortAck && history.at(-1) === referenceLine && /^(?:yes|yeah|yep)[.!]*$/iu.test(message.trim())
      ? adjacentQuestion
      : undefined,
  );
  // A question about repeating here/there refers to an object, not permission
  // to act or confirmation of a location we cannot see. Skip just one "yes".
  function repeatedBlocks(question: string, prior: readonly string[]) {
    if (!/^repeat(?: (?:it|that|this))? (?:right )?(?:here|there)\s*\?$/iu.test(question.trim()))
      return;
    const tail = /^(?:yes|yeah|yep)[.!]*$/iu.test(prior.at(-1)?.trim() ?? "")
      ? prior.slice(0, -1)
      : prior;
    const last = tail.at(-1) ?? "";
    return (ordinalSideStack(last) ?? stackFooting(last, tail.slice(0, -1))?.stack)?.blocks;
  }
  const repeatStack = repeatedBlocks(message, history);
  // An explicit end count after a repeat question includes the original stack.
  // Neither the remaining locations nor authority to place blocks follows.
  const stackTotal = (() => {
    // "Each of those" can only refer to the adjacent, fully evidenced total.
    // Parse the added material separately so "each" cannot change its quantity.
    const cap =
      /^on top of each of (?:those|these)(?: stacks)?,? (?:build|stack) (\w+ [a-z]+ blocks?) up[.!]?$/iu.exec(
        message.trim(),
      );
    const extra = cap && blockMention(cap[1]!);
    if (cap && !extra) return;
    const countLine = extra ? latest : message;
    const prior = extra ? history.slice(0, -1) : history;
    const token =
      /^(?:(?:yes|yeah|yep),? )?repeat(?: (?:it|that|this))? (?:so(?: that)?|until) there are ([1-9]\d?|[a-z]+) stacks[.!]?$/u.exec(
        countLine.trim().toLowerCase(),
      )?.[1];
    if (!token) return;
    const total = Number(token) || units.indexOf(token);
    if (total < 2 || total > 64) return;
    const blocks = repeatedBlocks(prior.at(-1) ?? "", prior.slice(0, -1));
    if (!blocks) return;
    const zh =
      "一共 " + total + " 摞，每摞 " + blocks.zh + (extra ? "，每摞顶部再向上叠 " + extra.zh : "");
    const en = extra
      ? total +
        " stacks of " +
        blocks.en +
        " each, with " +
        extra.en +
        " stacked on top of each stack"
      : total + " stacks in total, each with " + blocks.en;
    const compact = (s: string) => s.trim().toLowerCase().replace(/[ \t]/gu, "");
    return {
      zh,
      summary: (english: boolean) =>
        english ? "The design has " + en + "." : "方案里" + zh + "。",
      conflicts(reply: string) {
        const line = compact(reply).replace(/[。.！!]$/u, "");
        return (
          line.replace(/^(?:方案里|按方案，|设计里)/u, "") !== compact(zh) &&
          line.replace(/^thedesignhas/u, "") !== compact(en)
        );
      },
    };
  })();
  const otherSideFromMe =
    /^(?:oh[, ]+)?(?:i (?:mean|meant) )?(?:the )?(?:other|opposite) side of where you are(?: (?:right )?now)?[.!?]*$/iu.test(
      message.trim(),
    ) && history.slice(-3).some((s) => /\b(?:blocks?|design|pattern|layout)\b/iu.test(s));
  const bearing = bearingEvidence(referenceLine, beforeReference);
  const chosenOrientation = designOrientation(message, history) ?? stairRelation(message, history);
  const sizeAxis =
    axisPair.test(message.trim()) &&
    /\b\d{1,3}\s*(?:by|[x×])\s*\d{1,3}\b/iu.test(previous) &&
    !/\b(?:screen|monitor|video|camera|resolution)\b/iu.test(previous);
  const substitution =
    !!depletedSupplies(previous) &&
    ((/\b(?:different|another|change|switch|other|instead)\b/iu.test(message) &&
      /\b(?:col+ou?r|materials?|blocks?|planks?)\b/iu.test(message) &&
      /[?？]/u.test(message) &&
      !/\b(?:never|not|don't|can't|shouldn't)\b/iu.test(message)) ||
      /^(?:我)?(?:能|可以)(?:换|改用)(?:成)?(?:别的|其他|不同的)(?:颜色|材料|方块|木板)吗[？?]$/u.test(
        message.trim(),
      ));
  const palette = paletteOrder(message);
  const grouping = groupingAdvice(message, history, shortAck);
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
  const ownerShort = depletedSupplies(message);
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
  // A location question does not release an adjacent suspension constraint.
  // Exclude alternatives, negation, measurements and explicit site choices.
  const asksFloatingSite = (question: string, prior: string) =>
    /^(?:does (?:it matter where(?: in the (?:environment|world))?|(?:the )?(?:location|position|placement) matter)|can (?:it|this|that) go anywhere)\s*\?$/iu.test(
      question.trim(),
    ) &&
    /^(?:it|(?:this|that|the) (?:object|shape|structure|block|figure)) (?:is|will be) (?:floating|suspended|hovering)(?: (?:from the ground|in the air|above the ground))?(?: again)?[.!]?$/iu.test(
      prior.trim(),
    );
  const floatingSite = asksFloatingSite(message, previous);
  // Only follow the adjacent owner question into a measured outline and
  // one acknowledgement. Never infer a noun or a site from bot history.
  const outlineIndex = shortAck ? history.length - 1 : history.length;
  const followsSite =
    (shortAck ? suspendedOutline(previous) : suspended) &&
    asksFloatingSite(history[outlineIndex - 1] ?? "", history[outlineIndex - 2] ?? "");
  const board = /木板|板材|[红橙黄绿青蓝紫黑白灰粉棕褐]色?板|\b(?:boards?|planks?|panels?)\b/iu;
  const siteRule =
    /(?:位置|地点|选址|摆放)(?:是)?(?:由|取决于|要看)(?:周围|周边)?环境(?:决定|确定)?|环境决定(?:位置|地点|选址)|\b(?:(?:position|placement|location|spot|site) (?:depends on|is determined by) (?:the )?(?:environment|surroundings)|(?:environment|surroundings) determines? (?:the )?(?:location|placement|position|site))\b/iu;
  const freeSite =
    /(?:位置|地点|选址)(?:没有|没|无)(?:特别|特殊|具体)?要求|\bno (?:special |specific )?(?:location|placement|site) requirements?\b/iu;
  // Include the owner's immediate description of the object, not older shapes.
  const suspensionIndex = floatingSite ? history.length - 1 : outlineIndex - 2;
  const siteEvidence = [...history.slice(Math.max(0, suspensionIndex - 1)), message].join(" ");
  const unsupportedSiteDetail = (line: string) =>
    !!(floatingSite || followsSite) &&
    line
      .split(/(?<=[。！？.!?])/u)
      .some(
        (part) =>
          !/[?？]$/u.test(part.trim()) &&
          ((board.test(part) && !board.test(siteEvidence)) ||
            (siteRule.test(part) && !siteRule.test(siteEvidence)) ||
            (freeSite.test(part) &&
              !freeSite.test(siteEvidence) &&
              !/位置不限|\b(?:anywhere is fine|any (?:spot|location) works)\b/iu.test(
                siteEvidence,
              ))),
      );
  // A revision to the distance out from a face is not a new top layer.
  const outwardLength =
    /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)(?: blocks?)? out\b/iu;
  const outwardRevision =
    /\b(?:make (?:that|it)|change (?:that|it) to|extend (?:that|it))\b/iu.test(message) &&
    outwardLength.test(message) &&
    !/[?？]|\b(?:not|if|or)\b/iu.test(message) &&
    history.slice(-3).some((s) => outwardLength.test(s));
  // A coloured silhouette can introduce the design after just a greeting.
  // Keep the original letter case and screen the entire adjective phrase.
  const likeness =
    /^(?:it|that|this) looks like an? ([a-z]+(?: [a-z]+)?) ([a-z])(?:,? (and(?: then)?) something else)?[.! ]*$/iu.exec(
      message.trim(),
    );
  const extraPart = !likeness?.[3]
    ? undefined
    : likeness[3].toLowerCase() === "and then"
      ? "next"
      : "also";
  const orderedPart = extraPart === "next";
  const likenessColour = likeness?.[1]?.toLowerCase().replace(/\bgrey\b/u, "gray");
  const tint =
    likenessColour && Object.hasOwn(colours, likenessColour) && /^[A-Z]$/u.test(likeness![2]!)
      ? recalledColour(likenessColour)
      : undefined;
  if (
    !tint &&
    !report &&
    !crossing &&
    !stroke &&
    !figure &&
    !animal &&
    !floor &&
    !coverage &&
    !platform &&
    !suspended &&
    !ends &&
    !pending &&
    !span &&
    !closer &&
    !outline &&
    !ownerShort &&
    !(
      shortAck &&
      /\b(?:stairs?|steps?|blocks?|platforms?|walls?|columns?|towers?)\b/iu.test(referenceLine)
    ) &&
    !substitution &&
    !bearing?.depth &&
    !outwardRevision &&
    !floatingSite &&
    !followsSite &&
    !(restingOnGround && /\bblocks?\b/iu.test(source)) &&
    !stairQuestion &&
    !unchosenAscent &&
    !chosenOrientation &&
    !sizeAxis &&
    !placement &&
    !referenceQuestion &&
    !sameLayout &&
    !currentStack &&
    !pointedStack &&
    !footing &&
    !repeatStack &&
    !stackTotal &&
    !stackCap &&
    !otherSideFromMe &&
    !rings &&
    !connection &&
    !designEdit &&
    !contrast &&
    !increment &&
    !(repeatCount > 0) &&
    !stackSize &&
    !bottomRemoval &&
    !middle &&
    !corners &&
    !centre &&
    !paired &&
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
  const raised = /浮|悬|离地|\b(?:float(?:s|ing)|suspended|hover(?:s|ing)|off the ground)\b/iu;
  const floatingChoice =
    floating.test(message) && /\bor\b/iu.test(message) && /[?？]/u.test(message);
  const floatingPart =
    floatingSite || (floating.test(message) && !/[?？]|\b(?:if|or|not|never|no)\b/iu.test(message));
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
  const orientation = axisPair.test(message.trim())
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
    axisPair.test(message.trim()) &&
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
  const illustration = tint
    ? likeness?.[2]
    : /^(?:it|that|this) looks like an? ([A-Z])[.! ]*$/u.exec(message.trim())?.[1];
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
  const unsignedEdge = unsignedEdgePlacement(message);
  const previousAxisOpen =
    axisPair.test(last.trim()) && !/\b(?:horizontal|vertical)(?:ly)?\b/iu.test(message);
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
    ...(stackCap ? [stackCap.zh + "只描述方案，不声称已经动手。"] : []),
    ...(footing ? [footing.note] : []),
    ...(stackTotal
      ? ["方案里" + stackTotal.zh + "。总数含原来的一摞，不指定新位置，不代表已施工或获准动手。"]
      : []),
    ...(repeatStack
      ? [
          "主人在问是否重复一摞 " +
            repeatStack.zh +
            "。保留颜色和数量，追问新位置以哪块为参照。不能假设地点已知、在原处加高或复述更早任务。",
        ]
      : []),
    ...(otherSideFromMe
      ? [
          "主人纠正了参照。以白百合所在的位置为准，问另一侧以什么为界。不带入旧方块，不承诺移动或摆放。",
        ]
      : []),
    ...(sameLayout
      ? [
          "刚换到" +
            sameLayout.zh +
            "部分，具体位置还没定。问清是叠在原位置上方，还是替换原处的方块。不要判断人物是否移动，也不要声称已经放置。",
        ]
      : []),
    ...(floor ? [floor.note] : []),
    ...(coverage ? [coverage.note] : []),
    ...(platform ? [platform.note] : []),
    ...(animal ? ["玩家说的是设计对象的造型，保留动物名称，不要理解成评价建筑风格。"] : []),
    ...(outline ? ["分清刚才描述的字母轮廓和正在询问的目标形状。不能推断还差多少块。"] : []),
    ...(time ? [time.note] : []),
    ...(crossing ? [crossing.note] : []),
    ...(stroke ? [stroke.note] : []),
    ...(figure ? [figure.note] : []),
    ...(report ? [report.note] : []),
    ...(chosenOrientation ? [chosenOrientation.note] : []),
    ...(placement ? [placement.note] : []),
    ...(rings ? [rings.note] : []),
    ...(connection ? [connection.note] : []),
    ...(designEdit ? [designEdit.note] : []),
    ...(contrast ? [contrast.note] : []),
    ...(increment ? [increment.note] : []),
    ...(unchosenAscent
      ? [
          "最近的台阶方案尚未说明上升方向。请指出这一点，只问往哪边升高，不要从旧结构或自己的回答猜方向。",
        ]
      : []),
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
      ? tint
        ? [
            "主人用带颜色的字母比喻轮廓。保留 " +
              tint.zh +
              "和字母 " +
              illustration +
              (extraPart
                ? "，不假定已经看到或施工。还要提到另有一部分，不猜它的形状、颜色或位置。" +
                  (orderedPart ? "保留先后顺序。" : "没有指定先后顺序。")
                : "，未说明的部分留空，不假定有人弄错或已经看见、施工。"),
          ]
        : ["玩家把外形比作字母 “" + illustration + "”，保留这个比喻，不宣称自己看到了。"]
      : []),
    ...(visualJoke ? ["对方说刚才在开玩笑。接住玩笑，不把它当成新图案或完工。"] : []),
    ...(ownerShort
      ? [
          "玩家明确说自己手头的材料用完了。用 chat 简短回应，保留所说的材料和颜色，用“你”指玩家。不要再问余量或材料，不代为采集或替换。",
        ]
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
    ...(middle ? [middle.note] : []),
    ...(corners ? [corners.note] : []),
    ...(centre ? [centre.note] : []),
    ...(ends ? [ends.note] : []),
    ...(pending ? [pending.note] : []),
    ...(span ? [span.note] : []),
    ...(closer
      ? [
          "主人给出的靠近距离是" +
            closer +
            "格。澄清时也要保留距离，不能把目标的一侧当作绝对位移方向。",
        ]
      : []),
    ...(suspended ? [suspended.note] : []),
    ...(paired ? [paired.note] : []),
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
    // The owner history establishes both operations, never the previous draft.
    continuesAdjustment: pending?.continuesAfter,
    adjustmentLandmark: pending?.target,
    mirroredAdjustment: pending?.mirror === true,
    floorQuestion: floor?.question,
    connectionFollowUp: !!followUp,
    // A true statement about the current position can still miss the
    // owner's question about the constraints on choosing a site.
    siteQuestion: floatingSite,
    // A complete relation can be re-stated without trusting a bad draft.
    explicitRelation:
      rings?.summary ??
      (connection && "singleLine" in connection ? connection.summary : undefined) ??
      (chosenOrientation && "shapeOnly" in chosenOrientation && chosenOrientation.shapeOnly
        ? chosenOrientation.summary
        : undefined),
    outlineAnswer: outline?.forecast
      ? outline.summary
      : centre?.confirmedOutline
        ? centre.summary
        : undefined,
    figureFollowUp: !!figure,
    symbolExample: stroke?.example === true,
    acknowledgedSource: shortAck ? previousDetail : undefined,
    pendingOrientation: (sizeAxis && axisOpen) || !!crossing?.pendingOrientation,
    rank,
    freeDirection,
    facingMiddle,
    objectFace,
    ownerOffer,
    referenceQuestion,
    creditsPlacement: contrast?.creditsAction,
    choiceSummary(en: boolean) {
      if (coverage) return coverage.summary(en);
      if (stackCap) return stackCap.summary(en);
      if (stackTotal) return stackTotal.summary(en);
      if (pending) return pending.question(en);
      if (designEdit && "summary" in designEdit) return designEdit.summary?.(en);
      if (contrast) return contrast.question(en);
      if (pointedStack) return pointedStack.question(en);
      if (footing) return footing.question(en);
      if (repeatStack)
        return en
          ? "Which block marks the new spot for another stack of " + repeatStack.en + "?"
          : "再叠一摞 " + repeatStack.zh + " 的话，新位置以哪块为参照？";
      if (otherSideFromMe)
        return en
          ? "Using my position as the reference, which side is the other side?"
          : "以我所在的位置为准，你说的另一侧是以什么为界？";
      if (closer && flank && landmarkColour)
        return en
          ? "Should this be " +
              closer +
              (closer === 1 ? " block" : " blocks") +
              " closer to the " +
              flank +
              " side of the " +
              landmarkColour.en +
              " part?"
          : "是指朝" + landmarkColour.zh + "部分的" + sideTerm + "侧靠近 " + closer + " 格吗？";
      if (sameLayout)
        return en
          ? "Should the " +
              sameLayout.en +
              " blocks go above the original positions or replace the blocks there?"
          : "设计里，" + sameLayout.zh + "方块要叠在原位置上方，还是替换原来的方块？";
      if (middle) return middle.summary(en);
      if (corners) return corners.summary(en);
      if (centre) return centre.summary(en);
      if (ends) return ends.summary(en);
      if (span) return span.summary(en);
      if (floatingSite)
        return en
          ? "The spot must let it stay suspended. Are there any other location requirements?"
          : "选的位置要能让它保持悬空。除此之外，还有指定的范围吗？";
      if (suspended) return suspended.summary(en);
      if (paired) return paired.summary(en);
      if (animal)
        return en
          ? "Do you mean a " + animal.en + " design?"
          : "你指的是" + animal.zh + "的造型吗？";
      if (outline) return outline.summary(en);
      if (crossing) return crossing.summary(en);
      if (stroke) return stroke.summary(en);
      if (figure) return figure.summary(en);
      if (report) return report.summary(en);
      if (chosenOrientation) return chosenOrientation.summary(en);
      if (placement) return placement.summary(en);
      if (anchored)
        return en
          ? "For the one " +
              anchored.colour +
              " block " +
              anchored.label +
              " in the design, what material do you want?"
          : "方案里" + anchored.location + "的那一个" + anchored.name + "，你想用什么材料？";
      if (rings) return rings.summary(en);
      if (connection) return connection.summary(en);
      if (increment) return increment.summary(en);
      if (unchosenAscent)
        return en
          ? "The direction isn't specified yet. Which way should the stairs rise?"
          : "台阶的上升方向还没定。你想让它往哪边升高？";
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
      if (illustration && tint)
        return en
          ? (extraPart ? "You said it looks like " : "You mean it looks like ") +
              (/^[aeiou]/u.test(tint.en) ? "an " : "a ") +
              tint.en +
              " " +
              illustration +
              (orderedPart
                ? ", followed by something else."
                : extraPart
                  ? " and something else."
                  : ".")
          : "你说它的轮廓像一个" +
              tint.zh +
              "的 " +
              illustration +
              (extraPart ? (orderedPart ? "，接着" : "，") + "还有一部分没细说。" : "。");
      if (illustration)
        return en
          ? "You mean it resembles “" + illustration + "”."
          : "你说它的轮廓像字母“" + illustration + "”。";
      if (visualJoke) return en ? "Ah, I get the letter joke!" : "原来是在拿刚才的字母开玩笑呀。";
      if (ownerShort) return ownerShort.summary(en);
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
    asksMiddleSelection: middle?.asksSelection,
    cornerScope: corners?.summary,
    bottomRemoval,
    // The model can propose a spatial relation in the player's design.
    // Bind the source to the owner turn captured above. A model-written
    // quote would be another claim, not independent attribution.
    layout(subject: string, description: string, en: boolean) {
      if (
        rings?.conflicts(description) ||
        coverage?.conflicts(description) ||
        time?.conflicts(subject) ||
        time?.conflicts(description) ||
        crossing ||
        (followUp && "scoped" in followUp && followUp.conflicts(description)) ||
        stroke?.example ||
        stroke?.conflicts(subject) ||
        stroke?.conflicts(description) ||
        figure?.conflicts(description) ||
        report?.conflicts(description)
      )
        return;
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
        currentStack?.conflicts(detail) ||
        (namedColours.length === 1 && !attributesIn(detail).has(namedColours[0]!.en)) ||
        placement?.conflicts(detail) ||
        unsignedEdge?.conflicts(detail) ||
        (grouping?.transition && grouping.conflicts(detail)) ||
        middle?.conflicts(detail) ||
        ends?.conflicts(detail) ||
        span?.conflicts(detail) ||
        losesCornerSize(detail) ||
        losesOffset(detail) ||
        unsupportedSiteDetail(detail) ||
        suspended?.conflicts(detail) ||
        centre?.conflicts(detail) ||
        paired?.conflicts(detail) ||
        chosenOrientation?.conflicts(detail) ||
        (specified && !specified.preserved(detail)) ||
        !subject.trim() ||
        (!detail.includes(subject.trim()) &&
          !countedGroup &&
          suspended?.label !== subject.trim()) ||
        detail === subject.trim() ||
        /[?？]/u.test(message) ||
        bottomRemoval ||
        /[。！!？?]|已经?|正在|刚刚|刚才|[我你您]们|白百合|主人|承诺|看[见到]|完成|确认|放好|放置了|被|了$|\b(?:already|just|placed|built|done)\b/iu.test(
          detail,
        ) ||
        // Only the fully checked ring-to-ring relationship can use the
        // future tense here. A promise by a player is never a layout.
        (!rings && /\bwill\b/iu.test(detail)) ||
        /[我你您]|\b(?:i|me|you|we|my|your)\b/iu.test(subject)
      )
        return;
      return en ? "In the design, " + detail + "." : "方案里，" + detail + "。";
    },
    edgePlacementDetail(en: boolean) {
      return unsignedEdge?.detail(en);
    },
    sideStackDetail(en: boolean) {
      return currentStack?.detail(en);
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
      if (pending?.conflicts(reply)) return true;
      if (coverage?.conflicts(reply)) return true;
      if (stackCap?.conflicts(reply)) return true;
      if (stackTotal?.conflicts(reply)) return true;
      if (
        sameLayout &&
        (!/[?？]/u.test(reply) ||
          !sameDesignColours(colourCue, reply) ||
          !/位置|摆法|布局|排列|\b(?:positions?|places?|layout|alignment|spots?)\b/iu.test(reply) ||
          /原地|站着|我还在|没动|已放|\b(?:standing|moved|staying|already)\b/iu.test(reply))
      )
        return true;
      if (currentStack?.conflicts(reply)) return true;
      if (pointedStack?.conflicts(reply, point)) return true;
      if (footing?.conflicts(reply)) return true;
      if (
        repeatStack &&
        (!repeatStack.preserved(reply) ||
          !/叠|摞|\bstack\b/iu.test(reply) ||
          // A yes/no question about the old position does not locate the next stack.
          !/(?:哪(?:里|儿|边|侧|一?[处格块]|(?:一?个)?(?:方块|位置|地点|坐标|参照物))|什么(?:位置|地方|方块|坐标|参照)|何处|第几(?:个方)?块|\b(?:where|(?:which|what) (?:block|spot|location|position|side|point|cell|tile|reference))\b)[^。.!！?？\n]*[?？]/iu.test(
            reply,
          ) ||
          /平台|连接|原处|原地|上面|已经|左|右|\b(?:platform|connect|same|already|left|right)\b/iu.test(
            reply,
          ))
      )
        return true;
      if (
        otherSideFromMe &&
        (!/[?？]/u.test(reply) ||
          !/(?:我|白百合)(?:所在|站|的?位置)|\b(?:my position|where i am)\b/iu.test(reply) ||
          !/另一侧|另一边|对面|\b(?:other|opposite) side\b/iu.test(reply) ||
          /(?:你|您|主人)(?:所在|站|的?位置)|\b(?:your position|where you are)\b/iu.test(reply) ||
          blockColours(reply).length > 0)
      )
        return true;
      if (middle?.conflicts(reply) || corners?.conflicts(reply)) return true;
      if (centre?.conflicts(reply)) return true;
      if (span?.conflicts(reply) || ends?.conflicts(reply) || suspended?.conflicts(reply))
        return true;
      if (floor?.conflicts(reply) || platform?.conflicts(reply)) return true;
      if (losesCornerSize(reply)) return true;
      if (losesOffset(reply)) return true;
      if (paired?.conflicts(reply)) return true;
      if (crossing?.conflicts(reply)) return true;
      if (stroke?.conflicts(reply)) return true;
      if (
        animal &&
        (/风格|建筑手法|(?:在|位于)(?:你|您|我|主人)(?:的)?(?:面前|眼前|前方|旁边|身后)|\b(?:style|technique|in front of (?:you|me)|behind (?:you|me))\b/iu.test(
          reply,
        ) ||
          (/^you\b/iu.test(message.trim()) &&
            /(?:主人|你|您)(?:目前|现在|已经)?(?:正在|正|在)(?:建造|制作|搭建|做|搭|设计)|\byou(?:['’]re| are) (?:currently )?(?:building|making|designing)\b/iu.test(
              reply,
            )) ||
          !(reply.includes(animal.zh) || new RegExp("\\b" + animal.en + "\\b", "iu").test(reply)))
      )
        return true;
      if (outline?.conflicts(reply)) return true;
      if (figure?.conflicts(reply)) return true;
      if (time?.conflicts(reply) || report?.conflicts(reply)) return true;
      if (unconfirmedOffset?.(reply)) return true;
      if (placement) {
        // Check the same count and offset for a locally constructed question.
        // Every other wording still needs the full demonstrative check.
        const measured =
          referenceQuestion && reply === referenceQuestion(true)
            ? placement.summary(true)
            : referenceQuestion && reply === referenceQuestion(false)
              ? placement.summary(false)
              : reply;
        if (placement.conflicts(measured)) return true;
      }
      if (chosenOrientation?.conflicts(reply)) return true;
      if (
        axisOpen &&
        sizeAxis &&
        (!leavesOpen(reply, axisWords) ||
          !/未定|没定|还没|尚未|不确定|待定|没说|未选|未决定|not (?:chosen|decided|settled|specified)|still open|undecided/iu.test(
            reply,
          ) ||
          !/竖|纵向|垂直|vertical/iu.test(reply) ||
          !/横|水平|horizontal/iu.test(reply))
      )
        return true;
      if (rings?.conflicts(reply)) return true;
      if (connection?.conflicts(reply)) return true;
      if (designEdit?.conflicts(reply) || contrast?.conflicts(reply)) return true;
      if (increment?.conflicts(reply)) return true;
      if (
        unchosenAscent &&
        (/[东西南北左右](?:方|面|边|侧)|(?:朝|向|往)[东西南北左右]|\b(?:east|west|south|north|left|right)\b/iu.test(
          reply,
        ) ||
          !/未定|未确定|不清楚|还没|没说|尚未|没定|不确定|没提|isn't specified|unclear|unspecified|not (?:set|specified|decided)|undecided|which way/iu.test(
            reply,
          ))
      )
        return true;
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
          sameFacing.test(reply))
      )
        return true;
      if (floatingChoice && !leavesOpen(reply, raised)) return true;
      if (unsupportedSiteDetail(reply)) return true;
      if (floatingPart && !raised.test(reply)) return true;
      if (
        floatingSite &&
        /(?<!不)(?:可以|可|能)(?:放在|摆在|置于|选在)?任(?:意|何)(?:地方|位置|地点|环境)|(?:任意位置|任何地方|哪里|哪儿)都(?:可以|行)|(?:位置|地点|选址)(?:不限|不受限制)|(?:没有|无需|不用|不必|不需)悬空|\b(?:can (?:go|be (?:placed|built)) anywhere|anywhere (?:is fine|works)|any (?:spot|location) (?:is fine|works)|no location restrictions|not (?:floating|suspended))\b/iu.test(
          reply,
        )
      )
        return true;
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
      // Only an owner report in the first person can support a claim about
      // the player's work. "You placed" in an instruction refers to the bot.
      if (shortAck) {
        const reportsWork =
          /\b(?:i|we)(?:['’]ve| have)? (?:just |already )?(?:placed|stacked|built|put|finished|completed|used|added|did)\b|(?:我|我们)(?:刚才|刚刚|已经?)?(?:放了|摆了|搭了|建了|用过|放好|搭好|建好)/iu.test(
            referenceLine,
          ) && !/[?？]|\b(?:if|not|never|whether)\b/iu.test(referenceLine);
        for (const clause of reply.split(/(?<=[。！？.!?；;])/u)) {
          if (/[?？]|如果|假如|建议|可以|\b(?:if|could|should)\b/iu.test(clause)) continue;
          if (
            !reportsWork &&
            /(?:^|[，。！,])\s*(?:你|您|主人)(?:刚才|刚刚|已经?)?(?:把[^，。！？]{1,20}(?:放在|放好|放到|摆在|摆好|叠在|叠好)|(?:放置|摆放|搭建|堆叠|放|摆|搭|铺)(?:了|的|过|好)|用[^，。！？]{1,24}(?:方块|砖块|木板|台阶).{0,28}了)|\byou(?:['’]ve| have)? (?:just |already )?(?:placed|stacked|built|added|used)\b/iu.test(
              clause,
            )
          )
            return true;
          // A correction naming just the reference does not restore an
          // earlier lateral direction from a different part of the design.
          if (
            /\b(?:last|previous) (?:step|block|row|column|layer)\b/iu.test(referenceLine) &&
            !/\b(?:left|right)\b/iu.test(referenceLine) &&
            /(?:向|往|朝)[左右]|[左右](?:边|侧|方)|\b(?:left|right)\b/iu.test(clause)
          )
            return true;
        }
      }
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
      if (
        tint &&
        illustration &&
        (!sameDesignColours(tint.en, reply) ||
          !keepsUnnamedPart(reply, illustration, tint, extraPart) ||
          !/像|形似|类似|\b(?:like|resembles?|shaped)\b/iu.test(reply) ||
          /弄错|搞错|误解|理解错|听错|我的错|抱歉|对不起|我看见|我看到|\b(?:sorry|my fault|my mistake|mistaken|misunderstood|got it wrong|i (?:can )?see)\b/iu.test(
            reply,
          ) ||
          Array.from(reply.matchAll(/(?<![a-zA-Z])[A-Z](?![a-zA-Z])/gu)).some(
            (m) => m[0] !== illustration && m[0] !== "I" && m[0] !== "A",
          ))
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
      if (ownerShort && !ownerShort.keeps(reply)) return true;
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
      if (specified && !specified.preserved(reply) && !singularSide?.singularQuestion(reply))
        return true;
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
        !(middle?.asksSelection(reply) && /\btak(?:e|en) (?:out|away)\b/iu.test(reply)) &&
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
      // A stated design goal can compare its intended outline to a letter.
      // Keep the rest of the answer subject to the observation/agency check.
      const described =
        glyph &&
        /^方案里，/u.test(reply) &&
        /\bso (?:it|this|that) looks? like (?:an? )?["'“‘][a-z]["'”’][.! ]*$/iu.test(message) &&
        !/\b(?:not|never|if|or)\b|[?？]/iu.test(message)
          ? reply.replace(
              /，使(?:整体|图案|轮廓)看起来像(?:一个|字母)?\s*["'“‘]([a-z])["'”’]。?$/iu,
              (match, target) => (target === glyph ? "" : match),
            )
          : reply;
      if (
        !/如果|假如|未能|无法|不能|没有|还没|不确定|你说|您说|你提到|[?？]/u.test(reply) &&
        /被(?:移除|拿走|放置|打破|挖掉|删除|拆除)了|(?:我|我们)(?:是)?在(?:在)?[^，。？！]{0,28}(?:搭建|建造|放置|摆放)|(?:我|我们)继续[^，。！？]{0,20}(?:放置|搭建|建造|摆放)|(?:看起来|看上去)(?:是|在|像|很)|(?:你|您)(?:没(?:有)?|已经?)?猜对/u.test(
          described,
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
      if (unsignedEdge?.conflicts(reply)) return true;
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
