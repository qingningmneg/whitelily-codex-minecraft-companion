package io.github.whitelily.bloom;

import static org.junit.jupiter.api.Assertions.*;

import com.mojang.blaze3d.vertex.PoseStack;
import com.mojang.blaze3d.vertex.VertexConsumer;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import javax.imageio.ImageIO;
import net.minecraft.SharedConstants;
import net.minecraft.client.model.PlayerModel;
import net.minecraft.client.model.geom.builders.CubeDeformation;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;
import net.minecraft.server.Bootstrap;
import org.junit.jupiter.api.Test;

class BloomGeometryTest {
  private static final String ROOT = "/assets/whitelily_bloom/";
  private static final class MeshProbe implements VertexConsumer {
    int vertices;
    int uvCount;
    float minY = Float.MAX_VALUE, maxY = -Float.MAX_VALUE;
    public VertexConsumer addVertex(float x, float y, float z) {
      assertTrue(Float.isFinite(x) && Float.isFinite(y) && Float.isFinite(z));
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      vertices++;
      return this;
    }
    public VertexConsumer setUv(float u, float v) {
      assertTrue(u >= 0 && u <= 1 && v >= 0 && v <= 1);
      uvCount++;
      return this;
    }
    public VertexConsumer setUv1(int u, int v) { return this; }
    public VertexConsumer setUv2(int u, int v) { return this; }
    public VertexConsumer setNormal(float x, float y, float z) { return this; }
    public VertexConsumer setColor(int r, int g, int b, int a) { return this; }
  }

  @Test void rendersPackagedGeometryAgainstBothVanillaSkeletons() throws Exception {
    BloomModel model;
    try (var json = getClass().getResourceAsStream(ROOT + "bloom.json");
        var png = getClass().getResourceAsStream(ROOT + "bloom.png")) {
      assertNotNull(json);
      assertNotNull(png);
      model = BloomModel.read(new InputStreamReader(json, StandardCharsets.UTF_8));
      var atlas = ImageIO.read(png);
      assertEquals(model.width(), atlas.getWidth());
      assertEquals(model.height(), atlas.getHeight());
      assertTrue(model.boxes() > 100);
    }
    SharedConstants.tryDetectVersion();
    Bootstrap.bootStrap();
    for (boolean slim : new boolean[] {true, false}) {
      var root = PlayerModel.createMesh(CubeDeformation.NONE, slim).getRoot().bake(64, 64);
      var player = new PlayerModel(root, slim);
      var state = new PlayerRenderState();
      state.walkAnimationSpeed = .5f;
      state.walkAnimationPos = 2f;
      player.rightLeg.xRot = .8f;
      var stack = new PoseStack();
      var probe = new MeshProbe();
      model.render(player, state, stack, probe, 0, 0, -1);
      assertTrue(stack.isEmpty());
      assertEquals(.8f, player.rightLeg.xRot);
      assertEquals(24 * model.boxes(), probe.vertices);
      assertEquals(probe.vertices, probe.uvCount);
      assertEquals(2f, probe.maxY - probe.minY, .13f);
    }
  }
}
