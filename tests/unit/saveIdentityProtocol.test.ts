import { describe, expect, it } from "vitest";
import {
  decodeEvidenceRequest,
  decodeEvidenceResponse,
} from "../../src/minecraft/resourceEvidenceProtocol.js";

const epoch = {
  session: "11111111-1111-4111-8111-111111111111",
  world: "22222222-2222-4222-8222-222222222222",
};
const identity = {
  saveId: "33333333-3333-4333-8333-333333333333",
  actorId: "44444444-4444-4444-8444-444444444444",
};
const wire = (value: unknown) => Buffer.from(JSON.stringify(value));
const ready = { v: 1, rid: "2", kind: "identity", epoch, seq: "2", status: "ready", identity };

describe("private save identity wire", () => {
  it("accepts a bounded identity response without treating the session epoch as a save ID", () => {
    expect(decodeEvidenceResponse(wire(ready))).toEqual(ready);
    expect(decodeEvidenceRequest(wire({ v: 1, rid: "2", kind: "identity", epoch }))).toEqual({
      v: 1,
      rid: "2",
      kind: "identity",
      epoch,
    });
  });
  it.each([
    { ...ready, identity: { ...identity, saveId: "not-a-save" } },
    { ...ready, identity: { ...identity, extra: true } },
    { ...ready, epoch: undefined },
    { ...ready, identity: undefined },
    { ...ready, status: "unverified", reason: "unsupported" },
    { ...ready, kind: "hello", capabilities: { inventory: true, craftPickup: true } },
  ])("rejects malformed, unauthenticated or misplaced identity facts", (value) => {
    expect(() => decodeEvidenceResponse(wire(value))).toThrow("RESOURCE_EVIDENCE_INVALID");
  });
});
