import type { CompanionMode } from "../domain/types.js";
import {
  companionProfileSchema,
  createDefaultCompanionProfile,
  type BehaviorModeSettings,
  type CompanionProfile,
} from "../profile/profileSchema.js";

export interface ModeSnapshot {
  mode: CompanionMode;
  paused: boolean;
  taskId: string | null;
}

export class ModeManager {
  private state: ModeSnapshot;
  private authorityEpoch = {};
  private sessionEpoch = {};
  private profile: CompanionProfile;
  private readonly profileListeners = new Set<() => void>();

  constructor(
    profile: CompanionProfile = createDefaultCompanionProfile(
      "00000000-0000-4000-8000-000000000000",
    ),
  ) {
    this.profile = companionProfileSchema.parse(profile);
    this.state = { mode: this.profile.mode, paused: false, taskId: null };
  }

  snapshot(): Readonly<ModeSnapshot> {
    return { ...this.state };
  }

  /** Read-only epoch proof, not a grant to run or resume work. */
  captureAuthorityEpoch(): () => boolean {
    const captured = this.authorityEpoch;
    return () => this.authorityEpoch === captured;
  }

  /** Preserves session grants across normal task handoffs. Pending commands use captureAuthorityEpoch. */
  captureSessionAuthorityEpoch(): () => boolean {
    const captured = this.sessionEpoch;
    return () => this.sessionEpoch === captured;
  }

  private revokeSession(): void {
    this.sessionEpoch = {};
    this.authorityEpoch = {};
  }

  getMode(): CompanionMode {
    return this.state.mode;
  }

  setMode(mode: CompanionMode): void {
    this.revokeSession();
    this.state.mode = mode;
    this.notifyProfileChanged();
  }

  getProfile(): CompanionProfile {
    return companionProfileSchema.parse({ ...this.profile, mode: this.state.mode });
  }

  getModeSettings(): BehaviorModeSettings {
    return { ...this.profile.modeSettings[this.state.mode] };
  }

  applyProfile(profile: CompanionProfile): void {
    const next = companionProfileSchema.parse(profile);
    this.revokeSession();
    this.profile = next;
    this.state.mode = next.mode;
    this.notifyProfileChanged();
  }

  resetModeFromProfile(): void {
    this.revokeSession();
    this.state.mode = this.profile.mode;
    this.notifyProfileChanged();
  }

  subscribeProfile(listener: () => void): () => void {
    this.profileListeners.add(listener);
    return () => this.profileListeners.delete(listener);
  }

  private notifyProfileChanged(): void {
    for (const listener of [...this.profileListeners]) {
      try {
        listener();
      } catch {
        // Profile observers cannot affect the live safety state.
      }
    }
  }

  startTask(taskId: string): void {
    if (this.state.paused) this.revokeSession();
    else this.authorityEpoch = {};
    this.state.taskId = taskId;
    this.state.paused = false;
  }

  pause(): void {
    this.revokeSession();
    this.state.paused = true;
  }

  resume(): void {
    this.revokeSession();
    this.state.paused = false;
  }

  stop(): void {
    this.revokeSession();
    this.state.taskId = null;
    this.state.paused = true;
  }

  completeTask(): void {
    this.authorityEpoch = {};
    this.state.taskId = null;
  }
}
