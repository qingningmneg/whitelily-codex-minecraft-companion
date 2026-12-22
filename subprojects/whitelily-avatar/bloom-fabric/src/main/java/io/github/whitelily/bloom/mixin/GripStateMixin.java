package io.github.whitelily.bloom.mixin;

import io.github.whitelily.bloom.GripRenderer;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;

@Mixin(PlayerRenderState.class)
abstract class GripStateMixin implements GripRenderer.State {
  @Unique private GripRenderer.Frame whitelilyBloom$grip;

  @Override public GripRenderer.Frame whitelilyBloom$getGrip() {
    return whitelilyBloom$grip;
  }

  @Override public void whitelilyBloom$setGrip(GripRenderer.Frame pose) {
    whitelilyBloom$grip = pose;
  }
}
