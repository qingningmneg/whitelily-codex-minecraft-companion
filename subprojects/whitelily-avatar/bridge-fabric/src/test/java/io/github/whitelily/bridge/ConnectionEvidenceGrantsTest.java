package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.Test;

class ConnectionEvidenceGrantsTest {
  private static final UUID ID = UUID.fromString("4c9f0cd1-8920-3a2d-b96a-ecfe5ebd8ab9");
  private record Player(UUID id) {}

  @Test
  void onlyConsumedApprovalAndExactConnectionPlayerObjectsAuthorize() {
    Object server = new Object();
    PendingProfileApprovalSlot connection = new PendingProfileApprovalSlot();
    Player player = new Player(ID);
    assertFalse(ApprovedProfileRegistry.completeForEvidence(connection, server, ID, "WhiteLily", () -> true, player));
    assertTrue(ConnectionEvidenceGrants.current(server, connection, player).isEmpty());
    approve(server, connection, player, () -> true);
    assertTrue(ConnectionEvidenceGrants.current(server, connection, player).isPresent());
    assertTrue(ConnectionEvidenceGrants.current(server, new PendingProfileApprovalSlot(), player).isEmpty());
    assertTrue(ConnectionEvidenceGrants.current(server, connection, new Player(ID)).isEmpty());
    assertTrue(ConnectionEvidenceGrants.current(new Object(), connection, player).isEmpty());
    assertFalse(ApprovedProfileRegistry.completeForEvidence(connection, server, ID, "WhiteLily", () -> true, player));
    ApprovedProfileRegistry.clearServer(server);
  }

  @Test
  void replacementInvalidatesHeldGrantAndOldRemoveCannotRevokeReplacement() {
    Object server = new Object();
    PendingProfileApprovalSlot oldConnection = new PendingProfileApprovalSlot();
    Object oldPlayer = new Player(ID);
    approve(server, oldConnection, oldPlayer, () -> true);
    var old = ConnectionEvidenceGrants.current(server, oldConnection, oldPlayer).orElseThrow();
    PendingProfileApprovalSlot nextConnection = new PendingProfileApprovalSlot();
    Object nextPlayer = new Player(ID);
    approve(server, nextConnection, nextPlayer, () -> true);
    assertFalse(old.isActive());
    ConnectionEvidenceGrants.revoke(server, oldConnection, oldPlayer);
    ApprovedProfileRegistry.revoke(server, ID); // UUID-only legacy removal cannot identify a new grant.
    assertTrue(ConnectionEvidenceGrants.current(server, nextConnection, nextPlayer).isPresent());
    ConnectionEvidenceGrants.revoke(server, nextConnection, nextPlayer);
    assertTrue(ConnectionEvidenceGrants.current(server, nextConnection, nextPlayer).isEmpty());
    ApprovedProfileRegistry.clearServer(server);
  }

  @Test
  void rotationRequiresExactOldOwnershipAndCannotResurrectOldEpoch() {
    Object server = new Object();
    var connection = new PendingProfileApprovalSlot();
    Object player = new Player(ID), nextPlayer = new Player(ID);
    approve(server, connection, player, () -> true);
    var old = ConnectionEvidenceGrants.current(server, connection, player).orElseThrow();
    ConnectionEvidenceGrants.rotateWorld(server, new Object(), player, nextPlayer);
    ConnectionEvidenceGrants.rotateWorld(server, connection, new Player(ID), nextPlayer);
    assertSame(old, ConnectionEvidenceGrants.current(server, connection, player).orElseThrow());
    ConnectionEvidenceGrants.rotateWorld(server, connection, player, nextPlayer);
    assertFalse(old.isActive());
    var next = ConnectionEvidenceGrants.current(server, connection, nextPlayer).orElseThrow();
    assertEquals(old.epoch().session(), next.epoch().session());
    assertNotEquals(old.epoch().world(), next.epoch().world());
    ConnectionEvidenceGrants.revoke(server, connection, player);
    assertSame(next, ConnectionEvidenceGrants.current(server, connection, nextPlayer).orElseThrow());
    ApprovedProfileRegistry.clearServer(server);
    assertFalse(next.isActive());
  }

  @Test
  void inactiveOrThrowingServerPermanentlyClosesGrant() {
    Object server = new Object();
    var connection = new PendingProfileApprovalSlot();
    Object player = new Object();
    AtomicBoolean active = new AtomicBoolean(true);
    approve(server, connection, player, active::get);
    var grant = ConnectionEvidenceGrants.current(server, connection, player).orElseThrow();
    active.set(false);
    assertFalse(grant.isActive());
    active.set(true);
    assertTrue(ConnectionEvidenceGrants.current(server, connection, player).isEmpty());
    AtomicBoolean throwsNow = new AtomicBoolean(false);
    approve(server, connection, player, () -> { if (throwsNow.get()) throw new IllegalStateException("private"); return true; });
    var throwing = ConnectionEvidenceGrants.current(server, connection, player).orElseThrow();
    throwsNow.set(true);
    assertFalse(throwing.isActive());
    throwsNow.set(false);
    assertFalse(throwing.isActive());
    ApprovedProfileRegistry.clearServer(server);
  }

  @Test
  void oldServerStopAndLegacyApprovalCannotAffectNewGrant() {
    Object server = new Object(), nextServer = new Object(), player = new Object();
    var connection = new PendingProfileApprovalSlot();
    approve(server, connection, player, () -> true);
    var old = ConnectionEvidenceGrants.current(server, connection, player).orElseThrow();
    approve(nextServer, connection, player, () -> true);
    assertFalse(old.isActive());
    ApprovedProfileRegistry.clearServer(server);
    assertTrue(ConnectionEvidenceGrants.current(nextServer, connection, player).isPresent());
    ApprovedProfileRegistry.clearServer(nextServer);
    connection.mark(server, ID);
    assertTrue(ApprovedProfileRegistry.complete(connection, server, ID, "WhiteLily", () -> true));
    assertTrue(ConnectionEvidenceGrants.current(server, connection, player).isEmpty());
    ApprovedProfileRegistry.clearServer(server);
  }

  @Test
  void nullPlayerAndWrongProfileNeverIssueGrant() {
    Object server = new Object();
    var connection = new PendingProfileApprovalSlot();
    connection.mark(server, ID);
    assertFalse(ApprovedProfileRegistry.completeForEvidence(connection, server, ID, "WhiteLily", () -> true, null));
    assertFalse(ApprovedProfileRegistry.completeForEvidence(connection, server, ID, "WhiteLily", () -> true, new Object()));
    connection.mark(server, ID);
    assertFalse(ApprovedProfileRegistry.completeForEvidence(connection, server, ID, "whiteLily", () -> true, new Object()));
    ApprovedProfileRegistry.clearServer(server);
  }

  private static void approve(Object server, PendingProfileApprovalSlot connection, Object player, BooleanSupplier active) {
    connection.mark(server, ID);
    assertTrue(ApprovedProfileRegistry.completeForEvidence(connection, server, ID, "WhiteLily", active, player));
  }
}
