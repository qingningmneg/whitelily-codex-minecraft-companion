package io.github.whitelily.bloom.mixin;

import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import com.llamalad7.mixinextras.sugar.Local;
import com.mojang.blaze3d.vertex.PoseStack;
import com.mojang.blaze3d.vertex.VertexConsumer;
import io.github.whitelily.bloom.BloomRenderer;
import io.github.whitelily.bloom.GripRenderer;
import net.minecraft.client.model.EntityModel;
import net.minecraft.client.renderer.MultiBufferSource;
import net.minecraft.client.renderer.entity.LivingEntityRenderer;
import net.minecraft.client.renderer.entity.state.LivingEntityRenderState;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(LivingEntityRenderer.class)
abstract class BloomModelMixin {
  @Inject(
      method = "render(Lnet/minecraft/client/renderer/entity/state/LivingEntityRenderState;"
          + "Lcom/mojang/blaze3d/vertex/PoseStack;Lnet/minecraft/client/renderer/MultiBufferSource;I)V",
      at = @At("HEAD"))
  private void whitelilyBloom$localArm(LivingEntityRenderState state, PoseStack stack,
      MultiBufferSource buffers, int light, CallbackInfo ci) {
    if (state instanceof PlayerRenderState player)
      GripRenderer.firstPerson(player, stack, buffers, light);
  }

  // Replace only the body draw. Leave the outer pose, light, hit tint, invisibility,
  // outline and all vanilla layers (including held items and equipment) to the renderer.
  @WrapOperation(
      method = "render(Lnet/minecraft/client/renderer/entity/state/LivingEntityRenderState;"
          + "Lcom/mojang/blaze3d/vertex/PoseStack;Lnet/minecraft/client/renderer/MultiBufferSource;I)V",
      at = @At(value = "INVOKE", target = "Lnet/minecraft/client/model/EntityModel;renderToBuffer("
          + "Lcom/mojang/blaze3d/vertex/PoseStack;Lcom/mojang/blaze3d/vertex/VertexConsumer;III)V"))
  private void whitelilyBloom$body(EntityModel<?> model, PoseStack stack, VertexConsumer out,
      int light, int overlay, int tint, Operation<Void> original,
      @Local(argsOnly = true) LivingEntityRenderState state) {
    if (!BloomRenderer.draw(model, state, stack, out, light, overlay, tint)) {
      original.call(model, stack, out, light, overlay, tint);
    }
  }
}
