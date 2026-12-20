package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

class ResourceEvidenceProtocolTest {
  private static JsonObject fixtures() throws Exception {
    Path root = Path.of(System.getProperty("whitelily.license")).getParent();
    return JsonParser.parseString(Files.readString(root.resolve("tests/support/resourceEvidenceProtocolFixtures.json"))).getAsJsonObject();
  }

  // Accepting discarded duplicate keys, or normalizing bad data into complete facts, breaks these.
  @TestFactory
  Stream<DynamicTest> sharedVectors() throws Exception {
    JsonObject vectors = fixtures();
    return Stream.of("requests", "responses", "invalidRequests", "invalidResponses").flatMap(group ->
      vectors.getAsJsonArray(group).asList().stream().map(vector -> DynamicTest.dynamicTest(group + "/" + vectors.getAsJsonArray(group).asList().indexOf(vector), () -> {
        boolean request = group.endsWith("Requests") || group.equals("requests");
        if (group.startsWith("invalid")) {
          assertThrows(IllegalArgumentException.class, () -> {
            if (request) ResourceEvidenceProtocol.decodeRequest(vector.getAsString().getBytes(UTF_8));
            else ResourceEvidenceProtocol.decodeResponse(vector.getAsString().getBytes(UTF_8));
          });
        } else {
          byte[] wire = vector.toString().getBytes(UTF_8);
          byte[] encoded = request
            ? ResourceEvidenceProtocol.encodeRequest(ResourceEvidenceProtocol.decodeRequest(wire))
            : ResourceEvidenceProtocol.encodeResponse(ResourceEvidenceProtocol.decodeResponse(wire));
          assertArrayEquals(wire, encoded);
        }
      })));
  }

  @Test
  void byteCeilingsAndMalformedUtf8FailWithoutEchoingInput() throws Exception {
    String hello = fixtures().getAsJsonArray("requests").get(0).toString();
    assertEquals("hello", ResourceEvidenceProtocol.decodeRequest((hello + " ".repeat(2048 - hello.length())).getBytes(UTF_8)).kind());
    assertEquals("RESOURCE_EVIDENCE_LIMIT", assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.decodeRequest(new byte[2049])).getMessage());
    String error = fixtures().getAsJsonArray("responses").get(5).toString();
    assertEquals("error", ResourceEvidenceProtocol.decodeResponse((error + " ".repeat(16384 - error.length())).getBytes(UTF_8)).status());
    assertEquals("RESOURCE_EVIDENCE_LIMIT", assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.decodeResponse(new byte[16385])).getMessage());
    assertEquals("RESOURCE_EVIDENCE_INVALID", assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.decodeRequest(new byte[] {(byte) 0xff})).getMessage());
  }

  @Test
  void inventoryAndCraftCannotBeTruncatedOrOptimisticallyCompleted() throws Exception {
    for (int slots : new int[] {40, 42}) {
      JsonObject reply = fixtures().getAsJsonArray("responses").get(1).getAsJsonObject();
      JsonArray rows = new JsonArray();
      for (int i = 0; i < slots; i++) rows.add(com.google.gson.JsonNull.INSTANCE);
      reply.getAsJsonObject("inventory").add("slots", rows);
      reject(reply);
    }
    for (String field : new String[] {"grid", "cursor", "menu", "extra"}) {
      JsonObject reply = fixtures().getAsJsonArray("responses").get(1).getAsJsonObject();
      JsonObject inv = reply.getAsJsonObject("inventory");
      if (field.equals("grid")) inv.add("grid", JsonParser.parseString("[{\"name\":\"minecraft:wheat\",\"count\":1}]"));
      if (field.equals("cursor")) inv.add("cursor", JsonParser.parseString("{\"name\":\"minecraft:wheat\",\"count\":1}"));
      if (field.equals("menu")) inv.addProperty("menu", "unsupported");
      if (field.equals("extra")) inv.addProperty("nbt", "private text");
      reject(reply);
    }
    JsonObject overflow = fixtures().getAsJsonArray("responses").get(1).getAsJsonObject();
    overflow.getAsJsonObject("inventory").add("grid", JsonParser.parseString("[null,null,null,null,null,null,null,null,null,null]"));
    reject(overflow);
    for (String amount : new String[] {"0", "-1", "1.5", "9007199254740992"}) {
      JsonObject seal = fixtures().getAsJsonArray("responses").get(3).getAsJsonObject();
      seal.getAsJsonObject("craft").getAsJsonArray("takes").get(0).getAsJsonObject().add("usableCount", JsonParser.parseString(amount));
      reject(seal);
    }
    for (int size : new int[] {2, 65}) {
      JsonObject seal = fixtures().getAsJsonArray("responses").get(3).getAsJsonObject();
      JsonArray takes = seal.getAsJsonObject("craft").getAsJsonArray("takes");
      while (takes.size() < size) {
        JsonObject take = takes.get(0).deepCopy().getAsJsonObject();
        if (size == 65) take.addProperty("takeId", String.valueOf(takes.size() + 1));
        takes.add(take);
      }
      reject(seal);
    }
  }

  @Test
  void nestedEscapedDuplicateAndNonStrictJsonAreRejected() throws Exception {
    String hello = fixtures().getAsJsonArray("responses").get(0).toString();
    assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.decodeResponse(hello.replace("\"inventory\":true", "\"inventory\":true,\"invent\\u006fry\":false").getBytes(UTF_8)));
    for (String wire : Arrays.asList("{'v':1,'rid':'1','kind':'hello'}", "{\"v\":1,\"rid\":\"1\",\"kind\":\"hello\",}", "/*x*/{\"v\":1,\"rid\":\"1\",\"kind\":\"hello\"}", "\uFEFF{\"v\":1,\"rid\":\"1\",\"kind\":\"hello\"}", "[]", "null")) {
      assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.decodeRequest(wire.getBytes(UTF_8)));
    }
  }

  @Test
  void completeInventoryRequiresAllSupportedMenuCraftingCells() throws Exception {
    for (String menu : new String[] {"inventory", "crafting"}) {
      for (int length : new int[] {0, 3, 4, 5, 8, 9}) {
        if (length == (menu.equals("inventory") ? 4 : 9)) continue;
        JsonObject reply = fixtures().getAsJsonArray("responses").get(1).getAsJsonObject();
        JsonArray grid = new JsonArray();
        for (int i = 0; i < length; i++) grid.add(com.google.gson.JsonNull.INSTANCE);
        reply.getAsJsonObject("inventory").add("grid", grid);
        reply.getAsJsonObject("inventory").addProperty("menu", menu);
        reject(reply);
      }
    }
  }

  @Test
  void incompleteInventoryAndCraftUnknownAreIndependentDimensions() throws Exception {
    JsonObject snapshot = fixtures().getAsJsonArray("responses").get(1).getAsJsonObject();
    snapshot.addProperty("status", "unverified");
    snapshot.addProperty("reason", "inventory_incomplete");
    reject(snapshot);
    snapshot.addProperty("reason", "action_in_progress");
    reject(snapshot);
    JsonObject seal = fixtures().getAsJsonArray("responses").get(3).getAsJsonObject();
    seal.addProperty("status", "unverified");
    seal.addProperty("reason", "craft_unverified");
    reject(seal);
    seal.getAsJsonObject("craft").addProperty("verified", false);
    var craftUnknown = ResourceEvidenceProtocol.decodeResponse(seal.toString().getBytes(UTF_8));
    assertTrue(craftUnknown.inventory().complete());
    assertFalse(craftUnknown.craft().verified());
    seal.addProperty("reason", "inventory_incomplete");
    seal.getAsJsonObject("inventory").addProperty("complete", false);
    seal.getAsJsonObject("craft").addProperty("verified", true);
    var inventoryUnknown = ResourceEvidenceProtocol.decodeResponse(seal.toString().getBytes(UTF_8));
    assertFalse(inventoryUnknown.inventory().complete());
    assertTrue(inventoryUnknown.craft().verified());
  }

  @Test
  void countersNeverWrapOrRound() {
    assertEquals("1", ResourceEvidenceProtocol.nextCounter("0"));
    assertEquals("9223372036854775807", ResourceEvidenceProtocol.nextCounter("9223372036854775806"));
    assertEquals("RESOURCE_EVIDENCE_LIMIT", assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.nextCounter("9223372036854775807")).getMessage());
    for (String bad : new String[] {"-1", "01", "1.0", "9223372036854775808"}) assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.nextCounter(bad));
  }

  @TestFactory
  Stream<DynamicTest> exactNumericTokens() throws Exception {
    JsonObject vectors = fixtures();
    return vectors.getAsJsonArray("invalidNumericTokens").asList().stream().map(token -> DynamicTest.dynamicTest(token.getAsString(), () -> {
      String inventory = vectors.getAsJsonArray("responses").get(1).toString().replace("\"count\":5", "\"count\":" + token.getAsString());
      String craft = vectors.getAsJsonArray("responses").get(3).toString().replace("\"usableCount\":3", "\"usableCount\":" + token.getAsString());
      assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.decodeResponse(inventory.getBytes(UTF_8)));
      assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.decodeResponse(craft.getBytes(UTF_8)));
    }));
  }

  private static void reject(JsonObject wire) {
    assertThrows(IllegalArgumentException.class, () -> ResourceEvidenceProtocol.decodeResponse(wire.toString().getBytes(UTF_8)));
  }
}
