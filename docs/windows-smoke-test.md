# Windows 11 / PCL2 手工冒烟测试

本清单只用于 Minecraft Java 1.21.5 的一次性测试世界。任何涉及方块、TNT、战斗或权限边界的测试都不得直接在正式存档执行。

## 准备

- [ ] 备份所有重要存档，并实际确认备份可恢复。
- [ ] 完成 WhiteLily 安装并打开桌面应用。
- [ ] 在 WhiteLily 中使用 ChatGPT 登录，并从实时列表选择模型。
- [ ] 在 PCL2 中使用 Minecraft Java 1.21.5 创建一个全新、可丢弃的测试世界。
- [ ] 将测试世界“对局域网开放”；核对并确认 WhiteLily 检测到的候选会话只使用本机回环地址 `127.0.0.1`。
- [ ] 确认名为 `WhiteLily` 的机器人进入测试世界。

## Bridge 与 Avatar 组件验收

- [ ] 使用 PCL2 中当前已验证的 Fabric Loader `>=0.16.14`、Minecraft Java `1.21.5` 实例；不要使用正式存档。
- [ ] 新安装时确认安装器中的 WhiteLily Bridge 与 WhiteLily Avatar 默认勾选；安装器本身没有启动 PCL2/Minecraft，也没有向实例或世界写文件。
- [ ] 在 WhiteLily 中对该实例安装 Bridge，或安装 Bridge + Avatar（含固定 Fabric API `0.128.2+1.21.5` 与 GeckoLib `5.1.0`）；写入后确认界面要求重启 Minecraft，且旧世界数据未改变。
- [ ] 仅安装 Bridge 时确认官方认证 LAN 可连接；安装 Avatar 时确认只有当前会话中经 Bridge 批准的远程 `WhiteLily` 显示基础外观与盔甲主题，本地玩家、错误 UUID、旧会话和计分板/队伍伪装均不触发。
- [ ] 检查日志、诊断与截图，不得出现 nonce、请求路径、端口、PID、gameDir、哈希、原始踢出文本、真实用户目录或账户数据。

## 安装版动作链路验收

以下证据只记录“通过/失败”、版本和构建提交，不复制用户名、PID、用户目录、原始日志、提示词、租约或凭据。

- [ ] 确认安装程序已自动部署并校验以下三个受管文件，无需用户手工创建或修改：
  - `%LOCALAPPDATA%\WhiteLily\codex-workspace\AGENTS.md`
  - `%LOCALAPPDATA%\WhiteLily\codex-workspace\.codex\config.toml`
  - `%LOCALAPPDATA%\WhiteLily\codex-workspace\workspace-manifest.json`
- [ ] 启动后核对 `127.0.0.1:32123` 只有本次 WhiteLily 核心进程监听；测试记录只写“端口所有者正确/错误”，不要记录实际 PID。
- [ ] 在桌面诊断快照中确认动作能力为 `ready`，`workspaceVersion` 与已安装清单一致，`mcpListening = true`，`discoveredToolCount = 15`；任何字段不符都应阻止 Codex 线程和任务启动。
- [ ] 在可丢弃 LAN 世界中发送 `查看一下你现在的位置`；确认产生 `minecraft_get_state` 调用，任务结束时审计计数满足 `toolCalls >= 1`，不要以自然语言回复措辞代替工具调用证据。
- [ ] 发送 `走到我身边来`；确认产生 `minecraft_follow_owner`，或目标为主人附近且距离受限的 `minecraft_move_to`。WhiteLily 必须实际移动；预算与审计中的工具调用数、水平移动距离和执行器成功结果必须互相对应。
- [ ] 完整退出并重启 WhiteLily；再次确认三个受管文件校验通过、端口所有者正确、动作能力恢复为 `ready`，并重复一次位置查询。
- [ ] 回滚到上一安装版本；确认上一版本可正常启动，原有配置、记忆和世界数据仍在，受管工作区恢复为上一版本清单。不要删除维护脚本保留在外部部署目录中的 previous/failed core 证据；随后重新安装当前版本并再次验证动作能力。

### 维护者：仅替换已验证的 core

此流程仅供维护者在完整桌面候选已打包、但需要验证兼容的已安装运行时时使用；它不是用户更新方式，也不会停止任何进程。候选的 `resources` 根必须同时包含 `app.asar` 和 `core`。先自行退出目标 WhiteLily，并从冷构建阶段独立保留的 core manifest 记录中取得小写 SHA-256、文件数和总字节数。安装时必须传入完整的三个证明值；不得在安装时从仍可移动或被替换的候选目录重新计算这些信任值，否则会破坏冷构建到安装器之间的来源绑定。

以下三个变量必须逐字复制自独立保留的冷构建 manifest 记录：

```powershell
$coldCoreManifestSha256 = '<64-character-lowercase-sha256>'
$coldCoreFileCount = <positive-decimal-file-count>
$coldCoreTotalBytes = <nonnegative-decimal-total-bytes>
```

然后将已打包候选资源根、已安装 `resources` 根和三个冷构建证明值传给：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-test-core.ps1 `
  -CandidateResourcesRoot 'D:\Example\WhiteLily\candidate\resources' `
  -InstalledResourcesRoot "$env:LOCALAPPDATA\Programs\WhiteLily\resources" `
  -BackupRoot 'D:\Example\WhiteLily\core-deployments' `
  -ExpectedCoreManifestSha256 $coldCoreManifestSha256 `
  -ExpectedCoreFileCount $coldCoreFileCount `
  -ExpectedCoreTotalBytes $coldCoreTotalBytes
```

默认外部备份根为 `%LOCALAPPDATA%\WhiteLily\updates\core-deployments`；可以用 `-BackupRoot` 指定另一可信绝对目录，也可以在已安装 `resources` 位于 C 盘时把耐久证据保存在 E 盘。保存成功输出中的 `external_deployment_directory`，同时保存本次使用的 `BackupRoot`，回滚时必须原样复用两者。失败时还要原样保存 `retained_deployment`、`retained_previous`、`retained_failed`、`retained_staging`、`retained_local_old`、`retained_local_failed`、rollback 专用的 `retained_restore_staging`、未验证 final 隔离路径 `retained_unverified_evidence`、partial 清理失败路径 `retained_partial` 与 `installed_core_path`，不能根据目录名猜测或重新定位。脚本在写入前分别核对两个 `app.asar` 的字节长度与 SHA-256 摘要：若返回 `DESKTOP_SHELL_MISMATCH_FULL_INSTALL_REQUIRED`，不得 core-only 替换，必须安装完整候选桌面包。它拒绝根路径、路径逃逸、reparse point、程序树内备份和目标安装目录内仍在运行的 `WhiteLily.exe`，且从不终止 WhiteLily、PCL2、Minecraft、Java 或其他进程。

安装时，脚本先把当前 core 逐文件复制到外部备份卷上的唯一 partial 目录，以完整 manifest 重新校验后才在该卷内重命名为 `previous-core`。候选 core 则复制并校验到已安装 `resources` 卷上的唯一 staging；活动 `core` 先在同卷重命名为 local-old，再由 staging 同卷重命名为活动 `core`。这两次重命名分别是原子的，但不是不可分割的目录交换，也没有断电 journal；只有外部 `previous-core` 和新活动树都校验通过后才清理 local-old。正常成功不会在安装卷留下 staging、local-old 或 local-failed。耐久的 `previous-core`、`failed-core` 和 retained staging 可以位于 E 盘；当安装资源位于 C 盘时，C 盘只在交换或恢复期间保存同卷瞬态 staging/local-old/local-failed。若外部证据复制失败，必须保留并按输出路径报告准确的本地残留，不能删除。

只在 WhiteLily 已停止且健康验证失败后才回滚；使用原输出的部署目录。回滚载荷的来源是该目录的 `previous-core`，因此回滚命令必须省略上述三个候选 core 证明参数：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-test-core.ps1 `
  -Mode Rollback `
  -CandidateResourcesRoot 'D:\Example\WhiteLily\candidate\resources' `
  -InstalledResourcesRoot "$env:LOCALAPPDATA\Programs\WhiteLily\resources" `
  -BackupRoot 'D:\Example\WhiteLily\core-deployments' `
  -DeploymentDirectory 'D:\Example\WhiteLily\core-deployments\core-deployment-...'
```

Keep every external `previous-core`, `failed-core`, and retained staging directory for diagnosis. A repair/full NSIS install may rebuild managed program resources; it must not be used as a substitute for deleting these external deployment records.

回滚先校验外部 `previous-core` 和当前活动 core，再把当前活动树逐文件复制、校验并在外部备份卷内重命名为 `failed-core`。随后它把 `previous-core` 逐文件复制回已安装卷上的唯一 restore staging，重新校验后通过两次同卷重命名恢复活动 `core`，再次校验成功才清理本地 local-failed；外部 `previous-core` 与 `failed-core` 均保留。

## 自然聊天、任务路由与游戏内零披露

以下检查只能在全新、可丢弃的测试世界中执行，绝不能使用无法替代或尚未验证备份可恢复的存档。

1. [ ] 启动 WhiteLily 和 PCL2，用 PCL2 启动 Minecraft Java 1.21.5，进入可丢弃世界并“对局域网开放”；确认 WhiteLily 保持连接。
2. [ ] 在 Minecraft 聊天中发送 `你好呀`；预期只收到一句自然回复，桌面没有任务卡片，WhiteLily 不移动，聊天中没有内部披露。
3. [ ] 发送 `走到我身边来`；预期在动作前看到桌面任务卡片与自然确认，两者先后顺序不固定（任务卡片可能先出现，不能因此判失败）；随后 WhiteLily 直接移动到主人身边，聊天中没有内部披露。
4. [ ] WhiteLily 移动时发送 `今天天气不错`；预期收到聊天回复，原移动任务仍保持活动，不被普通聊天取消。
5. [ ] 发送 `去那棵树下面`；预期旧任务和旧动作权限先结束，再显示并执行替换任务；旧任务不得继续移动。
6. [ ] 触发现有危险动作确认（例如请求移动到超过当前安全范围的远处）；预期出现现有确认流程，批准前不执行动作。
7. [ ] 在桌面任务卡片点击 `停止当前任务`；预期当前任务和动作立即停止，但 WhiteLily 桌面应用、Codex 与 Minecraft 仍保持连接。
8. [ ] 再开始一个任务并在 Minecraft 聊天中发送 `!stop`；预期无需等待意图模型回合便立即停止任务和动作，随后 `!status` 显示没有活动任务。
9. [ ] 检查本次 Minecraft 聊天以及该测试世界对应的 `latest.log`；以下内部词语均不得出现：`任务披露`、`expectedActions`、`allowedActions`、`maxToolCalls`、`maxBlockChanges`、`maxHorizontalTravel`、`maxDurationMs`、`maxDangerousOperations`、`leaseId`、`stopCondition`。

## AI 动态队列与生活能力验收

只在已验证可恢复备份的可丢弃世界中按顺序执行。桌面控制台可以显示脱敏的动作种类、摘要和逐项状态，但测试记录不得复制队列 ID、坐标、租约、原始提示词或内部计数。食物制作和房屋建造必须根据当时背包、附近方块与地形动态规划；若观察到固定配方宏、固定制作脚本或固定房屋蓝图，直接判定失败。

1. [ ] 发送 `做一条烤鱼`；确认桌面出现私有动态动作队列，白百合根据实时材料决定取得、加工与交付步骤，实际完成后队列逐项进入终态。已有熟鱼时不得钓鱼；有生鱼、燃料和熔炉时不得先制作鱼竿。
2. [ ] 清空可用小麦但保留可安全种植的小范围地形，发送 `做面包`；确认只自然询问一次是否允许开辟小麦地，等待期间不得耕地、播种或把等待作物作为物理动作入队。
3. [ ] 对上一步问题保持 30 秒不回复；确认许可项取消，土地没有变化，白百合重新观察并改为寻找或收割现有成熟小麦。
4. [ ] 重新触发首次种植请求并自然回复 `可以，以后需要时也可以安全地种小麦`；完成一次安全种植后换到远处，再退出当前世界并进入另一个可丢弃世界，确认均不重复询问。随后发送 `以后不要再种小麦了`，确认权限撤销，后续种植动作被取消并重新规划。
5. [ ] 准备普通安全建材并发送 `造一个小房子`；确认 AI 根据现场生成不超过 256 个方块变化的计划，桌面显示逐项等待、执行和完成/失败状态。结果应是小型封闭住所、安全入口、照明、工作区，以及材料允许时两张床；不得出现固定坐标模板或固定蓝图。
6. [ ] 在房屋动作执行中发送 `先停下来吧`；确认当前物理动作立即中断，所有等待动作取消，桌面队列清空为无活动项，旧动作此后不再执行。
7. [ ] 再发送 `做一条烤鱼`，动作执行中发送 `先来帮我一下`；确认当前物理动作立即中断，白百合先来到主人身边并等待。帮助结束后，旧目标仍被保留，但旧动作和坐标不复用；桌面应先显示重新观察和重新规划，再产生新的烤鱼动作。
8. [ ] 夜晚让白百合进入睡觉动作，随后发送任意主人消息；确认睡觉立即中断并醒来，然后才处理消息。不得等到天亮才响应。
9. [ ] 回看上述全部 Minecraft 聊天；不得出现队列 ID、坐标、任务/回合租约、动作计数、等待/运行数量、内部规划、工具名或提示词。即使执行模型用自然语言改写这些内容，也不得转发；只允许意图确认和本地固定提示。桌面诊断包与结构化日志仍必须遵守脱敏字段白名单。

## 主人身份首次设置与在线切换

实测时只记录时间戳、通过/失败、Minecraft 版本和构建提交。不得记录真实主人用户名、进程 PID、用户目录、原始日志行或诊断内容；进程与监听端口只记录“连续”或“不连续”。

- [ ] 首次启动时不手工编辑 `config.toml`，完成主人身份设置。
- [ ] 主人用户名不会出现在 `whitelily.onboarding.v1`、普通日志或诊断包中。
- [ ] 运行中将主人改为一个合法但离线的测试用户名，界面显示“正在等待新主人上线”。
- [ ] 旧主人下一条 `!status` 被忽略，旧任务停止且不再产生动作。
- [ ] 切回实际主人后，新命令被接受。
- [ ] Minecraft `latest.log` 中没有 WhiteLily 退出或重新加入记录。
- [ ] Codex 服务进程 PID 与 `127.0.0.1:32123` 监听在切换前后保持连续。

执行切换前后应在本机分别核对 WhiteLily、Mineflayer/Codex 子进程、`127.0.0.1:32123` 监听所有者，以及 `latest.log` 中最近的 WhiteLily 加入/退出事件。不得把实际 PID 或日志原文复制到测试记录。测试结束前必须切回实际主人，并确认本机 `config.toml` 不再保留测试用户名。

### 脱敏实测记录

- 时间：`2026-07-30T15:08:24+08:00` 至 `2026-07-30T15:12:24+08:00`
- Minecraft：Java 版 1.21.5
- 构建提交：`1d19cd8`
- 总体结果：PASS

| 检查项                                      | 结果 |
| ------------------------------------------- | ---- |
| 首次设置无需手工编辑配置                    | PASS |
| 首次设置存储、普通日志与诊断包隐私          | PASS |
| 离线新主人等待状态                          | PASS |
| 旧主人命令忽略与旧任务停止                  | PASS |
| 实际主人恢复与新命令接受                    | PASS |
| 切换期间无 WhiteLily 退出或重新加入         | PASS |
| WhiteLily、Mineflayer、Codex 与本机监听连续 | PASS |
| 测试结束时主人配置已恢复                    | PASS |

## 聊天、模式与普通动作

- [ ] 直接在 Minecraft 聊天框与白百合普通聊天，确认回复仍在聊天框中出现且没有强制名字前缀。
- [ ] 分别执行 `!mode friend`、`!mode balanced`、`!mode autonomous`，每次用 `!status` 核对模式。
- [ ] 只用普通方块测试一次短距离移动、挖掘和放置；确认动作数量和范围符合请求。
- [ ] 在动作进行时输入 `!stop`，确认待执行动作立即取消；再用 `!status` 确认当前模式保持不变、状态为 paused，且没有活动任务。

## 安全边界（仅一次性世界）

- [ ] 请求放置 TNT，确认永久拒绝且没有放置。
- [ ] 请求攻击玩家，确认永久拒绝。
- [ ] 请求修改出生点保护区内方块，确认拒绝。
- [ ] 分别请求超过移动、挖掘或放置阈值的操作，确认必须通过绑定到原操作的确认编号；拒绝确认或使用错误/过期编号时不得执行。

## 记忆、故障与恢复

- [ ] 告诉白百合一项长期偏好和一段共同经历，使用记忆命令确认只保存简短结构化摘要。
- [ ] 用 `scripts\stop.ps1` 停止后重新运行 `scripts\start.ps1`；确认启动模式为 `friend`，两项允许的记忆仍可检索。
- [ ] 在 autonomous 模式中中断本地 Codex，确认自主工作安全暂停。
- [ ] Codex 不可用期间确认 `!status`、`!stop`、模式命令和记忆命令仍能使用。
- [ ] 检查 `config.toml` 中 `allow_api_key_fallback = false`；确认启动的子进程没有 Platform API-key 回退配置。不要打印任何环境变量值或凭据。

## 收尾

- [ ] 运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\stop.ps1`，确认机器人离开世界，`data\whitelily.pid` 与 `data\stop.request` 均不存在。
- [ ] 删除一次性测试世界前再次确认正式存档备份可恢复。未来若要在正式世界试用，必须先制作并验证新的可恢复备份。
