package io.github.whitelily.bridge;

import java.util.function.Function;
import java.util.function.LongSupplier;
import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.Map;
import io.github.whitelily.bridge.mixin.ServerCommonPacketListenerImplAccessor;
import net.fabricmc.fabric.api.networking.v1.PayloadTypeRegistry;
import net.fabricmc.fabric.api.networking.v1.ServerPlayNetworking;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.network.Connection;
import net.minecraft.network.protocol.common.ClientboundCustomPayloadPacket;
import net.minecraft.network.protocol.common.ServerboundCustomPayloadPacket;
import net.minecraft.network.protocol.game.ServerboundContainerClickPacket;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import net.minecraft.world.inventory.AbstractCraftingMenu;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.inventory.CraftingMenu;
import net.minecraft.world.inventory.InventoryMenu;
import net.minecraft.world.item.ItemStack;
import java.util.List;

public final class ResourceEvidenceNetworking {
  private static final Dispatcher DISPATCHER = new Dispatcher(
      grant -> ServerInventorySnapshot.capture((ServerPlayer) grant.player()),
      () -> System.nanoTime() / 1_000_000);
  private static boolean initialized;
  private static volatile boolean registered;
  private ResourceEvidenceNetworking() {}
  public static synchronized void register() {
    if (initialized) return;
    initialized = true;
    // Refuse unknown injection/runtime combinations instead of negotiating unproved ordering.
    if (!supportedRuntime(id -> FabricLoader.getInstance().getModContainer(id)
        .map(mod -> mod.getMetadata().getVersion().getFriendlyString()).orElse(null))) return;
    PayloadTypeRegistry.playC2S().register(ResourceEvidencePayload.TYPE, ResourceEvidencePayload.requestCodec());
    PayloadTypeRegistry.playS2C().register(ResourceEvidencePayload.TYPE, ResourceEvidencePayload.responseCodec());
    registered = ServerPlayNetworking.registerGlobalReceiver(ResourceEvidencePayload.TYPE, ResourceEvidenceNetworking::unorderedFallback);
  }
  static boolean supportedRuntime(Function<String, String> versions) {
    for (var pin : Map.of("minecraft", "1.21.5", "fabricloader", "0.16.14",
        "fabric-api", "0.128.2+1.21.5", "mixinextras", "0.4.1").entrySet()) {
      if (!pin.getValue().equals(versions.apply(pin.getKey()))) return false;
    }
    return true;
  }
  private static void unorderedFallback(ResourceEvidencePayload payload, ServerPlayNetworking.Context context) {
    // Fabric's extra server.execute is not an ordered marker path. Never publish facts here.
  }
  public static boolean isEvidencePayload(ServerboundCustomPayloadPacket packet) {
    return packet != null && packet.payload().type().id().equals(ResourceEvidencePayload.TYPE.id());
  }
  public static ResourceEvidenceAdmission.Ticket prepare(ServerGamePacketListenerImpl listener, ServerboundCustomPayloadPacket packet) {
    if (!registered || !(packet.payload() instanceof ResourceEvidencePayload payload)) return null;
    return DISPATCHER.prepare(new MinecraftPeer(listener), payload, packet);
  }
  public static boolean markQueued(ResourceEvidenceAdmission.Ticket ticket) { return DISPATCHER.markQueued(ticket); }
  public static void rotateWorld(Object server, Object connection, Object oldPlayer, Object newPlayer) {
    var old = ConnectionEvidenceGrants.current(server, connection, oldPlayer).orElse(null);
    if (ApprovedProfileRegistry.rotateForEvidence(server, connection, oldPlayer, newPlayer)) DISPATCHER.invalidate(old);
  }
  public static void revokePlayer(Object server, Object connection, Object player) {
    var old = ConnectionEvidenceGrants.current(server, connection, player).orElse(null);
    ApprovedProfileRegistry.revokeForEvidence(server, connection, player);
    DISPATCHER.invalidate(old);
  }
  public static void clearConnection(Object connection) {
    ApprovedProfileRegistry.revokeConnection(connection);
    DISPATCHER.clearConnection(connection);
  }
  public static void clearServer(Object server) {
    ApprovedProfileRegistry.clearServer(server);
    DISPATCHER.clearServer(server);
  }
  public static void discard(ResourceEvidenceAdmission.Ticket ticket) { DISPATCHER.admission.finish(ticket); }
  public static void receiveOrdered(ServerGamePacketListenerImpl listener, ServerboundCustomPayloadPacket packet) {
    if (!registered || !(packet.payload() instanceof ResourceEvidencePayload payload)) return;
    DISPATCHER.receive(new MinecraftPeer(listener), payload, packet);
  }
  public static CraftTransferCapture.HandlerScope openCraftHandler(ServerGamePacketListenerImpl listener, ServerboundContainerClickPacket packet) {
    MinecraftPeer peer = new MinecraftPeer(listener);
    CraftTransferCapture capture = registered ? DISPATCHER.activeCapture(peer) : null;
    return capture == null ? CraftTransferCapture.suppress()
        : capture.enter(new MinecraftCraftAccess(peer, capture), packet.clickType() == ClickType.PICKUP && (packet.buttonNum() == 0 || packet.buttonNum() == 1));
  }
  public static void actualMenuClick(AbstractContainerMenu menu, net.minecraft.world.entity.player.Player player, Runnable original) {
    CraftTransferCapture.actualMenuClick(menu, player, original);
  }
  public static void withCraftingMenuOpen(ServerGamePacketListenerImpl listener, Runnable original) {
    MinecraftPeer peer = new MinecraftPeer(listener);
    CraftTransferCapture capture = registered ? DISPATCHER.activeCapture(peer) : null;
    AbstractContainerMenu before = peer.player.containerMenu;
    original.run();
    if (capture != null && DISPATCHER.activeCapture(peer) == capture) {
      AbstractContainerMenu after = peer.player.containerMenu;
      if (after != null && after.getClass() == CraftingMenu.class) capture.openedCraftingMenu(before, after);
    }
  }
  private static final class MinecraftCraftAccess implements CraftTransferCapture.Access {
    private final MinecraftPeer peer;
    private final CraftTransferCapture capture;
    MinecraftCraftAccess(MinecraftPeer peer, CraftTransferCapture capture) { this.peer = peer; this.capture = capture; }
    public Object player() { return peer.listener.player; }
    public Object connection() { return ((ServerCommonPacketListenerImplAccessor) peer.listener).whitelily$connection(); }
    public Object menu() { return peer.player.containerMenu; }
    public Object inventory() { return peer.player.getInventory(); }
    public Object resultSlot() { return peer.player.containerMenu.getSlot(0); }
    public boolean supportedMenu() {
      AbstractContainerMenu menu = peer.player.containerMenu;
      return menu != null && ((menu.getClass() == InventoryMenu.class && menu == peer.player.inventoryMenu)
          || (menu.getClass() == CraftingMenu.class && capture.ownsCraftingMenu(menu)));
    }
    public ItemStack cursor() { return peer.player.containerMenu.getCarried(); }
    public List<ItemStack> grid() {
      return ((AbstractCraftingMenu) peer.player.containerMenu).getInputGridSlots().stream().map(slot -> slot.getItem()).toList();
    }
  }
  private static final class MinecraftPeer implements Peer {
    private final ServerGamePacketListenerImpl listener;
    private final ServerPlayer player;
    private final Connection connection;
    private final IntegratedServer server;
    MinecraftPeer(ServerGamePacketListenerImpl listener) {
      this.listener = listener;
      this.player = listener.player;
      this.connection = ((ServerCommonPacketListenerImplAccessor) listener).whitelily$connection();
      this.server = player.serverLevel().getServer() instanceof IntegratedServer integrated ? integrated : null;
    }
    public Object server() { return server; }
    public Object connection() { return connection; }
    public boolean onGameThread() { return server != null && server.isSameThread(); }
    public ConnectionEvidenceGrants.Grant grant() {
      if (server == null || listener.player != player || player.connection != listener
          || connection.getPacketListener() != listener || !connection.isConnected()
          || !WhiteLilyBridge.isCurrentPublishedIntegratedServer(server)) return null;
      return (onGameThread()
          ? ConnectionEvidenceGrants.observeWorld(server, connection, player, player.serverLevel())
          : ConnectionEvidenceGrants.current(server, connection, player)).orElse(null);
    }
    public void send(byte[] response) {
      if (!onGameThread() || grant() == null) return;
      connection.send(new ClientboundCustomPayloadPacket(new ResourceEvidencePayload(response)));
    }
  }
  interface Peer {
    Object server();
    Object connection();
    ConnectionEvidenceGrants.Grant grant();
    boolean onGameThread();
    void send(byte[] response);
  }
  static final class Dispatcher {
    private final ResourceEvidenceAdmission admission = new ResourceEvidenceAdmission();
    private final Map<Object, ResourceEvidenceService> services = new IdentityHashMap<>();
    private final Map<Object, Object> serversByConnection = new IdentityHashMap<>();
    private final Map<Object, ConnectionEvidenceGrants.Grant> ownersByConnection = new IdentityHashMap<>();
    private final Function<ConnectionEvidenceGrants.Grant, ResourceEvidenceProtocol.InventorySnapshot> inventory;
    private final LongSupplier clock;
    Dispatcher(Function<ConnectionEvidenceGrants.Grant, ResourceEvidenceProtocol.InventorySnapshot> inventory, LongSupplier clock) {
      this.inventory = inventory;
      this.clock = clock;
    }
    synchronized CraftTransferCapture activeCapture(Peer peer) {
      if (peer == null || !peer.onGameThread()) return null;
      ConnectionEvidenceGrants.Grant grant = activeGrant(peer);
      if (grant == null || ownersByConnection.get(peer.connection()) != grant) return null;
      ResourceEvidenceService service = services.get(peer.server());
      return service == null ? null : service.activeCapture(grant, clock.getAsLong());
    }
    synchronized ResourceEvidenceAdmission.Ticket prepare(Peer peer, ResourceEvidencePayload payload, Object packet) {
      if (peer == null || payload == null || packet == null || peer.server() == null || peer.connection() == null) return null;
      Object connection = peer.connection();
      ConnectionEvidenceGrants.Grant owner = activeGrant(peer);
      ConnectionEvidenceGrants.Grant previous = ownersByConnection.get(connection);
      // A stale handler with no grant is not authority to revoke the connection's NEW owner.
      if (previous != null && !previous.isActive()) invalidate(previous);
      if (owner == null || (previous != null && previous != owner && previous.isActive())) return null;
      ownersByConnection.put(connection, owner);
      serversByConnection.put(connection, peer.server());
      return admission.offer(connection, owner, packet, payload.receipt(), clock.getAsLong());
    }
    boolean markQueued(ResourceEvidenceAdmission.Ticket ticket) { return admission.markQueued(ticket); }
    synchronized void receive(Peer peer, ResourceEvidencePayload payload, Object packet) {
      if (!peer.onGameThread()) throw new IllegalStateException("RESOURCE_EVIDENCE_UNVERIFIED");
      ResourceEvidenceAdmission.Ticket ticket = prepare(peer, payload, packet);
      if (ticket == null) return;
      ConnectionEvidenceGrants.Grant owner = activeGrant(peer);
      if (!admission.start(ticket, peer.connection(), owner, packet)) {
        if (!ticket.isDispatchingFor(owner)) admission.finish(ticket);
        return;
      }
      try {
        ResourceEvidenceProtocol.EvidenceRequest request = ResourceEvidenceProtocol.decodeRequest(payload.bytes());
        ResourceEvidenceProtocol.EvidenceResponse response;
        if (!ticket.accepted()) {
          response = new ResourceEvidenceProtocol.EvidenceResponse(1, request.rid(), request.kind(), null, null, "error", null, null, null, null, "limit");
        } else {
          ResourceEvidenceService service = services.computeIfAbsent(peer.server(), ignored -> new ResourceEvidenceService(inventory));
          response = service.handleAdmitted(owner, request, clock.getAsLong(), ticket);
        }
        // This is the last same-segment publication fence; no changed owner receives old facts.
        if (activeGrant(peer) != owner) return;
        peer.send(ResourceEvidenceProtocol.encodeResponse(response));
      } catch (RuntimeException ignored) {
        // Invalid JSON or failed transport is not a fact and never echoes private payload text.
      } finally {
        admission.finish(ticket);
      }
    }
    synchronized void invalidate(ConnectionEvidenceGrants.Grant grant) {
      if (grant == null) return;
      for (ResourceEvidenceService service : services.values()) service.invalidate(grant);
      grant.invalidate();
      admission.invalidateOwner(grant);
      ownersByConnection.entrySet().removeIf(entry -> entry.getValue() == grant);
    }
    synchronized void clearConnection(Object connection) {
      ConnectionEvidenceGrants.Grant owner = ownersByConnection.remove(connection);
      if (owner != null) invalidate(owner);
      admission.clearConnection(connection);
      serversByConnection.remove(connection);
    }
    synchronized void clearServer(Object server) {
      for (Object connection : new ArrayList<>(serversByConnection.keySet())) {
        if (serversByConnection.get(connection) == server) clearConnection(connection);
      }
      services.remove(server);
    }
    private static ConnectionEvidenceGrants.Grant activeGrant(Peer peer) {
      ConnectionEvidenceGrants.Grant grant = peer.grant();
      return grant != null && grant.isActive() ? grant : null;
    }
  }
}
