package io.github.whitelily.bridge;

import io.github.whitelily.bridge.ConnectionEvidenceGrants.Grant;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.Registries;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.StructureTags;
import net.minecraft.world.level.levelgen.structure.placement.RandomSpreadStructurePlacement;

/** Vanilla structure queries stay on the server thread, one placement cell per tick. */
final class VillageLookup {
  final ServerPlayer owner, guide;
  final ServerLevel level;
  final Grant grant;
  final String id;
  private final BlockPos origin;
  private final long started;
  private int spacing;
  private int index;
  private BlockPos nearest;
  private String result;

  VillageLookup(ServerPlayer owner, ServerPlayer guide, Grant grant, String id, long now) {
    this.owner = owner;
    this.guide = guide;
    this.grant = grant;
    this.id = id;
    level = owner.serverLevel();
    origin = owner.blockPosition().atY(0);
    started = now;
  }

  boolean cooling(long now) { return now - started < 20_000_000_000L; }
  boolean done() { return result != null; }
  void complete(String reply) { result = reply; }
  String cached(ServerPlayer host, Grant source) {
    return result != null && grant == source && owner == host && level == host.serverLevel()
        && origin.distSqr(host.blockPosition().atY(0)) <= 32 * 32 ? result : "busy";
  }

  // Index 0 is the owner's placement cell, 1..8 are the surrounding ring, 9..24 the next.
  static BlockPos cell(BlockPos origin, int spacing, int index) {
    if (index == 0) return origin;
    int radius = index <= 8 ? 1 : 2;
    int edge = radius * 2;
    int offset = index - (radius == 1 ? 1 : 9);
    int d = offset % edge - radius;
    return switch (offset / edge) {
      case 0 -> origin.offset(d * spacing, 0, -radius * spacing);
      case 1 -> origin.offset(radius * spacing, 0, d * spacing);
      case 2 -> origin.offset(-d * spacing, 0, radius * spacing);
      case 3 -> origin.offset(-radius * spacing, 0, -d * spacing);
      default -> throw new IllegalArgumentException("outside search area");
    };
  }

  private int spacing() {
    var village = level.registryAccess().lookupOrThrow(Registries.STRUCTURE).get(StructureTags.VILLAGE);
    if (village.isEmpty()) return 0;
    var generator = level.getChunkSource().getGeneratorState();
    int stride = 0;
    for (var structure : village.get()) {
      for (var placement : generator.getPlacementsForStructure(structure)) {
        if (!(placement instanceof RandomSpreadStructurePlacement grid) || grid.spacing() > 64
            || (stride != 0 && grid.spacing() != stride)) return 0;
        stride = grid.spacing();
      }
    }
    return stride * 16;
  }

  String poll(long now) {
    if (now - started >= 4_000_000_000L) return "busy";
    try {
      if (index == 0) {
        spacing = spacing();
        if (spacing == 0) return "unsupported";
      }
      BlockPos query = cell(origin, spacing, index++);
      var hit = level.findNearestMapStructure(StructureTags.VILLAGE, query, 0, false);
      if (hit != null && level.getWorldBorder().isWithinBounds(hit)) {
        hit = hit.atY(0);
        if (nearest == null || origin.distSqr(hit) < origin.distSqr(nearest)) nearest = hit;
      }
      if (index < 25 && (index < 9 || nearest == null || origin.distSqr(nearest) > spacing * spacing))
        return null;
      return nearest == null ? "missing" : "village|" + nearest.getX() + "|" + nearest.getZ();
    } catch (RuntimeException error) {
      com.mojang.logging.LogUtils.getLogger().warn("Village lookup stopped ({})", error.getClass().getSimpleName());
      return "unsupported";
    }
  }
}
