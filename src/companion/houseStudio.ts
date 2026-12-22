import { join } from "node:path";
import { AtomicJsonFile } from "../storage/atomicJsonFile.js";
import type { Vec3 } from "../domain/types.js";
import type { ScoutContext } from "./resourceExploration.js";
import type { Terrain } from "./journeyRoute.js";
import { designHouse, type HouseSpec, type HouseVoxel } from "./houseDesign.js";
import { runHouseConstruction } from "./houseConstruction.js";
import { findHouseReferences, type HouseReference } from "./houseReferences.js";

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
type Idea = { spec: HouseSpec; view: HouseDraft; origin: Vec3 | undefined; expires: number };
const names = {
  starter: "原木小屋",
  chalet: "雪岭木屋",
  modern: "晴光别墅",
  sakura: "樱庭重檐",
  cottage: "红砖乡舍",
};
const ttl = 20 * 60 * 1000;
export function houseControl(text: string) {
  const s = text.trim();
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
const unavailable = "原址无法容纳这版房屋，或地形还没加载。可修改图纸或说“重新选址”。";
function site(
  read: Terrain,
  owner: Vec3 | undefined,
  spec: HouseSpec,
  fixed?: Vec3,
): Vec3 | undefined {
  const { width: w, depth: d, height: h } = spec;
  const seen = new Map<string, ReturnType<Terrain>>();
  function terrain(x: number, y: number, z: number) {
    const k = x + "," + y + "," + z;
    if (!seen.has(k)) seen.set(k, read({ x, y, z }));
    return seen.get(k);
  }
  function clear(x: number, y: number, z: number) {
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
  const x = Math.floor(owner.x),
    y = Math.floor(owner.y),
    z = Math.floor(owner.z);
  for (const stretch of [0, 3, 6, 9])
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
  constructor(
    private publish: DraftPublisher,
    private search = findHouseReferences,
  ) {}
  private write(value: HouseDraft | null) {
    const job = this.writes.then(() => this.publish(value ? { ...value } : null));
    this.writes = job.catch(() => {});
    return job;
  }
  reset() {
    this.sequence++;
    this.current = undefined;
    return this.write(null).then(
      () => true,
      () => false,
    );
  }
  private expired(d: Idea) {
    return (d.view.status === "preview" || d.view.status === "paused") && d.expires <= Date.now();
  }
  context() {
    const d = this.current;
    return d && !this.expired(d)
      ? { revision: d.view.revision, ...d.spec, status: d.view.status, built: d.view.built }
      : null;
  }
  private describe(d: Idea) {
    const v = d.view;
    if (v.status === "building")
      return `正在建造第${v.revision}版${v.title}，已建 ${v.built}/${v.blocks.length} 块。说“停止建造”可暂停。`;
    const summary = `第${v.revision}版 ${v.title}，${v.width}×${v.depth}×${v.height}，共${v.blocks.length}块。`;
    if (!d.origin) return summary + "附近没找到完整空地，换到平地说“重新选址”。";
    const located = summary + "位置已标在桌面方案中。";
    if (!v.siteReady) return located + unavailable;
    if (v.status === "completed") return located + "已核实全部方块。";
    if (v.status === "paused") return located + "说“继续建造”复核并续建。";
    return located + "在白百合窗口看预览，可以继续改。按此图开工请单独说“确认建造”。";
  }
  show() {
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
    const reference = await this.search(change.style ?? initial.style);
    if (!valid() || seq !== this.sequence) return;
    const spec: HouseSpec = { ...initial, ...(edit || small ? {} : reference.ideas), ...change };
    const blocks = designHouse(spec);
    // Only an empty edit requests relocation. Keep the anchor even if the new
    // footprint is blocked so a later resize can revalidate the original site.
    const fixed = edit && Object.keys(change).length > 0 ? old?.origin : undefined;
    const available = site(read, owner, spec, fixed);
    const origin = fixed ?? available;
    const location = origin
      ? locationNote(origin) + (available ? "" : unavailable)
      : "仅展示设计。";
    const note =
      (reference.online
        ? "已检索 GrabCraft，按风格生成原创方案。"
        : "在线目录不可用，按本地样式生成。") + location;
    const view: HouseDraft = {
      version: 1,
      siteReady: !!available,
      revision: ++this.revision,
      status: "preview",
      title: names[spec.style],
      note,
      width: spec.width,
      depth: spec.depth,
      height: spec.height,
      blocks,
      references: reference.references,
      built: 0,
    };
    view.expiresAt = Date.now() + ttl;
    const next: Idea = { view, origin, spec, expires: view.expiresAt };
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
    return this.describe(next);
  }
  authorize(resume: boolean) {
    const d = this.current;
    if (!d) return "当前没有待确认的图纸，先让我设计一座房子。";
    if (d.view.status === "building") return this.describe(d);
    if (this.expired(d)) {
      this.reset();
      return "原图纸已过期。请重新说明房型和尺寸，我会重新选址。";
    }
    if (!d.origin) return "当前只有模拟图，附近没有合适的空地。到平坦位置后说“重新选址”。";
    if (!d.view.siteReady) return unavailable;
    if (d.view.status === "completed") return "这版图纸已经全部建好。";
    if (resume !== (d.view.status === "paused"))
      return resume ? "还没有开工，请看图后说“确认建造”。" : "已有施工记录，核对后说“继续建造”。";
    return d.view.revision;
  }
  async run(ctx: ScoutContext, revision: number) {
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
    const live = () => !!(this.current === d && ctx.isCurrent() && !ctx.signal.aborted);
    if (!live()) return stopped("施工授权已失效。");
    const location = locationNote(d.origin);
    d.view.status = "building";
    d.view.note = location + "正在复核现场和材料。说“停止建造”可暂停。";
    try {
      await this.write(d.view);
      if (!live()) return stopped("施工授权已失效。");
      const result = await runHouseConstruction(ctx, d.origin, d.view.blocks, async (n) => {
        if (!live()) throw Error("stale design");
        d.view.built = n;
        d.view.note = location + "正在施工。说“停止建造”可暂停。";
        if (n % 8 === 0) await this.write(d.view);
      });
      if (this.current === d) {
        if (result.built > 0 || result.status === "completed") d.view.built = result.built;
        d.view.note = location + result.reply;
        d.view.status = result.status === "completed" ? "completed" : "paused";
        d.expires = Date.now() + ttl;
        d.view.expiresAt = d.expires;
        await this.write(d.view);
      }
      return result;
    } catch {
      return stopped("施工进度写入中断，已停工。请检查白百合数据目录权限，续建时会重新核对现场。");
    } finally {
      if (this.current === d && d.view.status === "building") {
        d.view.status = "paused";
        d.expires = Date.now() + ttl;
        d.view.expiresAt = d.expires;
        d.view.note = location + "已暂停，续建前会复核现场。";
        await this.write(d.view).catch(() => {});
      }
    }
  }
}
