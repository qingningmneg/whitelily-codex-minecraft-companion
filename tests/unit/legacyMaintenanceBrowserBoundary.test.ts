import { fileURLToPath } from "node:url";
import { build, createLogger } from "vite";
import { describe, expect, it } from "vitest";

describe("legacy maintenance browser boundary", () => {
  it("bundles the shared private review schemas without importing server-only Node capabilities", async () => {
    const warnings: string[] = [];
    const nodeImports = new Set<string>();
    const logger = createLogger("silent");
    logger.warn = (message) => {
      warnings.push(message);
    };
    logger.warnOnce = (message) => {
      warnings.push(message);
    };
    await build({
      configFile: false,
      customLogger: logger,
      plugins: [
        {
          name: "review-schema-browser-boundary",
          enforce: "pre",
          resolveId(source) {
            if (source.startsWith("node:")) nodeImports.add(source);
            return null;
          },
        },
      ],
      build: {
        write: false,
        lib: {
          entry: fileURLToPath(
            new URL("../../src/resources/legacyMaintenanceReviewTypes.ts", import.meta.url),
          ),
          formats: ["es"],
        },
      },
    });
    expect([...nodeImports].sort()).toEqual([]);
    expect(warnings).toEqual([]);
  });
});
