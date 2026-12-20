import { describe, expect, it } from "vitest";
import { ModeManager } from "../../src/mode/modeManager.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

describe("ModeManager", () => {
  it("distinguishes session authority from task-sensitive manual review", () => {
    const m = new ModeManager();
    const session = m.captureSessionAuthorityEpoch(),
      review = m.captureAuthorityEpoch();
    m.startTask("temporary");
    m.completeTask();
    expect(session()).toBe(true);
    expect(review()).toBe(false);
  });
  it.each(["pause", "resume", "stop", "setMode", "applyProfile", "resetModeFromProfile"] as const)(
    "revokes a session on %s even without a mode change",
    (operation) => {
      const m = new ModeManager();
      const session = m.captureSessionAuthorityEpoch();
      if (operation === "setMode") m.setMode(m.getMode());
      else if (operation === "applyProfile") m.applyProfile(m.getProfile());
      else m[operation]();
      expect(session()).toBe(false);
    },
  );

  it("an epoch capture cannot revive after pause→resume→pause with identical snapshots", () => {
    const manager = new ModeManager();
    manager.pause();
    const before = manager.snapshot();
    const current = manager.captureAuthorityEpoch();
    expect(current()).toBe(true);
    manager.resume();
    manager.pause();
    expect(manager.snapshot()).toEqual(before);
    expect(current()).toBe(false);
    expect(manager.captureAuthorityEpoch()()).toBe(true);
  });

  it("reading detached mode and profile snapshots does not revoke an epoch or mutate state", () => {
    const manager = new ModeManager();
    manager.stop();
    const current = manager.captureAuthorityEpoch();
    const before = manager.snapshot();
    manager.getProfile();
    manager.getModeSettings();
    manager.getMode();
    manager.snapshot();
    expect(current()).toBe(true);
    expect(manager.snapshot()).toEqual(before);
  });

  it.each(["startTask", "stop", "completeTask", "setMode", "applyProfile", "resetModeFromProfile"])(
    "%s revokes a captured manual-review epoch",
    (operation) => {
      const manager = new ModeManager();
      const current = manager.captureAuthorityEpoch();
      if (operation === "startTask") manager.startTask("new-task");
      if (operation === "stop") manager.stop();
      if (operation === "completeTask") manager.completeTask();
      if (operation === "setMode") manager.setMode("balanced");
      if (operation === "applyProfile") manager.applyProfile(manager.getProfile());
      if (operation === "resetModeFromProfile") manager.resetModeFromProfile();
      expect(current()).toBe(false);
    },
  );
  it("always starts safely in friend mode", () => {
    const manager = new ModeManager();

    expect(manager.getMode()).toBe("friend");
    expect(manager.snapshot()).toEqual({
      mode: "friend",
      paused: false,
      taskId: null,
    });
  });

  it("owns a detached live profile and applies a persisted replacement atomically", () => {
    const initial = createDefaultCompanionProfile("be176ae1-a4b4-4fd6-b04c-89634cd74a99");
    const manager = new ModeManager(initial);
    initial.persona = "mutated outside";

    expect(manager.getProfile().persona).toBe("");
    const replacement = {
      ...manager.getProfile(),
      displayName: "小百合",
      mode: "balanced" as const,
      persona: "friendly builder",
      modeSettings: {
        ...manager.getProfile().modeSettings,
        balanced: {
          idleMinutes: 27,
          allowProactiveChat: false,
          allowSuggestions: true,
          allowLowRiskMicroActions: false,
        },
      },
    };

    manager.applyProfile(replacement);
    replacement.persona = "mutated after apply";
    const live = manager.getProfile();
    live.preferredTopics.push("mutated snapshot");

    expect(manager.getMode()).toBe("balanced");
    expect(manager.getModeSettings()).toEqual({
      idleMinutes: 27,
      allowProactiveChat: false,
      allowSuggestions: true,
      allowLowRiskMicroActions: false,
    });
    expect(manager.getProfile()).toMatchObject({
      displayName: "小百合",
      persona: "friendly builder",
      preferredTopics: [],
    });
  });

  it("keeps the existing chat mode switch immediate and session-local", () => {
    const manager = new ModeManager(
      createDefaultCompanionProfile("be176ae1-a4b4-4fd6-b04c-89634cd74a99"),
    );

    manager.setMode("autonomous");

    expect(manager.snapshot()).toEqual({
      mode: "autonomous",
      paused: false,
      taskId: null,
    });
    expect(manager.getProfile().mode).toBe("autonomous");
  });

  it("records a selected mode and active task", () => {
    const manager = new ModeManager();
    manager.setMode("balanced");
    manager.startTask("task-2");

    expect(manager.getMode()).toBe("balanced");
    expect(manager.snapshot()).toEqual({
      mode: "balanced",
      paused: false,
      taskId: "task-2",
    });
  });

  it("pauses and resumes without discarding the current task", () => {
    const manager = new ModeManager();
    manager.startTask("task-3");
    manager.pause();
    manager.resume();

    expect(manager.snapshot()).toEqual({
      mode: "friend",
      paused: false,
      taskId: "task-3",
    });
  });

  it("stop cancels the current task and leaves the service paused", () => {
    const manager = new ModeManager();
    manager.startTask("task-1");
    manager.setMode("autonomous");
    manager.stop();

    expect(manager.snapshot()).toEqual({
      mode: "autonomous",
      paused: true,
      taskId: null,
    });
  });
});
