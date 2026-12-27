import { EventEmitter } from "node:events";
import { ResourceEvidenceClient } from "../../src/minecraft/resourceEvidenceClient.js";
import {
  decodeEvidenceRequest,
  encodeEvidenceResponse,
} from "../../src/minecraft/resourceEvidenceProtocol.js";

/** Controlled server boundary; the production client alone issues trusted identities. */
export async function saveIdentitySession(
  saveId = "33333333-3333-4333-8333-333333333333",
  actorId = "44444444-4444-4444-8444-444444444444",
) {
  let now = 1000;
  let revision = 0n;
  let current = true;
  let seq = 0;
  const transport = Object.assign(new EventEmitter(), {
    write(_name: string, packet: { data: Buffer }) {
      const request = decodeEvidenceRequest(packet.data);
      transport.emit("custom_payload", {
        channel: "whitelily:resource_evidence_v1",
        data: encodeEvidenceResponse({
          v: 1,
          rid: request.rid,
          kind: request.kind,
          epoch: {
            session: "11111111-1111-4111-8111-111111111111",
            world: "22222222-2222-4222-8222-222222222222",
          },
          seq: String(++seq),
          status: "ready",
          ...(request.kind === "hello"
            ? { capabilities: { inventory: true, craftPickup: true } }
            : { identity: { saveId, actorId } }),
        }),
      });
    },
  });
  const client = new ResourceEvidenceClient(transport, {
    now: () => now,
    revision: () => revision,
    isCurrent: () => current,
  });
  await client.hello(new AbortController().signal);
  const identity = await client.identity(new AbortController().signal);
  return {
    client,
    identity,
    assertCurrent() {
      if (!client.ownsIdentity(identity)) throw new Error("SAVE_IDENTITY_STALE");
    },
    age(ms: number) {
      now += ms;
    },
    mutate() {
      revision++;
    },
    revoke() {
      current = false;
    },
    close() {
      client.close();
    },
  };
}
