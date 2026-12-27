# 本机 Qwen3 双版本对照

这条路径用固定的 Qwen3 8B GGUF 权重，实际推理与两个版本的白百合进程都在本机。复用 `scripts/white-lily-dialogue-eval.ts` 的 60 组合成对话、动作模拟、修复流程和评分器。模型只能调用两个快照自带的模拟游戏工具。测试不连接真实游戏或模型服务。它不能预测 DeepSeek 的线上得分，也没有把 Qwen 设成桌面程序的新默认模型。

## 准备

使用 Node.js 24、Git、tar、Vulkan 和已安装项目依赖的开发机。评测机在 Windows 上使用 16 GiB 显存。单独建一个数据目录，在里面执行 `npm install --ignore-scripts --no-audit --save-exact node-llama-cpp@3.22.4`，使用随包发布的 Vulkan 库。在该目录放置名为 `Qwen3-8B.gguf` 的权重和随附许可。可以从 [Ollama 的 Qwen3 8B](https://ollama.com/library/qwen3:8b) 获取，使用的是模型层的文件。评测器会在加载前核验 SHA-256。

```text
a3de86cd1c132c822487ededd47a324c50491393e6565cd14bafa40d0b8e686f
```

## 运行

在仓库根目录执行，替换第一行的目录。为每次运行指定新的报告名。

```powershell
$models = 'D:/models/whitelily-test'
node --test tools/local-dialogue/qwen.test.mjs
node --import tsx tools/local-dialogue/runner.mjs --data $models --report data/pilot.json --filter 01,06,41 --base 008ff13 --candidate 8e053d1
node --import tsx tools/local-dialogue/runner.mjs --data $models --report data/local.json --base 008ff13 --candidate 8e053d1
```

`--filter` 选定的情境只跑一次。默认每组每版各跑三次，种子 1217 决定两个版本的先后顺序。每组重建游戏和记忆，清除模型上下文。并发 1，上下文长度 32768，温度 0，关闭思考，最多生成 1500 个 token。非工具回合限制 JSON，工具回合使用 Qwen3 工具模板。超出上下文时记录失败，不截去前文。

## 判读

- `complete` 只表示收齐所选样本。故障、超时、硬性错误与漏答仍在分母中。报告只记录版本、测量值和判分，不写模型输入、回复或工具参数。
- `faults` 记录本地传输异常，`interrupted` 可能由任务取消或超时产生。`turns[].injected` 表示原语料预设的故障。单轮时延包括应用端的判断与等待。
- 原评分器的 `controlled` 要求服务商返回带日期的单一版本号。本机模型身份按权重哈希核对，不添加日期，故 `controlled` 和 `mechanicalGate` 仍为 false。人工待评项不能按通过计分。
- 没有随机抽样或付费请求。模型输出仍可能受硬件和推理实现影响，报告中保留了引擎及脚本版本信息。
