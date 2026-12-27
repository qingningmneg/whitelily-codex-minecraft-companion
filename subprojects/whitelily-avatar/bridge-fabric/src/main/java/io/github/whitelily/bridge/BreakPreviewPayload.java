package io.github.whitelily.bridge;

import com.google.gson.Strictness;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import io.github.whitelily.bridge.BreakPreviewRenderer.Target;
import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import net.minecraft.network.FriendlyByteBuf;
import net.minecraft.network.codec.StreamCodec;
import net.minecraft.network.protocol.common.custom.CustomPacketPayload;
import net.minecraft.resources.ResourceLocation;

/** The client sends a selection only. No game permission, click or inventory data travels here. */
final class BreakPreviewPayload implements CustomPacketPayload {
  static final Type<BreakPreviewPayload> TYPE =
      new Type<>(ResourceLocation.parse("whitelily:break_preview_v1"));
  static final int MAX_BYTES = 4096;
  static final int TTL_MILLIS = 5000;
  static final int DEFAULT_REVEAL_TENTHS = 24;
  private static final int MAX_BLOCKS = 32;
  private static final Pattern ID = Pattern.compile("[a-z0-9_.-]+:[a-z0-9_./-]+");
  private static final Pattern INTEGER = Pattern.compile("-?(?:0|[1-9][0-9]{0,7})");
  private static final Set<String> AIR = Set.of("minecraft:air", "minecraft:void_air", "minecraft:cave_air");
  private final byte[] bytes;
  private final long received;
  private ConnectionEvidenceGrants.Grant source;
  private boolean consumed;

  BreakPreviewPayload(byte[] bytes, long received) {
    this.bytes = bytes.clone();
    this.received = received;
  }
  @Override public Type<BreakPreviewPayload> type() { return TYPE; }

  static final StreamCodec<FriendlyByteBuf, BreakPreviewPayload> CODEC = StreamCodec.of(
      (buffer, payload) -> buffer.writeBytes(payload.bytes),
      buffer -> {
        int size = buffer.readableBytes();
        if (size > MAX_BYTES) {
          buffer.skipBytes(size);
          return new BreakPreviewPayload(new byte[0], System.nanoTime());
        }
        byte[] bytes = new byte[size];
        buffer.readBytes(bytes);
        return new BreakPreviewPayload(bytes, System.nanoTime());
      });

  // Fabric schedules delivery later. A respawn or dimension change rotates the grant even
  // when the TCP connection remains open. A queued packet cannot bind to the new player.
  synchronized boolean bind(ConnectionEvidenceGrants.Grant grant) {
    if (source != null || consumed || grant == null || !grant.isActive()) return false;
    source = grant;
    return true;
  }

  int ttlMillis(long now) {
    long age = now - received;
    if (age < 0 || age >= TTL_MILLIS * 1_000_000L) return 0;
    return TTL_MILLIS - (int) ((age + 999_999L) / 1_000_000L);
  }

  synchronized Plan claim(ConnectionEvidenceGrants.Grant grant, long now) {
    if (consumed) return null;
    consumed = true;
    if (grant == null || source != grant || !grant.isActive() || ttlMillis(now) <= 0) return null;
    return decode(bytes);
  }

  record Plan(String dimension, List<Target> blocks, int oreRevealTenths) {}

  static Plan decode(byte[] bytes) {
    if (bytes == null || bytes.length == 0 || bytes.length > MAX_BYTES) return null;
    try {
      String text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
      if (text.indexOf('\uFEFF') >= 0) return null;
      try (JsonReader in = new JsonReader(new StringReader(text))) {
        in.setStrictness(Strictness.STRICT);
        in.beginObject();
        boolean version = false;
        String dimension = null;
        List<Target> blocks = null;
        Integer oreRevealTenths = null;
        while (in.hasNext()) {
          switch (in.nextName()) {
            case "v" -> {
              if (version || integer(in, 1, 1) != 1) return null;
              version = true;
            }
            case "dimension" -> {
              if (dimension != null) return null;
              dimension = id(in);
            }
            case "oreRevealTenths" -> {
              if (oreRevealTenths != null) return null;
              oreRevealTenths = integer(in, 3, 50);
            }
            case "blocks" -> {
              if (blocks != null) return null;
              in.beginArray();
              blocks = new ArrayList<>();
              while (in.hasNext()) {
                if (blocks.size() == MAX_BLOCKS) return null;
                Target block = target(in);
                for (Target other : blocks) {
                  if (other.x() == block.x() && other.y() == block.y() && other.z() == block.z()) return null;
                }
                blocks.add(block);
              }
              in.endArray();
            }
            default -> { return null; }
          }
        }
        in.endObject();
        if (!version || dimension == null || blocks == null || in.peek() != JsonToken.END_DOCUMENT) return null;
        return new Plan(dimension, List.copyOf(blocks),
            oreRevealTenths == null ? DEFAULT_REVEAL_TENTHS : oreRevealTenths);
      }
    } catch (IOException | IllegalArgumentException | IllegalStateException ignored) {
      return null;
    }
  }

  private static Target target(JsonReader in) throws IOException {
    in.beginObject();
    Integer x = null, y = null, z = null;
    String blockId = null;
    while (in.hasNext()) {
      String key = in.nextName();
      if (key.equals("x") && x == null) x = integer(in, -30_000_000, 29_999_999);
      else if (key.equals("z") && z == null) z = integer(in, -30_000_000, 29_999_999);
      else if (key.equals("y") && y == null) y = integer(in, -2032, 2031);
      else if (key.equals("blockId") && blockId == null) blockId = id(in);
      else throw new IllegalArgumentException();
    }
    in.endObject();
    if (x == null || y == null || z == null || blockId == null || AIR.contains(blockId)) {
      throw new IllegalArgumentException();
    }
    return new Target(x, y, z, blockId);
  }

  private static int integer(JsonReader in, int min, int max) throws IOException {
    if (in.peek() != JsonToken.NUMBER) throw new IllegalArgumentException();
    String value = in.nextString();
    if (!INTEGER.matcher(value).matches()) throw new IllegalArgumentException();
    int result = Integer.parseInt(value);
    if (result < min || result > max) throw new IllegalArgumentException();
    return result;
  }

  private static String id(JsonReader in) throws IOException {
    if (in.peek() != JsonToken.STRING) throw new IllegalArgumentException();
    String value = in.nextString();
    if (value.length() > 128 || !ID.matcher(value).matches()) throw new IllegalArgumentException();
    return value;
  }
}
