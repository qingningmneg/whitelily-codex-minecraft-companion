import { createHash } from "node:crypto";
import { z } from "zod";
import type { SaveIdentity } from "../minecraft/resourceEvidenceProtocol.js";

const canonicalUuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
const identitySchema = z.strictObject({ saveId: canonicalUuid, actorId: canonicalUuid });
const PROFILE = "[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const DIMENSION = "[a-z0-9_.-]+:[a-z0-9_./-]+";
const scopePattern = new RegExp(`^save-v1:${PROFILE}:${DIMENSION}$`, "u");

/** Versioned local profile identity; this derivation is not an authorization check. */
export function deriveSaveProfileId(identity: Readonly<SaveIdentity>): string {
  const checked = identitySchema.parse({ saveId: identity.saveId, actorId: identity.actorId });
  const bytes = createHash("sha256")
    .update(`whitelily:save-profile:v1\0${checked.saveId}\0${checked.actorId}`, "utf8")
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function isSaveResourceScope(value: string): boolean {
  return value.length <= 160 && scopePattern.test(value);
}
export function saveResourceScope(profileId: string, dimension: string): string {
  if (dimension.length > 64 || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/u.test(dimension))
    throw new Error("SAVE_IDENTITY_UNAVAILABLE");
  const qualified = dimension.includes(":") ? dimension : `minecraft:${dimension}`;
  const scope = `save-v1:${profileId}:${qualified}`;
  if (!isSaveResourceScope(scope)) throw new Error("SAVE_IDENTITY_UNAVAILABLE");
  return scope;
}
