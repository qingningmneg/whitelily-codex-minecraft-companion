package io.github.whitelily.bridge;

import java.util.ArrayDeque;
import net.minecraft.world.phys.Vec2;
import net.minecraft.world.phys.Vec3;

/** Short, client-observed trail. Never invent a destination beyond the guide's footsteps. */
final class JourneyPath {
  @FunctionalInterface
  interface Ground {
    boolean clear(Vec3 from, Vec3 to);
    default boolean supported(Vec3 at) { return true; }
    default boolean regain(Vec3 from, Vec3 contact, Vec3 to) { return false; }
    default Vec3 supportingStep(Vec3 owner) { return null; }
  }

  private final ArrayDeque<Vec3> trail = new ArrayDeque<>();
  private Vec3 left;
  private boolean ownerLeft;
  boolean ownerLeft() { return ownerLeft; }

  static Vec2 project(double x, double z, float yaw) {
    double angle = Math.toRadians(yaw);
    double cos = Math.cos(angle), sin = Math.sin(angle);
    return new Vec2((float)(x * cos + z * sin), (float)(z * cos - x * sin));
  }

  // On a three-block ceiling an early jump hits the wall on the way down.
  // Keep walking until the stair is close enough, even from a standstill.
  static boolean jumpNow(Vec3 delta, boolean collision) {
    return delta.y > .6 && (delta.horizontalDistance() < 1.2 || collision);
  }

  // The raised sweep can be clear even though the player's shoulder will
  // hit an adjacent stair before takeoff. Keep the guide's low footprints
  // until the 0.6-wide body is inside the one-block approach lane.
  private static boolean cutsAcrossStair(Vec3 owner, Vec3 step) {
    if (step.y - owner.y <= .6) return false;
    double dx = Math.abs(Math.floor(step.x) - Math.floor(owner.x));
    double dz = Math.abs(Math.floor(step.z) - Math.floor(owner.z));
    return dx == 2 && dz <= 1 && Math.abs(owner.z - (Math.floor(step.z) + .5)) > .2
        || dz == 2 && dx <= 1 && Math.abs(owner.x - (Math.floor(step.x) + .5)) > .2;
  }

  // Walking off a stair carries momentum for several ticks. Brake before
  // crossing the lip if even a small overrun would leave safe ground.
  static boolean narrowDrop(Vec3 here, Vec3 landing, Ground floor) {
    double drop = here.y - landing.y;
    if (drop <= .01 || drop > 1.01) return false;
    var delta = landing.subtract(here).multiply(1, 0, 1);
    double distance = delta.horizontalDistance();
    return distance > .1 && distance <= 1.05
        && !floor.clear(landing, landing.add(delta.scale(.35 / distance)));
  }

  // Vanilla measures a fall from the jump apex. A missed step can therefore
  // report 1.25 blocks of fall even when returning to the takeoff floor.
  static boolean returningFromStep(Vec3 start, Vec3 landing, Vec3 here, Vec3 velocity,
                                   double fall, Ground floor) {
    if (start == null || landing == null || landing.y - start.y <= .6
        || landing.y - start.y > 1.01 || fall > 1.27 || velocity.y >= 0
        || here.y < start.y || here.y - start.y > .18 || here.y + velocity.y > start.y) return false;
    var below = new Vec3(here.x, start.y, here.z);
    var next = below.add(velocity.x, 0, velocity.z);
    return floor.supported(below) && floor.supported(next) && floor.clear(below, next);
  }

  private static Vec3 inset(Vec3 owner, Vec3 step, double margin) {
    double x = Math.floor(step.x), z = Math.floor(step.z);
    return new Vec3(Math.clamp(owner.x, x + margin, x + 1 - margin), owner.y,
        Math.clamp(owner.z, z + margin, z + 1 - margin));
  }

  // Two players on a stair can push one another past the lip. The host may
  // still be grounded by the edge of their body. Only retrace a recorded
  // footprint or return to the actual full block already supporting the body.
  private static Vec3 inward(Vec3 owner, Vec3 step, Ground floor) {
    if (step == null || Math.abs(step.y - owner.y) >= .001 || !floor.supported(step)) return null;
    var contact = inset(owner, step, .002);
    if (Math.abs(contact.x - owner.x) >= .3 || Math.abs(contact.z - owner.z) >= .3) return null;
    var inside = inset(owner, step, .2);
    return floor.regain(owner, contact, inside) ? inside : null;
  }

  private Vec3 regainFooting(Vec3 owner, Ground floor) {
    var iter = trail.descendingIterator();
    while (iter.hasNext()) {
      var inside = inward(owner, iter.next(), floor);
      if (inside != null) return inside;
    }
    return inward(owner, floor.supportingStep(owner), floor);
  }

  // A guide can turn and jump between two rendered grounded samples. Never
  // cut the inside corner. Align on the host's current level first, checking
  // both legs against the actual floor and full body clearance.
  private static Vec3 approachCorner(Vec3 owner, Vec3 step, Ground floor) {
    double height = Math.abs(step.y - owner.y);
    if (height > 1.01) return null;
    double x = Math.floor(owner.x), z = Math.floor(owner.z);
    double tx = Math.floor(step.x), tz = Math.floor(step.z);
    // The last interpolated low footprint can be consumed just before the
    // foot crosses a cell boundary. Walk to the aligned middle tile before
    // jumping, but only after validating both the flat and rising sweeps.
    if (step.y - owner.y > .6 && ((tx == x && Math.abs(tz - z) == 2)
        || (tz == z && Math.abs(tx - x) == 2))) {
      var middle = new Vec3((x + tx + 1) * .5, owner.y, (z + tz + 1) * .5);
      if (floor.supported(middle) && floor.clear(owner, middle) && floor.clear(middle, step))
        return middle;
      return null;
    }
    if (Math.abs(tx - x) > 1 || Math.abs(tz - z) > 1) return null;
    // A shoulder can catch the inside of a mined tunnel. Start by aligning
    // on the current tile. If the footprint hugs the next corner, the turn
    // may only fit on its own adjacent tile. Never cut across a diagonal.
    if (height <= .6) {
      if (height >= .001 || Math.abs(tx - x) + Math.abs(tz - z) > 1) return null;
      var center = new Vec3(x + .5, owner.y, z + .5);
      if (owner.distanceToSqr(center) > .01 && floor.supported(center)
          && floor.clear(owner, center) && floor.clear(center, step)) return center;
      if (tx == x && tz == z) return null;
      var turn = new Vec3(tx + .5, owner.y, tz + .5);
      return owner.distanceToSqr(turn) > .01 && floor.supported(turn)
          && floor.clear(owner, turn) && floor.clear(turn, step) ? turn : null;
    }
    for (var bend : new Vec3[]{new Vec3(x + .5, owner.y, tz + .5),
                                new Vec3(tx + .5, owner.y, z + .5)}) {
      if (owner.distanceToSqr(bend) <= .01 || !floor.supported(bend)) continue;
      if (floor.clear(owner, bend) && floor.clear(bend, step)) return bend;
    }
    return null;
  }

  // null means stop. Holding still is represented by the current position.
  Vec3 next(Vec3 owner, Vec3 guide, boolean landed, Ground floor) {
    Vec3 last = trail.peekLast();
    // A 0.6-wide body only has 0.2 blocks of lateral clearance in a tunnel.
    // Sample more densely than that or the corner itself can disappear.
    if (landed && (last == null || last.distanceToSqr(guide) >= .0144)) {
      if (last != null) {
        var delta = guide.subtract(last);
        if (delta.horizontalDistance() >= .12) {
          Vec3 normal = new Vec3(delta.z, 0, -delta.x).normalize();
          if (left == null || normal.dot(left) < .5) ownerLeft = normal.dot(owner.subtract(guide)) >= 0;
          left = normal;
        }
      }
      trail.addLast(guide);
      if (trail.size() > 80) trail.removeFirst();
    }
    if (trail.isEmpty()) return owner;
    Vec3 end = trail.getLast();
    if (!floor.supported(owner)) {
      // A normal descent briefly leaves the centre past the upper lip.
      // Finish the verified step down instead of steering back onto it.
      if (end.y < owner.y && owner.y - end.y <= 1.01 && floor.clear(owner, end)) return end;
      return regainFooting(owner, floor);
    }
    if (left != null && landed && Math.abs(guide.y - owner.y) < .1) {
      Vec3 forward = new Vec3(-left.z, 0, left.x);
      double lane = ownerLeft ? 1 : -1;
      double lateral = owner.subtract(guide).dot(left);
      Vec3 side = guide.add(left.scale(lane));
      // Leave the side lane *before* it disappears. Do not fan out again until
      // the host's own cross-section has cleared the bridge too.
      if (owner.distanceToSqr(guide) < 9 && floor.clear(guide, side)
          && floor.clear(side, side.add(forward.scale(1.4)))
          && floor.clear(owner, owner.add(left.scale(lane - lateral)))
          && floor.clear(owner, side)) {
        while (trail.size() > 1) trail.removeFirst();
        return side;
      }
      // A radial offset would leave the host on the lip of the hole. Aim along
      // the guide's centerline instead, checking both legs of the turn.
      if (Math.abs(lateral) > .12) {
        Vec3 behind = guide.subtract(forward.scale(.95));
        if (floor.clear(owner, behind) && floor.clear(behind, guide)) return behind;
      }
    }
    if (Math.abs(owner.y - end.y) < .1 && owner.distanceToSqr(end) <= 1) return owner;

    // Prefer the farthest safe shortcut, but don't walk backwards to an old footprint.
    while (trail.size() > 1 && trail.getFirst().distanceToSqr(owner) < .01) trail.removeFirst();
    var iter = trail.descendingIterator();
    while (iter.hasNext()) {
      Vec3 step = iter.next();
      if (step != trail.getFirst() && cutsAcrossStair(owner, step)) continue;
      if (Math.abs(step.y - owner.y) > 1.01 || !floor.clear(owner, step)) continue;
      while (trail.getFirst() != step) trail.removeFirst();
      if (landed && step == end && Math.abs(step.y - owner.y) < .1) {
        return step.add(owner.subtract(step).normalize().scale(.82));
      }
      return step;
    }
    return approachCorner(owner, trail.getFirst(), floor);
  }
}
