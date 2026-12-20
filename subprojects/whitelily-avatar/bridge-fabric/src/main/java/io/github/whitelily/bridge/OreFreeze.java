package io.github.whitelily.bridge;

import java.lang.ref.WeakReference;
import net.minecraft.network.protocol.Packet;
import net.minecraft.network.protocol.game.*;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.ServerTickRateManager;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import net.minecraft.util.Mth;
import net.minecraft.world.entity.player.Input;
import net.minecraft.world.phys.Vec3;

/**
 * Temporary ownership of vanilla simulation freeze for the published integrated
 * world. The protocol owns the batch, authorization, deadlines and final decision.
 * No server thread sleeps, no game rules or player abilities are changed.
 */
public final class OreFreeze {
  private OreFreeze() {}

  public interface ListenerState {
    boolean whitelily$positionPending();
  }

  public interface BreakState {
    void whitelily$cancelBreak();
  }

  // One integrated world is published in this client. The packet filter on
  // Netty only consults the two captured identities and the volatile lease.
  private static volatile Hold current;
  private static volatile Recovery recovery;
  private static final ThreadLocal<String> failure = ThreadLocal.withInitial(() -> "unsafe");

  public static String reason() {
    return failure.get();
  }

  public static synchronized boolean acquire(MinecraftServer server, ServerPlayer owner,
      ServerPlayer companion) {
    failure.set("unsafe");
    if (server == null || !server.isSameThread() || server.isDedicatedServer()) return false;
    ServerTickRateManager rate = server.tickRateManager();
    if (current != null || !normal(rate) || server.isPaused()) {
      failure.set("busy");
      return false;
    }
    if (owner == null || companion == null || owner == companion
        || owner.serverLevel() != companion.serverLevel()
        || !server.isSingleplayerOwner(owner.getGameProfile())
        || !safe(server, owner) || !safe(server, companion)) return false;

    Hold hold = new Hold(server, rate, new Anchor(owner), new Anchor(companion));
    recovery = null;
    current = hold;
    boolean committed = false;
    try {
      rate.setFrozen(true);
      // setFrozen broadcasts to clients but vanilla caches runsNormally until
      // the next tick. Latch the freeze now, without advancing any world.
      if (!hold.claim.owned() || !rate.isFrozen() || rate.isSteppingForward()) return false;
      rate.tick();
      hold.owner.halt();
      hold.companion.halt();
      committed = active(server);
      return committed;
    } finally {
      if (!committed && current == hold) release(server);
    }
  }

  public static boolean active(MinecraftServer server) {
    Hold hold = current;
    return hold != null && hold.server == server && server.isSameThread()
        && hold.claim.owned() && hold.rate == server.tickRateManager()
        && hold.rate.isFrozen() && !hold.rate.runsNormally() && standardClock(hold.rate)
        && !server.isPaused() && hold.owner.unchanged(server) && hold.companion.unchanged(server);
  }

  public static synchronized void release(MinecraftServer server) {
    Hold hold = current;
    if (hold == null || hold.server != server || !server.isSameThread()) return;
    current = null;
    if (!hold.claim.mayRelease() || hold.rate != server.tickRateManager() || !hold.rate.isFrozen()) return;
    // Drop our guard before broadcasting. A later external freeze, even if it
    // writes 'true' again, belongs to that caller and must survive cleanup.
    hold.rate.setFrozen(false);
    recovery = new Recovery(new WeakReference<>(server), server.getTickCount(),
        server.overworld().getGameTime());
    hold.owner.resync();
    hold.companion.resync();
  }

  public static boolean resumed(MinecraftServer server) {
    Recovery after = recovery;
    return server != null && server.isSameThread() && current == null && after != null
        && after.server.get() == server && !server.isPaused() && normal(server.tickRateManager())
        && after.tick != server.getTickCount() && server.overworld().getGameTime() > after.gameTime;
  }

  private static boolean standardClock(ServerTickRateManager rate) {
    return rate.tickrate() == 20.0F && !rate.isSteppingForward() && !rate.isSprinting();
  }

  static boolean normal(ServerTickRateManager rate) {
    return standardClock(rate) && !rate.isFrozen() && rate.runsNormally();
  }

  private static boolean safe(MinecraftServer server, ServerPlayer player) {
    return player.server == server && player.connection instanceof ListenerState listener
        && player.connection.player == player && player.connection.isAcceptingMessages()
        && !listener.whitelily$positionPending() && player.gameMode instanceof BreakState
        && player.isAlive() && !player.isRemoved() && player.hasClientLoaded()
        && !player.isChangingDimension() && !player.isPassenger() && !player.isVehicle()
        && !player.isSleeping() && !player.isSpectator() && player.getCamera() == player
        && !player.getAbilities().flying && !player.isFallFlying() && !player.isAutoSpinAttack()
        && player.onGround() && player.fallDistance <= 0 && !player.isSwimming()
        && !player.isInLava() && !player.isUsingItem()
        && player.containerMenu == player.inventoryMenu && player.inventoryMenu.getCarried().isEmpty();
  }

  private record Anchor(ServerPlayer player, ServerGamePacketListenerImpl listener,
      ServerLevel level, Vec3 position) {
    Anchor(ServerPlayer player) {
      this(player, player.connection, player.serverLevel(), player.position());
    }

    boolean unchanged(MinecraftServer server) {
      return player.connection == listener && player.serverLevel() == level
          && player.position().equals(position) && safe(server, player);
    }

    void halt() {
      ((BreakState) player.gameMode).whitelily$cancelBreak();
      player.setLastClientInput(Input.EMPTY);
      player.setKnownMovement(Vec3.ZERO);
    }

    void resync() {
      if (player.connection != listener || listener.player != player || !listener.isAcceptingMessages()
          || player.isRemoved() || player.serverLevel() != level || !player.position().equals(position)) return;
      player.setLastClientInput(Input.EMPTY);
      player.setSprinting(false);
      player.setShiftKeyDown(false);
      listener.send(new ClientboundSetHeldSlotPacket(player.getInventory().getSelectedSlot()));
      player.containerMenu.sendAllDataToRemote();
    }
  }

  private record Recovery(WeakReference<MinecraftServer> server, int tick, long gameTime) {}

  private record Hold(MinecraftServer server, ServerTickRateManager rate, Anchor owner,
      Anchor companion, Claim claim) {
    Hold(MinecraftServer server, ServerTickRateManager rate, Anchor owner, Anchor companion) {
      this(server, rate, owner, companion, new Claim());
    }

    boolean contains(ServerPlayer player) {
      return claim.owned() && (player == owner.player || player == companion.player);
    }
  }

  // Exactly the first, synchronous setFrozen(true) belongs to acquire.
  // Observing *another* write permanently revokes the right to unfreeze.
  static final class Claim {
    private enum State { REQUESTED, OWNED, LOST }
    private volatile State state = State.REQUESTED;

    void observe(boolean serverThread, boolean frozen) {
      state = state == State.REQUESTED && serverThread && frozen ? State.OWNED : State.LOST;
    }

    boolean owned() {
      return state == State.OWNED;
    }

    // If a required observer was not installed, fail admission and immediately
    // roll back our own attempted write. Never roll back a subsequent write.
    boolean mayRelease() {
      return state != State.LOST;
    }
  }

  public static void observeFreeze(ServerTickRateManager rate, boolean frozen) {
    Hold hold = current;
    if (hold != null && hold.rate == rate) hold.claim.observe(hold.server.isSameThread(), frozen);
  }

  public static void yieldClock(ServerTickRateManager rate) {
    Hold hold = current;
    if (hold != null && hold.rate == rate && hold.server.isSameThread()) release(hold.server);
  }

  public static boolean guards(ServerPlayer player) {
    Hold hold = current;
    return hold != null && hold.contains(player);
  }

  public static boolean consume(ServerPlayer player, Packet<?> packet) {
    Hold hold = current;
    if (hold == null || !hold.contains(player)) return false;
    if (packet instanceof ServerboundMovePlayerPacket move) {
      if (player == hold.owner.player && move.hasRotation()) {
        float yaw = move.getYRot(0);
        float pitch = move.getXRot(0);
        if (Float.isFinite(yaw) && Float.isFinite(pitch)) {
          hold.server.execute(() -> {
            if (current != hold || !hold.contains(player)) return;
            player.setYRot(Mth.wrapDegrees(yaw));
            player.setXRot(Mth.clamp(pitch, -90.0F, 90.0F));
            player.setYHeadRot(player.getYRot());
          });
        }
      }
      return true;
    }
    // Acknowledge predictions without executing them, otherwise the client
    // can retain a ghost block after a click in flight when the hold began.
    if (packet instanceof ServerboundPlayerActionPacket action) {
      acknowledge(hold, player, action.getSequence());
      return true;
    }
    if (packet instanceof ServerboundUseItemOnPacket use) {
      acknowledge(hold, player, use.getSequence());
      return true;
    }
    if (packet instanceof ServerboundUseItemPacket use) {
      acknowledge(hold, player, use.getSequence());
      return true;
    }
    return gameplayInput(packet);
  }

  private static void acknowledge(Hold hold, ServerPlayer player, int sequence) {
    if (sequence < 0) return;
    Anchor anchor = player == hold.owner.player ? hold.owner : hold.companion;
    hold.server.execute(() -> {
      if (player.connection == anchor.listener && anchor.listener.player == player
          && anchor.listener.isAcceptingMessages()) anchor.listener.ackBlockChangesUpTo(sequence);
    });
  }

  static boolean gameplayInput(Packet<?> packet) {
    // Keep control, teleport acknowledgements, chat including signed chat,
    // admin commands, chunk traffic, keepalives and custom payloads flowing.
    return packet instanceof ServerboundPlayerInputPacket
        || packet instanceof ServerboundPlayerCommandPacket
        || packet instanceof ServerboundPlayerAbilitiesPacket
        || packet instanceof ServerboundInteractPacket
        || packet instanceof ServerboundSwingPacket
        || packet instanceof ServerboundClientTickEndPacket
        || packet instanceof ServerboundMoveVehiclePacket
        || packet instanceof ServerboundPaddleBoatPacket
        || packet instanceof ServerboundTeleportToEntityPacket
        || packet instanceof ServerboundSetCarriedItemPacket
        || packet instanceof ServerboundSetCreativeModeSlotPacket
        || packet instanceof ServerboundPickItemFromBlockPacket
        || packet instanceof ServerboundPickItemFromEntityPacket
        || packet instanceof ServerboundSelectBundleItemPacket
        || packet instanceof ServerboundContainerClickPacket
        || packet instanceof ServerboundContainerButtonClickPacket
        || packet instanceof ServerboundContainerSlotStateChangedPacket
        || packet instanceof ServerboundContainerClosePacket
        || packet instanceof ServerboundPlaceRecipePacket
        || packet instanceof ServerboundRenameItemPacket
        || packet instanceof ServerboundSelectTradePacket
        || packet instanceof ServerboundEditBookPacket
        || packet instanceof ServerboundSignUpdatePacket
        || packet instanceof ServerboundSetBeaconPacket
        || packet instanceof ServerboundSetCommandBlockPacket
        || packet instanceof ServerboundSetCommandMinecartPacket
        || packet instanceof ServerboundSetStructureBlockPacket
        || packet instanceof ServerboundSetJigsawBlockPacket
        || packet instanceof ServerboundJigsawGeneratePacket
        || packet instanceof ServerboundSetTestBlockPacket
        || packet instanceof ServerboundTestInstanceBlockActionPacket
        || packet instanceof ServerboundChangeDifficultyPacket
        || packet instanceof ServerboundLockDifficultyPacket;
  }
}
