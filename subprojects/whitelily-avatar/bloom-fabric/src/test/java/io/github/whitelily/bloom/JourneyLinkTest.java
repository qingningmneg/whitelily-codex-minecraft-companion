package io.github.whitelily.bloom;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class JourneyLinkTest {
  public static class Bridge {
    static boolean active, holding;
    static int id;
    public static boolean active() { return active; }
    public static boolean holding() { return holding; }
    public static boolean ownerLeft() { return true; }
    public static int companionId() { return id; }
  }

  public static class WrongProtocol {
    public static boolean active() { return true; }
    public static boolean holding() { return true; }
    public static boolean ownerLeft() { return true; }
    public static String companionId() { return "12"; }
  }

  @Test void bindsOnlyStaticAccessorsOfTheExpectedType() {
    assertThrows(NoSuchMethodException.class, () -> new JourneyLink(Object.class));
    assertThrows(NoSuchMethodException.class, () -> new JourneyLink(WrongProtocol.class));
  }

  @Test void onlyAnActiveClosePairProducesAnArmPose() throws Exception {
    var bridge = new JourneyLink(Bridge.class);
    Bridge.active = true;
    Bridge.holding = true;
    Bridge.id = 12;
    assertEquals(new JourneyLink.Grip(12, true), bridge.sample());
    Bridge.holding = false;
    assertNull(bridge.sample());
    Bridge.holding = true;
    Bridge.active = false;
    assertNull(bridge.sample());
    Bridge.active = true;
    Bridge.id = -1;
    assertNull(bridge.sample());
  }
}
