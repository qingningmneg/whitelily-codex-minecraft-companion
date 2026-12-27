package io.github.whitelily.bridge;

import java.util.List;
import java.util.ArrayList;
import java.util.Optional;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;
import net.minecraft.world.item.ItemStack;
import net.minecraft.core.registries.BuiltInRegistries;

/** Operation-local capture. Only the actual ordered packet/mixin routes may supply events. */
public final class CraftTransferCapture {
  private static final ThreadLocal<HandlerScope> CURRENT = new ThreadLocal<>();
  interface Access {
    Object player();
    Object connection();
    Object menu();
    Object inventory();
    Object resultSlot();
    boolean supportedMenu();
    ItemStack cursor();
    List<ItemStack> grid();
  }
  private final CraftTransferLedger ledger = new CraftTransferLedger();
  private Object player, connection, ownedCraftingMenu;
  private BooleanSupplier live;
  private Origin origin;
  private String nextTake = "0", nextTransfer = "0", nextHandler = "0";
  private boolean invalid;
  private ResourceEvidenceProtocol.Craft sealed;

  CraftTransferCapture(Object player, Object connection, BooleanSupplier live) {
    this.player = player;
    this.connection = connection;
    this.live = live;
  }
  HandlerScope enter(Access access, String handlerId, boolean pickup) {
    return new HandlerScope(this, access, handlerId, pickup);
  }
  HandlerScope enter(Access access, boolean pickup) {
    try { nextHandler = ResourceEvidenceProtocol.nextCounter(nextHandler); }
    catch (RuntimeException ignored) { invalidate(); }
    return enter(access, nextHandler, pickup);
  }
  boolean ownsCraftingMenu(Object menu) { return isLive() && menu != null && ownedCraftingMenu == menu; }
  void openedCraftingMenu(Object before, Object after) {
    if (isLive() && before != after && after != null) ownedCraftingMenu = after;
  }
  public static void actualMenuClick(Object menu, Object player, Runnable original) {
    HandlerScope scope = CURRENT.get();
    if (scope == null) original.run(); else scope.clicked(menu, player, original);
  }
  public static HandlerScope suppress() { return new CraftTransferCapture(null, null, () -> false).enter(null, "1", false); }
  public static void menuInvocation(Object menu, Object player, Runnable original) {
    HandlerScope scope = CURRENT.get();
    if (scope == null || !scope.inClick || !scope.admitted || scope.closed) { original.run(); return; }
    if (menu != scope.menu || player != scope.player || scope.inMenu || ++scope.menuCalls != 1) {
      scope.fail(); original.run(); return;
    }
    scope.inMenu = true;
    try { original.run(); }
    catch (RuntimeException | Error failure) { scope.fail(); throw failure; }
    finally { scope.inMenu = false; }
  }
  ResourceEvidenceProtocol.Craft seal() {
    if (sealed == null) {
      HandlerScope current = CURRENT.get();
      if (current != null && current.capture == this && !current.closed) invalidate();
      if (!isLive()) invalidate();
      discardOrigin();
      sealed = ledger.seal();
      release();
    }
    return sealed;
  }
  void invalidate() {
    if (sealed != null) return;
    invalid = true;
    ledger.invalidate();
    discardOrigin();
    release();
  }
  private void release() { player = connection = ownedCraftingMenu = null; live = null; }
  private boolean isLive() {
    if (invalid || sealed != null || live == null) return false;
    try { return live.getAsBoolean(); } catch (RuntimeException ignored) { return false; }
  }
  private void discardOrigin() {
    if (origin != null) {
      ledger.discardRemainder(origin.takeId());
      origin = null;
    }
  }
  private record Origin(String takeId, Object menu, ItemStack cursorIdentity, ItemStack cursor) {}
  private record Insertion(Object slot, Supplier<ItemStack> destination, ItemStack afterDestination, ItemStack returnedIdentity, ItemStack afterCursor, int count, boolean usable) {}
  private static ItemStack copy(ItemStack stack) {
    if (stack == null || (!stack.isEmpty() && (stack.getCount() < 1 || stack.getCount() > 127)))
      throw new IllegalStateException("RESOURCE_CRAFT_UNKNOWN_STACK");
    return stack.copy();
  }
  private static boolean same(ItemStack first, ItemStack second) { return ItemStack.matches(first, second); }
  private static boolean components(ItemStack first, ItemStack second) { return ItemStack.isSameItemSameComponents(first, second); }
  private static HandlerScope current() {
    HandlerScope scope = CURRENT.get();
    return scope != null && scope.inClick && scope.inMenu && scope.admitted && !scope.closed && scope.capture.isLive() ? scope : null;
  }

  public static Optional<ItemStack> removeToEmptyCursor(Object menu, Object slot, Object player, Supplier<Optional<ItemStack>> original) {
    HandlerScope scope = current();
    if (scope == null || menu != scope.menu || player != scope.player || slot != scope.result) return original.get();
    if (scope.removing || scope.removed != null || !scope.cursorBefore.isEmpty()) {
      scope.fail();
      return original.get();
    }
    scope.removing = true;
    Optional<ItemStack> returned;
    try { returned = original.get(); }
    finally { scope.removing = false; }
    if (returned.isPresent()) {
      if (scope.removed == null || scope.removedIdentity != returned.orElseThrow() || !same(scope.removed, returned.orElseThrow())) scope.fail();
    } else if (scope.removed != null && !scope.removed.isEmpty()) scope.fail();
    return returned;
  }
  public static void resultRemoved(Object slot, ItemStack returned) {
    HandlerScope scope = current();
    if (scope == null) return;
    if (!scope.removing || slot != scope.result || scope.removed != null) { scope.fail(); return; }
    try { scope.removedIdentity = returned; scope.removed = copy(returned); } catch (RuntimeException ignored) { scope.fail(); }
  }
  public static void resultTaken(Object slot, Object player) {
    HandlerScope scope = current();
    if (scope == null) return;
    if (slot != scope.result || player != scope.player || scope.removing || scope.removed == null || scope.taken) { scope.fail(); return; }
    scope.taken = true;
  }
  public static ItemStack insert(Object menu, Object slot, Object inventory, int index, ItemStack input, Supplier<ItemStack> destination, Supplier<ItemStack> original) {
    HandlerScope scope = current();
    if (scope == null || menu != scope.menu || scope.capture.origin == null) return original.get();
    ItemStack beforeCursor, beforeDestination;
    try {
      beforeCursor = copy(input);
      beforeDestination = copy(destination.get());
    } catch (RuntimeException ignored) { scope.fail(); return original.get(); }
    ItemStack returned = original.get();
    try {
      ItemStack afterCursor = copy(returned), afterDestination = copy(destination.get());
      if (scope.insertion != null || input != scope.cursorIdentity || !same(beforeCursor, scope.cursorBefore)) { scope.fail(); return returned; }
      int transferred = beforeCursor.getCount() - afterCursor.getCount();
      boolean cursorValid = afterCursor.isEmpty() || components(beforeCursor, afterCursor);
      boolean destinationValid = transferred == 0 ? same(beforeDestination, afterDestination)
          : !afterDestination.isEmpty() && components(beforeCursor, afterDestination)
              && (beforeDestination.isEmpty() || components(beforeCursor, beforeDestination))
              && afterDestination.getCount() - beforeDestination.getCount() == transferred;
      if (transferred < 0 || !cursorValid || !destinationValid) { scope.fail(); return returned; }
      scope.insertion = new Insertion(slot, destination, afterDestination, returned, afterCursor, transferred,
          inventory == scope.inventory && index >= 0 && index <= 35);
    } catch (RuntimeException ignored) { scope.fail(); }
    return returned;
  }
  public static final class HandlerScope implements AutoCloseable {
    private CraftTransferCapture capture;
    private Access access;
    private HandlerScope previous;
    private Object menu, player, inventory, result;
    private final String handlerId;
    private ItemStack cursorIdentity, cursorBefore, removedIdentity, removed;
    private List<ItemStack> gridBefore;
    private Insertion insertion;
    private boolean admitted, inClick, inMenu, removing, taken, completed, closed;
    private int clicks, menuCalls;
    private HandlerScope(CraftTransferCapture capture, Access access, String handlerId, boolean pickup) {
      this.capture = capture;
      this.access = access;
      this.handlerId = handlerId;
      previous = CURRENT.get();
      if (previous != null) { previous.fail(); capture.invalidate(); }
      CURRENT.set(this);
      if (capture.sealed != null) return;
      try {
        if (!capture.isLive() || access.player() != capture.player || access.connection() != capture.connection
            || !pickup || !access.supportedMenu()) { fail(); return; }
        menu = access.menu(); player = access.player(); inventory = access.inventory(); result = access.resultSlot();
        if (menu == null || inventory == null || result == null) { fail(); return; }
        cursorIdentity = access.cursor();
        cursorBefore = copy(cursorIdentity);
        gridBefore = new ArrayList<>();
        for (ItemStack stack : access.grid()) gridBefore.add(copy(stack));
        if (gridBefore.size() != 4 && gridBefore.size() != 9) { fail(); return; }
        Origin origin = capture.origin;
        if (origin != null && (origin.menu() != menu || origin.cursorIdentity() != cursorIdentity || !same(origin.cursor(), cursorBefore))) capture.discardOrigin();
        admitted = true;
      } catch (RuntimeException ignored) { fail(); }
    }
    private void fail() { admitted = false; capture.invalidate(); }
    public void clicked(Object menu, Object player, Runnable original) {
      if (closed) { original.run(); return; }
      if (!admitted || this.menu != menu || this.player != player || ++clicks != 1 || inClick) {
        if (admitted) fail();
        original.run();
        return;
      }
      inClick = true;
      try { original.run(); }
      catch (RuntimeException | Error failure) { fail(); throw failure; }
      finally { inClick = false; }
    }
    public void complete() {
      if (closed || completed) { if (capture != null) fail(); return; }
      completed = true;
      if (!admitted) return;
      try {
        if (!capture.isLive() || clicks != 1 || menuCalls != 1 || inClick || inMenu || access.menu() != menu || access.player() != player
            || access.connection() != capture.connection) { fail(); return; }
        ItemStack cursorAfter = copy(access.cursor());
        if (removed != null && !removed.isEmpty()) {
          if (!taken || !cursorBefore.isEmpty() || access.cursor() != removedIdentity || !same(cursorAfter, removed) || !consumedInput()) { fail(); return; }
          capture.discardOrigin();
          capture.nextTake = ResourceEvidenceProtocol.nextCounter(capture.nextTake);
          capture.ledger.beginTake(handlerId, capture.nextTake, BuiltInRegistries.ITEM.getKey(removed.getItem()).toString(), removed.getCount());
          capture.origin = new Origin(capture.nextTake, menu, access.cursor(), copy(cursorAfter));
        } else if (insertion != null) {
          if (!same(cursorAfter, insertion.afterCursor()) || !same(copy(insertion.destination().get()), insertion.afterDestination())) { fail(); return; }
          Origin origin = capture.origin;
          if (origin == null) { fail(); return; }
          if (insertion.usable() && insertion.count() > 0) {
            capture.nextTransfer = ResourceEvidenceProtocol.nextCounter(capture.nextTransfer);
            capture.ledger.commitUsableTransfer(origin.takeId(), capture.nextTransfer, insertion.count());
          }
          if (!insertion.usable() || cursorAfter.isEmpty() || access.cursor() != insertion.returnedIdentity()) capture.discardOrigin();
          else capture.origin = new Origin(origin.takeId(), menu, access.cursor(), copy(cursorAfter));
        } else if (capture.origin != null && !same(cursorBefore, cursorAfter)) {
          capture.discardOrigin();
        }
      } catch (RuntimeException ignored) { fail(); }
    }
    private boolean consumedInput() {
      List<ItemStack> after = access.grid();
      if (after.size() != gridBefore.size()) return false;
      for (int i = 0; i < after.size(); i++) {
        ItemStack before = gridBefore.get(i), current = copy(after.get(i));
        if (!before.isEmpty() && (current.isEmpty() || !components(before, current) || current.getCount() < before.getCount())) return true;
      }
      return false;
    }
    public void close() {
      if (closed) return;
      if (!completed) fail();
      closed = true;
      if (CURRENT.get() != this) fail();
      if (previous == null) CURRENT.remove(); else CURRENT.set(previous);
      capture = null; access = null; previous = null; menu = player = inventory = result = null;
      cursorIdentity = cursorBefore = removedIdentity = removed = null; gridBefore = null; insertion = null;
    }
  }
}
