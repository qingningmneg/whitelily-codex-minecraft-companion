package io.github.whitelily.bridge;

/** Shared between server and input ticks. Expiry uses packet arrival time, not queue drain time. */
final class JourneyLink {
  final JourneyTrace trace = new JourneyTrace();
  static final long TTL = 5_000_000_000L;
  private volatile long heartbeat;
  volatile boolean paused;
  volatile boolean accepted;
  volatile String stopped;
  private volatile boolean clientPaused;
  private boolean changePending;
  private boolean guarding;

  JourneyLink(long received) { heartbeat = received; }

  boolean valid(long now) {
    long elapsed = now - heartbeat;
    return stopped == null && elapsed >= 0 && elapsed < TTL;
  }

  // Compare the actual entities, not names, UUIDs or a scoreboard team. A
  // replacement player after a respawn is never implicitly part of a walk.
  boolean paired(Object owner, Object guide, Object a, Object b, long now) {
    return accepted && !paused && valid(now) && owner != null && guide != null && owner != guide
        && ((owner == a && guide == b) || (owner == b && guide == a));
  }

  boolean control(String op, long received, long now) {
    if (!valid(now) || received - heartbeat < 0 || now - received < 0) return false;
    switch (op) {
      case "pause", "guard", "resume" -> {
        changePending = true;
        guarding = op.equals("guard");
        paused = !op.equals("resume");
      }
      case "renew" -> { }
      default -> { return false; }
    }
    heartbeat = received;
    return true;
  }

  boolean combatUnsafe(boolean ownerHit, boolean guideHit, boolean burning, float guideHealth) {
    if (ownerHit || burning) return true;
    if (paused && guarding) return !Float.isFinite(guideHealth) || guideHealth <= 8;
    return guideHit;
  }

  void observe(boolean waiting, boolean stationary) {
    if (!waiting || stationary) clientPaused = waiting;
    accepted = true;
  }

  // A construction acknowledgement is a movement barrier. The host can still be
  // airborne or coasting when the pause packet first arrives on the server.
  String transition() {
    if (!changePending || stopped != null || clientPaused != paused) return null;
    changePending = false;
    return paused ? "paused" : "resumed";
  }
}
