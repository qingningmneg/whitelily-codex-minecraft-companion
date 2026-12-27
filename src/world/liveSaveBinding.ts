import type { SaveIdentityAuthority } from "../minecraft/resourceEvidenceClient.js";
import { deriveSaveProfileId } from "./saveIdentity.js";

/** A live association is distinct from both persisted history and a fresh admission proof. */
export class LiveSaveBinding {
  private generation = 0;
  private active: { profileId: string; isCurrent(): boolean } | undefined;
  constructor(
    private readonly dependencies: {
      commit?: (authority: SaveIdentityAuthority) => Promise<string>;
      setMemoryWorld(worldId: string | null): void;
    },
  ) {}
  async activate(authority: SaveIdentityAuthority): Promise<void> {
    this.invalidate();
    const generation = this.generation;
    const isSessionCurrent = () => generation === this.generation && authority.isSessionCurrent();
    const assertFresh = () => {
      if (!isSessionCurrent()) throw new Error("SAVE_IDENTITY_STALE");
      authority.assertFresh();
    };
    try {
      assertFresh();
      if (!this.dependencies.commit) throw new Error("SAVE_IDENTITY_UNAVAILABLE");
      const profileId = await this.dependencies.commit(
        Object.freeze({ identity: authority.identity, assertFresh, isSessionCurrent }),
      );
      assertFresh();
      if (profileId !== deriveSaveProfileId(authority.identity))
        throw new Error("SAVE_IDENTITY_STALE");
      this.active = { profileId, isCurrent: isSessionCurrent };
      this.dependencies.setMemoryWorld(profileId);
      assertFresh();
    } catch (error) {
      if (generation === this.generation) this.invalidate();
      throw error;
    }
  }
  current(): string | null {
    if (!this.active) return null;
    if (!this.active.isCurrent()) {
      this.invalidate();
      return null;
    }
    return this.active.profileId;
  }
  captureCurrent(profileId: string): () => boolean {
    const captured = this.active;
    return () =>
      !!captured &&
      this.active === captured &&
      captured.profileId === profileId &&
      captured.isCurrent();
  }
  invalidate(): void {
    this.generation++;
    this.active = undefined;
    this.dependencies.setMemoryWorld(null);
  }
}
