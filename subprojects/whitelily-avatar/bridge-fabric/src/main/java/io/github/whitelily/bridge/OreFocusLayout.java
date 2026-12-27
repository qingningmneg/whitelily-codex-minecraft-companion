package io.github.whitelily.bridge;

import java.util.ArrayList;
import java.util.List;
import org.joml.Matrix4f;

/** Work in GUI units after applying Minecraft's actual view and perspective projection. */
final class OreFocusLayout {
  record Anchor(int x, int y, double distance, int bearing, boolean outside, boolean behind) {}
  record Badge(int x, int y, int halfWidth) {}
  private final List<Badge> used = new ArrayList<>();
  private final int width;
  private final int height;

  OreFocusLayout(int width, int height) {
    this.width = width;
    this.height = height;
  }

  Anchor project(Matrix4f camera, double x, double y, double z) {
    var clip = camera.transform((float) x, (float) y, (float) z, 1, new org.joml.Vector4f());
    double dx = clip.x * width, dy = -clip.y * height;
    double side = Math.max(1, width * .5 - 20), top = Math.max(1, height * .5 - 42);
    // Behind the camera the shortest unambiguous instruction is to turn around.
    // A projected Y value here would instead point at the ground or ceiling.
    boolean behind = clip.w < 0;
    if (behind) {
      dx = dx < -.01 ? -1 : 1;
      dy = 0;
    }
    double border = Math.max(Math.abs(dx) / side, Math.abs(dy) / top);
    boolean outside = clip.w <= .001 || border > 2 * clip.w;
    double divisor = outside ? Math.max(.0001, border) : 2 * clip.w;
    int bearing = Math.floorMod((int) Math.round(Math.atan2(dy, dx) * 4 / Math.PI), 8);
    return new Anchor((int) Math.round(width * .5 + dx / divisor),
        (int) Math.round(height * .5 + dy / divisor), Math.sqrt(x * x + y * y + z * z),
        bearing, outside, behind);
  }

  int labelAbove(Matrix4f camera, double x, double y, double z, Anchor anchor) {
    if (anchor.outside) return anchor.y;
    double top = 0;
    var corner = new org.joml.Vector4f();
    for (int mask = 0; mask < 8; mask++) {
      camera.transform((float) x + ((mask & 1) == 0 ? -.5f : .5f),
          (float) y + ((mask & 2) == 0 ? -.5f : .5f),
          (float) z + ((mask & 4) == 0 ? -.5f : .5f), 1, corner);
      if (corner.w <= .001) return anchor.y;
      double pixel = (.5 - corner.y / corner.w * .5) * height;
      if (mask == 0 || pixel < top) top = pixel;
    }
    return top < 48 ? anchor.y : (int) Math.floor(top) - 13;
  }

  // Place overlapping badges in nearby free rows. A single selected marker always wins.
  Badge place(Anchor anchor, int halfWidth, int preferredY) {
    int left = halfWidth + 2, right = width - left;
    if (left > right) return null;
    int x = Math.clamp(anchor.x(), left, right);
    for (int offset : new int[]{0, -14, 14, -28, 28, anchor.y() - preferredY}) {
      int y = preferredY + offset;
      if (y < 34 || y > height - 35) continue;
      boolean free = true;
      for (Badge b : used) {
        if (Math.abs(b.x() - x) < halfWidth + b.halfWidth() + 2 && Math.abs(b.y() - y) < 13) {
          free = false;
          break;
        }
      }
      if (free) {
        var result = new Badge(x, y, halfWidth);
        used.add(result);
        return result;
      }
    }
    return null;
  }

  static int cycle(int current, int step, int size) {
    return Math.floorMod(current + step, size + 1);
  }

  static boolean isolate(boolean focus, boolean paused, boolean held) {
    return focus && (paused != held);
  }

  static int seconds(long deadline, long now) {
    return Math.clamp((deadline - now + 999_999_999L) / 1_000_000_000L, 0, 45);
  }
}
