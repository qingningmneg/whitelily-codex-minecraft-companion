import type { AttributedActionResult } from "../actions/actionExecutor.js";
import type { LocalCommand } from "../commands/commandParser.js";
import type { GameAction, Vec3 } from "../domain/types.js";
import type { TaskLease } from "../safety/taskBudget.js";
import type { ActiveTask } from "./taskController.js";

export const blockedLinesNotice =
  "回复分行后含有不适合公开发送的内容，我拦下了整段。可以让我只说明结论。";
export const blockedCommandNotice =
  "这条回复可能被游戏识别成命令，我没有发送。可以让我用普通文字说明。";
const steps: Record<GameAction["kind"], readonly [name: string, advice: string]> = {
  say: ["发送消息", "请检查游戏聊天是否可用。"],
  move_to: ["移动", "请选一处可站立的落脚点，或者让我先走到近处。"],
  follow_owner: ["跟随", "请在附近安全的平地等我，再让我跟上。"],
  jump: ["跳跃", "请确认头顶有空间，前方有落脚点。"],
  look_at: ["转向目标", "请靠近一点，确保我们之间没有遮挡。"],
  dig_block: ["挖掘", "请先核对目标方块还在不在，以及手里的工具是否合适。"],
  place_block: ["放置方块", "请核对材料、放置空间和相邻支撑，避免重复搭建。"],
  craft_item: ["合成", "请先核对背包里的成品、原料和附近的工作台。"],
  smelt_item: ["烧炼", "请先检查熔炉的原料、燃料和输出格。"],
  collect_dropped: ["拾取物品", "请先核对背包和地上的掉落物。"],
  equip_item: ["装备物品", "请先确认背包里有对应的装备。"],
  attack_hostile: ["抵御敌人", "请先退到安全处，确认周围的敌人。"],
  approach_food_fish: ["靠近鱼群", "请换到水边安全的落脚点。"],
  attack_food_fish: ["捕鱼", "请先核对水里的鱼和背包里的鱼获。"],
  wait: ["等待", "请说明还要等多久，或要等什么条件。"],
  fish: ["钓鱼", "请核对背包里的鱼获和鱼竿，确认附近有开阔水面。"],
  consume_item: ["进食", "请先确认饥饿值和背包余量。"],
  transfer_item: ["交付物品", "请核对背包和接收位置，避免重复交付。"],
  sleep_in_bed: ["上床休息", "请确认床位空着，周围没有怪物。"],
  wake_up: ["起床", "请检查角色是否还在床上。"],
  till_soil: ["耕地", "请检查泥土上方的空间和锄头。"],
  plant_crop: ["播种", "请核对耕地、种子和已经种下的幼苗。"],
  harvest_crop: ["收获", "请先核对成熟作物和背包里的收获。"],
};

type StepRecord = {
  lease: TaskLease;
  world: number;
  kind: GameAction["kind"];
  status: AttributedActionResult["result"]["status"];
  reached: number;
  cause: "timeout" | "seeds" | "ingredients" | "other";
  unchanged: boolean;
};

function same(
  record: StepRecord | undefined,
  lease: TaskLease,
  world: number,
): record is StepRecord {
  return (
    record?.world === world &&
    record.lease.id === lease.id &&
    record.lease.startedAt === lease.startedAt
  );
}

// A block inspection can include optional positioning. This only controls
// how to describe the query, never the permission to perform any action.
export function isBlockInspection(task: ActiveTask) {
  const actions = task.disclosure.expectedActions;
  return (
    !task.disclosure.resourceGoal &&
    !task.disclosure.goalMode &&
    actions.some((k) => k === "find_blocks" || k === "inspect_block") &&
    actions.every((k) =>
      [
        "get_state",
        "find_block",
        "find_blocks",
        "inspect_block",
        "move_to",
        "look_at",
        "say",
      ].includes(k),
    )
  );
}

// Keep only the current task's bounded, redacted observation. No player names,
// coordinates, raw action payloads, model output or exception strings survive.
export class TaskFailureContext {
  private last?: StepRecord;
  hasActionReceipt(task: ActiveTask, world: number) {
    return same(this.last, task.lease, world);
  }
  observe(
    event: AttributedActionResult,
    current: TaskLease | undefined,
    world: number,
    position: () => Vec3 | undefined,
  ) {
    const { taskLease, action, result } = event;
    if (
      !taskLease ||
      !current ||
      event.worldGeneration !== world ||
      current.id !== taskLease.id ||
      current.startedAt !== taskLease.startedAt
    )
      return;
    let reached = same(this.last, current, world) ? this.last.reached : 0;
    if (action.kind === "move_to" && result.status === "completed") {
      try {
        const now = position();
        if (
          now &&
          (["x", "y", "z"] as const).every(
            (k) => Number.isFinite(now[k]) && Math.floor(now[k]) === Math.floor(action.position[k]),
          )
        )
          reached++;
      } catch {
        // Missing live feet are never evidence of arrival.
      }
    }
    this.last = {
      lease: { ...taskLease },
      world,
      kind: action.kind,
      status: result.status,
      reached,
      cause:
        result.status === "failed" && result.reason.includes("timed out")
          ? "timeout"
          : result.status === "denied" &&
              action.kind === "harvest_crop" &&
              result.reason === "RESOURCE_SEEDS_UNAVAILABLE"
            ? "seeds"
            : result.status === "failed" &&
                action.kind === "craft_item" &&
                result.reason.includes("no craftable recipe")
              ? "ingredients"
              : "other",
      unchanged: result.status === "failed" && result.worldMutated === false,
    };
  }

  completedOwnerApproach(task: ActiveTask, world: number): boolean {
    const last = this.last;
    return (
      same(last, task.lease, world) &&
      last.kind === "follow_owner" &&
      last.status === "completed" &&
      !task.disclosure.resourceGoal &&
      !task.disclosure.goalMode &&
      !task.constraints?.walkDestination &&
      task.disclosure.expectedActions.includes("follow_owner") &&
      task.disclosure.expectedActions.every((kind) =>
        ["move_to", "follow_owner", "get_state"].includes(kind),
      )
    );
  }

  describe(
    task: ActiveTask,
    world: number,
    hasQuery = false,
    busy = false,
    toolFailure = false,
  ): string {
    const last = this.last;
    if (
      toolFailure &&
      (!same(last, task.lease, world) || !(last.status === "failed" || last.status === "denied"))
    )
      return "游戏动作报告失败，但无法确认是哪一步。请先核对位置和背包，避免重复操作。";
    if (!same(last, task.lease, world)) {
      if (busy)
        return "仍有游戏操作在收尾，这次没有核实执行结果。请先检查位置和背包，避免重复操作。";
      if (hasQuery && isBlockInspection(task))
        return "还没能核实你指的方块和位置。请告诉我具体方块种类，或它旁边能辨认的地标。";
      if (hasQuery)
        return "查询停在核对结果这一步，现有信息还不足以确认目标。请缩小查询范围或指定物品。";
      const planned = task.disclosure.expectedActions.filter((kind): kind is GameAction["kind"] =>
        Object.hasOwn(steps, kind),
      );
      if (!planned.length) return "没有收到可核实的查询结果。请指定要查的物品或区域。";
      if (planned.length > 2)
        return "任务停在制定步骤时，没有核实到游戏动作。请先指定一个要处理的目标，我再核对现场。";
      const name = planned.map((k) => steps[k][0]).join("、");
      const relevant =
        planned.find((k) => !["say", "wait", "jump", "move_to"].includes(k)) ?? planned[0]!;
      return `本次没有收到“${name}”的执行记录。${steps[relevant][1]}`;
    }
    const [name, advice] = steps[last.kind];
    const prefix = last.reached ? `已核实到达 ${last.reached} 个移动落点。` : "";
    switch (last.status) {
      case "confirmation_required":
        return prefix + `“${name}”需要确认，这一步没有执行。请重新核对目标后再授权。`;
      case "confirmation_invalid":
        return prefix + `“${name}”的确认已经无效，这一步没有执行。请重新发起请求。`;
      case "denied":
        return (
          prefix +
          (last.cause === "seeds"
            ? "没能确认有可用的种子，我先不收割，以免无法补种。请检查背包里的小麦种子。"
            : `“${name}”被安全检查拦下了，这一步没有执行。${advice}`)
        );
      case "cancelled":
        return prefix + `“${name}”已中断，还不能确认最后的结果。${advice}`;
      case "completed":
        if (last.kind === "move_to" && last.reached === 0)
          return "我尝试过移动，但还没核实走到了目标位置。" + advice;
        // After a completed chat action on a block lookup task, keep the
        // verified arrival and ask for a reference. The action list alone
        // cannot establish what was found.
        if (last.kind === "say" && last.reached > 0 && !task.disclosure.resourceGoal) {
          const actions = task.disclosure.expectedActions;
          const lookup = ["find_block", "find_blocks", "inspect_block"];
          const observation = ["get_state", "move_to", "look_at", "say", ...lookup];
          if (
            actions.includes("move_to") &&
            actions.some((kind) => lookup.includes(kind)) &&
            actions.every((kind) => observation.includes(kind))
          )
            return prefix + "要核对目标方块，请告诉我它在你的哪个方向、大约离你几格。";
        }
        return prefix + `“${name}”这一步已经执行，但还没核实整个目标。${advice}`;
      case "failed": {
        if (last.cause === "ingredients")
          return prefix + "没找到当前材料能合成的配方。请先核对原料和工作台。";
        const reason = last.cause === "timeout" ? "超时了" : "没有成功";
        return (
          prefix +
          `“${name}”${reason}。${last.unchanged ? "这一步没有改变游戏状态。" : "实际结果还未核实。"}${advice}`
        );
      }
    }
  }
}

export function commandFailureNotice(kind: LocalCommand["kind"]): string {
  switch (kind) {
    case "allow":
    case "deny":
      return "没有确认这次授权处理的结果。请查看当前待确认的操作，别重复使用旧编号。";
    case "memory_search":
    case "memory_show":
      return "没能读取记忆列表，请在软件里检查当前的记忆范围和存档。";
    case "memory_clear":
    case "memory_forget":
      return "记忆删除结果未核实。请先查看记忆列表，避免重复删除。";
    case "mode":
      return "没能核实模式切换结果，请在软件里查看当前模式。";
    case "stop":
    case "pause":
      return "还没核实角色是否已停止。请在软件里检查任务状态，必要时断开游戏连接。";
    case "resume":
      return "没能确认恢复状态，请在软件里检查模型连接和游戏连接。";
    case "status":
      return "读取当前状态时中断了，请查看软件里的连接状态和最近日志。";
  }
}
