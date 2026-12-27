// @vitest-environment node

import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveDesktopMinecraftComponentResources } from "./main.js";

describe("desktop Minecraft component composition", () => {
  it("pins the guided journey Bridge and retains all nine exact previous versions", () => {
    const { manifest } = resolveDesktopMinecraftComponentResources({
      appPath: String.raw`X:\WhiteLilyTestApp\resources\app.asar`,
      resourcesPath: String.raw`X:\WhiteLilyTestApp\resources`,
      dataRoot: String.raw`X:\WhiteLilyTestData`,
      development: false,
    });
    const bridge = manifest.artifacts.find(({ modId }) => modId === "whitelily_bridge")!;
    expect(bridge.version).toBe("0.4.0");
    expect(bridge.fileName).toBe("whitelily-bridge-fabric-1.21.5-0.4.0.jar");
    expect(bridge.prior.map(({ version }) => version)).toEqual([
      "0.3.0",
      "0.2.4",
      "0.2.3",
      "0.2.2",
      "0.2.1",
      "0.2.0",
      "0.1.2",
      "0.1.1",
      "0.1.0",
    ]);
    expect(bridge.prior[0]).toEqual({
      fileName: "whitelily-bridge-fabric-1.21.5-0.3.0.jar",
      bytes: 235_432,
      sha256: "4258315a9f5281a693878ed868369db7e34396929d4a344555f99157e5a9464e",
      modId: "whitelily_bridge",
      version: "0.3.0",
    });
    expect(bridge.prior[1]).toEqual({
      fileName: "whitelily-bridge-fabric-1.21.5-0.2.4.jar",
      bytes: 168_146,
      sha256: "6dfa71b11cd424e6a58abe4ba91cee6cf8a04745b0781d210b5494406cef40b3",
      modId: "whitelily_bridge",
      version: "0.2.4",
    });
    expect(bridge.prior[2]).toEqual({
      fileName: "whitelily-bridge-fabric-1.21.5-0.2.3.jar",
      bytes: 164_124,
      sha256: "02908c43b6f974cc8de0db43f7d1f6acd6890ded99f8c3852aff2989ec1391dc",
      modId: "whitelily_bridge",
      version: "0.2.3",
    });
    expect(bridge.prior[3]).toEqual({
      fileName: "whitelily-bridge-fabric-1.21.5-0.2.2.jar",
      bytes: 159_812,
      sha256: "4135c545161a30738b96f9eeaeda0732620719ad06a6224889d318e722f95f3c",
      modId: "whitelily_bridge",
      version: "0.2.2",
    });
    expect(bridge.prior[4]).toEqual({
      fileName: "whitelily-bridge-fabric-1.21.5-0.2.1.jar",
      bytes: 139_819,
      sha256: "c9790f8ba6b8b403f6c20e337e7952e38e6f007ed2f5d6b8a19e3063abed12af",
      modId: "whitelily_bridge",
      version: "0.2.1",
    });
    expect(bridge.prior[5]).toEqual({
      fileName: "whitelily-bridge-fabric-1.21.5-0.2.0.jar",
      bytes: 132_111,
      sha256: "a18d69b03e6369117d2814fc6844b817c07a3d8064c08c9fd248c8c3c26a2e46",
      modId: "whitelily_bridge",
      version: "0.2.0",
    });
  });

  it("supplies only reviewed fixed resource, presence, and manifest authority from main", () => {
    const dataRoot = String.raw`X:\WhiteLilyTestData`;
    const resourcesPath = String.raw`X:\WhiteLilyTestApp\resources`;
    const authority = resolveDesktopMinecraftComponentResources({
      appPath: String.raw`X:\WhiteLilyTestApp\resources\app.asar`,
      resourcesPath,
      dataRoot,
      development: false,
    });

    expect(authority.resourceDirectory).toBe(resolve(resourcesPath, "minecraft-components"));
    expect(authority.presenceDirectory).toBe(resolve(dataRoot, "bridge", "presence"));
    expect(authority.manifest).toEqual({
      schemaVersion: 1,
      minecraftVersion: "1.21.5",
      artifacts: [
        {
          component: "bridge",
          fileName: "whitelily-bridge-fabric-1.21.5-0.4.0.jar",
          bytes: 280_497,
          sha256: "7f944797e92261ee7b47bbd1f7e61064ffa6c4c388813ef09e648ceb21356d32",
          modId: "whitelily_bridge",
          version: "0.4.0",
          prior: [
            {
              fileName: "whitelily-bridge-fabric-1.21.5-0.3.0.jar",
              bytes: 235_432,
              sha256: "4258315a9f5281a693878ed868369db7e34396929d4a344555f99157e5a9464e",
              modId: "whitelily_bridge",
              version: "0.3.0",
            },
            {
              fileName: "whitelily-bridge-fabric-1.21.5-0.2.4.jar",
              bytes: 168_146,
              sha256: "6dfa71b11cd424e6a58abe4ba91cee6cf8a04745b0781d210b5494406cef40b3",
              modId: "whitelily_bridge",
              version: "0.2.4",
            },
            {
              fileName: "whitelily-bridge-fabric-1.21.5-0.2.3.jar",
              bytes: 164_124,
              sha256: "02908c43b6f974cc8de0db43f7d1f6acd6890ded99f8c3852aff2989ec1391dc",
              modId: "whitelily_bridge",
              version: "0.2.3",
            },
            {
              fileName: "whitelily-bridge-fabric-1.21.5-0.2.2.jar",
              bytes: 159_812,
              sha256: "4135c545161a30738b96f9eeaeda0732620719ad06a6224889d318e722f95f3c",
              modId: "whitelily_bridge",
              version: "0.2.2",
            },
            {
              fileName: "whitelily-bridge-fabric-1.21.5-0.2.1.jar",
              bytes: 139_819,
              sha256: "c9790f8ba6b8b403f6c20e337e7952e38e6f007ed2f5d6b8a19e3063abed12af",
              modId: "whitelily_bridge",
              version: "0.2.1",
            },
            {
              fileName: "whitelily-bridge-fabric-1.21.5-0.2.0.jar",
              bytes: 132_111,
              sha256: "a18d69b03e6369117d2814fc6844b817c07a3d8064c08c9fd248c8c3c26a2e46",
              modId: "whitelily_bridge",
              version: "0.2.0",
            },
            {
              fileName: "whitelily-bridge-fabric-1.21.5-0.1.2.jar",
              bytes: 53_984,
              sha256: "ac5bfab545b723b2346aeb017b3a6ea3186a6cbced370e16097f3836b128746d",
              modId: "whitelily_bridge",
              version: "0.1.2",
            },
            {
              fileName: "whitelily-bridge-fabric-1.21.5-0.1.1.jar",
              bytes: 52_087,
              sha256: "8a6e00d47a28799798ffa5d561156ea7ceb0f697a0beb2cc7c55b34f6f81b514",
              modId: "whitelily_bridge",
              version: "0.1.1",
            },
            {
              fileName: "whitelily-bridge-fabric-1.21.5-0.1.0.jar",
              bytes: 51_837,
              sha256: "380721d28236f5ad8206fd8d69af1e5629d741e9d38ec27c26c052c95266b6ce",
              modId: "whitelily_bridge",
              version: "0.1.0",
            },
          ],
        },
        {
          component: "avatar",
          fileName: "whitelily-avatar-fabric-1.21.5-0.1.1.jar",
          bytes: 257_936,
          sha256: "11a4375fada69928a4d1e0d8f6d330bc35ba23ab99c8b8e4c444eaa69f3a9271",
          modId: "whitelily_avatar",
          version: "0.1.1",
          prior: [
            {
              fileName: "whitelily-avatar-fabric-1.21.5-0.1.0.jar",
              bytes: 239_985,
              sha256: "1fdba2b89281d7dbfb96d8e2ab3637caf95b20452831377f46e5285d37531351",
              modId: "whitelily_avatar",
              version: "0.1.0",
            },
          ],
        },
        {
          component: "avatar",
          fileName: "fabric-api-0.128.2+1.21.5.jar",
          bytes: 2_248_994,
          sha256: "a82fd00827206e911936ed1e0ceaec6eb55d061ca5d3c5d63c7f0031426d29ae",
          modId: "fabric-api",
          version: "0.128.2+1.21.5",
          prior: [],
        },
      ],
    });
    expect(Object.isFrozen(authority.manifest)).toBe(true);
    expect(JSON.stringify(authority)).not.toMatch(/candidate|renderer|pathToMods|pid|port/iu);
  });
});
