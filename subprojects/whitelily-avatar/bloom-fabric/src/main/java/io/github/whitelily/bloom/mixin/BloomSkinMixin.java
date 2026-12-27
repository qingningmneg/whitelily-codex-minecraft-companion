package io.github.whitelily.bloom.mixin;

import io.github.whitelily.bloom.BloomRenderer;
import io.github.whitelily.bloom.GripRenderer;
import net.minecraft.client.player.AbstractClientPlayer;
import net.minecraft.client.renderer.entity.player.PlayerRenderer;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

// Use a later injection pass so the native skin decision runs first, even at a shared RETURN.
@Mixin(PlayerRenderer.class)
abstract class BloomSkinMixin {
  @Inject(
      order = 1100,
      method = "extractRenderState(Lnet/minecraft/client/player/AbstractClientPlayer;"
          + "Lnet/minecraft/client/renderer/entity/state/PlayerRenderState;F)V",
      at = @At("RETURN"))
  private void whitelilyBloom$select(AbstractClientPlayer player, PlayerRenderState state,
      float partialTick, CallbackInfo ci) {
    BloomRenderer.select(state);
    GripRenderer.prepare(player, state, partialTick);
  }
}
