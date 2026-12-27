package io.github.whitelily.bridge;

import io.github.whitelily.bridge.JourneyNetworking.Frame;
import io.github.whitelily.bridge.JourneyTrace.Check;
import io.github.whitelily.bridge.JourneyTrace.Stop;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientWorldEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayConnectionEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.ChatScreen;
import net.minecraft.client.gui.screens.inventory.AbstractContainerScreen;
import net.minecraft.client.gui.screens.inventory.CreativeModeInventoryScreen;
import net.minecraft.client.gui.screens.inventory.InventoryScreen;
import net.minecraft.client.player.ClientInput;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.player.Input;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.Vec2;
import net.minecraft.world.phys.Vec3;
import org.lwjgl.glfw.GLFW;

/** Integrated host only. Each movement tick uses the host's own vanilla physics and current yaw. */
public final class JourneyClient {
  private JourneyClient() {}

  private static Frame frame;
  private static JourneyPath path;
  private static Vec3 landing, progress, takeoff;
  private static int stalled;
  private static boolean close;
  private static boolean waiting;
  static final Component LEAD_HINT = Component.translatable("whitelily.journey.lead");
  static final Component WAIT_HINT = Component.translatable("whitelily.journey.wait");

  // Vanilla retains an action-bar message for 60 ticks. Only suppress our
  // own exact instance, never a player's or another mod's equivalent text.
  public static boolean expiredHint(Component message) {
    return (message == WAIT_HINT || message == LEAD_HINT)
        && (!active() || frame.link().paused != (message == WAIT_HINT));
  }

  public static boolean active() {
    var current = frame;
    return current != null && current == JourneyNetworking.current() && current.link().accepted
        && current.link().valid(System.nanoTime());
  }
  public static boolean holding() { return active() && close && !frame.link().paused; }
  public static boolean ownerLeft() { return active() && path.ownerLeft(); }
  public static int companionId() { return active() ? frame.guideId() : -1; }

  /** Called only for vanilla contact between two players, never for block collision or knockback. */
  public static boolean walkingTogether(Player a, Player b) {
    var current = JourneyNetworking.current();
    if (current == null || a.level() != b.level() || !a.isAlive() || !b.isAlive()
        || a.isRemoved() || b.isRemoved()) return false;
    if (a instanceof ServerPlayer first && b instanceof ServerPlayer second)
      return JourneyNetworking.walkingTogether(current, first, second);
    var mc = Minecraft.getInstance();
    if (!mc.isSameThread() || frame != current || mc.level == null || a.level() != mc.level
        || mc.player == null || mc.getSingleplayerServer() != current.server()
        || !current.owner().equals(mc.player.getUUID())
        || !current.dimension().equals(mc.level.dimension().location().toString())) return false;
    var guide = mc.level.getEntity(current.guideId());
    return guide != null && current.guide().equals(guide.getUUID())
        && current.link().paired(mc.player, guide, a, b, System.nanoTime()) && current.grant().isActive();
  }

  static void register() {
    ClientTickEvents.START_CLIENT_TICK.register(JourneyClient::tick);
    ClientWorldEvents.AFTER_CLIENT_WORLD_CHANGE.register((client, world) -> cancel(Stop.WORLD_CHANGED));
    ClientPlayConnectionEvents.DISCONNECT.register((connection, client) -> cancel(Stop.CLIENT_DISCONNECT));
  }

  private static void clear() {
    frame = null;
    path = null;
    landing = progress = takeoff = null;
    stalled = 0;
    close = waiting = false;
  }

  private static void stop(Frame current, String reason) {
    if (current != null && current.link().stopped == null) current.link().stopped = reason;
    clear();
  }

  private static void interrupt(Frame current, String reason, Stop why) {
    if (current != null && current.link().stopped == null) current.link().trace.interrupted(why);
    stop(current, reason);
  }

  private static void cancel(Stop why) { interrupt(JourneyNetworking.current(), "cancelled", why); }
  public static void cancel() { cancel(Stop.CANCELLED); }
  public static void focusLost() { cancel(Stop.FOCUS_LOST); }

  // A creative player's E screen installs a private picker menu on the client.
  // The server must still see the player's own inventory in every case.
  static Stop screenStop(Class<?> type, boolean personalMenu, boolean matchesMenu) {
    if (type == CreativeModeInventoryScreen.class && matchesMenu) return null;
    if (!personalMenu) return Stop.EXTERNAL_CONTAINER;
    if (type == null || type == ChatScreen.class || type == InventoryScreen.class && matchesMenu) return null;
    return AbstractContainerScreen.class.isAssignableFrom(type) ? Stop.EXTERNAL_CONTAINER : Stop.OTHER_SCREEN;
  }

  private static Stop blocked(Minecraft mc, LocalPlayer player) {
    if (mc.getOverlay() != null) return Stop.OVERLAY;
    if (mc.isPaused()) return Stop.GAME_PAUSED;
    if (OreReview.current() != null) return Stop.ORE_REVIEW;
    var screen = mc.screen;
    return screenStop(screen == null ? null : screen.getClass(), player.containerMenu == player.inventoryMenu,
        screen instanceof AbstractContainerScreen<?> container && container.getMenu() == player.containerMenu);
  }

  // Raw key and mouse events belong to the open screen, including Escape
  // closing it. Keep the separate check for real avatar controls in steer().
  static Stop controlStop(boolean screen, boolean escape, boolean movement, boolean attack, boolean use) {
    if (screen) return null;
    if (escape) return Stop.ESCAPE;
    if (movement) return Stop.MOVEMENT;
    if (attack) return Stop.ATTACK;
    return use ? Stop.USE_ITEM : null;
  }

  private static Vec2 unsafe(Frame current, Stop why) {
    current.link().trace.warn(why);
    stop(current, "unsafe");
    return null;
  }

  public static void key(long window, int key, int scan, int action) {
    if (JourneyNetworking.current() == null || action != GLFW.GLFW_PRESS) return;
    var mc = Minecraft.getInstance();
    if (window != mc.getWindow().getWindow()) return;
    var o = mc.options;
    var why = controlStop(mc.screen != null, key == GLFW.GLFW_KEY_ESCAPE, o.keyUp.matches(key, scan)
        || o.keyDown.matches(key, scan) || o.keyLeft.matches(key, scan) || o.keyRight.matches(key, scan)
        || o.keyJump.matches(key, scan) || o.keyShift.matches(key, scan) || o.keySprint.matches(key, scan),
        o.keyAttack.matches(key, scan), o.keyUse.matches(key, scan));
    if (why != null) cancel(why);
  }

  public static void button(long window, int button, int action) {
    if (JourneyNetworking.current() == null || action != GLFW.GLFW_PRESS) return;
    var mc = Minecraft.getInstance();
    if (window != mc.getWindow().getWindow()) return;
    var why = controlStop(mc.screen != null, false, false,
        mc.options.keyAttack.matchesMouse(button), mc.options.keyUse.matchesMouse(button));
    if (why != null) cancel(why);
  }

  private static void tick(Minecraft mc) {
    var current = JourneyNetworking.current();
    if (current != frame) clear();
    if (current == null) return;
    if (current.link().stopped != null) { clear(); return; }
    if (!current.link().valid(System.nanoTime())) { interrupt(current, "timeout", Stop.LEASE_TIMEOUT); return; }
    var player = mc.player;
    if (mc.level == null || player == null || player != mc.getCameraEntity()
        || mc.getSingleplayerServer() != current.server() || !current.grant().isActive()
        || !current.owner().equals(player.getUUID())
        || !current.dimension().equals(mc.level.dimension().location().toString())
        || !player.isAlive() || player.isRemoved()) {
      interrupt(current, "lost", Stop.PLAYER_LOST); return;
    }
    var why = blocked(mc, player);
    if (why != null) { interrupt(current, "cancelled", why); return; }
    if (frame == null) {
      frame = current;
      path = new JourneyPath();
    }
  }

  public static Vec2 steer(ClientInput input) {
    var current = frame;
    if (current == null || current != JourneyNetworking.current()) return null;
    var mc = Minecraft.getInstance();
    var player = mc.player;
    if (player == null || player.input != input || mc.level == null) return null;
    if (!current.link().valid(System.nanoTime()) || !current.grant().isActive()) return null;
    var why = blocked(mc, player);
    // Vanilla has already routed screen events and rebuilt the avatar input.
    // Never mask genuine movement from a controller or another input mod.
    if (why == null) why = controlStop(false, false,
        !Input.EMPTY.equals(input.keyPresses) || input.getMoveVector().lengthSquared() > 0,
        mc.options.keyAttack.isDown(), mc.options.keyUse.isDown() || player.isUsingItem());
    if (why != null) { interrupt(current, "cancelled", why); return null; }
    try {
      if (!(mc.level.getEntity(current.guideId()) instanceof Player guide) || !guide.isAlive()
          || !guide.getUUID().equals(current.guide())) {
        interrupt(current, "lost", Stop.GUIDE_LOST); return null;
      }
      if (guide.distanceToSqr(player) > 81) {
        interrupt(current, "lost", Stop.TOO_FAR); return null;
      }
      var trace = current.link().trace;
      trace.begin(player.onGround(), player.horizontalCollision,
          player.verticalCollision && !player.verticalCollisionBelow);
      if (guide.isInWater() || guide.isInLava() || player.isInWater() || player.isInLava())
        return unsafe(current, Stop.LIQUID);
      if (guide.isOnFire() || player.isOnFire()) return unsafe(current, Stop.BURNING);
      if (player.hurtTime > 0) return unsafe(current, Stop.HURT);
      if (guide.isPassenger()
          || player.isPassenger() || player.isSleeping() || player.isSpectator() || player.getAbilities().flying
          || player.isFallFlying() || player.onClimbable()) return unsafe(current, Stop.PLAYER_STATE);
      if (player.fallDistance > 1.1 && !JourneyPath.returningFromStep(takeoff, landing,
            player.position(), player.getDeltaMovement(), player.fallDistance, new JourneyGround(mc.level, player, trace)))
        return unsafe(current, Stop.FALLING);
      close = guide.distanceToSqr(player) <= 1.85 * 1.85;
      if (!current.link().accepted || waiting != current.link().paused) {
        waiting = current.link().paused;
        player.displayClientMessage(waiting ? WAIT_HINT : LEAD_HINT, true);
      }
      if (waiting) {
        trace.note(Check.WAIT);
        landing = progress = takeoff = null;
        stalled = 0;
        current.link().observe(true, player.onGround() && player.getDeltaMovement().horizontalDistance() < .02);
        return null;
      }
      Vec2 guided = follow(mc, player, guide);
      if (frame == current) current.link().observe(false, false);
      return guided;
    } catch (RuntimeException error) {
      return unsafe(current, Stop.CLIENT_ERROR);
    }
  }

  private static Vec2 follow(Minecraft mc, LocalPlayer player, Player guide) {
    var trace = frame.link().trace;
    var floor = new JourneyGround(mc.level, player, trace);
    Vec3 here = player.position();
    if (player.onGround()) {
      takeoff = null;
      // A remote entity's interpolated onGround flag can disagree with its rendered feet.
      Vec3 there = guide.position();
      boolean landed = floor.supported(there);
      if (!landed) trace.note(Check.GUIDE_OFF_GROUND);
      if (!floor.supported(here)) trace.note(Check.FOOT_OVER_EDGE);
      landing = path.next(here, there, landed, floor);
      if (landing == null && close && landed) {
        landing = floor.retreatFromTip(here, there);
        if (landing != null) trace.note(Check.TIP_RETURN);
      }
      if (landing == null) return unsafe(frame, floor.supported(here) ? Stop.NO_LANDING : Stop.SUPPORT_LOST);
    } else if (landing != null && !floor.supported(landing)) {
      return unsafe(frame, Stop.AIR_SUPPORT_LOST);
    }
    if (landing == null) return null;
    Vec3 delta = landing.subtract(here);
    if (delta.horizontalDistance() < .1) {
      trace.note(Check.WAIT);
      progress = null;
      stalled = 0;
      return null;
    }
    trace.note(delta.y > .6 ? Check.STEP_UP : delta.y < -.6 ? Check.STEP_DOWN : Check.WALK);
    if (progress == null || here.distanceToSqr(progress) >= .09) {
      progress = here;
      stalled = 0;
    } else if (++stalled > 32) {
      return unsafe(frame, trace.stalled());
    }

    // Account for residual horizontal velocity when approaching a corner or stopping.
    var intent = delta.subtract(player.getDeltaMovement().scale(1.15));
    double scale = 1.0 / Math.max(.32, intent.horizontalDistance());
    if (JourneyPath.narrowDrop(here, landing, floor)) {
      trace.note(Check.BRAKING);
      scale *= .30;
    }
    var move = JourneyPath.project(intent.x * scale, intent.z * scale, player.getYRot());
    boolean jump = player.onGround() && JourneyPath.jumpNow(delta, player.horizontalCollision);
    if (!frame.link().paused && frame.link().stopped == null && frame == JourneyNetworking.current()) {
      if (jump && floor.supported(here)) takeoff = here;
      player.input.keyPresses = new Input(move.y > .2, move.y < -.2, move.x > .2, move.x < -.2, jump, false, false);
      return move;
    }
    return null;
  }
}
