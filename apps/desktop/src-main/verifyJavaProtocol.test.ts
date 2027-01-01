import { once } from "node:events";
import { createServer } from "node:net";
import { it, expect } from "vitest";
import { verifyJavaProtocol } from "./verifyJavaProtocol.js";

async function probe(payload: Buffer, version: string) {
  let handshake = Buffer.alloc(0);
  const server = createServer((client) => {
    client.on("error", () => {});
    client.once("data", (request) => {
      handshake = Buffer.from(request);
      client.write(payload.subarray(0, 2));
      setTimeout(() => client.end(payload.subarray(2)), 4);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("port missing");
    const result = await verifyJavaProtocol(address.port, version);
    expect(handshake.subarray(-3)).toEqual(Buffer.from([1, 1, 0]));
    expect(handshake.includes(Buffer.from("127.0.0.1"))).toBe(true);
    return result;
  } finally {
    server.close();
  }
}
function reply(protocol: unknown, name: unknown = "Fabric") {
  const body = Buffer.from(JSON.stringify({ version: { name, protocol } }));
  return Buffer.concat([Buffer.from([body.length + 2, 0, body.length]), body]);
}
it.each([
  ["1.21.5", 770],
  ["1.21.11", 774],
  ["1.20.1", 763],
  ["1.19", 759],
] as const)("validates the actual Java protocol for %s", async (name, p) => {
  expect(await probe(reply(p), name)).toBe(true);
  expect(await probe(reply(p + 1), name)).toBe(false);
});
it("refuses an explicitly different release on the same protocol", async () => {
  expect(await probe(reply(767, "1.21"), "1.21.1")).toBe(false);
  expect(await probe(reply(767, "1.21.1"), "1.21.1")).toBe(true);
  expect(await probe(reply(767, null), "1.21.1")).toBe(false);
});
it("rejects corrupt, oversized and incomplete status frames", async () => {
  for (const payload of [
    reply("770"),
    Buffer.from([255, 255, 255]),
    Buffer.from([5, 0, 3, 1]),
    Buffer.from([2, 1, 0]),
  ])
    expect(await probe(payload, "1.21.5")).toBe(false);
});
it("never probes an unknown release or invalid endpoint", async () => {
  for (const v of ["unknown", "1.21.5-Forge", "__proto__", "1.22", "1.21.5\n"])
    expect(await verifyJavaProtocol(12345, v)).toBe(false);
  expect(await verifyJavaProtocol(65536, "1.21.5")).toBe(false);
});
