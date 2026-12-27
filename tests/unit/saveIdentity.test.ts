import { describe, expect, it } from "vitest";
import {
  deriveSaveProfileId,
  isSaveResourceScope,
  saveResourceScope,
} from "../../src/world/saveIdentity.js";

describe("versioned save scope", () => {
  it("uses the fixed domain and UUIDv8 vector independently calculated with SHA256", () => {
    expect(
      deriveSaveProfileId({
        saveId: "33333333-3333-4333-8333-333333333333",
        actorId: "44444444-4444-4444-8444-444444444444",
      }),
    ).toBe("3eb63e04-45af-860a-b1e1-b6561b2db247");
  });
  it.each(["", "minecraft:", ":overworld", "foo::bar", "UPPER", " overworld", "overworld "])(
    "does not canonicalize invalid dimension %j into a trusted scope",
    (dimension) => {
      expect(() => saveResourceScope("3eb63e04-45af-860a-b1e1-b6561b2db247", dimension)).toThrow(
        "SAVE_IDENTITY_UNAVAILABLE",
      );
    },
  );
  it("does not mistake an arbitrary prefix or legacy UUID for a versioned scope", () => {
    expect(isSaveResourceScope("save-v1:forged:minecraft:overworld")).toBe(false);
    expect(
      isSaveResourceScope("save-v1:33333333-3333-4333-8333-333333333333:minecraft:overworld"),
    ).toBe(false);
    expect(
      isSaveResourceScope("save-v1:3eb63e04-45af-860a-b1e1-b6561b2db247:minecraft:overworld"),
    ).toBe(true);
  });
});
