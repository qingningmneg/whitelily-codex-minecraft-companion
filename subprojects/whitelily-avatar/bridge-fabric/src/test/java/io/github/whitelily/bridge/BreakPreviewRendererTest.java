package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import io.github.whitelily.bridge.BreakPreviewRenderer.Target;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

final class BreakPreviewRendererTest {
  private static final String DIM = "minecraft:overworld";
  private static final Target BASE = new Target(1, 62, 3, "minecraft:oak_log");
  private final Object host = new Object();

  @AfterEach
  void reset() {
    BreakPreviewRenderer.clear(host);
  }

  @Test
  void takesAnImmutableSnapshotOfTheEntireSelectionOnly() {
    var trunk = new ArrayList<Target>();
    for (int y = 62; y < 68; y++) trunk.add(new Target(1, y, 3, "minecraft:oak_log"));
    var expected = List.copyOf(trunk);
    BreakPreviewRenderer.show(host, DIM, trunk, 5_000);
    trunk.add(new Target(2, 62, 3, "minecraft:oak_log"));
    var frame = BreakPreviewRenderer.pending();
    assertEquals(expected, frame.targets());
    assertThrows(UnsupportedOperationException.class, () -> frame.targets().clear());
    assertTrue(frame.matches(host, DIM, frame.deadlineNanos() - 1));
    assertFalse(frame.matches(host, DIM, frame.deadlineNanos()));
    assertFalse(frame.matches(new Object(), DIM, frame.deadlineNanos() - 1));
    assertFalse(frame.matches(host, "minecraft:the_nether", frame.deadlineNanos() - 1));
  }

  @Test
  void staleClearDoesNotRemoveAnotherHostsPreview() {
    BreakPreviewRenderer.show(host, DIM, List.of(BASE), 5_000);
    BreakPreviewRenderer.clear(new Object());
    assertNotNull(BreakPreviewRenderer.pending());
    BreakPreviewRenderer.clear(host);
    assertNull(BreakPreviewRenderer.pending());
  }

  @Test
  void malformedReplacementsCannotLeaveAnEarlierSelectionVisible() {
    for (var malformed : List.of(
        List.<Target>of(), List.of(BASE, BASE),
        List.of(new Target(0, 0, 0, "oak_log")),
        List.of(new Target(1, 2, 3, "minecraft:air")),
        List.of(BASE, new Target(1, 62, 3, "minecraft:stone")))) {
      BreakPreviewRenderer.show(host, DIM, List.of(BASE), 5_000);
      BreakPreviewRenderer.show(host, DIM, malformed, 5_000);
      assertNull(BreakPreviewRenderer.pending());
    }
    BreakPreviewRenderer.show(host, DIM, List.of(BASE), 0);
    assertNull(BreakPreviewRenderer.pending());
  }

  @Test
  void lacquerMovesAndLeavesTheOriginalTextureReadable() {
    var shades = new HashSet<Integer>();
    int moved = 0;
    for (int y = 0; y < 16; y++) {
      for (int x = 0; x < 16; x++) {
        int a = BreakPreviewRenderer.tint(x / 16.0, y / 16.0, 0);
        int b = BreakPreviewRenderer.tint(x / 16.0, y / 16.0, .632);
        shades.add(a);
        if (a != b) moved++;
        assertTrue((a >>> 24) >= 40 && (a >>> 24) < 224);
        assertTrue((a & 255) > ((a >>> 8) & 255));
      }
    }
    assertTrue(shades.size() > 40);
    assertTrue(moved > 210);
  }
}
