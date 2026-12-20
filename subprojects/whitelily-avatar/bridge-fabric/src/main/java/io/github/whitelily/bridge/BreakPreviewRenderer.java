package io.github.whitelily.bridge;

import com.mojang.blaze3d.vertex.VertexConsumer;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientWorldEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayConnectionEvents;
import net.fabricmc.fabric.api.client.rendering.v1.WorldRenderContext;
import net.fabricmc.fabric.api.client.rendering.v1.WorldRenderEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.RenderType;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;
import org.joml.Matrix4f;

/** Host-only violet lacquer for the exact blocks covered by a pending confirmation. */
public final class BreakPreviewRenderer {
  public record Target(int x, int y, int z, String blockId) {}

  record Frame(Object server, String dimension, List<Target> targets, long deadlineNanos) {
    boolean matches(Object currentServer, String currentDimension, long now) {
      return server == currentServer && dimension.equals(currentDimension) && now - deadlineNanos < 0;
    }
  }

  private static final AtomicReference<Frame> CURRENT = new AtomicReference<>();
  private static final int MAX_TARGETS = 64;
  private static final double OFFSET = 0.002;
  private static final long START = System.nanoTime();

  private BreakPreviewRenderer() {}

  static void register() {
    ClientWorldEvents.AFTER_CLIENT_WORLD_CHANGE.register((client, world) -> CURRENT.set(null));
    ClientPlayConnectionEvents.DISCONNECT.register((handler, client) -> CURRENT.set(null));
    ClientTickEvents.END_CLIENT_TICK.register(BreakPreviewRenderer::current);
    WorldRenderEvents.AFTER_ENTITIES.register(BreakPreviewRenderer::render);
  }

  // The integrated server publishes a new immutable snapshot in its own thread.
  // No game objects, chunk queries or rendering code cross that thread boundary.
  public static void show(Object server, String dimension, List<Target> targets, int ttlMillis) {
    if (server == null) return;
    if (!validId(dimension) || targets == null || targets.isEmpty()
        || targets.size() > MAX_TARGETS || ttlMillis <= 0 || ttlMillis > 65_000) {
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
    CURRENT.set(new Frame(server, dimension, List.copyOf(targets), System.nanoTime() + ttlMillis * 1_000_000L));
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

  private static void render(WorldRenderContext context) {
    var client = Minecraft.getInstance();
    var frame = current(client);
    if (frame == null || context.world() != client.level
        || context.consumers() == null || context.matrixStack() == null) return;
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
    double seconds = (System.nanoTime() - START) / 1_000_000_000.0;
    Matrix4f pose = context.matrixStack().last().pose();
    // Position/color quads use vanilla depth testing with no depth writes or GL state overrides.
    var buffer = context.consumers().getBuffer(RenderType.debugStructureQuads());
    int steps = frame.targets().size() <= 8 ? 16 : 8;
    for (Target target : frame.targets()) {
      var pos = new BlockPos(target.x(), target.y(), target.z());
      var shape = level.getBlockState(pos).getShape(level, pos);
      if (shape.isEmpty()) continue;
      var boxes = shape.toAabbs();
      int resolution = boxes.size() == 1 ? steps : 4;
      for (var box : boxes) coat(buffer, pose, box.move(pos), eye, seconds, resolution);
    }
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
    out.addVertex(pose, (float) (x - eye.x), (float) (y - eye.y), (float) (z - eye.z)).setColor(color);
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
