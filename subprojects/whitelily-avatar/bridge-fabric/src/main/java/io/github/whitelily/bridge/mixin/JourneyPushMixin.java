package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.JourneyClient;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.player.Player;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** Do not shove the hand-held partner off a single-block stair. No persistent entity state changes. */
@Mixin(LivingEntity.class)
abstract class JourneyPushMixin {
  @Inject(method = "doPush(Lnet/minecraft/world/entity/Entity;)V", at = @At("HEAD"), cancellable = true)
  private void whitelily$partnerContact(Entity other, CallbackInfo ci) {
    if ((Object) this instanceof Player a && other instanceof Player b && JourneyClient.walkingTogether(a, b))
      ci.cancel();
  }
}
