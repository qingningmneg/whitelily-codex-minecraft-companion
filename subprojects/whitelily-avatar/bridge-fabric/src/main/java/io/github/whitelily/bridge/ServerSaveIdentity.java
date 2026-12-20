package io.github.whitelily.bridge;

import net.minecraft.server.level.ServerPlayer;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.world.level.storage.LevelResource;

final class ServerSaveIdentity {
  private ServerSaveIdentity() {}
  static ResourceEvidenceProtocol.SaveIdentity capture(ConnectionEvidenceGrants.Grant grant) {
    if (grant == null || !grant.isActive() || !(grant.player() instanceof ServerPlayer player)
        || !(player.serverLevel().getServer() instanceof IntegratedServer server)
        || !server.isSameThread() || !WhiteLilyBridge.isCurrentPublishedIntegratedServer(server)
        || ConnectionEvidenceGrants.current(server, grant.connection(), player).orElse(null) != grant
        || !player.getUUID().equals(WhiteLilyBridge.WHITE_LILY_OFFLINE_UUID)) throw unavailable();
    try {
      var id = SaveIdentityStore.loadOrCreate(server.getWorldPath(LevelResource.ROOT).toAbsolutePath().normalize());
      if (!grant.isActive() || grant.player() != player
          || ConnectionEvidenceGrants.current(server, grant.connection(), player).orElse(null) != grant
          || !WhiteLilyBridge.isCurrentPublishedIntegratedServer(server)) throw unavailable();
      return new ResourceEvidenceProtocol.SaveIdentity(id.toString(), player.getUUID().toString());
    } catch (java.io.IOException failure) { throw unavailable(); }
  }
  private static IllegalStateException unavailable() { return new IllegalStateException("SAVE_IDENTITY_UNAVAILABLE"); }
}
