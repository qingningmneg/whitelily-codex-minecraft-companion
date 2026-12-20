package io.github.whitelily.bridge;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;

/** Operation-local facts only; production capture must prove their vanilla origin. */
public final class CraftTransferLedger {
  private final Map<String, TakeState> takes = new LinkedHashMap<>();
  private final Map<String, Transfer> transfers = new LinkedHashMap<>();
  private boolean verified = true;
  private ResourceEvidenceProtocol.Craft sealed;

  public void beginTake(String handlerId, String takeId, String itemName, long takenCount) {
    requireActive();
    if (!verified) return;
    if (!counter(handlerId) || !counter(takeId) || itemName == null || itemName.length() > 256
        || !itemName.matches("[a-z0-9_.-]+:[a-z0-9_./-]+") || takenCount < 1 || takenCount > 127) {
      invalidate();
      return;
    }
    TakeState existing = takes.get(takeId);
    if (existing != null) {
      if (!existing.handlerId.equals(handlerId) || !existing.itemName.equals(itemName) || existing.taken != takenCount) invalidate();
      return;
    }
    for (TakeState take : takes.values()) {
      if (take.handlerId.equals(handlerId)) { invalidate(); return; }
    }
    if (takes.size() >= 64) { invalidate(); return; }
    takes.put(takeId, new TakeState(handlerId, itemName, takenCount));
  }
  public void commitUsableTransfer(String takeId, String transferId, long count) {
    requireActive();
    if (!verified) return;
    if (!counter(takeId) || !counter(transferId)) { invalidate(); return; }
    TakeState take = takes.get(takeId);
    if (take == null) { invalidate(); return; }
    Transfer event = new Transfer(takeId, count);
    Transfer previous = transfers.get(transferId);
    if (previous != null) {
      if (!previous.equals(event)) invalidate();
      return;
    }
    if (take.closed) return;
    if (count <= 0 || count > take.remaining) { invalidate(); return; }
    take.remaining -= count;
    take.usable += count;
    transfers.put(transferId, event);
  }
  public void discardRemainder(String takeId) {
    requireActive();
    TakeState take = takes.get(takeId);
    if (take == null) { invalidate(); return; }
    take.remaining = 0;
    take.closed = true;
  }
  public void invalidate() { if (sealed == null) verified = false; }
  public ResourceEvidenceProtocol.Craft seal() {
    if (sealed == null) {
      var facts = new ArrayList<ResourceEvidenceProtocol.Take>();
      for (var entry : takes.entrySet()) {
        if (entry.getValue().usable > 0) facts.add(new ResourceEvidenceProtocol.Take(entry.getKey(), entry.getValue().itemName, entry.getValue().usable));
      }
      sealed = new ResourceEvidenceProtocol.Craft(verified, facts);
    }
    return sealed;
  }
  private void requireActive() { if (sealed != null) throw new IllegalStateException("RESOURCE_CRAFT_SCOPE_SEALED"); }
  private static boolean counter(String value) {
    if (value == null || !value.matches("[1-9][0-9]{0,18}")) return false;
    try { return Long.parseLong(value) > 0; } catch (NumberFormatException ignored) { return false; }
  }
  private record Transfer(String takeId, long count) {}
  private static final class TakeState {
    final String handlerId, itemName;
    final long taken;
    long remaining, usable;
    boolean closed;
    TakeState(String handlerId, String itemName, long taken) {
      this.handlerId = handlerId;
      this.itemName = itemName;
      this.taken = this.remaining = taken;
    }
  }
}
