package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class ResourceEvidenceAdmissionTest {
  @Test
  void queuedPacketReentryKeepsOneExactReservationAndDispatchesOnce() {
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object(), owner = new Object(), packet = new Object();
    var receipt = new ResourceEvidenceAdmission.Receipt();
    var ticket = book.offer(connection, owner, packet, receipt, 0);
    assertTrue(ticket.accepted());
    assertTrue(book.markQueued(ticket));
    assertSame(ticket, book.offer(connection, owner, packet, receipt, 1));
    assertFalse(book.markQueued(ticket));
    assertTrue(book.start(ticket, connection, owner, packet));
    assertTrue(ticket.isDispatchingFor(owner));
    assertFalse(book.start(ticket, connection, owner, packet));
    book.finish(ticket);
    assertFalse(ticket.isDispatchingFor(owner));
    assertNull(book.offer(connection, owner, packet, receipt, 2));
  }

  @Test
  void pendingLimitIsFourAndLimitControlRepliesAreBoundedNotEarlyDispatch() {
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object(), owner = new Object();
    List<ResourceEvidenceAdmission.Ticket> admitted = new ArrayList<>();
    for (int i = 0; i < 4; i++) {
      var ticket = book.offer(connection, owner, new Object(), new ResourceEvidenceAdmission.Receipt(), i);
      assertTrue(ticket.accepted());
      admitted.add(ticket);
    }
    var limited = book.offer(connection, owner, new Object(), new ResourceEvidenceAdmission.Receipt(), 4);
    assertNotNull(limited);
    assertFalse(limited.accepted());
    assertEquals("limit", limited.reason());
    assertFalse(limited.isDispatchingFor(owner));
    for (int i = 5; i < 100; i++) assertNull(book.offer(connection, owner, new Object(), new ResourceEvidenceAdmission.Receipt(), i));
    book.finish(admitted.get(0));
    book.finish(limited);
    // All raw offers (including rejected/malformed candidates) burned the rate budget.
    var stillRateLimited = book.offer(connection, owner, new Object(), new ResourceEvidenceAdmission.Receipt(), 100);
    assertFalse(stillRateLimited.accepted());
    book.finish(stillRateLimited);
    var afterWindow = book.offer(connection, owner, new Object(), new ResourceEvidenceAdmission.Receipt(), 1001);
    assertTrue(afterWindow.accepted());
  }

  @Test
  void packetConnectionAndOwnerIdentityCannotBorrowAnotherTicket() {
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object(), owner = new Object(), packet = new Object();
    var receipt = new ResourceEvidenceAdmission.Receipt();
    var ticket = book.offer(connection, owner, packet, receipt, 0);
    assertNull(book.offer(connection, owner, new Object(), receipt, 0));
    assertNull(book.offer(new Object(), owner, packet, receipt, 0));
    assertNull(book.offer(connection, new Object(), packet, receipt, 0));
    assertFalse(book.start(ticket, connection, new Object(), packet));
    assertFalse(book.start(ticket, new Object(), owner, packet));
    assertFalse(book.start(ticket, connection, owner, new Object()));
    assertTrue(book.start(ticket, connection, owner, packet));
    book.finish(ticket);
  }

  @Test
  void anotherReceiptCannotOverwriteAnAlreadyReservedExactPacket() {
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object(), owner = new Object(), packet = new Object();
    var first = book.offer(connection, owner, packet, new ResourceEvidenceAdmission.Receipt(), 0);
    assertNull(book.offer(connection, owner, packet, new ResourceEvidenceAdmission.Receipt(), 1));
    assertTrue(book.start(first, connection, owner, packet));
    assertTrue(first.isDispatchingFor(owner));
    book.finish(first);
  }

  @Test
  void oldConnectionOrOwnerCleanupCannotReleaseOrInvalidateNewWork() {
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object(), oldOwner = new Object(), nextOwner = new Object();
    Object oldPacket = new Object(), nextPacket = new Object();
    var old = book.offer(connection, oldOwner, oldPacket, new ResourceEvidenceAdmission.Receipt(), 0);
    var next = book.offer(connection, nextOwner, nextPacket, new ResourceEvidenceAdmission.Receipt(), 1);
    book.invalidateOwner(oldOwner);
    assertFalse(book.start(old, connection, oldOwner, oldPacket));
    assertTrue(book.start(next, connection, nextOwner, nextPacket));
    book.finish(old);
    assertTrue(next.isDispatchingFor(nextOwner));
    book.clearConnection(new Object());
    assertTrue(next.isDispatchingFor(nextOwner));
    book.clearConnection(connection);
    assertFalse(next.isDispatchingFor(nextOwner));
    var fresh = book.offer(connection, nextOwner, new Object(), new ResourceEvidenceAdmission.Receipt(), 2);
    assertTrue(fresh.accepted());
    book.finish(next);
    book.finish(next);
    assertTrue(fresh.accepted());
    book.finish(fresh);
  }

  @Test
  void malformedOrDuplicatePayloadCannotBypassRawIngressRateAccounting() {
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object(), owner = new Object();
    for (int i = 0; i < 16; i++) {
      var ticket = book.offer(connection, owner, new Object(), new ResourceEvidenceAdmission.Receipt(), i);
      assertTrue(ticket.accepted());
      book.finish(ticket); // Decode failure still consumed one admission.
    }
    var limited = book.offer(connection, owner, new Object(), new ResourceEvidenceAdmission.Receipt(), 16);
    assertFalse(limited.accepted());
    assertEquals("limit", limited.reason());
  }

  @Test
  void onlyAnAcceptedStartedTicketCanPrepayExactlyOneRequestForItsOwner() {
    var book = new ResourceEvidenceAdmission();
    Object connection = new Object(), owner = new Object(), packet = new Object();
    var ticket = book.offer(connection, owner, packet, new ResourceEvidenceAdmission.Receipt(), 0);
    assertFalse(ticket.consume(owner));
    assertTrue(book.start(ticket, connection, owner, packet));
    assertFalse(ticket.consume(new Object()));
    assertTrue(ticket.consume(owner));
    assertFalse(ticket.consume(owner));
    book.finish(ticket);
    assertFalse(ticket.consume(owner));
    for (int i = 0; i < 4; i++) assertTrue(book.offer(connection, owner, new Object(), new ResourceEvidenceAdmission.Receipt(), i + 1).accepted());
    Object rejectedPacket = new Object();
    var rejected = book.offer(connection, owner, rejectedPacket, new ResourceEvidenceAdmission.Receipt(), 5);
    assertTrue(book.start(rejected, connection, owner, rejectedPacket));
    assertTrue(rejected.isDispatchingFor(owner));
    assertFalse(rejected.consume(owner));
    book.finish(rejected);
  }
}
