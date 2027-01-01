# WhiteLily · 白百合 R32.3

[中文](#中文) · [English](#english) · [构建与启动](#首次构建游戏组件) · [选择模型](#开发版首次设置) · [游戏示例](#游戏示例) · [常见问题](#常见问题)

## 中文

<img align="right" width="126" alt="白百合的桌面立绘" src="https://raw.githubusercontent.com/qingningmneg/whitelily-codex-minecraft-companion/fc3de4e1607008fb0e61633d349257174b02d207/subprojects/whitelily-avatar/assets/bloom/white-lily.png">

**R32.3 是源码预览。** 白百合加入你在本机开放的 Minecraft Java 世界后，你可以在聊天框里让她带路、采矿、钓鱼或设计房子，在桌面检查她的背包和建房图纸。

本分支支持 DeepSeek、ChatGPT 和本机 Qwen3 8B。想先看看界面，可以在首屏选择「先进入软件，稍后配置」。

**换电脑安装**　[下载 Windows beta.5](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/windows-0.2.0-beta.5)。用快速安装程序给已有的 Fabric 实例补齐组件，或导出独立整合包。两种方式都包含桌面版。[快速安装指南](docs/quickstart.md)有详细步骤。完整组件适配 Minecraft Java 1.21.5 Fabric，另外 20 个版本仅提供实验性基础聊天。beta.5 新增 Prism 12 只读识别，已核验启动进程，进世界连接仍待实测。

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

- 每个任务的不可提高硬上限是：128 次工具调用、256 次方块变更、1,024 格水平移动、20 分钟和 8 次危险操作。
- TNT、熔岩和破坏性火焰始终拒绝；出生点保护范围内的方块变更和对受保护目标的攻击也会拒绝。达到动作阈值或需要承担后果的操作必须由主人确认。
- `!stop`、断线、世界变化、模型不可用和进程退出都会撤销当前任务权限并取消后续动作。
- 请勿直接在重要存档、重要建筑或正式多人服务器中测试。每次更新后先完成 [Windows 冒烟测试清单](docs/windows-smoke-test.md)。
- `config.toml`、`data/` 和 `logs/` 保留在本机并被 Git 忽略。不要提交认证文件、API 密钥、启动器凭据、世界存档或个人路径。
- 迁移完成后，浏览器存储键 `whitelily.onboarding.v1` 只保存界面恢复提示和语言。各服务分别在本机保存模型偏好。浏览器存储、普通日志和诊断包均不得包含主人用户名原文。
- WhiteLily 不控制或修改 PCL2，不扫描其他电脑。Minecraft 连接仅使用 `127.0.0.1`，云端模型请求会发往所选服务。
- ChatGPT 不提供 Platform API 密钥回退。请保持 `allow_api_key_fallback` 为 `false`。DeepSeek 使用独立的 API 密钥。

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

### 当前运行架构

```text
桌面应用 / PowerShell 脚本 / CLI
  └─ RuntimeFacade
      └─ WhiteLilyAppLifecycle
          ├─ CompanionService ── TaskController / TurnToolBudget
          ├─ 本机 MCP ── 受限工具注册表
          └─ 模型服务（Codex app-server、DeepSeek 或本机 Qwen3）
              ├─ 意图线程（无动作工具）
              └─ 执行线程 dynamic minecraft_* ── 同一受限工具注册表
                                                    └─ ActionExecutor ── SafetyEngine
                                                                          └─ MinecraftPort
                                                                              └─ Mineflayer
                                                                                  └─ 127.0.0.1 Minecraft LAN 世界
```

`RuntimeFacade` 提供稳定的 `start()`、`stop(reason)`、`subscribe()` 和 `snapshot()` 边界。普通对话和意图判断线程没有动作工具；只有已验证任务的执行线程获得受限的动态 Minecraft 工具。动态工具和本机 MCP 复用同一工具注册表，可信游戏快照、任务租约、预算、安全策略和动作执行器会在调用 Mineflayer 前逐层检查请求。完整依赖关系和停止顺序见[运行时架构](docs/runtime-architecture.md)。

PCL2 始终由用户自行启动和操作。WhiteLily 不会启动、控制、点击或修改 PCL2；当前版本只连接用户手动开放到 LAN 的 Minecraft 世界。

<details>
<summary>历史资料 · 旧安装包、未发布的 beta.2 候选版与早期桌面版计划</summary>

### Windows 安装包（v0.2.0-beta.2 候选，未发布）

> **发布状态：Public Beta 候选。** `v0.2.0-beta.2` 只提供一个 Windows x64 EXE，合并模型热切换与 Minecraft 动作工作区修复。该候选已通过安装包解包校验、Windows Sandbox 清洁安装、beta.1 原位升级、工作区修复、数据保留、卸载与重装验收；真实游戏动作仍必须在已确认可丢弃的 Minecraft Java 1.21.5 LAN 世界中验证。当时已公开发布的桌面版本是 [`v0.2.0-beta.1`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/v0.2.0-beta.1)；beta.2 在完成剩余门禁前不会发布。

先按[中文安装指南](docs/installation-windows.zh-CN.md)验证 SHA-256，再阅读[未签名与 SmartScreen 说明](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.zh-CN.md)。首个 Beta 是未签名构建，Windows SmartScreen 可能显示“未知发布者”；不要关闭系统保护，也不要运行哈希不匹配或来源不明的文件。

安装包内置 Electron、WhiteLily 后台运行时和固定版本的 Codex CLI，因此普通用户不需要在系统中另装 Node.js、npm、Git 或 Codex CLI。首次打开 beta.2 后在 WhiteLily 中完成 ChatGPT 登录。此安装包不提供 Platform API 密钥回退。用户自行启动和操作 PCL2、用 PCL2 启动 Minecraft Java 1.21.5，并手动把可丢弃世界开放到 LAN。WhiteLily 不会启动、控制、点击或修改 PCL2，只连接同一台电脑上位于 `127.0.0.1` 的游戏世界。

beta.2 同时内置固定哈希的 WhiteLily Bridge、可选 Avatar、Fabric API `0.128.2+1.21.5`、GeckoLib `5.1.0` 和许可证。安装器只保存当前用户的默认组件偏好，不搜索或修改 PCL2/Minecraft；组件只由桌面应用安装到当前已验证的 Fabric Loader `>=0.16.14`、Minecraft `1.21.5` 实例。Bridge 是官方认证 LAN 必需组件，Avatar 依赖 Bridge；写入后需要重启 Minecraft，旧世界不变。WhiteLily 不读取启动器/微软/游戏凭据，也不更改全局认证、`online-mode`、白名单、计分板/队伍或世界数据。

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

使用 ChatGPT 时，具体可用性和额度取决于用户的 ChatGPT/Codex 账户与当前产品规则。WhiteLily 会使用本机登录会话的适用共享用量或额度，不承诺无限或固定用量，也不会回退到单独计费的 Platform API 密钥。参见官方 [Codex 定价](https://learn.chatgpt.com/docs/pricing)和[认证说明](https://learn.chatgpt.com/docs/auth)。

### v0.2.0-beta.2 安装包快速开始

以下步骤适用于 `v0.2.0-beta.2` 桌面安装包，不适用于旧版 v0.1.1 CLI ZIP。请先阅读 [Windows 11 + PCL2 完整安装指南](docs/installation-windows.zh-CN.md)。首次安装和每次更新都应在可丢弃世界中验证。

1. 按安装指南完成 WhiteLily 安装并打开桌面应用。
2. 在 WhiteLily 中使用 ChatGPT 登录，然后从实时模型列表中选择模型。
3. 在“主人身份”步骤填写**完全一致**的 Minecraft Java 用户名，包括大小写，并确认主人身份。
4. 用户自行打开 PCL2，启动 Minecraft Java 1.21.5，进入可丢弃的单人世界并选择“对局域网开放”。
5. 回到 WhiteLily，核对并确认应用检测到的本机 LAN 会话；不需要手工抄写端口。
6. 以后要更换主人时，在 WhiteLily 的“设置”→“主人身份”中完成确认，不需要让机器人退出或重新连接。

运行中切换主人会立即撤销旧主人的命令权限，并取消旧主人授权的活动任务，尚未执行的动作不会继续。WhiteLily、Mineflayer 连接和本机 Codex 服务保持连接；如果新主人离线，界面会显示“正在等待新主人上线”，且不会恢复旧主人的权限。

#### 持久化模型热切换与动作工作区

`v0.2.0-beta.2` 把这两项能力合并进同一个安装包，不需要另外安装模型组件或动作组件。

要更换模型时可打开“智能模型”，从当前 ChatGPT 会话的实时列表中选择模型和推理强度，再点“应用模型”。

成功切换模型会停止当前活动任务并撤销该任务尚未执行的动作，但不会断开已确认的 Minecraft LAN 会话。新选择只有在模型准备成功后才会保存并显示，并会在 WhiteLily 后台或桌面应用重启后继续使用；如果切换失败，WhiteLily 会保留原来的模型选择和连接，可直接重试。

每次启动时，WhiteLily 会核验并在需要时原子修复 `%LOCALAPPDATA%\WhiteLily\codex-workspace` 中的 `.codex/config.toml`、`AGENTS.md` 和 `workspace-manifest.json`。固定恢复错误为 `WORKSPACE_RESOURCE_INVALID`、`WORKSPACE_DEPLOY_FAILED` 和 `WORKSPACE_ROLLBACK_FAILED`；出现这些错误时先退出并重试，再用同一个 beta.2 安装包执行修复安装，不要手工下载脚本或把 API 密钥写入工作区。

当前 Beta 的限制包括：仅支持同机 `127.0.0.1` 的 Minecraft Java 1.21.5 LAN 世界；模型列表、响应速度和额度取决于 ChatGPT/Codex 账户；动作仅通过当前受限工具集合执行，不保证任意自然语言请求都能完成。默认卸载保留 `%LOCALAPPDATA%\WhiteLily`，只有在交互式卸载中明确选择“删除 WhiteLily 数据”才删除该精确数据目录。

#### 高级故障排查：手工配置主人

正常首次设置和后续切换都不要手工编辑 `owner_username`。只有 WhiteLily 无法打开主人设置、配置已损坏或支持人员明确要求时，才先停止 WhiteLily、备份本机 `config.toml`，再在 `[minecraft]` 下把 `owner_username` 修复为大小写完全一致的 Minecraft Java 用户名。完成后重新打开 WhiteLily，并在可丢弃世界中验证；不要公开包含真实用户名的配置文件。

### 早期桌面版计划

下面四份 Electron 实施计划取代早期 Tauri/Rust/sidecar 打包方向。开发构建中的能力尚不等于已经发布，也不构成固定发布日期承诺。

| 阶段                         | 状态        | 范围                                                      |
| ---------------------------- | ----------- | --------------------------------------------------------- |
| Electron 01 桌面基础         | Beta 已实现 | Electron 主进程、preload、渲染器、托盘和受管运行时子进程  |
| Electron 02 引导与连接       | Beta 已实现 | ChatGPT 登录、实时模型选择、只读 PCL2 发现和 LAN 确认     |
| Electron 03 配置、记忆与安全 | 开发中      | 可编辑伙伴配置、分层记忆、世界绑定、安全预设与本地诊断    |
| Electron 04 安装包与发布     | Beta 已发布 | 内置运行时的 NSIS 安装器、升级/卸载保护、校验和与发布门禁 |
| 本机 LAN Bridge              | beta.2 候选 | 官方认证 LAN 证明、当前实例组件管理与 Bridge 约束 Avatar  |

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

**R32.3 is a source preview.** WhiteLily joins a local Minecraft Java world as a companion. Ask her to guide you, mine, fish or plan a house in chat. Inspect her inventory and review building plans on the desktop.

This branch supports DeepSeek, ChatGPT and local Qwen3 8B. [Download Windows beta.5](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/windows-0.2.0-beta.5). Use Quick Start to add missing components to an existing Fabric instance or export a separate Modrinth pack. Both options install the desktop app. See the [setup guide](docs/quickstart.md) for details. Full components target Minecraft Java 1.21.5 with Fabric. Another 20 versions offer experimental chat where the world accepts the companion identity. Prism 12 detection is read-only. We verified the launcher process. In-game connection testing is pending.

**Ongoing conversations**　In-game checks have verified that WhiteLily can receive and reply to messages over multiple turns. You can ask follow-up questions or correct earlier details. She can still mix up speakers or directions, so check the plan before approving construction.

### Build and launch

Use Windows 11 x64, Git, Node.js 24+, npm 11+ and JDK 21. Point `JAVA_HOME` to JDK 21. Run these commands one at a time in PowerShell with internet access. If you already have this branch, start at `npm ci` in the repository root.

```powershell
git clone --single-branch --branch codex/companion-bridge-preview https://github.com/qingningmneg/whitelily-codex-minecraft-companion.git WhiteLily-R32
Set-Location WhiteLily-R32
npm ci
node node_modules/electron/install.js
.\subprojects\whitelily-avatar\gradlew.bat -p subprojects/whitelily-avatar :bridge-fabric:jar :stageMinecraftComponents --no-daemon --max-workers=1
npm run desktop:prepare
npm run desktop:dev
```

The last command starts the development app. Run it again from the repository root for subsequent launches. With a populated Gradle cache, `npm run minecraft-components:prepare` rebuilds game components offline.

Launch Minecraft Java 1.21.5 through PCL2. Game components need Fabric Loader 0.16.14 or later. For authenticated LAN, ore highlights or guided travel, install Bridge 0.4.0 and restart Minecraft. Start in a disposable world.

### First run of the development build

**Want to look around first?** Select **Open WhiteLily and set up later** on the first screen. You can explore the app and change local settings without signing in, entering a key or installing a local model. WhiteLily first checks that no connection or task is active. Deferring setup leaves the companion stopped and prevents automatic connection. In-game chat and tasks require completed setup and a game connection.

- When you are ready to connect, go to **Home** and select **Continue setup**. Follow the wizard to confirm the model, owner and local world.
- To switch providers or manage your DeepSeek key, open **Choose a model provider** from either **AI model** or **Settings** in the sidebar. Save the key before leaving the page. Unsaved key text is discarded. The **AI model** page hides the model list while a required key is missing or a restart is pending.

1. Under **Choose a model provider**, check **Using … now** and **Next launch uses …**. DeepSeek is the default. You can also select ChatGPT or local Qwen3 8B directly.
2. Prepare the provider as described below. If **Save choice** appears, select it and follow the restart prompt. Changing the active DeepSeek key also requires a restart. Saving leaves the current connection in place. Restarting disconnects the game session.
3. Once the desired provider appears as active, choose a model and confirm the owner's exact, case-sensitive Minecraft Java username. Start Minecraft Java 1.21.5 in PCL2, open a disposable single-player world to LAN, then review and confirm the local connection in WhiteLily.

| Provider                 | Access, charges and setup                                                                                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChatGPT (`openai`)       | Follow the browser sign-in prompt with a ChatGPT account that has Codex access. The account determines available models and usage limits. No OpenAI Platform API key is needed.   |
| DeepSeek (`deepseek`)    | Supply your own DeepSeek API key. DeepSeek bills API usage separately. Select **Save key** before saving the provider choice. No ChatGPT sign-in is needed.                       |
| Local Qwen3 8B (`local`) | Install the offline package below. Inference runs on your computer without a model account, key or cloud inference fees. If loading fails, WhiteLily stays offline for inference. |

The desktop app uses your saved provider first. Before you save a choice, you can set `WHITELILY_MODEL_PROVIDER` to one of the IDs in the table. WhiteLily can encrypt a DeepSeek key locally using Windows or read `DEEPSEEK_API_KEY` from the launch environment. A saved key takes precedence. Clearing it leaves the environment variable intact. Keep keys out of the repository, game chat and `config.toml`.

Existing selections named `deepseek-chat` and `deepseek-reasoner` both use `deepseek-flash`. Chat disables thinking and Reasoner enables it. You can keep your existing configuration.

#### Restarting after a change

- In packaged builds of this version and standalone development launches with a prebuilt renderer (`WHITELILY_BUILT_RENDERER=1`), select **Restart WhiteLily**. Set that variable only when launching the standalone app with the renderer already built.
- When using `npm run desktop:dev` or `npm run dev` in the desktop workspace, select **Quit and reopen manually**, wait for the development server to exit, then run the same command again. Closing the window may send the app to the tray. You can also quit from the tray.

#### Installing local Qwen3 8B

**The repository and desktop app ship without model weights.** Use Windows x64, a Vulkan-capable GPU and driver, and enough GPU and system memory for the model and its 32,768-token context. Allow at least 6 GB of free space on the destination drive in addition to your source files. Prepare a trusted offline source directory containing these items.

- `Qwen3-8B.gguf` (the [Qwen3 8B](https://ollama.com/library/qwen3:8b) model layer) and its `LICENSE-Qwen3`. The expected weight SHA-256 is `a3de86cd1c132c822487ededd47a324c50491393e6565cd14bafa40d0b8e686f`.
- A `node_modules` tree matching the pinned hashes for `node-llama-cpp` 3.22.4, `@node-llama-cpp/win-x64-vulkan` and their dependencies. The GGUF alone is insufficient.

Start the desktop app once to create its data directory, then quit from the tray. Run the following in PowerShell from the repository root and enter the absolute path to your offline source directory. The first argument is a **new** destination directory that must not already exist. The second is the required offline source directory.

```powershell
$source = Read-Host 'Absolute path to the offline source directory'
$target = Join-Path $env:LOCALAPPDATA 'WhiteLily\local-model'
node .\scripts\prepare-local-qwen.mjs "$target" "$source"
```

The script copies and verifies files offline. It never downloads dependencies or overwrites an existing directory. If setup fails, check the files, dependency versions, free space and destination path. Reopen WhiteLily and select **Local Qwen3 8B** after setup succeeds. The wizard checks for key files. Starting inference verifies the entire runtime, weights and GPU support.

#### Game and data safety

Game connections are limited to `127.0.0.1` on the same computer. With ChatGPT or DeepSeek, model requests can include chat, relevant memories, world state and tool results. All three providers use the same local safety checks. Intent classification has no action tools. Task permissions, budgets and confirmation rules govern execution. The owner can send `!stop` in game to stop the current task.

The current component pack contains Bridge, optional Avatar and Fabric API. It runs without GeckoLib. Official-auth LAN sessions require Bridge. Restart Minecraft after installing it. For the 3D model, install Bloom separately in the active client, restart Minecraft and select the built-in WhiteLily avatar. See `subprojects/whitelily-avatar/bloom-fabric/README.md` in the source tree.

### In-game examples

**Inventory and chests**　Click an item in the live inventory to see its description. Specify the item and count, for example `把2条熟鳕鱼放进最近的箱子` (put two cooked cod in the nearest chest).

**Tree cutting** Bridge 0.4.0 highlights selected logs in purple while confirmation is pending. Confirm the highlighted tree or cancel. Clearing leaves requires separate confirmation. [Bloom 1.2.0](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/codex/companion-bridge-preview/subprojects/whitelily-avatar/bloom-fabric/README.md) is optional.

Send `!stop` to stop the current task.

**Guided travel**　Stand near WhiteLily, release the movement keys and say `带我去村庄` (guide me to a village) or `带我出矿洞` (guide me out of the cave). Under **Settings → Game settings → Guiding and gathering**, choose **Fewest blocks mined**, **Fastest estimate** or **No block changes**. She estimates distance, digging and time on loaded terrain before leaving a cave. With no block changes allowed, she stops if she cannot find a safe exit. Press `T` for chat or `E` for inventory during travel. Move manually or say `松手` to let go.

- **Standard** travel safety allows bridging and asks before clearing dirt or stone. Reply `修路` to approve the marked work or `取消` to stop. **High** follows existing paths only. **Low** allows automatic bridging and clearing natural dirt or stone.
- Mining and tree cutting have separate switches for skipping confirmation. Both default to off and stay independent of travel safety. The mining instructions below assume the defaults.

**House preview**　Find a level clearing and say `设计一座简易木屋` (design a simple cabin). Open **House preview** on the desktop to rotate the model, inspect individual layers and check the site and materials. WhiteLily looks up style references in the public GrabCraft catalog and can also generate plans offline. Width and depth each range from 7 to 25 blocks, height from 6 to 20.

- Say `屋顶加天窗` to add a skylight or move and say `重新选址` to pick another site. If you have materials, give them to WhiteLily. Step outside the build area, review the latest plan and send `确认建造` on its own to start.
- Use `查看房子` to check progress, `停止建造` to pause and `继续建造` to recheck the site and resume. Cancel with `取消建房` to leave placed blocks intact. Each preview or pause gives you 20 minutes to confirm. Request a fresh plan after reconnecting.

**Building from scratch in Survival (experimental)**　In Survival tests, WhiteLily has gathered wood, prepared materials and built parts of a house. She asks the owner for separate approval in chat to place a crafting table, build an overnight shelter and dismantle it in daylight. Hazards during teardown or a change in weather can interrupt work. If the plan is still active, wait for clear weather and a safe area. Then say `继续建造` and review the new confirmation prompt. The full 700-block house has yet to pass an end-to-end build check.

- Supply materials and clear obstacles yourself. Work pauses when materials run out, upper layers are out of reach or the current action limit is reached. Survival testing covered a complete 7×7×6 cabin. Larger builds may need steps for access.

**Fishing and delivery**　Near open water, say `钓一条鱼交给我` (catch a fish for me) for a single cast. Without a rod, WhiteLily reports the missing ingredients. Craft one at a crafting table with three sticks and two pieces of string. She checks for a new catch, drops it for you and waits for pickup evidence before confirming delivery. Pufferfish and fish indistinguishable from existing stock stay in her inventory. Ask `为什么没完成？` after an interruption to hear what she could verify.

**Mining**　Try `只挖铁矿` (mine iron only). WhiteLily follows you and highlights up to 30 visible, reachable targets at a time. Reply `挖吧` to approve that batch. Each new batch needs fresh confirmation. If there is no suitable iron nearby, she keeps following you without switching ores. Say `停止挖矿` to stop. Ore drops go into her inventory when there is space. Any overflow stays on the ground.

Under **Settings → Game settings → Ore highlight duration**, set the time for the entire batch to light up. The slider runs from 0.3 to 5.0 seconds in 0.1-second steps and defaults to 2.4 seconds. Changes save automatically and apply to the next preview.

**Ore focus and pause**　With Minecraft Java 1.21.5 and Bridge 0.4.0, open **Settings → Game settings** and turn on **Show only selected ores** and **Pause during mining confirmation**. Both default to off. Pausing requires a local LAN world that you host, with only you and the verified companion present in the same dimension.

- These instructions use the default key bindings. With both options on, wait for the pause indicator. Look around in place and hold `V` to compare the terrain. With focus alone, hold `V` to see the ores while the world keeps running.
- With focus enabled, use `←` and `→` to inspect a block and its distance. Press `T` and send `dig this batch` to approve the **whole batch**. Press `Esc` during the review, send `cancel`, or wait 45 seconds to cancel.
- WhiteLily waits for normal simulation to resume before checking the targets and tools. If a hostile mob was detected during the pause, she stops mining. Mobs can attack immediately on resume. An ordinary purple highlight alone does not indicate a pause.

### Troubleshooting

| Symptom                       | What to check                                                                                                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No choice of provider         | Check that you opened the preview build. Save your choice in **AI model** and restart when prompted.                                                                                                                               |
| She never casts               | Check her inventory for a rod, her health and nearby threats. A cast needs at least four game actions, or eight with delivery. Walking over costs extra actions. These counts refer to game actions, separate from model requests. |
| Guided travel will not start  | Stand next to her on level ground. Close menus and release movement keys. Once moving, you can use `T` and `E`.                                                                                                                    |
| No highlights on iron ore     | Check Bridge and give her a stone, iron, diamond or netherite pickaxe. Step off the ore and expose its face. Avoid lava and fall hazards.                                                                                          |
| Building stalls after preview | Approve the latest plan with `确认建造` alone. After a pause, supply materials or steps and send `继续建造`. Request a new plan if you reconnected.                                                                                |

**Reporting a problem**　Preview the redacted diagnostics and save the archive locally. Review the archive before sharing it. Keep raw logs, game chat and credentials private.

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

- Immutable per-task hard caps are 128 tool calls, 256 block changes, 1,024 blocks of horizontal travel, 20 minutes, and 8 dangerous operations.
- TNT, lava, and destructive fire are always denied. Block changes inside spawn protection and attacks on protected targets are also denied. Threshold-crossing or consequential actions require owner confirmation.
- `!stop`, disconnect, world change, model unavailability, and process exit revoke current task authority and cancel later actions.
- Do not begin in a valuable save, near important builds, or on a production multiplayer server. Complete the [Windows smoke-test checklist](docs/windows-smoke-test.md) after every update.
- `config.toml`, `data/`, and `logs/` remain local and are ignored by Git. Never commit authentication files, API keys, launcher credentials, world saves, or personal paths.
- After migration, `whitelily.onboarding.v1` in browser storage holds only the wizard progress and language. WhiteLily stores each provider’s model preference separately on this computer. Browser storage, ordinary logs, and diagnostics must never include the owner username in plain text.
- WhiteLily does not control or modify PCL2 or scan other computers. Minecraft connections use `127.0.0.1` only. Cloud model requests go to the selected provider.
- ChatGPT has no Platform API-key fallback. Keep `allow_api_key_fallback` set to `false`. DeepSeek uses its own API key.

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

### Current runtime architecture

```text
Desktop app / PowerShell scripts / CLI
  └─ RuntimeFacade
      └─ WhiteLilyAppLifecycle
          ├─ CompanionService ── TaskController / TurnToolBudget
          ├─ local MCP ── constrained tool registry
          └─ Model provider (Codex app-server, DeepSeek or local Qwen3)
              ├─ intent thread (no action tools)
              └─ execution thread dynamic minecraft_* ── same constrained tool registry
                                                          └─ ActionExecutor ── SafetyEngine
                                                                                └─ MinecraftPort
                                                                                    └─ Mineflayer
                                                                                        └─ 127.0.0.1 Minecraft LAN world
```

`RuntimeFacade` exposes the stable `start()`, `stop(reason)`, `subscribe()`, and `snapshot()` boundary. Ordinary conversation and intent classification receive no action tools; only the execution thread for a validated task receives constrained dynamic Minecraft tools. Dynamic tools and the local MCP endpoint reuse the same registry, so trusted game snapshots, task leases, budgets, safety policy, and the action executor still check every request in layers before Mineflayer is called. See [runtime architecture](docs/runtime-architecture.md) for the full dependency direction and stop order.

PCL2 always remains under user control. WhiteLily does not launch, control, click, or modify PCL2; the current release only connects to a Minecraft world that the user manually opens to LAN.

<details>
<summary>Archive · Earlier builds, the unpublished beta.2 candidate and desktop plans</summary>

### Windows installer (unreleased v0.2.0-beta.2 candidate)

> **Release status: Public Beta candidate.** `v0.2.0-beta.2` is one Windows x64 EXE combining persistent model hot switching and Minecraft action-workspace repair. This candidate passed extraction inspection, clean Windows Sandbox installation, in-place beta.1 upgrade, workspace repair, data-preservation, uninstall, and reinstall checks. Real actions must still be accepted only in a confirmed disposable Minecraft Java 1.21.5 LAN world. The latest publicly released desktop build remains [`v0.2.0-beta.1`](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/releases/tag/v0.2.0-beta.1); beta.2 will not be published before its remaining gates pass.

Verify the SHA-256 using the [Windows installation guide](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/installation-windows.md), then read the [unsigned build and SmartScreen guide](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/smartscreen.md). The first Beta is unsigned, so Windows SmartScreen may report an unknown publisher. Do not disable system protection or run a file from another source or with a mismatched hash.

The installer bundles Electron, the WhiteLily child runtime, and an exact Codex CLI, so ordinary users do not need system Node.js, npm, Git, or Codex CLI. The beta.2 installer requires ChatGPT sign-in inside WhiteLily and has no Platform API-key fallback. You start and operate PCL2 yourself, use it to start Minecraft Java 1.21.5, and manually open a disposable world to LAN. WhiteLily does not launch, control, click, or modify PCL2 and only connects to Minecraft at `127.0.0.1` on the same computer.

Beta.2 also bundles fixed-hash WhiteLily Bridge, optional Avatar, Fabric API `0.128.2+1.21.5`, GeckoLib `5.1.0`, and licenses. Setup stores only a current-user component preference and never searches or modifies PCL2/Minecraft; only the desktop app installs components into the currently verified Fabric Loader `>=0.16.14`, Minecraft `1.21.5` instance. Bridge is required for official-auth LAN and Avatar depends on Bridge. Restart Minecraft after a component write; existing worlds remain unchanged. WhiteLily never reads launcher/Microsoft/game credentials or changes global authentication, `online-mode`, the whitelist, scoreboards/teams, or world data.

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

When you choose ChatGPT, availability and limits depend on your ChatGPT/Codex account and current product rules. WhiteLily uses the applicable shared usage or credits of the local signed-in session, does not promise unlimited or fixed usage, and does not fall back to separately billed Platform API keys. See the official [Codex pricing](https://learn.chatgpt.com/docs/pricing) and [authentication documentation](https://learn.chatgpt.com/docs/auth).

### Quick start for the v0.2.0-beta.2 installer

The following workflow applies to the `v0.2.0-beta.2` desktop installer, not the older v0.1.1 CLI ZIP. Read the [complete Windows 11 + PCL2 installation guide](https://github.com/qingningmneg/whitelily-codex-minecraft-companion/blob/main/docs/installation-windows.md) first. Validate every installation and update in a disposable world.

1. Complete the installation guide, then open the WhiteLily desktop app.
2. Sign in with ChatGPT inside WhiteLily and choose a model from the live catalog.
3. On the Owner identity step, enter the **exact** Minecraft Java username, including capitalization, and confirm it.
4. Open PCL2 yourself, start Minecraft Java 1.21.5, enter a disposable single-player world, and choose Open to LAN.
5. Return to WhiteLily, review the detected local LAN session, and confirm it. You do not need to copy the port manually.
6. To change the owner later, use WhiteLily Settings → Owner identity and confirm the change without disconnecting or reconnecting the bot.

A live owner change immediately revokes the old owner's command authority and cancels any active task authorized by that owner, so pending actions do not continue. WhiteLily, the Mineflayer connection, and the local Codex service remain connected. If the new owner is offline, the UI waits for the new owner and does not restore the old owner's authority.

#### Persistent model hot switching and action workspace

`v0.2.0-beta.2` combines both capabilities in the same installer; there is no separate model or action installer.

Open **AI model**, choose a model and reasoning effort from the current ChatGPT session's live catalog, then select **Apply model**.

A successful model switch stops the active task and revokes its pending actions without disconnecting the confirmed Minecraft LAN session. WhiteLily saves and displays the new selection only after the model is ready, and keeps using it after either the child runtime or desktop app restarts. If switching fails, the previous model selection and connection remain in place so you can retry.

On every start, WhiteLily verifies and, when necessary, atomically repairs `.codex/config.toml`, `AGENTS.md`, and `workspace-manifest.json` under `%LOCALAPPDATA%\WhiteLily\codex-workspace`. Stable recovery codes are `WORKSPACE_RESOURCE_INVALID`, `WORKSPACE_DEPLOY_FAILED`, and `WORKSPACE_ROLLBACK_FAILED`. Quit and retry first, then run the same beta.2 installer as a repair install; do not download scripts manually or add an API key to the workspace.

Known Beta limits: only same-machine `127.0.0.1` Minecraft Java 1.21.5 LAN worlds are supported; model catalog, latency, and usage limits depend on the ChatGPT/Codex account; actions are limited to the current constrained tool catalog and arbitrary requests are not guaranteed. Uninstall keeps `%LOCALAPPDATA%\WhiteLily` by default and deletes that exact data root only when the user explicitly chooses **Delete WhiteLily data**.

#### Advanced troubleshooting: manual owner configuration

Do not edit `owner_username` by hand during normal first-run setup or later owner changes. Only if WhiteLily cannot open the owner settings, the configuration is damaged, or support explicitly asks you to do so, stop WhiteLily, back up the local `config.toml`, and repair `owner_username` under `[minecraft]` so it exactly matches the Minecraft Java username, including capitalization. Reopen WhiteLily and validate the repair in a disposable world. Never share a configuration file containing the real username.

### Early desktop plans

These four Electron implementation plans replace the earlier Tauri/Rust/sidecar packaging direction. A capability in a development build is not a published release and does not promise a fixed delivery date.

| Stage                                    | Status              | Scope                                                                                            |
| ---------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------ |
| Electron 01 Desktop foundation           | Implemented in Beta | Electron main process, preload, renderer, tray, and managed runtime child                        |
| Electron 02 Onboarding and connection    | Implemented in Beta | ChatGPT sign-in, live model selection, read-only PCL2 discovery, and LAN confirmation            |
| Electron 03 Profiles, memory, and safety | In development      | Editable companion profiles, scoped memory, world binding, safety presets, and local diagnostics |
| Electron 04 Installer and release        | Published in Beta   | Bundled-runtime NSIS installer, upgrade/uninstall protection, checksums, and release gates       |
| Local LAN Bridge                         | beta.2 candidate    | Official-auth LAN proof, current-instance component management, and Bridge-bound Avatar identity |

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
