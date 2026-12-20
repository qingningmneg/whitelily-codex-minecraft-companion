package io.github.whitelily.bridge;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.Map;

/** Bounded ingress reservations only; a ticket is never evidence authorization. */
public final class ResourceEvidenceAdmission {
  private final Map<Object, Bucket> connections = new IdentityHashMap<>();
  public static final class Receipt {
    private volatile Ticket ticket;
    private volatile boolean retired;
  }
  public static final class Ticket {
    private volatile ResourceEvidenceAdmission manager;
    private Object connection, owner, packet;
    private Bucket bucket;
    private final boolean accepted;
    private boolean queued, started, consumed;
    private Ticket(ResourceEvidenceAdmission manager, Object connection, Object owner, Object packet, Bucket bucket, boolean accepted) {
      this.manager = manager;
      this.connection = connection;
      this.owner = owner;
      this.packet = packet;
      this.bucket = bucket;
      this.accepted = accepted;
    }
    public boolean accepted() { return accepted; }
    public String reason() { return accepted ? null : "limit"; }
    boolean consume(Object owner) {
      ResourceEvidenceAdmission live = manager;
      if (live == null) return false;
      synchronized (live) {
        if (!accepted || consumed || !isDispatchingFor(owner)) return false;
        consumed = true;
        return true;
      }
    }
    boolean isDispatchingFor(Object owner) {
      ResourceEvidenceAdmission live = manager;
      if (live == null) return false;
      synchronized (live) { return manager == live && started && this.owner == owner && live.owns(this); }
    }
  }
  public synchronized Ticket offer(Object connection, Object owner, Object packet, Receipt receipt, long nowMs) {
    if (connection == null || packet == null || receipt == null) return null;
    Ticket existing = receipt.ticket;
    if (existing != null) return existing.manager == this && existing.connection == connection && existing.owner == owner && existing.packet == packet && owns(existing) ? existing : null;
    if (receipt.retired) return null;
    Bucket bucket = connections.computeIfAbsent(connection, ignored -> new Bucket());
    if (bucket.pending.containsKey(packet) || (bucket.control != null && bucket.control.packet == packet)) {
      receipt.retired = true;
      return null;
    }
    while (!bucket.times.isEmpty() && nowMs - bucket.times.peekFirst() >= 1000) bucket.times.removeFirst();
    boolean inRate = bucket.times.size() < 16;
    if (inRate) bucket.times.addLast(nowMs);
    boolean accepted = inRate && bucket.pending.size() < 4;
    if (!accepted && bucket.control != null) {
      receipt.retired = true;
      return null; // Coalesce overload notifications; never enqueue an unbounded error stream.
    }
    Ticket ticket = new Ticket(this, connection, owner, packet, bucket, accepted);
    receipt.ticket = ticket;
    if (accepted) bucket.pending.put(packet, ticket);
    else bucket.control = ticket;
    return ticket;
  }
  public synchronized boolean markQueued(Ticket ticket) {
    if (!owns(ticket) || ticket.queued || ticket.started) return false;
    ticket.queued = true;
    return true;
  }
  public synchronized boolean start(Ticket ticket, Object connection, Object owner, Object packet) {
    if (!owns(ticket) || ticket.started || ticket.connection != connection || ticket.owner != owner || ticket.packet != packet) return false;
    ticket.started = true;
    return true;
  }
  public synchronized void finish(Ticket ticket) {
    if (ticket == null || ticket.manager != this) return;
    Bucket bucket = ticket.bucket;
    if (bucket.pending.get(ticket.packet) == ticket) bucket.pending.remove(ticket.packet);
    if (bucket.control == ticket) bucket.control = null;
    ticket.connection = null;
    ticket.owner = null;
    ticket.packet = null;
    ticket.bucket = null;
    ticket.manager = null; // Completed payloads retain no live connection, owner or book.
  }
  public synchronized void invalidateOwner(Object owner) {
    if (owner == null) return;
    for (Bucket bucket : connections.values()) {
      for (Ticket ticket : new ArrayList<>(bucket.pending.values())) if (ticket.owner == owner) finish(ticket);
      if (bucket.control != null && bucket.control.owner == owner) finish(bucket.control);
    }
  }
  public synchronized void clearConnection(Object connection) {
    Bucket bucket = connections.remove(connection);
    if (bucket == null) return;
    for (Ticket ticket : new ArrayList<>(bucket.pending.values())) finish(ticket);
    finish(bucket.control);
    bucket.times.clear();
  }
  private boolean owns(Ticket ticket) {
    return ticket != null && ticket.manager == this && connections.get(ticket.connection) == ticket.bucket
        && (ticket.accepted ? ticket.bucket.pending.get(ticket.packet) == ticket : ticket.bucket.control == ticket);
  }
  private static final class Bucket {
    final ArrayDeque<Long> times = new ArrayDeque<>();
    final Map<Object, Ticket> pending = new IdentityHashMap<>();
    Ticket control;
  }
}
