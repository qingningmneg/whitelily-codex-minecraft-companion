import { isOwnerRecall } from "./ownerRecall.js";
import { parseLocalResourceSearch, type LocalResourceSearch } from "./localResourceSearch.js";

export function isHarvestWithdrawal(text: string): boolean {
  return !/[\r\n]/u.test(text) && /^(?:别采了|不要再采了|停止采集)[。！!]?$/u.test(text.trim());
}

export function isAutonomyCommand(text: string): boolean {
  return /^!(?:survival|scout)\b/iu.test(text.trim());
}

export type GazeMode = "once" | "track" | "stop";

export function ownerGazeCommand(text: string): GazeMode | undefined {
  if (text.length > 64 || /[\r\n\p{Cc}]/u.test(text)) return;
  const line = text
    .trim()
    .replace(/^(?:白百合|WhiteLily)[，,、 ]*/iu, "")
    .replace(/ +/gu, "")
    .replace(/[。！!]+$/u, "")
    .replace(/(?:吧|啊|呀|啦|呗)$/u, "")
    .replace(/^(?:请你?|你)/u, "")
    .replace(/^(?:能不能|能|可不可以|可以)(.+?)吗[?？]?$/u, "$1");
  if (
    /^(?:(?:别|不要|不用|不必)(?:再)?(?:一直)?(?:看|望|盯|注视)(?:着|向)?我(?:了)?|(?:别|不用|不要)看了|停止(?:看我|看着我|注视|盯着我))$/u.test(
      line,
    )
  )
    return "stop";
  const direct = line.replace(
    /^(?:快点?|现在|先|给我)?(?:抬起?头(?:来)?|转过(?:身)?来|转头|转身)?[，,]?/u,
    "",
  );
  if (/^(?:看看我|看(?:一下|一眼)我|看我(?:一下|一眼))$/u.test(direct)) return "once";
  if (
    /^(?:一直|就|继续|好好)?(?:看着|看向|看|望着|望向|盯着|注视着?|面向|面对|朝向|对着)我(?:的(?:眼睛|脸))?(?:说话)?$/u.test(
      direct,
    ) ||
    /^(?:朝|向)我(?:这边)?看$/u.test(direct)
  )
    return "track";
}

export type LocalRequest =
  | { kind: "recall" }
  | { kind: "gaze"; mode: GazeMode }
  | { kind: "search"; query: LocalResourceSearch };
export interface LocalStamp {
  readonly generation: number;
  readonly worldGeneration: number;
  readonly ownerRevision: number;
  readonly sequence: number;
  readonly owner: string;
  readonly degraded: boolean;
}

export function classifyLocalRequest(text: string): LocalRequest | null {
  if (/[\r\n]/u.test(text)) return null;
  if (isOwnerRecall(text)) return { kind: "recall" };
  const mode = ownerGazeCommand(text);
  if (mode) return { kind: "gaze", mode };
  const query = parseLocalResourceSearch(text);
  return query ? { kind: "search", query } : null;
}
