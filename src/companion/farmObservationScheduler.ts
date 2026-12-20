import type { Vec3 } from "../domain/types.js";

export interface FarmObservationSchedule {
  readonly worldId?: string;
  readonly worldGeneration: number;
  readonly position: Vec3;
  readonly earliestAt: number;
  readonly purpose: "wheat_maturity";
  readonly runtimeTaskKey?: string;
}

export type PersistableFarmObservationSchedule = Omit<FarmObservationSchedule, "runtimeTaskKey"> & {
  readonly worldId: string;
};

export interface FarmObservationDue {
  readonly worldGeneration: number;
  readonly position: Vec3;
  readonly purpose: "wheat_maturity";
  readonly runtimeTaskKey?: string;
}

function boundedPosition(position: Vec3): Vec3 {
  if (
    !Number.isSafeInteger(position.x) ||
    !Number.isSafeInteger(position.y) ||
    !Number.isSafeInteger(position.z)
  ) {
    throw new Error("farm observation position is invalid");
  }
  return { x: position.x, y: position.y, z: position.z };
}

/** Schedules observation only; all Minecraft actions remain owned by the action queue. */
export class FarmObservationScheduler {
  readonly #scheduled: FarmObservationSchedule[] = [];

  schedule(input: FarmObservationSchedule): void {
    if (
      input.worldId !== undefined &&
      (input.worldId.length < 1 ||
        input.worldId.length > 160 ||
        /[\u0000-\u001f\u007f]/u.test(input.worldId))
    ) {
      throw new Error("farm observation world id is invalid");
    }
    if (!Number.isSafeInteger(input.worldGeneration) || input.worldGeneration < 0) {
      throw new Error("farm observation world generation is invalid");
    }
    if (!Number.isFinite(input.earliestAt)) throw new Error("farm observation time is invalid");
    const scheduled: FarmObservationSchedule = {
      ...(input.worldId === undefined ? {} : { worldId: input.worldId }),
      worldGeneration: input.worldGeneration,
      position: boundedPosition(input.position),
      earliestAt: input.earliestAt,
      purpose: "wheat_maturity",
      ...(input.runtimeTaskKey === undefined ? {} : { runtimeTaskKey: input.runtimeTaskKey }),
    };
    const duplicateIndex = this.#scheduled.findIndex(
      (candidate) =>
        candidate.worldId === scheduled.worldId &&
        candidate.worldGeneration === scheduled.worldGeneration &&
        candidate.runtimeTaskKey === scheduled.runtimeTaskKey &&
        candidate.position.x === scheduled.position.x &&
        candidate.position.y === scheduled.position.y &&
        candidate.position.z === scheduled.position.z,
    );
    if (duplicateIndex >= 0) {
      const duplicate = this.#scheduled[duplicateIndex]!;
      this.#scheduled[duplicateIndex] = {
        ...(scheduled.worldId === undefined ? {} : { worldId: scheduled.worldId }),
        worldGeneration: scheduled.worldGeneration,
        position: scheduled.position,
        earliestAt: Math.min(duplicate.earliestAt, scheduled.earliestAt),
        purpose: "wheat_maturity",
        ...(scheduled.runtimeTaskKey === undefined
          ? {}
          : { runtimeTaskKey: scheduled.runtimeTaskKey }),
      };
      return;
    }
    this.#scheduled.push(scheduled);
    if (this.#scheduled.length > 32) this.#scheduled.splice(0, this.#scheduled.length - 32);
  }

  hasPending(worldGeneration: number, runtimeTaskKey?: string): boolean {
    return this.#scheduled.some(
      (scheduled) =>
        scheduled.worldGeneration === worldGeneration &&
        (runtimeTaskKey === undefined || scheduled.runtimeTaskKey === runtimeTaskKey),
    );
  }

  cancelTask(runtimeTaskKey: string): number {
    let cancelled = 0;
    for (let index = this.#scheduled.length - 1; index >= 0; index -= 1) {
      if (this.#scheduled[index]?.runtimeTaskKey !== runtimeTaskKey) continue;
      this.#scheduled.splice(index, 1);
      cancelled += 1;
    }
    return cancelled;
  }

  snapshot(): readonly FarmObservationSchedule[] {
    return this.#scheduled.map((scheduled) => ({
      ...(scheduled.worldId === undefined ? {} : { worldId: scheduled.worldId }),
      worldGeneration: scheduled.worldGeneration,
      position: { ...scheduled.position },
      earliestAt: scheduled.earliestAt,
      purpose: scheduled.purpose,
      ...(scheduled.runtimeTaskKey === undefined
        ? {}
        : { runtimeTaskKey: scheduled.runtimeTaskKey }),
    }));
  }

  restoreForWorld(
    inputs: readonly PersistableFarmObservationSchedule[],
    worldId: string,
    worldGeneration: number,
  ): number {
    let restored = 0;
    for (const input of inputs.slice(-32)) {
      if (input.worldId !== worldId) continue;
      this.schedule({
        worldId,
        worldGeneration,
        position: input.position,
        earliestAt: input.earliestAt,
        purpose: "wheat_maturity",
      });
      restored += 1;
    }
    return restored;
  }

  cancelWorld(worldGeneration: number): void {
    for (let index = this.#scheduled.length - 1; index >= 0; index -= 1) {
      if (this.#scheduled[index]?.worldGeneration === worldGeneration)
        this.#scheduled.splice(index, 1);
    }
  }

  due(now: number): readonly FarmObservationDue[] {
    if (!Number.isFinite(now)) throw new Error("farm observation time is invalid");
    const due: FarmObservationDue[] = [];
    for (let index = this.#scheduled.length - 1; index >= 0; index -= 1) {
      const scheduled = this.#scheduled[index];
      if (!scheduled || scheduled.earliestAt > now) continue;
      this.#scheduled.splice(index, 1);
      due.unshift({
        worldGeneration: scheduled.worldGeneration,
        position: { ...scheduled.position },
        purpose: scheduled.purpose,
        ...(scheduled.runtimeTaskKey === undefined
          ? {}
          : { runtimeTaskKey: scheduled.runtimeTaskKey }),
      });
    }
    return due;
  }

  nextDueAt(): number | undefined {
    return this.#scheduled.reduce<number | undefined>(
      (earliest, scheduled) =>
        earliest === undefined || scheduled.earliestAt < earliest ? scheduled.earliestAt : earliest,
      undefined,
    );
  }
}
