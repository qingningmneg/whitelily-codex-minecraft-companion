// Usage: node scripts/prepare-local-qwen.mjs <new-absolute-local-model-dir> <offline-source>
// This copies a fixed, audited module set. No npm install, download or postinstall.
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  directory,
  fileHash,
  licenseHash,
  modelFile,
  treeHash,
  verifyInstallation,
} from "../src/codex/localInferenceIntegrity.ts";

// Packages reached by the production loader and its binary compatibility probe.
// Keep only JS, JSON, distribution notices and the selected native backend.
const packages =
  `@huggingface/jinja @kwsites/file-exists @kwsites/promise-deferred @node-llama-cpp/win-x64-vulkan
@simple-git/args-pathspec @simple-git/argv-parser @tinyhttp/content-disposition ansi-escapes
ansi-regex ansi-styles async-retry bytes chalk chmodrp ci-info cli-cursor cli-spinners cross-spawn
cross-spawn/node_modules/isexe cross-spawn/node_modules/which debug env-var eventemitter3
filename-reserved-regex filenamify fs-extra get-east-asian-width graceful-fs ipull
ipull/node_modules/lifecycle-utils ipull/node_modules/parse-ms ipull/node_modules/pretty-ms
ipull/node_modules/slice-ansi is-fullwidth-code-point is-interactive is-unicode-supported isexe
jsonfile lifecycle-utils lodash.debounce log-symbols mimic-function ms nanoid node-llama-cpp
onetime ora ora/node_modules/cli-spinners parse-ms path-key pretty-bytes pretty-ms proper-lockfile
proper-lockfile/node_modules/retry restore-cursor restore-cursor/node_modules/signal-exit retry
semver shebang-command shebang-regex signal-exit simple-git sleep-promise slice-ansi stdin-discarder
stdout-update stdout-update/node_modules/emoji-regex stdout-update/node_modules/string-width
string-width strip-ansi universalify which yoctocolors`.split(/\s+/u);

function keep(pkg, file) {
  if (file === "package.json" || /^(?:license|licence|notice|copying)(?:\..*)?$/iu.test(file))
    return true;
  if (pkg === "node-llama-cpp")
    return /^(?:dist\/.*\.js|llama\/(?:grammars\/json\.gbnf|llama\.cpp\.info\.json|binariesGithubRelease\.json))$/u.test(
      file,
    );
  if (pkg === "@node-llama-cpp/win-x64-vulkan")
    return /^(?:dist\/index\.js|bins\/win-x64-vulkan\/(?:_nlcBuildMetadata\.json|llama-addon\.node|[^/]+\.dll))$/u.test(
      file,
    );
  return /\.(?:[cm]?js|json)$/u.test(file);
}

async function selectFiles(source) {
  const files = [];
  for (const pkg of packages) {
    const root = join(source, "node_modules", pkg);
    await directory(root);
    async function walk(folder) {
      for (const item of await readdir(join(root, folder), { withFileTypes: true })) {
        if (
          item.name.startsWith(".") ||
          ["node_modules", "test", "tests", "examples", "bench"].includes(item.name)
        )
          continue;
        const file = folder + item.name;
        if (item.isDirectory()) await walk(file + "/");
        else if (item.isFile() && keep(pkg, file)) files.push("node_modules/" + pkg + "/" + file);
      }
    }
    await walk("");
  }
  return files.sort();
}

async function notices(source) {
  // The two licenses shipped in the v1.0.0 llama.cpp release bundle use the
  // same MIT text as the wrapper. Preserve the upstream notices verbatim.
  const mit = (
    await readFile(join(source, "node_modules/node-llama-cpp/LICENSE"), "utf8")
  ).replaceAll("\r\n", "\n");
  return {
    "LICENSE-llama.cpp": mit.replace("2023 Gilad S.", "2023-2026 The ggml authors"),
    "LICENSE-jsonhpp": mit.replace("2023 Gilad S.", "2013-2025 Niels Lohmann"),
  };
}

async function main() {
  const [target, source, ...extra] = process.argv.slice(2);
  if (
    !target ||
    !source ||
    extra.length ||
    !isAbsolute(target) ||
    !isAbsolute(source) ||
    process.platform !== "win32" ||
    process.arch !== "x64"
  )
    throw Error("Invalid arguments");
  const dest = resolve(target);
  const parent = dirname(dest);
  await directory(source);
  await directory(parent);
  const exists = async () =>
    lstat(dest).then(
      () => true,
      (error) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
  if (await exists()) throw Error("Existing destination");
  if ((await fileHash(join(source, "LICENSE-Qwen3"))) !== licenseHash) throw Error("License");
  const files = await selectFiles(source);
  if (
    files.length !== 826 ||
    (await treeHash(source, files)) !==
      "3f18ef12a01134a1371b0b6210bcd70e1982376fa3e942f1b54edbd966226d86"
  )
    throw Error("Runtime");
  const temp = await mkdtemp(join(parent, ".local-qwen-"));
  try {
    for (const file of [...files, "LICENSE-Qwen3", modelFile]) {
      const from = join(source, file),
        to = join(temp, file);
      if (!(await lstat(from)).isFile()) throw Error("Not a regular file");
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to, constants.COPYFILE_EXCL);
    }
    for (const [name, text] of Object.entries(await notices(source)))
      await writeFile(join(temp, name), text, { flag: "wx" });
    await verifyInstallation(temp);
    if (await exists()) throw Error("Destination changed");
    await rename(temp, dest);
  } catch (error) {
    await rm(temp, { force: true, recursive: true });
    throw error;
  }
  console.log("Verified offline Qwen3-8B, node-llama-cpp 3.22.4 and Windows x64 Vulkan");
}

try {
  await main();
} catch {
  console.error(
    "Local Qwen setup failed. Check the offline source, free disk space and new destination path.",
  );
  process.exitCode = 1;
}
