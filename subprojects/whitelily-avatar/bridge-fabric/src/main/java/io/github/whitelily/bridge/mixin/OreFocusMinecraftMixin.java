package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFocusClient;
import io.github.whitelily.bridge.JourneyClient;
import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Minecraft.class)
abstract class OreFocusMinecraftMixin {
  @Shadow private void openChatScreen(String text) { throw new AssertionError(); }

  @Inject(method = "handleKeybinds", at = @At("HEAD"), cancellable = true)
  private void whitelily$reviewActions(CallbackInfo ci) {
    if (!OreFocusClient.frozen()) return;
    boolean chat = Minecraft.getInstance().options.keyChat.consumeClick();
    KeyMapping.releaseAll();
    if (chat) openChatScreen("");
    ci.cancel();
  }

  @Inject(method = "setWindowActive", at = @At("HEAD"))
  private void whitelily$focusLost(boolean active, CallbackInfo ci) {
    OreFocusClient.windowActive(active);
    if (!active) JourneyClient.focusLost();
  }

  // Vanilla tries to open the pause menu after 500 ms in the background.
  // Keep the LAN host free to answer from the desktop. Escape has its own veto.
  @Inject(method = "pauseGame", at = @At("HEAD"), cancellable = true)
  private void whitelily$background(boolean pauseOnly, CallbackInfo ci) {
    if (!Minecraft.getInstance().isWindowActive() && OreFocusClient.frozen()) ci.cancel();
  }
}
