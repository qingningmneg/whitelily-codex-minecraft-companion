package io.github.whitelily.bridge;

import io.github.whitelily.bridge.mixin.ServerCommonPacketListenerImplAccessor;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.Connection;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.GameRules;
import net.minecraft.world.level.block.state.BlockState;

/** Deliver vanilla ore loot to its actual approved miner, never to the host or a nearby player. */
public final class OreLoot {
  private static final Pattern ORES = Pattern.compile(
      "minecraft:(?:(?:deepslate_)?(?:coal|iron|copper|redstone|lapis|gold|diamond|emerald)_ore|nether_(?:gold|quartz)_ore|ancient_debris)");

  private OreLoot() {}

  static boolean isOre(String id) {
    return ORES.matcher(id).matches();
  }

  public static List<ItemStack> route(ServerLevel level, BlockState state, Entity miner, List<ItemStack> drops) {
    if (drops.isEmpty() || !(miner instanceof ServerPlayer player)
        || !isOre(BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString())) return drops;
    var server = level.getServer();
    if (!server.isSameThread() || !WhiteLilyBridge.isCurrentPublishedIntegratedServer(server)
        || !level.getGameRules().getBoolean(GameRules.RULE_DOBLOCKDROPS)
        || player.server != server || player.serverLevel() != level || player.connection == null
        || player.connection.player != player || player.isRemoved() || !player.isAlive()
        || player.isCreative() || player.isSpectator() || player.hasDisconnected()
        || !ApprovedProfileRegistry.isApproved(server, player.getUUID(), player.getGameProfile().getName()))
      return drops;
    Connection connection = ((ServerCommonPacketListenerImplAccessor) player.connection).whitelily$connection();
    if (!connection.isConnected() || connection.getPacketListener() != player.connection
        || ConnectionEvidenceGrants.current(server, connection, player).isEmpty()) return drops;
    // Inventory.add mutates the offered stack, including partial merges.
    // Never grant a second copy or re-roll loot. Let vanilla spawn the remainder.
    return deposit(drops, stack -> player.getInventory().add(stack), ItemStack::isEmpty);
  }

  static <T> List<T> deposit(List<T> drops, Consumer<T> insert, Predicate<T> empty) {
    List<T> remainder = new ArrayList<>();
    for (T stack : drops) {
      if (!empty.test(stack)) insert.accept(stack);
      if (!empty.test(stack)) remainder.add(stack);
    }
    return remainder;
  }
}
