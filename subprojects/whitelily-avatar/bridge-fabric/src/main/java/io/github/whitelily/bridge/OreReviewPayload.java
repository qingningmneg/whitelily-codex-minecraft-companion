package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.US_ASCII;

import io.github.whitelily.bridge.ConnectionEvidenceGrants.Grant;
import java.util.Arrays;
import java.util.regex.Pattern;
import net.minecraft.network.FriendlyByteBuf;
import net.minecraft.network.codec.StreamCodec;
import net.minecraft.network.protocol.common.custom.CustomPacketPayload;
import net.minecraft.resources.ResourceLocation;

/** All control frames are ASCII. Only a one-shot open includes the existing strict v1 selection. */
final class OreReviewPayload implements CustomPacketPayload {
  static final Type<OreReviewPayload> TYPE = new Type<>(ResourceLocation.parse("whitelily:ore_review_v2"));
  static final int LIMIT = BreakPreviewPayload.MAX_BYTES + 40;
  private static final Pattern HEADER = Pattern.compile("[0-9a-f]{32}\\|(?:hello|renew|release|cancel|focus|freeze|both)");
  final long received;
  private final byte[] bytes;
  private Grant source;
  private boolean used;
  OreReviewPayload(byte[] data) {
    this.received = System.nanoTime();
    this.bytes = data.clone();
  }
  @Override public Type<OreReviewPayload> type() { return TYPE; }
  static final StreamCodec<FriendlyByteBuf, OreReviewPayload> CODEC = StreamCodec.of(
      (buffer, payload) -> buffer.writeBytes(payload.bytes),
      buffer -> {
        int size = buffer.readableBytes();
        if (size > LIMIT) {
          buffer.skipBytes(size);
          return new OreReviewPayload(new byte[0]);
        }
        var bytes = new byte[size];
        buffer.readBytes(bytes);
        return new OreReviewPayload(bytes);
      });

  synchronized void bind(Grant grant) {
    if (!used && source == null && grant != null && grant.isActive()) source = grant;
  }
  synchronized Request claim(Grant grant, long now) {
    if (used) return null;
    used = true;
    if (grant == null || source != grant || !grant.isActive()
        || now - received < 0 || now - received >= 5_000_000_000L) return null;
    return decode(bytes);
  }

  record Request(String id, String op, BreakPreviewPayload.Plan plan) {
    boolean freeze() { return op.equals("freeze") || op.equals("both"); }
    boolean focus() { return op.equals("focus") || op.equals("both"); }
  }

  static Request decode(byte[] bytes) {
    if (bytes.length < 37 || bytes.length > LIMIT) return null;
    int end = 0;
    while (end < bytes.length && bytes[end] != '\n') end++;
    if (end > 40) return null;
    String header = new String(bytes, 0, end, US_ASCII);
    if (!HEADER.matcher(header).matches()) return null;
    String id = header.substring(0, 32);
    String op = header.substring(33);
    if (!op.equals("focus") && !op.equals("freeze") && !op.equals("both"))
      return end == bytes.length ? new Request(id, op, null) : null;
    if (end == bytes.length) return null;
    var plan = BreakPreviewPayload.decode(Arrays.copyOfRange(bytes, end + 1, bytes.length));
    if (plan == null || plan.blocks().isEmpty() || plan.blocks().size() > 30
        || !plan.blocks().stream().allMatch(t -> OreLoot.isOre(t.blockId()))) return null;
    return new Request(id, op, plan);
  }
}
