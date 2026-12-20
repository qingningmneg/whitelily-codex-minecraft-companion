import type { Vec3 } from "../domain/types.js";

export type CutTarget = { position: Vec3; blockName: string };
export type CutDecision = "allowed" | "denied" | "changed" | "timeout";
type Preview = { refresh(): boolean; clear(): void };
type Port = { beginBreakPreview?(blocks: readonly CutTarget[]): Preview | undefined };
const species: Record<string, string> = {
  oak: "橡树",
  spruce: "云杉",
  birch: "白桦树",
  jungle: "丛林树",
  acacia: "金合欢树",
  dark_oak: "深色橡树",
  cherry: "樱花树",
  pale_oak: "苍白橡树",
};

const trunkYes =
  /^(?:(?:嗯|是的?|对的?|就是这棵|就这棵|是这棵|确认|可以|同意|行|好[的呀]?)[，, ]?)?(?:砍(?:掉|了)?(?:这棵树?)?|动手|开始砍|继续砍|砍树|是这棵|就这棵|就砍这棵)[吧呀啊啦]?$/u;
const leavesYes =
  /^(?:(?:嗯|是的?|对的?|确认|可以|同意|行|好[的呀]?)[，, ]?)?清(?:开|理)树叶[吧呀啊啦]?$/u;
const assent = /^(?:是的?|对的?|确认|可以|同意|行|好[的呀]?)[吧呀啊]?$/u;
const selectTree = /^(?:就是这棵|是这棵树)[吧呀啊]?$/u;
const no =
  /^(?:不是(?:这棵树?)?|不对|换一棵|别动|不行|不用了?|不|取消|算了|停下?|停止|先?(?:不|别|不要)(?:砍|动|清理|破坏|砍树)?了?)[吧呀啊]?$/u;

/** One live owner reply, bound to a specific inspected group. No model callbacks. */
export class LoggingConsent {
  private pending:
    { leaves: boolean; answer: (yes: boolean) => boolean; close: () => void } | undefined;
  get waiting() {
    return !!this.pending;
  }
  answer(text: string): boolean {
    if (!this.pending || text.length > 32 || /[\p{Cc}\u2028\u2029]/u.test(text)) return false;
    const line = text.trim().replace(/[!！。]+$/u, "");
    if (no.test(line)) return this.pending.answer(false);
    if (
      assent.test(line) ||
      (this.pending.leaves ? leavesYes.test(line) : trunkYes.test(line) || selectTree.test(line))
    )
      return this.pending.answer(true);
    return false;
  }
  cancel() {
    this.pending?.close();
  }
  async ask(
    port: Port,
    blocks: readonly CutTarget[],
    signal: AbortSignal,
    current: () => boolean,
    say: (text: string) => Promise<void>,
  ): Promise<CutDecision> {
    const first = blocks[0];
    if (!first || signal.aborted || !current() || this.pending) return "changed";
    const leaves = first.blockName.endsWith("_leaves");
    const name = species[first.blockName.replace(/_(?:log|leaves)$/u, "")] ?? "树";
    const question = leaves
      ? "还需要单独清开这 " + blocks.length + " 格树叶。看清紫色标记后，回复“清开树叶”或“取消”。"
      : "要我砍掉这棵" +
        name +
        "的 " +
        blocks.length +
        " 格原木吗？看清紫色标记后，回复“砍吧”或“不是这棵”。";
    let preview: Preview | undefined;
    try {
      preview = port.beginBreakPreview?.(blocks);
    } catch {
      return "changed";
    }
    if (!preview) return "changed";
    const visual = preview;
    return new Promise<CutDecision>((resolve) => {
      let ready = false,
        closed = false;
      const deadline = Date.now() + 45_000;
      const finish = (result: CutDecision) => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        clearInterval(heartbeat);
        signal.removeEventListener("abort", stop);
        if (this.pending === entry) this.pending = undefined;
        try {
          visual.clear();
        } catch {
          /* Display failure never grants permission. */
        }
        resolve(result);
      };
      const stop = () => finish("changed");
      const refresh = () => {
        try {
          if (Date.now() >= deadline) finish("timeout");
          else if (signal.aborted || !current() || !visual.refresh()) stop();
        } catch {
          stop();
        }
      };
      const entry = {
        leaves,
        close: stop,
        answer: (approved: boolean) => {
          if (closed || !ready) return false;
          if (approved) refresh();
          finish(approved ? "allowed" : "denied");
          return true;
        },
      };
      const timer = setTimeout(() => finish("timeout"), 45_000);
      const heartbeat = setInterval(refresh, 2000);
      this.pending = entry;
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) return stop();
      try {
        void say(question + "45 秒内不回复我就停下。").then(() => {
          ready = true;
        }, stop);
      } catch {
        stop();
      }
    });
  }
}
