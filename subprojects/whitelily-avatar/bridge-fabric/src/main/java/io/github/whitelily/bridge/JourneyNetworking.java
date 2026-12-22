package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.US_ASCII;

import io.github.whitelily.bridge.ConnectionEvidenceGrants.Grant;
import io.github.whitelily.bridge.mixin.ServerCommonPacketListenerImplAccessor;
import java.util.UUID;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.fabric.api.networking.v1.PayloadTypeRegistry;
import net.fabricmc.fabric.api.networking.v1.ServerPlayNetworking;
import net.minecraft.network.Connection;
import net.minecraft.network.protocol.common.ClientboundCustomPayloadPacket;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.level.Level;

/** Server owns authorization. Only an immutable pair of identities and a short lease reach the client. */
final class JourneyNetworking {
  private JourneyNetworking() {}

  record Frame(MinecraftServer server, String dimension, UUID owner, UUID guide, int guideId,
      Grant grant, JourneyLink link) {}
  private record Offer(MinecraftServer server, Grant grant, String id, long sent) {}
  private record Session(ServerPlayer owner, ServerPlayer guide, ServerLevel level, Frame frame, String id) {}
  private static volatile Frame current;
  private static Offer offer;
  private static Session session;
  private static VillageLookup lookup;
  private static boolean ready;

  static Frame current() { return current; }
  static boolean occupied(Object server) { return current != null && current.server == server; }

  static boolean walkingTogether(Frame active, ServerPlayer a, ServerPlayer b) {
    var server = active.server;
    if (!server.isSameThread() || a.server != server || b.server != server) return false;
    var trip = session;
    return trip != null && trip.frame == active && a.serverLevel() == trip.level
        && b.serverLevel() == trip.level && active.link.paired(trip.owner, trip.guide, a, b, System.nanoTime())
        && approved(server, trip.guide) == active.grant && host(server, trip.guide) == trip.owner;
  }

  static void register() {
    PayloadTypeRegistry.playC2S().register(JourneyPayload.TYPE, JourneyPayload.CODEC);
    PayloadTypeRegistry.playS2C().register(JourneyPayload.TYPE, JourneyPayload.CODEC);
    ServerPlayNetworking.registerGlobalReceiver(JourneyPayload.TYPE, JourneyNetworking::receive);
    ServerTickEvents.END_SERVER_TICK.register(JourneyNetworking::tick);
    ServerLifecycleEvents.SERVER_STOPPING.register(server -> {
      if (offer != null && offer.server == server) offer = null;
      if (lookup != null && lookup.owner.server == server) lookup = null;
      if (occupied(server)) interrupt("lost", JourneyTrace.Stop.SERVER_STOPPING);
    });
  }

  private static Connection connection(ServerPlayer player) {
    if (player.connection == null || player.connection.player != player || player.hasDisconnected()
        || !player.isAlive() || player.isRemoved()) return null;
    var c = ((ServerCommonPacketListenerImplAccessor) player.connection).whitelily$connection();
    return c.isConnected() && c.getPacketListener() == player.connection ? c : null;
  }

  private static Grant approved(MinecraftServer server, ServerPlayer guide) {
    if (guide == null || guide.server != server || !WhiteLilyBridge.isCurrentPublishedIntegratedServer(server)
        || !ApprovedProfileRegistry.isApproved(server, guide.getUUID(), guide.getGameProfile().getName())) return null;
    var connection = connection(guide);
    if (connection == null || !BridgeNetworkAddresses.isLoopback(connection.getRemoteAddress())) return null;
    return ConnectionEvidenceGrants.current(server, connection, guide).orElse(null);
  }

  private static ServerPlayer host(MinecraftServer server, ServerPlayer guide) {
    var players = server.getPlayerList().getPlayers();
    if (!players.contains(guide)) return null;
    for (var player : players) {
      if (player == guide || !server.isSingleplayerOwner(player.getGameProfile())) continue;
      var local = connection(player);
      if (local != null && local.isMemoryConnection() && player.serverLevel() == guide.serverLevel()) return player;
    }
    return null;
  }

  private static void send(Grant grant, String id, String result) {
    try {
      if (grant.connection() instanceof Connection c && c.isConnected())
        c.send(new ClientboundCustomPayloadPacket(new JourneyPayload((id + "|" + result).getBytes(US_ASCII))));
    } catch (RuntimeException ignored) {
      // Neither endpoint treats silence as a successful handshake.
    }
  }

  private static void receive(JourneyPayload payload, ServerPlayNetworking.Context context) {
    var server = context.server();
    if (!server.isSameThread()) return;
    var guide = context.player();
    var grant = approved(server, guide);
    long now = System.nanoTime();
    var request = payload.claim(grant, now);
    if (request == null) return;
    String id = request.id();
    var owner = host(server, guide);
    if (owner == null) { send(grant, id, "unsupported"); return; }

    switch (request.op()) {
      case "locate" -> {
        if (owner.serverLevel().dimension() != Level.OVERWORLD
            || !server.getWorldData().worldGenOptions().generateStructures()) {
          send(grant, id, "unsupported");
        } else if (session != null || OreReviewNetworking.occupied(server)) {
          send(grant, id, "busy");
        } else if (lookup != null && lookup.owner.server == server && lookup.cooling(now)) {
          send(grant, id, lookup.cached(owner, grant));
        } else lookup = new VillageLookup(owner, guide, grant, id, now);
      }
      case "hello" -> {
        if (session != null || OreReviewNetworking.occupied(server)) { send(grant, id, "busy"); return; }
        String nonce = UUID.randomUUID().toString().replace("-", "");
        offer = new Offer(server, grant, nonce, now);
        send(grant, id, "offer|" + nonce);
      }
      case "start" -> {
        if (session != null || offer == null || offer.server != server || offer.grant != grant
            || !offer.id.equals(id) || payload.received - offer.sent < 0 || now - offer.sent >= JourneyLink.TTL) return;
        offer = null;
        if (OreReviewNetworking.occupied(server) || !server.tickRateManager().runsNormally()) {
          send(grant, id, "busy"); return;
        }
        if (owner.distanceToSqr(guide) > 36 || !owner.onGround() || owner.isSpectator()) {
          send(grant, id, "unsafe"); return;
        }
        var frame = new Frame(server, owner.serverLevel().dimension().location().toString(),
            owner.getUUID(), guide.getUUID(), guide.getId(), grant, new JourneyLink(payload.received));
        session = new Session(owner, guide, guide.serverLevel(), frame, id);
        ready = false;
        current = frame;
      }
      default -> {
        if (!occupied(server) || session.frame.grant != grant || !session.id.equals(id)) return;
        var link = session.frame.link;
        if (request.op().equals("cancel")) { finish("cancelled"); return; }
        if (link.stopped != null) { finish(link.stopped); return; }
        if (!link.control(request.op(), payload.received, now)) {
          interrupt("timeout", JourneyTrace.Stop.CONTROL_REJECTED); return;
        }
        if (request.op().equals("renew")) send(grant, id, "alive");
      }
    }
  }

  private static void tick(MinecraftServer server) {
    long now = System.nanoTime();
    if (offer != null && offer.server == server && now - offer.sent >= JourneyLink.TTL) offer = null;
    if (lookup != null && lookup.owner.server == server) {
      if (!lookup.cooling(now)) lookup = null;
      else if (!lookup.done()) {
        var task = lookup;
        String result;
        if (approved(server, task.guide) != task.grant || host(server, task.guide) != task.owner
            || task.owner.serverLevel() != task.level) result = "lost";
        else if (session != null || OreReviewNetworking.occupied(server)) result = "busy";
        else result = task.poll(now);
        if (result != null && lookup == task) {
          task.complete(result);
          send(task.grant, task.id, result);
        }
      }
    }
    if (!occupied(server)) return;
    var link = session.frame.link;
    var guide = session.guide;
    var owner = session.owner;
    if (link.stopped != null) { finish(link.stopped); return; }
    if (!link.valid(now)) { interrupt("timeout", JourneyTrace.Stop.LEASE_TIMEOUT); return; }
    if (approved(server, guide) != session.frame.grant || host(server, guide) != owner
        || guide.serverLevel() != session.level) {
      interrupt("lost", JourneyTrace.Stop.SERVER_LOST); return;
    }
    if (owner.distanceToSqr(guide) > 81) {
      interrupt("lost", JourneyTrace.Stop.TOO_FAR); return;
    }
    if (OreReviewNetworking.occupied(server) || !server.tickRateManager().runsNormally()) {
      link.trace.warn(JourneyTrace.Stop.SERVER_PAUSED);
      finish("unsafe"); return;
    }
    if (link.combatUnsafe(owner.hurtTime > 0, guide.hurtTime > 0,
            owner.isOnFire() || guide.isOnFire(), guide.getHealth())) {
      link.trace.warn(owner.isOnFire() || guide.isOnFire()
          ? JourneyTrace.Stop.BURNING : JourneyTrace.Stop.SERVER_COMBAT);
      finish("unsafe"); return;
    }
    if (owner.containerMenu != owner.inventoryMenu) {
      interrupt("cancelled", JourneyTrace.Stop.EXTERNAL_CONTAINER); return;
    }
    if (!ready && link.accepted) {
      ready = true;
      send(session.frame.grant, session.id, "ready");
    }
    var ack = link.transition();
    if (ack != null) send(session.frame.grant, session.id, ack);
  }

  private static void interrupt(String reason, JourneyTrace.Stop why) {
    session.frame.link.trace.interrupted(why);
    finish(reason);
  }

  private static void finish(String reason) {
    var closing = session;
    closing.frame.link.stopped = reason;
    current = null;
    session = null;
    send(closing.frame.grant, closing.id, reason);
  }
}
