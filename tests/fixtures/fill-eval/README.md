# 一键填写评测语料（#429 第 11 项）

比较发给 AI 的两种写法：资料只发编号、分组和字段名（默认的做法，`ai-worker.js`），和目录里每项带上值（插件状态页打开「AI 填写时发送资料原文」时的做法：AI 照旧回编号，本地没有资料落得到选项上的下拉、单选可以另给一个选项原文）。两种都是 `ai-worker.js` 的 handleAiFill，评测和插件一样按请求里的 `sendValues` 走哪条路。

- `resume.json`：一份虚构资料。`profile` 是桌面「我的信息」的结构，`template` 是桌面解析简历得到的原始字段，`siteAnswers` 是按网站存过的回答（#452）。评测按 content.js 的顺序拼成发给 worker 的资料。
- `pages.json`：五张合成的网申表，照银行、国企、北森、外企英文表和开放题区块的常见结构写。每题标了按这份资料应该填的值；`null` 是资料里没有、应该空着。

都是编的：人名、单位、号码、学校都不真实，证件号按校验规则算出。

## 评测

模拟模型（不联网、不花钱，CI 里也跑）：

```bash
node scripts/eval-fill.mjs --mock empty
```

真实模型**计入 OpenCode Go 额度**，只在改提示词或推荐模型时手动运行，不进 CI。请求走 `scripts/lib/model-client.mjs`
（只接 OpenCode Go），照桌面的日常档流式发（`scripts/lib/desktop-standin.mjs`：等响应头 120 秒、空闲 60 秒、总共 240 秒），Key 和地址只从环境变量 `OPENCODE_API_KEY`、`OPENCODE_BASE_URL` 读，用 1Password 注入：

```bash
op-dev run --env-file <只写 OPENCODE_API_KEY、OPENCODE_BASE_URL（用 __DEFAULT__ 时再加 OPENCODE_DEFAULT_MODEL）op:// 引用的仓库外文件> -- node scripts/eval-fill.mjs --model <id 或 __DEFAULT__> --confirm-paid --runs 3 --out eval-fill.json
```

输出每种写法的填对、填错、没填、该空着、开放题被现写的题数，发出的字节数和平均耗时，再列出两种写法结论不同的题。加 `--verbose` 在控制台看这些题各填了什么。
`--out` 是跑分的统一格式（task 为 fill-keys / fill-values，两种都跑时分两个文件），主指标是填对率（该填的题里填对的比例）；
结果文件里没有填的值，也没有模型原文，原文只写到 `--raw-dir`（必须在仓库外）。多个模型一起比用 `scripts/bench-models.mjs`。
