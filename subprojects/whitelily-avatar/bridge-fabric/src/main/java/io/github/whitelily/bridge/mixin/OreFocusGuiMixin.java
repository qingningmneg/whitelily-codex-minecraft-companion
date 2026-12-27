package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.JourneyClient;
import io.github.whitelily.bridge.OreFocusClient;
import net.minecraft.client.DeltaTracker;
import net.minecraft.client.gui.Gui;
import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.network.chat.Component;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Gui.class)
abstract class OreFocusGuiMixin {
  @Shadow private Component overlayMessageString;

  @Inject(method = "renderOverlayMessage", at = @At("HEAD"), cancellable = true)
  private void whitelily$skipExpiredHint(GuiGraphics graphics, DeltaTracker delta, CallbackInfo ci) {
    if (JourneyClient.expiredHint(overlayMessageString)) ci.cancel();
  }

  @Inject(method = "render", at = @At("TAIL"))
  private void whitelily$review(GuiGraphics graphics, DeltaTracker delta, CallbackInfo ci) {
    OreFocusClient.draw(graphics);
  }
}
