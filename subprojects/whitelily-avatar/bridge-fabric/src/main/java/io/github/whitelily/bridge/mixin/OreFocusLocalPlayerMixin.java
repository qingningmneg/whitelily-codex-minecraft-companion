package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFocusClient;
import net.minecraft.client.player.LocalPlayer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(LocalPlayer.class)
abstract class OreFocusLocalPlayerMixin {
  // MouseHandler turns the camera independently. Suppress local prediction, gravity
  // and position packets until the server releases this exact pause.
  @Inject(method = "tick", at = @At("HEAD"), cancellable = true)
  private void whitelily$reviewTick(CallbackInfo ci) {
    if (OreFocusClient.frozen()) ci.cancel();
  }
}
