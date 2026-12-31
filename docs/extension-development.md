# 浏览器扩展架构与调试

[返回项目首页](../README.md) · [开发快速开始](dev-quickstart.md) · [桌面端开发说明](../desktop/README.md)

本页承接原首页的扩展实现细节。用户操作、限制与故障排查见[使用指南](user-guide.md)。D05、D07、D08 等编号用于关联历史设计与验收文档。

## 模块导航

扩展运行时加载的文件都在 `extension/` 里，下面的路径相对这个文件夹。测试在仓库根目录的 `tests/`。

```text
manifest.json          扩展清单与固定公钥
popup.html/css/js      状态页、连接状态、旧数据迁移和取回
sidepanel.html/css/js  原生侧栏、填写、字段搜索、辅助新增条目
content.js/css         页面注入、字段识别、填表执行与高级控件
controls-bundle.js     由 src/controls/ 经 npm run build:controls 生成的控件层产物（未压缩、随仓提交）
antd-prefix.js         AntD 动态类前缀探测与校验辅助
field-scan.js          页面字段与控件结构扫描
control-fallback.js    控件写入兜底与重试逻辑
sidebar-state.js       侧栏位置、折叠状态和可视区域规则
background.js          扩展动作和隐藏请求进程启动
ai-host.html/js        隐藏文档及消息转发
ai-worker.js           提示词、分批与结果校验
ai-client.js           请求进程准备及客户端取消顺序
ai-helpers.js          匹配、清洗和辅助规则
form-agent.js          受限新增计划、分组识别与执行检查
fill-probe.js          填写诊断的页面结构探测（只读结构，不读字段值）
resume-utils.js        与桌面共用的字段整理和错误提示
resume-data.js         桌面简历数据视图和降级文案
link/                  桌面连接、简历读写、AI 转发和待同步队列
link/protocol/         桌面协议校验器的 vendored 副本
icons/                 扩展图标
```

## 本地开发

`extension/controls-bundle.js` 已由源码生成并提交在仓库中，日常仅加载测试时无需额外构建：在 Chrome 或 Edge 的扩展管理页开启开发者模式，直接加载仓库里的 `extension/` 文件夹即可。如果修改了 `src/controls/**`，需先在仓库根目录执行 `npm run build:controls` 重新生成 `extension/controls-bundle.js`（并用 `npm run check:controls` 确认产物同步）。网页填写同时依赖桌面端；只加载扩展不能替代桌面启动和 Native Messaging 注册。

按[开发快速开始](dev-quickstart.md)启动桌面、注册连接，再重新加载扩展或重启浏览器。修改内容脚本后还需刷新被注入的网页。建议使用隔离的数据目录和独立浏览器 Profile，避免测试数据进入真实档案。

扩展常用校验与回归在仓库根目录运行：

```bash
npm run build:controls            # 由 src/controls/index.js 生成 extension/controls-bundle.js
npm run check:controls            # 校验 extension/controls-bundle.js 与源码一致
npm run check:arch                # 校验依赖图、CSS 前缀隔离、清单/打包同步及单文件行数上限
npm run typecheck                 # TypeScript 契约与类型检查
npm test                          # 全部 Node 单元测试（node --test tests/*.test.js）
npm test --prefix tests/browser   # 离线 Playwright Chromium 真实组件库矩阵回归
node scripts/bench-gate.mjs       # 全量模拟评测门槛（不调真实模型，校验逐题无退步）
```

桌面测试与构建命令见[桌面端开发说明](../desktop/README.md)，发布操作见[发版 SOP](release-sop.md)。

## 控件层模块化架构（`src/controls/`）

自定义控件识别与交互源码位于 `src/controls/`，按职责与依赖方向物理隔离，经 `npm run build:controls`（固定 `esbuild@0.25.12`，输出未压缩可读 bundle）构建为 `extension/controls-bundle.js` 供扩展运行时加载：

```text
src/controls/
├── index.js                 唯一装配入口与 DI 接线点（注册全部驱动并挂载全局对象）
├── core/                    严格框架无关的核心原语（禁止任何 UI 框架 CSS 前缀）
│   ├── driver.js            ControlDriver 契约、证据层级、禁用/禁碰判定（含 <fieldset disabled>）
│   ├── registry.js          确定性 fail-closed 注册表（owned-structure > wired-aria > generic）
│   ├── calendar.js          框架无关日历视图解析与导航算法
│   ├── settle-verify.js     四段式写入稳定核验管线与 Rebind 安全重试
│   ├── dom.js               DOM 查询、可见性与事件派发基础工具
│   ├── options.js           下拉选项收集、归一化与精确匹配
│   └── virtual-list.js      虚拟滚动列表探测与滚动定位
├── drivers/                 物理隔离的组件库驱动（10 个驱动 / 11 个文件）
│   ├── fusion.js            owned-structure：Alibaba Fusion（@alifd/next）
│   ├── iview.js             owned-structure：iView / View Design
│   ├── antd.js              owned-structure：Ant Design（含动态前缀）
│   ├── antd-date.js         owned-structure：Ant Design 日期控件子模块
│   ├── element.js           owned-structure：Element UI / Element Plus
│   ├── arco.js              owned-structure：Arco Design
│   ├── layui.js             owned-structure：Layui
│   ├── boss.js              owned-structure：BOSS 校招自定义控件
│   ├── ud.js                owned-structure：飞书招聘 UD 控件
│   ├── aria.js              wired-aria：标准 ARIA 语义连接控件
│   └── generic.js           generic：无框架特征时的通用回退
└── legacy/                  遗留门面（只通过 index.js DI 接收驱动，禁止直接导入驱动或继续膨胀）
    ├── custom-controls.js
    └── control-adapters.js
```

## 防过拟合护栏与 CI 安全网

为防止修复单一组件库时破坏其他站点或在共享层堆叠启发式，仓库与 CI 固化了四道门禁：

- **架构边界门禁（`npm run check:arch`，`scripts/check-architecture.mjs`）**：
  1. **依赖图隔离**：基于 esbuild metafile 的传递可达性分析，强制 `core/` 不依赖 `drivers/` 或 `legacy/`、跨库驱动互不导入、`legacy/` 只能通过 `src/controls/index.js` 注入驱动，且控件层禁止直接导入 `extension/content.js`、`extension/field-scan.js`、`extension/ai-helpers.js`。
  2. **CSS 前缀隔离**：剥离注释后扫描字面量，禁止 `core/`、`aria.js`、`generic.js` 以及其他框架驱动出现不属于自身的框架前缀（`ant-`、`el-`、`next-`、`ivu-`、`arco-`、`layui-`、`ud__`、`ui-select` / `ui-date-editor`）。
  3. **清单、打包与缓存同步**：校验 `extension/manifest.json` 声明的脚本、`desktop/scripts/pack-plugin.js` 的打包项、`desktop/scripts/check-plugin-release-allowlist.js` 发布白名单，以及 `scripts/lib/deep-outline.mjs` 的 `OUTLINE_FILES`（必须含 `extension/antd-prefix.js` 与 `extension/controls-bundle.js`）保持一致。
  4. **单文件行数棘轮**：对遗留大文件设显式行数上限，其中 `src/controls/legacy/custom-controls.js` 与 `src/controls/legacy/control-adapters.js` 锁定 `+0` 严禁增长；新控件逻辑必须落在 `src/controls/core/` 或 `src/controls/drivers/`。
- **驱动契约与语义反例**：`ControlDriver` / `ControlRegistry` 严格按 `owned-structure > wired-aria > generic` 裁决，同层多驱动冲突且无严格父子嵌套时 fail-closed 返回 `ambiguous_control`（绝不依赖注册顺序打破平局），且 `detect()` 强制只读。由 `tests/helpers/driver-contract.js`（`runDriverContract` 与 8 库 `runNxNDetectMatrix`）验证跨库零串台；修改 `extension/ai-helpers.js` 的共享语义/正则规则须同步在 `tests/semantic-negative.test.js` 补充至少 2 条反例测试。
- **离线 Playwright 真实组件矩阵（`tests/browser/`）**：运行 `npm test --prefix tests/browser`，使用本机独立 Playwright Chromium 在零外网离线环境下验证真实组件库交互，避免 jsdom 与真实浏览器行为偏差；自动化测试严禁启动或结束用户主浏览器 `msedge.exe`。
- **全量模拟评测门槛（`node scripts/bench-gate.mjs`）**：不消耗真实模型额度，覆盖含 Fusion 语料在内的多任务模拟评测，按基础分支基线 `docs/model-bench/gate-baseline.json` 与逐题清单严格卡口，任何指标退步、新增失败题目或基线缺失均 fail-closed。

## 桌面连接与申请选择

扩展通过 Native Messaging 读取简历、转发 AI 请求、保存岗位和留档，API Key 由桌面管理。桌面不可用时，简历字段与 AI 填写不可用；离线保存意图和待同步队列按界面状态处理。

保存岗位先在侧栏确认公司和岗位，网址只读且已脱敏。需要 AI 回退时，发送的是限定的页面文字片段。重复岗位由用户选择关联或另存；取消不写入。

「确认已投递」和填写留档都要求用户明确选择申请，即使候选只有一条也不预选。无候选时引导先保存岗位。确认投递只更新本地状态，不触发招聘网站的提交操作。

待同步写入在绑定时记录 `sourceRestoreEpoch`，重试时不改写；恢复桌面备份后必须核对旧记录，不能直接把旧队列当作新档案中的有效写入。

协议的源文件位于 `desktop/crates/protocol/js/`，`extension/link/protocol/` 为副本。修改源文件后重新复制，由 `tests/protocol-vendor.test.js` 校验一致性。

桌面直接导入 `extension/` 下的 `profile-fields.js`、`resume-utils.js`、`ai-helpers.js` 和 `template-fields.js`。

开发注册细节见 [DEV-NATIVE-MESSAGING.md](../desktop/DEV-NATIVE-MESSAGING.md)。更改 host 注册后重新加载扩展或重启浏览器。

## AI 请求与诊断

提示词在隐藏文档中的独立 Worker 组装，经 service worker 使用一条可断开的 Native Messaging 长连接交给桌面，再由桌面请求服务商。取消会断开该连接，包括正在读取响应体的请求；不保证上游停止计算或计费。

普通一键填写分两步（#402）：`content.js` 先用 `ai-helpers.js` 的 `localRuleMatches`（和 worker 的 `ruleMatches` 同一份口径，像密码的字段和资料不参与）算出本地匹配，把其中网页上还空着的字段先填上，同时 AI 请求照常带全部字段在后台进行。已经有内容的字段、还没有选项的原生下拉、上一级没先填的联动下拉不先填。AI 回来后只排先填以外的匹配；从点击那一刻起被改过的字段（用户自己填的，或页面带出来的）不覆盖，状态行列出这几项。覆盖确认只在 AI 回来后问一次；先填的选择让页面重画了后面的字段时，按找回的新字段判断有没有内容，新字段在等 AI 时被改过的同样不覆盖。AI 这一步的字段填完后，先填过、又被页面清回原样的字段（上面的选择变了，页面清空下面的，比如证件类型和证件号码）按原值再填一次，结果和原来从上往下填一样。先填时选项还没出来、没填上的下拉（`options_not_rendered`、`options_timeout`、`cascade_timeout`，比如字典还在加载，或要等上面 AI 的题目先选好），网页上还是点击时的样子的，和 AI 的字段一起按页面顺序再试一次；只试这一次，没有匹配的选项、被页面退回的不再试。先填时选完新出现的字段，照旧在剩下的字段填完后补填。先填时和等 AI 时按「取消」都只取消 AI 等待，本地匹配照常写完；AI 回来后的填写阶段按它是停止。AI 请求本身出错时，先填的文字照常做最后一次同步。诊断和留档仍按首轮计数，等 AI 时有改动、没有覆盖的项数记在 `drop_reasons` 的 `changed_while_waiting`；匹配往返按 AI 回来的时刻算，填写耗时是先填和 AI 回来后填写两段之和，两者会重叠。

等待 30 秒后显示提示，先填过的写明已经填了几项；提示经 `RESUME_PANEL_STATUS` 的 `waitHint` 交给侧栏显示。日常档超时的提示按桌面记下的阶段（连不上、没响应、已开始返回但结果没收完）分别说明，旧桌面不给阶段时照旧。#651 起日常档也是流式接收：读回复阶段超时是开始返回后 60 秒没有新内容，或一次超过 240 秒；模型可能还在生成，也可能是网络不稳，提示两种都说。

分批和失败（#649 B，`ai-worker.js`）：日常档每批最多 40 题（`DAILY_BATCH_FIELDS`），同时按 `AI_USER_BUDGET` 字节切，发之前就切好；深度分析（带 `maxCalls`）只按字节切。一批失败不重发，后面的批次按原因处理（`batchOutcome`）：首字节、读回复阶段超时照常发，连着两批超时停（`priorTimeouts` 让补填接着首轮数）；连接阶段超时（含 `dns`）、`network`、5xx、`rate_limited`、402、Key 和配置问题、桌面不在、取消都停，桌面回 `http` 加 429 的按限流、加 401/403 的按 Key 问题（`desktopFailure`）；413 等别的 4xx、返回内容用不了照常发。worker 在诊断里带回 `failedIds`（失败那几批的题）、`unsentIds`（停下后没发的题）、`stopReason`（`provider`、`rate_limited`、`setup`、`cancelled`、`timeouts`、`requests`、`time`、`budget`）和 `timeoutsInRow`。一次一键填写（首轮加最多两轮补填）合计最多 10 次请求、从第一次请求算起 8 分钟后不再发新的（`PAGE_MAX_REQUESTS`、`PAGE_TIME_LIMIT_MS`，`content.js` 的 `AI_PAGE_REQUESTS`、`AI_PAGE_MS` 是同一组数），补填时 `content.js` 按剩下的传 `maxRequests`、`timeLimitMs`，另传 `priorRequests`、`priorMs`，提示按这次点击合计的次数和上限说。`content.js` 只在 worker 给了 `stopReason`，或者诊断里没有 `requests`（诊断丢了，不知道已经发了几次）时不再补填，个别批次失败照常补填；首轮和补填的 `failedIds`、`unsentIds` 攒在一起，状态行列出其中还没填的题，请用户再点一次；整页 AI 都没拿到结果、本地也没有能填的（worker 回 `success: false`），出错提示里同样列出。资料为空（`no_resume_fields`）时 `stopReason` 记 `setup`。用户取消时不管前面哪一批出了什么错，`stopReason` 都是 `cancelled`。再点一次时，上次已经交给过 AI（`content.js` 的 `askedAi`，按网页元素记）、现在有内容的字段放在 `filledIds` 里，worker 只按本地规则对，不交给 AI；第一次点击时已经有内容的字段照旧交给 AI，回来后问一次要不要覆盖（#577）。原生下拉（多选的看选中的几项和默认选中项是否一样）、原生单选还停在网页默认项的不算有内容，自制单选看不出哪项是网页默认的，也不算。取消时在途的那一批（包括回复刚到、碰上取消的）记进 `failedIds`。`fillDrops` 有这两份清单时只把失败那几批算 `no_result`、没发的算 `not_sent`；`filledIds` 里没再交给 AI 的记 `already_filled`（`filledSkipped`）。开放题只在答复了的批次里记 `open_question`，失败那几批里的算 `no_result`。浏览器退出、扩展重载、网络和上游故障仍可能中断任务。HTTP、网络、用户取消、返回格式错误分别提示；AI 失败或主动取消时继续使用已验证的本地匹配结果，并明确标注部分完成，不自动重试或更改配置。

明确的教育、工作、项目字段只发送相关的完整简历分组，保留多段经历及其关联。含糊、跨领域或没有相关候选时回退全量，自定义未知分组始终保留；不使用固定 Top N 截断。

诊断区分扫描、匹配往返、API（含响应体读取）、填写和总耗时，并记录字段数量、提示词字节数。未执行或未取得的阶段不能记成零耗时。摘要不得包含接口地址、Key、简历内容或上游错误原文。

日常档也带 `stream` 参数、按流式接收（#651，超时规则见上）；服务商不支持流式、照旧回一整段 JSON 的，桌面按整段读，整段要在 120 秒内读完（分析整页大纲是 180 秒）。这个时限从发出请求算起，和上面流式的 60 秒空闲、240 秒总时限是两套。辅助新增条目和深度分析不先填，深度分析停止时网页仍不改动。简历解析请求不随本轮匹配优化改变。请求字节数下降不能直接推导真实延迟或准确率变化，应在同一模型、接口和表单上比较。

## 受限新增条目

`form-agent.js` 只允许枚举到的新增按钮与本地数量上限。AI 不得提供可执行代码、任意选择器、导航、提交或删除操作，页面文本只作为数据。

当前识别要求 `section` 或 `role=group` 分组、匹配标题、独立 `fieldset` 条目，以及唯一 `button[type=button]` 新增按钮。预览状态需要绑定标签页、地址、模板和网页分组，变化后计划失效。

每次最多新增 5 条，逐次检查新输入框出现；2.5 秒内未确认新增则停止。只填新分组的空文本框或文本域，写入前再检查已有值，短时等待并读回。短时读回不能证明服务端已保存，停止后不自动删除已新增条目。

用户可见的限制和操作流程见[AI 辅助新增条目](user-guide.md#ai-辅助新增条目)。

## 填写记录、快照与队列

留档记录结果摘要与计数，不记录网页实际填写值；可附带填写开始时冻结的简历模板快照。用户取消留档不建记录、不暂存快照。从未配对的用户不显示留档卡片，也不为该流程暂存数据。

快照可先存扩展 IndexedDB，桌面可用后分片上传，收到持久化完成确认后再清理。填写记录使用 `recordId` 去重，重复点击或消息不得生成多条 `fill.submit`。只有桌面返回持久化结果才能显示「已留档到桌面」。

侧栏「待同步 N 条」展示现有 worker 队列 `DESKTOP_LIST_QUEUE`，支持选择申请、重试、删除和丢弃过期快照。关闭网页后仍可继续处理；不支持原生侧栏的浏览器保留旧网页控件路径，产品支持范围仍以首页为准。

| 模块 | 职责 |
| --- | --- |
| `link/fillrecords.mjs` | 留档意图与 allowlist |
| `link/snapshot.mjs` | 快照格式 |
| `link/staging.mjs` | IndexedDB 暂存 |
| `link/uploads.mjs` | 分片上传、游标和修复 |

改动前参考 [D08 分拆计划](superpowers/plans/2026-09-11-d08-pr-breakdown.md)。真实浏览器端到端检查：

```bash
python desktop/scripts/d08_browser_check.py
```

隐私和恢复后的队列语义需同步核对[隐私政策](privacy-policy.md)及[数据与隐私说明](desktop-mvp/data-privacy.md)。
