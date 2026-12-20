package io.github.whitelily.bridge;

import net.minecraft.network.FriendlyByteBuf;
import net.minecraft.network.codec.StreamCodec;
import net.minecraft.network.protocol.common.custom.CustomPacketPayload;
import net.minecraft.resources.ResourceLocation;

/** Raw transport bytes only. JSON validation and authentication happen after admission. */
public final class ResourceEvidencePayload implements CustomPacketPayload {
  public static final Type<ResourceEvidencePayload> TYPE = new Type<>(ResourceLocation.parse(ResourceEvidenceProtocol.CHANNEL));
  private final byte[] bytes;
  private final ResourceEvidenceAdmission.Receipt receipt = new ResourceEvidenceAdmission.Receipt();
  ResourceEvidencePayload(byte[] bytes) {
    if (bytes == null) throw new IllegalArgumentException("RESOURCE_EVIDENCE_INVALID");
    if (bytes.length > 16384) throw new IllegalArgumentException("RESOURCE_EVIDENCE_LIMIT");
    this.bytes = bytes.clone();
  }
  public byte[] bytes() { return bytes.clone(); }
  ResourceEvidenceAdmission.Receipt receipt() { return receipt; }
  @Override public Type<ResourceEvidencePayload> type() { return TYPE; }
  static StreamCodec<FriendlyByteBuf, ResourceEvidencePayload> requestCodec() { return codec(2048); }
  static StreamCodec<FriendlyByteBuf, ResourceEvidencePayload> responseCodec() { return codec(16384); }
  private static StreamCodec<FriendlyByteBuf, ResourceEvidencePayload> codec(int max) {
    return StreamCodec.of((buffer, payload) -> {
      if (payload.bytes.length > max) throw new IllegalArgumentException("RESOURCE_EVIDENCE_LIMIT");
      buffer.writeBytes(payload.bytes);
    }, buffer -> {
      int size = buffer.readableBytes();
      if (size > max) throw new IllegalArgumentException("RESOURCE_EVIDENCE_LIMIT");
      byte[] value = new byte[size];
      buffer.readBytes(value);
      return new ResourceEvidencePayload(value);
    });
  }
}
