import type { Vec3, WorldSnapshot } from "../domain/types.js";
import { horizontal, sameCell, walkingCell } from "../resources/explorationRoute.js";
import type { HouseShelter } from "./houseShelter.js";
import type { HouseWoodTools } from "./houseWoodTools.js";
import type { ScoutContext } from "./resourceExploration.js";
import { campDisclosure, campThreat, chooseTimberCamp, TimberCamp } from "./timberCamp.js";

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
    for (const c of chooseTimberCamp(mc, w, site, [from])) {
      if (!valid()) return "过夜选址已中止。";
      if (
        c.x >= site.x - 3 &&
        c.x <= site.x + site.width + 2 &&
        c.z >= site.z - 3 &&
        c.z <= site.z + site.depth + 2
      )
        continue;
      const path = await mc.probeDryPath(from, c, ctx.signal);
      if (
        typeof path === "string" ||
        !path.length ||
        path.length > 11 ||
        !sameCell(path[0]!, from) ||
        !sameCell(path.at(-1)!, c) ||
        path.some(
          (p, i) =>
            horizontal(p, site) >= 80 ||
            horizontal(p, owner) <= 24 ||
            (i > 0 && p.y !== path[i - 1]!.y && p.x !== path[i - 1]!.x && p.z !== path[i - 1]!.z),
        )
      )
        continue;
      if (!valid() || this.pending || this.permit) return "过夜选址已中止。";
      const camp: TimberCamp = new TimberCamp(
        Object.freeze({ ...c }),
        this.kit,
        (phase) => this.current() && this.permit?.camp === camp && this.permit.phase === phase,
        (event) => {
          if (event.event === "stopped") {
            const label = event.phase === "raise" ? "搭建" : "回收";
            const reason = typeof event.reason === "string" ? event.reason : "";
            const detail =
              reason.includes("敌对生物") ||
              reason.includes("生命值") ||
              [
                "目前看不到你",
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
              "已暂停，" +
              detail +
              "。请检查现场和背包，处理剩余方块后重新预览。我不会自行重试。";
          }
        },
      );
      this.pending = { phase: "raise", camp };
      return "快天黑了，我找到一处能步行到的过夜点。请查看桌面图纸，说“继续建造”后我会单独问你是否搭掩体。";
    }
    if (w.timeOfDay >= 10400)
      return "日落前没找到可安全往返的空地，暂停采木。天亮后再说“继续建造”。";
    return;
  }
  async execute(ctx: ScoutContext, site: Vec3, ask: Permit) {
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
    const check = async () => {
      const w = await ctx.minecraft.snapshot(ctx.ownerUsername);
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
      if (unsafe) return unsafe + "，暂停操作掩体。等安全后再说“继续建造”。";
      if (!(await this.shelter.protects(ctx.minecraft, w.ownerPosition)))
        return "请先确认你在临时屋内并关好门，再说“继续建造”。";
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
      if (!valid()) return "过夜任务已中止。";
    };
    const issue = await check();
    if (issue) return issue;
    if (
      !valid() ||
      !(await ask(phase, camp.c, raising ? undefined : remaining, camp.pickupRequired)) ||
      !valid()
    ) {
      if (raising) this.pending = undefined;
      return raising ? "没收到搭掩体的专用许可，原木没动。" : "没有拆除许可，我不会再拆掩体。";
    }
    const changed = await check();
    if (changed) return changed;
    if (!valid()) return "主人、图纸或连接状态已变化，停止操作掩体。";
    this.permit = p;
    try {
      const completed = await camp.run(ctx, phase, site);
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
