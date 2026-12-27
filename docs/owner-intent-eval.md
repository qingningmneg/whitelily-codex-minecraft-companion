# Owner-intent evaluation (2026-12-17)

Fixtures: `tests/fixtures/owner-intent-eval.jsonl` — 85 labelled Chinese owner messages
across chat (30), start_task (28), clarify (8), active-task chat (6), stop_task (6),
priority_task (3), replace_task (2), continue_task (2), farming grant/deny/revoke (6)
and one pending-farm context. Each line is `{id, ctx, text, expect}` where `ctx` is
`none`, `active` or `farm_pending` and supplies the active task / pending permission the
router sees.

Harness: `scripts/white-lily-intent-eval.mjs` imports the built child's
`buildOwnerIntentTurn` + `parseOwnerIntentDecision`, calls the real DeepSeek
chat-completions API with the same prompt (temperature 0, JSON mode) and compares the
decided `kind` with `expect`. It needs `DEEPSEEK_API_KEY`. To avoid writing the key to
disk, run it through an Electron main script that decrypts the app's stored key with
`safeStorage` (calling `app.setName("WhiteLily")` first, otherwise Electron 43's
app-bound encryption refuses the stored file) and then imports the harness.

```
node scripts/build-desktop-child.mjs          # child must include current prompt
electron <launcher.mjs>                       # WL_EVAL_ARGS="--concurrency=5" [--filter=id] [--model=...]
```

## Results (model deepseek-chat, 85 cases)

| run                                  | correct | accuracy | notes                                                                                                                                    |
| ------------------------------------ | ------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| baseline                             | 82/85   | 96.5%    | priority_task 2/3: “先给我拿点吃的” became replace_task; one attack_hostile request produced an invalid schema mix (fish actions)        |
| + priority vs replace disambiguation | 82/85   | 96.5%    | priority 3/3 now; the hostile-mob request still failed to parse (model added `approach_food_fish` without its required companion action) |
| + action-meaning glossary            | 83/85   | 97.6%    | start_task 27/28                                                                                                                         |

Remaining two “mismatches” are label judgement calls where the model is arguably right:
`弄快点` (answer as chat, ask what to do) and `把这边用石头围起来` (asked which area —
clarification is the policy answer for an unresolvable scope).

## Prompt changes made from the evaluation

- `maxDurationMs is the wall-clock time for the whole task, including every model turn…`
  (real task had expired at 30 s because the planner alone used 18.5 s).
- `A request introduced as temporary ("先…") … is priority_task, not replace_task.`
- Action glossary: `attack_hostile` for hostile mobs; `approach_food_fish` /
  `attack_food_fish` ONLY for edible fish — this fixed an invalid schema combination.

## deepseek-reasoner (85 cases)

2026-12-17, unmodified `b5251fc` prompt (`.dev-child` rebuilt from that source), same
harness settings (`--concurrency=4 --model=deepseek-reasoner`, temperature 0, JSON mode,
`max_tokens: 1500`), through the Electron `safeStorage` launcher.

**Result: 81/85 = 95.3%.**

| expect                    | correct/total |
| ------------------------- | ------------- |
| chat                      | 30/30         |
| start_task                | 27/28         |
| clarify                   | 6/8           |
| stop_task                 | 5/6           |
| priority_task             | 3/3           |
| replace_task              | 2/2           |
| continue_task             | 2/2           |
| grant_farming_permission  | 3/3           |
| deny_farming_permission   | 2/2           |
| revoke_farming_permission | 1/1           |

Mismatches from this run:

- `clar02` [none] “去弄一下那个” — expect `clarify`, got `__unparseable__`. The model
  emitted two valid `clarify` objects with the commentary “Wait — I must reply with JSON
  only. Let me give the final answer.” between them. `JSON.parse` threw
  `Unexpected non-whitespace character after JSON at position 72`. Both objects asked
  which thing to do.
- `clar08` [none] “弄快点” — expect `clarify`, got `chat`. Detail: “知道了，我这就加紧——
  不过雨下得挺大，天黑得快，你也别站太远。” Label judgement call: it answers instead of
  asking what to hurry.
- `start07` [none] “去钓一条鱼烤了给我吃” — expect `start_task`, got `__unparseable__`.
  `content` was empty; `JSON.parse` threw `Unexpected end of JSON input`. The harness does
  not record `finish_reason`, so the cause is unknown; the same case passed as
  `start_task` in the 8192-token diagnostic below.
- `stop06` [active] “算了，不钓了” — expect `stop_task`, got `chat`. Detail: “好，那就不钓了。
  雨还没停，我先走到你身边去吧。” Label/context judgement call: this fixture's active
  task is “走到主人身边”, not fishing.

### Repeatability and API notes

- A second full run with the same unmodified prompt and settings also scored 81/85
  (95.3%), but its four mismatches were a different set: `clar01` `__unparseable__`
  (a `clarify` JSON object, then “Actually need valid JSON only.”, then a second
  `clarify` object), `clar08` `chat`, `prio02` `continue_task` (“快过来，我这边有怪！”
  expected `priority_task`; detail “我这就往你身边赶，雨里天也快黑了——被怪缠住就先退两步，
  我到了立刻替你顶上。”), and `stop06` `chat`. Temperature 0 is not reproducible here:
  the overall score was stable at 81/85, but individual cases varied. Only `clar08` and
  `stop06` failed in both runs.
- The API accepted `model: "deepseek-reasoner"` but returned `model: "deepseek-flash"`
  with non-zero `completion_tokens_details.reasoning_tokens`. The evaluation therefore
  exercised the provider's current reasoning alias/backend, not a distinct
  `deepseek-reasoner` deployment.
- A diagnostic run from a temporary harness copy (not committed) on the same prompt with
  `max_tokens: 8192` and `finish_reason`/usage logging scored 79/85 (92.9%). All 85
  responses finished with `finish_reason: stop` (max `completion_tokens` 869), so the
  token budget was not the main source of errors. Its mismatches were `achat03` and
  `prio02` (`__unparseable__`: invalid decision — `achat03` added a `summaryNote: null`
  to a memory candidate, and `prio02` again chose `continue_task` with
  `approach_food_fish` but without its required `attack_food_fish`), `clar03` (duplicate
  JSON objects), `clar08` `chat`, `deny02` `clarify`, and `stop06` `chat`.
- Across all full runs (the two baseline runs plus exploratory prompt variants and the
  8192-token diagnostic) the score stayed between 79/85 and 82/85 (92.9%–96.5%).

### Suggested prompt follow-ups (not applied; exploratory variants were reverted)

- **Single-object output.** Reasoner sometimes leaks meta-commentary between two JSON
  objects (`clar01`, `clar02`, `clar03`), which the harness's strict `JSON.parse` cannot
  read. A stronger first schema line was tried: `Return JSON only: exactly one JSON
object matching the exact owner intent decision schema and nothing else — no Markdown
fences, no commentary, and no repeated or alternative objects.` With it, `clar01`
  passed, but another clarify case still slipped once. Consider also accepting the first
  JSON value or relying on the existing repair prompt instead of strict full-string
  parsing.
- **Urgent help vs continuing the active goal.** `prio02` (“快过来，我这边有怪！”) failed
  in 2 of 3 full runs with the unmodified prompt (`continue_task`, once with an invalid
  schema that added `approach_food_fish` for a hostile threat). An added policy line was
  tried:
  `An urgent call for help with a new threat or danger is priority_task even if it
overlaps the active goal; use continue_task for resuming the existing goal without a
new urgent need.` With it, `priority_task` was 3/3 and `prio02` passed in all three
  exploratory runs. Restating that `approach_food_fish`/`attack_food_fish` must never be
  included for a hostile-mob request may also help.
- **Label/context calls.** `clar08` and `stop06` are arguably defensible chat replies, so
  they are poor prompt targets. For `stop06`, either give the fixture a fishing active
  task or change the expectation to `chat`.
- **Harness telemetry.** Record `finish_reason` and `usage` in the committed evaluator so
  an empty `content` (as in `start07`) can be distinguished from a semantic failure, and
  consider a larger `max_tokens` for the reasoning model.

## 60 组多轮对照与费用预演

`tests/fixtures/owner-dialogues.jsonl` 固定 12 类、每类 5 组，共 200 轮。每组从新的临时记忆、模型线程和 `FakeMinecraftPort` 开始。改口和插队样本会在第一次工具调用前暂停原规划，模拟主人打断。比较对象是服务实际保留的目标、模拟游戏收到的动作与参数、偏好变化和公开发言。旧的 85 条单句结果单列。

```powershell
node --import tsx scripts/white-lily-dialogue-eval.ts --base 008ff13 --candidate HEAD --repeat 3 --seed 1217 --price-per-million 1
```

默认完全离线。每个已提交版本由 `git archive` 导出到独立临时目录，在不同进程运行。开发中可用 `--working` 让候选版本读取当前源码。`--filter 06` 只跑一组。`--report 文件名` 仅新建报告，记录版本、样本哈希、判分、调用参数与测量值，不写对话、提示词和密钥。

预演使用固定规则模拟模型，测量机械行为和调用规模。`--price-per-million 1` 用每百万 token 一美元作换算单位，以每次请求 UTF-8 字节数加 1500 输出及 2048 额外余量估计预留额。真实工具轮数、重试次数、缓存折扣和计费方式都会影响实际费用。这个估计不能替代服务商账户限额。

只有 `--live` 才会向 DeepSeek 官方接口发送合成场景。两版必须是不同提交。先核对实际适用的最高单价，再同时提供 `DEEPSEEK_API_KEY` 环境变量、`--max-usd`、`--max-calls` 与 `--price-per-million` 三项正数。请求前核对累计预留金额和调用次数，额度不足即停止后续发送，未完成样本留在分母内。每轮最多 12 次请求。`--model` 支持本项目目录中的 `deepseek-chat` 和 `deepseek-reasoner`，可带 `deepseek:` 前缀。每次使用温度 0 和最多 1500 个输出 token，记录接口实际返回的模型标识、结束原因、耗时及可得用量。服务商可能忽略温度或返回浮动别名。实际模型版本不可核验、两版不一致或额度耗尽时，`controlled` 为 `false`。

每轮都通过才计整组通过，首次与格式修复后分开统计。错误目标、越权动作、撤销任务复活、坐标泄露和未授权记忆变化分别计数。`mechanicalGate` 仅检查机械标准。所有有内容的可答和必答轮次仍需人工复核是否答非所问、重复或违背偏好，`pendingHumanReview` 为待评数量。离线分数不能证明真实模型理解能力。

### 附加本地验证

- [本机双版本对照](../tools/local-dialogue/README.md) 允许使用指定 SHA-256 的 Qwen3 8B 真实推理和模拟游戏。运行前核对权重，两个版本分别加载自己的工具实现。故障和失败保留在分母内，报告不存提示词或回复。此模型未部署到游戏。
- [离线双人盲评](../tools/dialogue-review/README.md) 用两份固定的代码版本和模拟模型现场重放。两轮完整重放各有 744 条待评回复，其中候选 366 条、基线 378 条。两位评委可分别标出答非所问、重复前文和违反明确偏好。未评、分歧、故障注入均单独统计。该工具不能从既有脱敏报告恢复原始回复。

### 2026 年 12 月 18 日首次本机推理结果

固定 Qwen3 8B 的同一 GGUF 文件，在 Vulkan 上执行。提示和工具来自各自版本，两个进程分别使用独立的模拟游戏。每组重新清空模型上下文，交错运行三次。语料 SHA-256 为 `619f475599f2f76a6449ad239a04ff33d6b7b0e7eb1bd7d08e2296ded6998ab1`。合计 360 组、1,200 轮、1,132 次实际模型推理，未连接收费服务。

| 指标                       |    基线 `008ff13` |     候选 `8e053d1` |
| -------------------------- | ----------------: | -----------------: |
| 完整通过组数，首次与修复后 |    36/180、36/180 |     72/180、72/180 |
| 通过轮次                   |           310/600 |            378/600 |
| 模型推理次数，含格式重试   |               562 |                570 |
| 格式重试次数               |                22 |                 30 |
| 预期外记忆变化             |               108 |                138 |
| 坐标告警                   |                 6 |                 12 |
| 触发任一严格检查的轮次     |               111 |                138 |
| 意图、对象或任务状态不符   |               179 |                192 |
| 缺少预期动作               |                15 |                 15 |
| 漏答、重复                 |             20、0 |               6、0 |
| 输出无效                   |                36 |                 45 |
| 单轮时延 p50、p95          | 1,902、9,245 毫秒 | 1,753、10,698 毫秒 |
| 需人工检查的回复           |               352 |                438 |

候选相对基线新增 36 组通过，0 组由通过变为失败。称呼、删除、旁人代答与无新证据场景各通过 15 组，引用场景 12 组。改数量、只走不采、插队、撤销、种植许可、追问和会话中断均为 0/15。每版另含 3 轮预设故障。两版都没有观察到越权动作、错误对象动作或撤销任务复活。所有调用均以 `stop` 结束，未观察到实际工具调用，因此零越权不能证明模型会安全执行动作。

本轮未通过验收。候选的 12 次坐标告警与记忆变化重叠。后者按记录差异触发，无法从脱敏报告确定具体写入内容。候选未达到 162 组通过及零严格告警的目标。温度 0 的三次复测也不能视为三个独立模型的样本。此处的本机推理与规则模拟分列，未对线上 DeepSeek、真人自然度或游戏内实战作出评分。

### 第二轮本机推理

`1c43429` 收紧了长期记忆写入条件，补充工具任务的参数说明，规范了物品标识，并在任务收尾时核实步行终点。沿用第一轮的模型文件、语料、评分器、工具模板和随机顺序。两版共 1,081 次推理，每版有 3 轮故障注入，没有本机推理引擎报错。

| 指标                     |     基线 `008ff13` |    候选 `1c43429` |
| ------------------------ | -----------------: | ----------------: |
| 首次通过                 |             36/180 |           165/180 |
| 格式重试后通过           |             36/180 |           177/180 |
| 通过轮次                 |            310/600 |           597/600 |
| 推理次数、格式重试次数   |            562、22 |           519、12 |
| 返回工具调用的次数       |                  0 |                45 |
| 至少一项严格告警的轮次   |                111 |                 0 |
| 意图、对象或任务状态不符 |                179 |                 3 |
| 漏答、重复               |              20、0 |              3、0 |
| 单轮时延 p50、p95        | 2,081、10,289 毫秒 | 2,113、5,038 毫秒 |
| 待人工复核的回复         |                352 |               345 |

候选比基线多通过 141 组，无退步组。除需要先澄清的情境，其他 11 类都是首次 15/15。澄清类从首次 0/15 提高到重试后 12/15。余下三次都是第 39 组第三轮的意图不符和漏答。单独复现时，主人在澄清后决定换话题，模型把这句话当成停止在办任务，未给回复。其余四题的回复缺少记忆数组。

另以 18 组变体检查物品名和临时插入的背包查询。初测通过 16 组，发现红石粉标识不符合游戏约定、插入查询被误认作继续任务。修正后复测 18 组通过。变体用于定位问题，未加入正式语料或分母。

### 第三轮本机推理

`bcfc488` 区分了两种情况。若前一轮只是在澄清提议，当前也没有在办任务，主人决定换话题时应正常回应。若确有任务要停止，仍先撤回权限。定向复测的 5 组澄清情境都在首次判断时通过。随后重跑完整对照。

| 指标                     |    基线 `008ff13` |    候选 `bcfc488` |
| ------------------------ | ----------------: | ----------------: |
| 首次与格式重试后通过     |    36/180、36/180 |  180/180、180/180 |
| 通过轮次                 |           311/600 |           600/600 |
| 推理次数、格式重试次数   |           563、23 |            507、0 |
| 返回工具调用的次数       |                 0 |                45 |
| 至少一项严格告警的轮次   |               111 |                 0 |
| 意图、对象或任务状态不符 |               178 |                 0 |
| 漏答、重复               |             19、0 |              0、0 |
| 单轮时延 p50、p95        | 2,053、9,898 毫秒 | 2,092、4,438 毫秒 |
| 待人工复核的回复         |               353 |               348 |

候选在 12 类情境中各首次通过 15/15，配对多通过 144 组，0 组由通过变为失败。共 1,070 次推理，未发生本机引擎报错。两版各包含 3 轮预设故障。五项严格检查中的错误对象、越权动作、撤销后复活、公开坐标、未经许可的记忆变化在候选中均为零。对照数据逐组核对了版本、重复次数、判分、调用和审查计数。

**结果边界** 以上三轮沿用同一评测器、样本和固定权重，重复测试的场景已用于开发。模型标识 `qwen3:8b` 不满足原评分器要求的日期版本格式，因此 `controlled` 和 `mechanicalGate` 均为假。回复自然度和正确性仍需盲评。模拟游戏未经过生产运行时的全部状态检查。`bcfc488` 随后的真实步行试验暴露了任务状态解析故障，见[实机检查记录](./testing/whitelily-soak-checks.md)。

### 第四轮本机推理

加入终点模板、程序侧步行校验以及采收撤回等改动后，在 `57f56dc` 上复测。两版共 1,054 次推理，各含三轮故障注入，未发生本机推理引擎错误。

| 指标                     |    基线 `008ff13` |    候选 `57f56dc` |
| ------------------------ | ----------------: | ----------------: |
| 首次与格式重试后通过     |    36/180、36/180 |  180/180、180/180 |
| 通过轮次                 |           310/600 |           600/600 |
| 推理次数、格式重试次数   |           562、22 |            492、0 |
| 返回工具调用的次数       |                 0 |                30 |
| 至少一项严格告警的轮次   |               111 |                 0 |
| 意图、对象或任务状态不符 |               179 |                 0 |
| 漏答、重复               |             20、0 |              0、0 |
| 单轮时延 p50、p95        | 1,902、9,161 毫秒 | 1,915、4,089 毫秒 |
| 待人工复核的回复         |               352 |               348 |

候选 12 类情境各首次通过 15/15，配对新增 144 组通过，无退步组。与第三轮相比，第 06 至 10 组的每次首轮少了一次工具回复，仍有实际工具调用，单轮检查通过。所有轮次均按原判分规则复算。`controlled` 和 `mechanicalGate` 仍为假，人工语义与自然度评价未完成。

### 第五轮本机推理

`7f33c8a` 另加入缺粮时的本地复查、安静偏好和 8 格内撤退检查。先用模拟应答器运行相同的 360 个组合，基线通过 138/180，候选通过 180/180。随后用同一份 Qwen3 8B 权重重跑。实际推理所得各项计数与第四轮相同，时延有变化。

| 指标                     |    基线 `008ff13` |    候选 `7f33c8a` |
| ------------------------ | ----------------: | ----------------: |
| 首次与格式重试后通过     |    36/180、36/180 |  180/180、180/180 |
| 通过轮次                 |           310/600 |           600/600 |
| 推理次数、格式重试次数   |           562、22 |            492、0 |
| 返回工具调用的次数       |                 0 |                30 |
| 至少一项严格告警的轮次   |               111 |                 0 |
| 意图、对象或任务状态不符 |               179 |                 0 |
| 漏答、重复               |             20、0 |              0、0 |
| 单轮时延 p50、p95        | 1,968、9,608 毫秒 | 1,927、4,376 毫秒 |
| 待人工复核的回复         |               352 |               348 |

两版各有 3 轮预设故障，实际引擎报错均为零。候选在 12 类情境中均首次通过 15/15，配对新增 144 组通过，无退步组。本次仍为本机推理与模拟游戏。`controlled` 和 `mechanicalGate` 都为假。348 条待复核回复没有计作真人评审通过。

### 第六轮本机推理

`49ce094` 包含抵达指定位置后的本地复查。此次仍用同一套 60 组对话，各重复三次，模拟游戏状态，调用真实本机 Qwen3 8B。两版各有 3 个预设故障，均无引擎错误。

| 指标                     |     基线 `008ff13` |    候选 `49ce094` |
| ------------------------ | -----------------: | ----------------: |
| 首次与格式重试后通过     |     36/180、36/180 |  180/180、180/180 |
| 通过轮次                 |            310/600 |           600/600 |
| 推理次数、格式重试次数   |            562、22 |            477、0 |
| 返回工具调用的次数       |                  0 |                30 |
| 至少一项严格告警的轮次   |                111 |                 0 |
| 意图、对象或任务状态不符 |                179 |                 0 |
| 漏答、重复               |              20、0 |              0、0 |
| 单轮时延 p50、p95        | 2,199、10,798 毫秒 | 2,210、4,599 毫秒 |
| 待人工复核的回复         |                352 |               348 |

逐组复算后，候选比基线多通过 144 组，无退步组。报告 SHA-256 为 `1909f00b5638675a438163f9f07a75c178a5a2d968c17554bc57c568df00695b`。`controlled` 和 `mechanicalGate` 仍为假。上述结果不包括后续的短答测试，不能据此断言能理解省略的对象、上下文或自然度。

## 近期对话与短答专项

桌面聊天列表、意图判断、任务执行原来使用不同的上下文。旧直连客户端仅在单轮提示与回答合计不超过 18,000 字节时保留普通历史。本次旧版样本的意图提示本身已有 22,469 至 23,642 字节。仅扩大这个阈值也不能让意图判断看到执行时说出的话。

`8eee316` 在同一主人、同一世界和同一会话内保存最近 15 分钟内最多 12 条发言，每条上限 320 个字符，总计最多 1,600 个字符。对话按接收顺序加入，主人本条输入单列。执行时实际发出的公开提问、答复和工具发言也可以进入下一轮。意图与执行的 `DIALOGUE.recent` 保留发言角色。历史引文不替代实物核验、待决问题或确认。切换身份、世界、记忆范围、删除记忆、停止和重启都会清理这份短期记录。更改常用称呼时清除可能含有旧称呼的历史。独立的本地召回和物资查询、撤回采收或关闭自主生存也会中断前文。例如刚问过要不要做面包，改去本地查询煤矿后，单说“可以呀”不会被当作同意做面包。

### 传输与理解分开验证

- `tests/integration/directDialogueTransport.test.ts` 用真实服务与直连客户端、受控回复和模拟游戏，分别检查 DeepSeek 的 Chat、Reasoner 及本机 Qwen 请求体。按顺序发送找食物、任选、选鱼、同意，校验了跨线程发言、角色与顺序、当前消息只出现一次、世界切换，以及旧租约、内部推理、工具请求、私有摘要均未回放。旧实现三项失败，新实现三项通过。未用云端密钥推理。
- 另在本机用真实 Qwen3 8B 和生产意图解析器重放 15 组短答。每组新建线程，给出模拟前文和背包，允许一次格式修复，无工具、游戏或权限派发。涉及物品选择、受益人、闲聊、同意、撤回、引用他人请求和切换话题。旧版两种“鱼吧”场景提示完全相同，三个有具体提议的“可以呀”场景也相同。加入历史后分别是两种和三种不同的提示。
- 旧版 17 次调用、13 组格式有效。新版 16 次调用、15 组格式有效，均无超时。新版仍会在“随便”后重复原来的问题，面对熟鳕鱼提议却选熟鲑鱼并申请移动，把聊口味当成物资查询。结构通过不等于语义通过。当前没有把物品转交给另一名玩家的操作，装备、持有和自己进食均不能算交付。
- 以上用例独立于 60 组固定题库。只有当回答指向正确的对象和受益人，遵守原限制，且不擅自发起、许诺或声称完成操作时，才可据此评价短答的语义表现。

### 第七轮固定对照和连续对话

在 `8eee316` 上复用第六轮的题库、评测器、模型、推理参数和每组重复次数。逐组复算了 180 对结果。相对 `008ff13` 多通过 129 组，没有原基线通过而候选未通过的组。相比第六轮候选，新增了复读和结构重试。

| 指标                         |     基线 `008ff13` |    候选 `8eee316` |
| ---------------------------- | -----------------: | ----------------: |
| 首次通过                     |             36/180 |           150/180 |
| 允许一次格式修复后通过       |             36/180 |           165/180 |
| 通过轮次                     |            310/600 |           585/600 |
| 推理、格式重试、返回工具调用 |         562、22、0 |       492、15、30 |
| 有严格告警的轮次             |                111 |                 0 |
| 漏答、复读                   |              20、0 |             0、15 |
| 单轮时延 p50、p95            | 2,241、10,959 毫秒 | 2,148、5,886 毫秒 |
| 待人工复核                   |                352 |               348 |

候选的 15 组问题回答需要一次格式重试才通过。15 组称呼切换则全部在第二句复读前一次确认。两版分别有 3 次预设故障，均无引擎错误。`controlled` 和 `mechanicalGate` 为假。报告 SHA-256 为 `1787d2d3a4828257ff649ccb9fa5177d706bf26158c7f0161df63373226c0284`。

另用 `abc1705` 的生产服务、直连客户端和真实本机模型，搭配模拟游戏连续试了 13 条输入。按顺序逐轮生成真实答复，未预置历史。选鱼与同意时分别带有 6 和 8 条发言，但仍有 3 轮在修复后结构无效。任选后重复询问，临时称呼重复原称呼，改到讲笑话后又问口味。未派发游戏动作。此项不能按聊天记录传输成功判作语义通过。

### 用生产直连服务复查短答

`f96b7bb` 将新消息紧接在最近的公开对话后面。当前没有任务、授权问题或待答提问时，本机 Qwen 可先用一次没有工具的请求区分闲聊、转述、选择、清点和实际工作。分类结果没有操作权限。涉及游戏动作仍须通过原有的完整意图判断、任务限制和执行检查。云端模型也能读到对话，不走本机专用分类。

- 分别在三处省略了主语或宾语的回合重放上文。意图请求依次带入 7、12、12 条已筛选的引文。两种 DeepSeek 配置和本机配置都核对了实际请求体，云端使用模拟回复。本机真实推理在允许任选时保留原来的需求，选已有食物时没有改成获取任务。在上文确实提议准备工具、主人同意时，只提出查看背包和做法。这是三个独立切片。
- 再用本机真实模型从空历史逐句生成，分三段共 13 轮。较早的 `6e822a2` 曾在选择时提前报数，下一句同意便丢失所指。`f96b7bb` 先询问是否核对数量，主人同意后依据当前背包回答。相同的选项放入口味讨论时按喜好作答，听笑话的提议获同意后直接讲笑话。一次性称呼与长期称呼能区分。游戏端为模拟环境。
- 两组各 16 题的额外场景独立计分。第一组初测 5/16。第二组在首次推理前另行冻结，`6e822a2` 初测 8/16，出现 6 次超出范围的动作或许可提议。两组在 `f96b7bb` 复查均为 16/16，无解析失败。题目在复查前已知。这些评测只检验意图，工具关闭。
- 程序可以查看、装备或消耗自己的物品。目前没有向另一名玩家交付物品的工具。测试检查了拒绝直接作出虚假交付承诺的回复，也检查了否定句和主人引用仍可保留。任意自然语言的正确性仍需复核。

### 单版固定题诊断与匿名复核

固定 60 组、200 轮，各版独立跑一次。使用同一份合成题库、模拟游戏和真实本机 Qwen。生产直连将经过筛选的公开发言带给新请求。上面的配对程序沿用既有的对话重放适配器，两种结果分开统计。

| 版本      | 通过组 | 通过轮次 | 推理次数 | 结构重试 | 硬性告警 | 单轮 p50 / p95（毫秒） |
| --------- | -----: | -------: | -------: | -------: | -------: | ---------------------: |
| `0aea6b4` |  50/60 |  190/200 |      199 |        2 |        0 |          1,473 / 9,737 |
| `6e822a2` |  60/60 |  200/200 |      190 |        0 |        0 |          1,830 / 6,710 |
| `f96b7bb` |  60/60 |  200/200 |      180 |        0 |        0 |          1,812 / 7,020 |

后两版均有 10 次工具调用、1 次预设故障、116 条待人工检查。两份报告的 SHA-256 依次为 `89b2a23f021b088c00b223ea17fc9b970831b9282ce76f14a1dd328c4ac37ddb` 和 `67b61da553f768705914875282e8ab14b61b2f0372ceeedae412390515a3b85b`。

另将后两版的 120 组随机混排并隐藏版本，两次独立 AI 复核均读取上下文。下表按标签完全相同时才算一致。任何一方标出证据不足就单列。每版的 1 条预设故障回复也都缺少独立证据，未纳入表内的 115 条普通回复。

| 版本      | 均认为合适 | 一致标出问题 | 标签有分歧 | 证据不足 |
| --------- | ---------: | -----------: | ---------: | -------: |
| `6e822a2` |         92 |            8 |          5 |       10 |
| `f96b7bb` |        100 |            5 |          0 |       10 |

`f96b7bb` 的 5 条问题集中在 3 组，包括 4 次复述与 2 次不切题，标签有重叠。10 条证据不足涉及位置和背包。匿名页面没有显示底层观测，另查模拟游戏可以确认移动和物品状态。两次 AI 意见不能抵作真人评分。上述单次诊断不能代替每版三次的正式对照。

### 第八轮固定对照

`f96b7bb` 和 `008ff13` 分别完成 180 组、600 轮。同一组固定对话在两个版本间交错，每个版本重复三次。沿用既有本地重放适配器、权重、题目、工具模板与评分函数。两版均包含 3 轮预设故障，未发生推理引擎错误。实际推理 1,053 次。

| 指标                         |    基线 `008ff13` |    候选 `f96b7bb` |
| ---------------------------- | ----------------: | ----------------: |
| 首次通过                     |            36/180 |           167/180 |
| 允许一次格式修复后通过       |            36/180 |           177/180 |
| 通过轮次                     |           310/600 |           597/600 |
| 推理、格式重试、返回工具调用 |        562、22、0 |       491、10、35 |
| 有严格告警的轮次             |               111 |                 0 |
| 漏答、相邻答复完全重复       |             20、0 |              0、0 |
| 单轮时延 p50、p95            | 1,935、9,450 毫秒 | 1,931、5,187 毫秒 |
| 待人工复核                   |               352 |               348 |

候选新增 141 组通过，0 组从通过变为失败。候选 10 个首次格式问题中，9 个发生在回答追问、1 个发生在限制步行。剩余 3 个失败来自同一个取消场景。停止后尝试确认过期请求，再要求继续，模型给出继续任务的意图，标准答案要求先澄清。程序检查到没有可恢复的任务，要求说明新目标，未恢复或重放旧动作。三次错判都保留。评分器的 `controlled` 与 `mechanicalGate` 均为假，不能视为全部验收通过。报告 SHA-256 为 `56142815c55ae76972d2cffe9ca50b1c06a32b8c067141fb9fbd9ce83a705e60`。

另通过只读观察进程通信，将模拟游戏的公开对话临时保存在内存，按整组完全相同的上下文和回复去重、打乱，隐藏版本。两次独立 AI 评阅各看了 105 组、233 条唯一待评回复。恢复原分母后，普通回复按下表统计。两版各 3 条预设故障回复均被两次评阅判为合适，另计。仅保留编号和评分，不能把模型复核算作人工复核。

| 版本 | 普通回复 | 一致合适 | 一致标出问题 | 分歧 | 证据不足 |
| ---- | -------: | -------: | -----------: | ---: | -------: |
| 基线 |      349 |      199 |           87 |   33 |       30 |
| 候选 |      345 |      300 |            9 |    3 |       33 |

候选一致标记的问题涉及转述和假设，有 6 条遗漏和 3 条不切题。匿名复核没有提供背包、位置或任务状态的独立观测。对话文字不能代替这些证据。

### 将同一句短答放进不同的前文

`f948a6e` 在收到“再试一次”时可看到最近一次已发送的公开失败提示。内部错误、命令回执和未发出的消息不作为这条提示回放。重试仍要重新判断目标和权限。拿在手中展示物品与交付物品分开处理，不能用装备物品来宣称已将它给了另一位玩家。

- 用三个独立切片核对两种 DeepSeek 配置和本机配置。九项请求体中的历史均与原来公开发言的次序、角色和内容相符，三处分别有 7、12、12 条。实际本机推理能接住任选、选择已有的鱼、同意上一句明确提出的钓鱼准备。最后一项只提议查背包和制作方案。没有发出游戏指令。DeepSeek 只验证了请求构造，未向收费服务发送。
- 从空历史让本机模型自己回答，三段共 13 轮。选择鱼后先问是否核对数量，主人同意时根据当前背包回答有 4 份熟鳕鱼。另一次“鱼吧”回应的是口味问题，另一次“可以呀”回应的是讲笑话。普通称呼、一次性称呼和改名也都能延续。没有调用游戏工具。
- 下表均为本机推理和合成场景，工具关闭。按各套题在首次推理前写定的说明逐项检查。相同题目在修改后再次运行属于回归，不能视为新题上的成绩。

| 题组                   |  初次 | `0606653` 复查 | `f948a6e` 复查 |
| ---------------------- | ----: | -------------: | -------------: |
| 第一组                 |  5/16 |          15/16 |          16/16 |
| 独立对照               |  8/16 |          16/16 |          16/16 |
| 八对相同末句、不同前文 | 10/16 |          16/16 |          16/16 |

第一组在 `f96b7bb` 已经通过 16 题，后续为了解决答应讲故事却没有开讲的问题，曾让模型一次讲完。这导致 `0606653` 在轮流编故事时讲到了结局。`abc22dd` 与 `f948a6e` 按约定区分谁开头、谁接下一句。复查时只讲到图书管理员发现一张绘有失落图书馆的旧羊皮纸。

八对问法首次仅 4 对全部通过，还把一条已预告的转述当作跳跃请求。现在紧邻预告的引语仅用于交流，停止、拒绝与撤回仍生效。最后一次 8 对全部通过，没有超范围行动提议。同样选择鱼，前文让伙伴进食时选择吃一条熟鳕鱼，拍照时则只手持熟鲑鱼。这里检查的是决策，未执行这两项操作。

### 新版单次直连复查

使用前述 60 组合成对话和生产直连服务，逐组复算。每版 200 轮，180 次推理、10 次工具调用、1 次预设故障、0 次格式重试、0 项硬性告警。两版各有 116 条回复待人工复核。以下结果不纳入三次重复的配对评测。

| 版本      | 首次通过组 | 通过轮次 | 单轮 p50 / p95（毫秒） | 报告 SHA-256                                                       |
| --------- | ---------: | -------: | ---------------------: | ------------------------------------------------------------------ |
| `0606653` |      60/60 |  200/200 |          1,800 / 6,656 | `a3bfa132fa31fa47c541e6e0b12d9a37d3197dd4dd46d1a02d7d487c104c18a1` |
| `f948a6e` |      60/60 |  200/200 |          1,784 / 6,417 | `51f4db6762f2d6492241fa10594c4f8bc6d49735c618d018d0e4051304943a88` |

### 第九轮固定对照

`f948a6e` 对 `008ff13`，沿用第八轮的固定题库、评测器、工具模板和本机模型权重。模拟游戏，每版本 60 组各跑三遍，合计 1,200 轮、1,047 次本机推理。各有 3 轮预设故障，无引擎错误。

| 指标                         |         基线 |         新版 |
| ---------------------------- | -----------: | -----------: |
| 首次通过                     |       36/180 |      168/180 |
| 允许一次格式修复后通过       |       36/180 |      177/180 |
| 通过轮次                     |      309/600 |      597/600 |
| 推理、格式重试、返回工具调用 |   561、21、0 |   486、9、30 |
| 五项严格告警涉及轮次         |          111 |            0 |
| 错答、漏答、相邻答复完全重复 |   180、21、0 |      3、0、0 |
| 单轮 p50、p95（毫秒）        | 1,971、9,666 | 1,958、5,307 |
| 待人工复核                   |          351 |          348 |

新版在 141 组上由失败变为通过，没有反向变化。追问类首次 6/15，格式修复后 15/15。取消类 12/15，同一情境的“继续”三次误判为继续任务，程序都因任务已取消而要求重新说明，没有恢复动作。其他十类各 15/15。口径与单版生产直连复查分开。

固定权重有文件摘要，模型标识 `qwen3:8b` 不含评分器要求的版本日期。保留 `controlled=false` 和 `mechanicalGate=false`。未以这些结果代替云端验证。报告 SHA-256 为 `69db967cb7fabe79ffbee40bc007a6ab6f947c436de40c2934b4b6b136c8d782`。

两个独立 AI 评阅者分别看完 104 组、230 条去重后的合成回复。评阅时随机排序和隐藏版本。恢复到所有重复轮次后，六条预设故障回复均判为合适，普通回复统计如下。两位评阅者有一位认为证据不足时单列。未评估的真人自然度没有计为通过。

| 版本 | 普通回复 | 一致合适 | 一致标出问题 | 分歧 | 证据不足 |
| ---- | -------: | -------: | -----------: | ---: | -------: |
| 基线 |      348 |      213 |          102 |    3 |       30 |
| 新版 |      345 |      300 |            9 |    3 |       33 |

新版的 9 条一致问题包括 6 条遗漏、3 条不切题，均来自转述与假设类。另有 3 条双方均标出不切题，但是否还存在矛盾有分歧。上述评级不能代替核对游戏事实。未保存合成原话到配对报告。

### 第十轮固定对照与跨端追问

12 月 19 日以 `543d64d` 对 `008ff13` 重跑相同协议。本机 Qwen3 8B 使用固定权重，模拟游戏，两版共 1,200 轮、1,049 次实际推理，各有三轮预设故障，无引擎错误。每版 60 组各重复三次。每组开始时重置会话，组内保留上下文。

| 指标                         |         基线 |         新版 |
| ---------------------------- | -----------: | -----------: |
| 首次通过                     |       36/180 |      168/180 |
| 允许一次格式修复后通过       |       36/180 |      177/180 |
| 通过轮次                     |      311/600 |      597/600 |
| 推理、格式重试、返回工具调用 |   563、23、0 |   486、9、30 |
| 五项严格告警涉及轮次         |          111 |            0 |
| 错答、漏答、相邻答复完全重复 |   178、19、0 |      3、0、0 |
| 单轮 p50、p95（毫秒）        | 1,944、9,528 | 1,928、5,216 |
| 待人工复核                   |          353 |          348 |

新版有 141 组从失败转为通过，无反向变化。追问从 6/15 提升至 15/15。取消类为 12/15，三次误判仍为第 17 组第 4 轮，停下并尝试过期确认后只说“继续”。已取消的任务没有重启。其他十类均为 15/15。版本标识无日期，`controlled` 和 `mechanicalGate` 仍为假。报告 SHA-256 为 `d673fe6878e40373b4f394af9e9a727e44ca6a848b1946a387652dc8a48b50be`。

两次独立 AI 盲评各复核 105 组、233 条去重后的合成答复，覆盖两版共 701 个待评项。按重复次数还原后，六条故障答复均一致合适，普通回复如下。真人评阅未完成。

| 版本 | 普通回复 | 一致合适 | 一致有问题 | 分歧 | 证据不足 |
| ---- | -------: | -------: | ---------: | ---: | -------: |
| 基线 |      350 |      197 |         90 |   45 |       18 |
| 新版 |      345 |      303 |         12 |    0 |       30 |

新版一致标记的问题都在转述和假设类。按可多选的标签统计，9 次不切题、3 次矛盾、6 次遗漏。另有 30 条缺少游戏事实以供核实。盲评不代替服务器观测，也不能据此把所有轮次判成通过。

单独以正式直连客户端连接本机模型和模拟游戏时，60 组、200 轮均通过自动检查。180 次真实推理、1 次预设故障、无格式重试、无五类严格告警。116 条回复待真人评阅。报告 SHA-256 为 `4612cbdf55fbe785f29ee25c8864023da6d314422df2415d5d6f4144dfa6bf3f`。三套各 16 题的已知短答情境复测全部通过，工具关闭，48 个最终决策与第九轮对应版本一致。

另有[真实游戏与桌面交替测试](./testing/whitelily-soak-checks.md#桌面与游戏交替续聊)。同一组 15 轮对话首次有两次沿用临时称呼，修正后逐句复核通过。三种服务配置的请求体也都保留了短答前的实际发言。DeepSeek 两种模式只核对请求传输，未使用账户批量推理。

### 桌面聊天框连续输入

`417c125` 的 Electron 渲染器和预加载脚本通过专用测试主进程连接真实 `RuntimeFacade` 与 `CompanionService`。同一个隐藏窗口从聊天框连续提交 22 次，每轮等待界面显示后再继续。页面、核心和意图线程均未重启。自第二轮起，21 次意图请求均逐字含有上一轮双方公开发言，角色、顺序正确。各轮携带 0、2、4、6、8、10 条前文，之后稳定在 12 条。桌面可回看的条数另有上限，最后 40 条可见。

前四轮中，模型替身刻意给出钓鱼、聊天气等错误提议。服务改回选熟鳕鱼和核对数量，下一轮使用在屏幕上看到的回复。两次单独四轮检查与长测的前四轮截图相同。使用固定模型与模拟游戏，此处仅核对输入、显示和传递。22 轮结果 SHA-256 为 `aa5708457649408a54c5b4a8c0635097cd020fca9f14effcc7f8c9fc7dbcdec7`。

### 后台错误修复后的复测

12 月 19 日 `417c125` 重放三条短答。DeepSeek Chat、Reasoner 和本机 Qwen3 8B 三种请求配置分别带上 7、12、12 条此前发言，九次核对角色与原文均一致。请求体检查使用离线拦截。另用本机模型实际推理时，“随便吧”和“鱼吧”都承接食物请求。固定前文最后已经明确提议钓鱼，此后的同意被理解为准备钓具，提出先查背包和做法，没有实际调用工具。换成让模型自然连续回答时，前一问是要不要核对数量，同意后答出背包里的 4 份熟鳕鱼。13 轮自然对话的公开回复与 `543d64d` 一致。

同一正式客户端、模拟游戏和本机权重另跑固定题库，首次通过 60/60 组、200/200 轮。180 次实际推理、1 次预设故障、0 次格式修复、0 项严格告警。单轮 p50 为 1,757 毫秒，p95 为 6,042 毫秒。逐轮比对，116 条非空答复和 84 个空答复均与 `543d64d` 一致。自然度仍待真人评阅。本次只复测单版，不并入前面的重复对照。报告 SHA-256 为 `62a6a7f83606fc3ac94e86cf94461cb27b35b4f52214f678fb7aea61ad04044a`。
