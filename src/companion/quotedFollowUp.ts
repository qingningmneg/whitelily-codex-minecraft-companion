import { parseLocalCommand } from "../commands/commandParser.js";
import { isHarvestWithdrawal } from "./localOwnerRoute.js";
import type { RecentDialogueLine } from "./recentDialogue.js";

/** Only an owner explicitly introducing the next utterance, not a past or hypothetical quote. */
export function announcesNextQuote(text: string): boolean {
  const line = text.normalize("NFKC").replace(/[ \t]+/gu, "");
  if (/^[!/]/u.test(line)) return false;
  const lead =
    /(?:^|[,。!;])(?:我(?:说的|发的)?)?(?:下(?:一|面这|面一)?(?:句|条)(?:话|消息)?|接下来这(?:句|条)(?:话|消息)?)/u.exec(
      line,
    );
  if (!lead) return false;
  const tail = line.slice(lead.index + lead[0].length);
  if (/[?吗“「"]|:.+|(?:请你|你要|让你)(?:现在)?照做/u.test(tail)) return false;
  return /^(?:我)?(?:只(?:是|会|想|要)?|就是|是|会|想|要)?(?:在|给你)?(?:照原样|原样|原封不动地?)?(?:转述|复述|引用|转达|照念|念一下|念一遍)|^(?:只是|是|就是)?(?:他|她|他们|她们|别人|队友|朋友|村民|旅客)(?:说的|的)?原话/u.test(
    tail,
  );
}

// These controls can only reduce authority. Never bypass their ordinary handlers.
export function isQuoteSafetyControl(text: string): boolean {
  const command = parseLocalCommand(text);
  return (
    command?.kind === "stop" ||
    command?.kind === "pause" ||
    command?.kind === "deny" ||
    text.trim() === "!survival off" ||
    isHarvestWithdrawal(text)
  );
}

export function isQuotedFollowUp(
  recent: readonly RecentDialogueLine[] | undefined,
  text: string,
): boolean {
  if (!recent || isQuoteSafetyControl(text)) return false;
  let pending = false;
  for (const entry of recent) {
    if (entry.role === "owner") pending = !pending && announcesNextQuote(entry.text);
  }
  return pending;
}
