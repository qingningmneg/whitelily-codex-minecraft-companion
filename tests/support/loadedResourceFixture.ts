import type { Vec3 } from "../../src/domain/types.js";
import type {
  LoadedResourceSource,
  LoadedColumn,
} from "../../src/resources/loadedResourceQuery.js";

export function loadedResourceFixture() {
  let current = true;
  const columns: LoadedColumn[] = [{ x: 0, z: 0, minY: 0, height: 2, identity: {} }];
  const blocks = new Map<
    string,
    { name: string; properties: Record<string, string | number | boolean> }
  >();
  let reads = 0;
  const source: LoadedResourceSource = {
    columns: () => [...columns],
    position: () => ({ x: 0, y: 0, z: 0 }),
    registryNames: () =>
      new Set(["wheat", "iron_ore", "deepslate_iron_ore", "coal_ore", "deepslate_coal_ore"]),
    isCurrent: () => current,
    isColumnCurrent: (column) => columns.some((item) => item.identity === column.identity),
    readBlock: (position) => {
      reads += 1;
      const block = blocks.get(`${position.x},${position.y},${position.z}`);
      return block
        ? { ...block, position: { ...position } }
        : { name: "air", properties: {}, position: { ...position } };
    },
  };
  return {
    source,
    columns,
    blocks,
    reads: () => reads,
    disconnect: () => {
      current = false;
    },
    put: (
      position: Vec3,
      name = "iron_ore",
      properties: Record<string, string | number | boolean> = {},
    ) => blocks.set(`${position.x},${position.y},${position.z}`, { name, properties }),
  };
}
