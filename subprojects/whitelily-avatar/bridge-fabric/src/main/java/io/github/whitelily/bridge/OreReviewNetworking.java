package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.US_ASCII;

import io.github.whitelily.bridge.ConnectionEvidenceGrants.Grant;
import io.github.whitelily.bridge.mixin.ServerCommonPacketListenerImplAccessor;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.fabric.api.networking.v1.PayloadTypeRegistry;
import net.fabricmc.fabric.api.networking.v1.ServerPlayNetworking;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.Connection;
import net.minecraft.network.protocol.common.ClientboundCustomPayloadPacket;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.level.block.state.BlockState;

/** Server-thread state machine. The companion never receives authority to edit a block here. */
final class OreReviewNetworking {
  private OreReviewNetworking() {}
  private record Offer(MinecraftServer server, Grant grant, String id, long sent) {}
  private static Offer offer;
  private static Session session;

  static void register() {
    PayloadTypeRegistry.playC2S().register(OreReviewPayload.TYPE, OreReviewPayload.CODEC);
    PayloadTypeRegistry.playS2C().register(OreReviewPayload.TYPE, OreReviewPayload.CODEC);
    ServerPlayNetworking.registerGlobalReceiver(OreReviewPayload.TYPE, OreReviewNetworking::receive);
    ServerTickEvents.END_SERVER_TICK.register(OreReviewNetworking::tick);
    ServerLifecycleEvents.SERVER_STOPPING.register(server -> {
      if (offer != null && offer.server == server) offer = null;
      if (occupied(server)) session.finish("lost");
    });
  }

  static boolean occupied(Object server) { return session != null && session.server == server; }
  private static Connection connection(ServerPlayer player) {
    if (player.connection == null || player.connection.player != player || player.hasDisconnected()
        || !player.isAlive() || player.isRemoved()) return null;
    var connection = ((ServerCommonPacketListenerImplAccessor) player.connection).whitelily$connection();
    return connection.isConnected() && connection.getPacketListener() == player.connection ? connection : null;
  }
  private static ServerPlayer host(MinecraftServer server, ServerPlayer companion) {
    var players = server.getPlayerList().getPlayers();
    if (players.size() != 2 || !players.contains(companion)) return null;
    var owner = players.get(0) == companion ? players.get(1) : players.get(0);
    var hostConnection = connection(owner);
    return hostConnection != null && hostConnection.isMemoryConnection()
        && server.isSingleplayerOwner(owner.getGameProfile()) && owner.serverLevel() == companion.serverLevel()
        ? owner : null;
  }

  private static void send(Grant grant, String id, String result) {
    try {
      if (grant.connection() instanceof Connection connection && connection.isConnected()) {
        connection.send(new ClientboundCustomPayloadPacket(
            new OreReviewPayload((id + "|" + result).getBytes(US_ASCII))));
      }
    } catch (RuntimeException ignored) {
      // Silence is never a positive acknowledgement. Both endpoints have independent deadlines.
    }
  }

  private static void receive(OreReviewPayload payload, ServerPlayNetworking.Context context) {
    var server = context.server();
    if (!server.isSameThread() || !WhiteLilyBridge.isCurrentPublishedIntegratedServer(server)) return;
    var bot = context.player();
    if (bot == null || bot.server != server
        || !ApprovedProfileRegistry.isApproved(server, bot.getUUID(), bot.getGameProfile().getName())) return;
    var connection = connection(bot);
    if (connection == null || !BridgeNetworkAddresses.isLoopback(connection.getRemoteAddress())) return;
    var grant = ConnectionEvidenceGrants.current(server, connection, bot).orElse(null);
    long now = System.nanoTime();
    var req = payload.claim(grant, now);
    if (req == null) return;

    if (req.op().equals("hello")) {
      // Another live review owns the renderer. A legacy fallback would be invisible.
      if (session != null || JourneyNetworking.occupied(server)) { send(grant, req.id(), "changed"); return; }
      if (host(server, bot) == null) { send(grant, req.id(), "population"); return; }
      String id = UUID.randomUUID().toString().replace("-", "");
      offer = new Offer(server, grant, id, now);
      send(grant, req.id(), "offer|" + id);
      return;
    }
    if (req.plan() != null) {
      if (session != null || offer == null || offer.server != server || offer.grant != grant
          || !offer.id.equals(req.id()) || now - offer.sent >= 5_000_000_000L) return;
      offer = null;
      if (JourneyNetworking.occupied(server)) { send(grant, req.id(), "changed"); return; }
      var owner = host(server, bot);
      if (owner == null) { send(grant, req.id(), "population"); return; }
      session = new Session(server, owner, bot, grant, req, payload.received);
      return;
    }
    if (!occupied(server) || session.grant != grant || !session.frame.session().equals(req.id())) return;
    switch (req.op()) {
      case "renew" -> {
        if (!session.lease.renew(payload.received, now)) session.finish("timeout");
      }
      case "release" -> {
        if (session.ready) session.requested = true;
        else session.finish("changed");
      }
      case "cancel" -> session.finish("cancelled");
      default -> { }
    }
  }

  private static void tick(MinecraftServer server) {
    long now = System.nanoTime();
    if (offer != null && offer.server == server && now - offer.sent >= 5_000_000_000L) offer = null;
    if (!occupied(server)) return;
    var active = session;
    try {
      active.tick(now);
    } catch (RuntimeException unexpected) {
      active.finish("failed");
    }
  }

  private static final class Session {
    final MinecraftServer server;
    final ServerLevel level;
    final ServerPlayer owner, bot;
    final Grant grant;
    final OreReview.Frame frame;
    final OreReview.Display display;
    final OreReview.Lease lease;
    final List<BlockState> initial = new ArrayList<>();
    boolean shown, held, ready, requested, resuming;
    Session(MinecraftServer server, ServerPlayer owner, ServerPlayer bot, Grant grant,
        OreReviewPayload.Request request, long received) {
      this.server = server;
      this.level = bot.serverLevel();
      this.owner = owner;
      this.bot = bot;
      this.grant = grant;
      this.lease = new OreReview.Lease(received);
      var plan = request.plan();
      this.frame = new OreReview.Frame(server, plan.dimension(), request.id(), plan.blocks(),
          request.focus(), request.freeze(), lease.start, lease.deadline, plan.oreRevealTenths());
      this.display = new OreReview.Display(frame);
    }

    private boolean valid() {
      if (!WhiteLilyBridge.isCurrentPublishedIntegratedServer(server) || host(server, bot) != owner
          || bot.serverLevel() != level || !level.dimension().location().toString().equals(frame.dimension())
          || ConnectionEvidenceGrants.current(server, connection(bot), bot).orElse(null) != grant
          || !ApprovedProfileRegistry.isApproved(server, bot.getUUID(), bot.getGameProfile().getName())) return false;
      int i = 0;
      for (var target : frame.targets()) {
        var pos = new BlockPos(target.x(), target.y(), target.z());
        if (level.isOutsideBuildHeight(pos)) return false;
        var chunk = level.getChunkSource().getChunkNow(pos.getX() >> 4, pos.getZ() >> 4);
        if (chunk == null) return false;
        var state = chunk.getBlockState(pos);
        if (!BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString().equals(target.blockId())) return false;
        if (!shown) initial.add(state);
        else if (initial.get(i) != state) return false;
        i++;
      }
      return grant.isActive();
    }

    // Run at the end of a server tick even while simulation is frozen. No sleeping or polling on the render thread.
    void tick(long now) {
      if (!lease.valid(now)) { finish(now - lease.deadline >= 0 ? "timeout" : "lost"); return; }
      if (display.error != null) { finish(display.error); return; }
      if (!valid()) { finish("changed"); return; }
      if (resuming) {
        if (frame.frozen() ? OreFreeze.resumed(server) : server.tickRateManager().runsNormally()) finish("resumed");
        return;
      }
      if (!shown) {
        if (frame.frozen()) {
          held = OreFreeze.acquire(server, owner, bot);
          if (!held) { finish(OreFreeze.reason()); return; }
        }
        BreakPreviewNetworking.clearLegacy(server);
        shown = true;
        BreakPreviewRenderer.show(server, frame.dimension(), frame.targets(), 45_000, frame.oreRevealTenths());
        display.publish();
        return;
      }
      if (held && !OreFreeze.active(server)) { finish("changed"); return; }
      if (!ready && display.drawn) {
        ready = true;
        send(grant, frame.session(), "ready");
      }
      if (requested) {
        restore();
        resuming = true;
      }
    }

    private void restore() {
      display.close();
      try {
        if (held) OreFreeze.release(server);
        held = false;
      } finally {
        if (shown) BreakPreviewRenderer.clear(server);
      }
    }
    void finish(String status) {
      if (session != this) return;
      try {
        restore();
      } finally {
        session = null;
      }
      send(grant, frame.session(), status);
    }
  }
}
