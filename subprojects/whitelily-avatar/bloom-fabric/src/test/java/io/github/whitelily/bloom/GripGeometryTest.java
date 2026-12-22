package io.github.whitelily.bloom;

import static org.junit.jupiter.api.Assertions.*;

import com.mojang.blaze3d.vertex.PoseStack;
import com.mojang.math.Axis;
import io.github.whitelily.bloom.GripGeometry.Body;
import io.github.whitelily.bloom.GripGeometry.Hand;
import net.minecraft.SharedConstants;
import net.minecraft.client.model.PlayerModel;
import net.minecraft.client.model.geom.builders.CubeDeformation;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.phys.Vec3;
import org.joml.Vector3f;
import org.joml.Quaternionf;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

class GripGeometryTest {
  @BeforeAll static void init() {
    SharedConstants.tryDetectVersion();
    Bootstrap.bootStrap();
  }

  private static Body player(double x, double y, double z, float yaw, boolean slim) {
    return new Body(new Vec3(x, y, z), yaw, 1, slim, false);
  }

  private static Body lily(double x, double y, double z, float yaw) {
    return new Body(new Vec3(x, y, z), yaw, 1, true, true);
  }

  @Test void usesInnerArmsAndKeepsPalmsTouchingOnBothSides() {
    for (boolean slim : new boolean[] {true, false}) {
      for (int side : new int[] {1, -1}) {
        var owner = player(0, 0, 0, 0, slim);
        var lily = lily(side, 0, 0, 0);
        var pair = GripGeometry.solve(owner, lily, side < 0, .1f);
        assertEquals(side > 0, pair.owner().left());
        assertEquals(side < 0, pair.companion().left());
        assertTouching(owner, lily, pair);
      }
    }
  }

  @Test void narrowTrailAndFreeLookKeepGripOutsideTorso() {
    var lily = lily(0, 0, .95, 0);
    for (boolean left : new boolean[] {true, false}) {
      var owner = player(0, 0, 0, 0, false);
      var pair = GripGeometry.solve(owner, lily, left, .05f);
      assertEquals(left, pair.owner().left());
      assertEquals(left, pair.companion().left());
      assertTouching(owner, lily, pair);
      for (int yaw = -180; yaw <= 180; yaw += 10) {
        owner = player(0, 0, 0, yaw, true);
        assertTouching(owner, lily, GripGeometry.solve(owner, lily, left, .16f));
      }
    }
  }

  @Test void stairStepAndLongReachDoNotDistortArms() {
    var owner = player(200000, -22, 532, 90, false);
    var companion = lily(200000, -21, 533, 90);
    assertTouching(owner, companion, GripGeometry.solve(owner, companion, false, .07f));
    for (double gap : new double[] {0, .59, 1.4, 1.84}) {
      var lily = lily(200000 - gap, -22, 532, 90);
      var pair = GripGeometry.solve(owner, lily, true, 0);
      palm(owner, pair.owner());
      palm(lily, pair.companion());
    }
  }

  @Test void vanillaResetsBothArmLengthAndPoseAfterRelease() {
    var owner = player(0, 0, 0, 0, true);
    var guide = lily(0, 0, 1.84, 0);
    var root = PlayerModel.createMesh(CubeDeformation.NONE, true).getRoot().bake(64, 64);
    var model = new PlayerModel(root, true);
    var idle = new PlayerRenderState();
    model.setupAnim(idle);
    var original = model.leftArm.storePose();
    var arm = GripGeometry.solve(owner, guide, true, .2f).owner().apply(model);
    assertTrue(arm.yScale > 1);
    model.setupAnim(idle);
    assertEquals(original, model.leftArm.storePose());
    assertEquals(1, model.leftArm.yScale);
  }

  @Test void firstPersonKeepsTheSamePalmButTheShoulderStaysBelowTheScreen() {
    for (boolean slim : new boolean[] {true, false}) {
      for (int side : new int[] {1, -1}) {
        var owner = player(-12000, 64, 143, 35, slim);
        var companion = lily(-12000 + side, 64, 143, 0);
        Hand hand = GripGeometry.solve(owner, companion, side < 0, .1f).owner();
        Vec3 expected = palm(owner, hand), eye = owner.feet().add(0, 1.62, 0);
        var camera = new Quaternionf().rotationTo(new Vector3f(0, 0, -1), expected.subtract(eye).toVector3f());
        for (float tilt : new float[] {-.4f, 0, .4f}) {
          var orientation = new Quaternionf(camera).rotateX(tilt);
          var stack = new PoseStack();
          assertTrue(owner.firstPerson(stack, hand, companion.feet(), eye, orientation));
          float x = (slim ? .5f : 1) * (hand.left() ? 1 : -1);
          var tip = stack.last().pose().transformPosition(new Vector3f(x, 9, 0).div(16));
          assertEquals(0, companion.feet().add(new Vec3(tip)).distanceTo(expected), .0001);
          var cap = stack.last().pose().transformPosition(new Vector3f(x, -2, 0).div(16));
          var view = companion.feet().add(new Vec3(cap)).subtract(eye).toVector3f()
              .rotate(orientation.conjugate());
          assertTrue(view.y < -Math.abs(view.z));
        }
        var reverse = camera.rotateY((float) Math.PI);
        assertFalse(owner.firstPerson(new PoseStack(), hand, companion.feet(), eye, reverse));
      }
    }
  }

  private static void assertTouching(Body owner, Body lily, GripGeometry.Pair pair) {
    double d = palm(owner, pair.owner()).distanceTo(palm(lily, pair.companion()));
    assertTrue(d > .06 && d < .155, "Palm separation " + d);
  }

  // Use the actual vanilla skeleton, rotations and arm pivot correction applied by BloomModel.
  private static Vec3 palm(Body body, Hand hand) {
    var root = PlayerModel.createMesh(CubeDeformation.NONE, body.slim()).getRoot().bake(64, 64);
    var model = new PlayerModel(root, body.slim());
    var free = hand.left() ? model.rightArm : model.leftArm;
    free.xRot = .55f;
    var arm = hand.apply(model);
    assertEquals(.55f, free.xRot);
    assertTrue(arm.yScale >= .9f && arm.yScale <= 1.12f);
    var stack = new PoseStack();
    stack.mulPose(Axis.YP.rotationDegrees(180 - body.yaw()));
    float scale = body.scale() * .9375f;
    stack.scale(-scale, -scale, scale);
    stack.translate(0, -1.501f, 0);
    if (body.bloom()) stack.translate(0, .5f / 16, 0);
    arm.translateAndRotate(stack);
    int side = hand.left() ? 1 : -1;
    Vector3f center = body.bloom() ? new Vector3f(.4f * side, 9.55f, -.62f)
        : new Vector3f((body.slim() ? .5f : 1f) * side, 9f, 0);
    stack.last().pose().transformPosition(center.div(16));
    assertTrue(center.isFinite());
    return body.feet().add(center.x, center.y, center.z);
  }
}
