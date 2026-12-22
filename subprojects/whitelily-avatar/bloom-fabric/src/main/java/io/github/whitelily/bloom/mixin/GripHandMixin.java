package io.github.whitelily.bloom.mixin;

import com.mojang.blaze3d.vertex.PoseStack;
import io.github.whitelily.bloom.GripRenderer;
import net.minecraft.client.player.AbstractClientPlayer;
import net.minecraft.client.renderer.ItemInHandRenderer;
import net.minecraft.client.renderer.MultiBufferSource;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.item.ItemStack;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ItemInHandRenderer.class)
abstract class GripHandMixin {
  @Inject(method = "renderArmWithItem", at = @At("HEAD"), cancellable = true)
  private void whitelilyBloom$replaceHand(AbstractClientPlayer player, float partialTick,
      float pitch, InteractionHand hand, float swing, ItemStack item, float equip,
      PoseStack stack, MultiBufferSource buffers, int light, CallbackInfo ci) {
    if (GripRenderer.replacesArm(player, partialTick, hand)) ci.cancel();
  }
}
