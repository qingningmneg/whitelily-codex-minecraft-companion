package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class SaveIdentityProtocolTest {
  @Test void acceptsIdentityOnlyAsAnAuthenticatedReadyIdentityResponse() {
    String wire = "{\"v\":1,\"rid\":\"2\",\"kind\":\"identity\",\"epoch\":{\"session\":\"11111111-1111-4111-8111-111111111111\",\"world\":\"22222222-2222-4222-8222-222222222222\"},\"seq\":\"2\",\"status\":\"ready\",\"identity\":{\"saveId\":\"33333333-3333-4333-8333-333333333333\",\"actorId\":\"44444444-4444-4444-8444-444444444444\"}}";
    var response = ResourceEvidenceProtocol.decodeResponse(wire.getBytes(StandardCharsets.UTF_8));
    assertEquals("identity", response.kind());
    assertArrayEquals(wire.getBytes(StandardCharsets.UTF_8), ResourceEvidenceProtocol.encodeResponse(response));
    assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.decodeResponse(wire.replace("33333333-3333-4333-8333-333333333333", "not-a-save").getBytes(StandardCharsets.UTF_8)));
  }
}
