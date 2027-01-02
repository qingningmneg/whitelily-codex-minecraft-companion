import { join } from "node:path";
import { AtomicJsonFile } from "../storage/atomicJsonFile.js";
import { defaultSafetyLimits } from "../safety/safetyEngine.js";
import { RETREAT_RADIUS } from "../autonomy/survival.js";
import { horizontal } from "../resources/explorationRoute.js";
import type { Vec3 } from "../domain/types.js";
import type { ScoutContext } from "./resourceExploration.js";
import type { Terrain } from "./journeyRoute.js";
import { designHouse, type HouseSpec, type HouseVoxel } from "./houseDesign.js";
import { runHouseConstruction } from "./houseConstruction.js";
import { prepareHouseTimber, type TimberApproval } from "./houseTimber.js";
import { HouseWoodTools } from "./houseWoodTools.js";
import { HouseShelter } from "./houseShelter.js";
import { HouseNight } from "./houseNight.js";
import type { DetourRequest, WorkshopSite } from "./loggingConsent.js";
import { timberRadius } from "./houseMaterials.js";
import { findHouseReferences, type HouseReference } from "./houseReferences.js";
import { locateHouseMarker, type HouseMarker } from "./houseMarker.js";

export type HouseDraft = {
  version: 1;
  expiresAt?: number;
  siteReady?: boolean;
  revision: number;
  title: string;
  status: "preview" | "building" | "paused" | "completed";
  note: string;
  width: number;
  depth: number;
  height: number;
  blocks: HouseVoxel[];
  built: number;
  references: HouseReference[];
};
export type DraftPublisher = (value: HouseDraft | null) => Promise<void>;
export function housePublisher(rootDirectory: string): DraftPublisher {
  const store = new AtomicJsonFile<HouseDraft | null>({
    rootDirectory,
    path: join(rootDirectory, "data", "house-preview.json"),
    recoverFromBackup: false,
    validate: (v) => v as HouseDraft | null,
    maxBytes: 1536 * 1024,
  });
  return async (value) => {
    await store.replaceCache(value);
  };
}
type Idea = {
  spec: HouseSpec;
  view: HouseDraft;
  origin: Vec3 | undefined;
  expires: number;
  timber: boolean;
  timberAssistance: NonNullable<TimberApproval["assistance"]>;
  /** Display only. Never use an earlier count to authorize work or order supplies. */
  lastMissingLogs?: number;
  workshop?: {
    current: () => boolean;
    sameSession: () => boolean;
    woodTools: HouseWoodTools;
    shelter: HouseShelter;
    night: HouseNight;
    ask?: (kind: WorkshopSite, at: Vec3, remaining?: number, pickup?: boolean) => Promise<boolean>;
    failure?: string;
  };
  marker?: HouseMarker;
  anchor?: { position: Vec3; block: string; label: string };
  locationIssue?: string;
};
const names = {
  starter: "原木小屋",
  chalet: "雪岭木屋",
  modern: "晴光别墅",
  sakura: "樱庭重檐",
  cottage: "红砖乡舍",
};
const ttl = 20 * 60 * 1000;
const displayRefreshMs = 60_000;
const lostSessionNotice =
  "主人、世界或连接已变化，原掩体的待复核记录已失效。我不会拆除，请检查现场后重新预览。";
const waitNotice =
  "上次已封好过夜掩体，当前没有待确认的操作。白天放晴且附近安全后说“继续建造”，我会复核现场，再单独询问拆回许可。";
export function houseControl(text: string) {
  const s = text.trim();
  if (/^从[零0]建房[。！!]?$/u.test(s.normalize("NFKC"))) return "survival";
  return s === "确认建造"
    ? "approve"
    : s === "继续建造"
      ? "resume"
      : s === "取消建房"
        ? "cancel"
        : s === "查看房子"
          ? "show"
          : undefined;
}
function locationNote(origin: Vec3) {
  return "地板西北角（" + [origin.x, origin.y, origin.z].join("，") + "），门朝南。";
}
// The preview quotes the cost of this exact revision from an empty bag.
// During construction planHouseMaterials uses live inventory and progress.
function timberEstimate(blocks: readonly HouseVoxel[]) {
  let logs = 0,
    planks = 0;
  for (const { block } of blocks) {
    if (block === "oak_log") logs++;
    else if (block === "oak_planks") planks++;
    else throw new Error("Non-oak block in survival timber plan");
  }
  return { logs, planks, total: logs + Math.ceil(planks / 4) };
}
// A tall survival house needs a continuous run for the reserved stairs
// in houseConstruction. Use the west wall as the solid gable support.
// The player sees and approves those planks as part of the actual drawing.
function openWindowTimber(blocks: HouseVoxel[]) {
  const side = blocks.filter((b) => b.x === 1);
  const eave = side.reduce((max, b) => (b.z === 1 ? Math.max(max, b.y) : max), 0);
  const last = 2 + eave;
  const fullWall =
    eave >= 6 &&
    side.filter((b) => b.z >= 2 && b.z <= last && b.y <= eave).length === (eave + 1) ** 2;
  return blocks.flatMap((b) => {
    if (b.block !== "glass") return [b];
    return fullWall && b.x === 1 && b.z >= 2 && b.z <= last && b.y <= eave
      ? [{ ...b, block: "oak_planks" }]
      : [];
  });
}
// A same-footprint balcony edit may move flowers, but never trade them
// for a stair or silently replace a species. Validate before publication.
function gardenEditIssue(before: readonly HouseVoxel[], after: readonly HouseVoxel[]) {
  const bed = new Set(
    after.filter((b) => b.block === "moss_block").map((b) => [b.x, b.y + 1, b.z].join(",")),
  );
  for (const [kind, label] of [
    ["poppy", "虞美人"],
    ["oxeye_daisy", "滨菊"],
  ] as const) {
    const original = before.filter((b) => b.block === kind).length;
    const next = after.filter((b) => b.block === kind);
    if (original !== next.length)
      return (
        "调整阳台会让" + label + "从 " + original + " 朵变成 " + next.length + " 朵，已保留原图。"
      );
    if (next.some((b) => !bed.has([b.x, b.y, b.z].join(","))))
      return "调整阳台后有" + label + "缺少下方的苔藓块，已保留原图。";
  }
  return undefined;
}
function describeEdit(previous: Idea, next: Idea) {
  const before = previous.spec;
  const after = next.spec;
  const changes: string[] = [];
  if (before.style !== after.style) changes.push("房型改为" + names[after.style]);
  const dimensions = { width: "宽度", depth: "进深", height: "高度" };
  for (const key of ["width", "depth", "height"] as const) {
    if (before[key] !== after[key])
      changes.push(`${dimensions[key]}从${before[key]}格改为${after[key]}格`);
  }
  // A skylight replaces roof blocks, so the total block count may stay the same.
  const details = {
    chimney: "烟囱",
    skylight: "天窗",
    garden: "花园",
    balcony: "阳台",
  };
  for (const key of ["chimney", "skylight", "garden", "balcony"] as const) {
    if (before[key] !== after[key]) changes.push((after[key] ? "新增了" : "去掉了") + details[key]);
  }
  if (
    before.garden &&
    after.garden &&
    before.balcony !== after.balcony &&
    before.width === after.width &&
    before.depth === after.depth
  ) {
    const flowerBed = (plan: Idea) =>
      plan.view.blocks.filter(
        (v) => v.x === plan.spec.width - 1 && (v.block === "poppy" || v.block === "oxeye_daisy"),
      ).length;
    const moved = flowerBed(next) - flowerBed(previous);
    if (moved > 0) changes.push("为楼梯让出位置，把" + moved + "朵花移到庭院另一侧");
    if (moved < 0) changes.push("把" + -moved + "朵花移回原位");
  }
  const a = previous.origin;
  const b = next.origin;
  if (a && b && (a.x !== b.x || a.y !== b.y || a.z !== b.z)) changes.push("换了位置");
  return changes.length ? "这版图纸中，" + changes.join("，") + "。" : "图纸内容没变。";
}
function pausedNotice(view: HouseDraft, missingLogs?: number) {
  const progress = `已核实 ${view.built}/${view.blocks.length} 块`;
  // Explain the last observed obstacle, without publishing the private
  // coordinates or assuming that it is still there.
  const obstacle =
    /位置（-?\d+,-?\d+,-?\d+）有([\p{Script=Han}]{1,24})挡住了，我不会拆除它。$/u.exec(view.note);
  const last = obstacle ? "上次核对时，预览位置有" + obstacle[1] + "挡住了，我不会拆除它。" : "";
  const materials = missingLogs ? `上次核对时，正屋还差 ${missingLogs} 根橡木原木。` : "";
  return `施工已暂停，${progress}。${last}${materials}说“继续建造”可重新核对现场并施工。`;
}
const unavailable = "原址无法容纳这版房屋，或地形还没加载。可修改图纸或说“重新选址”。";
function site(
  read: Terrain,
  owner: Vec3 | undefined,
  spec: HouseSpec,
  fixed?: Vec3,
  spawn?: Vec3,
  marker?: Vec3,
): Vec3 | undefined {
  const { width: w, depth: d, height: h } = spec;
  const seen = new Map<string, ReturnType<Terrain>>();
  function terrain(x: number, y: number, z: number) {
    const k = x + "," + y + "," + z;
    if (!seen.has(k)) seen.set(k, read({ x, y, z }));
    return seen.get(k);
  }
  function clear(x: number, y: number, z: number) {
    if (marker) {
      const dx = Math.max(0, x - marker.x, marker.x - (x + w - 1));
      const dz = Math.max(0, z - marker.z, marker.z - (z + d - 1));
      if (y !== marker.y || dx + dz !== 1) return false;
      if (owner && owner.x >= x && owner.x < x + w && owner.z >= z && owner.z < z + d) return false;
    }
    // The nearest point on the full footprint must clear spawn protection.
    // Construction independently rechecks every block before writing.
    if (spawn) {
      const nearest = {
        x: Math.max(x, Math.min(x + w - 1, spawn.x)),
        z: Math.max(z, Math.min(z + d - 1, spawn.z)),
      };
      if (!(horizontal(spawn, nearest) > defaultSafetyLimits.spawnProtectionRadius)) return false;
    }
    for (let i = 0; i < w; i++)
      for (let j = 0; j < d; j++) {
        if (!terrain(x + i, y - 1, z + j)?.ground) return false;
        const cell = terrain(x + i, y, z + j);
        if (!cell || !["air", "cave_air"].includes(cell.name)) return false;
      }
    for (let k = 1; k < h; k++)
      for (let i = 0; i < w; i++)
        for (let j = 0; j < d; j++) {
          const cell = terrain(x + i, y + k, z + j);
          if (!cell || !["air", "cave_air"].includes(cell.name)) return false;
        }
    return true;
  }
  if (fixed) return clear(fixed.x, fixed.y, fixed.z) ? fixed : undefined;
  if (!owner) return;
  if (marker) {
    // Move the footprint along each edge without building over the reference.
    const mx = marker.x - Math.floor(w / 2);
    const mz = marker.z - Math.floor(d / 2);
    for (let distance = 0; distance <= Math.ceil(Math.max(w, d) / 2); distance++) {
      for (const shift of distance ? [distance, -distance] : [0]) {
        for (const [a, b] of [
          [mx + shift, marker.z - d],
          [mx + shift, marker.z + 1],
          [marker.x - w, mz + shift],
          [marker.x + 1, mz + shift],
        ] as const) {
          if (clear(a, marker.y, b)) return { x: a, y: marker.y, z: b };
        }
      }
    }
    return;
  }
  const x = Math.floor(owner.x),
    y = Math.floor(owner.y),
    z = Math.floor(owner.z);
  const nearSpawn = spawn && horizontal(spawn, owner) <= defaultSafetyLimits.spawnProtectionRadius;
  for (const stretch of nearSpawn ? [0, 3, 6, 9, 12, 15] : [0, 3, 6, 9])
    for (const dy of [0, 1, -1])
      for (const slide of [0, 3, -3, 6, -6]) {
        const mx = x - Math.floor(w / 2) + slide,
          mz = z - Math.floor(d / 2) + slide;
        for (const [a, b] of [
          [mx, z - d - 1 - stretch],
          [x + 2 + stretch, mz],
          [x - w - 1 - stretch, mz],
          [mx, z + 2 + stretch],
        ] as const) {
          if (clear(a, y + dy, b)) return { x: a, y: y + dy, z: b };
        }
      }
}
export class HouseStudio {
  private current: Idea | undefined;
  private sequence = 0;
  private revision = 0;
  private writes = Promise.resolve();
  private refresh: ReturnType<typeof setInterval> | undefined;
  constructor(
    private publish: DraftPublisher,
    private search = findHouseReferences,
  ) {}
  private write(value: HouseDraft | null) {
    const job = this.writes.then(() => this.publish(value ? { ...value } : null));
    this.writes = job.catch(() => {});
    return job;
  }
  resetWorkshop() {
    if (this.current?.workshop) void this.reset();
  }
  reset() {
    this.stopRefresh();
    this.sequence++;
    this.current = undefined;
    return this.write(null).then(
      () => true,
      () => false,
    );
  }
  private waiting(d: Idea) {
    return (
      this.current === d &&
      d.view.status === "paused" &&
      !!d.workshop?.night.awaitingDawn &&
      d.workshop.sameSession()
    );
  }
  private lostSession(d: Idea) {
    return !!d.workshop?.night.awaitingDawn && !d.workshop.sameSession();
  }
  private expired(d: Idea) {
    return (
      (d.view.status === "preview" || d.view.status === "paused") &&
      (this.lostSession(d) || (d.expires <= Date.now() && !this.waiting(d)))
    );
  }
  private stopRefresh() {
    if (this.refresh !== undefined) clearInterval(this.refresh);
    this.refresh = undefined;
  }
  private setDeadline(d: Idea) {
    this.stopRefresh();
    d.expires = Date.now() + ttl;
    d.view.expiresAt = d.expires;
    if (!this.waiting(d)) return;
    d.view.note += "同一局内保留待复核记录，当前没有待确认的操作。";
    // The desktop reads a cache file even if the service crashes. Keep only
    // its display deadline fresh. Never renew d.expires, a lease, or consent.
    d.view.expiresAt = Date.now() + 2 * displayRefreshMs;
    let writing = false;
    const timer = setInterval(() => {
      if (timer !== this.refresh || this.current !== d) return;
      if (!this.waiting(d)) {
        void this.reset();
        return;
      }
      if (writing) return;
      writing = true;
      d.view.expiresAt = Date.now() + 2 * displayRefreshMs;
      void this.write({ ...d.view })
        .catch(() => {})
        .finally(() => {
          writing = false;
        });
    }, displayRefreshMs);
    timer.unref();
    this.refresh = timer;
  }
  context() {
    const d = this.current;
    return d && !this.expired(d)
      ? {
          revision: d.view.revision,
          ...d.spec,
          status: d.view.status,
          built: d.view.built,
        }
      : null;
  }
  private describe(d: Idea, previous?: Idea) {
    const v = d.view;
    if (v.status === "building")
      return `正在建造第${v.revision}版${v.title}，已建 ${v.built}/${v.blocks.length} 块。说“停止建造”可暂停。`;
    const summary =
      `第${v.revision}版 ${v.title}，${v.width}×${v.depth}×${v.height}，共${v.blocks.length}块。` +
      (previous ? describeEdit(previous, d) : "");
    if (d.locationIssue) return summary + d.locationIssue;
    if (!d.origin)
      return summary + "附近没找到可用的完整空地，请到出生点保护区外的平地说“重新选址”。";
    const located =
      summary + (d.anchor ? "紧邻" + d.anchor.label + "标记。" : "") + "位置已标在桌面方案中。";
    if (!v.siteReady) return located + unavailable;
    if (v.status === "completed") return located + "已核实全部方块。";
    if (v.status === "paused")
      return (
        located +
        (d.workshop?.night.stoppedReason ??
          (this.waiting(d) ? waitNotice : pausedNotice(v, d.lastMissingLogs)))
      );
    return (
      located +
      (d.timber
        ? "空背包需 " +
          (d.workshop
            ? timberEstimate(v.blocks).logs + Math.ceil((timberEstimate(v.blocks).planks + 54) / 4)
            : timberEstimate(v.blocks).total) +
          " 根橡木。" +
          (d.workshop
            ? "含木斧和带门临时屋，会分别确认临时屋与工作台。若需过夜，另问是否搭建和拆回掩体。"
            : "") +
          "我会按伐木设置采集、合成木板并建造。单独说“确认建造”才开始。"
        : "在白百合窗口看预览，可以继续改。按此图开工请单独说“确认建造”。")
    );
  }
  show() {
    if (this.current && this.lostSession(this.current)) {
      void this.reset();
      return lostSessionNotice;
    }
    if (this.current && this.expired(this.current)) {
      void this.reset();
      return "这版图纸已经过期，请重新说明房型和尺寸。";
    }
    return this.current
      ? this.describe(this.current)
      : "当前世界还没有房屋方案。告诉我想盖什么样的房子。";
  }
  async propose(
    change: Partial<HouseSpec>,
    edit: boolean,
    owner: Vec3 | undefined,
    read: Terrain,
    valid: () => boolean,
    fromScratch = false,
    spawn?: Vec3,
    requestedMarker?: HouseMarker,
    ownerYaw?: number,
    workshopSession?: () => boolean,
  ) {
    if (this.current && this.expired(this.current)) void this.reset();
    const old = this.current;
    if (edit && !old) return "没有可修改的房屋方案，请先告诉我房型和尺寸。";
    if (old?.view.status === "building") return this.describe(old);
    if (old?.view.status === "paused" && old.view.built > 0)
      return "现场已有施工进度。先说“继续建造”，或“取消建房”放弃图纸。已放好的方块不会被拆掉。";
    const seq = ++this.sequence;
    const small = change.style === "starter";
    const initial: HouseSpec =
      edit && old
        ? old.spec
        : {
            width: small ? 7 : 11,
            depth: small ? 7 : 13,
            height: small ? 6 : 9,
            style: "cottage",
            chimney: false,
            skylight: false,
            garden: false,
            balcony: false,
          };
    const timber = fromScratch || !!(old?.timber && edit);
    const reference = timber
      ? { online: false, ideas: {}, references: [] }
      : await this.search(change.style ?? initial.style);
    if (!valid() || seq !== this.sequence) return;
    const spec: HouseSpec = {
      ...initial,
      ...(edit || small ? {} : reference.ideas),
      ...change,
    };
    if (
      timber &&
      (spec.style !== "starter" ||
        !Number.isInteger(spec.width) ||
        spec.width < 7 ||
        spec.width > 25 ||
        !Number.isInteger(spec.depth) ||
        spec.depth < 7 ||
        spec.depth > 25 ||
        !Number.isInteger(spec.height) ||
        spec.height < 6 ||
        spec.height > 20 ||
        spec.chimney ||
        spec.skylight ||
        spec.garden ||
        spec.balcony)
    )
      return "从零建房支持纯橡木开窗木屋，宽和进深各 7 至 25 格，高 6 至 20 格。暂时不能自动准备其他房型或附加装饰所需的材料，已保留原方案。";
    const drawing = designHouse(spec);
    const blocks = timber ? openWindowTimber(drawing) : drawing;
    if (
      edit &&
      old?.spec.garden &&
      spec.garden &&
      old.spec.balcony !== spec.balcony &&
      old.spec.width === spec.width &&
      old.spec.depth === spec.depth
    ) {
      const issue = gardenEditIssue(old.view.blocks, blocks);
      if (issue) return issue;
    }
    const estimate = timber ? timberEstimate(blocks) : undefined;
    // This kit makes exactly five wooden axes. Reserve one use for the
    // table. Only offer it when four axes cannot cover the remaining cuts,
    // but five can. Do not inherit this capability on a revised preview.
    const cuts = estimate ? estimate.logs + Math.ceil((estimate.planks + 54) / 4) - 8 : 0;
    const offer = workshopSession && cuts > 4 * 59 - 1 && cuts <= 5 * 59 - 1 && workshopSession();
    // A resize keeps the approved preview point regardless of where the owner
    // has turned since. Only an explicit relocation can select another marker.
    const retain = edit && !requestedMarker && Object.keys(change).length > 0;
    const fixed = retain ? old?.origin : undefined;
    const marker = requestedMarker ?? (retain ? old?.marker : undefined);
    const match = marker
      ? (retain && old?.anchor) || locateHouseMarker(marker, owner, ownerYaw, read)
      : undefined;
    const anchor = match && "position" in match ? match : undefined;
    let locationIssue = match && "reason" in match ? match.reason : undefined;
    if (anchor && read(anchor.position)?.name.replace(/^minecraft:/u, "") !== anchor.block)
      locationIssue = "原标记已移动或消失，请重新指定标记。";
    const available = locationIssue
      ? undefined
      : site(read, owner, spec, fixed, spawn, anchor?.position);
    if (anchor && !available && !locationIssue)
      locationIssue = anchor.label + "标记旁放不下这版图纸。请缩小尺寸或重新选址。";
    const origin = fixed ?? available;
    const location =
      locationIssue ??
      (origin ? locationNote(origin) + (available ? "" : unavailable) : "仅展示设计。");
    const markerNote = anchor && available ? "紧邻" + anchor.label + "标记。" : "";
    const note =
      (estimate
        ? `开窗无玻璃。需 ${estimate.logs} 根橡木原木、${estimate.planks} 块橡木板。` +
          (offer
            ? `另用 25 板制台、木棍和 5 把木斧，6 板做 3 扇门，23 板在你周围搭带南门的 3×3 临时屋。空包共需采集 ${estimate.logs + Math.ceil((estimate.planks + 54) / 4)} 根原木。临时屋与可回收工作台会分别确认。`
            : `空包共需采集 ${estimate.total} 根原木。`) +
          `确认后按伐木设置在地板西北角 ${timberRadius(blocks)} 格内寻找天然橡树。`
        : reference.online
          ? "已检索 GrabCraft，按风格生成原创方案。"
          : "在线目录不可用，按本地样式生成。") +
      markerNote +
      location;
    const view: HouseDraft = {
      version: 1,
      siteReady: !!available,
      revision: ++this.revision,
      status: "preview",
      title: timber ? "生存开窗木屋" : names[spec.style],
      note,
      width: spec.width,
      depth: spec.depth,
      height: spec.height,
      blocks,
      references: reference.references,
      built: 0,
    };
    view.expiresAt = Date.now() + ttl;
    const next: Idea = {
      view,
      origin,
      spec,
      expires: view.expiresAt,
      timber,
      timberAssistance: {},
      ...(marker && { marker }),
      ...(anchor && { anchor }),
      ...(locationIssue && { locationIssue }),
    };
    if (offer && workshopSession && available) {
      const current = () => this.current === next && !this.expired(next) && workshopSession();
      const ask = (kind: "bench" | "shelter", at: Vec3) =>
        current() && next.workshop?.ask ? next.workshop.ask(kind, at) : Promise.resolve(false);
      const note = (event: Record<string, unknown>) => {
        if (event.event === "stopped" && typeof event.message === "string" && next.workshop)
          next.workshop.failure = event.message;
      };
      const woodTools = new HouseWoodTools((p) => ask("bench", p), current, note);
      const shelter = new HouseShelter((p) => ask("shelter", p), current, note);
      next.workshop = {
        current,
        sameSession: workshopSession,
        woodTools,
        shelter,
        night: new HouseNight(shelter, woodTools, current),
      };
    }
    this.stopRefresh();
    this.current = undefined;
    try {
      await this.write(view);
    } catch {
      if (!valid() || seq !== this.sequence) return;
      const cleared = await this.reset();
      return (
        "新预览没能保存，施工授权已撤销，我不会开工。" +
        (cleared
          ? "请检查白百合数据目录的写入权限。"
          : "桌面可能还显示旧图，请检查数据目录的写入权限。")
      );
    }
    if (!valid() || seq !== this.sequence) {
      if (seq === this.sequence) this.reset();
      return;
    }
    this.current = next;
    return this.describe(next, edit ? old : undefined);
  }
  authorize(resume: boolean) {
    const d = this.current;
    if (!d) return "当前没有待确认的图纸，先让我设计一座房子。";
    if (d.view.status === "building") return this.describe(d);
    if (this.lostSession(d)) {
      void this.reset();
      return lostSessionNotice;
    }
    if (this.expired(d)) {
      this.reset();
      return "原图纸已过期。请重新说明房型和尺寸，我会重新选址。";
    }
    if (d.locationIssue) return d.locationIssue;
    if (d.workshop && !d.workshop.current()) return "主人、维度或连接已变化，请重新预览再确认。";
    if (d.workshop?.night.stoppedReason) return d.workshop.night.stoppedReason;
    if (d.workshop && (!d.workshop.shelter.active || !d.workshop.woodTools.active))
      return "临时屋或工作台操作已停止。请检查现场和背包，重新预览后再决定。";
    if (!d.origin) return "当前只有模拟图，附近没有合适的空地。到平坦位置后说“重新选址”。";
    if (!d.view.siteReady) return unavailable;
    if (d.view.status === "completed") return "这版图纸已经全部建好。";
    if (resume !== (d.view.status === "paused"))
      return resume
        ? "还没有开工，请看图后说“确认建造”。"
        : this.waiting(d)
          ? waitNotice
          : pausedNotice(d.view, d.lastMissingLogs);
    return d.view.revision;
  }
  needsTimber(revision: number) {
    return !!this.current?.timber && this.current.view.revision === revision;
  }
  needsWorkshop(revision: number) {
    return this.current?.view.revision === revision && !!this.current.workshop;
  }
  campTask(revision: number) {
    if (this.current?.view.revision !== revision) return;
    const night = this.current.workshop?.night;
    return night?.stoppedReason ? undefined : night?.disclosure;
  }
  async run(ctx: ScoutContext, revision: number, approval?: TimberApproval) {
    const d = this.current;
    const stopped = (reply: string) => ({ status: "stopped" as const, reply });
    if (
      !d ||
      d.view.revision !== revision ||
      !d.origin ||
      !d.view.siteReady ||
      this.expired(d) ||
      !["preview", "paused"].includes(d.view.status)
    )
      return stopped("图纸、位置或连接已变，请重新预览确认。");
    const workshop = d.workshop;
    if (workshop?.night.stoppedReason) return stopped(workshop.night.stoppedReason);
    const camp = workshop?.night.disclosure;
    const current = () =>
      !!(
        this.current === d &&
        ctx.isCurrent() &&
        !ctx.signal.aborted &&
        (!workshop || workshop.current())
      );
    if (
      approval?.woodTools ||
      approval?.shelter ||
      approval?.night ||
      (workshop &&
        (!approval?.askWorkshop ||
          !(camp?.expectedActions ?? ["equip_item"]).every(
            (k) =>
              ctx.taskController.allowsTaskAction(ctx.taskLease, k) &&
              ctx.taskController.current()?.disclosure.expectedActions.includes(k),
          )))
    )
      return stopped("木斧或工作台权限与图纸不符，请重新预览确认。");
    let danger: string | undefined;
    const interrupted = new AbortController();
    const signal = AbortSignal.any([ctx.signal, interrupted.signal]);
    const live = () => current() && !danger;
    if (!live()) return stopped("施工授权已失效。");
    if (
      d.anchor &&
      ctx.minecraft.journeyCell?.(d.anchor.position)?.name.replace(/^minecraft:/u, "") !==
        d.anchor.block
    )
      return stopped("原址的标记已变化或地形尚未加载。请重新指定标记并查看图纸。");
    const location = locationNote(d.origin);
    this.stopRefresh();
    d.view.status = "building";
    delete d.lastMissingLogs;
    d.view.note = location + "正在复核现场和材料。说“停止建造”可暂停。";
    let unwatch: (() => void) | undefined;
    let offThreat: (() => void) | undefined;
    const pause = (message: string) => {
      if (!live() || !ctx.taskController.isLeaseLive(ctx.taskLease)) return;
      danger = message;
      interrupted.abort();
      if (ctx.executor.isBusy()) ctx.executor.stopAll({ preserveTask: true });
    };
    try {
      unwatch = ctx.minecraft?.watchOwnerSafety?.(ctx.ownerUsername, (reason) => {
        pause(
          reason === "hurt"
            ? "你受伤了，我已暂停施工和备料。请先到安全处，再说“继续建造”。"
            : "无法再确认你在现场，我已暂停施工和备料。等你安全回来后再继续建造。",
        );
      });
      if (d.timber) {
        // The first sighting can be inside the close zone. Close the building
        // lease's dispatch fence immediately, even during a path probe. Only
        // the separate survival controller can authorize a retreat.
        offThreat = ctx.minecraft.onEvent((event) => {
          if (event.kind !== "hostile_close" && event.kind !== "hostile_nearby") return;
          if (!live() || !ctx.taskController.isLeaseLive(ctx.taskLease)) return;
          if (event.kind === "hostile_nearby") {
            const p = ctx.minecraft.currentBotPosition?.();
            if (
              p &&
              Math.hypot(horizontal(event.position, p), event.position.y - p.y) > RETREAT_RADIUS
            )
              return;
          }
          pause("附近有敌对生物，已暂停备料和施工。等附近安全后再说“继续建造”。");
        });
      }
      await this.write(d.view);
      if (!live()) return stopped(danger ?? "施工授权已失效。");
      if (d.timber && !approval) return stopped("缺少伐木确认通道，不会采集或施工。");
      // Only the current task may resolve a prompt. The physical tool
      // and shelter state stays on this exact draft between approved legs.
      if (workshop && approval?.askWorkshop) {
        const ask = approval.askWorkshop;
        workshop.ask = async (kind, at, remaining, pickup) => {
          const permitted = () =>
            live() && ctx.taskController.isLeaseLive(ctx.taskLease) && !signal.aborted;
          if (!permitted()) return false;
          d.view.note =
            location +
            (kind === "bench"
              ? "临时工作台放置与回收位置"
              : kind === "shelter"
                ? "临时屋中心"
                : "过夜掩体中心") +
            "（" +
            [at.x, at.y, at.z].join("，") +
            "）" +
            (kind === "recover" && remaining === 10
              ? "，拆前视站位在中心格内向南侧柱脚靠一步，不离开这一格"
              : "") +
            (kind === "recover" && remaining !== undefined && remaining < 10
              ? (pickup ? "，先收回原地 1 根掉落并返回中心，再" : "，") +
                "只拆剩余 " +
                remaining +
                " 根原木"
              : "") +
            "。本项需要单独确认，请以游戏聊天中当前有效的提问为准。";
          await this.write(d.view);
          if (
            !permitted() ||
            !(await ask(kind, at, signal, permitted, remaining, pickup)) ||
            !permitted()
          )
            return false;
          d.view.note = location + workshop.night.location + "提问已结束，正在复核现场。";
          await this.write(d.view);
          return permitted();
        };
      }
      const detour = approval?.askDetour;
      const requestDetour: DetourRequest | undefined =
        detour && workshop
          ? async (at, witness) => {
              const current = () =>
                live() &&
                !signal.aborted &&
                ctx.taskController.isLeaseLive(ctx.taskLease) &&
                witness();
              if (!current()) return "changed";
              d.view.note =
                location +
                workshop.night.location +
                "本次绕行拾取目标格（" +
                [at.x, at.y, at.z].join("，") +
                "）。只取这 1 根原木，沿原路返回。请在游戏聊天里单独确认。";
              await this.write(d.view);
              if (!current()) return "changed";
              const result = await detour(signal, current);
              if (result !== "allowed") return result;
              if (!current()) return "changed";
              d.view.note =
                location + workshop.night.location + "已同意本次拾取，正在复核原木和往返路线。";
              await this.write(d.view);
              return current() ? "allowed" : "changed";
            }
          : undefined;
      const reason =
        camp && workshop && workshop.ask
          ? await workshop.night.execute(
              { ...ctx, signal, isCurrent: live },
              d.origin,
              workshop.ask,
              requestDetour,
            )
          : d.timber && approval
            ? await prepareHouseTimber(
                { ...ctx, signal, isCurrent: live },
                d.origin,
                d.view.blocks,
                {
                  ...approval,
                  assistance: d.timberAssistance,
                  ...(workshop && {
                    woodTools: workshop.woodTools,
                    shelter: workshop.shelter,
                    night: workshop.night,
                  }),
                },
                async (note) => {
                  if (!live()) throw Error("stale design");
                  d.view.note = location + note;
                  await this.write(d.view);
                },
                (built, missingLogs) => {
                  d.view.built = built;
                  d.lastMissingLogs = missingLogs;
                },
              )
            : undefined;
      if (!live()) return stopped(danger ?? "施工授权已失效。");
      if (reason && workshop?.night.invalidSeal) {
        const cleared = await this.reset();
        return stopped(reason + (cleared ? "" : "桌面旧图未能清除，请检查数据目录写入权限。"));
      }
      const result = reason
        ? { ...stopped(workshop?.failure ?? reason), built: d.view.built }
        : await runHouseConstruction(
            { ...ctx, signal, isCurrent: live },
            d.origin,
            d.view.blocks,
            async (n) => {
              if (!live()) throw Error("stale design");
              d.view.built = n;
              d.view.note = location + "正在施工。说“停止建造”可暂停。";
              if (n % 8 === 0) await this.write(d.view);
            },
            d.timber
              ? async (distance) => {
                  if (!live()) throw Error("stale design");
                  d.view.note =
                    location + "材料已齐，正在步行返回工地，直线距离约 " + distance + " 格。";
                  await this.write(d.view);
                }
              : undefined,
          );
      if (danger && current()) return { ...stopped(danger), built: d.view.built };
      if (this.current === d) {
        if (
          result.built > 0 ||
          result.status === "completed" ||
          ("verifiedZero" in result && result.verifiedZero)
        )
          d.view.built = result.built;
        if ("missingLogs" in result) d.lastMissingLogs = result.missingLogs;
        d.view.note = location + (workshop?.night.location ?? "") + result.reply;
        d.view.status = result.status === "completed" ? "completed" : "paused";
        this.setDeadline(d);
        await this.write(d.view);
      }
      return result;
    } catch {
      return stopped(
        danger ?? "施工进度写入中断，已停工。请检查白百合数据目录权限，续建时会重新核对现场。",
      );
    } finally {
      if (workshop) delete workshop.ask;
      offThreat?.();
      unwatch?.();
      if (this.current === d && this.lostSession(d)) await this.reset();
      if (this.current === d && d.view.status === "building") {
        d.view.status = "paused";
        d.view.note =
          location + (workshop?.night.location ?? "") + (danger ?? "已暂停，续建前会复核现场。");
        this.setDeadline(d);
        await this.write(d.view).catch(() => {});
      }
    }
  }
}
