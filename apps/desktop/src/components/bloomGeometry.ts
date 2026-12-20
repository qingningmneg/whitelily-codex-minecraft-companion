import { BufferGeometry, Euler, Float32BufferAttribute, MathUtils, Matrix4, Vector3 } from "three";
import bloom from "../../../../subprojects/whitelily-avatar/assets/bloom/bloom.json";

// ModelPart uses pixels, Y down and Z towards the back. Its rotations apply
// around X, then Y, then Z in fixed axes (Three's intrinsic ZYX order).
function transform([x, y, z]: number[], [rx, ry, rz]: number[]): Matrix4 {
  return new Matrix4().makeRotationFromEuler(new Euler(rx, ry, rz, "ZYX")).setPosition(x, y, z);
}

function joint(pivot: number[], degrees: number[]): Matrix4 {
  return transform(pivot, degrees.map(MathUtils.degToRad));
}

// Keep the portrait pose in joint space so callers can orbit the entire model.
// Shorten the step slightly to keep the shoes beneath the skirt.
const joints: Readonly<Record<string, Matrix4>> = {
  head: joint([0, 0, 0], [-2, -4, -2]),
  body: joint([0, 0, 0], [0, 0, 0]),
  left_arm: joint([5, 2.5, 0], [-4, 0, -6]),
  right_arm: joint([-5, 2.5, 0], [6, 0, 4]),
  left_leg: joint([1.9, 12, 0], [5, 0, -1]),
  right_leg: joint([-1.9, 12, 0], [-4, 0, 2]),
};

const texelsPerPixel = 8;

/** One indexed, flat-shaded mesh for the built-in Bloom atlas with flipY enabled. */
export function createBloomGeometry(): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const corners = Array.from({ length: 8 }, () => new Vector3());

  for (const part of bloom.parts) {
    const local = transform(part.pivot, part.rotation).premultiply(joints[part.bone]);
    for (const box of part.boxes) {
      const [x, y, z] = box.origin;
      const [w, h, d] = box.size;
      const [u, v] = box.uv;
      const [a, b, c] = box.size.map((length) => length * texelsPerPixel);
      corners[0].set(x, y, z);
      corners[1].set(x + w, y, z);
      corners[2].set(x + w, y + h, z);
      corners[3].set(x, y + h, z);
      corners[4].set(x, y, z + d);
      corners[5].set(x + w, y, z + d);
      corners[6].set(x + w, y + h, z + d);
      corners[7].set(x, y + h, z + d);
      for (const corner of corners) corner.applyMatrix4(local);

      function face(order: number[], left: number, top: number, dx: number, dy: number) {
        const start = positions.length / 3;
        for (const index of order) {
          const point = corners[index];
          // A half turn around X puts the face towards +Z and preserves winding.
          positions.push(point.x, -point.y, -point.z);
        }
        const u0 = (u + left) / bloom.width;
        const u1 = (u + left + dx) / bloom.width;
        const v0 = 1 - (v + top) / bloom.height;
        const v1 = 1 - (v + top + dy) / bloom.height;
        uvs.push(u1, v0, u0, v0, u0, v1, u1, v1);
        indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
      }

      // The six quads follow ModelPart's unfolded atlas, including the inverted bottom.
      face([5, 4, 0, 1], c, 0, a, c);
      face([2, 3, 7, 6], c + a, c, a, -c);
      face([0, 4, 7, 3], 0, c, c, b);
      face([1, 0, 3, 2], c, c, a, b);
      face([5, 1, 2, 6], c + a, c, c, b);
      face([4, 5, 6, 7], 2 * c + a, c, a, b);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.center();
  geometry.computeBoundingSphere();
  return geometry;
}
