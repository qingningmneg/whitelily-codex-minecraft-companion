import { Vector3 } from "three";
import { describe, expect, it } from "vitest";
import bloom from "../../../../subprojects/whitelily-avatar/assets/bloom/bloom.json";
import { createBloomGeometry } from "./bloomGeometry.js";

describe("createBloomGeometry", () => {
  it("centers the full model and gives each preview its own geometry", () => {
    const geometry = createBloomGeometry();
    const second = createBloomGeometry();
    const boxes = bloom.parts.reduce((count, part) => count + part.boxes.length, 0);
    const positions = geometry.getAttribute("position");
    expect(second.getAttribute("position").array).not.toBe(positions.array);
    expect(positions.count).toBe(boxes * 24);
    expect(geometry.getIndex()?.count).toBe(boxes * 36);
    expect(geometry.groups).toHaveLength(0);
    expect(positions.array.every(Number.isFinite)).toBe(true);
    const bounds = geometry.boundingBox!;
    expect(bounds.getCenter(new Vector3()).length()).toBeLessThan(0.001);
    const { x, y, z } = bounds.getSize(new Vector3());
    expect(x).toBeCloseTo(16, 0);
    expect(y).toBeGreaterThan(31);
    expect(y).toBeLessThan(34);
    expect(z).toBeCloseTo(11, 0);
    geometry.dispose();
    second.dispose();
  });

  it("keeps each face outward for single-sided rendering", () => {
    const geometry = createBloomGeometry();
    const positions = geometry.getAttribute("position");
    const normals = geometry.getAttribute("normal");
    const indices = geometry.getIndex()!;
    const center = new Vector3();
    const point = new Vector3();
    const normal = new Vector3();
    let minDistance = Infinity;
    for (let start = 0; start < positions.count; start += 24) {
      center.set(0, 0, 0);
      for (let i = 0; i < 24; i++) {
        center.add(point.fromBufferAttribute(positions, start + i));
      }
      center.divideScalar(24);
      for (let i = 0; i < 36; i++) {
        const vertex = indices.getX((start / 24) * 36 + i);
        point.fromBufferAttribute(positions, vertex).sub(center);
        normal.fromBufferAttribute(normals, vertex);
        minDistance = Math.min(minDistance, point.dot(normal));
      }
    }
    expect(minDistance).toBeGreaterThan(0);
    geometry.dispose();
  });

  it("faces +Z with the main lily on the viewer's right", () => {
    const geometry = createBloomGeometry();
    const positions = geometry.getAttribute("position");
    const normals = geometry.getAttribute("normal");
    const flower = bloom.parts.findIndex((part) => part.name === "hairpin_pollen");
    expect(flower).toBeGreaterThan(0);
    const firstVertex = bloom.parts
      .slice(0, flower)
      .reduce((offset, part) => offset + part.boxes.length * 24, 0);
    expect(positions.getX(firstVertex)).toBeGreaterThan(2);
    expect(positions.getY(firstVertex)).toBeGreaterThan(10);
    expect(positions.getZ(firstVertex)).toBeGreaterThan(2);
    expect(normals.getZ(12)).toBeGreaterThan(0.99);
    geometry.dispose();
  });

  it("maps the portrait cuboid to the MC atlas with TextureLoader's default flipY", () => {
    const geometry = createBloomGeometry();
    const uv = geometry.getAttribute("uv");
    expect(uv.count).toBe(geometry.getAttribute("position").count);
    expect(uv.array.every((value) => value >= 0 && value <= 1)).toBe(true);
    // The first portrait box uses a 56 x 56 x 52 texel unwrap at (0, 174).
    const pixels = Array.from({ length: 24 }, (_, i) => [
      uv.getX(i) * bloom.width,
      (1 - uv.getY(i)) * bloom.height,
    ]);
    expect(pixels).toEqual([
      [108, 174],
      [52, 174],
      [52, 226],
      [108, 226],
      [164, 226],
      [108, 226],
      [108, 174],
      [164, 174],
      [52, 226],
      [0, 226],
      [0, 282],
      [52, 282],
      [108, 226],
      [52, 226],
      [52, 282],
      [108, 282],
      [160, 226],
      [108, 226],
      [108, 282],
      [160, 282],
      [216, 226],
      [160, 226],
      [160, 282],
      [216, 282],
    ]);
    geometry.dispose();
  });
});
