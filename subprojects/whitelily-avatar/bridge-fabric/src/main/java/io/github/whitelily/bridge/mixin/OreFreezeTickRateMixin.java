package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFreeze;
import net.minecraft.server.ServerTickRateManager;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(ServerTickRateManager.class)
public abstract class OreFreezeTickRateMixin {
  @Inject(method = "setFrozen(Z)V", at = @At("HEAD"))
  private void whitelily$observeFreeze(boolean frozen, CallbackInfo info) {
    OreFreeze.observeFreeze((ServerTickRateManager) (Object) this, frozen);
  }

  // Vanilla sprint captures previousIsFrozen before calling setFrozen(false).
  // Yield our temporary freeze first so sprint cannot restore it later.
  @Inject(method = {"requestGameToSprint(I)Z", "stepGameIfPaused(I)Z"}, at = @At("HEAD"))
  private void whitelily$yieldBeforeStep(int ticks, CallbackInfoReturnable<Boolean> result) {
    OreFreeze.yieldClock((ServerTickRateManager) (Object) this);
  }

  @Inject(method = "setTickRate(F)V", at = @At("HEAD"))
  private void whitelily$yieldBeforeRateChange(float rate, CallbackInfo info) {
    OreFreeze.yieldClock((ServerTickRateManager) (Object) this);
  }
}
