package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

import io.netty.buffer.Unpooled;
import net.minecraft.network.FriendlyByteBuf;
import org.junit.jupiter.api.Test;

class ResourceEvidencePayloadTest {
  @Test
  void requestBytesAreRawBoundedCopiesNotLengthPrefixedOrMutableAliases() {
    byte[] raw = "{\"v\":1,\"rid\":\"1\",\"kind\":\"hello\"}".getBytes(UTF_8);
    FriendlyByteBuf input = new FriendlyByteBuf(Unpooled.wrappedBuffer(raw.clone()));
    FriendlyByteBuf output = new FriendlyByteBuf(Unpooled.buffer());
    try {
      var payload = ResourceEvidencePayload.requestCodec().decode(input);
      assertEquals(0, input.readableBytes());
      assertArrayEquals(raw, payload.bytes());
      payload.bytes()[0] = 0;
      assertArrayEquals(raw, payload.bytes());
      assertEquals("whitelily:resource_evidence_v1", payload.type().id().toString());
      ResourceEvidencePayload.requestCodec().encode(output, payload);
      byte[] encoded = new byte[output.readableBytes()];
      output.readBytes(encoded);
      assertArrayEquals(raw, encoded);
      FriendlyByteBuf nextInput = new FriendlyByteBuf(Unpooled.wrappedBuffer(raw.clone()));
      try {
        var next = ResourceEvidencePayload.requestCodec().decode(nextInput);
        assertNotSame(payload.receipt(), next.receipt());
      } finally { nextInput.release(); }
      assertSame(payload.receipt(), payload.receipt());
    } finally { input.release(); output.release(); }
  }

  @Test
  void directionalCeilingsRejectBeforeReadingOrEncodingOversizedBytes() {
    FriendlyByteBuf request = new FriendlyByteBuf(Unpooled.wrappedBuffer(new byte[2048]));
    FriendlyByteBuf oversized = new FriendlyByteBuf(Unpooled.wrappedBuffer(new byte[2049]));
    FriendlyByteBuf response = new FriendlyByteBuf(Unpooled.wrappedBuffer(new byte[16384]));
    FriendlyByteBuf tooLarge = new FriendlyByteBuf(Unpooled.wrappedBuffer(new byte[16385]));
    FriendlyByteBuf output = new FriendlyByteBuf(Unpooled.buffer());
    try {
      assertEquals(2048, ResourceEvidencePayload.requestCodec().decode(request).bytes().length);
      assertThrows(RuntimeException.class, () -> ResourceEvidencePayload.requestCodec().decode(oversized));
      assertEquals(0, oversized.readerIndex());
      assertEquals(16384, ResourceEvidencePayload.responseCodec().decode(response).bytes().length);
      assertThrows(RuntimeException.class, () -> ResourceEvidencePayload.responseCodec().decode(tooLarge));
      assertEquals(0, tooLarge.readerIndex());
      var legalResponse = new ResourceEvidencePayload(new byte[2049]);
      assertThrows(RuntimeException.class, () -> ResourceEvidencePayload.requestCodec().encode(output, legalResponse));
      assertEquals(0, output.writerIndex());
      ResourceEvidencePayload.responseCodec().encode(output, legalResponse);
      assertEquals(2049, output.writerIndex());
    } finally { request.release(); oversized.release(); response.release(); tooLarge.release(); output.release(); }
  }
}
