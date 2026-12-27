# 在 DeepSeek 上运行 WhiteLily

> 更新：2026-12-10
> 相关提交：`acd2c31`（供应商路由）、`ab41019`（模型清单与免账号门禁）

## 现在已经生效的部分

WhiteLily 的模型流量默认走 DeepSeek 官方开放平台，走 OpenAI 兼容接口：

| 项           | 值                                           |
| ------------ | -------------------------------------------- |
| base_url     | `https://api.deepseek.com/v1`                |
| wire_api     | `chat`                                       |
| 密钥环境变量 | `DEEPSEEK_API_KEY`                           |
| 可选模型     | `deepseek-chat`（默认）、`deepseek-reasoner` |

这套设置是在启动 Codex app-server 时用 `-c model_provider=...` 覆盖的，代码在
`src/codex/jsonRpcProcess.ts` 的 `MODEL_PROVIDER_LAUNCHES`。

## 怎么跑起来

1. 在系统环境变量里设置 `DEEPSEEK_API_KEY`（**不要**写进 `config.toml`，仓库的策略是不在文件里存密钥）。
2. 正常启动 WhiteLily。
3. 模型列表里应当只出现 `DeepSeek Chat` 和 `DeepSeek Reasoner` 两个。

子进程拿到的环境里只保留 `DEEPSEEK_API_KEY`；`OPENAI_API_KEY`、`CODEX_API_KEY`、
`CODEX_ACCESS_TOKEN` 会被剥掉，这一点有单测钉住。

## 想切回原来的 ChatGPT 账号通道

```
set WHITELILY_MODEL_PROVIDER=openai
```

接受 `openai` / `chatgpt` / `openai-http` 三种写法。填了不认识的值会**启动失败**而不是静默回退，
避免出现"以为在用 DeepSeek 其实在打 OpenAI"的情况。

## 已验证到什么程度

- 供应商路由：`tests/unit/jsonRpcProcess.test.ts` 33 项
- 模型清单与免账号门禁：`tests/unit/deepseekModelCatalog.test.ts` 5 项
- 引导页按供应商分流：`apps/desktop/src/pages/onboardingLoginGate.test.ts` 4 项 +
  `OnboardingPage.test.tsx` 101 项
- 打包审查门禁：`tests/integration/electronBundle.test.ts` 82 项
- 根全量套件：76 文件 / 2247 通过 / 1 跳过
- desktop 全量套件：855 通过 / 1 跳过 / 1 失败（失败项是 `build/` junction 造成的环境问题）

## 怎么填密钥（推荐方式）

打开「设置」页，在 **DeepSeek API 密钥** 一栏粘贴 key 后保存。密钥会用 Windows 加密后
保存在本机用户数据目录，**不会回显**，只在下次连接时注入给 Codex 子进程。

也可以继续用系统环境变量 `DEEPSEEK_API_KEY`（设置页的密钥优先于继承来的环境变量）。

## 还没做的部分（都不阻塞使用）

1. **`release/public-repo/` 镜像未同步。** 那是发布脚本产物，等真正发版时再重新生成。
2. **没有对真实 DeepSeek 端点做过联网验收。** 上面的验证都是离线的；
   第一次带真实 key 启动时，请确认一轮对话能正常返回。

## 已完成：首启引导不再强制 ChatGPT 登录

引导页原本在未登录时直接把用户推到"登录 ChatGPT"，DeepSeek 用户永远过不去。
现在的规则是：**只有当模型目录真的不可用时才要求登录**。判定逻辑收在一个可单测的
`apps/desktop/src/pages/onboardingLoginGate.ts` 里；探测本身失败时仍然回落到登录步骤，
不会把"探测失败"当成"免登录"。
