package io.github.whitelily.bridge;

import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

public final class ApprovedProfileRegistry {
  private static final AtomicReference<Approval> APPROVAL = new AtomicReference<>();

  private ApprovedProfileRegistry() {}

  public static boolean completeForEvidence(
      BridgeConnectionApprovalAccess connection, Object integratedServer, UUID profileId,
      String profileName, BooleanSupplier activeServer, Object actualPlayer) {
    synchronized (ConnectionEvidenceGrants.class) {
      if (!consumeApproval(connection, integratedServer, profileId, profileName, activeServer)
          || actualPlayer == null) return false;
      ConnectionEvidenceGrants.issueAfterApproval(integratedServer, connection, actualPlayer, activeServer);
      if (ConnectionEvidenceGrants.current(integratedServer, connection, actualPlayer).isEmpty()) return false;
      APPROVAL.set(new Approval(integratedServer, activeServer, connection, actualPlayer));
      return true;
    }
  }

  public static boolean complete(
      BridgeConnectionApprovalAccess connection,
      Object integratedServer,
      UUID profileId,
      String profileName,
      BooleanSupplier activeServer) {
    synchronized (ConnectionEvidenceGrants.class) {
      if (!consumeApproval(connection, integratedServer, profileId, profileName, activeServer)) return false;
      ConnectionEvidenceGrants.invalidateCurrent();
      APPROVAL.set(new Approval(integratedServer, activeServer, connection, null));
      return true;
    }
  }

  private static boolean consumeApproval(
      BridgeConnectionApprovalAccess connection, Object integratedServer, UUID profileId,
      String profileName, BooleanSupplier activeServer) {
    if (connection == null
        || !connection.whitelily$takePendingApproval(integratedServer, profileId)
        || integratedServer == null
        || activeServer == null
        || !WhiteLilyBridge.WHITE_LILY_OFFLINE_UUID.equals(profileId)
        || !WhiteLilyBridge.WHITE_LILY_USERNAME.equals(profileName)
        || !isActive(activeServer)) {
      return false;
    }
    return true;
  }

  public static void revoke(Object integratedServer, UUID profileId) {
    synchronized (ConnectionEvidenceGrants.class) {
      if (!WhiteLilyBridge.WHITE_LILY_OFFLINE_UUID.equals(profileId)) {
        return;
      }
      Approval current = APPROVAL.get();
      if (current != null && current.player == null && current.server == integratedServer) {
        APPROVAL.compareAndSet(current, null);
      }
    }
  }

  static boolean rotateForEvidence(Object server, Object connection, Object oldPlayer, Object newPlayer) {
    synchronized (ConnectionEvidenceGrants.class) {
      Approval current = APPROVAL.get();
      if (newPlayer == null || current == null || !current.matches(server, connection, oldPlayer)
          || ConnectionEvidenceGrants.current(server, connection, oldPlayer).isEmpty()) return false;
      ConnectionEvidenceGrants.rotateWorld(server, connection, oldPlayer, newPlayer);
      if (ConnectionEvidenceGrants.current(server, connection, newPlayer).isEmpty()) return false;
      APPROVAL.set(new Approval(server, current.activeServer, connection, newPlayer));
      return true;
    }
  }

  static void revokeForEvidence(Object server, Object connection, Object player) {
    synchronized (ConnectionEvidenceGrants.class) {
      ConnectionEvidenceGrants.revoke(server, connection, player);
      Approval current = APPROVAL.get();
      if (current != null && current.matches(server, connection, player)) APPROVAL.compareAndSet(current, null);
    }
  }

  static void revokeConnection(Object connection) {
    synchronized (ConnectionEvidenceGrants.class) {
      Approval current = APPROVAL.get();
      if (current == null || current.connection != connection) return;
      ConnectionEvidenceGrants.revoke(current.server, connection, current.player);
      APPROVAL.compareAndSet(current, null);
    }
  }

  public static void clearServer(Object integratedServer) {
    synchronized (ConnectionEvidenceGrants.class) {
      ConnectionEvidenceGrants.clearServer(integratedServer);
      Approval current = APPROVAL.get();
      if (current != null && current.server == integratedServer) {
        APPROVAL.compareAndSet(current, null);
      }
    }
  }

  static boolean isApproved(Object currentIntegratedServer, UUID profileId, String profileName) {
    Approval current = APPROVAL.get();
    return current != null
        && current.server == currentIntegratedServer
        && isActive(current.activeServer)
        && (current.player == null || ConnectionEvidenceGrants.current(current.server, current.connection, current.player).isPresent())
        && WhiteLilyBridge.WHITE_LILY_OFFLINE_UUID.equals(profileId)
        && WhiteLilyBridge.WHITE_LILY_USERNAME.equals(profileName);
  }

  private static boolean isActive(BooleanSupplier activeServer) {
    try {
      return activeServer.getAsBoolean();
    } catch (RuntimeException ignored) {
      return false;
    }
  }

  private static final class Approval {
    private final Object server;
    private final BooleanSupplier activeServer;
    private final Object connection;
    private final Object player;

    private Approval(Object server, BooleanSupplier activeServer, Object connection, Object player) {
      this.server = server;
      this.activeServer = activeServer;
      this.connection = connection;
      this.player = player;
    }
    private boolean matches(Object server, Object connection, Object player) {
      return this.server == server && this.connection == connection && this.player == player;
    }
  }
}
