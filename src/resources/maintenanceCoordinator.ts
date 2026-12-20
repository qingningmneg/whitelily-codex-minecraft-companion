import { randomBytes, randomUUID } from "node:crypto";
import type { ActionResult } from "../actions/actionExecutor.js";
import type { Vec3 } from "../domain/types.js";
import type { InspectedBlock } from "../minecraft/minecraftPort.js";
import { trustedWheatAge } from "./wheatAge.js";
import { isSaveResourceScope } from "../world/saveIdentity.js";
import type { MaintenanceRepository } from "./maintenanceRepository.js";
import {
  LegacyMaintenanceReviewService,
  type LegacyReviewAuthority,
} from "./legacyMaintenanceReview.js";
import {
  LegacyMaintenanceReviewError,
  unavailableLegacyMaintenanceReview,
  type LegacyMaintenanceReviewPort,
} from "./legacyMaintenanceReviewTypes.js";
import {
  maintenanceRecordsSchema,
  type MaintenanceRecord,
  type MaintenanceStoreAccess,
} from "./maintenanceStore.js";
import {
  evaluateHarvestPolicy,
  type HarvestPolicyDecision,
  type HarvestPolicyInput,
} from "./resourcePolicy.js";

export interface HarvestPreparationInput {
  worldId: string;
  worldGeneration: number;
  sourceGoalId: string;
  plot: Vec3;
  policy: HarvestPolicyInput;
  isCurrent(): boolean;
  revalidate(): Promise<HarvestPolicyInput>;
}
export interface TrustedHarvestEvidence {
  /** Exact internal decision identity; never a model-supplied record or position. */
  preparation: HarvestPolicyDecision;
  result: ActionResult;
  dispatched?: boolean;
}
export interface TrustedPlotEvidence {
  worldId: string;
  worldGeneration: number;
  observedAt: number;
  block: InspectedBlock;
}
export interface MaintenanceView {
  status: "ready" | "unavailable";
  outstandingPlots: number;
  restoredPlots: number;
  needsInspection: number;
  reasonCodes: readonly string[];
}
interface PreparedTicket {
  record: MaintenanceRecord;
  worldGeneration: number;
  generation: number;
  bootstrap: boolean;
  consumed: boolean;
}
function samePlot(a: Vec3, b: Vec3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}
function deny(reasonCode: string): HarvestPolicyDecision {
  return { allowed: false, reasonCode, requiredRestoration: "replant", reservedBlockChanges: 2 };
}

/** Persistent obligations and observations, not a scheduler of physical Minecraft work. */
export class MaintenanceCoordinator {
  private records: MaintenanceRecord[] = [];
  private initialized = false;
  private initialization: Promise<void> | undefined;
  private persistenceFailed = false;
  private generation = 0;
  private tail: Promise<void> = Promise.resolve();
  private readonly tickets = new WeakMap<HarvestPolicyDecision, PreparedTicket>();
  private readonly activePreparations = new Map<string, PreparedTicket>();
  private readonly bootstrapAttempts = new Map<string, number>();
  private reviewPort: LegacyMaintenanceReviewPort | undefined;
  constructor(
    private readonly dependencies: {
      store: MaintenanceStoreAccess;
      legacyRepository?: MaintenanceRepository;
      legacyReviewAuthority?: () => LegacyReviewAuthority;
      isWorldCurrent(worldId: string, generation: number): boolean;
      now?: () => Date;
      createId?: () => string;
    },
  ) {
    if (dependencies.legacyRepository && dependencies.store !== dependencies.legacyRepository)
      throw new Error("RESOURCE_MAINTENANCE_REPOSITORY_MISMATCH");
  }

  isMaintenanceAvailable(): boolean {
    return (
      this.initialized &&
      !this.persistenceFailed &&
      (this.dependencies.legacyRepository === undefined ||
        this.dependencies.legacyRepository.viewState() === "ready")
    );
  }

  refreshMaintenanceView(assertCurrent: () => void): Promise<void> {
    return this.serialize(async () => {
      const repository = this.dependencies.legacyRepository;
      if (!repository) {
        await this.initialize();
        assertCurrent();
        return;
      }
      await repository.refreshView(assertCurrent, (records) => this.installRecords(records));
    });
  }

  legacyReview(): LegacyMaintenanceReviewPort {
    if (this.reviewPort) return this.reviewPort;
    const repository = this.dependencies.legacyRepository;
    const captureAuthority = this.dependencies.legacyReviewAuthority;
    if (!repository || !captureAuthority) return unavailableLegacyMaintenanceReview;
    return (this.reviewPort = new LegacyMaintenanceReviewService({
      repository,
      serialize: (operation) => this.serialize(operation),
      captureAuthority: () => {
        const assertNoPreparation = () => {
          if (this.activePreparations.size !== 0)
            throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_NOT_IDLE");
        };
        assertNoPreparation();
        const authority = captureAuthority();
        return {
          ...authority,
          assertCurrent: () => {
            assertNoPreparation();
            authority.assertCurrent();
          },
        };
      },
      now: () => performance.now(),
      clock: () => this.now(),
      createToken: () => randomBytes(16).toString("hex"),
      invalidateActions: () => this.invalidateActiveActions(),
      installView: (records) => this.installRecords(records),
    }));
  }

  isHarvestPreparationCurrent(preparation: HarvestPolicyDecision): boolean {
    if (!this.isMaintenanceAvailable()) return false;
    if (preparation.requiredRestoration === "none") return preparation.allowed;
    const ticket = this.tickets.get(preparation);
    return (
      !!ticket &&
      !ticket.consumed &&
      ticket.generation === this.generation &&
      this.dependencies.isWorldCurrent(ticket.record.worldId, ticket.worldGeneration) &&
      this.activePreparations.get(ticket.record.id) === ticket
    );
  }

  private installRecords(records: MaintenanceRecord[]): void {
    this.records = maintenanceRecordsSchema.parse(records);
    this.initialized = true;
    this.persistenceFailed = false;
  }

  initialize(): Promise<void> {
    if (this.dependencies.legacyRepository)
      return this.isMaintenanceAvailable()
        ? Promise.resolve()
        : Promise.reject(new Error("RESOURCE_MAINTENANCE_UNAVAILABLE"));
    return (this.initialization ??= this.dependencies.store
      .load()
      .then((rows) => {
        this.records = maintenanceRecordsSchema.parse(rows);
        this.initialized = true;
      })
      .catch((error: unknown) => {
        this.persistenceFailed = true;
        throw error;
      }));
  }
  beforeHarvest(input: HarvestPreparationInput): HarvestPolicyDecision {
    if (!this.isMaintenanceAvailable()) return deny("RESOURCE_MAINTENANCE_UNAVAILABLE");
    if (
      !input.isCurrent() ||
      !this.dependencies.isWorldCurrent(input.worldId, input.worldGeneration)
    )
      return deny("RESOURCE_HARVEST_AUTHORITY_CHANGED");
    return this.policy(input, input.policy);
  }
  prepareHarvest(input: HarvestPreparationInput): Promise<HarvestPolicyDecision> {
    const generation = this.generation;
    const current = () =>
      generation === this.generation &&
      input.isCurrent() &&
      this.dependencies.isWorldCurrent(input.worldId, input.worldGeneration);
    return this.serialize(async () => {
      try {
        await this.initialize();
      } catch {
        return deny("RESOURCE_MAINTENANCE_UNAVAILABLE");
      }
      if (!current()) return deny("RESOURCE_HARVEST_AUTHORITY_CHANGED");
      const decision = this.beforeHarvest(input);
      if (!decision.allowed || decision.requiredRestoration === "none") return decision;
      const previous = this.records.find(
        (row) => row.worldId === input.worldId && samePlot(row.plot, input.plot),
      );
      if (!previous && this.records.filter((row) => row.worldId === input.worldId).length >= 256)
        return deny("RESOURCE_MAINTENANCE_CAPACITY");
      const record: MaintenanceRecord = {
        id: previous?.id ?? (this.dependencies.createId ?? randomUUID)(),
        worldId: input.worldId,
        plot: structuredClone(input.plot),
        sourceGoalId: input.sourceGoalId,
        status: "prepared",
        revision: (previous?.revision ?? 0) + 1,
        updatedAt: this.timestamp(),
      };
      const rows = this.records.filter((row) => row !== previous).concat(record);
      try {
        if (!(await this.save(rows, current))) return deny("RESOURCE_MAINTENANCE_CONFLICT");
      } catch {
        return deny("RESOURCE_MAINTENANCE_UNAVAILABLE");
      }
      if (!current()) return deny("RESOURCE_HARVEST_AUTHORITY_CHANGED");
      let conditions: HarvestPolicyInput;
      try {
        conditions = await input.revalidate();
      } catch {
        return deny("RESOURCE_QUERY_UNAVAILABLE");
      }
      if (!current()) return deny("RESOURCE_HARVEST_AUTHORITY_CHANGED");
      if (
        conditions.resourceKind !== input.policy.resourceKind ||
        conditions.goalMode !== input.policy.goalMode
      )
        return deny("RESOURCE_HARVEST_AUTHORITY_CHANGED");
      const finalDecision = this.policy(input, conditions, record);
      if (finalDecision.allowed) {
        const ticket: PreparedTicket = {
          record: structuredClone(record),
          worldGeneration: input.worldGeneration,
          generation: this.generation,
          bootstrap: conditions.observedSeeds === 0,
          consumed: false,
        };
        this.tickets.set(finalDecision, ticket);
        this.activePreparations.set(record.id, ticket);
      }
      return finalDecision;
    });
  }
  observeHarvest(evidence: TrustedHarvestEvidence): Promise<void> {
    return this.serialize(async () => {
      const ticket = this.tickets.get(evidence.preparation);
      if (!ticket || ticket.consumed) return;
      if (!this.isMaintenanceAvailable()) throw new Error("RESOURCE_MAINTENANCE_UNAVAILABLE");
      ticket.consumed = true;
      if (this.activePreparations.get(ticket.record.id) === ticket)
        this.activePreparations.delete(ticket.record.id);
      const record = this.records.find(
        (row) =>
          row.id === ticket.record.id &&
          row.revision === ticket.record.revision &&
          row.status === "prepared",
      );
      if (!record) return;
      if (ticket.bootstrap && evidence.dispatched !== false) {
        const key = this.goalKey(record.worldId, record.sourceGoalId);
        this.bootstrapAttempts.set(key, (this.bootstrapAttempts.get(key) ?? 0) + 1);
      }
      const next: MaintenanceRecord = {
        ...record,
        revision: record.revision + 1,
        updatedAt: this.timestamp(),
        status:
          evidence.dispatched === false
            ? "prepared"
            : evidence.result.status === "completed" &&
                this.dependencies.isWorldCurrent(ticket.record.worldId, ticket.worldGeneration)
              ? "needs_replant"
              : "needs_inspection",
      };
      if (
        !(await this.save(
          this.records.map((row) => (row === record ? next : row)),
          () => true,
        ))
      )
        throw new Error("RESOURCE_MAINTENANCE_CONFLICT");
    });
  }
  observePlot(evidence: TrustedPlotEvidence): Promise<void> {
    return this.serialize(async () => {
      await this.initialize();
      if (
        this.persistenceFailed ||
        !this.dependencies.isWorldCurrent(evidence.worldId, evidence.worldGeneration) ||
        !Number.isSafeInteger(evidence.observedAt) ||
        evidence.observedAt > this.now().getTime()
      )
        return;
      const record = this.records.find(
        (row) => row.worldId === evidence.worldId && samePlot(row.plot, evidence.block.position),
      );
      if (
        !record ||
        record.status === "restored" ||
        evidence.observedAt <= Date.parse(record.updatedAt)
      )
        return;
      if (this.activePreparations.get(record.id)?.record.revision === record.revision) return;
      const block = evidence.block;
      const age = trustedWheatAge(block.properties.age);
      const wheat =
        (block.name === "wheat" || block.name === "minecraft:wheat") && age !== undefined;
      const status =
        wheat && (age! < 7 || record.status === "prepared")
          ? "restored"
          : block.name === "air" || block.name === "farmland"
            ? "needs_replant"
            : wheat
              ? record.status
              : "blocked";
      if (status === record.status) return;
      const next: MaintenanceRecord = {
        ...record,
        status,
        revision: record.revision + 1,
        updatedAt: this.timestamp(),
      };
      if (
        !(await this.save(
          this.records.map((row) => (row === record ? next : row)),
          () => this.dependencies.isWorldCurrent(evidence.worldId, evidence.worldGeneration),
        ))
      )
        throw new Error("RESOURCE_MAINTENANCE_CONFLICT");
    });
  }
  snapshot(worldId: string): MaintenanceView {
    if (!this.isMaintenanceAvailable())
      return {
        status: "unavailable",
        outstandingPlots: 0,
        restoredPlots: 0,
        needsInspection: 0,
        reasonCodes: ["RESOURCE_MAINTENANCE_UNAVAILABLE"],
      };
    const rows = this.records.filter((row) => row.worldId === worldId);
    const unassociated = this.hasUnassociatedResponsibility(worldId);
    return {
      status:
        this.initialized && !this.persistenceFailed && !unassociated ? "ready" : "unavailable",
      outstandingPlots: rows.filter((row) => row.status !== "restored").length,
      restoredPlots: rows.filter((row) => row.status === "restored").length,
      needsInspection: rows.filter(
        (row) => row.status === "prepared" || row.status === "needs_inspection",
      ).length,
      reasonCodes: this.persistenceFailed
        ? ["RESOURCE_MAINTENANCE_UNAVAILABLE"]
        : unassociated
          ? ["RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED"]
          : rows.some((row) => row.status === "blocked")
            ? ["RESOURCE_PLOT_REPLACED"]
            : [],
    };
  }
  invalidateActiveActions(): void {
    this.generation++;
    for (const ticket of this.activePreparations.values()) ticket.consumed = true;
    this.activePreparations.clear();
  }
  private policy(
    input: HarvestPreparationInput,
    conditions: HarvestPolicyInput,
    ownPrepared?: MaintenanceRecord,
  ): HarvestPolicyDecision {
    if (
      conditions.resourceKind === "wheat" &&
      conditions.goalMode === "normal_harvest" &&
      this.hasUnassociatedResponsibility(input.worldId)
    )
      return deny("RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED");
    const outstandingPlots = this.records.filter(
      (row) =>
        row.worldId === input.worldId &&
        row.status !== "restored" &&
        !(ownPrepared && row.id === ownPrepared.id && row.revision === ownPrepared.revision),
    ).length;
    return evaluateHarvestPolicy({
      ...conditions,
      outstandingPlots,
      bootstrapAttempts:
        this.bootstrapAttempts.get(this.goalKey(input.worldId, input.sourceGoalId)) ?? 0,
    });
  }
  private goalKey(worldId: string, goalId: string): string {
    return JSON.stringify([worldId, goalId]);
  }
  private hasUnassociatedResponsibility(worldId: string): boolean {
    return (
      isSaveResourceScope(worldId) &&
      this.records.some((row) => !isSaveResourceScope(row.worldId) && row.status !== "restored")
    );
  }
  private async save(rows: MaintenanceRecord[], canCommit: () => boolean): Promise<boolean> {
    try {
      if (
        this.dependencies.legacyRepository &&
        this.dependencies.legacyRepository.viewState() !== "ready"
      )
        throw new Error("RESOURCE_MAINTENANCE_UNAVAILABLE");
      const saved = await this.dependencies.store.save(rows, canCommit);
      if (saved) this.records = structuredClone(rows);
      else if (canCommit()) this.persistenceFailed = true;
      return saved;
    } catch (error) {
      this.persistenceFailed = true;
      throw error;
    }
  }
  private now(): Date {
    return (this.dependencies.now ?? (() => new Date()))();
  }
  private timestamp(): string {
    return this.now().toISOString();
  }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const current = this.tail.catch(() => undefined).then(operation);
    this.tail = current.then(
      () => undefined,
      () => undefined,
    );
    return current;
  }
}
