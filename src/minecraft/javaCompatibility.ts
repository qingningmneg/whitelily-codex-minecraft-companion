import supported from "./javaVersions.json" with { type: "json" };

const releases: Readonly<Record<string, number>> = Object.freeze(supported);
export const minecraftJavaVersions = Object.freeze(Object.keys(releases));
export function isJavaRelease(version: string): boolean {
  return (
    typeof version === "string" &&
    version.length <= 15 &&
    /^1\.[1-9]\d{0,2}(?:\.[1-9]\d{0,2})?$/u.test(version)
  );
}
export function supportsMinecraftVersion(version: string): boolean {
  return isJavaRelease(version) && Object.hasOwn(releases, version);
}
export function javaProtocol(version: string): number | undefined {
  return supportsMinecraftVersion(version) ? releases[version] : undefined;
}
export function supportsJavaProtocol(version: string, protocol: unknown): boolean {
  return Number.isSafeInteger(protocol) && javaProtocol(version) === protocol;
}
