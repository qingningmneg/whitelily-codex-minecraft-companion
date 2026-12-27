package io.github.whitelily.bridge;

import com.mojang.blaze3d.vertex.Tesselator;
import com.mojang.blaze3d.vertex.VertexConsumer;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientWorldEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayConnectionEvents;
import net.fabricmc.fabric.api.client.rendering.v1.WorldRenderContext;
import net.fabricmc.fabric.api.client.rendering.v1.WorldRenderEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.LightTexture;
import net.minecraft.client.renderer.RenderType;
import net.minecraft.client.renderer.texture.OverlayTexture;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;
import org.joml.Matrix4f;

/** Host-only ore facets and violet lacquer for the exact blocks covered by a pending confirmation. */
public final class BreakPreviewRenderer {
  public record Target(int x, int y, int z, String blockId) {}

  record Frame(Object server, String dimension, List<Target> targets,
      long startedNanos, long deadlineNanos, boolean crystal, int oreRevealTenths) {
    // Total duration includes the last fade. A single target uses the entire
    // interval. Larger selections preserve the original 0.32 / 2.35 fade ratio.
    double reveal(int index, long now) {
      double progress = (now - startedNanos) / (oreRevealTenths * 100_000_000.0);
      if (progress >= 1) return 1;
      int last = targets.size() - 1;
      double fade = last == 0 ? 1 : 32.0 / 235.0;
      double delay = last == 0 ? 0 : (1 - fade) * index / last;
      double t = Math.clamp((progress - delay) / fade, 0, 1);
      return t * t * (3 - 2 * t);
    }

    boolean matches(Object currentServer, String currentDimension, long now) {
      return server == currentServer && dimension.equals(currentDimension) && now - deadlineNanos < 0;
    }
  }

  private static final AtomicReference<Frame> CURRENT = new AtomicReference<>();
  private static final int MAX_TARGETS = 64;
  private static final double OFFSET = 0.002;
  private static final long START = System.nanoTime();
  private static final ResourceLocation WHITE =
      ResourceLocation.withDefaultNamespace("textures/misc/white.png");

  private BreakPreviewRenderer() {}

  static void register() {
    ClientWorldEvents.AFTER_CLIENT_WORLD_CHANGE.register((client, world) -> CURRENT.set(null));
    ClientPlayConnectionEvents.DISCONNECT.register((handler, client) -> CURRENT.set(null));
    ClientTickEvents.END_CLIENT_TICK.register(BreakPreviewRenderer::current);
    WorldRenderEvents.LAST.register(BreakPreviewRenderer::render);
  }

  // The integrated server publishes a new immutable snapshot in its own thread.
  // No game objects, chunk queries or rendering code cross that thread boundary.
  public static void show(Object server, String dimension, List<Target> targets, int ttlMillis) {
    show(server, dimension, targets, ttlMillis, BreakPreviewPayload.DEFAULT_REVEAL_TENTHS);
  }

  static void show(Object server, String dimension, List<Target> targets, int ttlMillis,
      int oreRevealTenths) {
    if (server == null) return;
    if (!validId(dimension) || targets == null || targets.isEmpty()
        || targets.size() > MAX_TARGETS || ttlMillis <= 0 || ttlMillis > 65_000
        || oreRevealTenths < 3 || oreRevealTenths > 50) {
      clear(server);
      return;
    }
    for (int i = 0; i < targets.size(); i++) {
      var t = targets.get(i);
      if (t == null || !validId(t.blockId()) || t.blockId().equals("minecraft:air")) {
        clear(server);
        return;
      }
      for (int j = 0; j < i; j++) {
        var other = targets.get(j);
        if (t.x() == other.x() && t.y() == other.y() && t.z() == other.z()) {
          clear(server);
          return;
        }
      }
    }
    var snapshot = List.copyOf(targets);
    boolean crystal = Boolean.parseBoolean(System.getProperty("whitelily.oreGlint", "true"))
        && snapshot.stream().allMatch(target -> OreLoot.isOre(target.blockId()));
    long now = System.nanoTime();
    CURRENT.updateAndGet(previous -> {
      boolean renewed = previous != null && previous.matches(server, dimension, now)
          && previous.targets().equals(snapshot);
      return new Frame(server, dimension, snapshot, renewed ? previous.startedNanos() : now,
          now + ttlMillis * 1_000_000L, crystal, oreRevealTenths);
    });
  }

  private static boolean validId(String id) {
    return id != null && id.length() <= 256 && id.indexOf(':') > 0
        && !id.endsWith(":") && ResourceLocation.tryParse(id) != null;
  }

  public static void clear(Object server) {
    CURRENT.updateAndGet(frame -> frame != null && frame.server() == server ? null : frame);
  }

  static Frame pending() {
    return CURRENT.get();
  }

  private static Frame current(Minecraft client) {
    var frame = pending();
    if (frame == null) return null;
    if (client.level == null
        || !frame.matches(client.getSingleplayerServer(), client.level.dimension().location().toString(),
            System.nanoTime())
        || !WhiteLilyBridge.isCurrentPublishedIntegratedServer(frame.server())) {
      CURRENT.compareAndSet(frame, null);
      return null;
    }
    return frame;
  }

  // Iris 1.8.11 maps this to ENTITIES_EYES_TRANS. Its debug structure
  // pipeline is unmapped, and Bliss clips translucent beacon vertices.
  static RenderType previewLayer() {
    return RenderType.entityTranslucentEmissive(WHITE, false);
  }

  private static void render(WorldRenderContext context) {
    var review = OreReview.current();
    try {
      renderPreview(context);
    } catch (RuntimeException error) {
      if (review == null) throw error;
      OreFocusClient.failed(review, error);
    }
  }

  private static void renderPreview(WorldRenderContext context) {
    var client = Minecraft.getInstance();
    var frame = current(client);
    if (frame == null || context.world() != client.level || context.matrixStack() == null) return;
    var level = context.world();
    // Never substitute a replacement block, guess the rest of a tree, or mark a partial list.
    for (Target target : frame.targets()) {
      var pos = new BlockPos(target.x(), target.y(), target.z());
      if (!level.hasChunkAt(pos)) return;
      var state = level.getBlockState(pos);
      if (state.isAir() || !target.blockId().equals(BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString())) {
        CURRENT.compareAndSet(frame, null);
        return;
      }
    }
    var eye = context.camera().getPosition();
    long now = System.nanoTime();
    Matrix4f pose = context.matrixStack().last().pose();
    // LAST runs after the entity batches have closed. Draw just our own mesh
    // immediately, with vanilla depth testing and no depth writes.
    var layer = previewLayer();
    var buffer = Tesselator.getInstance().begin(layer.mode(), layer.format());
    int steps = frame.targets().size() <= 8 ? 16 : 8;
    for (int i = 0; i < frame.targets().size(); i++) {
      var target = frame.targets().get(i);
      var pos = new BlockPos(target.x(), target.y(), target.z());
      var shape = level.getBlockState(pos).getShape(level, pos);
      if (shape.isEmpty()) continue;
      var boxes = shape.toAabbs();
      int resolution = boxes.size() == 1 ? steps : 4;
      for (var box : boxes) paint(buffer, pose, box.move(pos), eye, frame, i, now, resolution);
    }
    var mesh = buffer.build();
    if (mesh != null) layer.draw(mesh);
    OreFocusClient.capture(context, frame);
  }

  // Client visuals never change the selection or grant permission to break a block.
  static void paint(VertexConsumer out, Matrix4f pose, AABB box, Vec3 eye, Frame frame, int index,
      long now, int steps) {
    if (!frame.crystal()) {
      coat(out, pose, box, eye, (now - START) / 1_000_000_000.0, steps);
      return;
    }
    double seconds = Math.max(0, now - frame.startedNanos()) / 1_000_000_000.0;
    // All targets are outlined immediately. Only the initial brightening
    // follows the slider; the reflection and breathing keep a steady clock.
    double breath = .5 + .5 * Math.cos((seconds - .45) * 2 * Math.PI / 3.6);
    double power = frame.reveal(index, now) * (.60 + .40 * breath);
    double wave = seconds / 3.6 - index * .037;
    if (eye.z < box.minZ || eye.z > box.maxZ) {
      double z = eye.z < box.minZ ? box.minZ - OFFSET : box.maxZ + OFFSET;
      crystalFace(out, pose, eye, power, wave, 0, z, box.minX, box.minY);
    }
    if (eye.x < box.minX || eye.x > box.maxX) {
      double x = eye.x < box.minX ? box.minX - OFFSET : box.maxX + OFFSET;
      crystalFace(out, pose, eye, power, wave, 1, x, box.minZ, box.minY);
    }
    if (eye.y < box.minY || eye.y > box.maxY) {
      double y = eye.y < box.minY ? box.minY - OFFSET : box.maxY + OFFSET;
      crystalFace(out, pose, eye, power, wave, 2, y, box.minX, box.minZ);
    }
  }

  // Each vanilla ore is a full cube. Two tapered strips around the perimeter
  // and eight cut facets cost 56 quads per visible face (previously 64 or 256).
  // All pieces meet edge to edge so translucencies do not add up over the ore.
  private static void crystalFace(VertexConsumer out, Matrix4f pose, Vec3 eye, double power,
      double wave, int axis, double plane, double left, double bottom) {
    double du = (axis == 1 ? eye.z : eye.x) - left - .5;
    double dv = (axis == 2 ? eye.z : eye.y) - bottom - .5;
    double depth = (axis == 0 ? eye.z : axis == 1 ? eye.x : eye.y) - plane;
    double inv = 1 / Math.sqrt(du * du + dv * dv + depth * depth);
    // A tilted reflection of a cool light source. Movement of the observer,
    // rather than head rotation alone, changes the apparent cut of the stone.
    double seed = .137 * left + .203 * bottom + .103 * plane;
    double reflection = (.55 * du - .38 * dv) * inv + seed + .055 * wave;
    double centerU = left + .50 + .10 * Math.sin(seed * 6.28);
    double centerV = bottom + .50 + .13 * Math.cos(seed * 6.28);
    for (int edge = 0; edge < 4; edge++) {
      int prev = rim(edge * .25 - wave, power);
      for (int n = 1; n <= 6; n++) {
        double a = (n - 1) / 6.0, b = n / 6.0;
        int next = rim((edge + b) * .25 - wave, power);
        for (int band = 0; band < 2; band++) {
          double outer = band == 0 ? 0 : .034;
          double inner = band == 0 ? .034 : .090;
          int alpha = band == 0 ? 255 : 186;
          int fade = band == 0 ? 186 : 30;
          edgeVertex(out, pose, eye, axis, plane, left, bottom, edge, a, outer, attenuate(prev, alpha));
          edgeVertex(out, pose, eye, axis, plane, left, bottom, edge, b, outer, attenuate(next, alpha));
          edgeVertex(out, pose, eye, axis, plane, left, bottom, edge, b, inner, attenuate(next, fade));
          edgeVertex(out, pose, eye, axis, plane, left, bottom, edge, a, inner, attenuate(prev, fade));
        }
        prev = next;
      }
      for (int cut = 0; cut < 2; cut++) {
        double glint = crest(reflection + (edge * 2 + cut) * .375);
        int alpha = (int) (10 + power * (18 + 49 * glint));
        int color = ((int) (125 + 68 * glint) << 16) | ((int) (69 + 151 * glint) << 8) | 255;
        int outer = (alpha << 24) | color;
        int inner = ((alpha / 2) << 24) | color;
        // A triangle in the quad buffer.
        edgeVertex(out, pose, eye, axis, plane, left, bottom, edge, cut * .5, .090, outer);
        edgeVertex(out, pose, eye, axis, plane, left, bottom, edge, (cut + 1) * .5, .090, outer);
        vertex(out, pose, eye, axis, plane, centerU, centerV, inner);
        vertex(out, pose, eye, axis, plane, centerU, centerV, inner);
      }
    }
  }

  private static int rim(double phase, double power) {
    double streak = crest(phase), sparkle = streak * streak;
    int a = (int) (78 + power * (106 + 62 * streak));
    int r = (int) (153 - 77 * streak + 153 * sparkle);
    int g = (int) (61 + 153 * streak + 33 * sparkle);
    return (a << 24) | (r << 16) | (g << 8) | 255;
  }

  private static int attenuate(int color, int alpha) {
    return (color & 0xffffff) | (((color >>> 24) * alpha / 255) << 24);
  }

  private static void edgeVertex(VertexConsumer out, Matrix4f pose, Vec3 eye,
      int axis, double plane, double left, double bottom, int edge, double t, double inset, int color) {
    double s = inset + t * (1 - 2 * inset);
    double x = edge == 0 ? s : edge == 1 ? 1 - inset : edge == 2 ? 1 - s : inset;
    double y = edge == 0 ? inset : edge == 1 ? s : edge == 2 ? 1 - inset : 1 - s;
    vertex(out, pose, eye, axis, plane, left + x, bottom + y, color);
  }

  private static void coat(VertexConsumer out, Matrix4f pose, AABB box, Vec3 eye, double seconds, int steps) {
    // Use absolute surface coordinates for seamless glints across stacked logs.
    if (eye.z < box.minZ || eye.z > box.maxZ) {
      double z = eye.z < box.minZ ? box.minZ - OFFSET : box.maxZ + OFFSET;
      face(out, pose, eye, seconds, steps, 0, z, box.minX, box.maxX, box.minY, box.maxY);
    }
    if (eye.x < box.minX || eye.x > box.maxX) {
      double x = eye.x < box.minX ? box.minX - OFFSET : box.maxX + OFFSET;
      face(out, pose, eye, seconds, steps, 1, x, box.minZ, box.maxZ, box.minY, box.maxY);
    }
    if (eye.y < box.minY || eye.y > box.maxY) {
      double y = eye.y < box.minY ? box.minY - OFFSET : box.maxY + OFFSET;
      face(out, pose, eye, seconds, steps, 2, y, box.minX, box.maxX, box.minZ, box.maxZ);
    }
  }

  private static void face(VertexConsumer out, Matrix4f pose, Vec3 eye, double seconds, int steps,
      int axis, double plane, double left, double right, double bottom, double top) {
    int width = steps + 1;
    int[] previous = new int[width];
    for (int row = 0; row <= steps; row++) {
      double v = bottom + (top - bottom) * row / steps;
      double prevV = bottom + (top - bottom) * (row - 1) / steps;
      int lowerLeft = 0, upperLeft = 0;
      for (int col = 0; col <= steps; col++) {
        double u = left + (right - left) * col / steps;
        int lowerRight = previous[col];
        int upperRight = tint(u + plane, v, seconds);
        if (row > 0 && col > 0) {
          double prevU = left + (right - left) * (col - 1) / steps;
          vertex(out, pose, eye, axis, plane, prevU, prevV, lowerLeft);
          vertex(out, pose, eye, axis, plane, u, prevV, lowerRight);
          vertex(out, pose, eye, axis, plane, u, v, upperRight);
          vertex(out, pose, eye, axis, plane, prevU, v, upperLeft);
        }
        previous[col] = upperRight;
        lowerLeft = lowerRight;
        upperLeft = upperRight;
      }
    }
  }

  private static void vertex(VertexConsumer out, Matrix4f pose, Vec3 eye,
      int axis, double plane, double u, double v, int color) {
    double x = axis == 1 ? plane : u;
    double y = axis == 2 ? plane : v;
    double z = axis == 0 ? plane : axis == 1 ? u : v;
    // A white texel and uniform upward lighting preserve the per-vertex
    // lacquer colors on all six faces, including without a shader pack.
    out.addVertex(pose, (float) (x - eye.x), (float) (y - eye.y), (float) (z - eye.z))
        .setColor(color).setUv(.5f, .5f).setOverlay(OverlayTexture.NO_OVERLAY)
        .setLight(LightTexture.FULL_BRIGHT).setNormal(0, 1, 0);
  }

  // Two diagonal sweeps at different speeds. A cool violet base keeps the wood grain visible.
  static int tint(double u, double v, double seconds) {
    double ripple = 0.08 * Math.sin(8.7 * u + 5.6 * v + 1.6 * seconds);
    double silk = crest(u * .69 + v * .95 - seconds * .49 + ripple);
    double pearl = crest(u * 1.21 - v * .82 + seconds * .32 - ripple);
    double flash = silk * pearl;
    int a = (int) (88 + 61 * silk + 41 * pearl + 28 * flash);
    int r = (int) (139 + 84 * silk + 31 * pearl);
    int g = (int) (45 + 42 * silk + 61 * pearl + 61 * flash);
    return (a << 24) | (r << 16) | (g << 8) | 255;
  }

  private static double crest(double phase) {
    double wave = .5 + .5 * Math.cos(phase * 2 * Math.PI);
    wave *= wave;
    return wave * wave;
  }
}
