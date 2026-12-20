package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.junit.jupiter.api.Test;

class ServerInventorySnapshotTest {
  // Cutting the read to the first10 items, omitting equipment, or assuming absent cells empty breaks these.
  @Test
  void capturesAll41SlotsAndKeepsEquipmentSeparateFromUsableSlots() {
    Access inventory = new Access();
    inventory.slots.set(25, new ResourceEvidenceProtocol.Stack("minecraft:wheat_seeds", 5));
    inventory.slots.set(36, new ResourceEvidenceProtocol.Stack("minecraft:iron_boots", 1));
    inventory.slots.set(40, new ResourceEvidenceProtocol.Stack("minecraft:shield", 1));
    var snapshot = ServerInventorySnapshot.capture(inventory);
    assertEquals(41, snapshot.slots().size());
    assertEquals("minecraft:wheat_seeds", snapshot.slots().get(25).name());
    assertEquals("minecraft:iron_boots", snapshot.slots().get(36).name());
    assertEquals("minecraft:shield", snapshot.slots().get(40).name());
    assertTrue(snapshot.complete());
    inventory.slots.set(25, null);
    assertEquals(5, snapshot.slots().get(25).count());
  }

  @Test
  void cursorGridAndUnsupportedMenuNeverCertifyEmptyUsableInventory() {
    for (String incomplete : List.of("cursor", "grid", "unsupported", "shortGrid")) {
      Access access = new Access();
      if (incomplete.equals("cursor")) access.cursor = new ResourceEvidenceProtocol.Stack("minecraft:bread", 1);
      if (incomplete.equals("grid")) access.grid.set(0, new ResourceEvidenceProtocol.Stack("minecraft:wheat", 1));
      if (incomplete.equals("unsupported")) access.menu = "unsupported";
      if (incomplete.equals("shortGrid")) access.grid.removeLast();
      assertFalse(ServerInventorySnapshot.capture(access).complete(), incomplete);
    }
    Access crafting = new Access();
    crafting.menu = "crafting";
    crafting.grid = new ArrayList<>(Collections.nCopies(9, null));
    assertTrue(ServerInventorySnapshot.capture(crafting).complete());
  }

  @Test
  void unknownSlotsAndReadFailureDoNotBecomeEmptyCompleteInventory() {
    Access truncated = new Access();
    truncated.slots.removeLast();
    assertThrows(IllegalStateException.class, () -> ServerInventorySnapshot.capture(truncated));
    Access broken = new Access();
    broken.broken = true;
    assertThrows(IllegalStateException.class, () -> ServerInventorySnapshot.capture(broken));
  }

  private static class Access implements ServerInventorySnapshot.InventoryAccess {
    List<ResourceEvidenceProtocol.Stack> slots = new ArrayList<>(Collections.nCopies(41, null));
    List<ResourceEvidenceProtocol.Stack> grid = new ArrayList<>(Collections.nCopies(4, null));
    ResourceEvidenceProtocol.Stack cursor;
    String menu = "inventory";
    boolean broken;
    public int slotCount() { return slots.size(); }
    public ResourceEvidenceProtocol.Stack slot(int index) { if (broken) throw new IllegalStateException("unavailable"); return slots.get(index); }
    public String menu() { return menu; }
    public int gridCount() { return grid.size(); }
    public ResourceEvidenceProtocol.Stack grid(int index) { return grid.get(index); }
    public ResourceEvidenceProtocol.Stack cursor() { return cursor; }
  }
}
