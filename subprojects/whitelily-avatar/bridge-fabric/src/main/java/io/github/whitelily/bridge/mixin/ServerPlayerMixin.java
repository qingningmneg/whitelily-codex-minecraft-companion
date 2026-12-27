package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.ResourceEvidenceNetworking;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerPlayer.class)
public abstract class ServerPlayerMixin {
  @Inject(method = "setServerLevel(Lnet/minecraft/server/level/ServerLevel;)V", at = @At("HEAD"))
  private void whitelily$rotateDimensionEvidence(ServerLevel level, CallbackInfo callback) {
    ServerPlayer player = (ServerPlayer) (Object) this;
    if (player.connection == null || player.serverLevel() == level) return;
    var connection = ((ServerCommonPacketListenerImplAccessor) player.connection).whitelily$connection();
    if (!player.server.isSameThread()) ResourceEvidenceNetworking.revokePlayer(player.server, connection, player);
    else ResourceEvidenceNetworking.rotateWorld(player.server, connection, player, player);
  }
}
