import { setTimeout as sleep } from "node:timers/promises";
import type { Vec3, WorldSnapshot } from "../domain/types.js";
import { horizontal, sameCell, walkingCell } from "../resources/explorationRoute.js";
import type { HouseShelter } from "./houseShelter.js";
import type { HouseWoodTools } from "./houseWoodTools.js";
import type { ScoutContext } from "./resourceExploration.js";
import {
  campCornersSafe,
  campDisclosure,
  campSurveyFields,
  campThreat,
  campWatch,
  chooseTimberCamp,
  occupiedCampPost,
  recoveryFits,
  reportCampObstruction,
  TimberCamp,
} from "./timberCamp.js";

import type { DetourRequest } from "./loggingConsent.js";

type Phase = "raise" | "recover";
type Permit = (phase: Phase, at: Vec3, remaining?: number, pickup?: boolean) => Promise<boolean>;
type Pending = { phase: Phase; camp: TimberCamp };

// At most one outstanding camp per draft and session. Every night requires
// a new site survey and two independent permits. A pending recovery (including
// a partial pickup) blocks another camp and all further logging.
export class HouseNight {
  private pending: Pending | undefined;
  private permit: Pending | undefined;
  private failed: string | undefined;
  constructor(
    private readonly shelter: HouseShelter,
    private readonly kit: HouseWoodTools,
    private readonly current: () => boolean,
  ) {}
  // Pure state only: current() consults the draft deadline, so calling it
  // here would recurse. This does not issue or retain an action permit.
  get awaitingDawn() {
    return (
      !this.permit &&
      !this.failed &&
      this.pending?.phase === "recover" &&
      this.pending.camp.sealedRecord &&
      this.kit.ready &&
      this.shelter.ready
    );
  }
  // A recoverable pause has a checkpoint and no final failure. Never
  // issue a second grant or suggest resuming after the witness was lost.
  get stoppedReason() {
    return this.failed;
  }
  get invalidSeal() {
    return this.pending?.phase === "recover" && this.pending.camp.sealedRecord && !!this.failed;
  }
  get disclosure() {
    const p = this.pending;
    return p && p.camp.remaining > 0 && this.current()
      ? campDisclosure(p.phase, p.camp.c, p.camp.remaining, p.camp.pickupRequired)
      : undefined;
  }
  get location() {
    const c = this.pending?.camp.c;
    return c ? "过夜掩体中心（" + [c.x, c.y, c.z].join("，") + "）。" : "";
  }
  async plan(
    ctx: ScoutContext,
    w: WorldSnapshot,
    site: Vec3 & { width: number; depth: number },
    remaining: number,
  ) {
    if (this.failed) return this.failed;
    if (this.pending || this.permit) return "过夜安排未核实，已暂停采木。";
    if (w.timeOfDay < 9200 || !this.kit.ready || !this.shelter.ready) return;
    if (w.timeOfDay >= 11000) return "天色晚了，暂停采木。等天亮、附近安全后再说“继续建造”。";
    if (w.weather !== "clear")
      return "天还没放晴，暂停选择过夜地点。等天气转好、附近安全后再说“继续建造”。";
    const unsafe = campThreat(w);
    if (unsafe) return unsafe + "，暂停选址和采木。等安全后再说“继续建造”。";
    if (this.kit.remaining < remaining + 10)
      return "木斧剩余耐久不够拆回掩体并完成采木。先暂停，天亮后再说“继续建造”。";
    const mc = ctx.minecraft;
    const valid = () =>
      this.current() &&
      ctx.isCurrent() &&
      !ctx.signal.aborted &&
      ctx.taskController.isLeaseLive(ctx.taskLease);
    if (
      !valid() ||
      !mc.probeDryPath ||
      !w.ownerPosition ||
      !(await this.shelter.protects(mc, w.ownerPosition))
    )
      return "没能确认你还在关好门的临时屋里，暂停选址和采木。请先检查临时屋。";
    const from = walkingCell(mc, w.botPosition);
    const owner = w.ownerPosition;
    let occupied = false;
    const candidates = chooseTimberCamp(mc, w, site, [from], (index) => {
      if (!occupied) reportCampObstruction(ctx, "survey", index);
      occupied = true;
    });
    const counts = {
      nearBuild: 0,
      dryBlocked: 0,
      dryUnknown: 0,
      dryEmpty: 0,
      tooLong: 0,
      badStart: 0,
      badEnd: 0,
      siteRange: 0,
      ownerRange: 0,
      diagonalStep: 0,
    };
    // Preserve short-circuit order. Each rejected candidate has exactly one reason.
    const reject = (reason: keyof typeof counts): true => {
      counts[reason]++;
      return true;
    };
    // Subtotals of dryBlocked, never additional rejected candidates.
    const blocked = {
      dryStartBlocked: 0,
      dryEndBlocked: 0,
      dryNoPath: 0,
      dryInvalidPath: 0,
      dryRecheckBlocked: 0,
    };
    let probes = 0;
    const report = (
      campResult: "selected" | "aborted" | "deferred" | "no_site_by_sunset",
      selected?: Vec3,
    ) => {
      try {
        ctx.trace?.("camp_survey", {
          campWindow: w.timeOfDay >= 10400 ? "late" : "early",
          campResult,
          candidates: candidates.length,
          probes,
          ...counts,
          ...blocked,
          ...(selected ? campSurveyFields(candidates, selected) : {}),
        });
      } catch {
        // An optional observer cannot change the survey outcome.
      }
    };
    for (const c of candidates) {
      if (!valid()) {
        report("aborted");
        return "过夜选址已中止。";
      }
      if (
        c.x >= site.x - 3 &&
        c.x <= site.x + site.width + 2 &&
        c.z >= site.z - 3 &&
        c.z <= site.z + site.depth + 2
      ) {
        reject("nearBuild");
        continue;
      }
      probes++;
      const path = await mc.probeDryPath(from, c, ctx.signal, "camp", (reason) => {
        blocked[reason]++;
      });
      if (typeof path === "string") {
        reject(path === "blocked" ? "dryBlocked" : "dryUnknown");
        continue;
      }
      if (
        (!path.length && reject("dryEmpty")) ||
        (path.length > 11 && reject("tooLong")) ||
        (!sameCell(path[0]!, from) && reject("badStart")) ||
        (!sameCell(path.at(-1)!, c) && reject("badEnd")) ||
        path.some(
          (p, i) =>
            (horizontal(p, site) >= 80 && reject("siteRange")) ||
            (horizontal(p, owner) <= 24 && reject("ownerRange")) ||
            (!campCornersSafe(path[i - 1], p, w, site, owner) && reject("diagonalStep")),
        )
      )
        continue;
      if (!valid() || this.pending || this.permit) {
        report("aborted");
        return "过夜选址已中止。";
      }
      const camp: TimberCamp = new TimberCamp(
        Object.freeze({ ...c }),
        this.kit,
        (phase) => this.current() && this.permit?.camp === camp && this.permit.phase === phase,
        (event) => {
          if (event.event === "stopped") {
            const label = event.phase === "raise" ? "搭建" : "回收";
            const reason = typeof event.reason === "string" ? event.reason : "";
            const detail =
              reason === "我的生命值还没恢复满" ||
              reason === "我周围 24 格内有敌对生物" ||
              reason === "你周围 18 格内有敌对生物" ||
              reason === "掩体警戒范围内发现敌对生物" ||
              reason === "敌对生物出现，掩体或掉落物未核实" ||
              [
                "目前看不到你",
                "天气变化，掩体操作要求晴天",
                "无法实时复核掩体周围环境",
                "地上原木的拾取记录与背包缺额不符",
                "未能确认原木落在同一高度的地面上",
                "掉落的原木超出侧柱的安全拾取范围",
                "拆掉侧柱后没有安全的落脚点",
                "侧柱外掉落物已变化",
                "没有独立核实所有掩体原木的真实拾取",
                "掩体原木未收齐",
              ].includes(reason)
                ? reason
                : reason.includes("站位")
                  ? "站位或周围环境变化"
                  : reason.includes("掉落") || reason.includes("收齐")
                    ? "掉落物未全部核实"
                    : reason.includes("斧")
                      ? "主手木斧或耐久不符"
                      : reason.includes("库存")
                        ? "原木库存变化"
                        : reason.includes("上限") || reason.includes("额度")
                          ? "本段可用次数不足"
                          : "掩体方块或行走路线未能核实";
            this.failed =
              "掩体" +
              label +
              "已停止，" +
              (camp.pauseMessage ?? detail) +
              "。这次掩体操作不能续接。请检查现场和背包。说“从零建房”可另开新图，原址方块会保留。";
          }
        },
        "cleared-column",
      );
      this.pending = { phase: "raise", camp };
      report("selected", c);
      return "快天黑了，我找到一处能步行到的过夜点。请查看桌面图纸，说“继续建造”后我会单独问你是否搭掩体。";
    }
    report(w.timeOfDay >= 10400 ? "no_site_by_sunset" : "deferred");
    if (occupied && w.timeOfDay >= 10400)
      return "有过夜点的搭建位置被其他实体占用，日落前没找到可安全往返的空地。天亮后再说“继续建造”。";
    if (w.timeOfDay >= 10400)
      return "日落前没找到可安全往返的空地，暂停采木。天亮后再说“继续建造”。";
    return;
  }
  async execute(ctx: ScoutContext, site: Vec3, ask: Permit, detour?: DetourRequest) {
    const p = this.pending,
      disclosure = this.disclosure;
    if (!p || !disclosure || this.permit || !this.current())
      return "过夜地点或施工场次已变化，已取消这次操作。";
    if (this.failed) return this.failed;
    const { camp, phase } = p;
    const raising = phase === "raise";
    const valid = () =>
      this.current() &&
      this.pending === p &&
      ctx.isCurrent() &&
      !ctx.signal.aborted &&
      ctx.taskController.isLeaseLive(ctx.taskLease) &&
      ctx.taskController.current()?.disclosure.goal === disclosure.goal;
    if (!valid()) return "这次过夜安排与当前任务不一致，已停下。";
    const { limits } = ctx.taskController.budgetSnapshot();
    const remaining = camp.remaining;
    if (
      limits.maxToolCalls < 110 ||
      limits.maxBlockChanges < remaining ||
      limits.maxHorizontalTravel < 24
    )
      return (
        "过夜需要操作次数至少 110 次、方块变更至少 " +
        remaining +
        " 次、水平移动至少 24 格。请核对新任务默认值再继续建造。"
      );
    const watch =
      !raising && this.awaitingDawn && remaining === 10 && !camp.pickupRequired
        ? campWatch(ctx, camp.c)
        : undefined;
    const check = async (
      asking: boolean,
      probe = 0,
      first?: WorldSnapshot,
    ): Promise<string | undefined> => {
      const initial = first ?? (await ctx.minecraft.snapshot(ctx.ownerUsername));
      if (!valid()) return "过夜任务已中止。";
      if (!initial.ownerPosition) return "目前看不到你，暂停操作掩体。回到临时屋后再说“继续建造”。";
      if (!(await this.shelter.protects(ctx.minecraft, initial.ownerPosition)))
        return "请先确认你在临时屋内并关好门，再说“继续建造”。";
      const w = ctx.minecraft.campSafetySnapshot?.(ctx.ownerUsername);
      if (!w) return "无法实时复核掩体周围环境，已停止操作。";
      if (!valid()) return "过夜任务已中止。";
      if (raising && (w.timeOfDay < 9200 || w.timeOfDay >= 11600)) {
        this.pending = undefined;
        return "搭掩体的时段已过，我没有动用原木。天亮后说“继续建造”会重新核对。";
      }
      if (!raising && (w.timeOfDay < 600 || w.timeOfDay >= 6500))
        return "现在还不适合拆掩体。天亮后到中午前，附近安全时再说“继续建造”。";
      if (w.weather !== "clear") return "天还没放晴。等天气转好、附近安全后再说“继续建造”。";
      if (!w.ownerPosition) return "目前看不到你，暂停操作掩体。回到临时屋后再说“继续建造”。";
      const unsafe = campThreat(w);
      if (unsafe) {
        watch?.(w, "halt", remaining);
        return unsafe + "，暂停操作掩体。等安全后再说“继续建造”。";
      }
      if (!sameCell(w.ownerPosition, initial.ownerPosition))
        return "你的位置已变化，请回到临时屋后再说“继续建造”。";
      if (raising) {
        const index = occupiedCampPost(camp.c, w, ctx.minecraft.currentBotEntityId?.());
        if (index) {
          this.pending = undefined;
          reportCampObstruction(ctx, asking ? "proposal" : "approval", index);
          return (
            "掩体第 " +
            index +
            " 格的安全间距被其他实体占用。这次选址已取消，没用原木。" +
            "说“继续建造”后，我会重新选址并单独请你确认。"
          );
        }
        const issue = camp.raiseIssue(ctx.minecraft, w);
        if (!valid()) return "过夜任务已中止。";
        if (issue) {
          this.pending = undefined;
          return issue + "。这次选址已取消，没用原木。说“继续建造”后，我会重新选址并单独请你确认。";
        }
      }
      if (!raising && (camp.remaining !== remaining || !camp.canRecover(ctx.minecraft, w))) {
        if (this.awaitingDawn) {
          this.failed =
            camp.sealFailure(ctx.minecraft, w) +
            "，已撤销这版图纸。我不会拆除。请检查现场和背包，处理后重新预览。";
          return this.failed;
        }
        return camp.pickupRequired
          ? "原地那根掉落物、站位、掩体、库存或木斧耐久未通过核对。我会保留剩余方块。"
          : "过夜掩体、站位、原木库存或木斧耐久与记录不符，我不会动这些方块。";
      }
      if (!raising && !recoveryFits(w.timeOfDay, remaining, camp.pickupRequired, asking))
        return (
          (asking
            ? "上午剩余时间不足以安全拆回并核实，今天上午不再请求拆回许可。"
            : "确认后上午剩余时间不足以安全拆回并核实。") +
          "掩体还剩 " +
          remaining +
          " 根原木" +
          (camp.pickupRequired ? "，地上另有 1 根待拾取。" : "。") +
          "这次没有动手，已暂停备料。"
        );
      if (!valid()) return "过夜任务已中止。";
      const risk = watch?.(w, asking ? (probe ? "probe" : "survey") : "consent", remaining);
      if (!asking || !risk) return;
      // Before asking only. No new observation grant, permit, time extension,
      // movement or tool dispatch. Repeat the original checks on each sample.
      if (risk.persistent) return "有敌对生物正持续靠近掩体，我还没拆。等安全后再说“继续建造”。";
      if ((probe === 0 && risk.near) || (probe === 1 && risk.closing)) {
        if (!recoveryFits(w.timeOfDay + 8, remaining, false, true))
          return "上午剩余时间不足以复核掩体周围的动静，我还没拆。";
        try {
          await sleep(400, undefined, { signal: ctx.signal });
        } catch {
          return "过夜任务已中止。";
        }
        if (!valid() || !this.awaitingDawn) return "过夜任务已中止。";
        return check(true, probe + 1, initial);
      }
    };
    const issue = await check(true);
    if (issue) return issue;
    if (
      !valid() ||
      !(await ask(phase, camp.c, raising ? undefined : remaining, camp.pickupRequired)) ||
      !valid()
    ) {
      if (raising) this.pending = undefined;
      return raising ? "没收到搭掩体的专用许可，原木没动。" : "没有拆除许可，我不会再拆掩体。";
    }
    const changed = await check(false);
    if (changed) return changed;
    if (!valid()) return "主人、图纸或连接状态已变化，停止操作掩体。";
    this.permit = p;
    try {
      const askDetour: DetourRequest | undefined =
        !raising && detour
          ? async (at, witness) => {
              const current = () => valid() && this.permit === p && !this.failed && witness();
              if (!current()) return "changed";
              const decision = await detour(at, current);
              return decision === "allowed" && !current() ? "changed" : decision;
            }
          : undefined;
      const completed = await camp.run(ctx, phase, site, watch, askDetour);
      if (!valid()) return "掩体操作的确认已失效，后续采木已暂停。";
      if (!completed)
        return this.failed ?? camp.pauseMessage ?? "掩体操作未获确认，后续采木已暂停。";
      // TimberCamp.run verifies all ten unique drops and restores inventory
      // before returning true. Never discard an incomplete recovery.
      if (!raising && camp.remaining !== 0) {
        this.failed = "过夜掩体仍有原木未核实收回，已暂停采木。请检查原址和背包。";
        return this.failed;
      }
      this.pending = raising ? { phase: "recover", camp } : undefined;
      return raising
        ? "已用 10 根原木封好过夜掩体。天亮后请说“继续建造”，我会先问你是否拆回。"
        : "掩体已拆完，核实收回 10 根原木。你的临时屋还在。说“继续建造”可接着备料。";
    } finally {
      this.permit = undefined;
    }
  }
}
