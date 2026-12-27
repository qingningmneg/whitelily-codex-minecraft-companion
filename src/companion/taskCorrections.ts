import type { TaskBudgetSnapshot, TaskLimits } from "../safety/taskBudget.js";
import { requiresWalking } from "./ownerRecall.js";
import type { Vec3 } from "../domain/types.js";

/** A single owner-specified endpoint is a completion condition, never an action grant. */
export function explicitWalkDestination(text: string): Readonly<Vec3> | undefined {
  if (/[\r\n]/u.test(text)) return undefined;
  const line = text.normalize("NFKC").replace(/−/gu, "-").trim().replace(/\s+/gu, " ");
  const command =
    /^(?:请你?|你)?(?:(?:不要|别|不许|禁止)传送\s*,?\s*)?(?:只需?|仅)?(?:走|走路|步行|徒步)到\s*(?:坐标\s*[:为是]?\s*)?(.+?)\s*(?:附近|就行|即可|就好)?(?:\s*,?\s*(?:别|不要|不许|禁止|勿)(?:挖掘?|采集?|收割|传送))?[。.!]*$/u.exec(
      line,
    );
  if (!command) return undefined;
  const coords = command[1]!.replace(/^\((.*)\)$/u, "$1").trim();
  const match =
    /^(?:x\s*[:=]\s*)?([+-]?\d+(?:\.\d+)?)(?:\s*[,、]\s*|\s+)(?:y\s*[:=]\s*)?([+-]?\d+(?:\.\d+)?)(?:\s*[,、]\s*|\s+)(?:z\s*[:=]\s*)?([+-]?\d+(?:\.\d+)?)$/iu.exec(
      coords,
    );
  if (!match) return undefined;
  const x = Number(match[1]),
    y = Number(match[2]),
    z = Number(match[3]);
  if (![x, y, z].every(Number.isFinite)) return undefined;
  return Object.freeze({ x, y, z });
}

/** Match the ordinary mineflayer GoalNear(x,y,z,1) block-cell predicate. */
export function atWalkDestination(position: Vec3, target: Readonly<Vec3>): boolean {
  if (![position.x, position.y, position.z].every(Number.isFinite)) return false;
  return (
    Math.hypot(
      Math.floor(position.x) - Math.floor(target.x),
      Math.floor(position.y) - Math.floor(target.y),
      Math.floor(position.z) - Math.floor(target.z),
    ) <= 1
  );
}

// Only direct questions about the last walk. Leave other destinations,
// greetings about arriving home, stories and quoted speech to normal chat.
export function asksWalkArrival(text: string): boolean {
  if (text.length > 80 || /[\r\n]/u.test(text)) return false;
  const line = text
    .normalize("NFKC")
    .replace(/[ \t]/gu, "")
    .replace(/^(?:白百合,?)?(?:刚才我?让你(?:步行|走)(?:去|到)?的(?:地方|位置|地点),?)?/u, "");
  return /^你?(?:现在|已经)?(?:走到|到达|抵达|到)(?:(?:刚才)?(?:指定的?|的|那个)?(?:位置|地方|地点|目的地|目标点|目标位置|目标地点)|那里|那儿)?了?(?:吗|没(?:有)?)\?*$/u.test(
    line,
  );
}

export function claimsArrival(text: string): boolean {
  return /(?:已(?:经)?|刚刚?|终于|成功)(?:走|来|赶|跑)?(?:到|抵达)|(?:我|^|[，,。.!！\s])(?:走|来|赶|跑)?(?:到了|到啦|到咯|抵达了|到位了|到达了)|(?:已经?|现在就?)在(?:指定|目标|目的地)|\b(?:arrived|reached|i(?:'m| am) here)\b/iu.test(
    text,
  );
}

export interface TaskConstraints {
  goalId: string;
  sourceTurn: number;
  walkOnly: boolean;
  readonly walkDestination?: Readonly<Vec3>;
  noHarvest: boolean;
  expiresAt: number;
  remaining: TaskLimits;
}
export type Restrictions = Pick<TaskConstraints, "walkOnly" | "noHarvest" | "walkDestination">;

// Only a direct withdrawal can discard a parent. This check never selects
// the next goal, adds permissions or grants an action to a model proposal.
export function goalWithdrawal(text: string): "stop" | "with_followup" | undefined {
  const line = text
    .normalize("NFKC")
    .trim()
    .replace(/[ \t]+/gu, "");
  if (/[\r\n“”「」"'?]|^(?:如果|假如|假设|要是|比如)|(?:他说|她说|听说|开玩笑)/u.test(line)) return;
  const stop =
    /^(?:请)?(?:取消|放弃|终止|停下|停止)(?:原来|之前|刚才|先前|上一个|原|旧|当前)的?(?:任务|目标|计划|工作)[吧了]?(?:[,.。!]+|$)/u.exec(
      line,
    );
  if (stop) return stop[0] === line ? "stop" : "with_followup";
  if (
    /^(?:(?:不要|不用|别再|不再)[\p{Script=Han}\d]{1,24}|[\p{Script=Han}\d]{1,24}(?:不要|不找|不做|不采|不用))了[,。]?(?:改(?:找|成|为|去|做|拿|采)|换(?:成|做|找|个|为)|转而)/u.test(
      line,
    )
  )
    return "with_followup";
}

export function restrictions(
  text: string,
  proposal?: { walkOnly?: boolean | undefined; noHarvest?: boolean | undefined },
): Restrictions {
  const walkDestination = explicitWalkDestination(text);
  return {
    ...(walkDestination ? { walkDestination } : {}),
    walkOnly: proposal?.walkOnly === true || requiresWalking(text) || /只走|走过去/u.test(text),
    noHarvest:
      proposal?.noHarvest === true ||
      /(?:^|[，,。])\s*(?:先)?只(?:看|观察)(?:一下|就好|即可)?\s*(?:[，,。!！]|$)/u.test(text) ||
      /(?:不要|禁止|不许|别|勿|严禁|不准|不能|不)[再去给我]*[采收挖割掘摘]|只看不动/u.test(text),
  };
}
export function isHarvestAction(kind: string): boolean {
  return ["harvest_crop", "dig_block", "collect_dropped"].includes(kind);
}
export function allowedByRestrictions(kind: string, policy?: Restrictions): boolean {
  return !policy?.noHarvest || !isHarvestAction(kind);
}
export function narrow(a: TaskConstraints, b: TaskConstraints): TaskConstraints {
  if (a.goalId !== b.goalId) throw new Error("Task constraint scope mismatch");
  const remaining = { ...a.remaining };
  const walkDestination = b.walkDestination ?? a.walkDestination;
  for (const key of Object.keys(remaining) as (keyof TaskLimits)[])
    remaining[key] = Math.min(remaining[key], b.remaining[key]);
  return {
    goalId: a.goalId,
    sourceTurn: Math.max(a.sourceTurn, b.sourceTurn),
    ...(walkDestination ? { walkDestination } : {}),
    walkOnly: a.walkOnly || b.walkOnly,
    noHarvest: a.noHarvest || b.noHarvest,
    expiresAt: Math.min(a.expiresAt, b.expiresAt),
    remaining,
  };
}
export function remainingConstraints(
  a: TaskConstraints,
  budget: TaskBudgetSnapshot,
  now: number,
): TaskConstraints | null {
  const limits = budget.limits;
  if (
    !budget.active ||
    budget.startedAt === null ||
    now < budget.startedAt ||
    !Number.isFinite(now) ||
    a.expiresAt <= now ||
    budget.toolCalls >= limits.maxToolCalls
  )
    return null;
  return narrow(a, {
    ...a,
    remaining: {
      maxToolCalls: limits.maxToolCalls - budget.toolCalls,
      maxDurationMs: a.expiresAt - now,
      maxBlockChanges: Math.max(0, limits.maxBlockChanges - budget.blockChanges),
      maxHorizontalTravel: Math.max(0, limits.maxHorizontalTravel - budget.horizontalTravel),
      maxDangerousOperations: Math.max(
        0,
        limits.maxDangerousOperations - budget.dangerousOperations,
      ),
    },
  });
}

// A model can propose a count. Only the owner's explicit, standalone correction can authorize it.
export function countInstruction(text: string): { count: number; additional: boolean } | null {
  const match =
    /^(?:请|那)?(改成?|改为|只要|总共|一共|再要|再拿|再找|再来|再采|追加)(?:总共|一共)?([0-9]{1,2}|[一二两三四五六七八九十]{1,3})(?:个|份|块|件|枚)?(?:就好|吧|就行|即可)?[。!！]*$/u.exec(
      text.normalize("NFKC").replaceAll(" ", "").trim(),
    );
  if (!match) return null;
  const token = match[2]!.replace("两", "二");
  const digit = (s: string) => "零一二三四五六七八九".indexOf(s);
  let count = Number(token);
  if (!Number.isInteger(count)) {
    const parts = token.split("十");
    if (parts.length > 2 || parts.some((p) => p.length > 1)) return null;
    count =
      parts.length === 1 ? digit(token) : (parts[0] ? digit(parts[0]) : 1) * 10 + digit(parts[1]!);
  }
  if (count < 1 || count > 64) return null;
  return { count, additional: /^(再|追加)/u.test(match[1]!) };
}

export function revisedCount(
  text: string,
  proposed: number,
  held: number | undefined,
): { total: number; additionalCount: number } | null {
  if (held === undefined || !Number.isSafeInteger(held) || held < 0) return null;
  const instruction = countInstruction(text);
  if (!instruction || instruction.count !== proposed) return null;
  const total = instruction.additional ? held + instruction.count : instruction.count;
  return total <= 64 ? { total, additionalCount: Math.max(0, total - held) } : null;
}
