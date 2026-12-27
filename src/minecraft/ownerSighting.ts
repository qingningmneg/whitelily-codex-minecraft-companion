import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { WorldSnapshot } from "../domain/types.js";
import { AtomicJsonFile } from "../storage/atomicJsonFile.js";

const MAX_AGE_MS = 24 * 60 * 60 * 1_000;
const CHECKPOINT_MS = 15_000;
const positionSchema = z
  .object({
    x: z.number().min(-30_000_000).max(30_000_000),
    y: z.number().min(-2_048).max(2_048),
    z: z.number().min(-30_000_000).max(30_000_000),
  })
  .strict();
const sightingSchema = z
  .object({
    scope: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
    position: positionSchema,
    at: z.number().int().nonnegative().safe(),
  })
  .strict();
type Sighting = z.infer<typeof sightingSchema>;

/** One local search hint. A missing or damaged cache must never block live observation. */
export class OwnerSighting {
  private readonly file?: AtomicJsonFile<Sighting>;
  private last: Sighting | undefined;
  private checkpoint: Sighting | undefined;
  private pending = Promise.resolve();

  constructor(
    dataRoot: string,
    private readonly lanSessionFingerprint?: string,
  ) {
    if (lanSessionFingerprint && /^[A-Za-z0-9_-]{43}$/u.test(lanSessionFingerprint)) {
      this.file = new AtomicJsonFile({
        rootDirectory: dataRoot,
        path: join(dataRoot, "data", "owner-last-seen.json"),
        validate: (input) => sightingSchema.parse(input),
        recoverFromBackup: false,
      });
    }
  }

  async restore(): Promise<void> {
    if (!this.file) return;
    const saved = await this.file.read().catch(() => undefined);
    if (!this.last) this.last = this.checkpoint = saved;
  }

  observe(snapshot: WorldSnapshot, owner: string, worldIdentity: string | undefined): void {
    if (!worldIdentity) return;
    const scope = createHash("sha256")
      .update(JSON.stringify([this.lanSessionFingerprint, worldIdentity, owner]))
      .digest("base64url");
    const now = Date.now();
    if (snapshot.ownerPosition) {
      const observed = positionSchema.safeParse(snapshot.ownerPosition);
      if (!observed.success) return;
      this.last = { scope, position: observed.data, at: now };
      if (this.checkpoint?.scope !== scope || now - this.checkpoint.at >= CHECKPOINT_MS) {
        void this.flush();
      }
      return;
    }
    const last = this.last;
    if (!last || last.scope !== scope || last.at > now || now - last.at >= MAX_AGE_MS) return;
    void this.flush();
    snapshot.ownerLastSeenPosition = { ...last.position };
    snapshot.ownerLastSeenAt = new Date(last.at).toISOString();
  }

  endSession(): void {
    if (!this.file) this.last = undefined;
    else void this.flush();
  }

  flush(): Promise<void> {
    const file = this.file;
    const last = this.last;
    if (file && last && last !== this.checkpoint) {
      this.checkpoint = last;
      this.pending = this.pending
        .then(() => file.replaceCache(last))
        .then(
          () => undefined,
          () => undefined,
        );
    }
    return this.pending;
  }
}
