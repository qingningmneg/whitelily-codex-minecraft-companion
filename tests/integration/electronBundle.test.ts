import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import {
  mkdir,
  link,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { validConfig } from "../support/appHarness.js";

interface RuntimeManifest {
  schemaVersion: 1;
  productVersion: string;
  target: { platform: "win32"; arch: "x64" };
  versions: {
    electron: string;
    electronBuilder: string;
    codex: string;
    codexNative: string;
  };
  paths: {
    childEntry: string;
    codexPackage: string;
    codexNativePackage: string;
    codexExecutable: string;
    licenses: string;
    minecraftComponents: string;
  };
  allowlist: {
    exactFiles: Array<{
      source: string;
      target: string | null;
      bytes: number;
      sha256: string;
    }>;
    requiredFiles: string[];
    executableFiles: string[];
  };
  managedWorkspace?: {
    root: string;
    manifest: string;
    payloads: string[];
    mcpUrl: string;
  };
  policySha256?: string;
  resources?: Array<{ path: string; bytes: number; sha256: string }>;
}

const repositoryRoot = resolve(import.meta.dirname, "..", "..");
const sourceManifestPath = join(repositoryRoot, "packaging", "electron", "runtime-manifest.json");
const bundleRoot = join(repositoryRoot, "build", "electron-bundle");
const bundleManifestPath = join(bundleRoot, "runtime-manifest.json");
const desktopPackagePath = join(repositoryRoot, "apps", "desktop", "package.json");
const legacyPortraitSourcePath = join(
  repositoryRoot,
  "apps",
  "desktop",
  "resources",
  "avatar",
  "builtin",
  "whitelily",
  "portrait.png",
);
const skinSourcePath = join(
  repositoryRoot,
  "apps",
  "desktop",
  "resources",
  "avatar",
  "builtin",
  "whitelily",
  "skin",
  "base.png",
);
const prepareScriptPath = join(repositoryRoot, "scripts", "prepare-electron-bundle.ps1");
const minecraftPreparationScriptPath = join(
  repositoryRoot,
  "scripts",
  "prepare-minecraft-components.ps1",
);
const componentPackVerifierPath = join(
  repositoryRoot,
  "scripts",
  "verify-minecraft-component-pack.mjs",
);
const boundedComponentVerifierPath = join(
  repositoryRoot,
  "scripts",
  "invoke-bounded-component-verifier.ps1",
);
const workspaceBuilderPath = join(repositoryRoot, "scripts", "build-codex-workspace.mjs");
const productVersionVerifierPath = join(repositoryRoot, "scripts", "verify-product-versions.mjs");
const workspaceBundleRoot = join(bundleRoot, "codex-workspace");
const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const asar = require("@electron/asar") as {
  createPackage: (source: string, destination: string) => Promise<void>;
};
const verifier = require(join(repositoryRoot, "packaging", "electron", "after-pack.cjs")) as {
  verifyResourceDirectory?: (resources: string, sourceManifest: string) => Promise<void>;
  materializePreparedNodeModulesAndVerify?: (
    context: { appOutDir: string },
    preparedBundleRoot: string,
    sourceManifestPath?: string,
    retryOperations?: {
      rename?: (source: string, destination: string) => Promise<void>;
      delay?: (milliseconds: number) => Promise<void>;
    },
  ) => Promise<void>;
};
const desktopAsarPolicy = {
  packageJson: {
    name: "@whitelily/desktop",
    productName: "WhiteLily",
    version: "0.2.0-beta.1",
    main: "dist/main/main.js",
  },
  mappings: [
    { resourceRoot: "desktop/main", asarRoot: "dist/main" },
    { resourceRoot: "desktop/preload", asarRoot: "dist/preload" },
    { resourceRoot: "desktop/renderer", asarRoot: "dist-renderer" },
  ],
};

const APPLICATION_VERSION_PATTERN =
  /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

async function readVerifiedProductVersion(): Promise<string> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [productVersionVerifierPath, repositoryRoot],
    { cwd: repositoryRoot, windowsHide: true },
  );
  const version = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  expect(stdout).toBe(`${version}\n`);
  expect(version).toMatch(APPLICATION_VERSION_PATTERN);
  return version;
}

async function readManifest(path: string): Promise<RuntimeManifest> {
  return JSON.parse(await readFile(path, "utf8")) as RuntimeManifest;
}

async function filesUnder(root: string): Promise<string[]> {
  const files: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(relative(root, path).split(sep).join("/"));
      else throw new Error(`unexpected bundle link: ${relative(root, path)}`);
    }
  };
  await visit(root);
  return files.sort();
}

async function sha256(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

function resource(path: string, bytes: Buffer): { path: string; bytes: number; sha256: string } {
  return {
    path,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

async function writeTree(root: string, files: Record<string, Buffer | string>): Promise<void> {
  for (const [portablePath, contents] of Object.entries(files)) {
    const path = resolve(root, ...portablePath.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
}

const workspaceConfig = "";
const workspaceAgents = [
  "# codex-workspace/AGENTS.md",
  "",
  "You are the conversational and planning brain for the Minecraft companion 白百合.",
  "",
  "- Call an authorized `minecraft_*` dynamic tool directly when a game action is required.",
  "- Never call `tool_search` or `update_plan`; the authorized Minecraft tools are already provided.",
  "- For game actions, use only currently provided tools whose names start with `minecraft_`.",
  "- Do not run shell commands, edit files, write scripts, or inspect credentials.",
  "- Never attempt to bypass a denied or confirmation-required action.",
  "- Return concise Chinese chat suitable for Minecraft.",
  "- Do not add a `[白百合]` prefix.",
  "- Stop after the player-facing response and any necessary bounded tool calls.",
  "",
].join("\n");
const workspacePayloadPaths = [".codex/config.toml", "AGENTS.md"] as const;
const workspaceLoosePaths = [
  "codex-workspace/.codex/config.toml",
  "codex-workspace/AGENTS.md",
  "codex-workspace/workspace-manifest.json",
] as const;
const minecraftComponentFiles = [
  {
    source: "build/minecraft-components/fabric-api-0.128.2+1.21.5.jar",
    target: "minecraft-components/fabric-api-0.128.2+1.21.5.jar",
    bytes: 2_248_994,
    sha256: "a82fd00827206e911936ed1e0ceaec6eb55d061ca5d3c5d63c7f0031426d29ae",
  },
  {
    source: "build/minecraft-components/Fabric-API-LICENSE.txt",
    target: "minecraft-components/Fabric-API-LICENSE.txt",
    bytes: 11_357,
    sha256: "b40930bbcf80744c86c46a12bc9da056641d722716c378f5659b9e555ef833e1",
  },
  {
    source: "build/minecraft-components/minecraft-components-manifest.json",
    target: "minecraft-components/minecraft-components-manifest.json",
    bytes: 3_031,
    sha256: "131f99238643b3f60ca536bcade347dfabe5f6efd4a6f9c1f1885753615c740b",
  },
  {
    source: "build/minecraft-components/whitelily-avatar-fabric-1.21.5-0.1.1.jar",
    target: "minecraft-components/whitelily-avatar-fabric-1.21.5-0.1.1.jar",
    bytes: 257_936,
    sha256: "11a4375fada69928a4d1e0d8f6d330bc35ba23ab99c8b8e4c444eaa69f3a9271",
  },
  {
    source: "build/minecraft-components/whitelily-bridge-fabric-1.21.5-0.3.0.jar",
    target: "minecraft-components/whitelily-bridge-fabric-1.21.5-0.3.0.jar",
    bytes: 235_432,
    sha256: "4258315a9f5281a693878ed868369db7e34396929d4a344555f99157e5a9464e",
  },
  {
    source: "build/minecraft-components/WhiteLily-LICENSE.txt",
    target: "minecraft-components/WhiteLily-LICENSE.txt",
    bytes: 11_123,
    sha256: "226d0e41f61309952c27fcc11a5140c4e735115f702ff0484ff0c25cfbbeee16",
  },
  {
    source: "build/minecraft-components/WhiteLily-NOTICE.txt",
    target: "minecraft-components/WhiteLily-NOTICE.txt",
    bytes: 2_038,
    sha256: "4691f7da0c91eaa086d48c6822547a27cefd5d910712a11bb19b1aa66c10828e",
  },
] as const;

function workspaceInnerManifest(
  payloads: Record<(typeof workspacePayloadPaths)[number], Buffer | string> = {
    ".codex/config.toml": workspaceConfig,
    "AGENTS.md": workspaceAgents,
  },
): {
  schemaVersion: 1;
  contentVersion: "1";
  files: Array<{ path: string; bytes: number; sha256: string }>;
} {
  return {
    schemaVersion: 1,
    contentVersion: "1",
    files: workspacePayloadPaths.map((path) => resource(path, Buffer.from(payloads[path]))),
  };
}

async function runWorkspaceBuilder(sourceRoot: string, stagingRoot: string): Promise<void> {
  await execFileAsync(process.execPath, [workspaceBuilderPath, sourceRoot, stagingRoot], {
    cwd: repositoryRoot,
    windowsHide: true,
  });
}

async function createComponentPackVerifierFixture(): Promise<{
  root: string;
  repository: string;
  manifestPath: string;
  policyPath: string;
  componentRoot: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "whitelily-component-pack-"));
  const repository = join(root, "repository");
  const componentRoot = join(repository, "build", "minecraft-components");
  const manifestPath = join(repository, "packaging", "electron", "runtime-manifest.json");
  const policyPath = join(repository, "packaging", "electron", "minecraft-component-pack.json");
  const files = Object.fromEntries(
    minecraftComponentFiles.map(({ target }) => [
      target,
      Buffer.from(`reviewed:${target}`, "utf8"),
    ]),
  );
  await writeTree(
    repository,
    Object.fromEntries(Object.entries(files).map(([path, data]) => [`build/${path}`, data])),
  );
  const exactFiles = Object.entries(files).map(([target, data]) => ({
    source: `build/${target}`,
    target,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  }));
  const productionManifest = JSON.parse(await readFile(sourceManifestPath, "utf8")) as {
    allowlist: { exactFiles: Array<{ target: string | null }> };
  };
  productionManifest.allowlist.exactFiles = [
    ...productionManifest.allowlist.exactFiles.filter(
      ({ target }) => target === null || !target.startsWith("minecraft-components/"),
    ),
    ...exactFiles,
  ];
  await mkdir(dirname(manifestPath), { recursive: true });
  await writeFile(manifestPath, JSON.stringify(productionManifest));
  await writeFile(
    policyPath,
    JSON.stringify({
      schemaVersion: 1,
      files: exactFiles.map(({ target, bytes, sha256 }) => ({
        name: target.slice("minecraft-components/".length),
        bytes,
        sha256,
      })),
    }),
  );
  return { root, repository, manifestPath, policyPath, componentRoot };
}

async function runComponentPackVerifier(repository: string, manifestPath: string): Promise<void> {
  await execFileAsync(process.execPath, [componentPackVerifierPath, repository, manifestPath], {
    cwd: repositoryRoot,
    windowsHide: true,
  });
}

async function createMinecraftPreparationFixture(): Promise<{
  root: string;
  avatarProject: string;
  invocationLog: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "whitelily-minecraft-preparation-"));
  const avatarProject = join(root, "avatar-project");
  const invocationLog = join(root, "gradle-invocations.log");
  await mkdir(avatarProject, { recursive: true });
  await writeFile(
    join(avatarProject, "gradlew.bat"),
    ["@echo off", 'node "%~dp0capture-gradle-invocation.cjs" %*', "exit /b %errorlevel%", ""].join(
      "\r\n",
    ),
    "utf8",
  );
  await writeFile(
    join(avatarProject, "capture-gradle-invocation.cjs"),
    [
      'const { appendFileSync } = require("node:fs");',
      "const argumentsForInvocation = process.argv.slice(2);",
      "appendFileSync(process.env.WHITELILY_TEST_GRADLE_LOG, `${JSON.stringify(argumentsForInvocation)}\\n`);",
      'if (argumentsForInvocation.includes(":bridge-fabric:jar")) {',
      "  process.exit(Number(process.env.WHITELILY_TEST_BRIDGE_EXIT));",
      "}",
      'if (argumentsForInvocation.includes(":stageMinecraftComponents")) {',
      "  process.exit(Number(process.env.WHITELILY_TEST_STAGE_EXIT));",
      "}",
      "process.exit(91);",
      "",
    ].join("\n"),
    "utf8",
  );
  return { root, avatarProject, invocationLog };
}

async function runMinecraftPreparation(
  fixture: Awaited<ReturnType<typeof createMinecraftPreparationFixture>>,
  options: { bridgeExit?: number; stageExit?: number } = {},
): Promise<void> {
  await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      minecraftPreparationScriptPath,
      "-AvatarProjectPath",
      fixture.avatarProject,
    ],
    {
      cwd: repositoryRoot,
      windowsHide: true,
      env: {
        ...process.env,
        WHITELILY_TEST_GRADLE_LOG: fixture.invocationLog,
        WHITELILY_TEST_BRIDGE_EXIT: String(options.bridgeExit ?? 0),
        WHITELILY_TEST_STAGE_EXIT: String(options.stageExit ?? 0),
      },
    },
  );
}

async function readGradleInvocations(path: string): Promise<string[][]> {
  return (await readFile(path, "utf8"))
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
}

async function createBoundedVerifierFixture(): Promise<{
  root: string;
  verifier: string;
  marker: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "whitelily-bounded-verifier-"));
  const verifier = join(root, "fake-verifier.mjs");
  const marker = join(root, "descendant.pid");
  await writeFile(
    verifier,
    `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
const mode = basename(process.argv[3]);
const marker = join(dirname(process.argv[3]), "descendant.pid");
if (mode === "success") process.stdout.write('{"status":"ok","files":7}\\n');
else if (mode === "nonzero") process.exitCode = 7;
else if (mode === "stderr") process.stderr.write("unreviewed stderr");
else if (mode === "oversize-stdout") process.stdout.write("x".repeat(10000));
else if (mode === "oversize-stderr") process.stderr.write("x".repeat(10000));
else if (mode === "extra-line") process.stdout.write('{"status":"ok","files":7}\\nextra\\n');
else if (mode === "malformed") process.stdout.write('{"status":"ok"}\\n');
else if (mode === "hang") {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  writeFileSync(marker, String(child.pid));
  setInterval(() => {}, 1000);
}
else if (mode === "parent-exits-first") {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
  });
  writeFileSync(marker, String(child.pid));
  child.unref();
  process.stdout.write('{"status":"ok","files":7}\\n');
}
`,
  );
  return { root, verifier, marker };
}

async function runBoundedVerifier(
  fixture: Awaited<ReturnType<typeof createBoundedVerifierFixture>>,
  mode: string,
): Promise<void> {
  await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      boundedComponentVerifierPath,
      "-NodeExecutable",
      process.execPath,
      "-VerifierPath",
      fixture.verifier,
      "-RepositoryRoot",
      fixture.root,
      "-ManifestPath",
      join(fixture.root, mode),
      "-TimeoutMilliseconds",
      "1500",
      "-MaximumOutputBytes",
      "256",
    ],
    { cwd: repositoryRoot, windowsHide: true, timeout: 10_000, maxBuffer: 4_096 },
  );
}

async function runCapturedBoundedVerifier(
  fixture: Awaited<ReturnType<typeof createBoundedVerifierFixture>>,
): Promise<void> {
  const harness = join(fixture.root, "capture-verifier.ps1");
  await writeFile(
    harness,
    `[CmdletBinding()]
param([string]$Helper, [string]$Node, [string]$Verifier, [string]$Root)
$output = @(
    & $Helper -NodeExecutable $Node -VerifierPath $Verifier -RepositoryRoot $Root -ManifestPath (Join-Path $Root 'success') -TimeoutMilliseconds 1500 -MaximumOutputBytes 256
)
if ($output.Count -ne 1 -or $output[0] -cne '{"status":"ok","files":7}') {
    exit 9
}
`,
  );
  await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      harness,
      "-Helper",
      boundedComponentVerifierPath,
      "-Node",
      process.execPath,
      "-Verifier",
      fixture.verifier,
      "-Root",
      fixture.root,
    ],
    { cwd: repositoryRoot, windowsHide: true, timeout: 5_000, maxBuffer: 4_096 },
  );
}

async function createWorkspaceSource(root: string): Promise<string> {
  const sourceRoot = join(root, "source");
  await mkdir(sourceRoot);
  await writeTree(sourceRoot, {
    ".codex/config.toml": workspaceConfig,
    "AGENTS.md": workspaceAgents,
  });
  return sourceRoot;
}

async function createManagedWorkspaceVerifierFixture(options?: {
  payloads?: Partial<Record<(typeof workspacePayloadPaths)[number], Buffer | string>>;
  innerManifest?: Record<string, unknown>;
  extraFiles?: Record<string, Buffer | string>;
  omitActual?: string;
  omitOuter?: string;
  extraOuter?: Array<{ path: string; bytes: number; sha256: string }>;
}): Promise<{ root: string; resources: string; sourcePath: string }> {
  const payloads = {
    ".codex/config.toml": workspaceConfig,
    "AGENTS.md": workspaceAgents,
    ...options?.payloads,
  };
  const innerManifest = options?.innerManifest ?? workspaceInnerManifest(payloads);
  const workspaceFiles: Record<string, Buffer | string> = {
    "codex-workspace/.codex/config.toml": payloads[".codex/config.toml"],
    "codex-workspace/AGENTS.md": payloads["AGENTS.md"],
    "codex-workspace/workspace-manifest.json": `${JSON.stringify(innerManifest, null, 2)}\n`,
    ...options?.extraFiles,
  };
  if (options?.omitActual !== undefined) delete workspaceFiles[options.omitActual];
  const root = await mkdtemp(join(tmpdir(), "whitelily-managed-workspace-"));
  const resources = join(root, "resources");
  const asarSource = join(root, "asar-source");
  await mkdir(resources);
  await mkdir(asarSource);
  await writeTree(resources, workspaceFiles);
  await writeTree(asarSource, {
    "package.json": JSON.stringify(desktopAsarPolicy.packageJson),
  });
  await asar.createPackage(asarSource, join(resources, "app.asar"));

  const sourceManifest = {
    schemaVersion: 1,
    productVersion: "0.2.0-beta.1",
    managedWorkspace: {
      root: "codex-workspace",
      manifest: "codex-workspace/workspace-manifest.json",
      payloads: [...workspacePayloadPaths],
      mcpUrl: "http://127.0.0.1:32123/mcp",
    },
    allowlist: {
      requiredFiles: [...workspaceLoosePaths],
      executableFiles: [],
      scriptFiles: [],
      afterPackFiles: ["app.asar"],
    },
  };
  const sourcePath = join(root, "source-manifest.json");
  await writeFile(sourcePath, JSON.stringify(sourceManifest));
  const resourcesManifest = Object.entries(workspaceFiles)
    .filter(([path]) => path !== options?.omitOuter)
    .map(([path, contents]) => resource(path, Buffer.from(contents)));
  resourcesManifest.push(...(options?.extraOuter ?? []));
  await writeFile(
    join(resources, "runtime-manifest.json"),
    JSON.stringify({
      ...sourceManifest,
      policySha256: await sha256(sourcePath),
      resources: resourcesManifest,
    }),
  );
  return { root, resources, sourcePath };
}

async function createComponentResourceVerifierFixture(): Promise<{
  root: string;
  resources: string;
  sourcePath: string;
  policyPath: string;
  componentTarget: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "whitelily-component-resources-"));
  const resources = join(root, "resources");
  const sourcePath = join(root, "runtime-manifest.json");
  const policyPath = join(root, "minecraft-component-pack.json");
  const asarSource = join(root, "asar-source");
  await mkdir(resources);
  await mkdir(asarSource);
  await writeTree(asarSource, { "package.json": JSON.stringify(desktopAsarPolicy.packageJson) });
  await asar.createPackage(asarSource, join(resources, "app.asar"));

  const payloads = Object.fromEntries(
    minecraftComponentFiles.map(({ target }) => [
      target,
      Buffer.from(`reviewed:${target}`, "utf8"),
    ]),
  );
  await writeTree(resources, payloads);
  const exactFiles = Object.entries(payloads).map(([target, bytes]) => ({
    source: `build/${target}`,
    target,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  }));
  const sourceManifest = {
    schemaVersion: 1,
    productVersion: "0.2.0-beta.1",
    paths: { minecraftComponents: "minecraft-components" },
    desktopAsar: desktopAsarPolicy,
    allowlist: {
      exactFiles,
      requiredFiles: exactFiles.map(({ target }) => target),
      executableFiles: [],
      scriptFiles: [],
      afterPackFiles: ["app.asar"],
    },
  };
  await writeFile(sourcePath, JSON.stringify(sourceManifest));
  await writeFile(
    policyPath,
    JSON.stringify({
      schemaVersion: 1,
      files: exactFiles.map(({ target, bytes, sha256 }) => ({
        name: target.slice("minecraft-components/".length),
        bytes,
        sha256,
      })),
    }),
  );
  await writeFile(
    join(resources, "runtime-manifest.json"),
    JSON.stringify({
      ...sourceManifest,
      policySha256: await sha256(sourcePath),
      resources: Object.entries(payloads).map(([path, bytes]) => resource(path, bytes)),
    }),
  );
  return {
    root,
    resources,
    sourcePath,
    policyPath,
    componentTarget: exactFiles[0]!.target,
  };
}

async function createVerifierFixture(options?: {
  expectedDesktop?: Record<string, Buffer | string>;
  packagedDesktop?: Record<string, Buffer | string>;
  packageJson?: Record<string, unknown>;
}): Promise<{ root: string; resources: string; sourcePath: string }> {
  const root = await mkdtemp(join(tmpdir(), "whitelily-after-pack-"));
  const resources = join(root, "resources");
  const asarSource = join(root, "asar-source");
  await mkdir(resources);
  await mkdir(asarSource);
  const expectedDesktop = options?.expectedDesktop ?? {};
  const packagedDesktop = options?.packagedDesktop ?? expectedDesktop;
  const sourceManifest = {
    schemaVersion: 1,
    productVersion: "0.2.0-beta.1",
    desktopAsar: desktopAsarPolicy,
    allowlist: {
      requiredFiles: Object.keys(expectedDesktop),
      executableFiles: [],
      scriptFiles: [],
      afterPackFiles: ["app.asar"],
    },
  };
  const sourcePath = join(root, "source-manifest.json");
  await writeFile(sourcePath, JSON.stringify(sourceManifest));
  await writeTree(asarSource, {
    "package.json": JSON.stringify(options?.packageJson ?? desktopAsarPolicy.packageJson),
    ...Object.fromEntries(
      Object.entries(packagedDesktop).map(([path, contents]) => [
        path
          .replace(/^desktop\/main\//u, "dist/main/")
          .replace(/^desktop\/preload\//u, "dist/preload/")
          .replace(/^desktop\/renderer\//u, "dist-renderer/"),
        contents,
      ]),
    ),
  });
  await asar.createPackage(asarSource, join(resources, "app.asar"));
  await writeFile(
    join(resources, "runtime-manifest.json"),
    JSON.stringify({
      ...sourceManifest,
      policySha256: await sha256(sourcePath),
      resources: Object.entries(expectedDesktop).map(([path, contents]) =>
        resource(path, Buffer.from(contents)),
      ),
    }),
  );
  return { root, resources, sourcePath };
}

async function createMaterializationFixture(options?: {
  declaredDependencies?: Record<string, Buffer | string>;
  preparedDependencies?: Record<string, Buffer | string>;
}): Promise<{
  root: string;
  appOutDir: string;
  preparedBundleRoot: string;
  preparedNodeModules: string;
  targetNodeModules: string;
  sourcePath: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "whitelily-materialize-"));
  const appOutDir = join(root, "app-out");
  const resources = join(appOutDir, "resources");
  const preparedBundleRoot = join(root, "prepared");
  const preparedNodeModules = join(preparedBundleRoot, "core", "node_modules");
  const targetNodeModules = join(resources, "core", "node_modules");
  const asarSource = join(root, "asar-source");
  const declaredDependencies = options?.declaredDependencies ?? {
    "core/node_modules/example/index.js": "reviewed dependency",
  };
  const preparedDependencies = options?.preparedDependencies ?? declaredDependencies;
  const sourceManifest = {
    schemaVersion: 1,
    productVersion: "0.2.0-beta.1",
    allowlist: {
      requiredFiles: Object.keys(declaredDependencies),
      executableFiles: [],
      scriptFiles: [],
      afterPackFiles: ["app.asar"],
    },
  };
  const sourcePath = join(root, "source-manifest.json");
  await mkdir(resources, { recursive: true });
  await mkdir(preparedNodeModules, { recursive: true });
  await mkdir(asarSource);
  await writeFile(sourcePath, JSON.stringify(sourceManifest));
  await writeTree(preparedBundleRoot, preparedDependencies);
  await writeTree(asarSource, {
    "package.json": JSON.stringify(desktopAsarPolicy.packageJson),
  });
  await asar.createPackage(asarSource, join(resources, "app.asar"));
  const embeddedManifest = JSON.stringify({
    ...sourceManifest,
    policySha256: await sha256(sourcePath),
    resources: Object.entries(declaredDependencies).map(([path, contents]) =>
      resource(path, Buffer.from(contents)),
    ),
  });
  await writeFile(join(preparedBundleRoot, "runtime-manifest.json"), embeddedManifest);
  await writeFile(join(resources, "runtime-manifest.json"), embeddedManifest);
  return {
    root,
    appOutDir,
    preparedBundleRoot,
    preparedNodeModules,
    targetNodeModules,
    sourcePath,
  };
}

describe("deterministic Electron resources", () => {
  it("accepts the staged evidence pack against both independent production policies", async () => {
    const { verifyMinecraftComponentPack } = await import(
      pathToFileURL(componentPackVerifierPath).href
    );
    await expect(
      verifyMinecraftComponentPack(repositoryRoot, sourceManifestPath),
    ).resolves.toBeUndefined();
  });

  it("packages only the reviewed Bloom portrait and builtin skin, keeping the old portrait source-only", async () => {
    const skinRuntimePath = "avatar/builtin/whitelily/skin/base.png";
    const portraitRuntimePath = "avatar/builtin/whitelily/portrait.png";
    const expectedPortrait = {
      source: "subprojects/whitelily-avatar/assets/bloom/white-lily.png",
      target: portraitRuntimePath,
      bytes: 1_711_704,
      sha256: "8b81c6f23af2fcb1d75d9393d4b3e878700ec97270e1671f36269c74f8ac8117",
    };
    const expectedSkin = {
      source: "apps/desktop/resources/avatar/builtin/whitelily/skin/base.png",
      target: skinRuntimePath,
      bytes: 515,
      sha256: "a9d54dd1d7792525388e9c9d26b9e6241fe61427b114317fabbd48a2c93c35ec",
    };
    const [legacyPortrait, portrait, skin, sourceManifest, preparedManifest, desktopPackage] =
      await Promise.all([
        readFile(legacyPortraitSourcePath),
        readFile(join(repositoryRoot, expectedPortrait.source)),
        readFile(skinSourcePath),
        readManifest(sourceManifestPath),
        readManifest(bundleManifestPath),
        readFile(desktopPackagePath, "utf8").then(
          (value) =>
            JSON.parse(value) as {
              build?: { extraResources?: Array<Record<string, unknown>> };
            },
        ),
      ]);

    const oldHash = createHash("sha256").update(legacyPortrait).digest("hex");
    expect({ bytes: legacyPortrait.length, sha256: oldHash }).toEqual({
      bytes: 1_558_908,
      sha256: "572e52d22255c9d36328c48a114dfe30f89988b676122b7025a16af062935cd6",
    });
    expect(preparedManifest.resources?.some(({ sha256 }) => sha256 === oldHash)).toBe(false);
    expect(resource(portraitRuntimePath, portrait)).toEqual({
      path: portraitRuntimePath,
      bytes: expectedPortrait.bytes,
      sha256: expectedPortrait.sha256,
    });
    expect({
      bytes: skin.length,
      sha256: createHash("sha256").update(skin).digest("hex"),
    }).toEqual({ bytes: expectedSkin.bytes, sha256: expectedSkin.sha256 });
    expect(
      desktopPackage.build?.extraResources?.filter(
        (entry) =>
          String(entry.from).startsWith("resources/avatar") ||
          String(entry.from).startsWith("../../subprojects/whitelily-avatar/assets/bloom") ||
          String(entry.to).startsWith("avatar"),
      ),
    ).toEqual([
      {
        from: "resources/avatar/builtin/whitelily/skin/base.png",
        to: skinRuntimePath,
      },
      {
        from: "../../subprojects/whitelily-avatar/assets/bloom/white-lily.png",
        to: portraitRuntimePath,
      },
    ]);

    for (const manifest of [sourceManifest, preparedManifest]) {
      expect(
        manifest.allowlist.exactFiles.filter(
          (entry) =>
            entry.source.startsWith("apps/desktop/resources/avatar/") ||
            entry.source.startsWith("subprojects/whitelily-avatar/assets/bloom/") ||
            entry.target?.startsWith("avatar/"),
        ),
      ).toEqual([expectedSkin, expectedPortrait]);
      expect(manifest.allowlist.requiredFiles.filter((path) => path.startsWith("avatar/"))).toEqual(
        [skinRuntimePath, portraitRuntimePath],
      );
    }
    expect(preparedManifest.resources?.filter(({ path }) => path.startsWith("avatar/"))).toEqual([
      resource(portraitRuntimePath, portrait),
      {
        path: skinRuntimePath,
        bytes: expectedSkin.bytes,
        sha256: expectedSkin.sha256,
      },
    ]);
    expect(await sha256(join(bundleRoot, portraitRuntimePath))).toBe(expectedPortrait.sha256);
    expect(await sha256(join(bundleRoot, skinRuntimePath))).toBe(expectedSkin.sha256);
  });

  it("matches every source-only reviewed exact-file descriptor to its current source", async () => {
    const manifest = await readManifest(sourceManifestPath);
    const sourceOnlyEntries = manifest.allowlist.exactFiles.filter(({ target }) => target === null);

    expect(sourceOnlyEntries.length).toBeGreaterThan(0);
    for (const entry of sourceOnlyEntries) {
      const sourcePath = resolve(repositoryRoot, ...entry.source.split("/"));
      expect(entry.bytes).toBe((await stat(sourcePath)).size);
      expect(entry.sha256).toBe(await sha256(sourcePath));
    }
  });

  it("ships the complete adaptive action runtime in the prepared desktop core", async () => {
    const requiredRuntimeModules = [
      "actions/actionQueue.js",
      "actions/queuedActionRunner.js",
      "actions/blockPlanValidator.js",
      "companion/farmingPermissionCoordinator.js",
      "companion/farmObservationScheduler.js",
      "memory/stateStore.js",
    ] as const;

    await expect(
      Promise.all(
        requiredRuntimeModules.map(async (portablePath) => {
          const path = join(bundleRoot, "core", ...portablePath.split("/"));
          const metadata = await stat(path);
          return { portablePath, bytes: metadata.size };
        }),
      ),
    ).resolves.toEqual(
      requiredRuntimeModules.map((portablePath) => ({
        portablePath,
        bytes: expect.any(Number),
      })),
    );
  });

  it("prepares the bridge before staging components with the offline single-worker policy", async () => {
    const fixture = await createMinecraftPreparationFixture();
    try {
      await expect(runMinecraftPreparation(fixture)).resolves.toBeUndefined();

      const invocations = await readGradleInvocations(fixture.invocationLog);
      expect(invocations).toHaveLength(2);
      expect(invocations[0]).toContain(":bridge-fabric:jar");
      expect(invocations[0]).toContain("--configure-on-demand");
      expect(invocations[0]).toContain("--offline");
      expect(invocations[0]).toContain("--no-daemon");
      expect(invocations[0]).toContain("--max-workers=1");
      expect(invocations[1]).toContain(":stageMinecraftComponents");
      expect(invocations[1]).toContain("--offline");
      expect(invocations[1]).toContain("--no-daemon");
      expect(invocations[1]).toContain("--max-workers=1");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("stops before staging when bridge preparation fails", async () => {
    const fixture = await createMinecraftPreparationFixture();
    try {
      await expect(runMinecraftPreparation(fixture, { bridgeExit: 17 })).rejects.toMatchObject({
        stderr: expect.stringContaining("Minecraft bridge preparation failed with exit code 17"),
      });
      await expect(readGradleInvocations(fixture.invocationLog)).resolves.toEqual([
        expect.arrayContaining([":bridge-fabric:jar"]),
      ]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("reports a distinct staging failure after bridge preparation", async () => {
    const fixture = await createMinecraftPreparationFixture();
    try {
      await expect(runMinecraftPreparation(fixture, { stageExit: 23 })).rejects.toMatchObject({
        stderr: expect.stringContaining("Minecraft component staging failed with exit code 23"),
      });
      await expect(readGradleInvocations(fixture.invocationLog)).resolves.toEqual([
        expect.arrayContaining([":bridge-fabric:jar"]),
        expect.arrayContaining([":stageMinecraftComponents"]),
      ]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("reports a stable bridge phase when the Gradle wrapper cannot launch", async () => {
    const fixture = await createMinecraftPreparationFixture();
    try {
      await rm(join(fixture.avatarProject, "gradlew.bat"));

      await expect(runMinecraftPreparation(fixture)).rejects.toMatchObject({
        stderr: expect.stringContaining("Minecraft bridge preparation failed to launch"),
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("wires electron bundle preparation through the reviewed component orchestration", async () => {
    const [script, rootPackageText] = await Promise.all([
      readFile(prepareScriptPath, "utf8"),
      readFile(join(repositoryRoot, "package.json"), "utf8"),
    ]);
    const rootPackage = JSON.parse(rootPackageText) as {
      scripts: Record<string, string>;
    };
    const stage = script.indexOf("prepare-minecraft-components.ps1");
    const verify = script.indexOf("verify-minecraft-component-pack.mjs");
    const reviewedFiles = script.indexOf(
      "foreach ($entry in $sourceManifest.allowlist.exactFiles)",
    );

    expect(stage).toBeGreaterThanOrEqual(0);
    expect(verify).toBeGreaterThan(stage);
    expect(reviewedFiles).toBeGreaterThan(verify);
    expect(rootPackage.scripts["minecraft-components:prepare"]).toContain(
      "prepare-minecraft-components.ps1",
    );
  });

  it.each([
    {
      label: "tampered bytes",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        await writeFile(
          join(fixture.componentRoot, "whitelily-bridge-fabric-1.21.5-0.3.0.jar"),
          "tampered",
        );
      },
    },
    {
      label: "missing reviewed file",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        await rm(join(fixture.componentRoot, "WhiteLily-NOTICE.txt"));
      },
    },
    {
      label: "unreviewed jar",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        await writeFile(join(fixture.componentRoot, "unreviewed.jar"), "foreign");
      },
    },
    {
      label: "changed Gradle output pin",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8")) as {
          allowlist: { exactFiles: Array<{ target: string | null; sha256: string }> };
        };
        manifest.allowlist.exactFiles.find((entry) =>
          entry.target?.startsWith("minecraft-components/"),
        )!.sha256 = "0".repeat(64);
        await writeFile(fixture.manifestPath, JSON.stringify(manifest));
      },
    },
    {
      label: "junction component root",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        const outside = join(fixture.root, "outside-pack");
        await rename(fixture.componentRoot, outside);
        await symlink(outside, fixture.componentRoot, "junction");
      },
    },
  ])("rejects a $label before Electron resource preparation", async ({ mutate }) => {
    const fixture = await createComponentPackVerifierFixture();
    try {
      await expect(
        runComponentPackVerifier(fixture.repository, fixture.manifestPath),
      ).resolves.toBeUndefined();
      await mutate(fixture);
      await expect(
        runComponentPackVerifier(fixture.repository, fixture.manifestPath),
      ).rejects.toThrow(/Minecraft component pack/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a coordinated payload and runtime descriptor rewrite against the independent pack policy", async () => {
    const fixture = await createComponentPackVerifierFixture();
    try {
      await runComponentPackVerifier(fixture.repository, fixture.manifestPath);
      const target = "minecraft-components/whitelily-bridge-fabric-1.21.5-0.3.0.jar";
      const payload = Buffer.from("coordinated replacement", "utf8");
      await writeFile(join(fixture.repository, "build", target), payload);
      const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8")) as {
        allowlist: {
          exactFiles: Array<{ target: string | null; bytes: number; sha256: string }>;
        };
      };
      const descriptor = manifest.allowlist.exactFiles.find((entry) => entry.target === target)!;
      descriptor.bytes = payload.length;
      descriptor.sha256 = createHash("sha256").update(payload).digest("hex");
      await writeFile(fixture.manifestPath, JSON.stringify(manifest));
      await expect(
        runComponentPackVerifier(fixture.repository, fixture.manifestPath),
      ).rejects.toThrow(/Minecraft component pack/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    {
      label: "UTF-8 BOM",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        const bytes = await readFile(fixture.manifestPath);
        await writeFile(
          fixture.manifestPath,
          Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]),
        );
      },
    },
    {
      label: "oversized runtime manifest",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        await writeFile(fixture.manifestPath, Buffer.alloc(131_073, 0x20));
      },
    },
    {
      label: "case-insensitive duplicate key",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        const text = await readFile(fixture.manifestPath, "utf8");
        await writeFile(
          fixture.manifestPath,
          text.replace('{"schemaVersion":1,', '{"SchemaVersion":1,"schemaVersion":1,'),
        );
      },
    },
    {
      label: "extra top-level key",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8")) as Record<
          string,
          unknown
        >;
        manifest.unreviewed = true;
        await writeFile(fixture.manifestPath, JSON.stringify(manifest));
      },
    },
    {
      label: "missing nested component descriptor key",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8")) as {
          allowlist: { exactFiles: Array<Record<string, unknown>> };
        };
        const descriptor = manifest.allowlist.exactFiles.find((entry) =>
          String(entry.target).startsWith("minecraft-components/"),
        )!;
        delete descriptor.sha256;
        await writeFile(fixture.manifestPath, JSON.stringify(manifest));
      },
    },
    {
      label: "extra nested component descriptor key",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8")) as {
          allowlist: { exactFiles: Array<Record<string, unknown>> };
        };
        const descriptor = manifest.allowlist.exactFiles.find((entry) =>
          String(entry.target).startsWith("minecraft-components/"),
        )!;
        descriptor.unreviewed = true;
        await writeFile(fixture.manifestPath, JSON.stringify(manifest));
      },
    },
    {
      label: "non-array nested allowlist value",
      mutate: async (fixture: Awaited<ReturnType<typeof createComponentPackVerifierFixture>>) => {
        const manifest = JSON.parse(await readFile(fixture.manifestPath, "utf8")) as {
          allowlist: { requiredFiles: unknown };
        };
        manifest.allowlist.requiredFiles = { unreviewed: true };
        await writeFile(fixture.manifestPath, JSON.stringify(manifest));
      },
    },
  ])("rejects a $label in the runtime manifest", async ({ mutate }) => {
    const fixture = await createComponentPackVerifierFixture();
    try {
      await runComponentPackVerifier(fixture.repository, fixture.manifestPath);
      await mutate(fixture);
      await expect(
        runComponentPackVerifier(fixture.repository, fixture.manifestPath),
      ).rejects.toThrow(/Minecraft component pack/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each(["build", "packaging/electron", "build/minecraft-components"])(
    "rejects a real junction at the %s ancestor boundary",
    async (portableAncestor) => {
      const fixture = await createComponentPackVerifierFixture();
      try {
        await runComponentPackVerifier(fixture.repository, fixture.manifestPath);
        const ancestor = join(fixture.repository, ...portableAncestor.split("/"));
        const outside = join(fixture.root, `outside-${portableAncestor.replaceAll("/", "-")}`);
        await rename(ancestor, outside);
        await symlink(outside, ancestor, "junction");
        await expect(
          runComponentPackVerifier(fixture.repository, fixture.manifestPath),
        ).rejects.toThrow(/Minecraft component pack/iu);
      } finally {
        await rm(fixture.root, { recursive: true, force: true });
      }
    },
  );

  it("rejects a hard-linked component leaf", async () => {
    const fixture = await createComponentPackVerifierFixture();
    try {
      await runComponentPackVerifier(fixture.repository, fixture.manifestPath);
      const target = join(fixture.componentRoot, "WhiteLily-NOTICE.txt");
      const peer = join(fixture.root, "hard-link-peer.txt");
      await link(target, peer);
      await expect(
        runComponentPackVerifier(fixture.repository, fixture.manifestPath),
      ).rejects.toThrow(/Minecraft component pack/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a same-bytes path replacement after a handle-bound read", async () => {
    const fixture = await createComponentPackVerifierFixture();
    try {
      const module = (await import(`${pathToFileURL(componentPackVerifierPath).href}?race=1`)) as {
        verifyMinecraftComponentPack: (
          repository: string,
          manifestPath: string,
          options: { beforePathRecheck(path: string): Promise<void> },
        ) => Promise<void>;
      };
      let replaced = false;
      await expect(
        module.verifyMinecraftComponentPack(fixture.repository, fixture.manifestPath, {
          beforePathRecheck: async (path) => {
            if (replaced || !path.endsWith("WhiteLily-NOTICE.txt")) return;
            replaced = true;
            const bytes = await readFile(path);
            await rename(path, `${path}.old`);
            await writeFile(path, bytes);
          },
        }),
      ).rejects.toThrow(/Minecraft component pack/iu);
      expect(replaced).toBe(true);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    "nonzero",
    "stderr",
    "oversize-stdout",
    "oversize-stderr",
    "extra-line",
    "malformed",
    "hang",
    "parent-exits-first",
  ])("bounds and rejects verifier child mode %s after proving the exact protocol", async (mode) => {
    const fixture = await createBoundedVerifierFixture();
    try {
      await expect(runBoundedVerifier(fixture, "success")).resolves.toBeUndefined();
      const startedAt = Date.now();
      let failure: unknown;
      try {
        await runBoundedVerifier(fixture, mode);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      expect((failure as { stderr?: string }).stderr).toMatch(
        /^MINECRAFT_COMPONENT_VERIFIER_FAILED\r?\n$/u,
      );
      expect(Date.now() - startedAt).toBeLessThan(3_000);
      if (mode === "hang" || mode === "parent-exits-first") {
        const descendantPid = Number(await readFile(fixture.marker, "utf8"));
        expect(() => process.kill(descendantPid, 0)).toThrow();
      }
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("returns one capturable protocol record to the prepare script", async () => {
    const fixture = await createBoundedVerifierFixture();
    try {
      await expect(runCapturedBoundedVerifier(fixture)).resolves.toBeUndefined();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("stages exactly the two reviewed workspace payloads and a deterministic manifest", async () => {
    const root = await mkdtemp(join(tmpdir(), "whitelily-workspace-builder-"));
    try {
      const sourceRoot = await createWorkspaceSource(root);
      const stagingA = join(root, "staging-a");
      const stagingB = join(root, "staging-b");
      await mkdir(stagingA);
      await mkdir(stagingB);

      await runWorkspaceBuilder(sourceRoot, stagingA);
      await runWorkspaceBuilder(sourceRoot, stagingB);

      expect(await filesUnder(stagingA)).toEqual([
        ".codex/config.toml",
        "AGENTS.md",
        "workspace-manifest.json",
      ]);
      const manifestText = await readFile(join(stagingA, "workspace-manifest.json"), "utf8");
      expect(manifestText).toBe(`${JSON.stringify(workspaceInnerManifest(), null, 2)}\n`);
      expect(await readFile(join(stagingB, "workspace-manifest.json"), "utf8")).toBe(manifestText);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a workspace source with a missing reviewed payload", async () => {
    const root = await mkdtemp(join(tmpdir(), "whitelily-workspace-builder-"));
    try {
      const sourceRoot = await createWorkspaceSource(root);
      const stagingRoot = join(root, "staging");
      await mkdir(stagingRoot);
      await rm(join(sourceRoot, "AGENTS.md"));

      await expect(runWorkspaceBuilder(sourceRoot, stagingRoot)).rejects.toThrow(
        /missing.*AGENTS|AGENTS.*missing/iu,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a workspace source with an extra file", async () => {
    const root = await mkdtemp(join(tmpdir(), "whitelily-workspace-builder-"));
    try {
      const sourceRoot = await createWorkspaceSource(root);
      const stagingRoot = join(root, "staging");
      await mkdir(stagingRoot);
      await writeFile(join(sourceRoot, "rogue.txt"), "rogue");

      await expect(runWorkspaceBuilder(sourceRoot, stagingRoot)).rejects.toThrow(
        /unexpected|allowlist|extra/iu,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a symlink or reparse point in the workspace source", async () => {
    const root = await mkdtemp(join(tmpdir(), "whitelily-workspace-builder-"));
    try {
      const sourceRoot = await createWorkspaceSource(root);
      const stagingRoot = join(root, "staging");
      const outside = join(root, "outside-codex");
      await mkdir(stagingRoot);
      await mkdir(outside);
      await writeFile(join(outside, "config.toml"), workspaceConfig);
      await rm(join(sourceRoot, ".codex"), { recursive: true, force: true });
      await symlink(outside, join(sourceRoot, ".codex"), "junction");

      await expect(runWorkspaceBuilder(sourceRoot, stagingRoot)).rejects.toThrow(
        /link|reparse|real file/iu,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a missing managed workspace payload after packing", async () => {
    const fixture = await createManagedWorkspaceVerifierFixture({
      omitActual: "codex-workspace/AGENTS.md",
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/workspace|AGENTS|required|missing/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects an extra file in the managed workspace after packing", async () => {
    const fixture = await createManagedWorkspaceVerifierFixture({
      extraFiles: { "codex-workspace/rogue.txt": "rogue" },
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/workspace|unexpected|extra/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each(["../AGENTS.md", "C:/AGENTS.md"])(
    "rejects the unsafe managed workspace manifest path %s",
    async (unsafePath) => {
      const innerManifest = workspaceInnerManifest();
      innerManifest.files[1] = { ...innerManifest.files[1]!, path: unsafePath };
      const fixture = await createManagedWorkspaceVerifierFixture({ innerManifest });
      try {
        await expect(
          verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
        ).rejects.toThrow(/workspace|manifest|path|absolute|escape/iu);
      } finally {
        await rm(fixture.root, { recursive: true, force: true });
      }
    },
  );

  it("rejects a statically registered Minecraft MCP server after packing", async () => {
    const unsafeConfig = '[mcp_servers.minecraft]\nurl = "http://0.0.0.0:32123/mcp"\n';
    const payloads = {
      ".codex/config.toml": unsafeConfig,
      "AGENTS.md": workspaceAgents,
    };
    const fixture = await createManagedWorkspaceVerifierFixture({
      payloads,
      innerManifest: workspaceInnerManifest(payloads),
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/workspace|static|MCP/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a managed workspace payload hash changed inside its manifest", async () => {
    const innerManifest = workspaceInnerManifest();
    innerManifest.files[1] = { ...innerManifest.files[1]!, sha256: "0".repeat(64) };
    const fixture = await createManagedWorkspaceVerifierFixture({ innerManifest });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/workspace|hash|SHA-256/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a link or reparse point in the managed workspace after packing", async () => {
    const fixture = await createManagedWorkspaceVerifierFixture();
    try {
      const codexPath = join(fixture.resources, "codex-workspace", ".codex");
      const outside = join(fixture.root, "outside-codex");
      await mkdir(outside);
      await writeFile(join(outside, "config.toml"), workspaceConfig);
      await rm(codexPath, { recursive: true, force: true });
      await symlink(outside, codexPath, "junction");

      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/workspace|link|reparse|runtime resources/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a workspace manifest omitted from the outer runtime manifest", async () => {
    const fixture = await createManagedWorkspaceVerifierFixture({
      omitOuter: "codex-workspace/workspace-manifest.json",
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/outer|runtime|manifest|required|unexpected/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects an uppercase outer-manifest alias of a managed workspace payload", async () => {
    const fixture = await createManagedWorkspaceVerifierFixture({
      extraOuter: [resource("CODEX-WORKSPACE/AGENTS.md", Buffer.from(workspaceAgents))],
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/alias|canonical|case|duplicate/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("recognizes a case-insensitive workspace prefix but rejects non-exact path spelling", async () => {
    const fixture = await createManagedWorkspaceVerifierFixture({
      omitOuter: "codex-workspace/AGENTS.md",
      extraOuter: [resource("CODEX-WORKSPACE/AGENTS.md", Buffer.from(workspaceAgents))],
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/alias|canonical|exact spelling/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    "codex-workspace/AGENTS.md.",
    "codex-workspace/AGENTS.md ",
    "codex-workspace/AGENTS.md:stream",
  ])("rejects the noncanonical Windows outer-manifest path %s", async (path) => {
    const fixture = await createManagedWorkspaceVerifierFixture({
      extraOuter: [resource(path, Buffer.from(workspaceAgents))],
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/Windows|canonical|colon|trailing|path is invalid/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("reviews one exact managed workspace policy and one Electron extraResources entry", async () => {
    const manifest = await readManifest(sourceManifestPath);
    const desktopPackage = JSON.parse(
      await readFile(join(repositoryRoot, "apps", "desktop", "package.json"), "utf8"),
    ) as {
      build?: { extraResources?: Array<Record<string, unknown>> };
    };

    expect(manifest.managedWorkspace).toEqual({
      root: "codex-workspace",
      manifest: "codex-workspace/workspace-manifest.json",
      payloads: [".codex/config.toml", "AGENTS.md"],
      mcpUrl: "http://127.0.0.1:32123/mcp",
    });
    expect(
      manifest.allowlist.requiredFiles
        .filter((path) => path.toLowerCase().startsWith("codex-workspace/"))
        .sort(),
    ).toEqual([...workspaceLoosePaths].sort());
    expect(
      desktopPackage.build?.extraResources?.filter((entry) => entry.to === "codex-workspace"),
    ).toEqual([
      {
        from: "../../build/electron-bundle/codex-workspace",
        to: "codex-workspace",
        filter: ["**/*"],
      },
    ]);
  });

  it("prepares exactly the three managed workspace loose resources", async () => {
    expect(await filesUnder(workspaceBundleRoot)).toEqual([
      ".codex/config.toml",
      "AGENTS.md",
      "workspace-manifest.json",
    ]);
    const innerManifest = JSON.parse(
      await readFile(join(workspaceBundleRoot, "workspace-manifest.json"), "utf8"),
    ) as ReturnType<typeof workspaceInnerManifest>;
    expect(innerManifest).toEqual(workspaceInnerManifest());
    const outerManifest = await readManifest(bundleManifestPath);
    const outerPaths = new Set(outerManifest.resources?.map((entry) => entry.path));
    expect(workspaceLoosePaths.every((path) => outerPaths.has(path))).toBe(true);
  });

  it("computes SHA-256 without depending on the optional Get-FileHash cmdlet", async () => {
    const script = await readFile(prepareScriptPath, "utf8");

    expect(script).not.toMatch(/\bGet-FileHash\b/u);
    expect(script).toMatch(/System\.Security\.Cryptography\.SHA256/u);
  });

  it("binds after-pack verification to required helpers even if the generated list omits one", async () => {
    const root = await mkdtemp(join(tmpdir(), "whitelily-after-pack-"));
    try {
      const resources = join(root, "resources");
      await mkdir(resources);
      const sourceManifest = {
        schemaVersion: 1,
        productVersion: "0.2.0-beta.1",
        desktopAsar: desktopAsarPolicy,
        allowlist: {
          requiredFiles: [
            {
              path: "codex/native/vendor/x86_64-pc-windows-msvc/bin/codex-code-mode-host.exe",
              bytes: 6,
              sha256: createHash("sha256").update("helper").digest("hex"),
            },
          ],
          executableFiles: [
            "codex/native/vendor/x86_64-pc-windows-msvc/bin/codex-code-mode-host.exe",
          ],
          scriptFiles: [],
          afterPackFiles: ["app.asar"],
        },
      };
      const sourcePath = join(root, "source-manifest.json");
      await writeFile(sourcePath, JSON.stringify(sourceManifest));
      const asarSource = join(root, "asar-source");
      await mkdir(asarSource);
      await writeTree(asarSource, {
        "package.json": JSON.stringify(desktopAsarPolicy.packageJson),
      });
      await asar.createPackage(asarSource, join(resources, "app.asar"));
      await writeFile(
        join(resources, "runtime-manifest.json"),
        JSON.stringify({
          ...sourceManifest,
          policySha256: await sha256(sourcePath),
          resources: [],
        }),
      );
      expect(verifier.verifyResourceDirectory).toBeTypeOf("function");
      await expect(verifier.verifyResourceDirectory?.(resources, sourcePath)).rejects.toThrow(
        /required|missing/iu,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a resource executable that is absent from the reviewed allowlist", async () => {
    const root = await mkdtemp(join(tmpdir(), "whitelily-after-pack-"));
    try {
      const resources = join(root, "resources");
      await mkdir(resources);
      const sourceManifest = {
        schemaVersion: 1,
        productVersion: "0.2.0-beta.1",
        desktopAsar: desktopAsarPolicy,
        allowlist: {
          requiredFiles: [],
          executableFiles: [],
          scriptFiles: [],
          afterPackFiles: ["app.asar"],
        },
      };
      const sourcePath = join(root, "source-manifest.json");
      await writeFile(sourcePath, JSON.stringify(sourceManifest));
      const asarSource = join(root, "asar-source");
      await mkdir(asarSource);
      await writeTree(asarSource, {
        "package.json": JSON.stringify(desktopAsarPolicy.packageJson),
      });
      await asar.createPackage(asarSource, join(resources, "app.asar"));
      await writeFile(join(resources, "rogue.exe"), "rogue");
      await writeFile(
        join(resources, "runtime-manifest.json"),
        JSON.stringify({
          ...sourceManifest,
          policySha256: await sha256(sourcePath),
          resources: [],
        }),
      );
      expect(verifier.verifyResourceDirectory).toBeTypeOf("function");
      await expect(verifier.verifyResourceDirectory?.(resources, sourcePath)).rejects.toThrow(
        /allowlist|unexpected/iu,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("accepts the exact reviewed desktop files from app.asar", async () => {
    const fixture = await createVerifierFixture({
      expectedDesktop: {
        "desktop/main/main.js": "main",
        "desktop/preload/preload.cjs": "preload",
        "desktop/renderer/index.html": "<main>WhiteLily</main>",
      },
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).resolves.toBeUndefined();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects modified desktop bytes read from app.asar", async () => {
    const fixture = await createVerifierFixture({
      expectedDesktop: { "desktop/main/main.js": "trusted" },
      packagedDesktop: { "desktop/main/main.js": "altered" },
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/hash|size/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a missing desktop entry in app.asar", async () => {
    const fixture = await createVerifierFixture({
      expectedDesktop: {
        "desktop/main/main.js": "main",
        "desktop/preload/preload.cjs": "preload",
      },
      packagedDesktop: { "desktop/main/main.js": "main" },
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/asar|entry|missing/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects an undeclared desktop entry in app.asar", async () => {
    const fixture = await createVerifierFixture({
      expectedDesktop: { "desktop/main/main.js": "main" },
      packagedDesktop: {
        "desktop/main/main.js": "main",
        "desktop/main/rogue.js": "rogue",
      },
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/asar|entry|unexpected/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects an app.asar package identity that differs from reviewed product metadata", async () => {
    const fixture = await createVerifierFixture({
      packageJson: {
        ...desktopAsarPolicy.packageJson,
        main: "rogue.js",
      },
    });
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/asar|package|main|identity/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("materializes only reviewed prepared node_modules before strict final verification", async () => {
    const fixture = await createMaterializationFixture();
    try {
      expect(verifier.materializePreparedNodeModulesAndVerify).toBeTypeOf("function");
      await verifier.materializePreparedNodeModulesAndVerify?.(
        { appOutDir: fixture.appOutDir },
        fixture.preparedBundleRoot,
        fixture.sourcePath,
      );

      expect(await filesUnder(fixture.targetNodeModules)).toEqual(["example/index.js"]);
      expect(await readFile(join(fixture.targetNodeModules, "example", "index.js"), "utf8")).toBe(
        "reviewed dependency",
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("retries a transient rename failure and publishes the reviewed dependency tree", async () => {
    const fixture = await createMaterializationFixture();
    let renameAttempts = 0;
    try {
      await verifier.materializePreparedNodeModulesAndVerify?.(
        { appOutDir: fixture.appOutDir },
        fixture.preparedBundleRoot,
        fixture.sourcePath,
        {
          rename: async (source, destination) => {
            renameAttempts += 1;
            if (renameAttempts < 3) {
              throw Object.assign(new Error("transient rename lock"), { code: "EPERM" });
            }
            await rename(source, destination);
          },
          delay: async () => undefined,
        },
      );

      expect(renameAttempts).toBe(3);
      expect(await filesUnder(fixture.targetNodeModules)).toEqual(["example/index.js"]);
      expect(await readFile(join(fixture.targetNodeModules, "example", "index.js"), "utf8")).toBe(
        "reviewed dependency",
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("preserves the original transient failure after bounded retry exhaustion and removes staging", async () => {
    const fixture = await createMaterializationFixture();
    const transientFailures = [
      Object.assign(new Error("first transient rename lock"), { code: "EPERM" }),
      Object.assign(new Error("second transient rename lock"), { code: "EBUSY" }),
      Object.assign(new Error("final transient rename lock"), { code: "EACCES" }),
    ];
    let renameAttempts = 0;
    try {
      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
          {
            rename: async () => {
              renameAttempts += 1;
              throw transientFailures[renameAttempts - 1];
            },
            delay: async () => undefined,
          },
        ),
      ).rejects.toBe(transientFailures[0]);

      expect(renameAttempts).toBe(3);
      await expect(stat(fixture.targetNodeModules)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readdir(join(fixture.appOutDir, "resources", "core"))).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("fails closed and preserves a replaced staging path during retry", async () => {
    const fixture = await createMaterializationFixture();
    const stagingParent = join(fixture.appOutDir, "resources", "core");
    let renameAttempts = 0;
    let replacementStagingPath = "";
    try {
      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
          {
            rename: async () => {
              renameAttempts += 1;
              throw Object.assign(new Error("transient rename lock"), { code: "EPERM" });
            },
            delay: async () => {
              if (replacementStagingPath !== "") return;
              const stagingName = (await readdir(stagingParent)).find((entry) =>
                entry.startsWith(".whitelily-node_modules-staging-"),
              );
              expect(stagingName).toBeTypeOf("string");
              replacementStagingPath = join(stagingParent, stagingName as string);
              await rename(replacementStagingPath, join(stagingParent, "moved-owned-staging"));
              await mkdir(replacementStagingPath);
              await writeFile(join(replacementStagingPath, "replacement.js"), "replacement");
            },
          },
        ),
      ).rejects.toThrow(/staging|identity|ordinary/iu);

      expect(renameAttempts).toBe(1);
      await expect(stat(fixture.targetNodeModules)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(join(replacementStagingPath, "replacement.js"), "utf8")).toBe(
        "replacement",
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("aborts retry when a target races into place without replacing it", async () => {
    const fixture = await createMaterializationFixture();
    let renameAttempts = 0;
    try {
      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
          {
            rename: async (_source, destination) => {
              renameAttempts += 1;
              await mkdir(destination);
              await writeFile(join(destination, "raced.js"), "raced target");
              throw Object.assign(new Error("transient rename lock"), { code: "EACCES" });
            },
            delay: async () => undefined,
          },
        ),
      ).rejects.toThrow(/target|absent|race/iu);

      expect(renameAttempts).toBe(1);
      expect(await readFile(join(fixture.targetNodeModules, "raced.js"), "utf8")).toBe(
        "raced target",
      );
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("does not retry a non-transient rename failure", async () => {
    const fixture = await createMaterializationFixture();
    const originalFailure = Object.assign(new Error("non-transient rename failure"), {
      code: "EIO",
    });
    let renameAttempts = 0;
    try {
      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
          {
            rename: async () => {
              renameAttempts += 1;
              throw originalFailure;
            },
            delay: async () => undefined,
          },
        ),
      ).rejects.toBe(originalFailure);

      expect(renameAttempts).toBe(1);
      await expect(stat(fixture.targetNodeModules)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("refuses to hide an unexpected existing target dependency", async () => {
    const fixture = await createMaterializationFixture();
    try {
      await writeTree(fixture.targetNodeModules, { "rogue.js": "rogue" });

      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
        ),
      ).rejects.toThrow(/target|non-empty|unexpected/iu);
      expect(await readFile(join(fixture.targetNodeModules, "rogue.js"), "utf8")).toBe("rogue");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects an undeclared file in prepared node_modules", async () => {
    const fixture = await createMaterializationFixture({
      preparedDependencies: {
        "core/node_modules/example/index.js": "reviewed dependency",
        "core/node_modules/example/rogue.js": "rogue",
      },
    });
    try {
      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
        ),
      ).rejects.toThrow(/prepared|unexpected|allowlist/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a junction in prepared node_modules", async () => {
    const fixture = await createMaterializationFixture();
    try {
      const outside = join(fixture.root, "outside-source");
      await mkdir(outside);
      await symlink(outside, join(fixture.preparedNodeModules, "linked"), "junction");

      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
        ),
      ).rejects.toThrow(/link|junction|reparse/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a junction at the target node_modules path", async () => {
    const fixture = await createMaterializationFixture();
    try {
      const outside = join(fixture.root, "outside-target");
      await mkdir(join(fixture.appOutDir, "resources", "core"), { recursive: true });
      await mkdir(outside);
      await symlink(outside, fixture.targetNodeModules, "junction");

      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
        ),
      ).rejects.toThrow(/target|link|junction|reparse/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a prepared manifest dependency path that escapes node_modules", async () => {
    const fixture = await createMaterializationFixture({
      declaredDependencies: {
        "core/node_modules/../escape.js": "escape",
      },
    });
    try {
      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
        ),
      ).rejects.toThrow(/escape|invalid|path/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a prepared dependency Windows alias before materializing target files", async () => {
    const dependencyBytes = Buffer.from("reviewed dependency");
    const fixture = await createMaterializationFixture({
      declaredDependencies: {
        "core/node_modules/example/index.js": dependencyBytes,
        "CORE/NODE_MODULES/EXAMPLE/INDEX.JS": dependencyBytes,
      },
      preparedDependencies: {
        "core/node_modules/example/index.js": dependencyBytes,
      },
    });
    try {
      await expect(
        verifier.materializePreparedNodeModulesAndVerify?.(
          { appOutDir: fixture.appOutDir },
          fixture.preparedBundleRoot,
          fixture.sourcePath,
        ),
      ).rejects.toThrow(/alias|case|duplicate|canonical/iu);
      await expect(stat(fixture.targetNodeModules)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("pins the release, Electron, builder, and Windows x64 Codex package versions", async () => {
    const manifest = await readManifest(sourceManifestPath);

    expect(manifest).toMatchObject({
      schemaVersion: 1,
      productVersion: "0.2.0-beta.3",
      target: { platform: "win32", arch: "x64" },
      versions: {
        electron: "43.8.1",
        electronBuilder: "26.15.3",
        codex: "0.145.0",
        codexNative: "0.145.0-win32-x64",
      },
      paths: {
        childEntry: "core/childMain.js",
        codexPackage: "codex/package",
        codexNativePackage: "codex/native",
        codexExecutable: "codex/native/vendor/x86_64-pc-windows-msvc/bin/codex.exe",
        licenses: "licenses",
        minecraftComponents: "minecraft-components",
      },
    });
    expect(manifest.allowlist.executableFiles).toEqual([
      "codex/native/vendor/x86_64-pc-windows-msvc/bin/codex.exe",
      "codex/native/vendor/x86_64-pc-windows-msvc/bin/codex-code-mode-host.exe",
      "codex/native/vendor/x86_64-pc-windows-msvc/codex-path/rg.exe",
      "codex/native/vendor/x86_64-pc-windows-msvc/codex-resources/codex-command-runner.exe",
      "codex/native/vendor/x86_64-pc-windows-msvc/codex-resources/codex-windows-sandbox-setup.exe",
    ]);
    expect(
      manifest.allowlist.exactFiles.every(
        (entry) =>
          Number.isSafeInteger(entry.bytes) &&
          entry.bytes > 0 &&
          /^[a-f0-9]{64}$/u.test(entry.sha256),
      ),
    ).toBe(true);
    expect(
      manifest.allowlist.exactFiles.filter((entry) =>
        (entry.target ?? "").startsWith("minecraft-components/"),
      ),
    ).toEqual(minecraftComponentFiles);
    expect(
      manifest.allowlist.requiredFiles.filter((path) => path.startsWith("minecraft-components/")),
    ).toEqual(minecraftComponentFiles.map(({ target }) => target));
    expect(
      manifest.allowlist.executableFiles.filter((path) => path.startsWith("minecraft-components/")),
    ).toEqual([]);
  });

  it("prepares exactly the reviewed seven-file Minecraft component pack", async () => {
    const manifest = await readManifest(bundleManifestPath);
    expect(await filesUnder(join(bundleRoot, manifest.paths.minecraftComponents))).toEqual(
      minecraftComponentFiles
        .map(({ target }) => target.slice("minecraft-components/".length))
        .sort(),
    );
    const resources = new Map(manifest.resources?.map((entry) => [entry.path, entry]));
    for (const expected of minecraftComponentFiles) {
      expect(resources.get(expected.target)).toEqual({
        path: expected.target,
        bytes: expected.bytes,
        sha256: expected.sha256,
      });
    }
  });

  it("rejects a coordinated packaged component payload and runtime-resource descriptor rewrite", async () => {
    const fixture = await createComponentResourceVerifierFixture();
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).resolves.toBeUndefined();
      const replacement = Buffer.from("coordinated packaged replacement", "utf8");
      await writeFile(join(fixture.resources, ...fixture.componentTarget.split("/")), replacement);
      const runtimePath = join(fixture.resources, "runtime-manifest.json");
      const runtime = JSON.parse(await readFile(runtimePath, "utf8")) as {
        resources: Array<{ path: string; bytes: number; sha256: string }>;
      };
      const descriptor = runtime.resources.find(({ path }) => path === fixture.componentTarget)!;
      descriptor.bytes = replacement.length;
      descriptor.sha256 = createHash("sha256").update(replacement).digest("hex");
      await writeFile(runtimePath, JSON.stringify(runtime));
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/component|reviewed|policy|hash/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a hard-linked packaged component without deleting its foreign peer", async () => {
    const fixture = await createComponentResourceVerifierFixture();
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).resolves.toBeUndefined();
      const component = join(fixture.resources, ...fixture.componentTarget.split("/"));
      const foreignPeer = join(fixture.root, "foreign-component-peer.jar");
      await link(component, foreignPeer);
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/component|link|identity|resource/iu);
      await expect(readFile(foreignPeer)).resolves.toEqual(await readFile(component));
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects a reviewed source component pin that differs from the independent policy", async () => {
    const fixture = await createComponentResourceVerifierFixture();
    try {
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).resolves.toBeUndefined();
      const source = JSON.parse(await readFile(fixture.sourcePath, "utf8")) as {
        allowlist: {
          exactFiles: Array<{ target: string | null; sha256: string }>;
        };
      };
      source.allowlist.exactFiles.find(({ target }) => target === fixture.componentTarget)!.sha256 =
        "0".repeat(64);
      await writeFile(fixture.sourcePath, JSON.stringify(source));
      const runtimePath = join(fixture.resources, "runtime-manifest.json");
      const runtime = JSON.parse(await readFile(runtimePath, "utf8")) as Record<string, unknown>;
      const resources = runtime.resources;
      delete runtime.resources;
      delete runtime.policySha256;
      Object.assign(runtime, source, {
        policySha256: await sha256(fixture.sourcePath),
        resources,
      });
      await writeFile(runtimePath, JSON.stringify(runtime));
      await expect(
        verifier.verifyResourceDirectory?.(fixture.resources, fixture.sourcePath),
      ).rejects.toThrow(/component|reviewed|policy|hash/iu);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("records a matching SHA-256 and byte length for every prepared resource", async () => {
    const manifest = await readManifest(bundleManifestPath);
    const resourcePaths = manifest.resources?.map((entry) => entry.path) ?? [];
    const actualFiles = (await filesUnder(bundleRoot)).filter(
      (path) => path !== "runtime-manifest.json",
    );

    expect(new Set(resourcePaths).size).toBe(resourcePaths.length);
    expect([...resourcePaths].sort()).toEqual(actualFiles);
    for (const resource of manifest.resources ?? []) {
      const absolutePath = resolve(bundleRoot, ...resource.path.split("/"));
      expect(relative(bundleRoot, absolutePath).startsWith("..")).toBe(false);
      expect(resource.sha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(resource.bytes).toBe((await stat(absolutePath)).size);
      expect(resource.sha256).toBe(await sha256(absolutePath));
    }
  }, 60_000);

  it("contains the native Codex executable, app resources, child runtime, and notices", async () => {
    const manifest = await readManifest(bundleManifestPath);
    const required = [
      manifest.paths.childEntry,
      `${manifest.paths.codexPackage}/package.json`,
      `${manifest.paths.codexNativePackage}/package.json`,
      manifest.paths.codexExecutable,
      "desktop/main/main.js",
      "desktop/preload/preload.cjs",
      "desktop/renderer/index.html",
      `${manifest.paths.licenses}/WhiteLily-LICENSE.txt`,
      `${manifest.paths.licenses}/WhiteLily-NOTICE.txt`,
      `${manifest.paths.licenses}/OpenAI-Codex-NOTICE.txt`,
    ];

    const paths = new Set(manifest.resources?.map((entry) => entry.path));
    expect(required.every((path) => paths.has(path))).toBe(true);
  });

  it("starts the prepared child with pinned Electron, becomes ready, and exits on stdin EOF", async () => {
    const manifest = await readManifest(bundleManifestPath);
    const appVersion = await readVerifiedProductVersion();
    const childEntry = resolve(bundleRoot, ...manifest.paths.childEntry.split("/"));
    const workspaceManifestPath = resolve(
      bundleRoot,
      ...(manifest.managedWorkspace?.manifest.split("/") ?? []),
    );
    const workspaceManifest = JSON.parse(await readFile(workspaceManifestPath, "utf8")) as {
      contentVersion: string;
    };
    const electronExecutable = require("electron") as string;
    const root = await mkdtemp(join(tmpdir(), "whitelily-electron-child-"));
    const configPath = join(root, "config.toml");
    await writeFile(configPath, validConfig, "utf8");

    try {
      const result = await new Promise<{
        code: number | null;
        stderr: string;
        ready: boolean;
      }>((resolveResult, reject) => {
        const child = spawn(electronExecutable, [childEntry, configPath, "0"], {
          cwd: root,
          env: {
            ELECTRON_RUN_AS_NODE: "1",
            NODE_NO_WARNINGS: "1",
            PATH: "",
            Path: "",
            SYSTEMROOT: process.env.SYSTEMROOT,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
            WHITELILY_DATA_ROOT: root,
            WHITELILY_CODEX_RESOURCE_ROOT: bundleRoot,
            WHITELILY_CODEX_MANIFEST: bundleManifestPath,
            WHITELILY_CODEX_LAYOUT: "packaged",
            WHITELILY_WORKSPACE_VERSION: workspaceManifest.contentVersion,
            WHITELILY_APP_VERSION: appVersion,
          },
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
        let stderr = "";
        let stdout = "";
        let ready = false;
        const timeout = setTimeout(() => {
          child.kill();
          reject(new Error(`prepared Electron child did not become ready: ${stderr}`));
        }, 15_000);
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
          const lines = stdout.split("\n");
          stdout = lines.pop() ?? "";
          for (const line of lines) {
            const message = JSON.parse(line) as { id?: string; ok?: boolean };
            if (message.id === "bundle_probe" && message.ok === true) {
              ready = true;
              child.stdin.end();
            }
          }
        });
        child.once("error", reject);
        child.once("close", (code) => {
          clearTimeout(timeout);
          resolveResult({ code, stderr, ready });
        });
        child.stdin.write(
          `${JSON.stringify({
            version: 1,
            id: "bundle_probe",
            command: { kind: "get_status" },
          })}\n`,
        );
      });

      expect(result).toEqual({ code: 0, stderr: "", ready: true });
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 30_000);
});
