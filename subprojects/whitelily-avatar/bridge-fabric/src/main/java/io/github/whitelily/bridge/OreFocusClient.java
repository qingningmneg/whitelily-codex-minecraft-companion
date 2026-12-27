package io.github.whitelily.bridge;

import com.mojang.blaze3d.platform.InputConstants;
import io.github.whitelily.bridge.OreReview.Frame;
import java.util.HashSet;
import java.util.Set;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientWorldEvents;
import net.fabricmc.fabric.api.client.keybinding.v1.KeyBindingHelper;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayConnectionEvents;
import net.fabricmc.fabric.api.client.rendering.v1.WorldRenderContext;
import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.gui.screens.ChatScreen;
import net.minecraft.client.gui.screens.PauseScreen;
import net.minecraft.network.protocol.game.ServerboundMovePlayerPacket;
import net.minecraft.world.phys.Vec3;
import org.joml.Matrix4f;
import org.lwjgl.glfw.GLFW;

/** Client-thread controls for an integrated-server review. No input here can approve mining. */
public final class OreFocusClient {
  public record Status(boolean active, boolean paused, boolean ready, boolean focused,
      boolean compare, int selected, int count, long frames) {}
  record Camera(Frame review, Vec3 eye, Matrix4f rotation, Matrix4f projection) {}

  private static final Status OFF = new Status(false, false, false, false, false, 0, 0, 0);
  private static volatile Status status = OFF;
  private static final Set<Integer> heldKeys = new HashSet<>();
  private static Frame active;
  private static Camera camera;
  private static boolean held;
  private static boolean switchedAway;
  private static float yaw;
  private static float pitch;
  private static int selected;
  private static long frames;

  static final KeyMapping COMPARE = binding("compare", GLFW.GLFW_KEY_V);
  static final KeyMapping PREVIOUS = binding("previous", GLFW.GLFW_KEY_LEFT);
  static final KeyMapping NEXT = binding("next", GLFW.GLFW_KEY_RIGHT);

  private OreFocusClient() {}

  private static KeyMapping binding(String name, int code) {
    return new KeyMapping("key.whitelily." + name, code, KeyMapping.CATEGORY_MISC);
  }

  static void register() {
    KeyBindingHelper.registerKeyBinding(COMPARE);
    KeyBindingHelper.registerKeyBinding(PREVIOUS);
    KeyBindingHelper.registerKeyBinding(NEXT);
    ClientTickEvents.START_CLIENT_TICK.register(OreFocusClient::tick);
    ClientWorldEvents.AFTER_CLIENT_WORLD_CHANGE.register((client, world) -> disconnect());
    ClientPlayConnectionEvents.DISCONNECT.register((handler, client) -> disconnect());
  }

  public static Status status() {
    return status;
  }

  private static void disconnect() {
    if (active != null) OreReview.cancel(active);
    reset();
    heldKeys.clear();
  }

  private static void reset() {
    if (active != null && active.frozen()) release();
    OreFocusRenderer.close();
    active = null;
    camera = null;
    held = false;
    switchedAway = false;
    selected = 0;
    frames = 0;
    status = OFF;
  }

  private static void release() {
    KeyMapping.releaseAll();
    KeyMapping.resetToggleKeys();
  }

  private static Frame synchronize(Minecraft client) {
    var frame = OreReview.current();
    if (active != frame) reset();
    if (frame == null) return null;
    if (client.level == null || client.player == null || !client.player.isAlive()
        || client.getSingleplayerServer() != frame.server()
        || !frame.dimension().equals(client.level.dimension().location().toString())
        || !WhiteLilyBridge.isCurrentPublishedIntegratedServer(frame.server())
        || client.getCameraEntity() != client.player
        || (frame.frozen() && client.screen != null && !(client.screen instanceof ChatScreen)
            && !(client.screen instanceof PauseScreen))) {
      OreReview.cancel(frame);
      reset();
      return null;
    }
    if (active == null) {
      active = frame;
      if (frame.frozen()) {
        yaw = client.player.getYRot();
        pitch = client.player.getXRot();
        for (KeyMapping mapping : client.options.keyMappings) {
          var key = KeyBindingHelper.getBoundKeyOf(mapping);
          if (mapping.isDown() && key.getType() == InputConstants.Type.KEYSYM)
            heldKeys.add(key.getValue());
        }
        release();
        if (client.gameMode != null && client.gameMode.isDestroying()) client.gameMode.stopDestroyBlock();
      }
    }
    if (client.screen != null || (!frame.frozen() && client.player.hurtTime > 0)) held = false;
    return frame;
  }

  private static void tick(Minecraft client) {
    Frame frame = synchronize(client);
    if (frame == null || !frame.frozen()) return;
    var player = client.player;
    // LocalPlayer.tick is held. Relay only the changed view to the owner's
    // integrated server, without sending position, movement or gameplay input.
    if (player.getYRot() != yaw || player.getXRot() != pitch) {
      yaw = player.getYRot();
      pitch = player.getXRot();
      if (Float.isFinite(yaw) && Float.isFinite(pitch)) {
        player.connection.send(new ServerboundMovePlayerPacket.Rot(
            yaw, pitch, player.onGround(), player.horizontalCollision));
      }
    }
  }

  public static boolean frozen() {
    Frame frame = synchronize(Minecraft.getInstance());
    return frame != null && frame.frozen();
  }

  public static void windowActive(boolean focused) {
    // Only a transition during review counts. A headless recording surface
    // need never own OS focus, and switching to the desktop is not a veto.
    if (!focused) held = false;
    switchedAway = active != null && !focused;
  }

  // Mouse recapture on leaving chat normally samples every physically down key.
  // Do not let a key held through the freeze re-arm a gameplay action.
  public static void recaptured() {
    if (frozen()) {
      release();
    } else if (!heldKeys.isEmpty()) {
      for (var mapping : Minecraft.getInstance().options.keyMappings) {
        var key = KeyBindingHelper.getBoundKeyOf(mapping);
        if (key.getType() == InputConstants.Type.KEYSYM && heldKeys.contains(key.getValue()))
          mapping.setDown(false);
      }
    }
  }

  public static boolean key(long window, int key, int scan, int action) {
    Minecraft client = Minecraft.getInstance();
    if (window != client.getWindow().getWindow()) return false;
    var frame = synchronize(client);
    if (action != GLFW.GLFW_REPEAT) heldKeys.remove(key);
    if (frame == null)
      return client.screen == null && action == GLFW.GLFW_REPEAT && heldKeys.contains(key);
    if (frame.frozen() && action != GLFW.GLFW_RELEASE) heldKeys.add(key);
    if (key == GLFW.GLFW_KEY_ESCAPE && action == GLFW.GLFW_PRESS) {
      OreReview.cancel(frame);
      reset();
      return client.screen == null;
    }
    if (client.screen != null || client.getOverlay() != null) return false;
    if (control(frame, COMPARE.matches(key, scan), PREVIOUS.matches(key, scan),
        NEXT.matches(key, scan), action)) return true;
    return frame.frozen() && !client.options.keyChat.matches(key, scan)
        && !client.options.keyScreenshot.matches(key, scan)
        && !client.options.keyFullscreen.matches(key, scan);
  }

  public static boolean button(long window, int button, int action) {
    Minecraft client = Minecraft.getInstance();
    if (window != client.getWindow().getWindow()) return false;
    var frame = synchronize(client);
    if (frame == null || client.screen != null || client.getOverlay() != null
        || !client.mouseHandler.isMouseGrabbed()) return false;
    if (control(frame, COMPARE.matchesMouse(button), PREVIOUS.matchesMouse(button),
        NEXT.matchesMouse(button), action)) return true;
    // A mouse button already pressed at entry must still release inside MouseHandler.
    return action != GLFW.GLFW_RELEASE && frame.frozen() && !client.options.keyChat.matchesMouse(button);
  }

  private static boolean control(Frame frame, boolean compare, boolean previous, boolean next, int action) {
    if (!frame.focus()) return false;
    if (compare) {
      if (action != GLFW.GLFW_REPEAT) held = action == GLFW.GLFW_PRESS;
      return true;
    }
    if (!previous && !next) return false;
    if (action == GLFW.GLFW_PRESS)
      selected = OreFocusLayout.cycle(selected, next ? 1 : -1, frame.targets().size());
    return true;
  }

  // Called only after the regular, validated preview has rendered in this same world frame.
  static void capture(WorldRenderContext ctx, BreakPreviewRenderer.Frame preview) {
    var frame = synchronize(Minecraft.getInstance());
    if (frame == null || frame.server() != preview.server()
        || !frame.dimension().equals(preview.dimension()) || !frame.targets().equals(preview.targets())) return;
    camera = new Camera(frame, ctx.camera().getPosition(), new Matrix4f(ctx.positionMatrix()),
        new Matrix4f(ctx.projectionMatrix()));
  }

  public static void draw(GuiGraphics graphics) {
    var client = Minecraft.getInstance();
    var frame = synchronize(client);
    var view = camera;
    camera = null;
    if (view == null || frame != view.review() || client.getOverlay() != null) return;
    boolean isolate = !switchedAway && !(client.screen instanceof PauseScreen)
        && OreFocusLayout.isolate(frame.focus(), frame.frozen(), held);
    try {
      OreFocusRenderer.render(client, graphics, view, selected, isolate, frames > 0);
      if (OreReview.current() == frame) {
        OreReview.drawn(frame);
        status = new Status(true, frame.frozen(), true, isolate, held, selected,
            frame.targets().size(), ++frames);
      }
    } catch (RuntimeException error) {
      failed(frame, error);
    }
  }

  static void failed(Frame frame, RuntimeException error) {
    OreReview.failed(frame);
    reset();
    com.mojang.logging.LogUtils.getLogger().warn("Ore review closed after a render error", error);
  }
}
