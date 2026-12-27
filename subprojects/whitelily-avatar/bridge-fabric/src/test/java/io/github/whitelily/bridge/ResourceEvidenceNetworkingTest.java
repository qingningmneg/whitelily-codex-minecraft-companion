package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class ResourceEvidenceNetworkingTest {
  private record Owner(Object server, Object connection, ConnectionEvidenceGrants.Grant grant) {}
  private static Owner owner() {
    Object server = new Object(), player = new Object();
    var connection = new PendingProfileApprovalSlot();
    UUID id = UUID.fromString("4c9f0cd1-8920-3a2d-b96a-ecfe5ebd8ab9");
    connection.mark(server, id);
    assertTrue(ApprovedProfileRegistry.completeForEvidence(connection, server, id, "WhiteLily", () -> true, player));
    return new Owner(server, connection, ConnectionEvidenceGrants.current(server, connection, player).orElseThrow());
  }
  private static ResourceEvidenceProtocol.InventorySnapshot inventory() {
    return new ResourceEvidenceProtocol.InventorySnapshot(Collections.nCopies(41, null), "inventory", Collections.nCopies(4, null), null, true);
  }
  private static ResourceEvidencePayload payload(Owner owner, String rid, String kind) {
    return new ResourceEvidencePayload(ResourceEvidenceProtocol.encodeRequest(new ResourceEvidenceProtocol.EvidenceRequest(1, rid, kind, kind.equals("hello") ? null : owner.grant().epoch(), null)));
  }
  private static class Peer implements ResourceEvidenceNetworking.Peer {
    final Owner owner;
    final List<ResourceEvidenceProtocol.EvidenceResponse> replies = new ArrayList<>();
    boolean main = true, failSend;
    Peer(Owner owner) { this.owner = owner; }
    public Object server() { return owner.server(); }
    public Object connection() { return owner.connection(); }
    public ConnectionEvidenceGrants.Grant grant() { return owner.grant().isActive() ? owner.grant() : null; }
    public boolean onGameThread() { return main; }
    public void send(byte[] bytes) { if (failSend) throw new IllegalStateException("closed"); replies.add(ResourceEvidenceProtocol.decodeResponse(bytes)); }
  }

  @Test
  void runtimeVersionGateRequiresEveryExactPinnedDependency() throws Exception {
    var gate = ResourceEvidenceNetworking.class.getDeclaredMethod("supportedRuntime", java.util.function.Function.class);
    gate.setAccessible(true);
    var pins = java.util.Map.of("minecraft", "1.21.5", "fabricloader", "0.16.14", "fabric-api", "0.128.2+1.21.5", "mixinextras", "0.4.1");
    assertEquals(true, gate.invoke(null, (java.util.function.Function<String, String>) pins::get));
    for (String key : pins.keySet()) {
      var missing = new java.util.HashMap<>(pins);
      missing.remove(key);
      assertEquals(false, gate.invoke(null, (java.util.function.Function<String, String>) missing::get), "missing " + key);
      var different = new java.util.HashMap<>(pins);
      different.put(key, "unsupported");
      assertEquals(false, gate.invoke(null, (java.util.function.Function<String, String>) different::get), "different " + key);
    }
  }

  @Test
  void privateChannelClassificationDoesNotInterceptUnrelatedPayloads() throws Exception {
    var classify = ResourceEvidenceNetworking.class.getMethod("isEvidencePayload", net.minecraft.network.protocol.common.ServerboundCustomPayloadPacket.class);
    var own = new net.minecraft.network.protocol.common.ServerboundCustomPayloadPacket(payload(owner(), "1", "hello"));
    assertEquals(true, classify.invoke(null, own));
    var unrelated = new net.minecraft.network.protocol.common.ServerboundCustomPayloadPacket(new net.minecraft.network.protocol.common.custom.DiscardedPayload(net.minecraft.resources.ResourceLocation.parse("example:other")));
    assertEquals(false, classify.invoke(null, unrelated));
    var unknownOwn = new net.minecraft.network.protocol.common.ServerboundCustomPayloadPacket(new net.minecraft.network.protocol.common.custom.DiscardedPayload(net.minecraft.resources.ResourceLocation.parse("whitelily:resource_evidence_v1")));
    assertEquals(true, classify.invoke(null, unknownOwn), "unknown private payload must fail closed, not fall through Fabric");
  }

  @Test
  void admittedRawPacketReentryPublishesOnceThroughStrictServiceAndCodec() {
    var owner = owner();
    var peer = new Peer(owner);
    AtomicInteger reads = new AtomicInteger();
    var dispatcher = new ResourceEvidenceNetworking.Dispatcher(ignored -> { reads.incrementAndGet(); return inventory(); }, () -> 0);
    var hello = payload(owner, "1", "hello");
    Object packet = new Object();
    var ticket = dispatcher.prepare(peer, hello, packet);
    assertNotNull(ticket);
    assertTrue(ticket.accepted());
    assertTrue(dispatcher.markQueued(ticket));
    assertSame(ticket, dispatcher.prepare(peer, hello, packet));
    dispatcher.receive(peer, hello, packet);
    dispatcher.receive(peer, hello, packet);
    assertEquals(1, peer.replies.size());
    assertTrue(peer.replies.getFirst().capabilities().inventory());
    assertTrue(peer.replies.getFirst().capabilities().craftPickup());
    assertEquals(0, reads.get());
    dispatcher.receive(peer, payload(owner, "2", "snapshot"), new Object());
    assertEquals(2, peer.replies.size());
    assertEquals(41, peer.replies.getLast().inventory().slots().size());
    assertEquals(1, reads.get());
  }

  @Test
  void directOffThreadReceiverCannotRespondOrFinishTheQueuedReservation() {
    var owner = owner();
    var peer = new Peer(owner);
    var dispatcher = new ResourceEvidenceNetworking.Dispatcher(ignored -> inventory(), () -> 0);
    var hello = payload(owner, "1", "hello");
    Object packet = new Object();
    var ticket = dispatcher.prepare(peer, hello, packet);
    assertTrue(dispatcher.markQueued(ticket));
    peer.main = false;
    assertThrows(IllegalStateException.class, () -> dispatcher.receive(peer, hello, packet));
    assertTrue(peer.replies.isEmpty());
    peer.main = true;
    assertSame(ticket, dispatcher.prepare(peer, hello, packet));
    dispatcher.receive(peer, hello, packet);
    assertEquals(1, peer.replies.size());
  }

  @Test
  void malformedRawRequestsConsumeIngressBudgetBeforeJsonAndCannotReadFacts() {
    var owner = owner();
    var peer = new Peer(owner);
    AtomicInteger reads = new AtomicInteger();
    var dispatcher = new ResourceEvidenceNetworking.Dispatcher(ignored -> { reads.incrementAndGet(); return inventory(); }, () -> 0);
    for (int i = 0; i < 16; i++) dispatcher.receive(peer, new ResourceEvidencePayload("{".getBytes(StandardCharsets.UTF_8)), new Object());
    assertTrue(peer.replies.isEmpty());
    dispatcher.receive(peer, payload(owner, "1", "snapshot"), new Object());
    assertEquals(1, peer.replies.size());
    assertEquals("limit", peer.replies.getFirst().reason());
    assertNull(peer.replies.getFirst().inventory());
    assertEquals(0, reads.get());
  }

  @Test
  void stalePeerOnSameConnectionCannotInvalidateTheReplacementOwner() {
    var old = owner();
    var oldPeer = new Peer(old);
    var dispatcher = new ResourceEvidenceNetworking.Dispatcher(ignored -> inventory(), () -> 0);
    var oldPayload = payload(old, "1", "snapshot");
    Object oldPacket = new Object();
    dispatcher.prepare(oldPeer, oldPayload, oldPacket);
    var sameConnection = (PendingProfileApprovalSlot) old.connection();
    Object nextPlayer = new Object();
    UUID id = UUID.fromString("4c9f0cd1-8920-3a2d-b96a-ecfe5ebd8ab9");
    sameConnection.mark(old.server(), id);
    assertTrue(ApprovedProfileRegistry.completeForEvidence(sameConnection, old.server(), id, "WhiteLily", () -> true, nextPlayer));
    var next = new Owner(old.server(), sameConnection, ConnectionEvidenceGrants.current(old.server(), sameConnection, nextPlayer).orElseThrow());
    var nextPeer = new Peer(next);
    var nextPayload = payload(next, "1", "hello");
    Object nextPacket = new Object();
    var nextTicket = dispatcher.prepare(nextPeer, nextPayload, nextPacket);
    assertTrue(next.grant().isActive());
    dispatcher.receive(oldPeer, oldPayload, oldPacket);
    assertTrue(next.grant().isActive(), "a stale peer's missing grant is not authority to revoke the current grant");
    assertTrue(oldPeer.replies.isEmpty());
    assertSame(nextTicket, dispatcher.prepare(nextPeer, nextPayload, nextPacket));
    dispatcher.receive(nextPeer, nextPayload, nextPacket);
    assertEquals(1, nextPeer.replies.size());
    assertEquals("ready", nextPeer.replies.getFirst().status());
  }

  @Test
  void oldQueuedOwnerAndOldConnectionCleanupCannotActOnReplacement() {
    var old = owner();
    var oldPeer = new Peer(old);
    var dispatcher = new ResourceEvidenceNetworking.Dispatcher(ignored -> inventory(), () -> 0);
    var oldPayload = payload(old, "1", "snapshot");
    Object oldPacket = new Object();
    dispatcher.prepare(oldPeer, oldPayload, oldPacket);
    var next = owner();
    var nextPeer = new Peer(next);
    dispatcher.invalidate(old.grant());
    var nextPayload = payload(next, "1", "hello");
    Object nextPacket = new Object();
    var nextTicket = dispatcher.prepare(nextPeer, nextPayload, nextPacket);
    dispatcher.clearConnection(old.connection());
    dispatcher.receive(oldPeer, oldPayload, oldPacket);
    assertTrue(oldPeer.replies.isEmpty());
    assertSame(nextTicket, dispatcher.prepare(nextPeer, nextPayload, nextPacket));
    dispatcher.receive(nextPeer, nextPayload, nextPacket);
    assertEquals(1, nextPeer.replies.size());
  }

  @Test
  void invalidationDuringActualReadDropsThePendingReply() {
    var owner = owner();
    var peer = new Peer(owner);
    ResourceEvidenceNetworking.Dispatcher[] holder = new ResourceEvidenceNetworking.Dispatcher[1];
    holder[0] = new ResourceEvidenceNetworking.Dispatcher(grant -> {
      holder[0].invalidate(grant);
      return inventory();
    }, () -> 0);
    holder[0].receive(peer, payload(owner, "1", "snapshot"), new Object());
    assertTrue(peer.replies.isEmpty());
    assertFalse(owner.grant().isActive());
  }

  @Test
  void failedReplyStillRetiresOnlyItsOwnTicketAndDoesNotReplay() {
    var owner = owner();
    var peer = new Peer(owner);
    var dispatcher = new ResourceEvidenceNetworking.Dispatcher(ignored -> inventory(), () -> 0);
    var first = payload(owner, "1", "hello");
    Object packet = new Object();
    peer.failSend = true;
    assertDoesNotThrow(() -> dispatcher.receive(peer, first, packet));
    peer.failSend = false;
    dispatcher.receive(peer, first, packet);
    assertTrue(peer.replies.isEmpty());
    dispatcher.receive(peer, payload(owner, "2", "hello"), new Object());
    assertEquals(1, peer.replies.size());
  }

  @Test
  void activeCraftCaptureRequiresExactOwnerAndGameThreadAndEndsOnDisconnect() {
    var owner = owner(); var peer = new Peer(owner);
    var dispatcher = new ResourceEvidenceNetworking.Dispatcher(ignored -> inventory(), () -> 0);
    assertNull(dispatcher.activeCapture(peer));
    var begin = new ResourceEvidencePayload(ResourceEvidenceProtocol.encodeRequest(new ResourceEvidenceProtocol.EvidenceRequest(1, "1", "begin", owner.grant().epoch(), "1")));
    dispatcher.receive(peer, begin, new Object());
    var held = dispatcher.activeCapture(peer);
    assertNotNull(held);
    peer.main = false;
    assertNull(dispatcher.activeCapture(peer));
    peer.main = true;
    assertSame(held, dispatcher.activeCapture(peer));
    var foreign = new ResourceEvidenceNetworking.Peer() {
      public Object server() { return owner.server(); }
      public Object connection() { return new Object(); }
      public ConnectionEvidenceGrants.Grant grant() { return owner.grant(); }
      public boolean onGameThread() { return true; }
      public void send(byte[] ignored) { fail("no unsolicited reply"); }
    };
    assertNull(dispatcher.activeCapture(foreign));
    dispatcher.clearConnection(owner.connection());
    assertNull(dispatcher.activeCapture(peer));
    assertFalse(held.seal().verified());
  }
}
