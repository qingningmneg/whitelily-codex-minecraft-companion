package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import com.mojang.blaze3d.pipeline.BlendFunction;
import com.mojang.blaze3d.platform.DepthTestFunction;
import com.mojang.blaze3d.vertex.DefaultVertexFormat;
import com.mojang.blaze3d.vertex.VertexConsumer;
import com.mojang.blaze3d.vertex.VertexFormat;
import io.github.whitelily.bridge.BreakPreviewRenderer.Target;
import net.minecraft.client.renderer.RenderPipelines;
import net.minecraft.client.renderer.texture.OverlayTexture;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;
import org.joml.Matrix4f;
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

  private static final List<Target> WALL = java.util.stream.IntStream.range(0, 30)
      .mapToObj(i -> new Target(i, 63, 1, "minecraft:iron_ore")).toList();

  @Test
  void sameOrderedRefreshDoesNotRestartTheCascadeButReselectionDoes() {
    BreakPreviewRenderer.show(host, DIM, WALL, 1_000);
    var initial = BreakPreviewRenderer.pending();
    BreakPreviewRenderer.show(host, DIM, new ArrayList<>(WALL), 5_000);
    var renewed = BreakPreviewRenderer.pending();
    assertEquals(initial.startedNanos(), renewed.startedNanos());
    assertTrue(renewed.deadlineNanos() > initial.deadlineNanos());
    BreakPreviewRenderer.show(host, DIM, WALL.reversed(), 5_000);
    var reordered = BreakPreviewRenderer.pending();
    assertTrue(reordered.startedNanos() > renewed.startedNanos());
    BreakPreviewRenderer.clear(host);
    BreakPreviewRenderer.show(host, DIM, WALL.reversed(), 5_000);
    assertTrue(BreakPreviewRenderer.pending().startedNanos() > reordered.startedNanos());
  }

  @Test
  void sliderCoversTheWholeRevealFromFirstStartToLastFinishAtEveryBatchSize() {
    for (int units : List.of(3, 24, 50)) {
      for (int count : List.of(1, 3, 30)) {
        var targets = WALL.subList(0, count);
        BreakPreviewRenderer.show(host, DIM, targets, 5_000, units);
        var frame = BreakPreviewRenderer.pending();
        long start = frame.startedNanos();
        long duration = units * 100_000_000L;
        assertEquals(0, frame.reveal(0, start));
        assertTrue(frame.reveal(0, start + duration / 100) > 0);
        assertTrue(frame.reveal(count - 1, start + duration * 99 / 100) < 1);
        assertEquals(1, frame.reveal(count - 1, start + duration));
        if (count == 1) {
          assertEquals(.5, frame.reveal(0, start + duration / 2), .0001);
        } else {
          assertEquals(1, frame.reveal(0, start + duration / 2));
          assertEquals(0, frame.reveal(count - 1, start + duration / 2));
          if (count == 3) assertEquals(.5, frame.reveal(1, start + duration / 2), .0001);
        }
        BreakPreviewRenderer.show(host, DIM, targets, 5_000, units);
        assertEquals(start, BreakPreviewRenderer.pending().startedNanos());
        BreakPreviewRenderer.clear(host);
      }
    }
  }

  @Test
  void completedRevealHasTheSameBreathingAndReflectionAtAllSliderValues() {
    long elapsed = 6_000_000_000L;
    BreakPreviewRenderer.show(host, DIM, WALL, 10_000, 3);
    var fast = BreakPreviewRenderer.pending();
    BreakPreviewRenderer.clear(host);
    BreakPreviewRenderer.show(host, DIM, WALL, 10_000, 50);
    var slow = BreakPreviewRenderer.pending();
    assertNotEquals(draw(fast, 29, fast.startedNanos() + 600_000_000L, .5).colors,
        draw(slow, 29, slow.startedNanos() + 600_000_000L, .5).colors);
    assertEquals(draw(fast, 29, fast.startedNanos() + elapsed, .5).colors,
        draw(slow, 29, slow.startedNanos() + elapsed, .5).colors);
  }

  @Test
  void usesAnIrisMappedTranslucentLayerThatCannotRevealHiddenBlocks() {
    var layer = BreakPreviewRenderer.previewLayer();
    var pipeline = layer.getRenderPipeline();
    assertSame(RenderPipelines.ENTITY_TRANSLUCENT_EMISSIVE, pipeline);
    assertEquals(DepthTestFunction.LEQUAL_DEPTH_TEST, pipeline.getDepthTestFunction());
    assertFalse(pipeline.isWriteDepth());
    assertFalse(pipeline.isCull());
    assertEquals(BlendFunction.TRANSLUCENT, pipeline.getBlendFunction().orElseThrow());
    assertSame(DefaultVertexFormat.NEW_ENTITY, layer.format());
    assertEquals(VertexFormat.Mode.QUADS, layer.mode());
  }

  // Capture the real colored quads without a client, GPU or live world.
  private static final class Face implements VertexConsumer {
    final List<Integer> colors = new ArrayList<>();
    final List<Float> planes = new ArrayList<>();
    final List<Double> edge = new ArrayList<>();
    private final Vec3 camera;
    Face(Vec3 camera) { this.camera = camera; }
    @Override public VertexConsumer addVertex(float x, float y, float z) {
      double u = camera.x + x, v = camera.y + y;
      edge.add(Math.min(Math.min(u, v), Math.min(1 - u, 1 - v)));
      planes.add(z);
      return this;
    }
    @Override public VertexConsumer setColor(int r, int g, int b, int a) {
      colors.add(a << 24 | r << 16 | g << 8 | b);
      return this;
    }
    int uvs, overlays, lights, normals;
    @Override public VertexConsumer setNormal(float x,float y,float z) {
      assertEquals(1f, x * x + y * y + z * z);
      normals++;
      return this;
    }
    @Override public VertexConsumer setUv(float u,float v) {
      assertEquals(.5f, u);
      assertEquals(.5f, v);
      uvs++;
      return this;
    }
    @Override public VertexConsumer setUv1(int u,int v) {
      assertEquals(OverlayTexture.NO_OVERLAY, u | v << 16);
      overlays++;
      return this;
    }
    @Override public VertexConsumer setUv2(int u,int v) {
      assertEquals(240, u);
      assertEquals(240, v);
      lights++;
      return this;
    }
    double meanEdgeAlpha() {
      return java.util.stream.IntStream.range(0, colors.size())
          .filter(i -> edge.get(i) < .05).map(i -> colors.get(i) >>> 24).average().orElseThrow();
    }
  }

  private static Face draw(BreakPreviewRenderer.Frame frame, int index, long now, double x) {
    var camera = new Vec3(x, .5, -.95);
    var mesh = new Face(camera);
    BreakPreviewRenderer.paint(mesh, new Matrix4f(), new AABB(0, 0, 0, 1, 1, 1), camera,
        frame, index, now, 8);
    int vertices = mesh.planes.size();
    assertEquals(vertices, mesh.uvs);
    assertEquals(vertices, mesh.overlays);
    assertEquals(vertices, mesh.lights);
    assertEquals(vertices, mesh.normals);
    return mesh;
  }

  @Test
  void entireSelectionIsVisibleFromTheStartAndBrightensInOrder() {
    BreakPreviewRenderer.show(host, DIM, WALL, 5_000);
    var f = BreakPreviewRenderer.pending();
    long start = f.startedNanos();
    for (int i = 0; i < 30; i++) {
      var initial = draw(f, i, start, .5);
      assertTrue(initial.meanEdgeAlpha() >= 40, "unmarked target " + i);
      assertTrue(draw(f, i, start + 2_500_000_000L, .5).meanEdgeAlpha()
          > initial.meanEdgeAlpha() + 32, "target never lit " + i);
    }
    long early = start + 500_000_000L, mid = start + 1_500_000_000L;
    assertTrue(draw(f, 0, early, .5).meanEdgeAlpha() > draw(f, 14, early, .5).meanEdgeAlpha() + 32);
    assertTrue(draw(f, 14, mid, .5).meanEdgeAlpha() > draw(f, 29, mid, .5).meanEdgeAlpha() + 32);
  }

  @Test
  void brightLightStaysOnEdgesWhileCrystalFacetsFollowTheCamera() {
    BreakPreviewRenderer.show(host, DIM, WALL, 5_000);
    var f = BreakPreviewRenderer.pending();
    long now = f.startedNanos() + 3_000_000_000L;
    var left = draw(f, 5, now, .08);
    var right = draw(f, 5, now, .92);
    assertNotEquals(left.colors, right.colors);
    assertTrue(left.colors.size() <= 256, "exceeded the old 8 by 8 quad mesh");
    assertEquals(0, left.colors.size() % 4);
    assertEquals(left.planes.size(), left.colors.size());
    assertTrue(left.colors.stream().anyMatch(c -> (c >>> 24) > 165));
    int interior = 0, reflections = 0;
    for (int i = 0; i < left.colors.size(); i++) {
      assertEquals(.948, left.planes.get(i), .0001);
      assertTrue(left.edge.get(i) >= -.0001, "geometry outside selected block");
      if (left.edge.get(i) >= .08) {
        interior++;
        assertTrue((left.colors.get(i) >>> 24) <= 80, "original ore texture obscured");
        if (!left.colors.get(i).equals(right.colors.get(i))) reflections++;
      }
    }
    assertTrue(interior > 0 && reflections > 0);
  }

  @Test
  void slowBreathIsSmoothAndDoesNotPulseAtTheNetworkRefreshRate() {
    BreakPreviewRenderer.show(host, DIM, WALL, 5_000);
    var frame = BreakPreviewRenderer.pending();
    double min = 255, max = 0, previous = -1;
    var cycle = new double[72];
    for (int step = 0; step < 144; step++) {
      long time = frame.startedNanos() + 4_000_000_000L + step * 50_000_000L;
      double alpha = draw(frame, 0, time, .5).meanEdgeAlpha();
      if (step < 72) cycle[step] = alpha;
      else assertEquals(cycle[step - 72], alpha, 1.0);
      if (step > 0) assertTrue(Math.abs(previous - alpha) < 6);
      min = Math.min(min, alpha);
      max = Math.max(max, alpha);
      previous = alpha;
    }
    assertTrue(max - min > 20);
  }

  @Test
  void legacySwitchAndNonOreTargetsKeepTheOriginalLacquer() {
    String key = "whitelily.oreGlint";
    String old = System.getProperty(key);
    try {
      System.setProperty(key, "true");
      long now = System.nanoTime() + 3_000_000_000L;
      BreakPreviewRenderer.show(host, DIM, List.of(BASE), 5_000);
      var legacy = draw(BreakPreviewRenderer.pending(), 0, now, .5).colors;
      for (var block : List.of("minecraft:oak_leaves", "minecraft:stone", "other:iron_ore")) {
        BreakPreviewRenderer.show(host, DIM, List.of(new Target(1, 2, 3, block)), 5_000);
        assertEquals(legacy, draw(BreakPreviewRenderer.pending(), 0, now, .5).colors);
      }
      for (var block : List.of("minecraft:iron_ore", "minecraft:deepslate_gold_ore",
          "minecraft:nether_quartz_ore", "minecraft:ancient_debris")) {
        BreakPreviewRenderer.show(host, DIM, List.of(new Target(1, 2, 3, block)), 5_000);
        assertNotEquals(legacy, draw(BreakPreviewRenderer.pending(), 0, now, .5).colors);
      }
      System.setProperty(key, "false");
      BreakPreviewRenderer.show(host, DIM, WALL, 5_000);
      assertEquals(legacy, draw(BreakPreviewRenderer.pending(), 0, now, .5).colors);
    } finally {
      if (old == null) System.clearProperty(key);
      else System.setProperty(key, old);
    }
  }
}
