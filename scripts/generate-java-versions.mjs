// The desktop renderer must not load Node modules. Project only the exact
// release/protocol pairs that all three pinned libraries agree on.
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const data = require("minecraft-data");
const mineflayer = require("mineflayer");
const protocol = require("minecraft-protocol");
const proven = mineflayer.testedVersions.filter((name) =>
  protocol.supportedVersions.includes(name),
);
const formats = new Set(proven.map((name) => data(name).version.version));
const records = data.versions.pc
  .filter(
    ({ minecraftVersion: name, version }) =>
      /^1\.(?:19|[2-9]\d)(?:\.[1-9]\d*)?$/u.test(name) &&
      formats.has(version) &&
      data(name)?.version?.version === version,
  )
  .map(({ minecraftVersion, version }) => [minecraftVersion, version]);
if (
  new Map(records).size !== records.length ||
  !records.some(([k, v]) => k === "1.21.5" && v === 770)
)
  throw new Error("Inconsistent release metadata");
const dest = fileURLToPath(new URL("../src/minecraft/javaVersions.json", import.meta.url));
const bytes = JSON.stringify(Object.fromEntries(records), null, 2) + "\n";
if (process.argv[2] === "--write") await writeFile(dest, bytes);
else if ((await readFile(dest, "utf8")).replaceAll("\r\n", "\n") !== bytes)
  throw new Error("Regenerate Java protocol support with --write and review the change.");
console.log(records.length + " Java versions from " + formats.size + " known protocol families");
