package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.UUID;
import org.junit.jupiter.api.Test;

class ResourceEvidenceLifecycleTest {
  private static final UUID ID = UUID.fromString("4c9f0cd1-8920-3a2d-b96a-ecfe5ebd8ab9");
  private static ConnectionEvidenceGrants.Grant approve(Object server, PendingProfileApprovalSlot connection, Object player) {
    connection.mark(server, ID);
    assertTrue(ApprovedProfileRegistry.completeForEvidence(connection, server, ID, "WhiteLily", () -> true, player));
    return ConnectionEvidenceGrants.current(server, connection, player).orElseThrow();
  }
  @Test
  void stalePlayerRemovalOnReusedConnectionCannotRevokeReplacementRoleOrGrant() {
    Object server = new Object(), oldPlayer = new Object(), nextPlayer = new Object();
    var connection = new PendingProfileApprovalSlot();
    var old = approve(server, connection, oldPlayer);
    ResourceEvidenceNetworking.rotateWorld(server, connection, oldPlayer, nextPlayer);
    var next = ConnectionEvidenceGrants.current(server, connection, nextPlayer).orElseThrow();
    assertFalse(old.isActive());
    assertEquals(old.epoch().session(), next.epoch().session());
    assertNotEquals(old.epoch().world(), next.epoch().world());
    ResourceEvidenceNetworking.revokePlayer(server, connection, oldPlayer);
    assertTrue(next.isActive());
    assertTrue(ApprovedProfileRegistry.isApproved(server, ID, "WhiteLily"));
    ResourceEvidenceNetworking.revokePlayer(server, connection, nextPlayer);
    assertFalse(next.isActive());
    assertFalse(ApprovedProfileRegistry.isApproved(server, ID, "WhiteLily"));
  }
  @Test
  void exactConnectionDisconnectRevokesEvenBeforeAnyEvidenceRequest() {
    Object server = new Object(), player = new Object();
    var connection = new PendingProfileApprovalSlot();
    var grant = approve(server, connection, player);
    ResourceEvidenceNetworking.clearConnection(connection);
    assertFalse(grant.isActive());
    assertFalse(ApprovedProfileRegistry.isApproved(server, ID, "WhiteLily"));
  }
  @Test
  void oldConnectionAndServerStopCannotClearNewPublishedInstance() {
    Object oldServer = new Object(), nextServer = new Object(), player = new Object();
    var oldConnection = new PendingProfileApprovalSlot();
    var old = approve(oldServer, oldConnection, player);
    var nextConnection = new PendingProfileApprovalSlot();
    var next = approve(nextServer, nextConnection, new Object());
    ResourceEvidenceNetworking.clearConnection(oldConnection);
    ResourceEvidenceNetworking.clearServer(oldServer);
    assertFalse(old.isActive());
    assertTrue(next.isActive());
    assertTrue(ApprovedProfileRegistry.isApproved(nextServer, ID, "WhiteLily"));
    ResourceEvidenceNetworking.clearServer(nextServer);
    assertFalse(next.isActive());
    assertFalse(ApprovedProfileRegistry.isApproved(nextServer, ID, "WhiteLily"));
  }
  @Test
  void wrongConnectionCannotRotateAndSamePlayerDimensionChangeStillRotates() {
    Object server = new Object(), player = new Object();
    var connection = new PendingProfileApprovalSlot();
    var original = approve(server, connection, player);
    ResourceEvidenceNetworking.rotateWorld(server, new Object(), player, new Object());
    assertSame(original, ConnectionEvidenceGrants.current(server, connection, player).orElseThrow());
    ResourceEvidenceNetworking.rotateWorld(server, connection, player, player);
    var rotated = ConnectionEvidenceGrants.current(server, connection, player).orElseThrow();
    assertNotSame(original, rotated);
    assertFalse(original.isActive());
    assertEquals(original.epoch().session(), rotated.epoch().session());
    assertNotEquals(original.epoch().world(), rotated.epoch().world());
    ResourceEvidenceNetworking.clearConnection(connection);
  }
  @Test
  void disconnectAndServerStopRevokeBeforeWaitingForTheDispatcherMonitor() throws Exception {
    var field = ResourceEvidenceNetworking.class.getDeclaredField("DISPATCHER");
    field.setAccessible(true);
    Object dispatcher = field.get(null);
    for (boolean stopServer : new boolean[] {false, true}) {
      Object server = new Object(), player = new Object();
      var connection = new PendingProfileApprovalSlot();
      var grant = approve(server, connection, player);
      var started = new java.util.concurrent.CountDownLatch(1);
      Thread cleanup;
      boolean revokedWhileCleanupBlocked;
      synchronized (dispatcher) {
        cleanup = Thread.ofPlatform().start(() -> {
          started.countDown();
          if (stopServer) ResourceEvidenceNetworking.clearServer(server);
          else ResourceEvidenceNetworking.clearConnection(connection);
        });
        assertTrue(started.await(2, java.util.concurrent.TimeUnit.SECONDS));
        long deadline = System.nanoTime() + 1_000_000_000L;
        while (grant.isActive() && System.nanoTime() < deadline) java.util.concurrent.locks.LockSupport.parkNanos(1_000_000);
        revokedWhileCleanupBlocked = !grant.isActive();
      }
      cleanup.join(2000);
      assertFalse(cleanup.isAlive());
      assertTrue(revokedWhileCleanupBlocked, "authority must close before waiting on a capture, stopServer=" + stopServer);
    }
  }

  @Test
  void freshWorldObservationDetectsMissedHookBeforeAnyFactsAreRead() {
    Object server = new Object(), player = new Object(), firstWorld = new Object(), nextWorld = new Object();
    var connection = new PendingProfileApprovalSlot();
    var original = approve(server, connection, player);
    assertSame(original, ConnectionEvidenceGrants.observeWorld(server, connection, player, firstWorld).orElseThrow());
    assertSame(original, ConnectionEvidenceGrants.observeWorld(server, connection, player, firstWorld).orElseThrow());
    assertTrue(ConnectionEvidenceGrants.observeWorld(server, new Object(), player, nextWorld).isEmpty());
    var rotated = ConnectionEvidenceGrants.observeWorld(server, connection, player, nextWorld).orElseThrow();
    assertFalse(original.isActive());
    assertNotSame(original, rotated);
    assertNotEquals(original.epoch().world(), rotated.epoch().world());
    assertSame(rotated, ConnectionEvidenceGrants.observeWorld(server, connection, player, nextWorld).orElseThrow());
    ResourceEvidenceNetworking.clearConnection(connection);
  }
}
