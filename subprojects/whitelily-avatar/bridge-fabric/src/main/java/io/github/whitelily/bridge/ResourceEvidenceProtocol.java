package io.github.whitelily.bridge;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import com.google.gson.Strictness;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Internal codec data is not an authenticated server fact. */
public final class ResourceEvidenceProtocol {
  public static final String CHANNEL = "whitelily:resource_evidence_v1";
  private static final long SAFE_MAX = 9_007_199_254_740_991L;
  private static final Gson JSON = new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final Set<String> KINDS = Set.of("hello", "identity", "snapshot", "begin", "seal", "cancel");
  private static final Set<String> REASONS = Set.of("unsupported", "wrong_session", "world_changed", "action_in_progress", "inventory_incomplete", "craft_unverified", "timeout", "limit");
  public record Epoch(String session, String world) {}
  public record Stack(String name, int count) {}
  public record InventorySnapshot(List<Stack> slots, String menu, List<Stack> grid, Stack cursor, boolean complete) {
    public InventorySnapshot {
      slots = Collections.unmodifiableList(new ArrayList<>(slots));
      grid = Collections.unmodifiableList(new ArrayList<>(grid));
    }
  }
  public record Capabilities(boolean inventory, boolean craftPickup) {}
  public record Take(String takeId, String itemName, long usableCount) {}
  public record Craft(boolean verified, List<Take> takes) {
    public Craft { takes = List.copyOf(takes); }
  }
  public record EvidenceRequest(int v, String rid, String kind, Epoch epoch, String op) {}
  public record SaveIdentity(String saveId, String actorId) {}
  public record EvidenceResponse(int v, String rid, String kind, Epoch epoch, String seq, String status, String op, Capabilities capabilities, InventorySnapshot inventory, Craft craft, String reason, SaveIdentity identity) {
    public EvidenceResponse(int v, String rid, String kind, Epoch epoch, String seq, String status, String op, Capabilities capabilities, InventorySnapshot inventory, Craft craft, String reason) {
      this(v, rid, kind, epoch, seq, status, op, capabilities, inventory, craft, reason, null);
    }
  }

  private ResourceEvidenceProtocol() {}
  public static EvidenceRequest decodeRequest(byte[] bytes) { return request(parse(bytes, 2048)); }
  public static EvidenceResponse decodeResponse(byte[] bytes) { return response(parse(bytes, 16384)); }
  public static byte[] encodeRequest(EvidenceRequest value) {
    return encode(request(tree(value)), 2048);
  }
  public static byte[] encodeResponse(EvidenceResponse value) {
    return encode(response(tree(value)), 16384);
  }
  public static String nextCounter(String current) {
    long value = counter(current, true);
    if (value == Long.MAX_VALUE) throw limit();
    return Long.toString(value + 1);
  }

  private static JsonObject tree(Object value) {
    JsonObject result = object(JSON.toJsonTree(value));
    // Null optional envelope fields are absent; null slots/cursor remain explicit facts.
    for (String key : new ArrayList<>(result.keySet())) if (result.get(key).isJsonNull()) result.remove(key);
    return result;
  }
  private static byte[] encode(Object value, int max) {
    byte[] bytes = JSON.toJson(tree(value)).getBytes(StandardCharsets.UTF_8);
    if (bytes.length > max) throw limit();
    return bytes;
  }
  private static JsonElement parse(byte[] bytes, int max) {
    if (bytes == null) throw invalid();
    if (bytes.length > max) throw limit();
    try {
      String text = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
      // Gson recognizes BOM as a prefix; the private wire, like JSON.parse, does not.
      if (text.indexOf('\uFEFF') >= 0) throw invalid();
      try (JsonReader reader = new JsonReader(new StringReader(text))) {
        reader.setStrictness(Strictness.STRICT);
        JsonElement result = read(reader, 0);
        if (reader.peek() != JsonToken.END_DOCUMENT) throw invalid();
        return result;
      }
    } catch (IOException | RuntimeException ignored) {
      throw invalid();
    }
  }
  private static JsonElement read(JsonReader reader, int depth) throws IOException {
    if (depth > 32) throw invalid();
    switch (reader.peek()) {
      case BEGIN_OBJECT:
        reader.beginObject();
        JsonObject object = new JsonObject();
        Set<String> names = new HashSet<>();
        while (reader.hasNext()) {
          String name = reader.nextName();
          if (!names.add(name)) throw invalid();
          object.add(name, read(reader, depth + 1));
        }
        reader.endObject();
        return object;
      case BEGIN_ARRAY:
        reader.beginArray();
        JsonArray array = new JsonArray();
        while (reader.hasNext()) array.add(read(reader, depth + 1));
        reader.endArray();
        return array;
      case STRING: return new JsonPrimitive(reader.nextString());
      case NUMBER:
        String token = reader.nextString();
        if (!token.matches("[1-9][0-9]*") || token.length() > 16) throw invalid();
        long number = Long.parseLong(token);
        if (number > SAFE_MAX) throw invalid();
        return new JsonPrimitive(number);
      case BOOLEAN: return new JsonPrimitive(reader.nextBoolean());
      case NULL: reader.nextNull(); return JsonNull.INSTANCE;
      default: throw invalid();
    }
  }
  private static EvidenceRequest request(JsonElement value) {
    JsonObject data = object(value);
    String kind = choice(data.get("kind"), KINDS);
    List<String> required = new ArrayList<>(List.of("v", "rid", "kind"));
    if (!kind.equals("hello")) required.add("epoch");
    if (operation(kind)) required.add("op");
    keys(data, required, List.of());
    if (number(data.get("v"), 1) != 1) throw invalid();
    return new EvidenceRequest(1, counter(data.get("rid")), kind,
        kind.equals("hello") ? null : epoch(data.get("epoch")),
        operation(kind) ? counter(data.get("op")) : null);
  }
  private static EvidenceResponse response(JsonElement value) {
    JsonObject data = object(value);
    String kind = choice(data.get("kind"), KINDS);
    String status = choice(data.get("status"), Set.of("ready", "unverified", "error"));
    boolean authenticated = data.has("epoch");
    List<String> required = new ArrayList<>(List.of("v", "rid", "kind", "status"));
    List<String> optional = new ArrayList<>();
    if (authenticated) {
      required.addAll(List.of("epoch", "seq"));
      if (operation(kind)) required.add("op");
    }
    if (!status.equals("ready")) required.add("reason");
    if (!authenticated && !status.equals("error")) throw invalid();
    if (status.equals("ready")) {
      if (kind.equals("hello")) required.add("capabilities");
      if (kind.equals("identity")) required.add("identity");
      if (kind.equals("snapshot") || kind.equals("seal")) required.add("inventory");
      if (kind.equals("seal")) required.add("craft");
    } else if (authenticated && status.equals("unverified")) {
      if (kind.equals("snapshot") || kind.equals("seal")) optional.add("inventory");
      if (kind.equals("seal")) optional.add("craft");
    }
    keys(data, required, optional);
    if (number(data.get("v"), 1) != 1) throw invalid();
    InventorySnapshot inventory = data.has("inventory") ? inventory(data.get("inventory")) : null;
    if (status.equals("ready") && inventory != null && !inventory.complete()) throw invalid();
    Capabilities capabilities = null;
    if (data.has("capabilities")) {
      JsonObject caps = object(data.get("capabilities"));
      keys(caps, List.of("inventory", "craftPickup"), List.of());
      capabilities = new Capabilities(bool(caps.get("inventory")), bool(caps.get("craftPickup")));
    }
    Craft craft = data.has("craft") ? craft(data.get("craft")) : null;
    String reason = status.equals("ready") ? null : choice(data.get("reason"), REASONS);
    if (status.equals("unverified")) {
      if (reason.equals("inventory_incomplete")) {
        if (!(kind.equals("snapshot") || kind.equals("seal")) || (inventory != null && inventory.complete())) throw invalid();
      } else if (reason.equals("craft_unverified")) {
        if (!kind.equals("seal") || (craft != null && craft.verified())) throw invalid();
      } else if (inventory != null || craft != null) throw invalid();
    }
    SaveIdentity identity = null;
    if (data.has("identity")) {
      JsonObject facts = object(data.get("identity"));
      keys(facts, List.of("saveId", "actorId"), List.of());
      identity = new SaveIdentity(uuid(facts.get("saveId")), uuid(facts.get("actorId")));
    }
    return new EvidenceResponse(1, counter(data.get("rid")), kind,
        authenticated ? epoch(data.get("epoch")) : null, authenticated ? counter(data.get("seq")) : null,
        status, authenticated && operation(kind) ? counter(data.get("op")) : null, capabilities,
        inventory, craft, reason, identity);
  }
  private static InventorySnapshot inventory(JsonElement value) {
    JsonObject data = object(value);
    keys(data, List.of("slots", "menu", "grid", "cursor", "complete"), List.of());
    JsonArray slots = array(data.get("slots")), grid = array(data.get("grid"));
    if (slots.size() != 41 || grid.size() > 9) throw invalid();
    String menu = choice(data.get("menu"), Set.of("inventory", "crafting", "unsupported"));
    List<Stack> slotStacks = new ArrayList<>(), gridStacks = new ArrayList<>();
    for (JsonElement entry : slots) slotStacks.add(stack(entry));
    for (JsonElement entry : grid) gridStacks.add(stack(entry));
    Stack cursor = stack(data.get("cursor"));
    boolean complete = bool(data.get("complete"));
    if (complete && (menu.equals("unsupported") || grid.size() != (menu.equals("inventory") ? 4 : 9)
        || cursor != null || gridStacks.stream().anyMatch(entry -> entry != null))) throw invalid();
    return new InventorySnapshot(slotStacks, menu, gridStacks, cursor, complete);
  }
  private static Stack stack(JsonElement value) {
    if (value != null && value.isJsonNull()) return null;
    JsonObject data = object(value);
    keys(data, List.of("name", "count"), List.of());
    return new Stack(item(data.get("name")), (int) number(data.get("count"), 127));
  }
  private static Craft craft(JsonElement value) {
    JsonObject data = object(value);
    keys(data, List.of("verified", "takes"), List.of());
    JsonArray rows = array(data.get("takes"));
    if (rows.size() > 64) throw invalid();
    Set<String> ids = new HashSet<>();
    List<Take> takes = new ArrayList<>();
    for (JsonElement row : rows) {
      JsonObject take = object(row);
      keys(take, List.of("takeId", "itemName", "usableCount"), List.of());
      String id = counter(take.get("takeId"));
      if (!ids.add(id)) throw invalid();
      takes.add(new Take(id, item(take.get("itemName")), number(take.get("usableCount"), SAFE_MAX)));
    }
    return new Craft(bool(data.get("verified")), takes);
  }
  private static Epoch epoch(JsonElement value) {
    JsonObject data = object(value);
    keys(data, List.of("session", "world"), List.of());
    return new Epoch(uuid(data.get("session")), uuid(data.get("world")));
  }
  private static String uuid(JsonElement value) {
    String text = string(value);
    if (!text.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")) throw invalid();
    return text;
  }
  private static String counter(JsonElement value) { String text = string(value); counter(text, false); return text; }
  private static long counter(String text, boolean zero) {
    if (text == null || text.length() > 19 || !text.matches(zero ? "0|[1-9][0-9]*" : "[1-9][0-9]*")) throw invalid();
    try { return Long.parseLong(text); } catch (NumberFormatException ignored) { throw invalid(); }
  }
  private static String item(JsonElement value) {
    String text = string(value);
    if (text.length() > 256 || !text.matches("[a-z0-9_.-]+:[a-z0-9_./-]+")) throw invalid();
    return text;
  }
  private static String choice(JsonElement value, Set<String> allowed) {
    String text = string(value);
    if (!allowed.contains(text)) throw invalid();
    return text;
  }
  private static long number(JsonElement value, long max) {
    if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw invalid();
    String text = value.getAsString();
    if (!text.matches("[1-9][0-9]*") || text.length() > 16) throw invalid();
    long result = Long.parseLong(text);
    if (result > max) throw invalid();
    return result;
  }
  private static String string(JsonElement value) {
    if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw invalid();
    return value.getAsString();
  }
  private static boolean bool(JsonElement value) {
    if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isBoolean()) throw invalid();
    return value.getAsBoolean();
  }
  private static JsonObject object(JsonElement value) {
    if (value == null || !value.isJsonObject()) throw invalid();
    return value.getAsJsonObject();
  }
  private static JsonArray array(JsonElement value) {
    if (value == null || !value.isJsonArray()) throw invalid();
    return value.getAsJsonArray();
  }
  private static void keys(JsonObject value, List<String> required, List<String> optional) {
    if (!value.keySet().containsAll(required) || value.keySet().stream().anyMatch(key -> !required.contains(key) && !optional.contains(key))) throw invalid();
  }
  private static boolean operation(String kind) { return kind.equals("begin") || kind.equals("seal") || kind.equals("cancel"); }
  private static IllegalArgumentException invalid() { return new IllegalArgumentException("RESOURCE_EVIDENCE_INVALID"); }
  private static IllegalArgumentException limit() { return new IllegalArgumentException("RESOURCE_EVIDENCE_LIMIT"); }
}
