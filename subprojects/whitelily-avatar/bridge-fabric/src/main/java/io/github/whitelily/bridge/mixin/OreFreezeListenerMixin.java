package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFreeze;
import net.minecraft.network.protocol.Packet;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import net.minecraft.world.phys.Vec3;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(ServerGamePacketListenerImpl.class)
public abstract class OreFreezeListenerMixin implements OreFreeze.ListenerState {
  @Shadow public ServerPlayer player;
  @Shadow private Vec3 awaitingPositionFromClient;
  @Shadow private boolean clientIsFloating;

  @Override
  public boolean whitelily$positionPending() {
    return awaitingPositionFromClient != null || clientIsFloating;
  }

  // Both Connection and the main-thread PacketUtils continuation ask here.
  // No delayed clicks or movement should play back on the first normal tick.
  @Inject(method = "shouldHandleMessage(Lnet/minecraft/network/protocol/Packet;)Z",
      at = @At("RETURN"), cancellable = true)
  private void whitelily$holdActions(Packet<?> packet, CallbackInfoReturnable<Boolean> result) {
    if (result.getReturnValueZ() && OreFreeze.consume(player, packet)) result.setReturnValue(false);
  }
}
