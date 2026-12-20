package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethodStage;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import net.minecraft.network.ConnectionProtocol;
import net.minecraft.network.DisconnectionDetails;
import net.minecraft.network.PacketListener;
import net.minecraft.network.protocol.Packet;
import net.minecraft.network.protocol.PacketFlow;
import net.minecraft.network.protocol.PacketType;
import net.minecraft.network.protocol.PacketUtils;
import net.minecraft.server.RunningOnDifferentThreadException;
import net.minecraft.util.thread.ReentrantBlockableEventLoop;
import org.junit.jupiter.api.Test;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Type;
import org.objectweb.asm.tree.*;

/** Real dependency characterization plus production Dispatcher; not a running Minecraft server. */
class ResourceEvidenceRuntimeOrderingTest {
  private static final class Loop extends ReentrantBlockableEventLoop<Runnable> {
    private final Thread main = Thread.currentThread();
    Loop() { super("resource-evidence-test-loop"); }
    protected boolean shouldRun(Runnable task) { return true; }
    protected Thread getRunningThread() { return main; }
    public Runnable wrapRunnable(Runnable task) { return task; }
  }
  private static final class Listener implements PacketListener {
    public PacketFlow flow() { return PacketFlow.SERVERBOUND; }
    public ConnectionProtocol protocol() { return ConnectionProtocol.PLAY; }
    public void onDisconnect(DisconnectionDetails details) {}
    public boolean isAcceptingMessages() { return true; }
  }
  private static final class OrderedPacket implements Packet<Listener> {
    private final Loop loop;
    private final Runnable action;
    private final Runnable reserve;
    OrderedPacket(Loop loop, Runnable reserve, Runnable action) { this.loop = loop; this.reserve = reserve; this.action = action; }
    public PacketType<? extends Packet<Listener>> type() { return null; }
    public void handle(Listener listener) {
      reserve.run();
      PacketUtils.ensureRunningOnSameThread(this, listener, loop);
      action.run();
    }
  }

  @Test
  void realPacketUtilsQueuesTheSameMarkerOnceAndDirectDispatchSeesEarlierMutationInsideRunningTask() throws Exception {
    Object server = new Object(), player = new Object();
    var connection = new PendingProfileApprovalSlot();
    UUID id = UUID.fromString("4c9f0cd1-8920-3a2d-b96a-ecfe5ebd8ab9");
    connection.mark(server, id);
    assertTrue(ApprovedProfileRegistry.completeForEvidence(connection, server, id, "WhiteLily", () -> true, player));
    var grant = ConnectionEvidenceGrants.current(server, connection, player).orElseThrow();
    var loop = new Loop();
    var listener = new Listener();
    AtomicInteger stock = new AtomicInteger(), reads = new AtomicInteger();
    List<ResourceEvidenceProtocol.EvidenceResponse> replies = new ArrayList<>();
    var dispatcher = new ResourceEvidenceNetworking.Dispatcher(ignored -> {
      assertTrue(loop.isSameThread());
      assertTrue(loop.scheduleExecutables(), "actual runningTask would cause Fabric execute to enqueue again");
      reads.incrementAndGet();
      var slots = new ArrayList<ResourceEvidenceProtocol.Stack>(Collections.nCopies(41, null));
      slots.set(0, new ResourceEvidenceProtocol.Stack("minecraft:wheat_seeds", stock.get()));
      return new ResourceEvidenceProtocol.InventorySnapshot(slots, "inventory", Collections.nCopies(4, null), null, true);
    }, () -> 0);
    var peer = new ResourceEvidenceNetworking.Peer() {
      public Object server() { return server; }
      public Object connection() { return connection; }
      public ConnectionEvidenceGrants.Grant grant() { return grant.isActive() ? grant : null; }
      public boolean onGameThread() { return loop.isSameThread(); }
      public void send(byte[] bytes) { replies.add(ResourceEvidenceProtocol.decodeResponse(bytes)); }
    };
    var payload = new ResourceEvidencePayload(ResourceEvidenceProtocol.encodeRequest(
        new ResourceEvidenceProtocol.EvidenceRequest(1, "1", "snapshot", grant.epoch(), null)));
    AtomicReference<OrderedPacket> markerHolder = new AtomicReference<>();
    AtomicReference<ResourceEvidenceAdmission.Ticket> receipt = new AtomicReference<>();
    var marker = new OrderedPacket(loop, () -> {
      var ticket = dispatcher.prepare(peer, payload, markerHolder.get());
      assertNotNull(ticket);
      if (receipt.get() == null) receipt.set(ticket); else assertSame(receipt.get(), ticket);
      if (!loop.isSameThread()) assertTrue(dispatcher.markQueued(ticket));
    }, () -> dispatcher.receive(peer, payload, markerHolder.get()));
    markerHolder.set(marker);
    var mutation = new OrderedPacket(loop, () -> {}, () -> stock.set(3));
    AtomicInteger controls = new AtomicInteger();
    AtomicReference<Throwable> failure = new AtomicReference<>();
    Thread ingress = Thread.ofPlatform().start(() -> {
      try {
        for (var packet : List.of(mutation, marker)) {
          try { packet.handle(listener); }
          catch (RunningOnDifferentThreadException queued) { controls.incrementAndGet(); }
        }
      } catch (Throwable thrown) { failure.set(thrown); }
    });
    ingress.join(2000);
    assertFalse(ingress.isAlive());
    assertNull(failure.get());
    assertEquals(2, controls.get());
    assertEquals(2, loop.getPendingTasksCount());
    assertTrue(replies.isEmpty());
    assertEquals(0, reads.get());
    assertTrue(loop.pollTask());
    assertEquals(3, stock.get());
    assertTrue(replies.isEmpty());
    assertTrue(loop.pollTask());
    assertEquals(0, loop.getPendingTasksCount(), "direct production Dispatcher adds no extra task");
    assertEquals(1, replies.size());
    assertEquals(3, replies.getFirst().inventory().slots().getFirst().count());
    assertEquals(1, reads.get());
    dispatcher.receive(peer, payload, marker);
    assertEquals(1, replies.size(), "same packet/receipt cannot publish a second time");
    ConnectionEvidenceGrants.clearServer(server);
  }

  public static class InjectedEntryFixture {
    public static int fabricCalls;
    public static int handle(int channel) { fabricCalls++; return 7; }
    public static int bridge(int channel, Operation<Integer> original) {
      return channel == 1 ? 3 : original.call(channel);
    }
  }
  private static final class GeneratedLoader extends ClassLoader {
    GeneratedLoader() { super(ResourceEvidenceRuntimeOrderingTest.class.getClassLoader()); }
    Class<?> define(byte[] bytes) { return defineClass(null, bytes, 0, bytes.length); }
  }

  @Test
  void fixedMixinExtrasActuallyMovesAnAlreadyInjectedHeadBehindTheOuterPrivateChannelBranch() throws Exception {
    ClassNode node = new ClassNode();
    String oldName = Type.getInternalName(InjectedEntryFixture.class);
    try (InputStream input = getClass().getResourceAsStream("/" + oldName + ".class")) {
      assertNotNull(input);
      new ClassReader(input).accept(node, 0);
    }
    node.name = "io/github/whitelily/bridge/GeneratedOrderedEntry";
    node.nestHostClass = null;
    node.innerClasses.clear();
    for (var method : node.methods) for (var instruction : method.instructions) {
      if (instruction instanceof FieldInsnNode field && field.owner.equals(oldName)) field.owner = node.name;
    }
    MethodNode original = node.methods.stream().filter(method -> method.name.equals("handle")).findFirst().orElseThrow();
    MethodNode handler = node.methods.stream().filter(method -> method.name.equals("bridge")).findFirst().orElseThrow();
    var stage = new WrapMethodStage.Wrapper(new WrapMethodStage.Vanilla(original), handler, Type.getType(Operation.class), List.of());
    stage.apply(node, new LinkedHashSet<>());
    ClassWriter writer = new ClassWriter(ClassWriter.COMPUTE_FRAMES | ClassWriter.COMPUTE_MAXS);
    node.accept(writer);
    Class<?> generated = new GeneratedLoader().define(writer.toByteArray());
    assertEquals(3, generated.getMethod("handle", int.class).invoke(null, 1));
    assertEquals(0, generated.getField("fabricCalls").get(null), "private branch is outside the already injected head");
    assertEquals(7, generated.getMethod("handle", int.class).invoke(null, 2));
    assertEquals(1, generated.getField("fabricCalls").get(null), "unrelated channel delegates through the original head exactly once");
  }
}
