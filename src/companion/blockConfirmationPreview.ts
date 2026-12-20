import type { ConfirmationStore } from "../safety/confirmationStore.js";
import type { MinecraftPort, BreakPreview } from "../minecraft/minecraftPort.js";
import type { TaskLease } from "../safety/taskBudget.js";

/** Follow the existing confirmation store. Neither this timer nor the
 * renderer can expire, accept, deny or reschedule an operation. */
export function observeBlockConfirmations(
  store: ConfirmationStore,
  tasks: { current(): { lease: TaskLease } | null; isLeaseLive(lease: TaskLease): boolean },
  minecraft: Pick<MinecraftPort, "beginBreakPreview">,
): () => void {
  if (!minecraft.beginBreakPreview) return () => {};
  let active: BreakPreview | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let ids = "";
  let stopped = false;
  const retire = () => {
    clearInterval(timer);
    timer = undefined;
    const handle = active;
    active = undefined;
    try {
      handle?.clear();
    } catch {
      /* The remote preview also has a TTL. */
    }
  };
  const update = (heartbeat = false) => {
    if (stopped) return;
    try {
      const lease = tasks.current()?.lease;
      const targets = lease && tasks.isLeaseLive(lease) ? store.pendingBreakTargets(lease) : [];
      const next = targets.map((t) => t.id).join(",");
      if (next === ids) {
        // Don't revive an invalidated target on an unrelated change.
        if (heartbeat && active && !active.refresh()) retire();
        return;
      }
      ids = next;
      retire();
      if (!targets.length || stopped) return;
      active = minecraft.beginBreakPreview?.(
        targets.map(({ position, blockName }) => ({ position, blockName })),
      );
      if (active) {
        timer = setInterval(() => update(true), 2000);
        timer.unref();
      }
    } catch {
      retire();
    }
  };
  const unbind = store.onGameActionsChanged(() => update());
  update();
  return () => {
    stopped = true;
    unbind();
    retire();
  };
}
