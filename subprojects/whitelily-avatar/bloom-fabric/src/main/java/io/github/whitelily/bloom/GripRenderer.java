package io.github.whitelily.bloom;

import com.mojang.blaze3d.vertex.PoseStack;
import io.github.whitelily.avatar.WhiteLilyAvatarClient;
import io.github.whitelily.bloom.GripGeometry.Body;
import io.github.whitelily.bloom.GripGeometry.Hand;
import net.minecraft.client.Minecraft;
import net.minecraft.client.model.HumanoidModel.ArmPose;
import net.minecraft.client.model.PlayerModel;
import net.minecraft.client.model.geom.builders.CubeDeformation;
import net.minecraft.client.player.AbstractClientPlayer;
import net.minecraft.client.renderer.MultiBufferSource;
import net.minecraft.client.renderer.RenderType;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;
import net.minecraft.client.renderer.texture.OverlayTexture;
import net.minecraft.client.resources.PlayerSkin;
import net.minecraft.core.component.DataComponents;
import net.minecraft.util.Mth;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.HumanoidArm;
import net.minecraft.world.entity.player.PlayerModelPart;
import net.minecraft.world.phys.Vec3;

/** Keep the pose in the render state. The same player model is reused for unrelated entities. */
public final class GripRenderer {
  private GripRenderer() {}

  public interface State {
    Frame whitelilyBloom$getGrip();
    void whitelilyBloom$setGrip(Frame pose);
  }

  public record Frame(boolean companion, Body owner, GripGeometry.Pair pair) {
    Hand hand() { return companion ? pair.companion() : pair.owner(); }
  }

  private static boolean walking(AbstractClientPlayer p) {
    return !p.isSpectator() && p.isAlive() && !p.isInvisible() && !p.isPassenger()
        && !p.isFallFlying() && !p.isVisuallySwimming() && !p.isCrouching() && !p.isSleeping()
        && !p.isUsingItem() && !p.isScoping() && !p.swinging && !p.getMainHandItem().has(DataComponents.MAP_ID);
  }

  private static Body body(AbstractClientPlayer p, float tick, boolean bloom) {
    // Match EntityRenderer.extractRenderState, including the first tick after server correction.
    var feet = new Vec3(Mth.lerp(tick, p.xOld, p.getX()), Mth.lerp(tick, p.yOld, p.getY()),
        Mth.lerp(tick, p.zOld, p.getZ()));
    return new Body(feet, Mth.rotLerp(tick, p.yBodyRotO, p.yBodyRot), p.getScale(),
        p.getSkin().model() == PlayerSkin.Model.SLIM, bloom);
  }

  static Frame capture(AbstractClientPlayer player, float tick) {
    var grip = JourneyLink.current();
    if (grip == null) return null;
    var client = Minecraft.getInstance();
    var owner = client.player;
    if (owner == null || client.level == null || client.getCameraEntity() != owner
        || !(client.level.getEntity(grip.companionId()) instanceof AbstractClientPlayer guide)
        || guide == owner || player != owner && player != guide || !walking(owner) || !walking(guide))
      return null;
    var a = body(owner, tick, false);
    var b = body(guide, tick, "builtin:whitelily".equals(WhiteLilyAvatarClient.skinCatalog().activeModelId()));
    if (a.feet().distanceToSqr(b.feet()) > 4) return null;
    float swing = .19f + .1f * Mth.sin(guide.walkAnimation.position(tick) * .6662f)
        * guide.walkAnimation.speed(tick);
    return new Frame(player == guide, a, GripGeometry.solve(a, b, grip.ownerLeft(), swing));
  }

  public static void prepare(AbstractClientPlayer player, PlayerRenderState state, float tick) {
    if (!(state instanceof State target)) return;
    var frame = capture(player, tick);
    target.whitelilyBloom$setGrip(frame);
    if (frame == null) return;
    // Stow only the held-side item for this draw. Inventory, selected slot and actions are untouched.
    if (frame.hand().left()) {
      state.leftHandItem.clear();
      state.leftArmPose = ArmPose.EMPTY;
    } else {
      state.rightHandItem.clear();
      state.rightArmPose = ArmPose.EMPTY;
    }
  }

  public static void animate(PlayerModel model, PlayerRenderState state) {
    if (state instanceof State s && s.whitelilyBloom$getGrip() != null) {
      s.whitelilyBloom$getGrip().hand().apply(model);
    }
  }

  public static boolean replacesArm(AbstractClientPlayer player, float tick, InteractionHand hand) {
    var frame = capture(player, tick);
    if (frame == null || frame.companion()) return false;
    HumanoidArm arm = hand == InteractionHand.MAIN_HAND ? player.getMainArm() : player.getMainArm().getOpposite();
    return frame.hand().left() == (arm == HumanoidArm.LEFT);
  }

  // Independent arm meshes prevent the local first-person pass from changing the companion's model.
  private static class Arms {
    static final PlayerModel SLIM = create(true), WIDE = create(false);
    static PlayerModel create(boolean slim) {
      var root = PlayerModel.createMesh(CubeDeformation.NONE, slim).getRoot().bake(64, 64);
      return new PlayerModel(root, slim);
    }
  }

  /** Draw the local arm alongside the companion in the world. Camera motion, shaders, depth
   * and field of view then apply to both hands together, including when looking down. */
  public static void firstPerson(PlayerRenderState state, PoseStack stack, MultiBufferSource buffers, int light) {
    if (!(state instanceof State s)) return;
    var frame = s.whitelilyBloom$getGrip();
    if (frame == null || !frame.companion()) return;
    var client = Minecraft.getInstance();
    var owner = client.player;
    if (owner == null || !client.options.getCameraType().isFirstPerson()) return;
    var body = frame.owner();
    var model = body.slim() ? Arms.SLIM : Arms.WIDE;
    var hand = frame.pair().owner();
    var sleeve = hand.left() ? model.leftSleeve : model.rightSleeve;
    sleeve.visible = owner.isModelPartShown(hand.left() ? PlayerModelPart.LEFT_SLEEVE : PlayerModelPart.RIGHT_SLEEVE);
    var arm = hand.left() ? model.leftArm : model.rightArm;
    arm.resetPose();
    arm.setPos(0, 0, 0);
    stack.pushPose();
    try {
      var camera = client.gameRenderer.getMainCamera();
      if (!body.firstPerson(stack, hand, new Vec3(state.x, state.y, state.z),
          camera.getPosition(), camera.rotation())) return;
      arm.render(stack, buffers.getBuffer(RenderType.entityCutoutNoCull(owner.getSkin().texture())),
          light, OverlayTexture.NO_OVERLAY);
    } finally {
      stack.popPose();
    }
  }
}
