package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import net.minecraft.network.protocol.common.ServerboundKeepAlivePacket;
import net.minecraft.network.protocol.game.ServerboundAcceptTeleportationPacket;
import net.minecraft.network.protocol.game.ServerboundChatCommandPacket;
import net.minecraft.network.protocol.game.ServerboundClientTickEndPacket;
import net.minecraft.network.protocol.game.ServerboundSetCarriedItemPacket;
import net.minecraft.network.protocol.game.ServerboundSwingPacket;
import net.minecraft.server.ServerTickRateManager;
import net.minecraft.world.InteractionHand;
import org.junit.jupiter.api.Test;

class OreFreezeTest {
  @Test
  void onlyOurFirstSynchronousFreezeOwnsTheClock() {
    OreFreeze.Claim lease = new OreFreeze.Claim();
    assertFalse(lease.owned());
    assertTrue(lease.mayRelease(), "failed setup must be reversible");
    lease.observe(true, true);
    assertTrue(lease.owned());
    assertTrue(lease.mayRelease());
    // A second true, even from the server thread, is an external takeover.
    lease.observe(true, true);
    assertFalse(lease.owned());
    assertFalse(lease.mayRelease());
    lease.observe(true, false);
    lease.observe(true, true);
    assertFalse(lease.mayRelease(), "an old batch cannot regain ownership");
  }

  @Test
  void aForeignFirstWriteOrExternalThawNeverGivesUsAuthority() {
    for (boolean value : new boolean[] {true, false}) {
      OreFreeze.Claim claim = new OreFreeze.Claim();
      claim.observe(false, value);
      assertFalse(claim.owned());
      assertFalse(claim.mayRelease());
    }
    OreFreeze.Claim claim = new OreFreeze.Claim();
    claim.observe(true, true);
    claim.observe(true, false);
    assertFalse(claim.mayRelease());
  }

  @Test
  void requiresARealSimulationTickAfterUnfreezingAndRejectsOtherClockModes() {
    TestClock clock = new TestClock();
    assertTrue(OreFreeze.normal(clock));
    clock.setFrozen(true);
    assertFalse(OreFreeze.normal(clock));
    clock.tick();
    assertFalse(clock.runsNormally());
    clock.setFrozen(false);
    assertFalse(OreFreeze.normal(clock), "clearing isFrozen alone is not a resumed simulation");
    clock.tick();
    assertTrue(OreFreeze.normal(clock));
    clock.setFrozenTicksToRun(3);
    assertFalse(OreFreeze.normal(clock));
    clock.setFrozenTicksToRun(0);
    clock.sprinting = true;
    assertFalse(OreFreeze.normal(clock));
    clock.sprinting = false;
    clock.setTickRate(10);
    assertFalse(OreFreeze.normal(clock));
    clock.setTickRate(20);
    assertTrue(OreFreeze.normal(clock));
  }

  @Test
  void blocksGameplayButLeavesAdministrationAndTransportAvailable() {
    assertTrue(OreFreeze.gameplayInput(new ServerboundSetCarriedItemPacket(1)));
    assertTrue(OreFreeze.gameplayInput(new ServerboundSwingPacket(InteractionHand.MAIN_HAND)));
    assertTrue(OreFreeze.gameplayInput(ServerboundClientTickEndPacket.INSTANCE));
    assertFalse(OreFreeze.gameplayInput(new ServerboundChatCommandPacket("tick unfreeze")));
    assertFalse(OreFreeze.gameplayInput(new ServerboundKeepAlivePacket(1)));
    assertFalse(OreFreeze.gameplayInput(new ServerboundAcceptTeleportationPacket(1)));
  }

  // Keep vanilla's cached runsNormally() logic, without requiring a network.
  private static final class TestClock extends ServerTickRateManager {
    boolean sprinting;
    TestClock() { super(null); }
    @Override public void setFrozen(boolean value) { isFrozen = value; }
    @Override public void setTickRate(float value) { tickrate = value; }
    @Override public boolean isSprinting() { return sprinting; }
  }
}
