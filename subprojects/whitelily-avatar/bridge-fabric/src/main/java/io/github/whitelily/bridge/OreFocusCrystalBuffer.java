package io.github.whitelily.bridge;

import com.mojang.blaze3d.vertex.VertexConsumer;

/**
 * The normal world coating is two-sided. Carry just its position and colour to
 * the HUD pipeline, which remains available after Iris finishes world shading.
 */
final class OreFocusCrystalBuffer implements VertexConsumer {
  private final VertexConsumer out;
  private final boolean culled;
  private final float[] positions = new float[12];
  private final int[] colors = new int[4];
  private int corner;

  OreFocusCrystalBuffer(VertexConsumer out, boolean culled) {
    this.out = out;
    this.culled = culled;
  }

  @Override
  public VertexConsumer addVertex(float x, float y, float z) {
    int i = corner * 3;
    positions[i] = x;
    positions[i + 1] = y;
    positions[i + 2] = z;
    return this;
  }

  @Override
  public VertexConsumer setColor(int red, int green, int blue, int alpha) {
    // Give even an unrevealed edge a readable outline, but keep interior
    // facets transparent enough to distinguish the original ore pattern.
    int opacity = Math.min(255, alpha + Math.min(40, alpha / 2));
    colors[corner++] = opacity << 24 | red << 16 | green << 8 | blue;
    if (corner == 4) {
      for (int i = 0; i < 4; i++) emit(i);
      if (culled) {
        // Keep the same diagonal; only the front winding can survive culling.
        emit(0);
        emit(3);
        emit(2);
        emit(1);
      }
      corner = 0;
    }
    return this;
  }

  private void emit(int index) {
    int p = index * 3;
    out.addVertex(positions[p], positions[p + 1], positions[p + 2]).setColor(colors[index]);
  }

  @Override public VertexConsumer setUv(float u, float v) { return this; }
  @Override public VertexConsumer setUv1(int u, int v) { return this; }
  @Override public VertexConsumer setUv2(int u, int v) { return this; }
  @Override public VertexConsumer setNormal(float x, float y, float z) { return this; }
}
