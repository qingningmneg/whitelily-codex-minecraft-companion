package io.github.whitelily.bridge;

import java.util.List;
import io.github.whitelily.bridge.JourneyTrace.Check;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.PointedDripstoneBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.DripstoneThickness;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

/** Sweep the player's width and head clearance, not just a line between two feet. */
final class JourneyGround implements JourneyPath.Ground {
  private final ClientLevel level;
  private final LocalPlayer player;
  private final double radius;
  private final JourneyTrace trace;

  JourneyGround(ClientLevel level, LocalPlayer player, JourneyTrace trace) {
    this.level = level;
    this.player = player;
    this.trace = trace;
    radius = player.getBbWidth() * .5;
  }

  private boolean reject(Check check) {
    trace.note(check);
    return false;
  }

  private boolean hazard(BlockState state) {
    return reject(!state.getFluidState().isEmpty() ? Check.FLUID
        : state.is(Blocks.POINTED_DRIPSTONE) ? Check.TIP : Check.HAZARD);
  }

  private static boolean unsafe(BlockState state) {
    return !state.getFluidState().isEmpty() || state.is(BlockTags.FIRE) || state.is(BlockTags.PORTALS)
        || state.is(BlockTags.CAMPFIRES) || state.is(Blocks.END_GATEWAY) || state.is(Blocks.POWDER_SNOW)
        || state.is(Blocks.MAGMA_BLOCK) || state.is(Blocks.CACTUS) || state.is(Blocks.POINTED_DRIPSTONE)
        || state.is(Blocks.WITHER_ROSE) || state.is(Blocks.SWEET_BERRY_BUSH)
        || state.is(Blocks.COBWEB) || state.is(Blocks.SCAFFOLDING) || state.is(Blocks.TNT);
  }

  static boolean crosses(AABB body, Vec3 delta, BlockPos cell) {
    return body.collidedAlongVector(delta, List.of(new AABB(cell)));
  }

  // This is an exit from an existing overlap with the *cell*, never a
  // permission to enter it. The actual spike shape must stay entirely clear.
  static boolean leavingEdge(AABB body, BlockPos feet, BlockPos cell, Vec3 motion,
                             Vec3 delta, List<AABB> shapes) {
    int dx = cell.getX() - feet.getX(), dz = cell.getZ() - feet.getZ();
    if (Math.abs(dx) + Math.abs(dz) != 1 || cell.getY() != feet.getY()
        || delta.y != 0 || delta.horizontalDistance() > .4 || shapes.isEmpty()
        || motion.horizontalDistance() > .06 || motion.x * dx + motion.z * dz > 0
        || delta.x * dx + delta.z * dz >= 0 || Math.abs(delta.x * dz - delta.z * dx) > .08) return false;
    var block = new AABB(cell);
    if (!body.intersects(block) || body.move(delta).intersects(block)) return false;
    var overlap = body.intersect(block);
    if ((dx == 0 ? overlap.getZsize() : overlap.getXsize()) > .16) return false;
    var sweep = body.expandTowards(delta);
    for (var shape : shapes) if (sweep.intersects(shape.move(cell))) return false;
    return true;
  }

  Vec3 retreatFromTip(Vec3 from, Vec3 guide) {
    var feet = BlockPos.containing(from);
    var base = feet.below();
    if (!player.onGround() || from.y != feet.getY() || !level.isLoaded(base)
        || !supported(from) || !level.getBlockState(base).isCollisionShapeFullBlock(level, base)) return null;
    var center = Vec3.atBottomCenterOf(feet);
    var delta = center.subtract(from);
    var body = player.getBoundingBox();
    var sweep = body.expandTowards(delta);
    var area = sweep.setMinY(from.y - .02);
    if (!level.getWorldBorder().isWithinBounds(area) || !level.noBlockCollision(player, sweep)
        || !clear(center, center) || !clear(center, guide)) return null;
    boolean found = false;
    for (var pos : BlockPos.betweenClosed(area)) {
      if (!level.isLoaded(pos)) return null;
      var state = level.getBlockState(pos);
      if (!unsafe(state)) continue;
      if (found || !state.is(Blocks.POINTED_DRIPSTONE) || !state.getFluidState().isEmpty()
          || state.getValue(PointedDripstoneBlock.TIP_DIRECTION) != Direction.UP
          || state.getValue(PointedDripstoneBlock.THICKNESS) != DripstoneThickness.TIP
          || !leavingEdge(body, feet, pos, player.getDeltaMovement(), delta,
              state.getCollisionShape(level, pos).toAabbs())) return null;
      found = true;
    }
    return found ? center : null;
  }

  private boolean safeVolume(AABB body, Vec3 delta) {
    var area = body.expandTowards(delta);
    if (!level.getWorldBorder().isWithinBounds(area)) return reject(Check.BORDER);
    for (var p : BlockPos.betweenClosed(area)) {
      if (!level.isLoaded(p)) return reject(Check.UNLOADED);
      var state = level.getBlockState(p);
      if (unsafe(state) && crosses(body, delta, p)) return hazard(state);
    }
    return true;
  }

  // A non-full supporting shape is possible on a path block, slab, or snow layer.
  @Override public boolean supported(Vec3 p) {
    BlockPos pos = BlockPos.containing(p.x, p.y - .02, p.z);
    if (!level.isLoaded(pos)) return reject(Check.UNLOADED);
    var state = level.getBlockState(pos);
    if (unsafe(state)) return hazard(state);
    var shape = state.getCollisionShape(level, pos);
    if (shape.isEmpty()) return false;
    if (Math.abs(p.y - pos.getY() - shape.max(Direction.Axis.Y)) < .001
        && state.isFaceSturdy(level, pos, Direction.UP)) return true;
    for (var box : shape.toAabbs()) {
      if (Math.abs(p.y - pos.getY() - box.maxY) < .001
          && box.move(pos).contains(p.x, p.y - .02, p.z)) return true;
    }
    return false;
  }

  // A jump can land on the final centimetre of a stair whose interpolated
  // footprint was missed. Accept only the support identified by vanilla for
  // this grounded player, never a guessed block somewhere below the feet.
  @Override public Vec3 supportingStep(Vec3 owner) {
    if (!player.onGround() || !owner.equals(player.position())) return null;
    var support = player.mainSupportingBlockPos.orElse(null);
    if (support == null || support.getY() + 1 != owner.y || !level.isLoaded(support)
        || !level.getBlockState(support).isCollisionShapeFullBlock(level, support)) return null;
    var center = Vec3.atBottomCenterOf(support.above());
    return supported(center) ? center : null;
  }

  @Override public boolean regain(Vec3 from, Vec3 contact, Vec3 to) {
    if (!player.onGround() || Math.abs(contact.x - from.x) >= radius
        || Math.abs(contact.z - from.z) >= radius || !supported(contact)
        || !clear(contact, to)) return false;
    // The body already covers the contact point. Check the entire inward
    // sweep, including the overhanging portion and the layer under the feet.
    var body = player.getBoundingBox().expandTowards(to.subtract(from));
    if (!level.noBlockCollision(player, body) || !safeVolume(body.setMinY(from.y - .02), Vec3.ZERO)) return false;
    trace.note(Check.EDGE_RETURN);
    return true;
  }

  @Override public boolean clear(Vec3 from, Vec3 to) {
    double rise = to.y - from.y;
    if (Math.abs(rise) > 1.01) return reject(Check.HEIGHT);
    if (!supported(to)) return reject(Check.NO_FLOOR);
    double low = Math.min(from.y, to.y), high = Math.max(from.y, to.y);
    // A three-block cave ceiling can trim the apex of a vanilla jump but still
    // leaves clearance for a one-block step and the player's standing body.
    double head = high + player.getBbHeight() + (rise > .6 ? .15 : 0);
    int steps = Math.max(1, (int) Math.ceil(from.subtract(to).horizontalDistance() * 5));
    if (steps > 48) return false;
    // A diagonal can graze a pointed dripstone between consecutive samples.
    // Sweep the actual width continuously, not the full enclosing rectangle:
    // its opposite corners can include hazards far outside the walked line.
    var volume = new AABB(from.x - radius, low - .02, from.z - radius,
        from.x + radius, head, from.z + radius);
    if (!safeVolume(volume, new Vec3(to.x - from.x, 0, to.z - from.z))) return false;
    boolean changed = false;
    for (int i = 0; i <= steps; ++i) {
      var at = from.lerp(to, (double)i / steps);
      var body = new AABB(at.x - radius, high + .001, at.z - radius,
          at.x + radius, head, at.z + radius);
      if (!level.noBlockCollision(player, body)) {
        boolean ceiling = rise > .6 && !level.noBlockCollision(player, body.setMinY(from.y + player.getBbHeight()));
        return reject(ceiling ? Check.LOW_CEILING : Check.WALL);
      }
      if (i == 0) continue;
      if (!changed && supported(new Vec3(at.x, from.y, at.z))) continue;
      if (!supported(new Vec3(at.x, to.y, at.z))) return reject(Check.GAP);
      changed = true;
    }
    return true;
  }
}
