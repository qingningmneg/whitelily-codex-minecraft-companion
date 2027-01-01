using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Windows.Forms;

[assembly: AssemblyTitle("WhiteLily Quick Start")]
[assembly: AssemblyProduct("WhiteLily")]
[assembly: AssemblyInformationalVersion(WhiteLily.Quickstart.Payload.Version)]

namespace WhiteLily.Quickstart
{
    // The only executable payload is the exact, inspected, per-user NSIS build.
    // Game files always come from the installed app's separately pinned manifest.
    internal static class Bootstrap
    {
        static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        static readonly string DesktopRoot = Path.Combine(Home, "Programs", "WhiteLily");
        internal static readonly string Packs = Path.Combine(Home, "WhiteLilyPacks");
        internal static readonly string Pack = Path.Combine(Packs, Payload.PackName);
        internal static readonly string Standard = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), ".minecraft");
        internal static readonly string Nearby = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".minecraft");

        internal static IEnumerable<string> GameRoots()
        {
            var roots = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { Standard, Nearby };
            foreach (var process in Process.GetProcessesByName("Plain Craft Launcher 2"))
            using (process)
            {
                try
                {
                    var path = process.MainModule.FileName;
                    if (String.Equals(Path.GetFileName(path), "Plain Craft Launcher 2.exe", StringComparison.OrdinalIgnoreCase))
                    {
                        var root = Path.Combine(Path.GetDirectoryName(path), ".minecraft");
                        if (root.Length > 3 && root[1] == ':' && new DriveInfo(root.Substring(0, 3)).DriveType == DriveType.Fixed)
                            roots.Add(root);
                    }
                }
                catch (System.ComponentModel.Win32Exception) {}
                catch (InvalidOperationException) {}
                catch (IOException) {}
            }
            return roots;
        }

        internal static void OpenImport(string path)
        {
            Check(Path.IsPathRooted(path) && String.Equals(Path.GetFileName(path), "prismlauncher.exe",
                  StringComparison.OrdinalIgnoreCase), "请选择你信任的 prismlauncher.exe。");
            Ordinary(Path.GetDirectoryName(path));
            Ordinary(Packs);
            Check(((File.GetAttributes(path) | File.GetAttributes(Pack)) & FileAttributes.ReparsePoint) == 0,
                  "请勿选择快捷方式或重定向文件。");
            using (var file = File.OpenRead(Pack))
            {
                Verify(file, Payload.PackHash);
                using (Process.Start(new ProcessStartInfo(path, "--import \"" + Pack + "\"") {
                    WorkingDirectory = Path.GetDirectoryName(path), UseShellExecute = false
                })) {}
            }
        }

        static void Check(bool ok, string error)
        {
            if (!ok) throw new InvalidOperationException(error);
        }

        static void Ordinary(string path)
        {
            var info = new DirectoryInfo(path);
            Check(info.FullName.Length > 3 && new DriveInfo(info.Root.FullName).DriveType == DriveType.Fixed,
                "需要本机磁盘上的普通用户目录。");
            for (; info != null; info = info.Parent)
                Check((info.Attributes & FileAttributes.ReparsePoint) == 0, "目录包含链接或重定向，请检查 " + info.FullName);
        }

        static Stream Resource(string name)
        {
            var stream = typeof(Bootstrap).Assembly.GetManifestResourceStream(name);
            Check(stream != null, "安装包缺少内嵌文件 " + name + "，请重新下载。");
            return stream;
        }

        static void Verify(Stream input, string expected)
        {
            using (var sha = SHA256.Create())
                Check(BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant() == expected,
                    "文件摘要与发布版不一致，已停止。请检查同名文件或重新下载安装包。");
        }

        static void Extract(string name, string expected, string target)
        {
            using (var input = Resource(name))
            using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
            {
                input.CopyTo(output);
                output.Flush(true);
                output.Position = 0;
                Verify(output, expected);
            }
        }

        static void Export()
        {
            Directory.CreateDirectory(Packs);
            Ordinary(Packs);
            if (!File.Exists(Pack))
            {
                string temp = Path.Combine(Packs, Guid.NewGuid().ToString("N") + ".part");
                try
                {
                    Extract("pack", Payload.PackHash, temp);
                    File.Move(temp, Pack);
                }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            }
            Check((File.GetAttributes(Pack) & FileAttributes.ReparsePoint) == 0, "整合包位置已有同名链接，未覆盖。");
            using (var stream = File.OpenRead(Pack)) Verify(stream, Payload.PackHash);
        }

        static void InstallDesktop(Action<string> update)
        {
            Ordinary(Home);
            var windows = Process.GetProcessesByName("WhiteLily");
            foreach (var item in windows) item.Dispose();
            Check(windows.Length == 0, "请先退出已打开的白百合，包括系统托盘中的程序，再点安装。");
            var dir = Directory.CreateDirectory(Path.Combine(Home, "WhiteLily-Setup-" + Guid.NewGuid().ToString("N")));
            Ordinary(dir.FullName);
            var installer = Path.Combine(dir.FullName, "setup.exe");
            try
            {
                update("正在解包并核对桌面安装程序…");
                Extract("desktop", Payload.SetupHash, installer);
                using (var locked = File.OpenRead(installer))
                {
                    Verify(locked, Payload.SetupHash);
                    update("正在为当前 Windows 用户安装白百合，请等待安装结束…");
                    using (var process = Process.Start(new ProcessStartInfo(installer, "/S") {
                        WorkingDirectory = dir.FullName, UseShellExecute = false
                    }))
                    {
                        process.WaitForExit();
                        Check(process.ExitCode == 0, "桌面安装程序退出，代码 " + process.ExitCode +
                              "。请检查磁盘空间、正在运行的旧版和用户目录权限。");
                    }
                }
                Ordinary(DesktopRoot);
                Check(File.Exists(Path.Combine(DesktopRoot, "WhiteLily.exe")), "安装程序已退出，但未找到当前用户的 WhiteLily.exe。");
            }
            finally
            {
                if (File.Exists(installer)) File.Delete(installer);
                dir.Delete(false);
            }
        }

        internal static string Install(GameInstance game, Action<string> update)
        {
            Check(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator),
                  "请直接双击，以普通用户身份安装。");
            InstallDesktop(update);
            try
            {
                if (game == null)
                {
                    update("正在核对并导出独立游戏整合包…");
                    Export();
                    return "桌面版已安装。用 Prism 打开导入向导，或在支持下载的启动器中导入 .mrpack。请确认创建新实例。";
                }
                update("正在复核游戏目录和已有模组，准备补齐组件…");
                return "桌面版已安装。" + InstanceStore.Install(game, Path.Combine(DesktopRoot, "resources", "minecraft-components"), true);
            }
            catch (Exception ex) { throw new InvalidOperationException("桌面版已安装。游戏部分未完成。" + ex.Message, ex); }
        }

        [STAThread]
        static int Main(string[] args)
        {
            if (args.Length == 0)
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var window = new Welcome()) Application.Run(window);
                return 0;
            }
            try
            {
                if (args.SequenceEqual(new[] { "/verify" }))
                {
                    using (var stream = Resource("desktop")) Verify(stream, Payload.SetupHash);
                    using (var stream = Resource("pack")) Verify(stream, Payload.PackHash);
                    return 0;
                }
                if (args.SequenceEqual(new[] { "/new", "/quiet" })) Install(null, delegate {});
                else if (args.Length == 3 && args[0] == "/existing" && args[1] == "/quiet")
                {
                    var list = InstanceStore.Scan(args[2]);
                    Check(list.Count == 1 && list[0].CanInstall &&
                        String.Equals(list[0].DirectoryPath, Path.GetFullPath(args[2]).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase),
                        "请选择一个可安装的明确实例。");
                    Install(list[0], delegate {});
                }
                else return 2;
                return 0;
            }
            catch (Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }
        }
    }
}
