// A material match is never proof that the owner approved mining it.
export const ORE_CONFIRM_REQUIRED =
  "采矿需要先标记目标并由主人逐批确认。请直接对我说“只挖铁矿”或“帮我挖矿”，等我标记并询问后再回复“挖吧”。";
export const ORE_TOOL_REQUIRED = "主手没有拿稳合适的镐，我已停止采矿。";

export function isOreBlock(name: string): boolean {
  return /^(?:minecraft:)?(?:(?:deepslate_)?(?:coal|iron|copper|gold|redstone|lapis|diamond|emerald)_ore|nether_(?:gold|quartz)_ore|ancient_debris)$/u.test(
    name,
  );
}
