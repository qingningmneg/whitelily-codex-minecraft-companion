package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import net.minecraft.SharedConstants;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.SimpleContainer;
import net.minecraft.world.inventory.ResultSlot;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/** Actual vanilla remove/insert methods; handler/onTake routing remains controlled, not a live craft. */
class CraftTransferVanillaStackTest {
  @BeforeAll static void registry() { SharedConstants.tryDetectVersion(); Bootstrap.bootStrap(); }

  @Test void actualResultSlotReturnsOneWhenRequestedSixtyFourAndCursorOnlyIsNotUsable() {
    var access = new Access(1);
    var capture = new CraftTransferCapture(access.player, access.connection, () -> true);
    try (var scope = capture.enter(access, true)) {
      route(access, () -> {
        var actual = CraftTransferCapture.removeToEmptyCursor(access.menu, access.result, access.player, () -> {
          ItemStack returned = access.result.remove(64);
          CraftTransferCapture.resultRemoved(access.result, returned);
          assertEquals(1, returned.getCount());
          return Optional.of(returned);
        });
        access.cursor = actual.orElseThrow();
        // Controlled normal-consumption marker; actual ResultSlot.onTake needs a running player/server.
        access.grid.getFirst().shrink(1);
        CraftTransferCapture.resultTaken(access.result, access.player);
      });
      scope.complete();
    }
    assertTrue(capture.seal().verified());
    assertTrue(capture.seal().takes().isEmpty());
  }

  @Test void realSafeInsertEmptyAndMatchingDestinationBranchesKeepAliasedCursorAndExactBalance() {
    var access = new Access(4);
    var capture = new CraftTransferCapture(access.player, access.connection, () -> true);
    try (var scope = capture.enter(access, true)) {
      route(access, () -> {
        access.cursor = CraftTransferCapture.removeToEmptyCursor(access.menu, access.result, access.player, () -> {
          ItemStack returned = access.result.remove(64);
          CraftTransferCapture.resultRemoved(access.result, returned);
          return Optional.of(returned);
        }).orElseThrow();
        access.grid.getFirst().shrink(1);
        CraftTransferCapture.resultTaken(access.result, access.player);
      });
      scope.complete();
    }
    Slot destination = new Slot(access.inventory, 0, 0, 0);
    for (int count : new int[] {1, 3}) {
      try (var scope = capture.enter(access, true)) {
        route(access, () -> {
          ItemStack beforeIdentity = access.cursor;
          access.cursor = CraftTransferCapture.insert(access.menu, destination, destination.container, destination.getContainerSlot(), access.cursor,
              destination::getItem, () -> destination.safeInsert(access.cursor, count));
          assertSame(beforeIdentity, access.cursor, "actual vanilla mutates and returns its input alias");
        });
        scope.complete();
      }
    }
    var sealed = capture.seal();
    assertTrue(sealed.verified());
    assertEquals(4, sealed.takes().getFirst().usableCount());
    assertEquals(4, access.inventory.getItem(0).getCount());
    assertTrue(access.cursor.isEmpty());
  }

  private static final class Access implements CraftTransferCapture.Access {
    final Object player = new Object(), connection = new Object(), menu = new Object();
    final SimpleContainer inventory = new SimpleContainer(1), output = new SimpleContainer(1);
    final ResultSlot result = new ResultSlot(null, null, output, 0, 0, 0);
    final List<ItemStack> grid = new ArrayList<>(List.of(new ItemStack(Items.WHEAT, 3), ItemStack.EMPTY, ItemStack.EMPTY, ItemStack.EMPTY));
    ItemStack cursor = ItemStack.EMPTY;
    Access(int count) { output.setItem(0, new ItemStack(Items.BREAD, count)); }
    public Object player() { return player; }
    public Object connection() { return connection; }
    public Object menu() { return menu; }
    public Object inventory() { return inventory; }
    public Object resultSlot() { return result; }
    public boolean supportedMenu() { return true; }
    public ItemStack cursor() { return cursor; }
    public List<ItemStack> grid() { return grid; }
  }
  private static void route(Access access, Runnable original) {
    CraftTransferCapture.actualMenuClick(access.menu, access.player, () -> CraftTransferCapture.menuInvocation(access.menu, access.player, original));
  }
}
