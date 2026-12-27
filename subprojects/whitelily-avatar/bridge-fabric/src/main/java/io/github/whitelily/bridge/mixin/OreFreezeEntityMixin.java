package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFreeze;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.TickRateManager;
import net.minecraft.world.entity.Entity;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(TickRateManager.class)
public abstract class OreFreezeEntityMixin {
  // Stop before ServerLevel.tickNonPassenger increments tickCount. Vanilla /tick
  // freeze normally exempts players and ridden entities. Mounts fail admission.
  @Inject(method = "isEntityFrozen(Lnet/minecraft/world/entity/Entity;)Z",
      at = @At("HEAD"), cancellable = true)
  private void whitelily$freezeParticipant(Entity entity, CallbackInfoReturnable<Boolean> result) {
    if (entity instanceof ServerPlayer player && OreFreeze.guards(player)) result.setReturnValue(true);
  }
}
