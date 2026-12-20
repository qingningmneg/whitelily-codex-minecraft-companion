package io.github.whitelily.bridge.mixin;

import io.github.whitelily.bridge.OreFreeze;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.level.ServerPlayerGameMode;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;

@Mixin(ServerPlayerGameMode.class)
public abstract class OreFreezeGameModeMixin implements OreFreeze.BreakState {
  @Shadow @Final protected ServerPlayer player;
  @Shadow protected ServerLevel level;
  @Shadow private boolean isDestroyingBlock;
  @Shadow private BlockPos destroyPos;
  @Shadow private boolean hasDelayedDestroy;
  @Shadow private BlockPos delayedDestroyPos;
  @Shadow private int lastSentState;

  @Override
  public void whitelily$cancelBreak() {
    // STOP_DESTROY_BLOCK can already have queued a future destroy. Abandon
    // both vanilla paths so a new input is necessary after the preview.
    if (isDestroyingBlock) level.destroyBlockProgress(player.getId(), destroyPos, -1);
    if (hasDelayedDestroy) level.destroyBlockProgress(player.getId(), delayedDestroyPos, -1);
    isDestroyingBlock = false;
    hasDelayedDestroy = false;
    lastSentState = -1;
  }
}
