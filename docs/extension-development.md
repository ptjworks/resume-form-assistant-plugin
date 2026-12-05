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

扩展没有构建步骤，可在 Chrome 或 Edge 的扩展管理页开启开发者模式，加载仓库里的 `extension/` 文件夹。网页填写同时依赖桌面端；只加载扩展不能替代桌面启动和 Native Messaging 注册。

按[开发快速开始](dev-quickstart.md)启动桌面、注册连接，再重新加载扩展或重启浏览器。修改内容脚本后还需刷新被注入的网页。建议使用隔离的数据目录和独立浏览器 Profile，避免测试数据进入真实档案。

扩展回归在仓库根目录运行：

```bash
node --test tests/*.test.js
```

桌面测试与构建命令见[桌面端开发说明](../desktop/README.md)，发布操作见[发版 SOP](release-sop.md)。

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
