package io.github.whitelily.bridge;

import net.minecraft.server.level.ServerPlayer;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.AbstractCraftingMenu;
import net.minecraft.world.inventory.CraftingMenu;
import net.minecraft.world.inventory.InventoryMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;

public final class ServerInventorySnapshot {
  private ServerInventorySnapshot() {}
  interface InventoryAccess {
    int slotCount();
    ResourceEvidenceProtocol.Stack slot(int index);
    String menu();
    int gridCount();
    ResourceEvidenceProtocol.Stack grid(int index);
    ResourceEvidenceProtocol.Stack cursor();
  }
  public static ResourceEvidenceProtocol.InventorySnapshot capture(ServerPlayer player) {
    if (player == null || !player.server.isSameThread()) throw unavailable();
    return capture(new PlayerInventoryAccess(player));
  }
  static ResourceEvidenceProtocol.InventorySnapshot capture(InventoryAccess access) {
    try {
      if (access.slotCount() != 41 || access.gridCount() < 0 || access.gridCount() > 9) throw unavailable();
      List<ResourceEvidenceProtocol.Stack> slots = new ArrayList<>(), grid = new ArrayList<>();
      for (int i = 0; i < 41; i++) slots.add(access.slot(i));
      String menu = access.menu();
      if (!(menu.equals("inventory") || menu.equals("crafting") || menu.equals("unsupported"))) throw unavailable();
      for (int i = 0; i < access.gridCount(); i++) grid.add(access.grid(i));
      ResourceEvidenceProtocol.Stack cursor = access.cursor();
      boolean complete = !menu.equals("unsupported") && grid.size() == (menu.equals("inventory") ? 4 : 9)
          && cursor == null && grid.stream().allMatch(entry -> entry == null);
      return new ResourceEvidenceProtocol.InventorySnapshot(slots, menu, grid, cursor, complete);
    } catch (RuntimeException ignored) { throw unavailable(); }
  }
  private static ResourceEvidenceProtocol.Stack copy(ItemStack item) {
    if (item == null) throw unavailable();
    ItemStack stack = item.copy();
    if (stack.isEmpty()) return null;
    if (stack.getCount() < 1 || stack.getCount() > 127) throw unavailable();
    return new ResourceEvidenceProtocol.Stack(BuiltInRegistries.ITEM.getKey(stack.getItem()).toString(), stack.getCount());
  }
  private static IllegalStateException unavailable() { return new IllegalStateException("RESOURCE_EVIDENCE_UNVERIFIED"); }

  private static final class PlayerInventoryAccess implements InventoryAccess {
    private final ServerPlayer player;
    private final AbstractContainerMenu menu;
    private final List<Slot> grid;
    private final String kind;
    private PlayerInventoryAccess(ServerPlayer player) {
      this.player = player;
      this.menu = player.containerMenu;
      boolean ownInventory = menu instanceof InventoryMenu && menu == player.inventoryMenu;
      boolean ownCrafting = menu instanceof CraftingMenu;
      this.kind = ownInventory ? "inventory" : ownCrafting ? "crafting" : "unsupported";
      this.grid = ownInventory || ownCrafting ? ((AbstractCraftingMenu) menu).getInputGridSlots() : List.of();
    }
    public int slotCount() { return player.getInventory().getContainerSize(); }
    public ResourceEvidenceProtocol.Stack slot(int index) { return copy(player.getInventory().getItem(index)); }
    public String menu() { return kind; }
    public int gridCount() { return grid.size(); }
    public ResourceEvidenceProtocol.Stack grid(int index) { return copy(grid.get(index).getItem()); }
    public ResourceEvidenceProtocol.Stack cursor() { return copy(menu.getCarried()); }
  }
}
