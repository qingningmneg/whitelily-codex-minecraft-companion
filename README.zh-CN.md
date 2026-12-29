# 白百合 · R32.3 源码预览

[构建与启动](#首次构建游戏组件) · [选择模型](#开发版首次设置) · [游戏示例](#游戏示例) · [常见问题](#常见问题) · [English](README.md#english)

<img align="right" width="126" alt="白百合的桌面立绘" src="https://raw.githubusercontent.com/qingningmneg/whitelily-codex-minecraft-companion/fc3de4e1607008fb0e61633d349257174b02d207/subprojects/whitelily-avatar/assets/bloom/white-lily.png">

**R32.3 是源码预览。** 白百合加入你在本机开放的 Minecraft Java 世界后，你可以在聊天框里让她带路、采矿、钓鱼或设计房子，在桌面检查她的背包和建房图纸。

本分支支持 DeepSeek、ChatGPT 和本机 Qwen3 8B。想先看看界面，可以在首屏选择「先进入软件，稍后配置」。

[Windows x64 预发布安装包 beta.3](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/windows-0.2.0-beta.3) 早于这次源码更新。要验证下文中的最新改动，请从此分支构建。旧版 [Windows 公测安装包 beta.1](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/v0.2.0-beta.1) 只支持 ChatGPT 登录，未包含 R32.3 的新玩法。要体验下方示例，请使用这个分支。

**连续聊天**　实机中已验证多轮消息的收发。你可以接着上文追问或更正细节。白百合有时仍会弄错说话人或方位，涉及施工时请核对图纸。

<br clear="right">

### 首次构建游戏组件

准备 Windows 11 x64、Git、Node.js 24+、npm 11+ 和 JDK 21。将 `JAVA_HOME` 指向 JDK 21。在 PowerShell 里逐行运行下列命令。首次安装需要联网下载 Electron、Gradle 和 Fabric 依赖。如果已经下载了本分支，直接在项目根目录从 `npm ci` 开始。

```powershell
git clone --single-branch --branch codex/companion-bridge-preview https://github.com/qingningmneg/whitelily-codex-minecraft-companion.git WhiteLily-R32
Set-Location WhiteLily-R32
npm ci
node node_modules/electron/install.js
.\subprojects\whitelily-avatar\gradlew.bat -p subprojects/whitelily-avatar :bridge-fabric:jar :stageMinecraftComponents --no-daemon --max-workers=1
npm run desktop:prepare
npm run desktop:dev
```

最后一条命令会打开开发版。之后可以在仓库根目录用 `npm run desktop:dev` 再次启动。已有完整 Gradle 缓存时，`npm run minecraft-components:prepare` 可离线重建游戏组件。

使用 PCL2 启动 Minecraft Java 1.21.5，安装游戏组件的实例需使用 Fabric Loader 0.16.14 或更高版本。使用官方认证的局域网世界、矿石标记或牵手带路时，请装好 Bridge 0.4.0 并完整重启游戏。第一次连接请使用可丢弃的测试世界。

### 开发版首次设置

**只想先看看界面？** 在首屏点**先进入软件，稍后配置**。无需登录、填写密钥或安装本机模型，就能浏览界面和调整本地设置。白百合会先确认当前没有活动连接或任务。暂缓设置不会启动伙伴或自动连接游戏，完成配置并连接前无法在游戏中对话或执行任务。

- 需要连接游戏时，回到**首页**点**继续设置**，按引导确认模型、主人和本机世界。
- 要更换服务或管理 DeepSeek 密钥，可从侧栏的 **AI 模型**或**设置**打开**选择模型服务**。离开页面前请先保存密钥，未保存的输入不会保留。缺少密钥或等待重启时，**AI 模型**页会暂时隐藏模型列表。

1. 在**选择模型服务**中核对“当前使用”和“下次启动使用”。默认是 DeepSeek，也可以直接选 ChatGPT 或本机 Qwen3 8B。
2. 按下表准备所选服务。如果界面显示**保存选择**，点击后按提示重启。更新当前 DeepSeek 密钥后也要重启。保存本身不会切换正在运行的连接，重启会断开游戏连接。
3. 确认“当前使用”显示目标服务后，选择模型，填写大小写完全一致的 Minecraft Java 主人用户名。自行用 PCL2 启动 Minecraft Java 1.21.5，将可丢弃的单人世界开放到 LAN，再在 WhiteLily 中核对并确认本机连接。

| 模型服务                 | 账号、费用和准备工作                                                                                            |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| ChatGPT（`openai`）      | 按提示在浏览器中登录有 Codex 使用权限的 ChatGPT 账号。模型和额度由账号决定，不需要 OpenAI Platform API 密钥。   |
| DeepSeek（`deepseek`）   | 使用自己的 DeepSeek API 密钥，按服务商的 API 用量单独计费。先点**保存密钥**，再保存服务选择。无需登录 ChatGPT。 |
| 本机 Qwen3 8B（`local`） | 按下方步骤安装离线包。模型在本机运行，无需模型账号或密钥，不产生云端推理费。加载失败时不会切换到云端。          |

桌面端优先使用已保存的服务。尚未保存时，启动环境中的 `WHITELILY_MODEL_PROVIDER` 可指定上表中的标识。DeepSeek 密钥可由 Windows 加密保存在本机，也可由启动环境的 `DEEPSEEK_API_KEY` 提供。已保存的密钥优先，清除它不会删除环境变量。请勿把密钥写入仓库、游戏聊天或 `config.toml`。

已有配置中的 `deepseek-chat` 和 `deepseek-reasoner` 都会请求 `deepseek-flash`。前者关闭思考，后者开启思考。无需手动修改旧配置。

#### 何时重启

- 本版打包应用和使用预构建界面的独立开发版（`WHITELILY_BUILT_RENDERER=1`）可点**重启 WhiteLily**。该变量仅适合已经构建桌面界面的独立启动方式。
- 使用 `npm run desktop:dev` 或桌面工作区的 `npm run dev` 时，点**退出并稍后重新打开**，等待开发服务器退出，再运行原命令。关窗口可能只会收起到托盘，也可从托盘完整退出。

#### 安装本机 Qwen3 8B

**源码和桌面应用均未附带权重。** 需要 Windows x64、支持 Vulkan 的显卡和相应驱动，显存及内存须能容纳模型和 32,768 词元的上下文。目标盘建议另留至少 6 GB 可用空间。请准备可信的离线源目录，其中包含以下文件和目录。

- `Qwen3-8B.gguf`（[Qwen3 8B](https://ollama.com/library/qwen3:8b) 的模型层）和对应的 `LICENSE-Qwen3`。权重 SHA-256 为 `a3de86cd1c132c822487ededd47a324c50491393e6565cd14bafa40d0b8e686f`。
- `node_modules` 中完整、匹配校验值的 `node-llama-cpp` 3.22.4、`@node-llama-cpp/win-x64-vulkan` 和配套依赖。单独的 GGUF 文件无法完成安装。

先启动一次桌面应用以创建数据目录，然后从托盘退出。在仓库根目录用 PowerShell 运行下列命令，按提示输入离线源目录的绝对路径。脚本的第一个参数是**尚不存在**的目标目录，第二个参数是必填的离线源目录。

```powershell
$source = Read-Host '请输入离线源目录的绝对路径'
$target = Join-Path $env:LOCALAPPDATA 'WhiteLily\local-model'
node .\scripts\prepare-local-qwen.mjs "$target" "$source"
```

脚本离线复制和校验文件，不下载依赖，也不覆盖现有目录。若失败，请核对源文件、依赖版本、磁盘空间及目标路径。成功后重新打开 WhiteLily，选择**本机 Qwen3 8B**。界面只检查关键文件是否存在，启动推理时才会核验整个运行库、权重和显卡能力。

#### 游戏与数据安全

游戏连接限于同机 `127.0.0.1`。选择 ChatGPT 或 DeepSeek 时，模型请求可能包含聊天内容、相关记忆、游戏状态和工具结果。三种服务共用同一套本地权限与安全检查。意图判断阶段没有动作工具，执行阶段仍受任务授权、预算和确认要求约束。主人可以在游戏里发送 `!stop` 停止当前任务。

当前标准组件为 Bridge、可选的 Avatar 和 Fabric API，无需额外安装 GeckoLib。官方认证 LAN 需要 Bridge，安装后须重启 Minecraft。立体外观 Bloom 需单独安装到正在使用的客户端，完整重启游戏并选择内置白百合。操作说明见源码中的 `subprojects/whitelily-avatar/bloom-fabric/README.md`。

### 游戏示例

**背包和箱子**　在桌面查看白百合的实时背包，点击物品查看简介。让她存放东西时，说明物品和数量，比如「把2条熟鳕鱼放进最近的箱子」。

**砍树确认**　白百合等待砍树确认时，Bridge 0.4.0 会用紫色光效标记选中的原木。看清目标后回复“砍吧”或“不是这棵”。如果还需要清开树叶，白百合会另行询问。可选的 [Bloom 1.2.0 外观](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/codex/companion-bridge-preview/subprojects/whitelily-avatar/bloom-fabric/README.md) 需单独安装。

发送 `!stop` 可以停止当前任务。

**牵手带路**　靠近白百合并松开移动键，说“带我去村庄”或“带我出矿洞”。在 **设置 → 游戏相关 → 带路与采集** 选择“最少破坏”“预计最快”或“零破坏”。出洞前她会根据已加载的地形估算路程、挖掘量和用时。零破坏模式找不到安全出口就会停下。途中可按 `T` 聊天、按 `E` 打开背包，按移动键或说“松手”即可中止。

- 带路安全等级默认为“标准”，可搭桥，挖土石前先标记并询问。回复“修路”同意或“取消”停止。“高”只走现有路线，“低”允许自动搭桥和挖开挡路的天然土石。
- 挖矿和砍树各有独立的跳过确认开关，默认都关闭。调低带路安全等级仍会保留这两项确认。以下采矿说明按默认设置操作。

**建房预览**　准备平整空地，说“设计一座简易木屋”。在桌面 **建房预览** 中旋转模型、逐层查看并核对位置和材料。白百合可从 GrabCraft 的公开目录查找风格参考。图纸在本地生成，离线也能设计。宽、深各 7 至 25 格，高 6 至 20 格。

- 说“屋顶加天窗”修改当前图纸，或移动到另一片空地后说“重新选址”。如果已有建材，可以交给白百合。离开施工范围，核对最新版后，单独发送“确认建造”才会开工。
- 用“查看房子”查进度，“停止建造”暂停，“继续建造”复核现场后续建。“取消建房”保留已放置的方块。预览和暂停后各有 20 分钟确认时间，重连后需重新设计。

**从零生存建房（实验中）**　实机中，白百合已能采木、备料并完成部分施工。放置临时工作台、搭过夜掩体和天亮后拆营需要主人按聊天提示分别确认。拆营时遇到危险或天气变化，施工可能中断。若图纸仍有效，等天气放晴、附近安全后再说“继续建造”，然后按新提示确认。700 格整屋尚未通过全程验收。

- 白百合不会自动备料或拆障。遇到缺料、高处够不到或本段操作次数用完时会暂停。生存实测已建成 7×7×6 的小屋，更大的图纸可能需要你搭设台阶。

**钓鱼与交付**　在开阔水面旁说“钓一条鱼交给我”，每次钓一竿。缺竿时白百合会说明还差多少木棍和线，需自行在工作台用 3 根木棍和 2 根线合成。有新鱼获时，她会核对背包，丢出后等你拾取再确认交付。河豚或无法与旧库存区分的鱼会留在她的背包里。遇到中断，可以追问“为什么没完成？”查看最近能核实的步骤。

**采矿**　可以说“只挖铁矿”。白百合会跟着你寻找可见、安全且能到达的目标。每批最多 30 块，先显示紫色轮廓和依次点亮的晶面反光。回复“挖吧”只批准当前一批，下一批会再次询问。没有合适的铁矿时，她会继续跟随，不会改挖其他矿。说“停止挖矿”可以结束任务。

在 **设置 → 游戏相关 → 矿石依次点亮时长** 中调整整批点亮时间。范围为 0.3 至 5.0 秒，每次调整 0.1 秒，默认 2.4 秒。设置会自动保存，下次锁定时生效。矿物掉落优先进入白百合的背包，放不下的部分留在地上。

**矿石聚焦和确认时停**　使用 Minecraft Java 1.21.5 和 Bridge 0.4.0 时，可以在 **设置 → 游戏相关** 分别打开“只显示本批矿石”和“确认时暂停世界”。两项默认关闭。时停只适用于你在本机开放的局域网世界，且世界里只有你和已验证的白百合，双方在同一维度。

- 以下为默认键位。两项都开时，看到“世界已暂停”后可原地转头，按住 `V` 对照地形，松开回到聚焦。只开聚焦时按住 `V` 查看矿石，世界仍在运行。
- 启用聚焦时，按 `←` 或 `→` 查看单块和距离。按 `T` 打开聊天，回复“挖吧”会同意**整批**。回复“继续”不会授权。在确认界面按 `Esc`、说“取消”或等待 45 秒即可撤销。
- 白百合等游戏恢复后才会检查目标和工具。暂停期间发现怪物会停止这批采矿。恢复后怪物能立即攻击。普通紫色标记不代表世界已暂停。

### 常见问题

| 现象                       | 先检查什么                                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 看不到 DeepSeek 或本机模型 | 检查是否打开了旧安装包。R32.3 可在「AI 模型」打开「选择模型服务」，保存后按提示重启。                                                                          |
| 没有下竿                   | 确认鱼竿在白百合自己的背包里，周围安全、血量充足。单次钓鱼至少需要 4 次游戏操作，要求交付至少 8 次，走近你还要另计。这里统计的是游戏操作，与模型请求次数无关。 |
| 牵不上手                   | 站在她身边同一高度的平地上，关掉菜单并松开移动键。开始带路后可以正常按 `T` 和 `E`。                                                                            |
| 铁矿就在眼前却没标记       | 检查 Bridge 版本和白百合的镐。石镐、铁镐、钻石镐或下界合金镐可以挖铁矿。离开脚下的矿石，露出矿面，避开有坠落或熔岩风险的位置。                                 |
| 预览后没有施工             | 核对最新版图纸，单独发送「确认建造」。暂停后补齐材料或搭好台阶，再说「继续建造」。重新连接后需要重新设计。                                                     |

**反馈问题**　在“日志与诊断”中选择现象，预览脱敏内容后把诊断包保存在本机。分享前请检查压缩包，不要附上原始日志、游戏聊天或密钥。

## Windows 公测安装包（v0.2.0-beta.1）

> `v0.2.0-beta.1` Public Beta 已通过 Windows Sandbox 七阶段安装生命周期和 Minecraft Java 1.21.5 同机 LAN 连接验收，并以 GitHub 预发布版提供。

请只从官方 [GitHub Releases](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases) 下载 [`WhiteLily-0.2.0-beta.1-windows-x64-setup.exe`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/download/v0.2.0-beta.1/WhiteLily-0.2.0-beta.1-windows-x64-setup.exe) 和对应的 `.sha256` 文件。先核对 SHA-256，再按[未签名与 SmartScreen 说明](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.zh-CN.md)处理“未知发布者”提示。首个 Beta 是未签名构建。

beta.1 安装包内置 Electron、WhiteLily 运行时和 Codex CLI，不需要系统 Node.js、npm、Git 或 Codex CLI。首次打开 beta.1 后使用 ChatGPT 登录。此安装包不提供 Platform API 密钥回退。用户自行启动和操作 PCL2，并手动用 PCL2 启动 Minecraft Java 1.21.5、开放可丢弃世界到 LAN。WhiteLily 不会启动、控制、点击或修改 PCL2。

beta.1 的游戏连接仅支持同一台电脑上的 `127.0.0.1` 连接，不支持跨电脑部署。升级会保留本机设置、配置、记忆和数据；卸载时可选“保留 WhiteLily 数据（默认）”或“删除 WhiteLily 数据”。完整步骤见[中文 Windows 安装指南](docs/installation-windows.zh-CN.md)。

已发布的 `v0.1.1` ZIP 是需要开发工具的旧版开发者 CLI 预览，不是桌面安装包。

For English, see the [English section](README.md#english).
