package io.github.whitelily.bloom;

import com.google.gson.Gson;
import com.mojang.blaze3d.vertex.PoseStack;
import com.mojang.blaze3d.vertex.VertexConsumer;
import java.io.Reader;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import net.minecraft.client.model.PlayerModel;
import net.minecraft.client.model.geom.ModelPart;
import net.minecraft.client.model.geom.PartPose;
import net.minecraft.client.model.geom.builders.CubeListBuilder;
import net.minecraft.client.model.geom.builders.MeshDefinition;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;

/** Immutable attachment list, baked once on the render thread. All poses are local to a vanilla joint. */
final class BloomModel {
  private static final int DENSITY = 8;
  private record Geometry(int width, int height, List<Piece> parts) {}
  private record Piece(String bone, String name, float[] pivot, float[] rotation, List<Box> boxes) {}
  private record Box(int[] uv, float[] origin, float[] size) {}
  private enum Joint { HEAD, BODY, LEFT_ARM, RIGHT_ARM, LEFT_LEG, RIGHT_LEG }
  private enum Motion {
    STATIC, HAIR, SLEEVE, SKIRT, DROP, BOW;
    static Motion of(String name) {
      if (name != null) {
        for (Motion m : values()) {
          if (name.startsWith(m.name().toLowerCase(Locale.ROOT) + "_")) return m;
        }
      }
      return STATIC;
    }
  }
  private record Attachment(ModelPart part, Motion motion) {}
  private final Map<Joint, List<Attachment>> joints;
  private final int boxes;
  private final int width;
  private final int height;

  private BloomModel(Map<Joint, List<Attachment>> joints, int boxes, int width, int height) {
    this.joints = joints;
    this.boxes = boxes;
    this.width = width;
    this.height = height;
  }

  int boxes() { return boxes; }
  int width() { return width; }
  int height() { return height; }

  private static void require(boolean ok) {
    if (!ok) throw new IllegalArgumentException("Invalid WhiteLily Bloom geometry");
  }

  private static void vector(float[] v, float limit) {
    require(v != null && v.length == 3);
    for (float x : v) require(Float.isFinite(x) && Math.abs(x) <= limit);
  }

  static BloomModel read(Reader reader) {
    Geometry g = new Gson().fromJson(reader, Geometry.class);
    require(g != null && g.width > 0 && g.width <= 1024 && g.height > 0 && g.height <= 1024);
    require(g.parts != null && g.parts.size() <= 1536);
    var joints = new EnumMap<Joint, List<Attachment>>(Joint.class);
    int boxes = 0;
    for (Piece p : g.parts) {
      require(p != null && p.bone != null && p.boxes != null && !p.boxes.isEmpty());
      var joint = Joint.valueOf(p.bone.toUpperCase(Locale.ROOT));
      vector(p.pivot, 48);
      vector(p.rotation, 7);
      var cubes = CubeListBuilder.create();
      for (Box b : p.boxes) {
        require(++boxes <= 2048 && b != null && b.uv != null && b.uv.length == 2);
        vector(b.origin, 48);
        vector(b.size, 48);
        for (float s : b.size) require(s > 0 && s * DENSITY == Math.round(s * DENSITY));
        int u = b.uv[0], v = b.uv[1];
        float w = b.size[0] * DENSITY, h = b.size[1] * DENSITY, d = b.size[2] * DENSITY;
        require(u >= 0 && v >= 0 && u + 2 * (w + d) <= g.width && v + h + d <= g.height);
        cubes.texOffs(u, v).addBox(b.origin[0] * DENSITY, b.origin[1] * DENSITY,
            b.origin[2] * DENSITY, w, h, d);
      }
      PartPose pose = PartPose.offsetAndRotation(
          p.pivot[0] * DENSITY, p.pivot[1] * DENSITY, p.pivot[2] * DENSITY,
          p.rotation[0], p.rotation[1], p.rotation[2]);
      var part = new MeshDefinition().getRoot().addOrReplaceChild("piece", cubes, pose)
          .bake(g.width, g.height);
      joints.computeIfAbsent(joint, ignored -> new ArrayList<>())
          .add(new Attachment(part, Motion.of(p.name)));
    }
    require(joints.size() == Joint.values().length);
    return new BloomModel(joints, boxes, g.width, g.height);
  }

  void render(PlayerModel player, PlayerRenderState state, PoseStack stack, VertexConsumer out,
      int light, int overlay, int tint) {
    float breeze = (float) Math.sin(state.ageInTicks * .075f);
    float step = Math.min(1f, Math.max(0f, state.walkAnimationSpeed));
    float sway = (float) Math.sin(state.walkAnimationPos * .6662f) * step;
    for (var group : joints.entrySet()) {
      Joint joint = group.getKey();
      ModelPart source = switch (joint) {
        case HEAD -> player.head;
        case BODY -> player.body;
        case LEFT_ARM -> player.leftArm;
        case RIGHT_ARM -> player.rightArm;
        case LEFT_LEG -> player.leftLeg;
        case RIGHT_LEG -> player.rightLeg;
      };
      if (!source.visible || source.skipDraw) continue;
      stack.pushPose();
      try {
        boolean arm = joint == Joint.LEFT_ARM || joint == Joint.RIGHT_ARM;
        boolean leg = joint == Joint.LEFT_LEG || joint == Joint.RIGHT_LEG;
        // The 1.21.5 player arm rests at Y=2. The sleeve's local pivot was designed for Y=2.5.
        if (arm) stack.translate(0, (2.5f - source.getInitialPose().y()) / 16f, 0);
        float originalPitch = source.xRot;
        try {
          if (leg && !state.isPassenger && !state.isVisuallySwimming && !state.isFallFlying) {
            source.xRot *= .35f;
          }
          source.translateAndRotate(stack);
        } finally {
          source.xRot = originalPitch;
        }
        stack.scale(1f / DENSITY, 1f / DENSITY, 1f / DENSITY);
        for (Attachment piece : group.getValue()) {
          ModelPart part = piece.part;
          part.resetPose();
          switch (piece.motion) {
            case HAIR -> part.xRot -= .009f * breeze + .025f * step;
            case SLEEVE -> part.zRot += .009f * breeze;
            case SKIRT -> part.zRot -= .005f * breeze + .024f * sway;
            case DROP -> part.zRot += .018f * breeze + .041f * sway;
            case BOW -> part.xRot -= .012f * breeze + .025f * step;
            default -> {}
          }
          part.render(stack, out, light, overlay, tint);
        }
      } finally {
        stack.popPose();
      }
    }
  }
}
