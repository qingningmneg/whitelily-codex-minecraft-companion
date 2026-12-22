package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFocusClient;
import io.github.whitelily.bridge.JourneyClient;
import net.minecraft.client.KeyboardHandler;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(KeyboardHandler.class)
abstract class OreFocusKeyboardMixin {
  @Inject(method = "keyPress", at = @At("HEAD"), cancellable = true)
  private void whitelily$reviewKey(long window, int key, int scan, int action, int modifiers, CallbackInfo ci) {
    JourneyClient.key(window, key, scan, action);
    if (OreFocusClient.key(window, key, scan, action)) ci.cancel();
  }
}
