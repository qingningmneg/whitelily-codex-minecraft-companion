import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server as TcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import minecraftData from "minecraft-data";
import protocol, { type ServerClient } from "minecraft-protocol";
import nbt from "prismarine-nbt";
import { describe, expect, it, vi } from "vitest";
import { MineflayerAdapter } from "../../src/minecraft/mineflayerAdapter.js";

// SDK protocol coverage only. The endpoint has no game world or Minecraft client.
describe("basic Java chat over the loopback Minecraft protocol SDK", () => {
  it.for(["1.20.1", "1.21.8", "1.21.11"])(
    "detects %s, joins, spawns and exchanges chat",
    { timeout: 12000 },
    async (version, { onTestFinished }) => {
      const host = "127.0.0.1";
      const data = minecraftData(version);
      const dataRoot = await mkdtemp(join(tmpdir(), "wl-sdk-"));
      onTestFinished(() => rm(dataRoot, { recursive: true, force: true }));
      const stages: string[] = [];
      const server = protocol.createServer({
        host,
        port: 0,
        version,
        "online-mode": false,
        beforePing(response) {
          stages.push("status");
          return response;
        },
      });
      onTestFinished(async () => {
        const closed = once(server, "close");
        server.close();
        await closed;
      });
      await once(server, "listening");
      const address = (
        server as typeof server & { socketServer: TcpServer }
      ).socketServer.address();
      if (!address || typeof address === "string" || address.address !== host)
        throw new Error("Expected loopback TCP listener");

      let peer: ServerClient | undefined;
      server.on("login", async () => {
        stages.push("login");
      });
      server.on("playerJoin", (client) => {
        stages.push("join");
        peer = client;
        client.write("login", {
          ...data.loginPacket,
          entityId: client.id,
          enforceSecureChat: false,
          hashedSeed: [0, 0],
          gameMode: 0,
          previousGameMode: 1,
          maxPlayers: 2,
          viewDistance: 8,
          enableRespawnScreen: true,
        });
        client.write("position", {
          x: 0,
          y: 64,
          z: 0,
          yaw: 0,
          pitch: 0,
          flags: 0,
          teleportId: 1,
          dx: 0,
          dy: 0,
          dz: 0,
        });
        client.write("update_health", { health: 20, food: 20, foodSaturation: 5 });
      });
      const adapter = new MineflayerAdapter({
        host,
        port: address.port,
        botUsername: "WhiteLily",
        ownerUsername: "TestOwner",
        basicJavaVersion: version,
        dataRoot,
      });
      onTestFinished(() => adapter.disconnect());
      const events = vi.fn();
      adapter.onEvent(events);
      await adapter.connect();
      expect(stages).toEqual(["status", "login", "join"]);
      expect(events).toHaveBeenCalledWith({ kind: "connected" });
      if (!peer) throw new Error("Missing joined client");
      expect(peer.username).toBe("WhiteLily");
      expect(peer.protocolVersion).toBe(data.version.version);

      const component = (text: string) =>
        data.supportFeature("chatPacketsUseNbtComponents")
          ? nbt.comp({ text: nbt.string(text) })
          : JSON.stringify({ text });
      peer.write("player_chat", {
        globalIndex: 1,
        index: 0,
        senderUuid: "d3527a0b-bc03-45d5-a878-2aafdd8c8a43",
        networkName: component("TestOwner"),
        plainMessage: "hello",
        unsignedChatContent: component("hello"),
        type: data.supportFeature("chatTypeIsHolder") ? { chatType: 0 } : 0,
        timestamp: Date.now(),
        salt: 0n,
        previousMessages: [],
        filterType: 0,
      });
      await vi.waitFor(() =>
        expect(events).toHaveBeenCalledWith({
          kind: "chat",
          username: "TestOwner",
          message: "hello",
        }),
      );
      const reply = once(peer, "chat_message");
      await adapter.say("hi");
      expect((await reply)[0]).toMatchObject({ message: "hi" });
    },
  );
});
