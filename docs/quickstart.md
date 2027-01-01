# 在另一台 Windows 电脑上安装白百合

[下载 Windows beta.5](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/windows-0.2.0-beta.5)。推荐 Windows 11 x64。Windows 桌面程序包含运行环境，无需安装 Node.js、Git 或开发工具。使用普通用户运行。安装程序未签名，请只从项目的 [GitHub Releases](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases) 获取，并核对同名 `.sha256` 文件。

| 需要什么                             | 选择哪个文件                                            |
| ------------------------------------ | ------------------------------------------------------- |
| 补装已有游戏的组件，或新建独立整合包 | `WhiteLily-0.2.0-beta.5-windows-x64-quickstart.exe`     |
| 只装桌面版，或已有游戏组件           | `WhiteLily-0.2.0-beta.5-windows-x64-setup.exe`          |
| 只想在启动器中导入新实例             | `WhiteLily-0.2.0-beta.5-Minecraft-1.21.5-Fabric.mrpack` |

前两个 EXE 包含相同的桌面版，只需选一个。快速安装程序内含整合包。发行文件不包含游戏本体、启动器、Java、账号、世界存档、模型权重或用户的 API 密钥。请使用自己的正版 Minecraft Java 版账号。第三方模型可能收费。

> **从 beta.4 升级**　已导入整合包的用户只需升级桌面版，可以保留原实例。beta.4 的整合包已通过 Prism Launcher 12 原生导入测试。桌面端绑定世界需要从 Java 命令行读取 `--gameDir`，校验 Fabric 组件还需要识别 `KnotClient`。Prism 原生启动时可能缺少这些信息，导致导入后仍无法连接。
>
> **beta.5**　新增 Prism 实例只读识别。使用原版 Prism 12 的 Java 启动进程检查了游戏目录、Fabric Loader 和版本冲突，检查通过。尚未登录游戏或验证实际连接。组件由 Prism 管理，缺失或冲突时请在 Prism 中核对整合包。

## 新电脑或希望与原存档分开

1. 双击快速安装程序，选择「新建独立整合包」，点击「安装桌面版并导出整合包」。
2. 将自动选中的 `.mrpack` 导入支持 Modrinth 整合包下载的启动器。使用 [Prism Launcher](https://prismlauncher.org/download/windows/) 时，也可在快速安装程序中点击「用 Prism 导入…」，选择你安装的 `prismlauncher.exe`。请在启动器内确认新实例和模组来源。启动器需要联网下载 Minecraft、Fabric Loader 和依赖。使用 Java 21。
3. 进入新实例，确认已加载 WhiteLily Bridge、WhiteLily Avatar 和 Fabric API。导入包已包含这三个文件，避免重复安装。

导出的文件在 `%LOCALAPPDATA%\WhiteLilyPacks`。如果同名整合包内容不同，快速安装程序会停下，请先自行保管旧文件。PCL 2.99.2.0 会识别整合包，随后提示已停止提供 MC 下载，无法用它创建新实例。

## 已有游戏

快速安装只为能唯一确定游戏目录的 Minecraft Java 1.21.5 Fabric 实例补装组件。Prism 原生实例布局不支持直接补装，请按上节导入新实例。

1. 先退出游戏、Minecraft 官方启动器和其他 Java 程序。选择「安装到已有游戏」。快速安装会查找用户默认游戏目录、安装程序旁边的 `.minecraft` 和运行中的 PCL2 旁边的游戏目录。也可用「选择目录」指定 `.minecraft` 或其中 `versions` 下的一个实例。
2. 核对界面上的版本与目标 `mods` 路径，确认实例使用 Java 21 和 Fabric Loader 0.16.14 或更新版本，点击「安装桌面版并补齐组件」。安装程序只补齐清单中缺少的文件。PCL2 请明确开启版本隔离。共享目录、路径链接、模组身份冲突或无法核实的元数据都会阻止写入。已有文件不同请先核对来源，也可以改用独立实例。
3. 重新启动所选实例。若游戏组件安装受阻，已安装的桌面版仍可使用。解决提示的问题后可以再次运行快速安装。

## 首次连接与版本范围

在白百合中设置主人名与模型服务。把自己的世界开放到局域网，再在桌面端核对并确认目标。先使用测试存档。登录、选择世界和模型配置需要本人完成。

- **完整组件**面向 Java 1.21.5，包含 Bridge 0.4.0、Avatar 0.1.1 和 Fabric API 0.128.2+1.21.5。其他版本请勿混装。
- [协议候选名单](../src/minecraft/javaVersions.json)中的 21 个版本包含 1.21.5，其余 20 个版本仅支持**实验性基础聊天**。桌面端核对本机 Java 进程、监听端口和实际协议后才能手动连接。还需世界本身允许本地伙伴身份加入。需要单独正版认证又没有匹配 Bridge 的世界无法登录。基础模式不提供跟随、施工、采矿、战斗、世界记忆和自动重连。协议候选名单不代表每个版本都已在游戏中实测。
- **启动器识别**依赖可核实的 Java 启动信息和版本文件。导入成功后仍可能因启动器定制或缺少元数据而无法确认版本。请勿伪造版本或关闭服务器认证。

通过 Windows「已安装的应用」卸载 WhiteLily。桌面用户数据默认保留，可在图形卸载向导中明确选择删除。游戏目录、整合包、存档及手动安装的组件由你管理。移除白百合时请保留其他模组需要的 Fabric API。

## 构建与验证

在有完整 Windows 构建环境的干净 Git 工作树中，准备好 Electron 及 Fabric 构建依赖。使用 Windows 自带 .NET Framework 编译器。先执行 `npm run minecraft-components:prepare`，再执行以下命令。

```powershell
node scripts/generate-java-versions.mjs
node scripts/build-minecraft-modpack.mjs
node scripts/build-minecraft-modpack.mjs --verify
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package-quickstart.ps1 -CheckOnly
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package-installer.ps1 -Version 0.2.0-beta.5
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package-quickstart.ps1
```

将已校验的 beta.1 升级基线放在同一 `release` 目录，通过下列命令在 Windows Sandbox 验证桌面生命周期和快速安装的两条路径。测试机需已启用 Windows Sandbox。已有游戏的写入测试使用隔离的实例元数据，不能当作真实游戏登录、启动器导入或生存实测。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-installer.ps1 -InstallerPath .\release\WhiteLily-0.2.0-beta.5-windows-x64-setup.exe -QuickStartPath .\release\WhiteLily-0.2.0-beta.5-windows-x64-quickstart.exe
```
