package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFocusClient;
import io.github.whitelily.bridge.JourneyClient;
import net.minecraft.client.Minecraft;
import net.minecraft.client.MouseHandler;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(MouseHandler.class)
abstract class OreFocusMouseMixin {
  @Inject(method = "onPress", at = @At("HEAD"), cancellable = true)
  private void whitelily$reviewClick(long window, int button, int action, int modifiers, CallbackInfo ci) {
    JourneyClient.button(window, button, action);
    if (OreFocusClient.button(window, button, action)) ci.cancel();
  }

  @Inject(method = "onScroll", at = @At("HEAD"), cancellable = true)
  private void whitelily$reviewScroll(long window, double x, double y, CallbackInfo ci) {
    if (Minecraft.getInstance().screen == null && OreFocusClient.frozen()) ci.cancel();
  }

  @Inject(method = "grabMouse", at = @At("TAIL"))
  private void whitelily$recapture(CallbackInfo ci) {
    OreFocusClient.recaptured();
  }
}
