package io.github.whitelily.bridge;

import java.util.Optional;
import java.util.UUID;
import java.util.function.BooleanSupplier;

public final class ConnectionEvidenceGrants {
  private static Grant current;
  private ConnectionEvidenceGrants() {}
  public static synchronized Optional<Grant> current(Object server, Object connection, Object player) {
    Grant grant = current;
    return grant != null && grant.matches(server, connection, player) && grant.isActive()
        ? Optional.of(grant) : Optional.empty();
  }
  public static synchronized void revoke(Object server, Object connection, Object player) {
    if (current != null && current.matches(server, connection, player)) current.close();
  }
  static synchronized Optional<Grant> observeWorld(Object server, Object connection, Object player, Object world) {
    Optional<Grant> held = current(server, connection, player);
    if (world == null || held.isEmpty()) return Optional.empty();
    Grant grant = held.orElseThrow();
    if (grant.observedWorld != null && grant.observedWorld != world) {
      rotateWorld(server, connection, player, player);
      held = current(server, connection, player);
      if (held.isEmpty()) return held;
      grant = held.orElseThrow();
    }
    grant.observedWorld = world;
    return held;
  }
  public static synchronized void rotateWorld(Object server, Object connection, Object oldPlayer, Object newPlayer) {
    Grant old = current;
    if (newPlayer == null || old == null || !old.matches(server, connection, oldPlayer) || !old.isActive()) return;
    BooleanSupplier active = old.activeServer;
    ResourceEvidenceProtocol.Epoch epoch = new ResourceEvidenceProtocol.Epoch(old.epoch.session(), UUID.randomUUID().toString());
    old.close();
    current = new Grant(server, connection, newPlayer, active, epoch);
  }
  public static synchronized void clearServer(Object server) {
    if (current != null && current.server == server) current.close();
  }
  static synchronized void invalidateCurrent() {
    if (current != null) current.close();
  }
  /** Only the one-shot approval completion calls this package-private issuer. */
  static synchronized void issueAfterApproval(Object server, Object connection, Object player, BooleanSupplier activeServer) {
    if (server == null || connection == null || player == null || activeServer == null) return;
    try { if (!activeServer.getAsBoolean()) return; } catch (RuntimeException ignored) { return; }
    invalidateCurrent();
    current = new Grant(server, connection, player, activeServer,
        new ResourceEvidenceProtocol.Epoch(UUID.randomUUID().toString(), UUID.randomUUID().toString()));
  }
  public static final class Grant {
    private Object server;
    private Object connection;
    private Object player;
    private Object observedWorld;
    private BooleanSupplier activeServer;
    private final ResourceEvidenceProtocol.Epoch epoch;
    private boolean closed;

    private Grant(Object server, Object connection, Object player, BooleanSupplier activeServer, ResourceEvidenceProtocol.Epoch epoch) {
      this.server = server;
      this.connection = connection;
      this.player = player;
      this.activeServer = activeServer;
      this.epoch = epoch;
    }
    private boolean matches(Object server, Object connection, Object player) {
      return !closed && this.server == server && this.connection == connection && this.player == player;
    }
    public boolean isActive() {
      synchronized (ConnectionEvidenceGrants.class) {
        if (closed) return false;
        boolean active;
        try { active = activeServer.getAsBoolean(); } catch (RuntimeException ignored) { active = false; }
        if (!active || closed) { close(); return false; }
        return true;
      }
    }
    public ResourceEvidenceProtocol.Epoch epoch() { return epoch; }
    void invalidate() {
      synchronized (ConnectionEvidenceGrants.class) { close(); }
    }
    Object player() {
      synchronized (ConnectionEvidenceGrants.class) { return isActive() ? player : null; }
    }
    Object connection() {
      synchronized (ConnectionEvidenceGrants.class) { return isActive() ? connection : null; }
    }
    private void close() {
      closed = true;
      server = null;
      connection = null;
      player = null;
      observedWorld = null;
      activeServer = null;
      if (current == this) current = null;
    }
    @Override public String toString() { return "ConnectionEvidenceGrant[redacted]"; }
  }
}
