# 白百合 · Minecraft Java 版 AI 伙伴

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

## Windows 安装包（v0.2.0-beta.1）

> `v0.2.0-beta.1` Public Beta 已通过 Windows Sandbox 七阶段安装生命周期和 Minecraft Java 1.21.5 同机 LAN 连接验收，并以 GitHub 预发布版提供。

请只从官方 [GitHub Releases](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases) 下载 [`WhiteLily-0.2.0-beta.1-windows-x64-setup.exe`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/download/v0.2.0-beta.1/WhiteLily-0.2.0-beta.1-windows-x64-setup.exe) 和对应的 `.sha256` 文件。先核对 SHA-256，再按[未签名与 SmartScreen 说明](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.zh-CN.md)处理“未知发布者”提示。首个 Beta 是未签名构建。

安装包内置 Electron、WhiteLily 运行时和 Codex CLI，不需要系统 Node.js、npm、Git 或 Codex CLI。首次打开后使用 ChatGPT 登录；不提供 Platform API 密钥回退。用户自行启动和操作 PCL2，并手动用 PCL2 启动 Minecraft Java 1.21.5、开放可丢弃世界到 LAN。WhiteLily 不会启动、控制、点击或修改 PCL2。

当前版本仅支持同一台电脑上的 `127.0.0.1` 连接，不支持跨电脑部署。升级会保留本机设置、配置、记忆和数据；卸载时可选“保留 WhiteLily 数据（默认）”或“删除 WhiteLily 数据”。完整步骤见[中文 Windows 安装指南](docs/installation-windows.zh-CN.md)。

已发布的 `v0.1.1` ZIP 是需要开发工具的旧版开发者 CLI 预览，不是桌面安装包。

For English, see the [English section](README.md#english).
