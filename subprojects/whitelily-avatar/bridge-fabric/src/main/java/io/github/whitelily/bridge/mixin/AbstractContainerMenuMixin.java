package io.github.whitelily.bridge.mixin;

import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import io.github.whitelily.bridge.CraftTransferCapture;
import java.util.Optional;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;

@Mixin(AbstractContainerMenu.class)
public abstract class AbstractContainerMenuMixin {
  @WrapMethod(method = "clicked(IILnet/minecraft/world/inventory/ClickType;Lnet/minecraft/world/entity/player/Player;)V")
  private void whitelily$ownedMenuInvocation(int slot, int button, ClickType mode, Player player, Operation<Void> original) {
    CraftTransferCapture.menuInvocation(this, player, () -> original.call(slot, button, mode, player));
  }

  @WrapOperation(method = "doClick(IILnet/minecraft/world/inventory/ClickType;Lnet/minecraft/world/entity/player/Player;)V",
      at = @At(value = "INVOKE", target = "Lnet/minecraft/world/inventory/Slot;tryRemove(IILnet/minecraft/world/entity/player/Player;)Ljava/util/Optional;", ordinal = 0), require = 1, allow = 1)
  private Optional<ItemStack> whitelily$emptyCursorRemove(Slot slot, int amount, int capacity, Player player, Operation<Optional<ItemStack>> original) {
    return CraftTransferCapture.removeToEmptyCursor(this, slot, player, () -> original.call(slot, amount, capacity, player));
  }

  @WrapOperation(method = "doClick(IILnet/minecraft/world/inventory/ClickType;Lnet/minecraft/world/entity/player/Player;)V",
      at = @At(value = "INVOKE", target = "Lnet/minecraft/world/inventory/Slot;safeInsert(Lnet/minecraft/world/item/ItemStack;I)Lnet/minecraft/world/item/ItemStack;"), require = 2, allow = 2)
  private ItemStack whitelily$actualSafeInsert(Slot slot, ItemStack input, int amount, Operation<ItemStack> original) {
    return CraftTransferCapture.insert(this, slot, slot.container, slot.getContainerSlot(), input, slot::getItem, () -> original.call(slot, input, amount));
  }
}
