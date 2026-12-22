package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.JourneyClient;
import net.minecraft.client.player.ClientInput;
import net.minecraft.client.player.KeyboardInput;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** Read fresh native input first. Never latch a key or replace another mod's input handler. */
@Mixin(KeyboardInput.class)
abstract class JourneyInputMixin extends ClientInput {
  @Inject(method = "tick", at = @At("TAIL"))
  private void whitelily$walk(CallbackInfo ci) {
    var guided = JourneyClient.steer(this);
    if (guided != null) moveVector = guided;
  }
}
