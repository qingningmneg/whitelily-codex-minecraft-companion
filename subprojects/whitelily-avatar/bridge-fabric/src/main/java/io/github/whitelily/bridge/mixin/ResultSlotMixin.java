package io.github.whitelily.bridge.mixin;

import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import io.github.whitelily.bridge.CraftTransferCapture;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.inventory.ResultSlot;
import net.minecraft.world.item.ItemStack;
import org.spongepowered.asm.mixin.Mixin;

@Mixin(ResultSlot.class)
public abstract class ResultSlotMixin {
  @WrapMethod(method = "remove(I)Lnet/minecraft/world/item/ItemStack;")
  private ItemStack whitelily$captureActualRemove(int requested, Operation<ItemStack> original) {
    ItemStack returned = original.call(requested);
    CraftTransferCapture.resultRemoved(this, returned);
    return returned;
  }

  @WrapMethod(method = "onTake(Lnet/minecraft/world/entity/player/Player;Lnet/minecraft/world/item/ItemStack;)V")
  private void whitelily$captureCompletedTake(Player player, ItemStack stack, Operation<Void> original) {
    original.call(player, stack);
    CraftTransferCapture.resultTaken(this, player);
  }
}
