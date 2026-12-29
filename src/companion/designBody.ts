const names = { duck: "鸭", chicken: "鸡", bird: "鸟", penguin: "企鹅", dragon: "龙" };
export type DesignAnimal = keyof typeof names;

// A skipped question or paired label can maintain continuity without
// retaining its words. Unrelated questions terminate the earlier subject.
const placement = new Set(
  (
    "a an the on in for of at from to and or with up down over under by off it it's " +
    "now start pick place build add make put go more another same other whole end side sides " +
    "base platform corners corner slab square flat top filled short long tall high wide " +
    "one two three four five six seven eight nine ten block blocks left right front back " +
    "toward towards you me closer near farther outward inward above below edge edges " +
    "neck head wings wing tail beak yellow purple green red blue orange white black " +
    "pink brown gray grey cyan lime magenta light dark good nice yes no that's ok okay but"
  ).split(" "),
);
export function continuesShape(line: string) {
  return line
    .toLowerCase()
    .replaceAll("’", "'")
    .split(/[ ,.!?／/]+/u)
    .every((token) => !token || placement.has(token) || /^\d{1,2}(?:[x×]\d{1,2})?$/u.test(token));
}

export function animalIntroduction(line: string) {
  const match =
    /^(?:you|we|i)(?:['’](?:re|m)| (?:are|am)) (?:building|making|designing) (?:like )?(?:a |an )?(duck|chicken|bird|penguin|dragon)(?: thing| model| statue)?[.! ]*$/iu.exec(
      line,
    );
  if (!match) return;
  const en = match[1]!.toLowerCase() as DesignAnimal;
  return { en, zh: names[en] };
}

// Derive only a bounded label from screened owner statements in one design.
export function designAnimal(lines: readonly string[]): DesignAnimal | undefined {
  const parts = /\b(?:neck|wings?|tail|beak|head)\b/iu;
  const partIndex = lines.findLastIndex((line) => parts.test(line));
  if (partIndex < 0 || partIndex < lines.length - 6) return;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    const match = animalIntroduction(line);
    if (match) return i < partIndex ? match.en : undefined;
    // Only the final correction can extend the critique by one turn.
    if (i === lines.length - 1 && critique.test(lines[i - 1] ?? "") && correctedSize(line))
      continue;
    if (!continuesShape(line) && !critique.test(line)) return;
  }
}

const critique =
  /^(?:(?:good|ok(?:ay)?|nice)[, ]+(?:but )?)?(?:(?:you made )?(?:the|your) body(?: is| looks)?|(?:the|your) body['’]s) (?:a bit )?too (long|short|wide|narrow)[.! ]*$/iu;
const adjectives = { long: "长", short: "短", wide: "宽", narrow: "窄" };
function correctedSize(owner: string) {
  const dims =
    /^(?:it['’]s |it is )?([1-9]\d?) *[x×] *([1-9]\d?),? not ([1-9]\d?) *[x×] *([1-9]\d?)[.! ]*$/iu.exec(
      owner.trim(),
    );
  if (!dims) return;
  const right = dims[1] + "×" + dims[2],
    wrong = dims[3] + "×" + dims[4];
  if (right === wrong) return;
  return { right, wrong };
}

export function bodyFeedback(
  animal: DesignAnimal,
  owner: string,
  prior: string,
  last: string,
  en: boolean,
) {
  const property = critique.exec(owner.trim())?.[1]?.toLowerCase() as
    keyof typeof adjectives | undefined;
  const noun = names[animal];
  const body = animal === "duck" ? "鸭身" : noun + "的身体";
  const subject = en ? "The " + animal + "'s body" : body;
  const zh = "(?:小?" + noun + (animal === "duck" ? "子?" : "") + "的?(?:身体|身子|躯干|身))";
  const prefix = en
    ? "^(?:(?:okay|got it|right),? )?the " + animal + "(?:['’]s)? body "
    : "^(?:(?:好的|明白了|对|嗯|确实)[，。])?(?:方案里，?)?" + zh;
  if (property) {
    const adj = adjectives[property];
    return {
      fallback: en
        ? subject + " is too " + property + "."
        : "明白了，" + body + "太" + adj + "了。",
      valid: new RegExp(
        prefix +
          (en
            ? "(?:is|looks) (?:a bit )?too " + property + "[.!]?$"
            : "(?:看起来|确实)?(?:有点)?(?:太|过|偏)" + adj + "了?[。！]?$"),
        "iu",
      ),
    };
  }
  if (
    !critique.test(prior.trim()) ||
    !new RegExp(zh + "|\\b" + animal + "(?:['’]s)? body\\b", "iu").test(last)
  )
    return;
  const size = correctedSize(owner);
  if (!size) return;
  const { right, wrong } = size;
  const pattern = (n: string) => n.replace("×", " *[x×] *");
  return {
    confirmation: {
      fallback: en ? "Got it, " + right + "." : "嗯，" + body + "是" + right + "。",
      valid: new RegExp(
        (en
          ? "^(?:okay|got it|right),? (?:the " + animal + "(?:['’]s)? body (?:is|should be) )?"
          : "^(?:好的|明白了|对|嗯|好)[，。](?:" + zh + "(?:的尺寸)?(?:应该|应)?是 *)?") +
          pattern(right) +
          "[。.!！]?$",
        "iu",
      ),
    },
    fallback: en
      ? subject + " should be " + right + ", not " + wrong + "."
      : body + "的尺寸是" + right + "，不是" + wrong + "。",
    valid: new RegExp(
      prefix +
        (en ? "(?:is|should be) " : "(?:的尺寸)?(?:应该|应)?是 *") +
        pattern(right) +
        (en ? ",? not " : " *，不是 *") +
        pattern(wrong) +
        "[。.!]?$",
      "iu",
    ),
  };
}
