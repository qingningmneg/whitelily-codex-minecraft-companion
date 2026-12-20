import { expect, it } from "vitest";
import { isPlainStack } from "../../src/minecraft/plainStack.js";
it("accepts only a plain stack with complete Java 1.21 component data", () => {
  const plain = {
    name: "bread",
    count: 2,
    nbt: null,
    metadata: 0,
    components: [],
    removedComponents: [],
    componentMap: new Map(),
  };
  expect(isPlainStack(plain)).toBe(true);
  for (const variant of [
    { customName: "Special" },
    { nbt: {} },
    { componentMap: new Map([["bonus", {}]]) },
    { components: [{}] },
    { removedComponents: ["damage"] },
    { components: undefined },
    { metadata: 17 },
    { count: 0 },
  ]) {
    expect(isPlainStack({ ...plain, ...variant })).toBe(false);
  }
});
