package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import net.minecraft.SharedConstants;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/** Real ItemStack copies/components with controlled handler routes, not a game/server. */
class CraftTransferCaptureTest {
  @BeforeAll static void registry() {
    SharedConstants.tryDetectVersion();
    Bootstrap.bootStrap();
  }

  @Test void normalBreadPickupRequiresActualInputConsumptionAndUsableTransfer() {
    var f = new Fixture();
    f.take(1);
    f.insert(1, 0);
    var craft = f.capture.seal();
    assertTrue(craft.verified());
    assertEquals(List.of(new ResourceEvidenceProtocol.Take("1", "minecraft:bread", 1)), craft.takes());
  }

  @Test void partialTransferDiscardAndTenReinsertionsCreditOnlyOriginalOne() {
    var f = new Fixture();
    f.take(4);
    f.insert(1, 0);
    f.cursor = ItemStack.EMPTY; // cursor discarded between handlers; no new source.
    f.noOp();
    for (int i = 0; i < 10; i++) {
      f.cursor = new ItemStack(Items.BREAD, 1);
      f.destination = ItemStack.EMPTY;
      f.insert(1, 0);
    }
    var craft = f.capture.seal();
    assertTrue(craft.verified());
    assertEquals(1, craft.takes().getFirst().usableCount());
  }

  @Test void cursorOnlyAndZeroCapacityDoNotCreditOutput() {
    var cursor = new Fixture(); cursor.take(1);
    assertTrue(cursor.capture.seal().takes().isEmpty());
    var full = new Fixture(); full.take(1); full.insert(0, 0);
    assertTrue(full.capture.seal().takes().isEmpty());
  }

  @Test void splitInsertionAndMutableReturnedAliasHaveExactOnceBalance() {
    var f = new Fixture(); f.take(4);
    f.insert(1, 0); f.insert(3, 1);
    var craft = f.capture.seal();
    assertTrue(craft.verified());
    assertEquals(4, craft.takes().getFirst().usableCount());
  }

  @Test void initialCursorAndMissingConsumptionCannotBecomeVerifiedTake() {
    var occupied = new Fixture(); occupied.cursor = new ItemStack(Items.BREAD, 1);
    occupied.take(1);
    occupied.insert(1, 0);
    assertFalse(occupied.capture.seal().verified());
    var unconsumed = new Fixture(); unconsumed.consume = false;
    unconsumed.take(1); unconsumed.insert(1, 0);
    assertFalse(unconsumed.capture.seal().verified());
  }

  @Test void giftsAndNonPlayerDestinationsCannotProduceUsableCraft() {
    var gift = new Fixture(); gift.take(1);
    gift.cursor.grow(2); gift.insert(3, 0);
    assertTrue(gift.capture.seal().takes().isEmpty());
    for (int index : new int[] {-1, 36, 40}) {
      var f = new Fixture(); f.take(1); f.insert(1, index);
      assertTrue(f.capture.seal().takes().isEmpty());
    }
    var external = new Fixture(); external.take(1); external.slotInventory = new Object(); external.insert(1, 0);
    assertTrue(external.capture.seal().takes().isEmpty());
  }

  @Test void unsupportedModeMenuAndOwnerMismatchCannotBorrowActiveOperation() {
    for (String unsupported : List.of("mode", "menu", "player", "connection")) {
      var f = new Fixture();
      if (unsupported.equals("mode")) f.pickup = false;
      if (unsupported.equals("menu")) f.supported = false;
      if (unsupported.equals("player")) f.currentPlayer = new Object();
      if (unsupported.equals("connection")) f.currentConnection = new Object();
      f.take(1); f.insert(1, 0);
      assertFalse(f.capture.seal().verified(), unsupported);
      assertTrue(f.capture.seal().takes().isEmpty(), unsupported);
    }
  }

  @Test void outsideHandlerAndWrongResultSlotCallbacksCannotManufactureTake() {
    var tick = new Fixture();
    CraftTransferCapture.resultRemoved(tick.result, new ItemStack(Items.BREAD, 1));
    CraftTransferCapture.resultTaken(tick.result, tick.player);
    tick.cursor = new ItemStack(Items.BREAD, 1); tick.insert(1, 0);
    assertTrue(tick.capture.seal().takes().isEmpty());
    var wrong = new Fixture(); wrong.removalSlot = new Object(); wrong.take(1); wrong.insert(1, 0);
    assertFalse(wrong.capture.seal().verified());
  }

  @Test void exceptionAfterTakeNeverCommitsAndDoesNotLeakThreadContext() {
    var f = new Fixture();
    assertThrows(IllegalArgumentException.class, () -> {
      try (var scope = f.enter()) {
        f.click(scope, () -> {
          f.rawTake(1);
          throw new IllegalArgumentException("controlled onTake failure");
        });
        scope.complete();
      }
    });
    assertFalse(f.capture.seal().verified());
    var next = new Fixture(); next.take(1); next.insert(1, 0);
    assertTrue(next.capture.seal().verified());
    assertEquals(1, next.capture.seal().takes().getFirst().usableCount());
  }

  @Test void revocationSealAndChangedMenuDiscardAllLiveCursorReferences() {
    var revoked = new Fixture(); revoked.take(1); revoked.live.set(false); revoked.insert(1, 0);
    assertFalse(revoked.capture.seal().verified());
    var sealed = new Fixture(); sealed.take(1);
    var facts = sealed.capture.seal(); sealed.insert(1, 0);
    assertSame(facts, sealed.capture.seal());
    assertTrue(facts.takes().isEmpty());
    var menu = new Fixture(); menu.take(1); menu.menu = new Object(); menu.insert(1, 0);
    assertTrue(menu.capture.seal().takes().isEmpty());
  }

  @Test void destinationWithoutMatchingCursorReductionCannotCreditInventoryDelta() {
    var f = new Fixture(); f.take(1); f.shrinkCursor = false; f.insert(1, 0);
    assertFalse(f.capture.seal().verified());
    assertTrue(f.capture.seal().takes().isEmpty());
  }

  @Test void equalComponentCursorReplacementCannotInheritUncreditedProvenance() {
    var f = new Fixture(); f.take(4); f.insert(1, 0);
    f.cursor = new ItemStack(Items.BREAD, 3);
    f.insert(3, 0);
    var craft = f.capture.seal();
    assertTrue(craft.verified());
    assertEquals(1, craft.takes().getFirst().usableCount());
  }

  @Test void swallowedClickExceptionPermanentlyInvalidatesEvenIfHandlerLaterReturnsNormally() {
    var f = new Fixture();
    try (var scope = f.enter()) {
      try {
        f.click(scope, () -> {
          f.rawTake(1);
          throw new IllegalArgumentException("controlled failure caught by caller");
        });
      } catch (IllegalArgumentException expected) { /* Outer vanilla/mod caller returned normally. */ }
      scope.complete();
    }
    f.insert(1, 0);
    assertFalse(f.capture.seal().verified());
    assertTrue(f.capture.seal().takes().isEmpty());
  }

  @Test void sealingInsideUnfinishedHandlerCannotCertifyPartialStagedFacts() {
    var f = new Fixture();
    try (var scope = f.enter()) {
      f.click(scope, () -> {
        f.rawTake(1);
        assertFalse(f.capture.seal().verified());
      });
      scope.complete();
    }
    assertTrue(f.capture.seal().takes().isEmpty());
  }

  @Test void closedScopeCannotThrowOrCaptureLateCallbacksOrCorruptNextScope() {
    var f = new Fixture();
    var scope = f.enter();
    f.click(scope, () -> {}); scope.complete(); scope.close();
    int[] calls = {0};
    assertDoesNotThrow(() -> scope.clicked(f.menu, f.player, () -> calls[0]++));
    assertDoesNotThrow(scope::complete);
    assertDoesNotThrow(scope::close);
    assertEquals(1, calls[0]);
    var next = new Fixture(); next.take(1); next.insert(1, 0);
    assertEquals(1, next.capture.seal().takes().getFirst().usableCount());
  }

  @Test void nestedHandlerInvalidatesBothAndRestoresThreadContextForFreshOperations() {
    var outer = new Fixture(); var inner = new Fixture();
    try (var scope = outer.enter()) {
      outer.click(scope, () -> { outer.rawTake(1); inner.take(1); });
      scope.complete();
    }
    assertFalse(outer.capture.seal().verified());
    assertFalse(inner.capture.seal().verified());
    var next = new Fixture(); next.take(1); next.insert(1, 0);
    assertTrue(next.capture.seal().verified());
  }

  @Test void equalReplacementBeforeTakeHandlerReturnCannotBecomeNewOrigin() {
    var f = new Fixture();
    try (var scope = f.enter()) {
      f.click(scope, () -> { f.rawTake(4); f.cursor = new ItemStack(Items.BREAD, 4); });
      scope.complete();
    }
    f.insert(4, 0);
    assertTrue(f.capture.seal().takes().isEmpty());
  }

  @Test void equalReplacementAfterStagedInsertionCannotRebindRemainingCursorOrigin() {
    var f = new Fixture(); f.take(4);
    try (var scope = f.enter()) {
      f.click(scope, () -> {
        f.cursor = CraftTransferCapture.insert(f.menu, f.destinationSlot, f.inventory, 0, f.cursor, () -> f.destination, () -> {
          f.destination = new ItemStack(Items.BREAD, 1); f.cursor.shrink(1); return f.cursor;
        });
        f.cursor = new ItemStack(Items.BREAD, 3);
      });
      scope.complete();
    }
    f.insert(3, 0);
    assertEquals(1, f.capture.seal().takes().stream().mapToLong(ResourceEvidenceProtocol.Take::usableCount).sum());
  }

  @Test void caughtFailureAfterStagedTransferDoesNotCommitThatTransfer() {
    var f = new Fixture(); f.take(1);
    try (var scope = f.enter()) {
      try {
        f.click(scope, () -> {
          f.cursor = CraftTransferCapture.insert(f.menu, f.destinationSlot, f.inventory, 0, f.cursor, () -> f.destination, () -> {
            f.destination = new ItemStack(Items.BREAD, 1); f.cursor.shrink(1); return f.cursor;
          });
          throw new IllegalStateException("controlled post-insertion failure");
        });
      } catch (IllegalStateException expected) { /* The failed click cannot be certified. */ }
      scope.complete();
    }
    assertFalse(f.capture.seal().verified());
    assertTrue(f.capture.seal().takes().isEmpty());
  }

  @Test void onlyNewMenuOpenedWithinLiveOperationCanBeOwned() {
    var f = new Fixture(); Object menu = new Object();
    assertFalse(f.capture.ownsCraftingMenu(menu));
    f.capture.openedCraftingMenu(menu, menu);
    assertFalse(f.capture.ownsCraftingMenu(menu));
    f.capture.openedCraftingMenu(f.menu, menu);
    assertTrue(f.capture.ownsCraftingMenu(menu));
    f.capture.seal();
    assertFalse(f.capture.ownsCraftingMenu(menu));
  }

  @Test void actualClickRouterRequiresCurrentScopeAndUnknownHandlerShadowsOldContext() {
    var f = new Fixture(); int[] calls = {0};
    CraftTransferCapture.actualMenuClick(f.menu, f.player, () -> calls[0]++);
    try (var scope = f.capture.enter(f, true)) {
      CraftTransferCapture.actualMenuClick(f.menu, f.player, () -> CraftTransferCapture.menuInvocation(f.menu, f.player, () -> f.rawTake(1)));
      scope.complete();
    }
    f.insert(1, 0);
    assertEquals(1, f.capture.seal().takes().size());
    assertEquals(1, f.capture.seal().takes().getFirst().usableCount());
    assertEquals(1, calls[0]);
    var outer = new Fixture();
    try (var scope = outer.enter()) {
      outer.click(scope, () -> {
        try (var unknown = CraftTransferCapture.suppress()) { outer.rawTake(1); unknown.complete(); }
      });
      scope.complete();
    }
    assertFalse(outer.capture.seal().verified());
    assertTrue(outer.capture.seal().takes().isEmpty());
  }

  @Test void nestedSameMenuClickedCannotBorrowOuterPacketOrigin() {
    var f = new Fixture();
    try (var scope = f.enter()) {
      f.click(scope, () -> {
        // A synchronous mod callback invokes the real menu again, bypassing packet actualMenuClick.
        CraftTransferCapture.menuInvocation(f.menu, f.player, () -> f.rawTake(1));
      });
      scope.complete();
    }
    f.insert(1, 0);
    assertFalse(f.capture.seal().verified());
    assertTrue(f.capture.seal().takes().isEmpty());
  }

  private static final class Fixture implements CraftTransferCapture.Access {
    final Object player = new Object(), connection = new Object(), inventory = new Object(), result = new Object(), destinationSlot = new Object();
    Object currentPlayer = player, currentConnection = connection, menu = new Object(), removalSlot = result, slotInventory = inventory;
    final AtomicBoolean live = new AtomicBoolean(true);
    final CraftTransferCapture capture = new CraftTransferCapture(player, connection, live::get);
    final List<ItemStack> grid = new ArrayList<>(List.of(new ItemStack(Items.WHEAT, 3), ItemStack.EMPTY, ItemStack.EMPTY, ItemStack.EMPTY));
    ItemStack cursor = ItemStack.EMPTY, destination = ItemStack.EMPTY;
    boolean supported = true, pickup = true, consume = true, shrinkCursor = true;
    long handler;
    public Object player() { return currentPlayer; }
    public Object connection() { return currentConnection; }
    public Object menu() { return menu; }
    public Object inventory() { return inventory; }
    public Object resultSlot() { return result; }
    public boolean supportedMenu() { return supported; }
    public ItemStack cursor() { return cursor; }
    public List<ItemStack> grid() { return grid; }
    CraftTransferCapture.HandlerScope enter() { return capture.enter(this, Long.toString(++handler), pickup); }
    void click(CraftTransferCapture.HandlerScope scope, Runnable original) {
      scope.clicked(menu, player, () -> CraftTransferCapture.menuInvocation(menu, player, original));
    }
    void rawTake(int count) {
      var removed = CraftTransferCapture.removeToEmptyCursor(menu, removalSlot, player, () -> {
        var stack = new ItemStack(Items.BREAD, count);
        CraftTransferCapture.resultRemoved(removalSlot, stack);
        return Optional.of(stack);
      });
      cursor = removed.orElseThrow();
      if (consume) grid.getFirst().shrink(1);
      CraftTransferCapture.resultTaken(removalSlot, player);
    }
    void take(int count) {
      try (var scope = enter()) { click(scope, () -> rawTake(count)); scope.complete(); }
    }
    void noOp() {
      try (var scope = enter()) { click(scope, () -> {}); scope.complete(); }
    }
    void insert(int amount, int index) {
      try (var scope = enter()) {
        click(scope, () -> {
          // Mirror vanilla safeInsert's input alias mutation; post-call copy is too late for before.
          cursor = CraftTransferCapture.insert(menu, destinationSlot, slotInventory, index, cursor, () -> destination, () -> {
            if (amount > 0) {
              if (destination.isEmpty()) destination = new ItemStack(Items.BREAD, amount); else destination.grow(amount);
              if (shrinkCursor) cursor.shrink(amount);
            }
            return cursor;
          });
        });
        scope.complete();
      }
    }
  }
}
