import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  decodeEvidenceRequest,
  decodeEvidenceResponse,
  encodeEvidenceRequest,
  encodeEvidenceResponse,
  nextEvidenceCounter,
  type EvidenceRequest,
  type EvidenceResponse,
} from "../../src/minecraft/resourceEvidenceProtocol.js";

const vectors = JSON.parse(
  readFileSync(
    new URL("../support/resourceEvidenceProtocolFixtures.json", import.meta.url),
    "utf8",
  ),
) as {
  requests: EvidenceRequest[];
  responses: EvidenceResponse[];
  invalidRequests: string[];
  invalidResponses: string[];
  invalidNumericTokens: string[];
};
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const copy = <T>(value: T): T => structuredClone(value);
const snapshot = () =>
  copy(vectors.responses[1]!) as EvidenceResponse & {
    inventory: {
      slots: unknown[];
      grid: unknown[];
      cursor: unknown;
      menu: string;
      complete: boolean;
    };
  };

describe("bounded internal resource evidence wire", () => {
  // Removing strict envelope/size/key validation must fail these boundary assertions.
  it.each(vectors.requests)("round trips the shared request $kind/$rid canonically", (value) => {
    expect(decodeEvidenceRequest(bytes(value))).toEqual(value);
    expect(encodeEvidenceRequest(value).toString("utf8")).toBe(JSON.stringify(value));
  });
  it.each(vectors.responses)("round trips the shared response $kind/$rid canonically", (value) => {
    expect(decodeEvidenceResponse(bytes(value))).toEqual(value);
    expect(encodeEvidenceResponse(value).toString("utf8")).toBe(JSON.stringify(value));
  });
  it.each(vectors.invalidRequests)("rejects a malformed or overprivileged request %s", (wire) => {
    expect(() => decodeEvidenceRequest(Buffer.from(wire))).toThrow(/RESOURCE_EVIDENCE_/);
  });
  it.each(vectors.invalidResponses)("rejects a malformed response %s", (wire) => {
    expect(() => decodeEvidenceResponse(Buffer.from(wire))).toThrow(/RESOURCE_EVIDENCE_/);
  });
  it("accepts the exact byte ceiling and rejects the next byte without exposing input", () => {
    const hello = '{"v":1,"rid":"1","kind":"hello"}';
    expect(decodeEvidenceRequest(Buffer.from(hello.padEnd(2_048)))).toEqual(vectors.requests[0]);
    expect(() => decodeEvidenceRequest(Buffer.from(hello.padEnd(2_049)))).toThrow(
      "RESOURCE_EVIDENCE_LIMIT",
    );
    const reply = JSON.stringify(vectors.responses[5]);
    expect(decodeEvidenceResponse(Buffer.from(reply.padEnd(16_384)))).toEqual(vectors.responses[5]);
    expect(() => decodeEvidenceResponse(Buffer.from(reply.padEnd(16_385)))).toThrow(
      "RESOURCE_EVIDENCE_LIMIT",
    );
    expect(() => decodeEvidenceRequest(Buffer.from([0xff]))).toThrow("RESOURCE_EVIDENCE_INVALID");
  });
  it("rejects duplicate escaped keys inside nested objects", () => {
    const wire = JSON.stringify(vectors.responses[0]).replace(
      '"inventory":true',
      '"inventory":true,"invent\\u006fry":false',
    );
    expect(() => decodeEvidenceResponse(Buffer.from(wire))).toThrow("RESOURCE_EVIDENCE_INVALID");
  });
  it("rejects missing/extra slots and grid overflow rather than truncating complete data", () => {
    for (const length of [40, 42]) {
      const value = snapshot();
      value.inventory.slots = Array.from({ length }, () => null);
      expect(() => decodeEvidenceResponse(bytes(value))).toThrow();
    }
    const value = snapshot();
    value.inventory.grid = Array.from({ length: 10 }, () => null);
    expect(() => decodeEvidenceResponse(bytes(value))).toThrow();
  });
  it("does not certify cursor, grid or an unsupported menu as complete usable inventory", () => {
    for (const field of ["cursor", "grid", "menu"] as const) {
      const value = snapshot();
      if (field === "cursor") value.inventory.cursor = { name: "minecraft:bread", count: 1 };
      if (field === "grid") value.inventory.grid = [{ name: "minecraft:wheat", count: 1 }];
      if (field === "menu") value.inventory.menu = "unsupported";
      expect(() => decodeEvidenceResponse(bytes(value))).toThrow();
    }
  });
  it("keeps unverified inventory distinct from an empty usable inventory", () => {
    const value = snapshot();
    value.status = "unverified";
    value.reason = "inventory_incomplete";
    value.inventory.complete = false;
    expect(decodeEvidenceResponse(bytes(value))).toMatchObject({
      status: "unverified",
      inventory: { complete: false },
    });
  });
  it("keeps incomplete inventory and unverified craft reasons separate", () => {
    const value = snapshot();
    value.status = "unverified";
    value.reason = "inventory_incomplete";
    expect(() => decodeEvidenceResponse(bytes(value))).toThrow("RESOURCE_EVIDENCE_INVALID");
    value.reason = "action_in_progress";
    expect(() => decodeEvidenceResponse(bytes(value))).toThrow("RESOURCE_EVIDENCE_INVALID");
    const seal = copy(vectors.responses[3]!) as any;
    seal.status = "unverified";
    seal.reason = "craft_unverified";
    expect(() => decodeEvidenceResponse(bytes(seal))).toThrow("RESOURCE_EVIDENCE_INVALID");
    seal.craft.verified = false;
    expect(decodeEvidenceResponse(bytes(seal))).toMatchObject({
      inventory: { complete: true },
      craft: { verified: false },
    });
    seal.reason = "inventory_incomplete";
    seal.inventory.complete = false;
    seal.craft.verified = true;
    expect(decodeEvidenceResponse(bytes(seal))).toMatchObject({
      inventory: { complete: false },
      craft: { verified: true },
    });
  });
  it("does not treat missing supported-menu crafting cells as known empty", () => {
    for (const [menu, lengths] of [
      ["inventory", [0, 3, 5, 9]],
      ["crafting", [0, 4, 8]],
    ] as const) {
      for (const length of lengths) {
        const value = snapshot();
        value.inventory.menu = menu;
        value.inventory.grid = Array.from({ length }, () => null);
        expect(() => decodeEvidenceResponse(bytes(value))).toThrow("RESOURCE_EVIDENCE_INVALID");
        expect(() => encodeEvidenceResponse(value)).toThrow("RESOURCE_EVIDENCE_INVALID");
      }
    }
  });
  it("rejects ambiguous craft attribution, unsafe counts, and unknown item text", () => {
    const seal = () => copy(vectors.responses[3]!) as any;
    for (const count of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const value = seal();
      value.craft.takes[0].usableCount = count;
      expect(() => decodeEvidenceResponse(bytes(value))).toThrow();
    }
    for (const takes of [
      [
        { takeId: "1", itemName: "minecraft:bread", usableCount: 1 },
        { takeId: "1", itemName: "minecraft:bread", usableCount: 1 },
      ],
      Array.from({ length: 65 }, (_, i) => ({
        takeId: String(i + 1),
        itemName: "minecraft:bread",
        usableCount: 1,
      })),
    ]) {
      const value = seal();
      value.craft.takes = takes;
      expect(() => decodeEvidenceResponse(bytes(value))).toThrow();
    }
    const value = seal();
    value.inventory.slots[9] = { name: "minecraft:bread", count: 3, nbt: "private item text" };
    expect(() => decodeEvidenceResponse(bytes(value))).toThrow();
  });
  it("validates encoder inputs too, not only received JSON", () => {
    expect(() =>
      encodeEvidenceRequest({ ...vectors.requests[0], targetPlayer: "someone" } as any),
    ).toThrow();
    expect(() =>
      encodeEvidenceResponse({ ...vectors.responses[0], secret: "private" } as any),
    ).toThrow();
  });
  it("keeps per-kind response fields and paired authentication metadata unambiguous", () => {
    const hello = copy(vectors.responses[0]!) as any;
    const seal = copy(vectors.responses[3]!) as any;
    for (const bad of [
      { ...hello, inventory: snapshot().inventory },
      { ...hello, op: "1" },
      { ...hello, status: "error", reason: "wrong_session" },
      { ...hello, seq: undefined },
      { ...seal, op: undefined },
      { ...seal, craft: undefined },
      { ...seal, reason: "craft_unverified" },
      {
        ...seal,
        craft: {
          verified: true,
          takes: [{ takeId: "01", itemName: "minecraft:bread", usableCount: 1 }],
        },
      },
    ])
      expect(() => decodeEvidenceResponse(bytes(bad))).toThrow("RESOURCE_EVIDENCE_INVALID");
  });
  it("rejects non-JSON syntax and byte order marks consistently across runtimes", () => {
    for (const wire of [
      "{'v':1,'rid':'1','kind':'hello'}",
      '{"v":1,"rid":"1","kind":"hello",}',
      '/*x*/{"v":1,"rid":"1","kind":"hello"}',
      '\uFEFF{"v":1,"rid":"1","kind":"hello"}',
      "[]",
      "null",
    ]) {
      expect(() => decodeEvidenceRequest(Buffer.from(wire))).toThrow("RESOURCE_EVIDENCE_INVALID");
    }
  });
  it.each(vectors.invalidNumericTokens)(
    "rejects exact noninteger/noncanonical numeric token %s before lossy parsing",
    (token) => {
      const inventoryWire = JSON.stringify(vectors.responses[1]).replace(
        '"count":5',
        `"count":${token}`,
      );
      const craftWire = JSON.stringify(vectors.responses[3]).replace(
        '"usableCount":3',
        `"usableCount":${token}`,
      );
      expect(() => decodeEvidenceResponse(Buffer.from(inventoryWire))).toThrow(
        "RESOURCE_EVIDENCE_INVALID",
      );
      expect(() => decodeEvidenceResponse(Buffer.from(craftWire))).toThrow(
        "RESOURCE_EVIDENCE_INVALID",
      );
    },
  );
  it("advances decimal counters without lossy numbers or wraparound", () => {
    expect(nextEvidenceCounter("0")).toBe("1");
    expect(nextEvidenceCounter("9223372036854775806")).toBe("9223372036854775807");
    expect(() => nextEvidenceCounter("9223372036854775807")).toThrow("RESOURCE_EVIDENCE_LIMIT");
    for (const value of ["-1", "01", "1.0", "9007199254740992.5"]) {
      expect(() => nextEvidenceCounter(value)).toThrow("RESOURCE_EVIDENCE_INVALID");
    }
  });
});
