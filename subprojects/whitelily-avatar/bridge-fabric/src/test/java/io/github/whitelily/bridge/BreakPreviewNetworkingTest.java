package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

import io.github.whitelily.bridge.BreakPreviewRenderer.Target;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

final class BreakPreviewNetworkingTest {
  private static final String DIMENSION = "minecraft:overworld";
  private static final String OAK = "minecraft:oak_log";
  private static final String EXAMPLE = format(row(-10, 63, 0) + "," + row(-10, 64, 0));
  private static final long NOW = 1_000_000_000L;
  private final Object server = new Object();
  private final Object player = new Object();
  private final PendingProfileApprovalSlot link = new PendingProfileApprovalSlot();
  private final BreakPreviewNetworking.Session session = new BreakPreviewNetworking.Session();

  private static String row(int x, int y, int z) {
    return "{\"x\":" + x + ",\"y\":" + y + ",\"z\":" + z + ",\"blockId\":\"" + OAK + "\"}";
  }
  private static String format(String rows) {
    return "{\"v\":1,\"dimension\":\"" + DIMENSION + "\",\"blocks\":[" + rows + "]}";
  }
  private static String rows(int count) {
    return IntStream.range(0, count).mapToObj(y -> row(1, y, -2)).collect(Collectors.joining(","));
  }
  private ConnectionEvidenceGrants.Grant approve() {
    var id = WhiteLilyBridge.WHITE_LILY_OFFLINE_UUID;
    link.mark(server, id);
    assertTrue(ApprovedProfileRegistry.completeForEvidence(link, server, id, "WhiteLily", () -> true, player));
    return ConnectionEvidenceGrants.current(server, link, player).orElseThrow();
  }
  @AfterEach void reset() {
    ApprovedProfileRegistry.clearServer(server);
    BreakPreviewRenderer.clear(server);
  }
  @Test void rawUtf8AllowsSignedLocationsAndAnEmptyClear() {
    var plan = BreakPreviewPayload.decode(EXAMPLE.getBytes(UTF_8));
    assertEquals(DIMENSION, plan.dimension());
    assertEquals(List.of(new Target(-10, 63, 0, OAK), new Target(-10, 64, 0, OAK)), plan.blocks());
    assertThrows(UnsupportedOperationException.class, () -> plan.blocks().clear());
    assertTrue(BreakPreviewPayload.decode(format("").getBytes(UTF_8)).blocks().isEmpty());
    assertEquals(32, BreakPreviewPayload.decode(format(rows(32)).getBytes(UTF_8)).blocks().size());
  }
  @Test void rejectsInvalidCoordinatesDuplicateFieldsLargeRequestsAndUnknownKeys() {
    for (String bad : List.of("", "{}", "[]", EXAMPLE + " null", "\uFEFF" + EXAMPLE,
        EXAMPLE.replace("\"v\":1", "\"v\":2"), EXAMPLE.replace("\"v\":1", "\"v\":1,\"v\":1"),
        EXAMPLE.replace("\"v\":1", "\"v\":1,\"allow\":true"),
        EXAMPLE.replace("63", "63.0"), EXAMPLE.replace("63", "6.3e1"),
        EXAMPLE.replace("63", "\"63\""), EXAMPLE.replace("63", "null"),
        EXAMPLE.replace("63", "2032"), EXAMPLE.replace("63", "-2033"),
        EXAMPLE.replace("-10", "30000000"), EXAMPLE.replace("-10", "-30000001"),
        EXAMPLE.replace("-10", "2147483649"), EXAMPLE.replace("63", "64"),
        EXAMPLE.replace("63", "63,\"y\":63"), EXAMPLE.replace("63", "63,\"p\":false"),
        EXAMPLE.replace("63", "63,\"x\":3"), EXAMPLE.replace("63", "[]"),
        EXAMPLE.replace(DIMENSION, "overworld"), EXAMPLE.replace(OAK, "oak_log"),
        EXAMPLE.replace(OAK, "minecraft:air"), EXAMPLE.replace(OAK, "minecraft:void_air"),
        EXAMPLE.replace(OAK, "minecraft:cave_air"), EXAMPLE.replace(OAK, "mine craft:stone"),
        EXAMPLE.replace(OAK, "local:" + "x".repeat(123)), format(rows(33)),
        EXAMPLE + " ".repeat(4096))) {
      assertNull(BreakPreviewPayload.decode(bad.getBytes(UTF_8)), bad);
    }
    assertNull(BreakPreviewPayload.decode(new byte[] {(byte) 0xff}));
  }
  @Test void frameBelongsToTheApprovedWorldEvenAcrossDelayedDelivery() {
    var frame = new BreakPreviewPayload(EXAMPLE.getBytes(UTF_8), NOW);
    assertFalse(frame.bind(null));
    var grant = approve();
    var queued = new BreakPreviewPayload(EXAMPLE.getBytes(UTF_8), NOW);
    assertTrue(queued.bind(grant));
    assertFalse(queued.bind(grant));
    assertNull(queued.claim(null, NOW));
    assertTrue(ApprovedProfileRegistry.rotateForEvidence(server, link, player, player));
    var next = ConnectionEvidenceGrants.current(server, link, player).orElseThrow();
    var delayed = new BreakPreviewPayload(EXAMPLE.getBytes(UTF_8), NOW);
    assertFalse(delayed.bind(grant));
    assertNull(queued.claim(next, NOW));
    var once = new BreakPreviewPayload(EXAMPLE.getBytes(UTF_8), NOW);
    assertTrue(once.bind(next));
    assertNotNull(once.claim(next, NOW));
    assertNull(once.claim(next, NOW));
    var expired = new BreakPreviewPayload(EXAMPLE.getBytes(UTF_8), NOW);
    assertTrue(expired.bind(next));
    assertNull(expired.claim(next, NOW + 5_000_000_000L));
  }
  @Test void rejectsUnapprovedConnectionAndDropsAnyPartiallyVerifiedGroup() {
    var plan = BreakPreviewPayload.decode(EXAMPLE.getBytes(UTF_8));
    var grant = approve();
    var calls = new AtomicInteger();
    session.accept(server, new Object(), player, grant, plan, DIMENSION, b -> {
      fail("unapproved peers may not inspect the world");
      return true;
    }, NOW, 5000);
    assertNull(BreakPreviewRenderer.pending());
    session.accept(server, link, player, grant, plan, DIMENSION, b -> calls.incrementAndGet() == 1, NOW, 5000);
    assertEquals(2, calls.get());
    assertNull(BreakPreviewRenderer.pending());
    session.accept(server, link, player, grant, plan, DIMENSION, b -> true, NOW, 5000);
    assertEquals(plan.blocks(), BreakPreviewRenderer.pending().targets());
    session.accept(server, link, player, grant, plan, "minecraft:the_nether", b -> {
      fail("wrong dimension");
      return true;
    }, NOW, 5000);
    assertNull(BreakPreviewRenderer.pending());
  }
  @Test void clearsOnCancelDisconnectServerStopAndTimeout() {
    var plan = BreakPreviewPayload.decode(EXAMPLE.getBytes(UTF_8));
    var grant = approve();
    session.accept(server, link, player, grant, plan, DIMENSION, b -> true, NOW, 5000);
    session.accept(server, link, player, grant, BreakPreviewPayload.decode(format("").getBytes(UTF_8)),
        DIMENSION, b -> false, NOW, 5000);
    assertNull(BreakPreviewRenderer.pending());
    session.accept(server, link, player, grant, plan, DIMENSION, b -> true, NOW, 5000);
    session.expire(server, NOW + 4_999_000_000L);
    assertNotNull(BreakPreviewRenderer.pending());
    session.expire(server, NOW + 5_000_000_000L);
    assertNull(BreakPreviewRenderer.pending());
    session.accept(server, link, player, grant, plan, DIMENSION, b -> true, NOW, 5000);
    session.clear(new Object());
    assertNotNull(BreakPreviewRenderer.pending());
    session.clear(server);
    assertNull(BreakPreviewRenderer.pending());
    session.accept(server, link, player, grant, plan, DIMENSION, b -> true, NOW, 5000);
    ApprovedProfileRegistry.revokeConnection(link);
    session.expire(server, NOW + 1);
    assertNull(BreakPreviewRenderer.pending());
  }
}
