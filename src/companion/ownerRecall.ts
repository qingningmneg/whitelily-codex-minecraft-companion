import type { ActionResult } from "../actions/actionExecutor.js";

// Only an entire, affirmative instruction from the already authenticated owner.
// Never pass owner text, a selector or model output to the command writer.
export function isOwnerRecall(text: string): boolean {
  if (/[\r\n]/u.test(text)) return false;
  const line = text.trim();
  if (/^!tp$/i.test(line)) return true;
  return /^(?:(?:白百合|WhiteLily)[，,、 ]*)?(?:你|请你?)?(?:快点?|赶紧|马上|现在|直接)?(?:过来|回来|来我(?:这儿?|这里|身边)|回到我(?:这儿?|这里|身边)|脱困|(?:传送|瞬移|tp)(?:过来|回来|到我(?:这儿?|这里|身边|旁边)))(?:吧|呀|啊|啦)?[！!。]*$/iu.test(
    line,
  );
}

export function requiresWalking(text: string): boolean {
  return /步行|徒步|走(?:路|着|过来|回来|回去|到)|(?:禁止|别|不|拒绝|严禁|无需|勿)[^，。！？,\n]{0,12}(?:传送|瞬移|tp)/iu.test(
    text,
  );
}

export class NavigationFailures {
  private previous: string | undefined;

  observe(lease: string, result: ActionResult): boolean {
    // A travel approval is a pause before dispatch, not a completed navigation attempt.
    if (result.status === "confirmation_required") return false;
    const failed =
      result.status === "failed" &&
      /^(?:NoPath: No path to the goal!|Timeout: Took too? long to decide path to goal!|(?:Error: )?(?:no dry walking route within the allowed detour|route left the permitted corridor or made no progress|action timed out)|NavigationArrivalNotConfirmed: navigation completed without a confirmed arrival(?: \([^\n]*\))?)$/u.test(
        result.reason,
      );
    const consecutive = failed && this.previous === lease;
    this.previous = failed && !consecutive ? lease : undefined;
    return consecutive;
  }
}

export function recallFailureMessage(error: unknown): string {
  switch (error instanceof Error ? error.message : "") {
    case "ACTION_CLEANUP_PENDING":
      return "上一个动作还没确认停止，这次没有发起传送。请稍后再叫我。";
    case "OWNER_TELEPORT_OFFLINE":
      return "我没在在线玩家里找到你，暂时无法传送。";
    case "OWNER_TELEPORT_DENIED":
      return "服务器没有给我传送权限，请检查局域网是否允许命令。";
    case "OWNER_TELEPORT_UNAVAILABLE":
      return "当前连接无法验证本地存档或主人，暂时不能传送。";
    case "OWNER_TELEPORT_STALE":
      return "连接或主人信息变了，这次传送没有确认。";
    default:
      return "我还没确认传送结果，先停在原地。";
  }
}
