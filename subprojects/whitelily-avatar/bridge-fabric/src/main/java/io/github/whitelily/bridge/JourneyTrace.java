package io.github.whitelily.bridge;

import java.util.ArrayDeque;
import java.util.EnumSet;

/** At most one local entry per interrupted walk. No input text, codes, positions or identities. */
final class JourneyTrace {
  enum Stop {
    NO_LANDING, SUPPORT_LOST, AIR_SUPPORT_LOST, STALLED, STALLED_LOW_CEILING,
    FALLING, HURT, BURNING, LIQUID, PLAYER_STATE, CLIENT_ERROR, SERVER_COMBAT, SERVER_PAUSED,
    MOVEMENT, ESCAPE, ATTACK, USE_ITEM, EXTERNAL_CONTAINER, OTHER_SCREEN, FOCUS_LOST,
    OVERLAY, GAME_PAUSED, ORE_REVIEW, CLIENT_DISCONNECT, WORLD_CHANGED, PLAYER_LOST,
    GUIDE_LOST, TOO_FAR, SERVER_LOST, LEASE_TIMEOUT, SERVER_STOPPING, CONTROL_REJECTED, CANCELLED
  }
  enum Check {
    GROUND, AIR, WALL_CONTACT, HEAD_CONTACT, STEP_UP, STEP_DOWN, WALK, WAIT,
    GUIDE_OFF_GROUND, FOOT_OVER_EDGE, EDGE_RETURN, TIP_RETURN, BRAKING,
    LOW_CEILING, WALL, GAP, NO_FLOOR, HEIGHT, UNLOADED, BORDER, TIP, FLUID, HAZARD
  }

  private final ArrayDeque<EnumSet<Check>> frames = new ArrayDeque<>();
  private boolean emitted;

  synchronized void begin(boolean ground, boolean wall, boolean head) {
    if (frames.size() == 5) frames.removeFirst();
    frames.addLast(EnumSet.of(ground ? Check.GROUND : Check.AIR));
    if (wall) note(Check.WALL_CONTACT);
    if (head) note(Check.HEAD_CONTACT);
  }

  synchronized void note(Check check) {
    var frame = frames.peekLast();
    if (frame != null) frame.add(check);
  }

  synchronized Stop stalled() {
    for (var frame : frames) if (frame.contains(Check.HEAD_CONTACT)) return Stop.STALLED_LOW_CEILING;
    return Stop.STALLED;
  }

  // Checks include rejected alternatives, not only the movement finally selected.
  synchronized String once(Stop why) {
    if (emitted) return null;
    emitted = true;
    return "stop=" + why + " recent_checks_oldest_first=" + frames;
  }

  void warn(Stop why) {
    String line = once(why);
    if (line != null) com.mojang.logging.LogUtils.getLogger().warn("[WhiteLily/Journey] {}", line);
  }

  void interrupted(Stop why) {
    String line = once(why);
    if (line != null) com.mojang.logging.LogUtils.getLogger().info("[WhiteLily/Journey] {}", line);
  }
}
