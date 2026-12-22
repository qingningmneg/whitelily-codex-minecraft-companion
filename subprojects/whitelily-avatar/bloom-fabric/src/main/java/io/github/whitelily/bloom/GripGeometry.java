package io.github.whitelily.bloom;

import com.mojang.blaze3d.vertex.PoseStack;
import net.minecraft.client.model.PlayerModel;
import net.minecraft.client.model.geom.ModelPart;
import net.minecraft.world.phys.Vec3;
import org.joml.Quaternionf;
import org.joml.Quaternionfc;
import org.joml.Vector3f;

/** Both render passes solve the same two-arm pose from interpolated feet and body yaw, never head yaw. */
final class GripGeometry {
  private static final float PLAYER_SCALE = .9375f;
  private static final float ORIGIN = 1.501f;
  private static final boolean[] SIDES = {false, true};

  record Pair(Hand owner, Hand companion) {}

  record Hand(boolean left, float pitch, float yaw, float roll, float length) {
    ModelPart apply(PlayerModel model) {
      var arm = left ? model.leftArm : model.rightArm;
      arm.resetPose();
      arm.setRotation(pitch, yaw, roll);
      arm.yScale = length;
      return arm;
    }
  }

  record Body(Vec3 feet, float yaw, float scale, boolean slim, boolean bloom) {
    Vec3 leftAxis() {
      double a = Math.toRadians(yaw);
      return new Vec3(Math.cos(a), 0, Math.sin(a));
    }

    Vec3 shoulder(boolean left) {
      double unit = scale * PLAYER_SCALE / 16;
      return feet.add(leftAxis().scale((left ? 5 : -5) * unit))
          .add(0, (16 * ORIGIN - (bloom ? 2.5 : 2)) * unit, 0);
    }

    private Vector3f palm(boolean left) {
      return new Vector3f((left ? 1 : -1) * (bloom ? .4f : slim ? .5f : 1),
          bloom ? 9.55f : 9, bloom ? -.62f : 0);
    }

    // In first person, looking down at the real shoulder would show a detached square cap.
    // Keep the same world-space palm, but bring the arm in from below the camera's near edge.
    boolean firstPerson(PoseStack stack, Hand hand, Vec3 origin, Vec3 eye, Quaternionfc camera) {
      var local = palm(hand.left);
      local.y *= hand.length;
      var tip = new Vector3f(local).rotate(new Quaternionf().rotationZYX(hand.roll, hand.yaw, hand.pitch))
          .mul(scale * PLAYER_SCALE / 16);
      Vec3 axis = leftAxis();
      Vec3 target = shoulder(hand.left).add(axis.x * tip.x + axis.z * tip.z,
          -tip.y, axis.z * tip.x - axis.x * tip.z);
      var view = target.subtract(eye).toVector3f().rotate(new Quaternionf(camera).conjugate());
      if (view.z >= -.08f) return false;
      var anchor = new Vector3f((hand.left ? -.3f : .3f) * scale, -.48f * scale, -.16f * scale);
      var direction = view.sub(anchor);
      if (direction.lengthSquared() < .01f) return false;
      Vec3 offset = target.subtract(origin);
      stack.translate(offset.x, offset.y, offset.z);
      stack.mulPose(camera);
      stack.mulPose(new Quaternionf().rotationTo(new Vector3f(0, 1, 0), direction));
      float width = .74f * scale * PLAYER_SCALE;
      stack.scale(width, direction.length() * 16 / 11, width);
      stack.translate(-local.x / 16, -9f / 16, 0);
      return true;
    }

    Hand reach(boolean left, Vec3 target) {
      Vec3 delta = target.subtract(shoulder(left));
      Vec3 axis = leftAxis();
      // Vanilla hands are off-centre. Bloom has a narrower palm slightly ahead of the cuff.
      var palm = palm(left);
      double units = delta.length() * 16 / (scale * PLAYER_SCALE);
      float stretch = (float) Math.clamp(Math.sqrt(Math.max(0, units * units
          - palm.x * palm.x - palm.z * palm.z)) / palm.y, .9, 1.12);
      palm.y *= stretch;
      var dir = new Vector3f((float) delta.dot(axis), (float) -delta.y,
          (float) (axis.z * delta.x - axis.x * delta.z));
      var angles = new Quaternionf().rotationTo(palm, dir)
          .getEulerAnglesZYX(new Vector3f());
      return new Hand(left, angles.x, angles.y, angles.z, stretch);
    }
  }

  static Pair solve(Body owner, Body companion, boolean preferLeft, float swing) {
    // The closest pair is usually the inner hands. On a one-block path use the same side,
    // with a small tie-break to avoid switching over the centreline at every step.
    boolean ownLeft = preferLeft, otherLeft = preferLeft;
    double best = Double.POSITIVE_INFINITY;
    for (boolean a : SIDES) {
      for (boolean b : SIDES) {
        double score = owner.shoulder(a).distanceToSqr(companion.shoulder(b))
            + (a == preferLeft ? 0 : .06) + (b == preferLeft ? 0 : .06);
        if (score < best) {
          best = score;
          ownLeft = a;
          otherLeft = b;
        }
      }
    }
    Vec3 a = owner.shoulder(ownLeft), b = companion.shoulder(otherLeft);
    Vec3 span = b.subtract(a);
    double gap = span.length();
    Vec3 along = gap < .001 ? owner.leftAxis() : span.scale(1 / gap);
    Vec3 left = companion.leftAxis();
    Vec3 down = new Vec3(-left.z * swing, -1, left.x * swing);
    Vec3 bend = down.subtract(along.scale(down.dot(along)));
    if (bend.lengthSqr() < .001) bend = left;
    // Solve the intersection circle of two equal arm reaches. The palms touch at their
    // edges. On a large step let the arms reach out naturally instead of stretching to fit.
    double scale = (owner.scale + companion.scale) * .5;
    double radius = .544 * scale, inset = .062 * scale;
    double half = gap * .5 - inset;
    double drop = Math.sqrt(Math.max(0, radius * radius - half * half));
    Vec3 center = a.lerp(b, .5).add(bend.normalize().scale(drop));
    return new Pair(owner.reach(ownLeft, center.subtract(along.scale(inset))),
        companion.reach(otherLeft, center.add(along.scale(inset))));
  }
}
