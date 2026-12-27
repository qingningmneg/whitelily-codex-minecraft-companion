package io.github.whitelily.bridge.mixin;

import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import io.github.whitelily.bridge.ResourceEvidenceAdmission;
import io.github.whitelily.bridge.BreakPreviewNetworking;
import io.github.whitelily.bridge.ResourceEvidenceNetworking;
import net.minecraft.network.protocol.PacketUtils;
import net.minecraft.network.protocol.common.ServerboundCustomPayloadPacket;
import net.minecraft.network.protocol.game.ServerboundContainerClickPacket;
import net.minecraft.network.protocol.game.ServerboundUseItemOnPacket;
import net.minecraft.server.RunningOnDifferentThreadException;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.ClickType;

@Mixin(ServerGamePacketListenerImpl.class)
public abstract class ServerGamePacketListenerImplMixin {
  @Shadow public ServerPlayer player;

  @WrapMethod(method = "handleContainerClick(Lnet/minecraft/network/protocol/game/ServerboundContainerClickPacket;)V")
  private void whitelily$captureContainerClick(ServerboundContainerClickPacket packet, Operation<Void> original) {
    ServerGamePacketListenerImpl listener = (ServerGamePacketListenerImpl) (Object) this;
    PacketUtils.ensureRunningOnSameThread(packet, listener, player.serverLevel());
    try (var scope = ResourceEvidenceNetworking.openCraftHandler(listener, packet)) {
      original.call(packet);
      scope.complete();
    }
  }

  @WrapOperation(method = "handleContainerClick(Lnet/minecraft/network/protocol/game/ServerboundContainerClickPacket;)V",
      at = @At(value = "INVOKE", target = "Lnet/minecraft/world/inventory/AbstractContainerMenu;clicked(IILnet/minecraft/world/inventory/ClickType;Lnet/minecraft/world/entity/player/Player;)V"), require = 1, allow = 1)
  private void whitelily$actualMenuClick(AbstractContainerMenu menu, int slot, int button, ClickType mode, Player player, Operation<Void> original) {
    ResourceEvidenceNetworking.actualMenuClick(menu, player, () -> original.call(menu, slot, button, mode, player));
  }

  @WrapMethod(method = "handleUseItemOn(Lnet/minecraft/network/protocol/game/ServerboundUseItemOnPacket;)V")
  private void whitelily$captureCraftingMenuOpen(ServerboundUseItemOnPacket packet, Operation<Void> original) {
    ServerGamePacketListenerImpl listener = (ServerGamePacketListenerImpl) (Object) this;
    PacketUtils.ensureRunningOnSameThread(packet, listener, player.serverLevel());
    ResourceEvidenceNetworking.withCraftingMenuOpen(listener, () -> original.call(packet));
  }

  @WrapMethod(method = "handleCustomPayload(Lnet/minecraft/network/protocol/common/ServerboundCustomPayloadPacket;)V")
  private void whitelily$orderedResourceEvidence(ServerboundCustomPayloadPacket packet, Operation<Void> original) {
    if (ResourceEvidenceNetworking.isEvidencePayload(packet)) {
      ServerGamePacketListenerImpl listener = (ServerGamePacketListenerImpl) (Object) this;
      ResourceEvidenceAdmission.Ticket ticket = ResourceEvidenceNetworking.prepare(listener, packet);
      if (ticket == null) return;
      if (!player.serverLevel().getServer().isSameThread() && !ResourceEvidenceNetworking.markQueued(ticket)) return;
      try {
        PacketUtils.ensureRunningOnSameThread(packet, listener, player.serverLevel());
      } catch (RunningOnDifferentThreadException queued) {
        throw queued; // The SAME packet re-enters on the game thread; retain its reservation.
      } catch (RuntimeException | Error failure) {
        ResourceEvidenceNetworking.discard(ticket);
        throw failure;
      }
      ResourceEvidenceNetworking.receiveOrdered(listener, packet);
    } else {
      BreakPreviewNetworking.bind((ServerGamePacketListenerImpl) (Object) this, packet);
      original.call(packet);
    }
  }
}
