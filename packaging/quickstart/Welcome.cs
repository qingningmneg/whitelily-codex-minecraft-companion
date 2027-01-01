using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace WhiteLily.Quickstart
{
    internal sealed class Welcome : Form
    {
        readonly Color ink = Color.FromArgb(39, 39, 67);
        readonly Color accent = Color.FromArgb(93, 70, 171);
        readonly Color muted = Color.FromArgb(90, 91, 116);
        readonly RadioButton fresh = new RadioButton { Text = "新建独立整合包", Checked = true };
        readonly RadioButton existing = new RadioButton { Text = "安装到已有游戏" };
        readonly Button install = new Button();
        readonly Button browse = new Button { Text = "选择目录…" };
        readonly Button prism = new Button { Text = "用 Prism 导入…", Visible = false };
        readonly Button folder = new Button { Text = "查看文件", Visible = false };
        readonly ComboBox games = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList };
        readonly ProgressBar progress = new ProgressBar { Visible = false, Style = ProgressBarStyle.Marquee };
        readonly Panel options = new Panel();
        readonly Label status, detail, location;
        bool busy;
        string lastFile;

        T Place<T>(Control parent, T child, int x, int y, int w, int h) where T : Control
        {
            child.SetBounds(x, y, w, h);
            parent.Controls.Add(child);
            return child;
        }
        Label Copy(Control parent, string value, int y, int height)
        {
            return Place(parent, new Label { Text = value, ForeColor = muted, AutoEllipsis = true }, 30, y, 602, height);
        }

        internal Welcome()
        {
            Text = "白百合  ·  WhiteLily  " + Payload.Version;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            AutoScaleDimensions = new SizeF(96, 96);
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Microsoft YaHei UI", 10);
            ForeColor = ink;
            BackColor = Color.White;
            ClientSize = new Size(662, 488);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            var title = Copy(this, "安装白百合", 21, 43);
            title.Font = new Font(Font.FontFamily, 19, FontStyle.Bold);
            title.ForeColor = ink;
            Copy(this, "桌面助手  +  Minecraft Java 1.21.5  ·  Fabric  ·  仅为当前 Windows 用户安装", 70, 25);

            Place(this, options, 0, 102, 662, 206);
            options.BackColor = Color.FromArgb(246, 245, 253);
            Place(options, fresh, 30, 11, 255, 36);
            Place(options, existing, 320, 11, 275, 36);
            detail = Copy(options, "", 54, 54);
            location = Copy(options, "", 115, 78);
            Place(options, games, 30, 108, 478, 34);
            games.DropDownWidth = 600;
            Place(options, browse, 518, 106, 114, 34);
            var disclaimer = Copy(this, "不包含游戏本体、启动器、玩家账号或模型密钥。首次使用请在白百合中设置主人和模型。", 321, 47);
            disclaimer.Font = new Font(Font.FontFamily, 9);
            status = Copy(this, "", 365, 53);
            status.AccessibleName = "安装状态";
            status.ForeColor = ink;
            Place(this, progress, 30, 416, 602, 3);
            Place(this, folder, 30, 429, 139, 39);
            Place(this, prism, 180, 429, 164, 39);
            prism.Click += (s,e) => {
                using (var dialog = new OpenFileDialog {
                    Title = "选择你信任的 Prism Launcher 程序以打开导入向导",
                    Filter = "Prism Launcher|prismlauncher.exe",
                    FileName = "prismlauncher.exe",
                    DereferenceLinks = false,
                    InitialDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "PrismLauncher")
                })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK) return;
                    try {
                        Bootstrap.OpenImport(dialog.FileName);
                        status.Text = "已发出导入请求。请在 Prism Launcher 中确认实例名称和模组来源，等待下载结束。";
                    } catch (Exception error) { status.Text = error.Message; }
                }
            };
            Place(this, install, 389, 429, 243, 39);
            install.BackColor = accent;
            install.ForeColor = Color.White;
            install.FlatStyle = FlatStyle.Flat;
            install.FlatAppearance.BorderSize = 0;
            AcceptButton = install;
            FormClosing += (s,e) => { if (busy) e.Cancel = true; };
            games.SelectedIndexChanged += (s,e) => RefreshSelection();
            fresh.CheckedChanged += (s,e) => RefreshSelection();
            browse.Click += (s,e) => {
                using (var dialog = new FolderBrowserDialog { Description = "选择 .minecraft 或 versions 下的游戏实例目录", ShowNewFolderButton = false })
                    if (dialog.ShowDialog(this) == DialogResult.OK) Scan(dialog.SelectedPath);
            };
            install.Click += async (s,e) => await RunInstall();
            folder.Click += (s,e) => {
                try {
                    Process.Start(new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"),
                        "/select,\"" + lastFile + "\"") { UseShellExecute = false });
                } catch (Exception error) { status.Text = error.Message + "  " + lastFile; }
            };
            Shown += (s,e) => Scan(null);
            RefreshSelection();
        }

        void Scan(string directory)
        {
            games.Items.Clear();
            try
            {
                var roots = directory == null ? Bootstrap.GameRoots() : new[] { directory };
                foreach (var root in roots.Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    if (!Directory.Exists(root)) continue;
                    foreach (var game in InstanceStore.Scan(root)) games.Items.Add(game);
                }
                var choices = games.Items.Cast<GameInstance>().Where(g => g.CanInstall).ToList();
                if (choices.Count == 1) games.SelectedItem = choices[0];
                else if (games.Items.Count == 1) games.SelectedIndex = 0;
                RefreshSelection();
            }
            catch (Exception error) { RefreshSelection(); if (!fresh.Checked) status.Text = error.Message; }
        }

        void RefreshSelection()
        {
            bool useGame = !fresh.Checked;
            var selected = games.SelectedItem as GameInstance;
            status.ForeColor = ink;
            games.Visible = browse.Visible = useGame;
            location.Top = useGame ? browse.Bottom + 8 : detail.Bottom;
            location.Height = options.Height - location.Top - 3;
            folder.Visible = false;
            install.Enabled = !busy && (!useGame || (selected != null && selected.CanInstall));
            install.BackColor = install.Enabled ? accent : Color.FromArgb(226, 225, 234);
            install.Text = useGame ? "安装桌面版并补齐组件" : "安装桌面版并导出整合包";
            if (!useGame)
            {
                detail.Text = "在新电脑上开始，或保留原来的存档和模组。导入 .mrpack 后会创建一个新实例。";
                location.Text = "建议使用 Prism Launcher 和 Java 21。启动器需联网下载游戏和 Fabric Loader。\nPCL 2.99.2.0 已停止提供游戏下载，请用其他支持 Modrinth 的启动器。";
                status.Text = "将导出到 " + Bootstrap.Packs;
                return;
            }
            detail.Text = "请选择独立的 Fabric 实例。将检查 Bridge、Avatar 和 Fabric API，只补齐缺失文件。便携版 PCL2 可手动选择 .minecraft。";
            location.Text = selected == null ? "请选择要安装的实例。" : selected.ModsPath ?? selected.DirectoryPath;
            status.Text = selected == null ? (games.Items.Count == 0 ? "未找到游戏，可手动选择目录或改用独立整合包。" :
                "发现多个目录，请在列表中选择目标。") : selected.CanInstall ? "请先关闭游戏、Java 进程和启动器。不会覆盖已有模组。" : selected.Reason;
        }

        async Task RunInstall()
        {
            if (busy || !install.Enabled) return;
            if (lastFile != null) { Close(); return; }
            GameInstance game = fresh.Checked ? null : (GameInstance)games.SelectedItem;
            busy = true;
            install.BackColor = Color.FromArgb(226, 225, 234);
            install.Enabled = options.Enabled = folder.Visible = false;
            progress.Visible = true;
            status.ForeColor = ink;
            try
            {
                status.Text = await Task.Run(() => Bootstrap.Install(game, message =>
                    Invoke(new Action(() => status.Text = message))));
                lastFile = game == null ? Bootstrap.Pack : game.ModsPath;
                folder.Visible = true;
                prism.Visible = game == null;
                if (game == null) folder.PerformClick();
                install.Text = "完成";
            }
            catch (Exception error)
            {
                status.ForeColor = Color.FromArgb(162, 48, 66);
                status.Text = error.Message;
                options.Enabled = true;
            }
            finally
            {
                progress.Visible = busy = false;
                install.Enabled = true;
                install.BackColor = accent;
            }
        }
    }
}
