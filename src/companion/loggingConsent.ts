import type { Vec3 } from "../domain/types.js";
import {
  isOreRevealTenths,
  isOreReviewOptions,
  type OreReviewOptions,
} from "../minecraft/orePreviewTiming.js";
import type { MinecraftPort } from "../minecraft/minecraftPort.js";
import type { OreReview } from "../minecraft/oreReview.js";

export type CutTarget = { position: Vec3; blockName: string };
export type WorkshopSite = "bench" | "shelter" | "raise" | "recover";
type WorkshopQuestion = WorkshopSite | "detour";
export type DetourRequest = (at: Vec3, current: () => boolean) => Promise<CutDecision>;
export const workshopPhrase: Readonly<Record<WorkshopQuestion, string>> = Object.freeze({
  bench: "同意工作台",
  shelter: "同意临时屋",
  raise: "同意搭掩体",
  recover: "同意拆掩体",
  detour: "同意绕行拾取",
});
export type CutDecision =
  "allowed" | "denied" | "changed" | "timeout" | "unavailable" | "unsafe" | "population";
type Preview = { refresh(): boolean; clear(): void };
type Port = {
  beginOreReview?: MinecraftPort["beginOreReview"];
  beginBreakPreview?(blocks: readonly CutTarget[], oreRevealTenths?: number): Preview | undefined;
};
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
const oreYes =
  /^(?:(?:好[的呀]?|确认|同意|可以|行|嗯|对)[，, ]?)?(?:(?:你)?(?:已经)?(?:可以)?(?:开始)?挖(?:掉)?(?:这(?:一)?块(?:矿石?)?)?了?|就(?:是)?这块|动手)[吧呀啊啦]?$/u;
const oreNo =
  /^(?:不是这块|换一块|别挖了?|不要挖了?|不挖了?|先别挖了?|取消挖矿|停止挖矿|这批不挖|不挖这批|这批先别挖|这些不挖)[吧呀啊]?$/u;
const batchYes =
  /^(?:(?:可以|好的?|行|同意|确认)[，, ]?)?(?:(?:就|把)?(?:这一?批|这些)(?:矿石?)?(?:都|也|全)?挖(?:掉)?|(?:都|全部|全)?挖(?:掉)?(?:这一?批|这些)(?:矿石?)?|都挖|全挖|全部挖|继续挖)[吧啊呀啦]?$/u;
const no =
  /^(?:不是(?:这棵树?)?|不对|换一棵|别动|不行|不用了?|不|取消|算了|停下?|停止|先?(?:不|别|不要)(?:砍|动|清理|破坏|砍树)?了?)[吧呀啊]?$/u;

/** One live owner reply, bound to a specific inspected group. No model callbacks. */
export class LoggingConsent {
  private pending:
    | {
        journey: "road" | "invite" | undefined;
        workshop: WorkshopQuestion | undefined;
        leaves: boolean;
        ore: boolean;
        multiple: boolean;
        noteFrozenThreat: (owner: AbortSignal) => boolean;
        answer: (yes: boolean) => boolean;
        close: () => void;
      }
    | undefined;
  get waiting() {
    return !!this.pending;
  }
  get waitingForJourney() {
    return this.pending?.journey;
  }
  get waitingForWorkshop() {
    return this.pending?.workshop;
  }
  get waitingForOre() {
    return this.pending?.ore === true;
  }
  noteFrozenThreat(owner: AbortSignal) {
    return this.pending?.noteFrozenThreat(owner) ?? false;
  }
  answer(text: string, source?: "game" | "desktop"): boolean {
    if (!this.pending || text.length > 32 || /[\p{Cc}\u2028\u2029]/u.test(text)) return false;
    const line = text.trim().replace(/[!！。]+$/u, "");
    if (no.test(line) || (this.pending.ore && (oreNo.test(line) || /^cancel$/iu.test(line))))
      return this.pending.answer(false);
    if (this.pending.workshop) {
      // Neither general assent nor a logging permit can approve a structure.
      if (this.pending.workshop === "detour" && source !== "game") return false;
      const phrase = workshopPhrase[this.pending.workshop];
      return line === phrase && this.pending.answer(true);
    }
    if (this.pending.journey) {
      if (
        assent.test(line) ||
        (this.pending.journey === "road"
          ? /^(?:修路|挖吧|开始修路|同意修路|挖开吧)$/u
          : /^(?:走吧|去吧|出发吧?|带我去吧?|牵手吧?|继续带路|继续走吧?)$/u
        ).test(line)
      )
        return this.pending.answer(true);
      if (/^(?:不要|不去|别挖|不修|别修|不走)了?$/u.test(line)) return this.pending.answer(false);
      return false;
    }
    if (
      assent.test(line) ||
      (this.pending.ore
        ? /^dig this batch$/iu.test(line) ||
          batchYes.test(line) ||
          (oreYes.test(line) && !(this.pending.multiple && line.includes("块")))
        : this.pending.leaves
          ? leavesYes.test(line)
          : trunkYes.test(line) || selectTree.test(line))
    )
      return this.pending.answer(true);
    return false;
  }
  cancel() {
    this.pending?.close();
  }
  // An additional owner decision, never implied by any workshop approval.
  askDetour(signal: AbortSignal, current: () => boolean, say: (line: string) => Promise<void>) {
    const question =
      "有根原木卡在柱子那边，我在这儿够不到。要我绕过去捡吗？拾取时的站位标在桌面图纸上了。" +
      "我只收回这 1 根原木，沿同一条干路往返，单程不超过 4 格，不改地形。回到原位再继续拆，未核实就停止。" +
      "请在游戏里回复“" +
      workshopPhrase.detour +
      "”或“取消”。";
    return this.ask({}, [], signal, current, say, undefined, undefined, undefined, undefined, {
      kind: "workshop",
      site: "detour",
      question,
    });
  }
  async askWorkshop(
    kind: WorkshopSite,
    at: Vec3,
    signal: AbortSignal,
    current: () => boolean,
    say: (line: string) => Promise<void>,
    remaining?: number,
    pickup = false,
  ) {
    if (![at.x, at.y, at.z].every(Number.isSafeInteger)) return false;
    if (
      remaining !== undefined &&
      (kind !== "recover" || !Number.isSafeInteger(remaining) || remaining < 1 || remaining > 10)
    )
      return false;
    if (pickup && (kind !== "recover" || remaining === undefined || remaining >= 10)) return false;
    const question =
      {
        bench:
          "按桌面预览的位置放临时工作台，用 8 根原木制台、木棍、5 把木斧、3 扇门，再用木斧拆回这张台。",
        shelter:
          "以你脚下为中心，用 23 块木板围出 3×3 临时屋，南面装一扇门并关好，你可以自己开门。位置见桌面预览。",
        raise:
          "我想走到桌面标出的空地，暂用 10 根原木给自己搭过夜掩体，四周两层，加高西面并封顶。天亮后拆回还会再问。",
        recover:
          remaining !== undefined && remaining < 10
            ? "已收回 " +
              (10 - remaining - (pickup ? 1 : 0)) +
              (pickup
                ? " 根，先走到原掉落点收回 1 根并返回中心，再用木斧只拆桌面标出的这座过夜掩体剩余 "
                : " 根。这次用木斧只拆桌面标出的这座过夜掩体剩余 ") +
              remaining +
              " 根原木，保留你的临时屋。"
            : "天亮了。只拆桌面标出的这座过夜掩体。拆前视站位在中心格内向南侧柱脚靠一步，不离开这一格。用木斧从南口开始收回 10 根原木，保留你的临时屋。",
      }[kind] +
      "回复“" +
      workshopPhrase[kind] +
      "”或“取消”。";
    return (
      (await this.ask({}, [], signal, current, say, undefined, undefined, undefined, undefined, {
        kind: "workshop",
        site: kind,
        question,
      })) === "allowed"
    );
  }
  async ask(
    port: Port,
    blocks: readonly CutTarget[],
    signal: AbortSignal,
    current: () => boolean,
    say: (text: string) => Promise<void>,
    oreLabel?: string,
    readOreRevealTenths?: () => Promise<number>,
    trace?: import("../diagnostics/supportEvents.js").SupportTrace,
    readReview?: () => Promise<OreReviewOptions>,
    journey?:
      | { kind: "road" }
      | { kind: "invite"; question: string }
      | { kind: "workshop"; site: WorkshopQuestion; question: string },
  ): Promise<CutDecision> {
    const previewState = (status: string) =>
      trace?.("ore_preview", { status, targets: blocks.length });
    const first = blocks[0];
    const promptOnly = journey?.kind === "invite" || journey?.kind === "workshop";
    if ((!first && !promptOnly) || signal.aborted || !current() || this.pending) return "changed";
    const leaves = !!first?.blockName.endsWith("_leaves");
    const name = species[(first?.blockName ?? "").replace(/_(?:log|leaves)$/u, "")] ?? "树";
    const ore = oreLabel !== undefined;
    if (
      ore &&
      (blocks.length > 30 ||
        new Set(blocks.map(({ position: p }) => [p.x, p.y, p.z].join(","))).size !==
          blocks.length ||
        blocks.some(
          (b) =>
            !/^(?:(?:deepslate_)?(?:coal|iron|copper|lapis|gold|diamond|emerald|redstone)_ore|nether_(?:gold|quartz)_ore|ancient_debris)$/u.test(
              b.blockName,
            ),
        ))
    )
      return "changed";
    const question = promptOnly
      ? journey.question
      : journey?.kind === "road"
        ? "这段路需要挖开紫色标记的 " + blocks.length + " 格普通石土。回复“修路”或“取消”。"
        : ore
          ? blocks.length === 1
            ? "要我挖掉这块" + oreLabel + "吗？看清紫色标记后，回复“挖吧”或“取消”。"
            : "这批共 " +
              blocks.length +
              " 块（" +
              oreLabel +
              "）。要挖紫色标记的这些矿吗？回复“挖吧”或“取消”。"
          : leaves
            ? "还需要单独清开这 " +
              blocks.length +
              " 格树叶。看清紫色标记后，回复“清开树叶”或“取消”。"
            : "要我砍掉这棵" +
              name +
              "的 " +
              blocks.length +
              " 格原木吗？看清紫色标记后，回复“砍吧”或“不是这棵”。";
    let timing: number | undefined;
    if (ore && readOreRevealTenths) {
      try {
        const saved = await readOreRevealTenths();
        if (isOreRevealTenths(saved)) timing = saved;
      } catch {
        // A damaged appearance preference leaves the renderer on its built-in default.
      }
      if (signal.aborted || !current() || this.pending) return "changed";
    }
    let preview: Preview | undefined;
    let review: OreReview | undefined;
    let frozen = false;
    let notice = "";
    const start = performance.now();
    const report = (status: string) =>
      trace?.("ore_review", {
        status,
        targets: blocks.length,
        elapsedMs: Math.round(performance.now() - start),
      });
    if (ore && readReview) {
      const options = await readReview().catch(() => undefined);
      if (signal.aborted || !current() || this.pending) return "changed";
      if (isOreReviewOptions(options) && (options.freeze || options.focus)) {
        report("negotiating");
        const result = (await port
          .beginOreReview?.(blocks, timing, options, signal)
          .catch(() => ({ status: "failed" as const }))) ?? { status: "unsupported" as const };
        if (signal.aborted || !current() || this.pending) {
          if (result.status === "ready") result.review.clear();
          return "changed";
        }
        if (result.status === "ready") {
          review = result.review;
          frozen = options.freeze;
          report(options.freeze ? "frozen" : "focused");
          notice = options.freeze ? "世界已暂停，可转头查看。" : "世界仍在运行，按住聚焦键查看。";
        } else {
          report(result.status);
          switch (result.status) {
            case "population":
              notice = "需房主和白百合单独在同一维度。世界仍在运行，使用普通标记。";
              break;
            case "unsupported":
              notice = "未连接支持聚焦的新版 Bridge。世界仍在运行，使用普通标记。";
              break;
            case "unsafe":
              notice = "请先站稳并结束交互。世界仍在运行，未进入聚焦。";
              break;
            case "busy":
              notice = "世界已有时间控制，白百合没有接管。使用普通标记。";
              break;
            case "cancelled":
              return "denied";
            case "timeout":
              return "timeout";
            default:
              await say(
                result.status === "render_failed"
                  ? "游戏没有确认预览画面已显示。我已撤销这批矿石，不会开挖。"
                  : "矿石或游戏连接发生变化，确认已撤销。",
              ).catch(() => undefined);
              return "changed";
          }
          report("fallback");
        }
      }
    }
    try {
      preview = promptOnly
        ? { refresh: () => true, clear: () => {} }
        : (review ??
          (timing === undefined
            ? port.beginBreakPreview?.(blocks)
            : port.beginBreakPreview?.(blocks, timing)));
    } catch {
      previewState("failed");
      return ore ? "unavailable" : "changed";
    }
    if (!preview) {
      previewState("unavailable");
      return ore ? "unavailable" : "changed";
    }
    previewState("started");
    const visual = preview;
    return new Promise<CutDecision>((resolve) => {
      let ready = false,
        closed = false;
      const deadline = review?.deadline ?? performance.now() + 45_000;
      let releasing = false;
      let threatened = false;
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
          if (performance.now() >= deadline) finish("timeout");
          else if (signal.aborted || !current()) stop();
          else if (!releasing && !visual.refresh()) {
            previewState("lost");
            stop();
          }
        } catch {
          previewState("lost");
          stop();
        }
      };
      const entry = {
        journey: journey?.kind === "workshop" ? undefined : journey?.kind,
        workshop: journey?.kind === "workshop" ? journey.site : undefined,
        leaves,
        ore,
        multiple: blocks.length > 1,
        close: stop,
        // A stationary hostile is still reported while the world is frozen.
        // Keep the camera and deadline, but veto this batch even if the mob
        // disappears from the next snapshot after the first live tick.
        noteFrozenThreat: (owner: AbortSignal) => {
          if (
            !ore ||
            !review ||
            !frozen ||
            owner !== signal ||
            closed ||
            releasing ||
            signal.aborted ||
            !current() ||
            performance.now() >= deadline
          )
            return false;
          if (!threatened) report("unsafe");
          threatened = true;
          return true;
        },
        answer: (approved: boolean) => {
          if (releasing && !closed) {
            if (!approved) finish("denied");
            return true;
          }
          if (closed || !ready) return false;
          if (approved) refresh();
          if (approved && !closed && review) {
            releasing = true;
            report("releasing");
            void review.release().then((ok) => {
              if (closed) return;
              if (!ok || signal.aborted || !current() || performance.now() >= deadline)
                return stop();
              report("resumed");
              finish(threatened ? "unsafe" : "allowed");
            }, stop);
            return true;
          }
          finish(approved ? "allowed" : "denied");
          return true;
        },
      };
      const timer = setTimeout(() => finish("timeout"), deadline - performance.now());
      const heartbeat = setInterval(refresh, 2000);
      this.pending = entry;
      void review?.ended.then((reason) => {
        if (reason === "resumed") return;
        report(reason);
        if (closed) return;
        if (reason === "population") return finish("population");
        finish(reason === "timeout" ? "timeout" : reason === "cancelled" ? "denied" : "changed");
      });
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) return stop();
      const sendFailed = () => {
        previewState("send_failed");
        finish(entry.workshop === "detour" ? "unavailable" : "changed");
      };
      try {
        void say(notice + question + "45 秒内不回复我就停下。").then(() => {
          if (closed) return;
          previewState("waiting");
          ready = true;
        }, sendFailed);
      } catch {
        sendFailed();
      }
    });
  }
}
