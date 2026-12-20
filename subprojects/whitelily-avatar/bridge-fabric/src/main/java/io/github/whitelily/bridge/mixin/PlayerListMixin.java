package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.ApprovedProfileRegistry;
import io.github.whitelily.bridge.BridgeConnectionApprovalAccess;
import io.github.whitelily.bridge.WhiteLilyBridge;
import io.github.whitelily.bridge.ResourceEvidenceNetworking;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.network.Connection;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.CommonListenerCookie;
import net.minecraft.server.players.PlayerList;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import net.minecraft.world.entity.Entity;

@Mixin(PlayerList.class)
public abstract class PlayerListMixin {
  @Shadow @Final private MinecraftServer server;

  @Inject(
      method =
          "placeNewPlayer(Lnet/minecraft/network/Connection;Lnet/minecraft/server/level/ServerPlayer;Lnet/minecraft/server/network/CommonListenerCookie;)V",
      at = @At("TAIL"))
  private void whitelily$completeApprovedProfile(
      Connection connection,
      ServerPlayer player,
      CommonListenerCookie cookie,
      CallbackInfo callbackInfo) {
    if (server instanceof IntegratedServer integratedServer
        && WhiteLilyBridge.isCurrentPublishedIntegratedServer(integratedServer)) {
      ApprovedProfileRegistry.completeForEvidence(
          (BridgeConnectionApprovalAccess) connection,
          server,
          player.getUUID(),
          player.getGameProfile().getName(),
          () -> WhiteLilyBridge.isCurrentPublishedIntegratedServer(integratedServer),
          player);
    }
  }

  @Inject(
      method = "remove(Lnet/minecraft/server/level/ServerPlayer;)V",
      at = @At("HEAD"))
  private void whitelily$revokeApprovedProfile(
      ServerPlayer player, CallbackInfo callbackInfo) {
    if (player.connection != null) ResourceEvidenceNetworking.revokePlayer(
        server, ((ServerCommonPacketListenerImplAccessor) player.connection).whitelily$connection(), player);
  }

  @Inject(
      method = "respawn(Lnet/minecraft/server/level/ServerPlayer;ZLnet/minecraft/world/entity/Entity$RemovalReason;)Lnet/minecraft/server/level/ServerPlayer;",
      at = @At("RETURN"))
  private void whitelily$rotateRespawnEvidence(ServerPlayer oldPlayer, boolean alive, Entity.RemovalReason reason,
      CallbackInfoReturnable<ServerPlayer> callback) {
    ServerPlayer next = callback.getReturnValue();
    if (next != null && oldPlayer.connection != null && next.connection == oldPlayer.connection) {
      ResourceEvidenceNetworking.rotateWorld(server,
          ((ServerCommonPacketListenerImplAccessor) oldPlayer.connection).whitelily$connection(), oldPlayer, next);
    }
  }
}
