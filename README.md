# WhiteLily · 白百合

[中文](#中文) · [English](#english) · [R32.0 源码](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/tree/codex/companion-bridge-preview) · [Windows 下载](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/v0.2.0-beta.1)

## 中文

<img align="right" width="142" alt="白百合的桌面立绘" src="https://raw.githubusercontent.com/qingningmneg/whitelily-codex-minecraft-companion/fc3de4e1607008fb0e61633d349257174b02d207/subprojects/whitelily-avatar/assets/bloom/white-lily.png">

白百合会以一名玩家的身份加入你的 Minecraft 世界。打开游戏聊天框，告诉她你想做什么。比如走到一片空地上，说「设计一座简易木屋」，再让她给屋顶加一扇天窗。你可以在桌面上转动图纸，逐层查看，满意后再开工。

**想体验建房、牵手带路和矿石标记，请选 [R32.0 源码预览](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/tree/codex/companion-bridge-preview)。** 当前 Windows 安装包仍为 beta.1。

两个版本都面向 Windows 11 x64、PCL2 和 Minecraft Java 1.21.5。游戏和白百合在同一台电脑上运行。首次体验建议新建一个测试世界。

<br clear="right">

### 选择版本

| 我想做什么         | 从哪里开始                                                                                                                                                              | 模型服务                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| 体验最新玩法       | [R32.0 构建与启动](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/tree/codex/companion-bridge-preview#首次构建游戏组件)，需要从预览分支构建        | DeepSeek、ChatGPT 或本机 Qwen3 8B |
| 直接安装桌面公测版 | [下载 v0.2.0-beta.1](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/v0.2.0-beta.1) · [安装与校验](docs/installation-windows.zh-CN.md) | ChatGPT 登录，需有 Codex 使用权限 |

### 在 R32.0 里试试这几句话

| 在游戏里说                     | 接下来会发生什么                                                                                   |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| 「设计一座简易木屋」           | 在桌面查看位置、用料和逐层预览。说「屋顶加天窗」修改，给白百合备好建材，单独发送「确认建造」开工。 |
| 「带我出矿洞，不破坏任何方块」 | 她会根据已加载地形估算路程和用时。没有安全路线时会停下。也可以选择「最少破坏」或「预计最快」。     |
| 「只挖铁矿」                   | 她会标记附近可见且能安全到达的铁矿，每批最多 30 块。默认设置下，「挖吧」只批准当前一批。           |
| 「钓一条鱼交给我」             | 先把鱼竿交给她，再到开阔水边。她每次钓一竿，核对新鱼获，丢给你后还会检查你是否捡到。               |
| 「把2条熟鳕鱼放进最近的箱子」  | 说清物品和数量。你可以在桌面查看她的背包，核对存放前后的数量。                                     |

**随时停止**　在游戏中发送 `!stop` 取消当前任务。牵手途中按移动键或说「松手」即可放开，按 `T` 聊天或 `E` 打开背包可以继续带路。

### 第一次连接

1. 按上表选择版本。使用 R32.0 时，先按[模型设置指南](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/tree/codex/companion-bridge-preview#开发版首次设置)选择服务。选 DeepSeek 可用自己的 API 密钥，按服务商用量计费。本机 Qwen3 8B 需要另备模型和运行库。只看界面可以点「先进入软件，稍后配置」。
2. 填写与游戏中大小写完全一致的主人用户名。R32.0 的官方认证局域网连接、矿石标记和牵手带路需要 Bridge 0.4.0。[Bloom 1.2.0 外观与牵手动作](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/codex/companion-bridge-preview/subprojects/whitelily-avatar/bloom-fabric/README.md)可单独安装。装好组件后要重启游戏。
3. 通过 PCL2 启动游戏，进入单人测试世界，选择「对局域网开放」。在白百合里确认检测到的本机连接。等她进服后，先试一句「走到我身边来」。

### 遇到问题

- **只有 ChatGPT 登录入口**　检查是否安装了 beta.1。三种模型服务在 R32.0 的「AI 模型」或「设置」里切换，保存后按提示重启白百合。
- **她没有下竿**　先检查白百合自己的背包。缺竿时，可以用 3 根木棍和 2 根线在工作台合成后交给她。也可以追问「为什么没完成？」了解她刚才执行到了哪一步。
- **她没有锁定铁矿**　检查她有没有石镐、铁镐、钻石镐或下界合金镐。让开脚下的矿石，走近露出的矿面。附近没有安全目标时，她会继续跟随。

R32.0 的「日志与诊断」可导出脱敏诊断包。提交反馈时附上版本、操作步骤和实际现象。分享前自行检查内容，勿公开密钥、原始日志、聊天记录或存档。选择云端服务时，相关对话和游戏状态可能会发送给所选服务商。

### 公测版与开发文档

<details>
<summary>Windows 公测版 beta.1 · 下载、校验、登录和游戏命令</summary>

### Windows 安装包（v0.2.0-beta.1）

> **发布状态：Public Beta。** `v0.2.0-beta.1` Windows x64 EXE 已通过 Windows Sandbox 隔离安装/启动/保留数据卸载/重装/删除数据卸载验收，并完成 Minecraft Java 1.21.5 同机 LAN 连接验收。本版本以 GitHub 预发布版提供。

从官方 [GitHub Releases](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases) 同时下载：

- [`WhiteLily-0.2.0-beta.1-windows-x64-setup.exe`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/download/v0.2.0-beta.1/WhiteLily-0.2.0-beta.1-windows-x64-setup.exe)
- [`WhiteLily-0.2.0-beta.1-windows-x64-setup.exe.sha256`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/download/v0.2.0-beta.1/WhiteLily-0.2.0-beta.1-windows-x64-setup.exe.sha256)

先按[中文安装指南](docs/installation-windows.zh-CN.md)验证 SHA-256，再阅读[未签名与 SmartScreen 说明](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.zh-CN.md)。首个 Beta 是未签名构建，Windows SmartScreen 可能显示“未知发布者”；不要关闭系统保护，也不要运行哈希不匹配或来源不明的文件。

安装包内置 Electron、WhiteLily 后台运行时和固定版本的 Codex CLI，因此普通用户不需要在系统中另装 Node.js、npm、Git 或 Codex CLI。首次打开后在 WhiteLily 中完成 ChatGPT 登录；不提供 Platform API 密钥回退。用户自行启动和操作 PCL2、用 PCL2 启动 Minecraft Java 1.21.5，并手动把可丢弃世界开放到 LAN。WhiteLily 不会启动、控制、点击或修改 PCL2，只连接同一台电脑上的 `127.0.0.1`。

### 快速开始

以下步骤适用于 `v0.2.0-beta.1` 桌面安装包，不适用于旧版 v0.1.1 CLI ZIP。请先阅读 [Windows 11 + PCL2 完整安装指南](docs/installation-windows.zh-CN.md)。首次安装和每次更新都应在可丢弃世界中验证。

1. 按安装指南完成 WhiteLily 安装并打开桌面应用。
2. 在 WhiteLily 中使用 ChatGPT 登录，然后从实时模型列表中选择模型。
3. 在“主人身份”步骤填写**完全一致**的 Minecraft Java 用户名，包括大小写，并确认主人身份。
4. 用户自行打开 PCL2，启动 Minecraft Java 1.21.5，进入可丢弃的单人世界并选择“对局域网开放”。
5. 回到 WhiteLily，核对并确认应用检测到的本机 LAN 会话；不需要手工抄写端口。
6. 以后要更换主人时，在 WhiteLily 的“设置”→“主人身份”中完成确认，不需要让机器人退出或重新连接。

运行中切换主人会立即撤销旧主人的命令权限，并取消旧主人授权的活动任务，尚未执行的动作不会继续。WhiteLily、Mineflayer 连接和本机 Codex 服务保持连接；如果新主人离线，界面会显示“正在等待新主人上线”，且不会恢复旧主人的权限。

#### 高级故障排查：手工配置主人

正常首次设置和后续切换都不要手工编辑 `owner_username`。只有 WhiteLily 无法打开主人设置、配置已损坏或支持人员明确要求时，才先停止 WhiteLily、备份本机 `config.toml`，再在 `[minecraft]` 下把 `owner_username` 修复为大小写完全一致的 Minecraft Java 用户名。完成后重新打开 WhiteLily，并在可丢弃世界中验证；不要公开包含真实用户名的配置文件。

### 游戏内命令

| 命令                      | 作用                                 |
| ------------------------- | ------------------------------------ |
| `!mode friend`            | 切换到陪伴聊天优先、行动前确认的模式 |
| `!mode balanced`          | 切换到可观察并提出有限行动建议的模式 |
| `!mode autonomous`        | 在已配置的有界活动内自主执行         |
| `!pause` / `!resume`      | 暂停或恢复伙伴运行                   |
| `!stop`                   | 立即取消当前任务和动作               |
| `!status`                 | 显示当前状态                         |
| `!allow <确认编号>`       | 批准与当前任务绑定的待确认动作       |
| `!deny <确认编号>`        | 拒绝与当前任务绑定的待确认动作       |
| `!memory show`            | 查看本地伙伴记忆                     |
| `!memory search <关键词>` | 搜索本地伙伴记忆                     |
| `!memory forget <编号>`   | 删除一条本地伙伴记忆                 |
| `!memory clear`           | 清除本地伙伴记忆                     |

只有 `owner_username` 完全匹配的玩家能够使用管理命令。

### 安全与隐私边界

- 每个任务的不可提高硬上限是：64 次工具调用、256 次方块变更、1,024 格水平移动、10 分钟和 8 次危险操作。
- TNT、熔岩和破坏性火焰始终拒绝；出生点保护范围内的方块变更和对受保护目标的攻击也会拒绝。达到动作阈值或需要承担后果的操作必须由主人确认。
- `!stop`、断线、世界变化、模型不可用和进程退出都会撤销当前任务权限并取消后续动作。
- 请勿直接在重要存档、重要建筑或正式多人服务器中测试。每次更新后先完成 [Windows 冒烟测试清单](docs/windows-smoke-test.md)。
- `config.toml`、`data/` 和 `logs/` 保留在本机并被 Git 忽略。不要提交认证文件、API 密钥、启动器凭据、世界存档或个人路径。
- 首次设置的浏览器存储键 `whitelily.onboarding.v1` 只保存界面恢复提示、语言和模型偏好，不保存主人用户名；普通日志和诊断包也不得包含主人用户名原文。
- WhiteLily 不控制或修改 PCL2，不扫描其他电脑，也不连接 `127.0.0.1` 以外的地址。
- 目前没有 API 密钥回退；`allow_api_key_fallback` 必须保持为 `false`。

</details>

<details>
<summary>main 分支 · 运行架构、早期版本与开发验证</summary>

### 项目定位与状态

WhiteLily（白百合）是一个面向 Minecraft Java 版的本地 AI 伙伴运行时。它通过 Mineflayer 以机器人身份加入 Minecraft 世界，让主人直接在游戏聊天框中与本机已登录的 Codex 交互。它不是 Minecraft 客户端模组，也不替代启动器。

**当前状态：Public Beta。** 最新公开版本是 **v0.2.0-beta.1**，提供按用户安装的 Windows x64 EXE。旧版 [`v0.1.1`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/v0.1.1) CLI ZIP 仍保留给开发者参考，但它不是桌面安装器。

`v0.2.0-beta.1` 包含 Electron 控制中心、ChatGPT 登录与状态恢复、实时模型选择、只读 PCL2 发现、Minecraft LAN 检测与确认，以及主人身份首次设置和在线切换。它是首个面向普通测试用户的一键桌面安装包，仍应只在可丢弃世界中试用。

### 公测版运行架构

```text
PowerShell 脚本 / CLI
  └─ RuntimeFacade
      └─ WhiteLilyAppLifecycle
          ├─ CompanionService ── TaskController / TurnToolBudget
          ├─ 本机 Codex app-server
          └─ 受限 MCP 工具 ── ActionExecutor ── SafetyEngine
                                             └─ MinecraftPort
                                                 └─ Mineflayer
                                                     └─ 127.0.0.1 Minecraft LAN 世界
```

`RuntimeFacade` 提供稳定的 `start()`、`stop(reason)`、`subscribe()` 和 `snapshot()` 边界。Codex 只能通过受限 MCP 工具提出游戏操作；可信游戏快照、任务租约、预算、安全策略和动作执行器会在调用 Mineflayer 前逐层检查请求。完整依赖关系和停止顺序见[运行时架构](docs/runtime-architecture.md)。

PCL2 始终由用户自行启动和操作。WhiteLily 不会启动、控制、点击或修改 PCL2；当前版本只连接用户手动开放到 LAN 的 Minecraft 世界。

### v0.1.1 已实现能力

- 在 Minecraft 聊天框中识别配置的主人，区分普通对话与本地管理命令。
- 提供 `friend`、`balanced`、`autonomous` 三种现有模式，以及暂停、恢复、状态和紧急停止命令。
- 通过受限工具读取世界状态，并执行聊天、移动、跟随、观察、跳跃、挖掘、放置、合成、烧炼、拾取、装备和攻击可信敌对实体等有界动作。
- 每次任务先公开目标、预期动作、有效限制和停止条件；同一时间最多只有一个活动任务。
- 使用任务租约、逐回合工具租约、可信距离计算、确认票据和失效栅栏，避免旧任务、旧世界或旧会话继续获得动作权限。
- 在本机保存精简的结构化记忆、状态、日志和任务审计；公共运行时事件与日志经过长度限制和敏感信息脱敏。
- 提供可重复的 Windows 设置、检查、启动、停止、发布检查和 ZIP 打包脚本。
- v0.1.1 的自动化基线包含 32 个测试文件、831 项测试。

### v0.1.1 支持范围

| 项目         | v0.1.1 支持范围                                    |
| ------------ | -------------------------------------------------- |
| 操作系统     | Windows 11 x64                                     |
| 启动器       | PCL2，由用户自行启动和操作                         |
| Minecraft    | Java 版 1.21.5                                     |
| 部署方式     | WhiteLily、Codex、PCL2 和 Minecraft 位于同一台电脑 |
| 游戏地址     | 仅 `127.0.0.1`；不支持跨电脑或局域网远端主机       |
| 运行时       | Node.js 24+、npm 11+                               |
| 模型入口     | 本机 Codex CLI，使用 ChatGPT 登录                  |
| 推荐测试环境 | 可随时删除的单人测试世界，手动“对局域网开放”       |

具体可用性和额度取决于用户的 ChatGPT/Codex 账户与当前产品规则。WhiteLily 会使用本机登录会话的适用共享用量或额度，不承诺无限或固定用量，也不会回退到单独计费的 Platform API 密钥。参见官方 [Codex 定价](https://learn.chatgpt.com/docs/pricing)和[认证说明](https://learn.chatgpt.com/docs/auth)。

### 开发与验证

```powershell
npm ci
npx prettier --check README.md
npm run typecheck
npm test
npm run build
.\scripts\release-check.ps1 -SkipInstall
```

行为改动必须在可丢弃的 Minecraft 世界中验证。发布检查会扫描敏感文件、校验公共仓库内容，并验证 ZIP 中 README 的本地链接闭包。

### 早期桌面版计划

下面四份 Electron 实施计划取代早期 Tauri/Rust/sidecar 打包方向。开发构建中的能力尚不等于已经发布，也不构成固定发布日期承诺。

| 阶段                         | 状态        | 范围                                                      |
| ---------------------------- | ----------- | --------------------------------------------------------- |
| Electron 01 桌面基础         | Beta 已实现 | Electron 主进程、preload、渲染器、托盘和受管运行时子进程  |
| Electron 02 引导与连接       | Beta 已实现 | ChatGPT 登录、实时模型选择、只读 PCL2 发现和 LAN 确认     |
| Electron 03 配置、记忆与安全 | 开发中      | 可编辑伙伴配置、分层记忆、世界绑定、安全预设与本地诊断    |
| Electron 04 安装包与发布     | Beta 已发布 | 内置运行时的 NSIS 安装器、升级/卸载保护、校验和与发布门禁 |

旧版 v0.1.1 CLI ZIP 没有桌面端、PCL2/LAN 检测或模型选择 UI；这些能力从 `v0.2.0-beta.1` Windows 桌面安装包开始提供。

</details>

### 文档

- [Windows 11 + PCL2 安装指南](docs/installation-windows.zh-CN.md)
- [Windows installation guide (English)](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/installation-windows.md)
- [未签名与 Windows SmartScreen 说明](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.zh-CN.md)
- [Unsigned build and Windows SmartScreen (English)](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.md)
- [Windows 冒烟测试清单](docs/windows-smoke-test.md)
- [运行时架构与停止顺序](docs/runtime-architecture.md)
- [变更记录](CHANGELOG.md)
- [安全策略](SECURITY.md)
- [贡献指南](CONTRIBUTING.md)

### 贡献与许可证

提交变更前请阅读[贡献指南](CONTRIBUTING.md)和[安全策略](SECURITY.md)，并运行完整验证命令。不要在公开 issue、提交或日志附件中泄露凭据、个人世界数据或本机路径。

本项目采用 [Apache License 2.0](LICENSE)；第三方与归属信息见 [NOTICE](NOTICE)。

## English

WhiteLily joins your Minecraft Java world as a companion you can talk to in game. Ask her to design a cabin, inspect the plan one layer at a time on your desktop, then request a skylight before you approve construction.

Use Windows 11 x64, PCL2 and Minecraft Java 1.21.5 on one PC. The game connection uses `127.0.0.1` only. Start with a disposable single-player world opened to LAN.

| Choose a version     | How to start                                                                                                                                                                                                                                                        | Model options                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| R32.0 source preview | [Build and launch the preview](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/tree/codex/companion-bridge-preview#build-and-launch)                                                                                                            | DeepSeek with your own paid API key, ChatGPT with Codex access, or local Qwen3 8B with separate weights and runtime |
| Windows Public Beta  | [Download v0.2.0-beta.1](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/v0.2.0-beta.1) · [Installation and checksums](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/installation-windows.md) | ChatGPT with Codex access                                                                                           |

### Try the R32.0 preview

The following examples use the in-game Chinese prompts. These features require the preview build. Install Bridge 0.4.0 for authenticated LAN, guided travel and ore highlights, then restart Minecraft. [Bloom 1.2.0](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/codex/companion-bridge-preview/subprojects/whitelily-avatar/bloom-fabric/README.md) adds an optional character model and hand-holding pose.

| Try saying                   | What to expect                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `设计一座简易木屋`           | Preview a cabin on level ground. Add a skylight with `屋顶加天窗`. Supply the materials and send `确认建造` alone to start.           |
| `带我出矿洞，不破坏任何方块` | Get a distance and time estimate on loaded terrain. She stops if there is no safe exit without block changes.                         |
| `只挖铁矿`                   | Review up to 30 visible, reachable iron ore blocks. With default settings, `挖吧` approves the current batch only.                    |
| `钓一条鱼交给我`             | Give her a rod and stand near open water. She casts once, checks for a new catch and verifies pickup after dropping the fish for you. |
| `把2条熟鳕鱼放进最近的箱子`  | Ask her to put two cooked cod in the nearest chest. Check her live inventory on the desktop.                                          |

Enter your exact, case-sensitive Minecraft username and confirm the detected LAN session. Send `!stop` to cancel the current task. During guided travel, use `T` for chat or `E` for inventory. Move manually or say `松手` to let go.

If fishing stops, check **her** inventory for a rod and ask `为什么没完成？` to hear the last step she could verify. Review the redacted diagnostic archive before sharing. Never post keys, raw logs, chat history or world saves. Cloud providers may receive relevant chat and game state.

### Public Beta and development reference

<details>
<summary>Windows beta.1 · Download, verification, sign-in and in-game commands</summary>

### Windows installer (v0.2.0-beta.1)

> **Release status: Public Beta.** The `v0.2.0-beta.1` Windows x64 EXE passed Windows Sandbox install, launch, keep-data uninstall, reinstall, and delete-data uninstall acceptance, plus a same-machine Minecraft Java 1.21.5 LAN connection check. It is distributed as a GitHub prerelease.

Download both assets from the official [GitHub Releases](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases) page:

- [`WhiteLily-0.2.0-beta.1-windows-x64-setup.exe`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/download/v0.2.0-beta.1/WhiteLily-0.2.0-beta.1-windows-x64-setup.exe)
- [`WhiteLily-0.2.0-beta.1-windows-x64-setup.exe.sha256`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/download/v0.2.0-beta.1/WhiteLily-0.2.0-beta.1-windows-x64-setup.exe.sha256)

Verify the SHA-256 using the [Windows installation guide](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/installation-windows.md), then read the [unsigned build and SmartScreen guide](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.md). The first Beta is unsigned, so Windows SmartScreen may report an unknown publisher. Do not disable system protection or run a file from another source or with a mismatched hash.

The installer bundles Electron, the WhiteLily child runtime, and an exact Codex CLI, so ordinary users do not need system Node.js, npm, Git, or Codex CLI. Complete ChatGPT sign-in inside WhiteLily; there is no Platform API-key fallback. You start and operate PCL2 yourself, use it to start Minecraft Java 1.21.5, and manually open a disposable world to LAN. WhiteLily does not launch, control, click, or modify PCL2 and connects only to `127.0.0.1` on the same computer.

### Quick start

The following workflow applies to the `v0.2.0-beta.1` desktop installer, not the older v0.1.1 CLI ZIP. Read the [complete Windows 11 + PCL2 installation guide](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/installation-windows.md) first. Validate every installation and update in a disposable world.

1. Complete the installation guide, then open the WhiteLily desktop app.
2. Sign in with ChatGPT inside WhiteLily and choose a model from the live catalog.
3. On the Owner identity step, enter the **exact** Minecraft Java username, including capitalization, and confirm it.
4. Open PCL2 yourself, start Minecraft Java 1.21.5, enter a disposable single-player world, and choose Open to LAN.
5. Return to WhiteLily, review the detected local LAN session, and confirm it. You do not need to copy the port manually.
6. To change the owner later, use WhiteLily Settings → Owner identity and confirm the change without disconnecting or reconnecting the bot.

A live owner change immediately revokes the old owner's command authority and cancels any active task authorized by that owner, so pending actions do not continue. WhiteLily, the Mineflayer connection, and the local Codex service remain connected. If the new owner is offline, the UI waits for the new owner and does not restore the old owner's authority.

#### Advanced troubleshooting: manual owner configuration

Do not edit `owner_username` by hand during normal first-run setup or later owner changes. Only if WhiteLily cannot open the owner settings, the configuration is damaged, or support explicitly asks you to do so, stop WhiteLily, back up the local `config.toml`, and repair `owner_username` under `[minecraft]` so it exactly matches the Minecraft Java username, including capitalization. Reopen WhiteLily and validate the repair in a disposable world. Never share a configuration file containing the real username.

### In-game commands

| Command                    | Purpose                                             |
| -------------------------- | --------------------------------------------------- |
| `!mode friend`             | Prefer companion chat and confirm before acting     |
| `!mode balanced`           | Observe and propose limited actions                 |
| `!mode autonomous`         | Act within explicitly configured bounded activities |
| `!pause` / `!resume`       | Pause or resume the companion                       |
| `!stop`                    | Immediately cancel the current task and actions     |
| `!status`                  | Show current status                                 |
| `!allow <confirmation-id>` | Approve a pending action bound to the current task  |
| `!deny <confirmation-id>`  | Deny a pending action bound to the current task     |
| `!memory show`             | Show local companion memory                         |
| `!memory search <words>`   | Search local companion memory                       |
| `!memory forget <id>`      | Remove one local companion memory                   |
| `!memory clear`            | Clear local companion memory                        |

Only the player whose name exactly matches `owner_username` can use management commands.

### Safety and privacy boundaries

- Immutable per-task hard caps are 64 tool calls, 256 block changes, 1,024 blocks of horizontal travel, 10 minutes, and 8 dangerous operations.
- TNT, lava, and destructive fire are always denied. Block changes inside spawn protection and attacks on protected targets are also denied. Threshold-crossing or consequential actions require owner confirmation.
- `!stop`, disconnect, world change, model unavailability, and process exit revoke current task authority and cancel later actions.
- Do not begin in a valuable save, near important builds, or on a production multiplayer server. Complete the [Windows smoke-test checklist](docs/windows-smoke-test.md) after every update.
- `config.toml`, `data/`, and `logs/` remain local and are ignored by Git. Never commit authentication files, API keys, launcher credentials, world saves, or personal paths.
- The first-run browser storage key `whitelily.onboarding.v1` stores only UI resume hints, locale, and model preference—not the owner username. Normal logs and diagnostic bundles must not contain the owner username in plaintext either.
- WhiteLily does not control or modify PCL2, scan other computers, or connect to an address other than `127.0.0.1`.
- There is currently no API-key fallback; `allow_api_key_fallback` must remain `false`.

</details>

<details>
<summary>Main branch · Architecture, earlier versions and development checks</summary>

### Positioning and status

WhiteLily is a local AI companion runtime for Minecraft Java Edition. It joins a Minecraft world as a Mineflayer bot and lets the configured owner interact with a locally authenticated Codex session from the normal in-game chat. It is not a Minecraft client mod and does not replace the launcher.

**Current status: Public Beta.** The latest public version is **v0.2.0-beta.1**, with a per-user Windows x64 installer. The older [`v0.1.1`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/v0.1.1) CLI ZIP remains available for developer reference, but it is not the desktop installer.

`v0.2.0-beta.1` includes the Electron control center, ChatGPT sign-in and state recovery, live model selection, read-only PCL2 discovery, Minecraft LAN detection and confirmation, and first-run/live-switch owner identity. It is the first one-click desktop installer for general Beta testers and should still be used only with a disposable world.

### Public Beta architecture

```text
PowerShell scripts / CLI
  └─ RuntimeFacade
      └─ WhiteLilyAppLifecycle
          ├─ CompanionService ── TaskController / TurnToolBudget
          ├─ local Codex app-server
          └─ constrained MCP tools ── ActionExecutor ── SafetyEngine
                                                  └─ MinecraftPort
                                                      └─ Mineflayer
                                                          └─ 127.0.0.1 Minecraft LAN world
```

`RuntimeFacade` exposes the stable `start()`, `stop(reason)`, `subscribe()`, and `snapshot()` boundary. Codex can propose game operations only through constrained MCP tools. Trusted game snapshots, task leases, budgets, safety policy, and the action executor check a request in layers before Mineflayer is called. See [runtime architecture](docs/runtime-architecture.md) for the full dependency direction and stop order.

PCL2 always remains under user control. WhiteLily does not launch, control, click, or modify PCL2; the current release only connects to a Minecraft world that the user manually opens to LAN.

### Implemented in v0.1.1

- Identifies the configured owner in Minecraft chat and separates normal conversation from local management commands.
- Provides the existing `friend`, `balanced`, and `autonomous` modes, plus pause, resume, status, and immediate-stop commands.
- Uses constrained tools for bounded world observation, chat, movement, following, looking, jumping, digging, placing, crafting, smelting, collecting, equipping, and attacking trusted hostile entities.
- Discloses the goal, expected actions, effective limits, and stop condition before each task; at most one task can be active.
- Uses task leases, per-turn tool leases, trusted distance accounting, confirmation tickets, and invalidation fences so an old task, world, or session cannot retain action authority.
- Stores concise structured memory, state, logs, and task audit data locally; public runtime events and logs are length-bounded and redact sensitive information.
- Includes reproducible Windows setup, doctor, start, stop, release-check, and ZIP-packaging scripts.
- The v0.1.1 automated baseline contains 32 test files and 831 tests.

### v0.1.1 support matrix

| Item                   | v0.1.1 support                                             |
| ---------------------- | ---------------------------------------------------------- |
| Operating system       | Windows 11 x64                                             |
| Launcher               | PCL2, started and operated by the user                     |
| Minecraft              | Java Edition 1.21.5                                        |
| Deployment             | WhiteLily, Codex, PCL2, and Minecraft on the same computer |
| Game address           | `127.0.0.1` only; cross-device deployment is not supported |
| Runtime                | Node.js 24+, npm 11+                                       |
| Model entry point      | Local Codex CLI authenticated with ChatGPT                 |
| Recommended test world | A disposable single-player world manually opened to LAN    |

Availability and limits depend on the user's ChatGPT/Codex account and current product rules. WhiteLily uses the applicable shared usage or credits of the local signed-in session, does not promise unlimited or fixed usage, and does not fall back to separately billed Platform API keys. See the official [Codex pricing](https://learn.chatgpt.com/docs/pricing) and [authentication documentation](https://learn.chatgpt.com/docs/auth).

### Development and verification

```powershell
npm ci
npx prettier --check README.md
npm run typecheck
npm test
npm run build
.\scripts\release-check.ps1 -SkipInstall
```

Validate behavior changes in a disposable Minecraft world. The release check scans for sensitive files, validates the public repository payload, and verifies local-link closure for the READMEs inside the ZIP.

### Early desktop plans

These four Electron implementation plans replace the earlier Tauri/Rust/sidecar packaging direction. A capability in a development build is not a published release and does not promise a fixed delivery date.

| Stage                                    | Status              | Scope                                                                                            |
| ---------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------ |
| Electron 01 Desktop foundation           | Implemented in Beta | Electron main process, preload, renderer, tray, and managed runtime child                        |
| Electron 02 Onboarding and connection    | Implemented in Beta | ChatGPT sign-in, live model selection, read-only PCL2 discovery, and LAN confirmation            |
| Electron 03 Profiles, memory, and safety | In development      | Editable companion profiles, scoped memory, world binding, safety presets, and local diagnostics |
| Electron 04 Installer and release        | Published in Beta   | Bundled-runtime NSIS installer, upgrade/uninstall protection, checksums, and release gates       |

The older v0.1.1 CLI ZIP has no desktop app, PCL2/LAN detection, or model-selection UI. Those capabilities are available starting with the `v0.2.0-beta.1` Windows desktop installer.

</details>

### Documentation

- [Windows 11 + PCL2 installation guide](docs/installation-windows.zh-CN.md)
- [Windows installation guide](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/installation-windows.md)
- [Unsigned build and Windows SmartScreen](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.md)
- [未签名与 Windows SmartScreen 说明](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.zh-CN.md)
- [Windows smoke-test checklist](docs/windows-smoke-test.md)
- [Runtime architecture and stop order](docs/runtime-architecture.md)
- [Changelog](CHANGELOG.md)
- [Security policy](SECURITY.md)
- [Contributing guide](CONTRIBUTING.md)

### Contributing and license

Read the [contributing guide](CONTRIBUTING.md) and [security policy](SECURITY.md), then run the complete verification commands before proposing a change. Do not expose credentials, personal world data, or local paths in public issues, commits, or attached logs.

This project is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for third-party and attribution information.
