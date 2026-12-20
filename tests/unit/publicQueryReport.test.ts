import { describe, expect, it } from "vitest";
import { publicQueryFact } from "../../src/companion/publicQueryReport.js";

const breadRecipe = {
  status: "ready",
  options: [
    {
      recipeId: "private-recipe-id",
      source: "sdk_registry",
      serverVerified: false,
      resultName: "bread",
      outputPerCraft: 1,
      craftCount: 1,
      requiresTable: true,
      ingredients: [{ name: "wheat", required: 3, available: 1, missing: 2 }],
    },
  ],
  truncated: false,
} as const;

const breadPlan = {
  status: "planned",
  steps: [
    {
      recipeId: "private-plan-recipe",
      itemName: "bread",
      craftCount: 1,
      producedCount: 1,
      ingredients: [{ name: "wheat", count: 3 }],
      requiresTable: true,
      source: "sdk_registry",
      serverVerified: false,
    },
  ],
  missing: [{ name: "wheat", count: 2 }],
  reasons: [],
  inventoryObservedAt: "2026-11-03T00:00:00.000Z",
  additionalOutputRequired: 1,
} as const;

describe("public query fact projection", () => {
  it("reports a crafting plan's quantity, deficit and table requirement without claiming execution", () => {
    const fact = publicQueryFact("minecraft_get_crafting_plan", { itemName: "bread" }, breadPlan);
    expect(fact?.text).toContain("面包合成规划");
    expect(fact?.text).toContain("还需新制1份");
    expect(fact?.text).toContain("1个合成步骤");
    expect(fact?.text).toContain("需工作台");
    expect(fact?.text).toContain("小麦×2");
    expect(fact?.text).toContain("参考配方，尚未核实服务器接受");
    expect(fact?.text).toContain("行动前需重新观察");
    expect(fact?.text).not.toMatch(/private|2026|recipeId|已完成/u);
  });

  it.each(["partial", "unavailable"] as const)(
    "retains %s plan uncertainty with no listed deficit",
    (status) => {
      const fact = publicQueryFact(
        "minecraft_get_crafting_plan",
        { itemName: "bread" },
        {
          ...breadPlan,
          status,
          steps: [],
          missing: [],
          additionalOutputRequired: null,
          reasons: ["RESOURCE_PLAN_PROGRESS_UNAVAILABLE"],
        },
      );
      expect(fact?.text).toContain("信息不完整或暂时不可用");
      expect(fact?.text).toContain("不能确认材料是否充足");
      expect(fact?.text).not.toMatch(/无需|已满足|RESOURCE_|还需新制0/u);
    },
  );

  it("reports an already satisfied quantity without claiming a physical action occurred", () => {
    const fact = publicQueryFact(
      "minecraft_get_crafting_plan",
      { itemName: "bread" },
      {
        ...breadPlan,
        steps: [],
        missing: [],
        additionalOutputRequired: 0,
      },
    );
    expect(fact?.text).toContain("本次查询无需新增合成");
    expect(fact?.text).not.toMatch(/制作成功|已完成/u);
  });

  it("bounds plan material rows and hides arbitrary identifiers", () => {
    const fact = publicQueryFact(
      "minecraft_get_crafting_plan",
      { itemName: "private_target" },
      {
        ...breadPlan,
        missing: Array.from({ length: 9 }, () => ({ name: "private_material", count: 1 })),
      },
    );
    expect(fact?.text).toContain("目标物品合成规划");
    expect(fact?.text).toContain("其他物品×8");
    expect(fact?.text).toContain("另有信息省略");
    expect(fact?.text).not.toContain("private");
  });

  it("rejects invalid or unsafe plan quantities", () => {
    for (const additionalOutputRequired of [-1, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        publicQueryFact(
          "minecraft_get_crafting_plan",
          {},
          {
            ...breadPlan,
            additionalOutputRequired,
          },
        ),
      ).toBeUndefined();
    }
  });

  it("reports a registered recipe's real material deficit without claiming server acceptance", () => {
    const fact = publicQueryFact("minecraft_get_recipe", { itemName: "bread" }, breadRecipe);
    expect(fact?.text).toBe(
      "面包配方（仅列一个方案）：参考配方，尚未核实服务器接受。每次产出1份，制作1次，需工作台；材料：小麦需3/有1/缺2。",
    );
    expect(fact?.text).not.toContain("private");
  });

  it.each(["partial", "unavailable", "stale"] as const)(
    "does not turn %s recipe knowledge into sufficient materials",
    (status) => {
      const fact = publicQueryFact(
        "minecraft_get_recipe",
        { itemName: "bread" },
        { ...breadRecipe, status },
      );
      expect(fact?.text).toBe("面包配方信息不完整或暂时不可用，不能确认当前材料是否充足。");
      expect(fact?.text).not.toContain("有1");
    },
  );

  it("rejects incoherent recipe counts and hides arbitrary result and ingredient identifiers", () => {
    const option = breadRecipe.options[0];
    expect(
      publicQueryFact(
        "minecraft_get_recipe",
        {},
        {
          ...breadRecipe,
          options: [
            { ...option, ingredients: [{ name: "wheat", required: 3, available: 1, missing: 0 }] },
          ],
        },
      ),
    ).toBeUndefined();
    const fact = publicQueryFact(
      "minecraft_get_recipe",
      {},
      {
        ...breadRecipe,
        options: [
          {
            ...option,
            resultName: "private_result",
            ingredients: [{ name: "private_material", required: 3, available: 1, missing: 2 }],
          },
        ],
      },
    );
    expect(fact?.text).toContain("其他物品需3/有1/缺2");
    expect(fact?.text).not.toContain("private");
  });

  it("keeps server-confirmed recipe knowledge distinct and declares omitted material rows", () => {
    const fact = publicQueryFact(
      "minecraft_get_recipe",
      {},
      {
        ...breadRecipe,
        truncated: true,
        options: [
          {
            ...breadRecipe.options[0],
            source: "server_confirmed",
            serverVerified: true,
            requiresTable: false,
            ingredients: Array.from({ length: 9 }, () => ({
              name: "wheat",
              required: 3,
              available: 1,
              missing: 2,
            })),
          },
        ],
      },
    );
    expect(fact?.text).toContain("无需工作台");
    expect(fact?.text).toContain("服务器已确认此配方。");
    expect(fact?.text).toContain("另有信息省略，不能据此认定已列全。");
    expect(fact?.text.match(/小麦需3/gu)).toHaveLength(8);
  });

  it.each(["outputPerCraft", "craftCount"] as const)(
    "does not publish unsafe %s quantities",
    (field) => {
      expect(
        publicQueryFact(
          "minecraft_get_recipe",
          {},
          {
            ...breadRecipe,
            options: [{ ...breadRecipe.options[0], [field]: Number.MAX_SAFE_INTEGER + 1 }],
          },
        ),
      ).toBeUndefined();
    },
  );

  it("does not publish unsafe ingredient quantities or treat empty recipe data as material proof", () => {
    expect(
      publicQueryFact(
        "minecraft_get_recipe",
        {},
        {
          ...breadRecipe,
          options: [
            {
              ...breadRecipe.options[0],
              ingredients: [
                {
                  name: "wheat",
                  required: Number.MAX_SAFE_INTEGER + 1,
                  available: 0,
                  missing: Number.MAX_SAFE_INTEGER + 1,
                },
              ],
            },
          ],
        },
      ),
    ).toBeUndefined();
    expect(
      publicQueryFact(
        "minecraft_get_recipe",
        { itemName: "bread" },
        { ...breadRecipe, options: [] },
      )?.text,
    ).toBe("面包配方信息不完整或暂时不可用，不能确认当前材料是否充足。");
  });

  it("reports only tracked food-fish counts, never entity IDs, positions or arbitrary kinds", () => {
    const fact = publicQueryFact(
      "minecraft_get_state",
      {},
      {
        nearbyEntities: [
          { id: 17001, kind: "cod", position: { x: 777, y: 83, z: 555 } },
          { id: 17002, kind: "cod", position: { x: 778, y: 83, z: 555 } },
          { id: 17003, kind: "salmon", position: { x: 779, y: 83, z: 555 } },
          { id: 17004, kind: "private_kind", position: { x: 780, y: 83, z: 555 } },
        ],
      },
    );
    expect(fact?.text).toBe("本次跟踪食用鱼：鳕鱼×2、鲑鱼×1；仅限实体观测，未确认可安全取得。");
    expect(fact?.text).not.toMatch(/1700|777|555|private/u);
  });

  it("distinguishes missing entity observations from an empty tracked set, neither is global absence", () => {
    expect(publicQueryFact("minecraft_get_state", {}, {})?.text).toBe(
      "本次未取得食用鱼实体信息，不能确认有无。",
    );
    expect(publicQueryFact("minecraft_get_state", {}, { nearbyEntities: [] })?.text).toBe(
      "本次未跟踪到鳕鱼或鲑鱼；不代表已加载区块或整个世界没有。",
    );
  });

  it("deduplicates a tracked fish but rejects conflicting, malformed or unbounded entity rows", () => {
    const entity = { id: 1, kind: "cod", position: { x: 1, y: 2, z: 3 } };
    expect(
      publicQueryFact("minecraft_get_state", {}, { nearbyEntities: [entity, entity] })?.text,
    ).toBe("本次跟踪食用鱼：鳕鱼×1、鲑鱼×0；仅限实体观测，未确认可安全取得。");
    for (const nearbyEntities of [
      [entity, { ...entity, kind: "salmon" }],
      [{ ...entity, id: 1.5 }],
      [null],
      "private",
      Array.from({ length: 129 }, (_, id) => ({ ...entity, id })),
    ]) {
      expect(publicQueryFact("minecraft_get_state", {}, { nearbyEntities })).toBeUndefined();
    }
  });

  it("reports only inventory counts under fixed local labels, never arbitrary identifiers", () => {
    const fact = publicQueryFact(
      "minecraft_get_inventory",
      {},
      {
        items: [
          { name: "wheat_seeds", count: 9 },
          { name: "private_lease_abc123", count: 2 },
        ],
        equipment: [{ name: "wooden_hoe", count: 1, destination: "hand" }],
        complete: true,
        observedAt: "2026-10-15T16:53:00.000Z",
      },
    );
    expect(fact?.text).toBe(
      "背包：小麦种子×9、其他物品×2；装备：木锄×1；支持燃料：空（仅限已支持种类）。",
    );
    expect(fact?.text).not.toContain("private");
  });

  it("does not turn incomplete inventory into availability or absence", () => {
    expect(
      publicQueryFact(
        "minecraft_get_inventory",
        {},
        {
          items: [],
          equipment: [],
          complete: false,
          observedAt: "2026-10-15T16:53:00.000Z",
        },
      )?.text,
    ).toBe("背包状态不完整，不能确认材料数量或缺失；燃料也不能确认。");
  });

  it("derives exact supported fuel stock from complete usable inventory without treating all wood as fuel", () => {
    const fact = publicQueryFact(
      "minecraft_get_inventory",
      {},
      {
        items: [
          { name: "minecraft:coal", count: 64 },
          { name: "coal", count: 64 },
          { name: "spruce_planks", count: 7 },
          { name: "oak_log", count: 8 },
          { name: "private_fuel", count: 9 },
        ],
        equipment: [{ name: "charcoal", count: 1, destination: "off-hand" }],
        complete: true,
      },
    );
    expect(fact?.text).toContain("支持燃料：煤炭×128、云杉木板×7（仅限已支持种类）");
    expect(fact?.text).not.toContain("支持燃料：煤炭×64");
    expect(fact?.text?.split("支持燃料：")[1]).not.toMatch(/木炭|原木|private/u);
  });

  it("keeps unsupported-only and incomplete fuel inventories distinct from global absence", () => {
    const inventory = {
      items: [{ name: "oak_log", count: 8 }],
      equipment: [],
      complete: true,
    };
    expect(publicQueryFact("minecraft_get_inventory", {}, inventory)?.text).toContain(
      "支持燃料：空（仅限已支持种类）",
    );
    const partial = publicQueryFact(
      "minecraft_get_inventory",
      {},
      { ...inventory, complete: false },
    );
    expect(partial?.text).toContain("燃料也不能确认");
    expect(partial?.text).not.toContain("支持燃料：空");
  });

  it("reports partial empty loaded search as unfinished, not absent", () => {
    expect(
      publicQueryFact(
        "minecraft_search_resources",
        { selector: { group: "iron_ore" } },
        {
          status: "partial",
          candidates: [],
          coverage: { complete: false },
          nextCursor: "private_cursor",
          observedAt: "private_time",
        },
      )?.text,
    ).toBe("已加载区块铁矿石：已找到0处，查询尚未覆盖全部范围，不能断言没有。");
  });

  it("does not publish coordinates, properties or unknown block names", () => {
    expect(
      publicQueryFact(
        "minecraft_inspect_block",
        {},
        {
          block: {
            name: "private_identifier",
            position: { x: 123, y: 45, z: 678 },
            properties: { note: "private" },
          },
        },
      )?.text,
    ).toBe("抽查方块：其他方块；未据此确认可直接翻耕或播种。");
  });

  it("does not interpret execution prose or action outputs as query facts", () => {
    expect(
      publicQueryFact("minecraft_enqueue_actions", {}, { status: "completed", reply: "private" }),
    ).toBeUndefined();
    expect(
      publicQueryFact("minecraft_get_inventory", {}, { reply: "invented stock" }),
    ).toBeUndefined();
  });
});
