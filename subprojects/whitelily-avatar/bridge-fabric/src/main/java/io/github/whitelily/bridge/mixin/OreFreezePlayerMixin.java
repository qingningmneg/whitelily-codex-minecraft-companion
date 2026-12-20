package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFreeze;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.damagesource.DamageSource;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(ServerPlayer.class)
public abstract class OreFreezePlayerMixin {
  // ServerGamePacketListenerImpl.tick calls doTick independently of world ticks.
  // Leave the listener itself running for chat, keepalive and Bridge heartbeats.
  @Inject(method = {"doTick()V", "tick()V"}, at = @At("HEAD"), cancellable = true)
  private void whitelily$holdPlayer(CallbackInfo info) {
    if (OreFreeze.guards((ServerPlayer) (Object) this)) info.cancel();
  }

  @Inject(method = "hurtServer(Lnet/minecraft/server/level/ServerLevel;Lnet/minecraft/world/damagesource/DamageSource;F)Z",
      at = @At("HEAD"), cancellable = true)
  private void whitelily$holdDamage(ServerLevel level, DamageSource source, float amount,
      CallbackInfoReturnable<Boolean> result) {
    if (OreFreeze.guards((ServerPlayer) (Object) this)) result.setReturnValue(false);
  }
}
