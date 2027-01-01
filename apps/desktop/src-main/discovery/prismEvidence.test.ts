// @vitest-environment node

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { zipSync } from "fflate";
import { expect, it } from "vitest";
import { prismEvidenceScript } from "./fixedWindowsProbe.js";

it("bounds escaped Windows command length and only accepts positive DWORD process IDs", () => {
  for (const pid of [
    0,
    -1,
    1.1,
    Number.NaN,
    Infinity,
    0x100000000,
    "1; exit" as unknown as number,
  ]) {
    expect(() => prismEvidenceScript(pid)).toThrow();
  }
  const script = prismEvidenceScript(0xffffffff);
  expect(script.replace(/(\\*)"/gu, '$1$1\\"').length).toBeLessThan(32255);
  expect(script).not.toMatch(/Get-NetTCPConnection|MSFT_NetTCPConnection/);
});

it.runIf(process.platform === "win32")(
  "checks synthetic Prism snapshots and binds loader evidence to the pack",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "wl prism "));
    try {
      const version = "1.21.5";
      const loaderVersion = "0.16.14";
      const launcher = join(root, "NewLaunch.jar");
      const gameFolder = join(root, "libraries", "com", "mojang", "minecraft", version);
      const loaderFolder = join(
        root,
        "libraries",
        "net",
        "fabricmc",
        "fabric-loader",
        loaderVersion,
      );
      const game = join(gameFolder, "minecraft-1.21.5-client.jar");
      const loader = join(loaderFolder, "fabric-loader-0.16.14.jar");
      await mkdir(gameFolder, { recursive: true });
      await mkdir(loaderFolder, { recursive: true });
      await writeFile(launcher, "fixture");
      await writeFile(loader, "fixture");
      await writeFile(
        game,
        zipSync({
          "version.json": Buffer.from(
            JSON.stringify({ id: version, name: version, stable: true, protocol_version: 770 }),
          ),
        }),
      );
      const mc = { uid: "net.minecraft", version };
      const fabric = { uid: "net.fabricmc.fabric-loader", version: loaderVersion };
      const scenario = async (name: string, components: unknown[], extra = ";" + loader) => {
        const instance = join(root, name);
        const natives = join(instance, "natives");
        await mkdir(natives, { recursive: true });
        await writeFile(
          join(instance, "mmc-pack.json"),
          JSON.stringify({ formatVersion: 1, components }),
        );
        return {
          natives,
          commandLine:
            'javaw.exe -Xmx2048m "-Djava.library.path=' +
            natives +
            '" -cp "' +
            launcher +
            ";" +
            game +
            extra +
            '" org.prismlauncher.EntryPoint',
        };
      };
      const ok = await scenario("白百合 测试", [mc, fabric]);
      const vanilla = await scenario("vanilla", [mc], "");
      const linked = await scenario("linked", [mc, fabric]);
      await rm(linked.natives, { recursive: true });
      await symlink(ok.natives, linked.natives, "junction");
      const regularFile = await scenario("regular", [mc, fabric]);
      await rm(regularFile.natives, { recursive: true });
      await writeFile(regularFile.natives, "not a directory");
      const nonstandard = join(root, "fabric-loader-0.16.14.jar");
      await writeFile(nonstandard, "fixture");
      const cases = [
        ok.commandLine,
        vanilla.commandLine,
        linked.commandLine,
        regularFile.commandLine,
        ok.commandLine.replace(loader, nonstandard),
        (await scenario("disabled", [mc, { ...fabric, disabled: true }])).commandLine,
        (await scenario("twice", [mc, fabric, fabric])).commandLine,
        (await scenario("conflict", [mc, { ...fabric, version: "0.17.0" }])).commandLine,
        (await scenario("cached", [mc, { ...fabric, cachedVersion: "0.16.13" }])).commandLine,
        (await scenario("absent", [mc])).commandLine,
        ok.commandLine.replace(loader, loader + ";" + loader),
        ok.commandLine.replace("-Xmx2048m", "-Dfabric.addMods=bad"),
        ok.commandLine.replace("-Xmx2048m", "-Djava.library.path=extra"),
        ok.commandLine.replace("-Xmx2048m", "--gameDir invalid"),
        ok.commandLine.replace(ok.natives, "relative\\natives"),
        ok.commandLine.replace("-Xmx2048m", "-Xbootclasspath/a:extra"),
      ];
      const script = prismEvidenceScript(123);
      const preamble = String.raw`
function Get-CimInstance($ClassName,$Filter) {
  if ($ClassName -ne 'Win32_Process' -or $Filter -ne 'ProcessId = 123') { throw 'filter' }
  [pscustomobject]@{ProcessId=123;ExecutablePath='C:\Java\javaw.exe';CommandLine=$fixture}
}
function Get-Process($Id) {
  if ($Id -ne 123) { throw 'id' }
  [pscustomobject]@{StartTime=[DateTimeOffset]::FromUnixTimeMilliseconds(123456789).UtcDateTime}
}
`;
      const args = [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        preamble +
          "\n[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)\n$fixture = [Console]::In.ReadLine()\n" +
          script,
      ];
      const run = async (line: string) => {
        const result = promisify(execFile)("powershell.exe", args, {
          encoding: "utf8",
          windowsHide: true,
          timeout: 12000,
        });
        result.child.stdin!.end(line + "\n", "utf8");
        return JSON.parse((await result).stdout);
      };
      const expected = {
        pid: 123,
        processStartedAt: 123456789,
        executablePath: "C:\\Java\\javaw.exe",
        version,
      };
      expect(await run(cases[0]!)).toEqual({
        ...expected,
        ...ok,
        loaderPath: loader,
        loaderVersion,
      });
      expect(await run(cases[1]!)).toEqual({
        ...expected,
        ...vanilla,
        loaderPath: null,
        loaderVersion: null,
      });
      for (const line of cases.slice(2)) await expect(run(line)).rejects.toMatchObject({ code: 3 });
      await rm(ok.natives, { recursive: true });
      expect(await run(ok.commandLine)).toMatchObject({ ...ok, loaderPath: loader, loaderVersion });
      await expect(run(linked.commandLine)).rejects.toMatchObject({ code: 3 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  45000,
);
