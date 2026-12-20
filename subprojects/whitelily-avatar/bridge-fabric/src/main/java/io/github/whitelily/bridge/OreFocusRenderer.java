package io.github.whitelily.bridge;

import com.mojang.blaze3d.ProjectionType;
import com.mojang.blaze3d.systems.RenderSystem;
import com.mojang.blaze3d.vertex.BufferBuilder;
import com.mojang.blaze3d.vertex.ByteBufferBuilder;
import com.mojang.blaze3d.vertex.PoseStack;
import com.mojang.blaze3d.vertex.VertexConsumer;
import io.github.whitelily.bridge.OreFocusClient.Camera;
import io.github.whitelily.bridge.OreReview.Frame;
import java.util.Locale;
import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.Font;
import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.renderer.FogParameters;
import net.minecraft.client.renderer.LightTexture;
import net.minecraft.client.renderer.RenderType;
import net.minecraft.client.renderer.block.model.BakedQuad;
import net.minecraft.client.renderer.texture.OverlayTexture;
import net.minecraft.client.renderer.texture.TextureAtlas;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.network.chat.Component;
import net.minecraft.util.RandomSource;
import net.minecraft.world.phys.AABB;
import org.joml.Matrix4f;

/**
 * Draw after world post-processing, using the exact camera that rendered the level.
 * Never touch chunks, switch shader packs, relocate the camera or hide blocks in the world.
 */
final class OreFocusRenderer {
  private static final String[] ARROW = {"→", "↘", "↓", "↙", "←", "↖", "↑", "↗"};
  private static final int VIOLET = 0xffcfaaff;
  private static final int PEARL = 0xfff5efff;
  private static ByteBufferBuilder scratch;

  private OreFocusRenderer() {}

  static void close() {
    if (scratch != null) scratch.close();
    scratch = null;
  }

  static void render(Minecraft client, GuiGraphics gui, Camera view, int index,
      boolean isolate, boolean ready) {
    Frame frame = view.review();
    int w = gui.guiWidth(), h = gui.guiHeight();
    long now = System.nanoTime();
    // The HUD may already contain batched geometry from another mod. Drain it before
    // changing projection. The normal screen (including the chat editor) draws later.
    gui.flush();
    if (isolate) {
      clearDepth(client);
      gui.fillGradient(0, 0, w, h / 2, 0xff070a18, 0xff18152d);
      gui.fillGradient(0, h / 2, w, h, 0xff18152d, 0xff090916);
      gui.flush();
      drawOres(client, view, index, now);
      markers(client.font, gui, view, index);
    }
    panel(client, gui, frame, index, isolate, ready, now);
    gui.flush();
  }

  private static void clearDepth(Minecraft client) {
    RenderSystem.getDevice().createCommandEncoder().clearDepthTexture(
        client.getMainRenderTarget().getDepthTexture(), 1);
  }

  private static void drawOres(Minecraft client, Camera camera, int selected, long now) {
    var stack = RenderSystem.getModelViewStack();
    var oldProjection = new Matrix4f(RenderSystem.getProjectionMatrix());
    var oldType = RenderSystem.getProjectionType();
    var fog = RenderSystem.getShaderFog();
    if (scratch == null) scratch = new ByteBufferBuilder(128 * 1024);
    stack.pushMatrix();
    try {
      stack.identity();
      RenderSystem.setProjectionMatrix(camera.projection(), ProjectionType.PERSPECTIVE);
      RenderSystem.setShaderFog(FogParameters.NO_FOG);
      clearDepth(client);
      if (selected > 0 && camera.review().targets().size() > 1) {
        // Keep the rest dim and at true depth. Only the selected voxel can be
        // brought forward, and only among the verified members of this batch.
        drawMaterial(client, camera, selected, true);
        clearDepth(client);
      }
      drawMaterial(client, camera, selected, false);
      drawCrystal(camera, selected, now);
    } finally {
      stack.popMatrix();
      RenderSystem.setProjectionMatrix(oldProjection, oldType);
      RenderSystem.setShaderFog(fog);
      scratch.clear();
      clearDepth(client);
    }
  }

  private static BufferBuilder start(RenderType type) {
    return new BufferBuilder(scratch, type.mode(), type.format());
  }

  private static void drawMaterial(Minecraft client, Camera view, int selected, boolean dim) {
    var type = RenderType.guiTextured(TextureAtlas.LOCATION_BLOCKS);
    var out = start(type);
    var pose = new PoseStack();
    pose.mulPose(view.rotation());
    var targets = view.review().targets();
    var eye = view.eye();
    for (int i = 0; i < targets.size(); i++) {
      if (selected != 0 && (selected == i + 1) == dim) continue;
      var t = targets.get(i);
      var pos = new BlockPos(t.x(), t.y(), t.z());
      var state = client.level.getBlockState(pos);
      var model = client.getBlockRenderer().getBlockModel(state);
      pose.pushPose();
      pose.translate(pos.getX() - eye.x, pos.getY() - eye.y, pos.getZ() - eye.z);
      int quads = 0;
      for (var part : model.collectParts(RandomSource.create(state.getSeed(pos)))) {
        for (Direction face : Direction.values()) {
          for (var quad : part.getQuads(face)) {
            material(out, pose.last(), quad, dim);
            quads++;
          }
        }
        for (var quad : part.getQuads(null)) {
          material(out, pose.last(), quad, dim);
          quads++;
        }
      }
      pose.popPose();
      if (quads == 0) throw new IllegalStateException("Missing ore model");
    }
    type.draw(out.buildOrThrow());
  }

  static void material(VertexConsumer out, PoseStack.Pose pose, BakedQuad quad, boolean dim) {
    float light = switch (quad.direction()) {
      case UP -> 1f;
      case DOWN -> .53f;
      case EAST, WEST -> .70f;
      case NORTH, SOUTH -> .87f;
    };
    if (dim) light *= .26f;
    out.putBulkData(pose, quad, light, light, light, 1, LightTexture.FULL_BRIGHT, OverlayTexture.NO_OVERLAY);
  }

  private static void drawCrystal(Camera view, int selected, long now) {
    var frame = view.review();
    var preview = new BreakPreviewRenderer.Frame(frame.server(), frame.dimension(), frame.targets(),
        frame.startedNanos(), frame.deadlineNanos(), true, frame.oreRevealTenths());
    var layer = RenderType.gui();
    var out = start(layer);
    var crystal = new OreFocusCrystalBuffer(out, layer.getRenderPipeline().isCull());
    for (int i = 0; i < frame.targets().size(); i++) {
      if (selected != 0 && selected != i + 1) continue;
      var t = frame.targets().get(i);
      var box = new AABB(t.x(), t.y(), t.z(), t.x() + 1, t.y() + 1, t.z() + 1);
      BreakPreviewRenderer.paint(crystal, view.rotation(), box, view.eye(), preview, i, now, 8);
    }
    var mesh = out.build();
    if (mesh != null) layer.draw(mesh);
  }

  private static void markers(Font font, GuiGraphics gui, Camera view, int selected) {
    var layout = new OreFocusLayout(gui.guiWidth(), gui.guiHeight());
    var camera = new Matrix4f(view.projection()).mul(view.rotation());
    var targets = view.review().targets();
    boolean allBehind = true;
    for (int i = 0; i < targets.size(); i++) {
      if (selected != 0 && selected != i + 1) continue;
      var t = targets.get(i);
      var eye = view.eye();
      double dx = t.x() + .5 - eye.x, dy = t.y() + .5 - eye.y, dz = t.z() + .5 - eye.z;
      var anchor = layout.project(camera, dx, dy, dz);
      if (!anchor.behind()) allBehind = false;
      String label = "#" + (i + 1);
      if (selected != 0 || targets.size() == 1)
        label += String.format(Locale.ROOT, "  %.1f m", anchor.distance());
      if (anchor.outside()) {
        if (anchor.behind()) label += " " + text("behind");
        label = ARROW[anchor.bearing()] + " " + label;
      }
      int half = (font.width(label) + 1) / 2 + 3;
      int preferred = selected != 0 || targets.size() <= 4
          ? layout.labelAbove(camera, dx, dy, dz, anchor) : anchor.y();
      var badge = layout.place(anchor, half, preferred);
      if (badge == null) continue;
      int x = badge.x(), y = badge.y();
      if (y < anchor.y()) {
        int stop = Math.min(anchor.y(), preferred + 14);
        gui.fill(x, y, x + 1, stop, 0xabbd99ff);
        gui.fill(x - 1, stop - 1, x + 2, stop + 1, VIOLET);
      } else if (y > anchor.y()) {
        gui.fill(x, anchor.y(), x + 1, y, 0xabbd99ff);
      }
      gui.fill(x - half, y - 6, x + half, y + 6, 0xe0292044);
      gui.fill(x - half, y - 6, x + half, y - 5, selected == 0 ? 0xffa882ee : VIOLET);
      gui.drawString(font, label, x - font.width(label) / 2, y - 4, PEARL, false);
    }
    if (allBehind) footer(gui, font, text("turn"), gui.guiHeight() / 2 - 4, VIOLET);
  }

  private static String text(String key, Object... args) {
    return Component.translatable("whitelily.review." + key, args).getString();
  }

  private static void panel(Minecraft client, GuiGraphics gui, Frame frame, int index,
      boolean isolate, boolean ready, long now) {
    int w = gui.guiWidth(), h = gui.guiHeight();
    Font font = client.font;
    int seconds = OreFocusLayout.seconds(frame.deadlineNanos(), now);
    String state = !ready ? text("checking") : frame.frozen() ? text("paused") : text("running");
    int accent = !ready ? VIOLET : frame.frozen() ? 0xff8cf3d8 : 0xffffc170;
    var t = frame.targets().get(Math.max(0, index - 1));
    var pos = new BlockPos(t.x(), t.y(), t.z());
    String ore = client.level.getBlockState(pos).getBlock().getName().getString();
    if (frame.targets().stream().anyMatch(other -> !other.blockId().equals(t.blockId())))
      ore = text("mixed");
    String title = text("title", ore, frame.targets().size());
    String right = state + "   " + seconds + " s";
    int width = Math.min(w - 12, Math.max(202, font.width(title) + font.width(right) + 32));
    int x = (w - width) / 2;
    gui.fill(x, 6, x + width, 25, 0xe2100e21);
    gui.fill(x, 6, x + 2, 25, VIOLET);
    gui.fill(x, 24, x + width, 25, 0xff39334c);
    double fraction = Math.clamp((frame.deadlineNanos() - now) / 45_000_000_000.0, 0, 1);
    gui.fill(x, 24, x + (int) Math.ceil(width * fraction), 25, seconds <= 5 ? 0xffff998f : accent);
    String truncated = font.plainSubstrByWidth(title, Math.max(0, width - font.width(right) - 21));
    gui.drawString(font, truncated, x + 8, 11, PEARL, false);
    gui.drawString(font, right, x + width - 7 - font.width(right), 11, accent, false);
    if (client.screen != null) return;
    String compare = "";
    if (frame.focus()) {
      String prompt = frame.frozen() ? (isolate ? "compare" : "releaseFocus")
          : (isolate ? "releaseTerrain" : "focus");
      compare = text(prompt, OreFocusClient.COMPARE.getTranslatedKeyMessage());
    }
    if (isolate && frame.targets().size() > 1)
      compare += "    " + text("cycle", key(OreFocusClient.PREVIOUS, "←"), key(OreFocusClient.NEXT, "→"));
    String choice = ready ? text("choice", client.options.keyChat.getTranslatedKeyMessage()) : text("cancel");
    String controls = compare.isEmpty() ? choice : compare + "    " + choice;
    if (font.width(controls) > w - 26) {
      footer(gui, font, compare, h - 30, VIOLET);
      footer(gui, font, choice, h - 17, PEARL);
    } else {
      footer(gui, font, controls, h - 20, PEARL);
    }
  }

  private static String key(KeyMapping binding, String fallback) {
    return binding.isDefault() ? fallback : binding.getTranslatedKeyMessage().getString();
  }

  private static void footer(GuiGraphics gui, Font font, String text, int y, int color) {
    int width = font.width(text);
    int x = (gui.guiWidth() - width) / 2;
    gui.fill(x - 6, y - 3, x + width + 6, y + 10, 0xd0100e21);
    gui.drawString(font, text, x, y, color, false);
  }
}
