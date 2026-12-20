package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class OreReviewTest {
  private static final String ID = "3".repeat(32);
  private static String batch(int n) {
    return "{\"v\":1,\"dimension\":\"minecraft:overworld\",\"blocks\":[" +
        IntStream.range(0, n).mapToObj(i -> "{\"x\":" + i
            + ",\"y\":2,\"z\":0,\"blockId\":\"minecraft:gold_ore\"}")
        .collect(Collectors.joining(",")) + "]}";
  }
  @Test void onlyAnOpenCanSpecifyAnImmutableOreBatch() {
    for (String mode : List.of("focus", "freeze", "both")) {
      var open = OreReviewPayload.decode((ID + "|" + mode + "\n" + batch(30)).getBytes(UTF_8));
      assertEquals(30, open.plan().blocks().size());
      assertEquals(!mode.equals("focus"), open.freeze());
      assertEquals(!mode.equals("freeze"), open.focus());
    }
    for (String body : List.of(batch(0), batch(31), batch(2).replace("\"x\":1", "\"x\":0"),
        batch(1).replace("gold_ore", "oak_log"), batch(1).replace("gold_ore", "raw_gold_block"))) {
      assertNull(OreReviewPayload.decode((ID + "|both\n" + body).getBytes(UTF_8)));
    }
    for (String command : List.of("hello", "renew", "release", "cancel")) {
      assertNull(OreReviewPayload.decode((ID + "|" + command + "\n" + batch(1)).getBytes(UTF_8)));
      assertNotNull(OreReviewPayload.decode((ID + "|" + command).getBytes(UTF_8)));
    }
    for (String s : List.of(ID + "|both", "hello", ID + "|ready", ID + "|renew\n", ID + "|release|", ID + "x|hello"))
      assertNull(OreReviewPayload.decode(s.getBytes(UTF_8)));
  }
  @Test void noLateHeartbeatOrResetOfTheHardLimit() {
    long ms = 1_000_000L;
    long start = Long.MAX_VALUE - 100 * ms;
    var lease = new OreReview.Lease(start);
    assertTrue(lease.valid(start + 4999 * ms));
    assertFalse(lease.renew(start + 5000 * ms, start + 5000 * ms));
    lease = new OreReview.Lease(start);
    for (int i = 2; i < 45; i += 2) assertTrue(lease.renew(start + i*1000*ms, start + i*1000*ms));
    assertTrue(lease.valid(start + 44999 * ms));
    assertFalse(lease.valid(start + 45000 * ms));
    assertFalse(lease.renew(start + 46000 * ms, start + 46000 * ms));
    lease = new OreReview.Lease(start);
    assertTrue(lease.renew(start + 1000 * ms, start + 4500 * ms));
    assertFalse(lease.valid(start + 6000 * ms));
  }
}
