package io.github.whitelily.bloom.mixin;

import io.github.whitelily.bloom.GripRenderer;
import net.minecraft.client.model.PlayerModel;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(PlayerModel.class)
abstract class GripModelMixin {
  @Inject(method = "setupAnim(Lnet/minecraft/client/renderer/entity/state/PlayerRenderState;)V",
      at = @At("RETURN"))
  private void whitelilyBloom$grip(PlayerRenderState state, CallbackInfo ci) {
    GripRenderer.animate((PlayerModel) (Object) this, state);
  }
}
