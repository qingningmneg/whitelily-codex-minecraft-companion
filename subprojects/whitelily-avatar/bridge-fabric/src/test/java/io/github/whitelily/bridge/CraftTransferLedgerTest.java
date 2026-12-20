package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class CraftTransferLedgerTest {
  @Test
  void conflictingCountReplayAfterDiscardInvalidatesWithoutAddingOutput() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 4);
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.discardRemainder("1");
    ledger.commitUsableTransfer("1", "1", 2);
    var craft = ledger.seal();
    assertFalse(craft.verified());
    assertEquals(1, craft.takes().getFirst().usableCount());
  }

  @Test
  void reusedTransferForDifferentClosedTakeInvalidatesWithoutAddingOutput() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 1);
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.discardRemainder("1");
    ledger.beginTake("2", "2", "minecraft:bread", 1);
    ledger.discardRemainder("2");
    ledger.commitUsableTransfer("2", "1", 1);
    var craft = ledger.seal();
    assertFalse(craft.verified());
    assertEquals(1, craft.takes().size());
    assertEquals(1, craft.takes().getFirst().usableCount());
  }

  @Test
  void exactReplayAndNewTransferAfterDiscardCannotReviveBalance() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 4);
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.discardRemainder("1");
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.commitUsableTransfer("1", "2", 3);
    var craft = ledger.seal();
    assertTrue(craft.verified());
    assertEquals(1, craft.takes().getFirst().usableCount());
  }

  @Test
  void malformedIdsItemsAndNonStackCountsCannotProduceVerifiedFacts() {
    for (String id : new String[] {null, "", "0", "01", "-1", "1e1", "9223372036854775808"}) {
      var handler = new CraftTransferLedger();
      handler.beginTake(id, "1", "minecraft:bread", 1);
      assertFalse(handler.seal().verified(), "invalid handler ID: " + id);
      var take = new CraftTransferLedger();
      take.beginTake("1", id, "minecraft:bread", 1);
      assertFalse(take.seal().verified(), "invalid take ID: " + id);
      var transfer = new CraftTransferLedger();
      transfer.beginTake("1", "1", "minecraft:bread", 1);
      transfer.commitUsableTransfer("1", id, 1);
      assertFalse(transfer.seal().verified(), "invalid transfer ID: " + id);
    }
    for (String item : new String[] {null, "", "bread", "minecraft:BREAD", "minecraft:bread with text", "minecraft:" + "x".repeat(247)}) {
      var ledger = new CraftTransferLedger();
      ledger.beginTake("1", "1", item, 1);
      assertFalse(ledger.seal().verified());
    }
    for (long count : new long[] {0, -1, 128, Long.MAX_VALUE}) {
      var ledger = new CraftTransferLedger();
      ledger.beginTake("1", "1", "minecraft:bread", count);
      assertFalse(ledger.seal().verified());
    }
  }

  @Test
  void oneHandlerCannotCreateTwoDistinctTakeTokens() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 1);
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.beginTake("1", "2", "minecraft:bread", 1);
    ledger.commitUsableTransfer("2", "2", 1);
    var craft = ledger.seal();
    assertFalse(craft.verified());
    assertEquals(1, craft.takes().getFirst().usableCount());
    assertEquals(1, craft.takes().size());
  }

  @Test
  void conflictingTransferIdentityDoesNotCreditAnotherTokenOrErasePriorOutput() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 1);
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.beginTake("2", "2", "minecraft:bread", 1);
    ledger.commitUsableTransfer("2", "1", 1);
    var craft = ledger.seal();
    assertFalse(craft.verified());
    assertEquals(1, craft.takes().size());
    assertEquals(1, craft.takes().getFirst().usableCount());
  }

  @Test
  void replayedTakeAfterDiscardDoesNotReviveItsBalance() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 4);
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.discardRemainder("1");
    ledger.beginTake("1", "1", "minecraft:bread", 4);
    ledger.commitUsableTransfer("1", "2", 3);
    var craft = ledger.seal();
    assertTrue(craft.verified());
    assertEquals(1, craft.takes().getFirst().usableCount());
  }
  @Test
  void creditedOutputReinsertionNeverReplenishesDiscardedBalance() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 4);
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.discardRemainder("1");
    for (int transfer = 2; transfer <= 11; transfer++)
      ledger.commitUsableTransfer("1", Integer.toString(transfer), 1);
    var sealed = ledger.seal();
    assertTrue(sealed.verified());
    assertEquals(1, sealed.takes().size());
    assertEquals(new ResourceEvidenceProtocol.Take("1", "minecraft:bread", 1), sealed.takes().getFirst());
  }

  @Test
  void splitUsableTransfersAndDuplicateCallbacksCountExactlyOnce() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:oak_planks", 4);
    ledger.beginTake("1", "1", "minecraft:oak_planks", 4);
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.commitUsableTransfer("1", "1", 1);
    ledger.commitUsableTransfer("1", "2", 3);
    var craft = ledger.seal();
    assertTrue(craft.verified());
    assertEquals(4, craft.takes().getFirst().usableCount());
  }

  @Test
  void cursorOnlyAndFullInventoryProduceNoUsableOutput() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 1);
    var craft = ledger.seal();
    assertTrue(craft.verified());
    assertTrue(craft.takes().isEmpty());
  }

  @Test
  void unknownTokenAndConflictingDuplicateCannotCreateCraftFacts() {
    var unknown = new CraftTransferLedger();
    unknown.commitUsableTransfer("1", "1", 2);
    assertFalse(unknown.seal().verified());
    var conflicting = new CraftTransferLedger();
    conflicting.beginTake("1", "1", "minecraft:bread", 1);
    conflicting.beginTake("2", "1", "minecraft:bread", 2);
    conflicting.commitUsableTransfer("1", "1", 2);
    assertFalse(conflicting.seal().verified());
    assertTrue(conflicting.seal().takes().isEmpty());
  }

  @Test
  void giftsCannotIncreaseTakenCapacityAndOverTransferIsUnverified() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 1);
    ledger.commitUsableTransfer("1", "1", 3);
    var craft = ledger.seal();
    assertFalse(craft.verified());
    assertTrue(craft.takes().isEmpty());
  }

  @Test
  void sixtyFifthTakeNeverBecomesTruncatedVerifiedEvidence() {
    var ledger = new CraftTransferLedger();
    for (int take = 1; take <= 65; take++) {
      String id = Integer.toString(take);
      ledger.beginTake(id, id, "minecraft:bread", 1);
      ledger.commitUsableTransfer(id, id, 1);
    }
    var craft = ledger.seal();
    assertFalse(craft.verified());
    assertTrue(craft.takes().size() <= 64);
  }

  @Test
  void invalidationAndSealingCannotBeReversedByLateEvents() {
    var ledger = new CraftTransferLedger();
    ledger.beginTake("1", "1", "minecraft:bread", 1);
    ledger.commitUsableTransfer("1", "1", 1);
    var sealed = ledger.seal();
    assertThrows(IllegalStateException.class, () -> ledger.beginTake("2", "2", "minecraft:bread", 1));
    assertThrows(IllegalStateException.class, () -> ledger.commitUsableTransfer("1", "2", 1));
    assertEquals(sealed, ledger.seal());
    assertThrows(UnsupportedOperationException.class, () -> sealed.takes().clear());
    var unsupported = new CraftTransferLedger();
    unsupported.invalidate();
    assertFalse(unsupported.seal().verified());
  }
}
