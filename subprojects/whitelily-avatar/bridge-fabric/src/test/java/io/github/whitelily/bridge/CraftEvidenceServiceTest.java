package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.Collections;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class CraftEvidenceServiceTest {
  private static ConnectionEvidenceGrants.Grant approve() {
    Object server = new Object(), player = new Object();
    var connection = new PendingProfileApprovalSlot();
    UUID id = UUID.fromString("4c9f0cd1-8920-3a2d-b96a-ecfe5ebd8ab9");
    connection.mark(server, id);
    assertTrue(ApprovedProfileRegistry.completeForEvidence(connection, server, id, "WhiteLily", () -> true, player));
    return ConnectionEvidenceGrants.current(server, connection, player).orElseThrow();
  }
  private static ResourceEvidenceService service() {
    return new ResourceEvidenceService(grant -> new ResourceEvidenceProtocol.InventorySnapshot(Collections.nCopies(41, null), "inventory", Collections.nCopies(4, null), null, true));
  }
  private static ResourceEvidenceProtocol.EvidenceRequest request(ConnectionEvidenceGrants.Grant grant, String rid, String kind, String op) {
    return new ResourceEvidenceProtocol.EvidenceRequest(1, rid, kind, grant.epoch(), op);
  }
  @Test void onlyExactActiveOperationOwnsCaptureAndNormalSealFreezesItBeforeDeactivation() {
    var grant = approve(); var service = service();
    assertNull(service.activeCapture(grant, 0));
    service.handle(grant, request(grant, "1", "begin", "1"), 0);
    var capture = service.activeCapture(grant, 1);
    assertNotNull(capture);
    var response = service.handle(grant, request(grant, "2", "seal", "1"), 2);
    assertEquals("ready", response.status());
    assertTrue(response.craft().verified());
    assertSame(capture.seal(), response.craft());
    assertNull(service.activeCapture(grant, 3));
    service.handle(grant, request(grant, "3", "begin", "2"), 4);
    var next = service.activeCapture(grant, 5);
    assertNotSame(capture, next);
    assertEquals("wrong_session", service.handle(grant, request(grant, "4", "seal", "1"), 6).reason());
    assertSame(next, service.activeCapture(grant, 7));
  }

  @Test void cancelTtlAndRevocationInvalidateHeldCaptureWithoutRestoringIt() {
    for (String boundary : new String[] {"cancel", "ttl", "revoke"}) {
      var grant = approve(); var service = service();
      service.handle(grant, request(grant, "1", "begin", "1"), 0);
      var held = service.activeCapture(grant, 1);
      assertNotNull(held);
      if (boundary.equals("cancel")) service.handle(grant, request(grant, "2", "cancel", "1"), 2);
      if (boundary.equals("ttl")) assertNull(service.activeCapture(grant, 90_000));
      if (boundary.equals("revoke")) service.invalidate(grant);
      assertFalse(held.seal().verified(), boundary);
      assertNull(service.activeCapture(grant, 90_001));
    }
  }

  @Test void oversizedValidSixtyFourTakeResponseIsLimitNotTruncatedOrInventoryIncomplete() {
    var takes = new ArrayList<ResourceEvidenceProtocol.Take>();
    String item = "minecraft:" + "a".repeat(246);
    for (int i = 1; i <= 64; i++) takes.add(new ResourceEvidenceProtocol.Take(Integer.toString(i), item, 1));
    var inventory = new ResourceEvidenceProtocol.InventorySnapshot(Collections.nCopies(41, new ResourceEvidenceProtocol.Stack(item, 1)), "inventory", Collections.nCopies(4, null), null, true);
    var response = new ResourceEvidenceProtocol.EvidenceResponse(1, "1", "seal", new ResourceEvidenceProtocol.Epoch("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"), "1", "ready", "1", null, inventory, new ResourceEvidenceProtocol.Craft(true, takes), null);
    assertEquals("RESOURCE_EVIDENCE_LIMIT", assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.encodeResponse(response)).getMessage());
    var bounded = ResourceEvidenceService.boundedResponse(response);
    assertEquals("unverified", bounded.status());
    assertEquals("limit", bounded.reason());
    assertNull(bounded.inventory());
    assertNull(bounded.craft());
    assertEquals("1", bounded.op());
    assertTrue(ResourceEvidenceProtocol.encodeResponse(bounded).length <= 16384);
  }
}
