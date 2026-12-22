package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.US_ASCII;

import io.github.whitelily.bridge.ConnectionEvidenceGrants.Grant;
import java.util.regex.Pattern;
import net.minecraft.network.FriendlyByteBuf;
import net.minecraft.network.codec.StreamCodec;
import net.minecraft.network.protocol.common.custom.CustomPacketPayload;
import net.minecraft.resources.ResourceLocation;

/** Deliberately no coordinate, player selector or arbitrary key input from the wire. */
final class JourneyPayload implements CustomPacketPayload {
  static final Type<JourneyPayload> TYPE = new Type<>(ResourceLocation.parse("whitelily:journey_v1"));
  private static final Pattern COMMAND = Pattern.compile("[0-9a-f]{32}\\|(?:locate|hello|start|renew|pause|guard|resume|cancel)");
  private static final int LIMIT = 80;
  private final byte[] data;
  final long received = System.nanoTime();
  private Grant source;
  private boolean used;

  JourneyPayload(byte[] bytes) { data = bytes.clone(); }
  @Override public Type<JourneyPayload> type() { return TYPE; }

  static final StreamCodec<FriendlyByteBuf, JourneyPayload> CODEC = StreamCodec.of(
      (buffer, payload) -> buffer.writeBytes(payload.data),
      buffer -> {
        int bytes = buffer.readableBytes();
        if (bytes > LIMIT) {
          buffer.skipBytes(bytes);
          return new JourneyPayload(new byte[0]);
        }
        var data = new byte[bytes];
        buffer.readBytes(data);
        return new JourneyPayload(data);
      });

  synchronized void bind(Grant grant) {
    if (!used && source == null && grant != null && grant.isActive()) source = grant;
  }

  synchronized Request claim(Grant grant, long now) {
    if (used) return null;
    used = true;
    if (grant == null || grant != source || !grant.isActive() || now - received < 0
        || now - received >= JourneyLink.TTL) return null;
    return decode(data);
  }

  record Request(String id, String op) {}
  static Request decode(byte[] bytes) {
    if (bytes.length < 38 || bytes.length > LIMIT) return null;
    String command = new String(bytes, US_ASCII);
    return COMMAND.matcher(command).matches()
        ? new Request(command.substring(0, 32), command.substring(33)) : null;
  }
}
