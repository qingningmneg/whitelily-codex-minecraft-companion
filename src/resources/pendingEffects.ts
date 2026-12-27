import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { DocumentStore } from "../storage/documentStore.js";

const key = z.string().min(1).max(256);
const effectSchema = z.strictObject({
  saveId: key,
  character: key,
  dimension: key,
  owner: key,
  kind: z.enum(["consume_item", "craft_item", "harvest_crop", "plant_crop", "transfer_item"]),
  target: key,
  before: z.strictObject({
    count: z.number().int().nonnegative(),
    food: z.number().finite().optional(),
    wheat: z.number().int().nonnegative().optional(),
    block: key.optional(),
  }),
  autonomous: z.boolean(),
});
const recordSchema = effectSchema.extend({
  id: z.uuid(),
  at: z.number().int().nonnegative(),
  result: z.enum(["pending", "unknown", "verified", "not_applied", "reviewed"]),
});
export type PendingEffect = z.infer<typeof effectSchema>;
type Row = z.infer<typeof recordSchema>;
export type EffectIdentity = Pick<PendingEffect, "saveId" | "character" | "dimension" | "owner">;
const hour = 3600000;
const unresolved = (row: Row) => row.result === "pending" || row.result === "unknown";
const sameBag = (row: Row, scope: EffectIdentity) =>
  row.saveId === scope.saveId && row.character === scope.character;
const counted = (row: Row, scope: EffectIdentity, now: number) =>
  sameBag(row, scope) &&
  row.autonomous &&
  row.kind === "consume_item" &&
  row.result !== "not_applied" &&
  row.at > now - hour;

/** DocumentStore serializes by canonical path. Never recover a pre-dispatch backup
 * over the last (possibly dispatched) operation. A revision conflict fails closed. */
export class PendingEffects {
  private readonly store: DocumentStore<Row[]>;
  constructor(
    dataRoot: string,
    private readonly now: () => number = Date.now,
  ) {
    this.store = new DocumentStore<Row[]>({
      rootDirectory: dataRoot,
      path: join(dataRoot, "pending-effects.json"),
      schemaVersion: 1,
      valueSchema: z.array(recordSchema).max(4096),
      defaultValue: () => [],
      recoverFromBackup: false,
      maxBytes: 4 * 1024 * 1024,
    });
  }
  async beginEffect(input: PendingEffect): Promise<string> {
    const value = effectSchema.parse(input);
    const id = randomUUID();
    const { revision } = await this.store.read();
    await this.store.update(revision, (rows) => {
      const at = this.now();
      if (rows.some((row) => sameBag(row, value) && unresolved(row)))
        throw new Error("PENDING_EFFECT");
      if (
        value.autonomous &&
        value.kind === "consume_item" &&
        rows.filter((row) => counted(row, value, at)).length >= 3
      )
        throw new Error("MEAL_LIMIT");
      return [
        ...rows.filter((row) => unresolved(row) || row.at > at - hour),
        { ...value, at, id, result: "pending" as const },
      ];
    });
    return id;
  }
  async settleEffect(id: string, result: "verified" | "not_applied" | "unknown"): Promise<void> {
    const { revision } = await this.store.read();
    await this.store.update(revision, (rows) => {
      const row = rows.find((item) => item.id === id);
      if (!row || row.result !== "pending") throw new Error("EFFECT_STALE");
      return rows.map((item) => (item.id === id ? { ...item, result } : item));
    });
  }
  async pending(scope: EffectIdentity): Promise<readonly Row[]> {
    return (await this.store.read()).value.filter(
      (row) =>
        sameBag(row, scope) &&
        unresolved(row) &&
        row.owner === scope.owner &&
        row.dimension === scope.dimension,
    );
  }
  async meals(scope: EffectIdentity): Promise<number> {
    return (await this.store.read()).value.filter((row) => counted(row, scope, this.now())).length;
  }
  async review(id: string, scope: EffectIdentity, isCurrent: () => boolean): Promise<boolean> {
    const { revision, value } = await this.store.read();
    if (
      !value.some(
        (row) =>
          row.id === id &&
          unresolved(row) &&
          sameBag(row, scope) &&
          scope.dimension === row.dimension &&
          row.owner === scope.owner,
      )
    )
      return false;
    await this.store.update(
      revision,
      (rows) => rows.map((row) => (row.id === id ? { ...row, result: "reviewed" as const } : row)),
      {
        beforeCommit: () => {
          if (!isCurrent()) throw new Error("EFFECT_STALE");
        },
      },
    );
    return true;
  }
}
