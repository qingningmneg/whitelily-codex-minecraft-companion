package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;

final class OreLootTest {
  @Test void acceptsOnlyVanillaOreBlocks() {
    for (String name : List.of("iron", "copper", "redstone", "lapis", "gold", "coal", "diamond", "emerald")) {
      assertTrue(OreLoot.isOre("minecraft:" + name + "_ore"));
      assertTrue(OreLoot.isOre("minecraft:deepslate_" + name + "_ore"));
    }
    for (String name : List.of("ancient_debris", "nether_gold_ore", "nether_quartz_ore"))
      assertTrue(OreLoot.isOre("minecraft:" + name));
    for (String name : List.of("minecraft:stone", "minecraft:raw_copper_block", "other:iron_ore",
        "minecraft:chest", "minecraft:deepslate_gold_ore_extra", "minecraft:oak_log", ""))
      assertFalse(OreLoot.isOre(name));
  }

  @Test void onlySameStackRemaindersFallBackToTheGround() {
    int[] first = {4}, second = {7}, third = {1};
    var input = List.of(first, second, third);
    var left = OreLoot.deposit(input, item -> {
      if (item == first) item[0] = 0;
      if (item == second) item[0] -= 3;
    }, item -> item[0] == 0);
    assertEquals(2, left.size());
    assertSame(second, left.get(0));
    assertSame(third, left.get(1));
    assertEquals(4, left.get(0)[0]);
    assertEquals(1, left.get(1)[0]);
  }
}
