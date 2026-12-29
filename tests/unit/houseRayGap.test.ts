import { expect, it } from "vitest";
import { reachable } from "../../src/companion/houseConstruction.js";

it("stops at a solid cell clipped between the old ray samples 19/52 and 20/52", () => {
  const body = { x: 0.5, y: 0, z: 0.5 };
  const work = {
    target: { position: { x: 4, y: 0, z: 0 }, block: "oak_planks" },
    support: { x: 4, y: -1, z: 0 },
  };
  const air = { name: "air", clear: true, ground: false, sky: 15 };
  const stone = { name: "stone", clear: false, ground: true, sky: 0 };
  expect(reachable(() => air, body, work)).toBe(true);
  expect(
    reachable(({ x, y, z }) => (x === 2 && y === 1 && z === 0 ? stone : air), body, work),
  ).toBe(false);
});
