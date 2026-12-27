package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class ResourceEvidenceServiceTest {
  @Test void saveIdentityIsBoundToTheLiveGrantAndNeverReadsUnauthenticatedOrBusyState() {
    var grant = approve();
    AtomicInteger reads = new AtomicInteger();
    var facts = new ResourceEvidenceProtocol.SaveIdentity("33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444");
    var service = new ResourceEvidenceService(ignored -> inventory(true), ignored -> { reads.incrementAndGet(); return facts; });
    var response = service.handle(grant, request(grant, "1", "identity", null), 0);
    assertEquals("ready", response.status());
    assertEquals(facts, response.identity());
    assertEquals(1, reads.get());
    assertDoesNotThrow(() -> ResourceEvidenceProtocol.encodeResponse(response));
    service.handle(grant, request(grant, "2", "begin", "1"), 1);
    assertEquals("action_in_progress", service.handle(grant, request(grant, "3", "identity", null), 2).reason());
    assertEquals(1, reads.get());
    service.invalidate(grant);
    assertNull(service.handle(grant, request(grant, "4", "identity", null), 3).identity());
    assertEquals(1, reads.get());
  }
  @Test void revocationInsideIdentityProducerCannotPublishAStaleSave() {
    var grant = approve();
    var service = new ResourceEvidenceService(ignored -> inventory(true), held -> {
      held.invalidate();
      return new ResourceEvidenceProtocol.SaveIdentity("33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444");
    });
    var response = service.handle(grant, request(grant, "1", "identity", null), 0);
    assertEquals("wrong_session", response.reason());
    assertNull(response.identity());
  }
  private static ResourceEvidenceProtocol.InventorySnapshot inventory(boolean complete) {
    return new ResourceEvidenceProtocol.InventorySnapshot(Collections.nCopies(41, null), "inventory", Collections.nCopies(4, null), null, complete);
  }
  private static ConnectionEvidenceGrants.Grant approve() {
    Object server = new Object(), player = new Object();
    var connection = new PendingProfileApprovalSlot();
    UUID id = UUID.fromString("4c9f0cd1-8920-3a2d-b96a-ecfe5ebd8ab9");
    connection.mark(server, id);
    assertTrue(ApprovedProfileRegistry.completeForEvidence(connection, server, id, "WhiteLily", () -> true, player));
    return ConnectionEvidenceGrants.current(server, connection, player).orElseThrow();
  }
  private static ResourceEvidenceProtocol.EvidenceRequest request(ConnectionEvidenceGrants.Grant grant, String rid, String kind, String op) {
    return new ResourceEvidenceProtocol.EvidenceRequest(1, rid, kind, kind.equals("hello") ? null : grant.epoch(), op);
  }

  @Test
  void unauthenticatedHelloHasNoEpochAndDoesNotReadAnyInventory() {
    AtomicInteger reads = new AtomicInteger();
    var service = new ResourceEvidenceService(grant -> { reads.incrementAndGet(); return inventory(true); });
    var reply = service.handle(null, new ResourceEvidenceProtocol.EvidenceRequest(1, "1", "hello", null, null), 0);
    assertEquals("error", reply.status());
    assertEquals("wrong_session", reply.reason());
    assertNull(reply.epoch());
    assertNull(reply.seq());
    assertEquals(0, reads.get());
    assertDoesNotThrow(() -> ResourceEvidenceProtocol.encodeResponse(reply));
  }

  @Test
  void activeSnapshotIsNotSealedInventoryAndNormalConsecutiveOperationsShareConnection() {
    var grant = approve();
    AtomicInteger reads = new AtomicInteger();
    var service = new ResourceEvidenceService(ignored -> { reads.incrementAndGet(); return inventory(true); });
    var hello = service.handle(grant, request(grant, "1", "hello", null), 0);
    assertNotNull(hello.capabilities());
    assertTrue(hello.capabilities().inventory());
    assertTrue(hello.capabilities().craftPickup());
    assertEquals("ready", service.handle(grant, request(grant, "2", "begin", "1"), 1).status());
    var active = service.handle(grant, request(grant, "3", "snapshot", null), 2);
    assertEquals("action_in_progress", active.reason());
    assertNull(active.inventory());
    assertEquals(0, reads.get());
    var sealed = service.handle(grant, request(grant, "4", "seal", "1"), 3);
    assertEquals("ready", sealed.status());
    assertEquals(41, sealed.inventory().slots().size());
    assertTrue(sealed.inventory().complete());
    assertTrue(sealed.craft().verified());
    assertEquals(1, reads.get());
    assertEquals("ready", service.handle(grant, request(grant, "5", "begin", "2"), 4).status());
    assertEquals("wrong_session", service.handle(grant, request(grant, "6", "cancel", "1"), 5).reason());
    assertEquals("action_in_progress", service.handle(grant, request(grant, "7", "snapshot", null), 6).reason());
    assertEquals("ready", service.handle(grant, request(grant, "8", "seal", "2"), 7).status());
    assertEquals(2, reads.get());
  }

  @Test
  void incompleteAndThrowingCaptureRemainUnknownWithoutOptimisticFallback() {
    var grant = approve();
    var service = new ResourceEvidenceService(ignored -> inventory(false));
    var incomplete = service.handle(grant, request(grant, "1", "snapshot", null), 0);
    assertEquals("inventory_incomplete", incomplete.reason());
    assertFalse(incomplete.inventory().complete());
    assertDoesNotThrow(() -> ResourceEvidenceProtocol.encodeResponse(incomplete));
    var broken = new ResourceEvidenceService(ignored -> { throw new IllegalStateException("private"); });
    var reply = broken.handle(grant, request(grant, "2", "snapshot", null), 1);
    assertEquals("unverified", reply.status());
    assertEquals("inventory_incomplete", reply.reason());
    assertNull(reply.inventory());
  }

  @Test
  void duplicateIdsWrongEpochAndTerminatedOperationsNeverActOnNewWork() {
    var grant = approve();
    var service = new ResourceEvidenceService(ignored -> inventory(true));
    var begin = request(grant, "1", "begin", "1");
    assertEquals("ready", service.handle(grant, begin, 0).status());
    assertEquals("wrong_session", service.handle(grant, begin, 1).reason());
    var wrong = new ResourceEvidenceProtocol.EvidenceRequest(1, "2", "seal", new ResourceEvidenceProtocol.Epoch(grant.epoch().session(), "33333333-3333-4333-8333-333333333333"), "1");
    assertEquals("world_changed", service.handle(grant, wrong, 2).reason());
    assertEquals("ready", service.handle(grant, request(grant, "3", "cancel", "1"), 3).status());
    assertEquals("wrong_session", service.handle(grant, request(grant, "4", "begin", "1"), 4).reason());
    assertEquals("ready", service.handle(grant, request(grant, "5", "begin", "2"), 5).status());
    assertEquals("wrong_session", service.handle(grant, request(grant, "6", "seal", "1"), 6).reason());
    assertEquals("ready", service.handle(grant, request(grant, "7", "seal", "2"), 7).status());
  }

  @Test
  void ttlClearsOnlyOldOperationAndInvalidatedGrantCannotBeRevived() {
    var grant = approve();
    var service = new ResourceEvidenceService(ignored -> inventory(true));
    service.handle(grant, request(grant, "1", "begin", "1"), 0);
    assertEquals("timeout", service.handle(grant, request(grant, "2", "seal", "1"), 90_000).reason());
    assertEquals("ready", service.handle(grant, request(grant, "3", "begin", "2"), 90_001).status());
    service.invalidate(grant);
    assertFalse(grant.isActive());
    assertEquals("wrong_session", service.handle(grant, request(grant, "4", "seal", "2"), 90_002).reason());
    assertEquals("wrong_session", service.handle(grant, request(grant, "5", "hello", null), 90_003).reason());
    var replacementService = new ResourceEvidenceService(ignored -> inventory(true));
    assertEquals("wrong_session", replacementService.handle(grant, request(grant, "6", "hello", null), 90_004).reason());
  }

  @Test
  void rateLimitDoesNotTruncateOrClaimFreshFacts() {
    var grant = approve();
    var service = new ResourceEvidenceService(ignored -> inventory(true));
    for (int i = 1; i <= 16; i++) assertEquals("ready", service.handle(grant, request(grant, String.valueOf(i), "hello", null), i).status());
    var limited = service.handle(grant, request(grant, "17", "snapshot", null), 17);
    assertEquals("limit", limited.reason());
    assertNull(limited.inventory());
    assertEquals("ready", service.handle(grant, request(grant, "18", "snapshot", null), 1001).status());
  }

  @Test
  void duplicateRequestsCannotBypassThePerConnectionRateBudget() {
    var grant = approve();
    var service = new ResourceEvidenceService(ignored -> inventory(true));
    var hello = request(grant, "1", "hello", null);
    assertEquals("ready", service.handle(grant, hello, 0).status());
    for (int i = 1; i < 16; i++) assertEquals("wrong_session", service.handle(grant, hello, i).reason());
    assertEquals("limit", service.handle(grant, hello, 16).reason());
  }

  @Test
  void grantInvalidatedDuringReadDoesNotPublishFactsOrReviveScope() {
    var grant = approve();
    ResourceEvidenceService[] holder = new ResourceEvidenceService[1];
    holder[0] = new ResourceEvidenceService(ignored -> {
      holder[0].invalidate(grant);
      return inventory(true);
    });
    var response = holder[0].handle(grant, request(grant, "1", "snapshot", null), 0);
    assertEquals("wrong_session", response.reason());
    assertNull(response.inventory());
    assertNull(response.epoch());
    assertFalse(grant.isActive());
  }

  @org.junit.jupiter.api.TestFactory
  java.util.stream.Stream<org.junit.jupiter.api.DynamicTest> reentrantRequestsCannotChangeTheScopeBeingCaptured() {
    return java.util.stream.Stream.of(false, true).map(failRead -> org.junit.jupiter.api.DynamicTest.dynamicTest("reader throws=" + failRead, () -> {
      var grant = approve();
      ResourceEvidenceService[] holder = new ResourceEvidenceService[1];
      ResourceEvidenceProtocol.EvidenceResponse[] inner = new ResourceEvidenceProtocol.EvidenceResponse[1];
      holder[0] = new ResourceEvidenceService(ignored -> {
        inner[0] = holder[0].handle(grant, request(grant, "2", "begin", "1"), 1);
        if (failRead) throw new IllegalStateException("unavailable");
        return inventory(true);
      });
      var outer = holder[0].handle(grant, request(grant, "1", "snapshot", null), 0);
      assertEquals("unverified", inner[0].status());
      assertEquals("action_in_progress", inner[0].reason());
      assertNull(inner[0].inventory());
      assertEquals("2", inner[0].seq());
      assertEquals("1", outer.seq());
      assertEquals(failRead ? "unverified" : "ready", outer.status());
      assertEquals("ready", holder[0].handle(grant, request(grant, "3", "begin", "1"), 2).status());
    }));
  }

  @Test
  void admittedReadDoesNotPayFallbackBudgetAgain() {
    var grant = approve();
    AtomicInteger reads = new AtomicInteger();
    var service = new ResourceEvidenceService(ignored -> { reads.incrementAndGet(); return inventory(true); });
    for (int i = 1; i <= 16; i++) {
      assertEquals("ready", service.handle(grant, request(grant, String.valueOf(i), "hello", null), i).status());
    }
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object(), packet = new Object();
    var ticket = book.offer(connection, grant, packet, new ResourceEvidenceAdmission.Receipt(), 17);
    assertTrue(ticket.accepted());
    assertTrue(book.start(ticket, connection, grant, packet));
    var prepaid = service.handleAdmitted(grant, request(grant, "17", "snapshot", null), 17, ticket);
    assertEquals("ready", prepaid.status());
    assertTrue(prepaid.inventory().complete());
    assertEquals(1, reads.get());
    book.finish(ticket);
    assertEquals("limit", service.handle(grant, request(grant, "18", "snapshot", null), 18).reason());
    assertEquals(1, reads.get());
  }

  @Test
  void admittedRequestRequiresAnAcceptedExactOwnerTicketConsumedOnce() {
    var grant = approve();
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object(), packet = new Object();
    var ticket = book.offer(connection, grant, packet, new ResourceEvidenceAdmission.Receipt(), 0);
    var service = new ResourceEvidenceService(ignored -> inventory(true));
    assertEquals("wrong_session", service.handleAdmitted(grant, request(grant, "1", "hello", null), 0, ticket).reason());
    assertTrue(book.start(ticket, connection, grant, packet));
    assertEquals("ready", service.handleAdmitted(grant, request(grant, "2", "snapshot", null), 1, ticket).status());
    var duplicate = service.handleAdmitted(grant, request(grant, "3", "snapshot", null), 2, ticket);
    assertEquals("wrong_session", duplicate.reason());
    assertNull(duplicate.inventory());
    book.finish(ticket);
  }

  @Test
  void rejectedControlTicketsAndDifferentOwnersNeverPrepayARead() {
    var grant = approve();
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object();
    AtomicInteger reads = new AtomicInteger();
    var service = new ResourceEvidenceService(ignored -> { reads.incrementAndGet(); return inventory(true); });
    Object wrongOwner = new Object(), wrongPacket = new Object();
    var wrong = book.offer(connection, wrongOwner, wrongPacket, new ResourceEvidenceAdmission.Receipt(), 0);
    assertTrue(book.start(wrong, connection, wrongOwner, wrongPacket));
    assertEquals("wrong_session", service.handleAdmitted(grant, request(grant, "1", "snapshot", null), 0, wrong).reason());
    book.finish(wrong);
    for (int i = 0; i < 4; i++) book.offer(connection, grant, new Object(), new ResourceEvidenceAdmission.Receipt(), i + 1);
    Object controlPacket = new Object();
    var control = book.offer(connection, grant, controlPacket, new ResourceEvidenceAdmission.Receipt(), 5);
    assertFalse(control.accepted());
    assertTrue(book.start(control, connection, grant, controlPacket));
    assertEquals("wrong_session", service.handleAdmitted(grant, request(grant, "2", "snapshot", null), 5, control).reason());
    assertEquals(0, reads.get());
    book.clearConnection(connection);
  }
}
