import assert from "node:assert/strict";
import { request } from "node:http";
import { setTimeout } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { verifyMinecraftMcp } from "../../src/mcp/mcpReadiness.js";
import { startMcpServer } from "../../src/mcp/mcpServer.js";
import { MINECRAFT_TOOL_NAMES } from "../../src/mcp/toolRegistry.js";
import { createToolRegistryHarness } from "./toolRegistryHarness.js";

// Run in an isolated process so a decoder's unhandled error is a test failure.
const harness = createToolRegistryHarness();
const server = await startMcpServer({
  host: "127.0.0.1",
  port: 0,
  dependencies: harness.dependencies,
});
try {
  // GHSA-27r3-jxmh-p828. The decoded JSON stays tiny, with a bounded wire tail.
  const payload = Buffer.concat([
    gzipSync('{"jsonrpc":"2.0","id":1,"method":"ping"}'),
    Buffer.from([0]),
    Buffer.alloc(100 * 1024, 0x58),
  ]);
  const status = await new Promise<number>((resolve, reject) => {
    const call = request(
      server.url,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "content-encoding": "gzip",
          "content-length": payload.length,
        },
      },
      (response) => {
        response.on("error", reject);
        response.resume();
        response.once("end", () => resolve(response.statusCode ?? 0));
      },
    );
    call.on("error", reject);
    call.end(payload);
  });
  assert.equal(status, 200);
  // Decoder errors may arrive after the HTTP response has already completed.
  await setTimeout(200);
  const readiness = await verifyMinecraftMcp({
    url: server.url,
    expectedToolNames: MINECRAFT_TOOL_NAMES,
    timeoutMs: 2_000,
  });
  assert.equal(readiness.state, "ready");
  assert.equal(harness.budget.snapshot().totalCalls, 0);
  assert.deepEqual(harness.minecraft.calls, []);
  process.stdout.write(JSON.stringify({ status, ready: true, physicalCalls: 0 }));
} finally {
  await server.stop();
}
