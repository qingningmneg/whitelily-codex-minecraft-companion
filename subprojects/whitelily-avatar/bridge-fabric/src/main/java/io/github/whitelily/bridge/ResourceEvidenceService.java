package io.github.whitelily.bridge;

import java.util.function.Function;
import java.util.ArrayDeque;
import java.util.IdentityHashMap;
import java.util.Map;
import net.minecraft.server.level.ServerPlayer;

public final class ResourceEvidenceService {
  private final Function<ConnectionEvidenceGrants.Grant, ResourceEvidenceProtocol.InventorySnapshot> inventory;
  private final Function<ConnectionEvidenceGrants.Grant, ResourceEvidenceProtocol.SaveIdentity> identity;
  private final Map<ConnectionEvidenceGrants.Grant, State> states = new IdentityHashMap<>();
  public ResourceEvidenceService() {
    this(grant -> ServerInventorySnapshot.capture((ServerPlayer) grant.player()));
  }
  ResourceEvidenceService(Function<ConnectionEvidenceGrants.Grant, ResourceEvidenceProtocol.InventorySnapshot> inventory) { this(inventory, ServerSaveIdentity::capture); }
  ResourceEvidenceService(Function<ConnectionEvidenceGrants.Grant, ResourceEvidenceProtocol.InventorySnapshot> inventory,
      Function<ConnectionEvidenceGrants.Grant, ResourceEvidenceProtocol.SaveIdentity> identity) { this.inventory = inventory; this.identity = identity; }
  synchronized CraftTransferCapture activeCapture(ConnectionEvidenceGrants.Grant grant, long nowMs) {
    State state = states.get(grant);
    if (state == null) return null;
    if (!grant.isActive() || state.invalidated) { endCapture(state); states.remove(grant); return null; }
    expire(state, nowMs);
    return state.capturing ? null : state.craftCapture;
  }
  static ResourceEvidenceProtocol.EvidenceResponse boundedResponse(ResourceEvidenceProtocol.EvidenceResponse response) {
    try { ResourceEvidenceProtocol.encodeResponse(response); return response; }
    catch (IllegalArgumentException failure) {
      if (!"RESOURCE_EVIDENCE_LIMIT".equals(failure.getMessage())) throw failure;
      return new ResourceEvidenceProtocol.EvidenceResponse(1, response.rid(), response.kind(), response.epoch(), response.seq(),
          "unverified", response.op(), null, null, null, "limit");
    }
  }
  private static void endCapture(State state) {
    if (state.craftCapture != null) state.craftCapture.invalidate();
    state.craftCapture = null;
    state.activeOp = null;
  }
  private static void expire(State state, long nowMs) {
    if (state.activeOp != null && nowMs - state.startedAt >= 90_000) {
      state.expiredOp = state.activeOp;
      endCapture(state);
    }
  }
  synchronized ResourceEvidenceProtocol.EvidenceResponse handleAdmitted(ConnectionEvidenceGrants.Grant grant, ResourceEvidenceProtocol.EvidenceRequest request, long nowMs, ResourceEvidenceAdmission.Ticket ticket) {
    if (ticket == null || !ticket.consume(grant)) return unauthorized(request, "wrong_session");
    return handleRequest(grant, request, nowMs, true);
  }
  public synchronized ResourceEvidenceProtocol.EvidenceResponse handle(ConnectionEvidenceGrants.Grant grant, ResourceEvidenceProtocol.EvidenceRequest request, long nowMs) {
    return handleRequest(grant, request, nowMs, false);
  }
  private ResourceEvidenceProtocol.EvidenceResponse handleRequest(ConnectionEvidenceGrants.Grant grant, ResourceEvidenceProtocol.EvidenceRequest request, long nowMs, boolean admitted) {
    // No caller (including an internal one) may bypass the strict structural contract.
    ResourceEvidenceProtocol.encodeRequest(request);
    states.entrySet().removeIf(entry -> {
      if (entry.getKey().isActive()) return false;
      endCapture(entry.getValue());
      return true;
    });
    if (grant == null || !grant.isActive()) return unauthorized(request, "wrong_session");
    State state = states.computeIfAbsent(grant, ignored -> new State());
    if (state.invalidated) return unauthorized(request, "wrong_session");
    try { state.seq = ResourceEvidenceProtocol.nextCounter(state.seq); }
    catch (IllegalArgumentException ignored) { invalidate(grant); return unauthorized(request, "limit"); }
    ReplyFrame frame = new ReplyFrame(grant, request, state.seq);
    long rid = Long.parseLong(request.rid());
    boolean fresh = rid > state.lastRid;
    if (fresh) state.lastRid = rid;
    if (!admitted) {
      while (!state.requestTimes.isEmpty() && nowMs - state.requestTimes.peekFirst() >= 1000) state.requestTimes.removeFirst();
      if (state.requestTimes.size() >= 16) return frame.reply("unverified", "limit", null, null);
      state.requestTimes.addLast(nowMs);
    }
    if (!fresh) return frame.reply("error", "wrong_session", null, null);
    if (!request.kind().equals("hello") && !grant.epoch().equals(request.epoch())) {
      String reason = grant.epoch().session().equals(request.epoch().session()) ? "world_changed" : "wrong_session";
      return frame.reply("error", reason, null, null);
    }
    if (state.capturing) return frame.reply("unverified", "action_in_progress", null, null);
    expire(state, nowMs);
    return switch (request.kind()) {
      case "hello" -> frame.reply("ready", null, null, null);
      case "identity" -> state.activeOp != null
          ? frame.reply("unverified", "action_in_progress", null, null)
          : captureIdentity(frame, state);
      case "snapshot" -> state.activeOp != null
          ? frame.reply("unverified", "action_in_progress", null, null)
          : capture(frame, state, null);
      case "begin" -> {
        long op = Long.parseLong(request.op());
        if (state.activeOp != null) yield frame.reply("unverified", "action_in_progress", null, null);
        if (op <= state.lastOp) yield frame.reply("error", "wrong_session", null, null);
        state.lastOp = op;
        state.activeOp = request.op();
        state.startedAt = nowMs;
        state.expiredOp = null;
        String operation = request.op();
        state.craftCapture = new CraftTransferCapture(grant.player(), grant.connection(),
            () -> grant.isActive() && !state.invalidated && operation.equals(state.activeOp));
        yield frame.reply("ready", null, null, null);
      }
      case "seal", "cancel" -> {
        if (!request.op().equals(state.activeOp)) yield frame.reply("error",
            request.op().equals(state.expiredOp) ? "timeout" : "wrong_session", null, null);
        // Freeze craft while its exact operation is live, then end active before inventory copy.
        var craft = request.kind().equals("seal") && state.craftCapture != null ? state.craftCapture.seal() : null;
        endCapture(state);
        yield request.kind().equals("seal") ? capture(frame, state, craft) : frame.reply("ready", null, null, null);
      }
      default -> throw new IllegalArgumentException("RESOURCE_EVIDENCE_INVALID");
    };
  }
  private ResourceEvidenceProtocol.EvidenceResponse captureIdentity(ReplyFrame frame, State state) {
    state.capturing = true;
    try {
      var facts = identity.apply(frame.grant());
      if (!frame.grant().isActive() || state.invalidated) return unauthorized(frame.request(), "wrong_session");
      if (facts == null) return frame.reply("unverified", "unsupported", null, null);
      return new ResourceEvidenceProtocol.EvidenceResponse(1, frame.request().rid(), "identity", frame.grant().epoch(), frame.seq(),
          "ready", null, null, null, null, null, facts);
    } catch (RuntimeException failure) {
      return !frame.grant().isActive() || state.invalidated ? unauthorized(frame.request(), "wrong_session")
          : frame.reply("unverified", "unsupported", null, null);
    } finally { state.capturing = false; }
  }
  private ResourceEvidenceProtocol.EvidenceResponse capture(ReplyFrame frame, State state, ResourceEvidenceProtocol.Craft craft) {
    ConnectionEvidenceGrants.Grant grant = frame.grant();
    ResourceEvidenceProtocol.EvidenceRequest request = frame.request();
    state.capturing = true;
    try {
      var facts = inventory.apply(grant);
      if (!grant.isActive() || state.invalidated) return unauthorized(request, "wrong_session");
      var response = frame.reply(facts.complete() ? "ready" : "unverified", facts.complete() ? null : "inventory_incomplete", facts, craft);
      return boundedResponse(response);
    } catch (RuntimeException ignored) {
      if (!grant.isActive() || state.invalidated) return unauthorized(request, "wrong_session");
      return frame.reply("unverified", "inventory_incomplete", null, null);
    } finally {
      state.capturing = false;
    }
  }
  public synchronized void invalidate(ConnectionEvidenceGrants.Grant grant) {
    if (grant == null) return;
    State state = states.remove(grant);
    if (state != null) {
      state.invalidated = true;
      endCapture(state);
      state.requestTimes.clear();
    }
    grant.invalidate();
  }
  private static ResourceEvidenceProtocol.EvidenceResponse unauthorized(ResourceEvidenceProtocol.EvidenceRequest request, String reason) {
    return new ResourceEvidenceProtocol.EvidenceResponse(1, request.rid(), request.kind(), null, null, "error", null, null, null, null, reason);
  }
  private record ReplyFrame(ConnectionEvidenceGrants.Grant grant, ResourceEvidenceProtocol.EvidenceRequest request, String seq) {
    ResourceEvidenceProtocol.EvidenceResponse reply(String status, String reason, ResourceEvidenceProtocol.InventorySnapshot inventory, ResourceEvidenceProtocol.Craft craft) {
      boolean operation = request.kind().equals("begin") || request.kind().equals("seal") || request.kind().equals("cancel");
      return new ResourceEvidenceProtocol.EvidenceResponse(1, request.rid(), request.kind(), grant.epoch(), seq, status, operation ? request.op() : null,
          request.kind().equals("hello") && status.equals("ready") ? new ResourceEvidenceProtocol.Capabilities(true, true) : null, inventory, craft, reason);
    }
  }
  private static final class State {
    String seq = "0";
    long lastRid, lastOp, startedAt;
    String activeOp, expiredOp;
    boolean invalidated, capturing;
    CraftTransferCapture craftCapture;
    final ArrayDeque<Long> requestTimes = new ArrayDeque<>();
  }
}
