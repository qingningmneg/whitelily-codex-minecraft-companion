package io.github.whitelily.bridge;

import io.github.whitelily.bridge.BreakPreviewRenderer.Target;
import io.github.whitelily.bridge.ConnectionEvidenceGrants.Grant;
import io.github.whitelily.bridge.mixin.ServerCommonPacketListenerImplAccessor;
import java.util.function.Predicate;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.fabric.api.networking.v1.PayloadTypeRegistry;
import net.fabricmc.fabric.api.networking.v1.ServerPlayNetworking;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.Connection;
import net.minecraft.network.protocol.common.ServerboundCustomPayloadPacket;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.ServerGamePacketListenerImpl;

/** Host-only visual hints. No response, block modification or capability is issued. */
public final class BreakPreviewNetworking {
  private static final Session SESSION = new Session();

  private BreakPreviewNetworking() {}

  static void register() {
    OreReviewNetworking.register();
    PayloadTypeRegistry.playC2S().register(BreakPreviewPayload.TYPE, BreakPreviewPayload.CODEC);
    ServerPlayNetworking.registerGlobalReceiver(BreakPreviewPayload.TYPE, BreakPreviewNetworking::receive);
    ServerTickEvents.END_SERVER_TICK.register(server -> SESSION.expire(server, System.nanoTime()));
    ServerLifecycleEvents.SERVER_STOPPING.register(SESSION::clear);
  }

  /** Bind to the original player *before* Fabric queues the callback on the server thread. */
  public static void bind(ServerGamePacketListenerImpl listener, ServerboundCustomPayloadPacket packet) {
    if (!(packet.payload() instanceof BreakPreviewPayload)
        && !(packet.payload() instanceof OreReviewPayload)
        && !(packet.payload() instanceof JourneyPayload)) return;
    ServerPlayer player = listener.player;
    Connection connection = ((ServerCommonPacketListenerImplAccessor) listener).whitelily$connection();
    if (connection.getPacketListener() == listener && connection.isConnected() && player.connection == listener) {
      ConnectionEvidenceGrants.current(player.server, connection, player).ifPresent(grant -> {
        if (packet.payload() instanceof BreakPreviewPayload payload) payload.bind(grant);
        if (packet.payload() instanceof OreReviewPayload payload) payload.bind(grant);
        if (packet.payload() instanceof JourneyPayload payload) payload.bind(grant);
      });
    }
  }

  private static void receive(BreakPreviewPayload payload, ServerPlayNetworking.Context context) {
    var server = context.server();
    if (!server.isSameThread() || !WhiteLilyBridge.isCurrentPublishedIntegratedServer(server)) return;
    ServerPlayer player = context.player();
    if (player == null || player.server != server || player.connection == null
        || player.connection.player != player || player.isRemoved()
        || !ApprovedProfileRegistry.isApproved(server, player.getUUID(), player.getGameProfile().getName())) return;
    Connection connection = ((ServerCommonPacketListenerImplAccessor) player.connection).whitelily$connection();
    if (!connection.isConnected() || connection.getPacketListener() != player.connection) return;
    var grant = ConnectionEvidenceGrants.current(server, connection, player).orElse(null);
    long now = System.nanoTime();
    var plan = payload.claim(grant, now);
    if (plan == null || OreReviewNetworking.occupied(server)) return;
    ServerLevel level = player.serverLevel();
    SESSION.accept(server, connection, player, grant, plan, level.dimension().location().toString(),
        target -> matches(level, target), now, payload.ttlMillis(now));
  }

  static void clearLegacy(Object server) { SESSION.clear(server); }

  private static boolean matches(ServerLevel level, Target target) {
    var pos = new BlockPos(target.x(), target.y(), target.z());
    if (level.isOutsideBuildHeight(pos)) return false;
    // getChunkNow checks the existing full chunk only, with no ticket or generation.
    var loaded = level.getChunkSource().getChunkNow(target.x() >> 4, target.z() >> 4);
    if (loaded == null) return false;
    var state = loaded.getBlockState(pos);
    return !state.isAir()
        && target.blockId().equals(BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString());
  }

  /** The one active LAN host owns at most one group. Publish the whole verified group atomically. */
  static final class Session {
    private Object host;
    private Grant owner;
    private long deadline;

    void accept(Object server, Object connection, Object player, Grant source, BreakPreviewPayload.Plan plan,
        String dimension, Predicate<Target> matches, long now, int ttlMillis) {
      if (source == null || ConnectionEvidenceGrants.current(server, connection, player).orElse(null) != source) return;
      if (ttlMillis <= 0 || ttlMillis > BreakPreviewPayload.TTL_MILLIS || plan.blocks().isEmpty()
          || !dimension.equals(plan.dimension()) || !plan.blocks().stream().allMatch(matches)
          || !source.isActive()) {
        clear(server);
        return;
      }
      host = server;
      owner = source;
      deadline = now + ttlMillis * 1_000_000L;
      BreakPreviewRenderer.show(server, dimension, plan.blocks(), ttlMillis, plan.oreRevealTenths());
    }

    void expire(Object server, long now) {
      if (host == server && owner != null && (now - deadline >= 0 || !owner.isActive())) clear(server);
    }

    void clear(Object server) {
      if (host != server) return;
      BreakPreviewRenderer.clear(server);
      host = null;
      owner = null;
    }
  }
}
