package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFocusClient;
import net.minecraft.client.DeltaTracker;
import net.minecraft.client.gui.Gui;
import net.minecraft.client.gui.GuiGraphics;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Gui.class)
abstract class OreFocusGuiMixin {
  @Inject(method = "render", at = @At("TAIL"))
  private void whitelily$review(GuiGraphics graphics, DeltaTracker delta, CallbackInfo ci) {
    OreFocusClient.draw(graphics);
  }
}
