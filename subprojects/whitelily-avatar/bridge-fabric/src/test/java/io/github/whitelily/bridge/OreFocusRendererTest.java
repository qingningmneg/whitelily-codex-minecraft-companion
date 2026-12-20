package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import com.mojang.blaze3d.platform.DepthTestFunction;
import com.mojang.blaze3d.vertex.BufferBuilder;
import com.mojang.blaze3d.vertex.ByteBufferBuilder;
import com.mojang.blaze3d.vertex.DefaultVertexFormat;
import com.mojang.blaze3d.vertex.PoseStack;
import java.nio.ByteOrder;
import java.util.List;
import net.minecraft.client.renderer.RenderType;
import net.minecraft.client.renderer.block.model.BakedQuad;
import net.minecraft.client.renderer.texture.TextureAtlas;
import net.minecraft.core.Direction;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;
import org.joml.Matrix4f;
import org.junit.jupiter.api.Test;

final class OreFocusRendererTest {
  @Test
  void projectsAtTheRealCameraFieldOfViewAndKeepsBothAxes() {
    for (int width : new int[]{320, 640, 1920}) {
      int height = width * 9 / 16;
      var layout = new OreFocusLayout(width, height);
      var projection = new Matrix4f().perspective((float) Math.toRadians(90),
          (float) width / height, .05f, 64);
      var center = layout.project(projection, 0, 0, -3);
      assertEquals(width / 2, center.x());
      assertEquals(height / 2, center.y());
      assertEquals(3, center.distance());
      assertFalse(center.outside());
      var side = layout.project(projection, 1, 1, -4);
      assertEquals(width / 2.0 + height / 8.0, side.x(), .51);
      assertEquals(height / 2.0 - height / 8.0, side.y(), .51);
      assertEquals(Math.sqrt(18), side.distance(), 1e-7);
      var narrow = new Matrix4f().perspective((float) Math.toRadians(60),
          (float) width / height, .05f, 64);
      assertTrue(layout.project(narrow, 1, 0, -4).x() > side.x());
      var rotated = layout.project(projection.rotateY((float) Math.PI / 2), 3, 0, 0);
      assertEquals(center.x(), rotated.x());
      assertEquals(center.y(), rotated.y());
      assertFalse(rotated.behind());
    }
  }

  @Test
  void arrowsStayInBoundsWhenTargetsAreOffscreenOrBehindTheCamera() {
    var layout = new OreFocusLayout(320, 180);
    var projection = new Matrix4f().perspective((float) Math.toRadians(75), 16f / 9, .05f, 64);
    for (int z : new int[]{0, -1, 1}) {
      for (int x : new int[]{-9, 9}) {
        var point = layout.project(projection, x, 0, z);
        assertTrue(point.outside());
        assertEquals(x > 0 ? 0 : 4, point.bearing());
        assertEquals(x > 0 ? 300 : 20, point.x());
      }
      if (z <= 0) {
        assertEquals(6, layout.project(projection, 0, 9, z).bearing());
        assertEquals(2, layout.project(projection, 0, -9, z).bearing());
      }
    }
    var behind = layout.project(projection, 0, 0, 5);
    assertTrue(behind.outside());
    assertTrue(behind.behind());
    assertEquals(300, behind.x());
    assertEquals(0, layout.project(projection, 0, -4, 5).bearing());
    assertEquals(4, layout.project(projection, -1, 4, 5).bearing());
  }

  @Test
  void overlappingBadgesHaveSeparateRowsAndEveryIndexIsReachableInBothDirections() {
    var layout = new OreFocusLayout(320, 180);
    var center = new OreFocusLayout.Anchor(160, 90, 1, 0, false, false);
    var first = layout.place(center, 12, center.y());
    var second = layout.place(center, 12, center.y());
    assertTrue(Math.abs(first.y() - second.y()) > 12);
    for (int size : new int[]{1, 2, 25, 30}) {
      for (int i = 0; i <= size; i++) {
        assertEquals((i + 1) % (size + 1), OreFocusLayout.cycle(i, 1, size));
        assertEquals(i == 0 ? size : i - 1, OreFocusLayout.cycle(i, -1, size));
      }
    }
  }

  @Test
  void labelsFloatAboveTheProjectedMeshAndReturnToCenterWhenThereIsNoRoom() {
    var layout = new OreFocusLayout(640, 360);
    var projection = new Matrix4f().perspective((float) Math.toRadians(90), 16f / 9, .05f, 64);
    var near = layout.project(projection, 0, 0, -3);
    int placed = layout.labelAbove(projection, 0, 0, -3, near);
    assertEquals(131, placed, 1);
    assertTrue(placed < layout.labelAbove(projection, 0, 0, -5,
        layout.project(projection, 0, 0, -5)));
    var high = layout.project(projection, 0, 2, -3);
    assertEquals(high.y(), layout.labelAbove(projection, 0, 2, -3, high));
  }

  @Test
  void onlyAPausedWorldCanRemainIsolatedAfterKeyRelease() {
    assertTrue(OreFocusLayout.isolate(true, true, false));
    assertFalse(OreFocusLayout.isolate(true, true, true));
    assertFalse(OreFocusLayout.isolate(true, false, false));
    assertTrue(OreFocusLayout.isolate(true, false, true));
    for (boolean frozen : new boolean[]{false, true}) {
      for (boolean held : new boolean[]{false, true}) {
        assertFalse(OreFocusLayout.isolate(false, frozen, held));
      }
    }
    long start = Long.MAX_VALUE - 1;
    long deadline = start + 45_000_000_000L;
    assertEquals(45, OreFocusLayout.seconds(deadline, start));
    assertEquals(44, OreFocusLayout.seconds(deadline, start + 1_000_000_000L));
    assertEquals(1, OreFocusLayout.seconds(deadline, deadline - 1));
    assertEquals(0, OreFocusLayout.seconds(deadline, deadline));
    assertEquals(0, OreFocusLayout.seconds(deadline, deadline + 10_000_000_000L));
  }

  @Test
  void focusCrystalsUseTheHudPipelineOnAllSixFacesAndKeepThemReadable() {
    var layer = RenderType.gui();
    assertSame(DefaultVertexFormat.POSITION_COLOR, layer.format());
    assertEquals(DepthTestFunction.LEQUAL_DEPTH_TEST, layer.getRenderPipeline().getDepthTestFunction());
    var target = new BreakPreviewRenderer.Target(0, 0, 0, "minecraft:iron_ore");
    var frame = new BreakPreviewRenderer.Frame(new Object(), "minecraft:overworld",
        List.of(target), 0, 45_000_000_000L, true, 24);
    for (var dir : Direction.values()) {
      var eye = new Vec3(.5 + dir.getStepX() * 2, .5 + dir.getStepY() * 2, .5 + dir.getStepZ() * 2);
      try (var bytes = new ByteBufferBuilder(32768)) {
        var output = new BufferBuilder(bytes, layer.mode(), layer.format());
        boolean culled = layer.getRenderPipeline().isCull();
        var crystal = new OreFocusCrystalBuffer(output, culled);
        BreakPreviewRenderer.paint(crystal, new Matrix4f(), new AABB(0, 0, 0, 1, 1, 1),
            eye, frame, 0, 3_000_000_000L, 8);
        try (var mesh = output.buildOrThrow()) {
          var data = mesh.vertexBuffer().order(ByteOrder.nativeOrder());
          int stride = layer.format().getVertexSize();
          assertEquals(56 * 4 * stride * (culled ? 2 : 1), data.remaining());
          assertTrue(Byte.toUnsignedInt(data.get(15)) >= 170);
          assertTrue(Byte.toUnsignedInt(data.get(data.limit() - 1)) < 125);
          if (culled) {
            for (int i = 0; i < 4; i++) {
              int reverse = 4 + ((4 - i) % 4);
              assertEquals(data.slice(i * stride, stride), data.slice(reverse * stride, stride));
            }
          }
        }
      }
    }
  }

  @Test
  void realVanillaBatchPreservesAtlasCoordinatesDepthAndSelectedBrightness() {
    var layer = RenderType.guiTextured(TextureAtlas.LOCATION_BLOCKS);
    assertSame(DefaultVertexFormat.POSITION_TEX_COLOR, layer.format());
    assertEquals(DepthTestFunction.LEQUAL_DEPTH_TEST, layer.getRenderPipeline().getDepthTestFunction());
    assertTrue(layer.getRenderPipeline().isWriteDepth());
    var pose = new PoseStack();
    pose.translate(1, 2, -3);
    int[] data = new int[32];
    for (int i = 0; i < 4; i++) {
      data[i * 8] = Float.floatToIntBits(i < 2 ? 0 : 1);
      data[i * 8 + 1] = Float.floatToIntBits(i == 0 || i == 3 ? 1 : 0);
      data[i * 8 + 3] = -1;
      data[i * 8 + 4] = Float.floatToIntBits(i < 2 ? .125f : .25f);
      data[i * 8 + 5] = Float.floatToIntBits(i == 0 || i == 3 ? .5f : .625f);
    }
    var model = new BakedQuad(data, -1, Direction.UP, null, true, 0);
    try (var bytes = new ByteBufferBuilder(8192)) {
      var output = new BufferBuilder(bytes, layer.mode(), layer.format());
      OreFocusRenderer.material(output, pose.last(), model, false);
      OreFocusRenderer.material(output, pose.last(), model, true);
      try (var mesh = output.buildOrThrow()) {
        var vertices = mesh.vertexBuffer().order(ByteOrder.nativeOrder());
        int stride = layer.format().getVertexSize();
        assertEquals(8 * stride, vertices.remaining());
        for (int i = 0; i < 8; i++) {
          int offset = i * stride;
          assertEquals(1 + Float.intBitsToFloat(data[(i % 4) * 8]), vertices.getFloat(offset));
          assertEquals(-3, vertices.getFloat(offset + 8));
          assertEquals(Float.intBitsToFloat(data[(i % 4) * 8 + 4]), vertices.getFloat(offset + 12));
          assertEquals(Float.intBitsToFloat(data[(i % 4) * 8 + 5]), vertices.getFloat(offset + 16));
          assertEquals(i < 4 ? 255 : 66, Byte.toUnsignedInt(vertices.get(offset + 20)), 1);
        }
      }
    }
  }
}
