# 真站隔离 Chromium 验收操作指南

本文档说明如何使用 `resume-pro` 内置的 **真站持久化隔离 Playwright Chromium 验收工具**（`scripts/acceptance-browser.mjs`），在不触碰日常主浏览器、不提交任何个人数据或会话 Cookie 的前提下，对真实招聘网站进行扩展加载验证、登录态复用与页面结构采样。

---

## 三层真站验收架构

真实招聘网站的登录方式与风控差异很大，验收工作按以下三层协作完成：

| 层级 | 适用场景 | 核心工具与方式 | 产物与持久化边界 |
| --- | --- | --- | --- |
| **Tier 1：测试邮箱 OTP 验收** | 外企 / 支持邮箱验证码或激活链接登录的招聘站（如 Greenhouse、Workday、部分校招门户） | 专用测试邮箱 + 只读 `gmail` CLI（`npm run acceptance:otp`）自动提取验证码与 HTTPS 激活链接 | 仅输出提取到的结构化验证码/验证链接，不落盘邮件原文，邮箱地址仅保存在仓库外 `local-config.json` |
| **Tier 2：持久化隔离 Chromium Profile** | 国内主流招聘站（微信扫码、手机短信验证码、账号密码登录） | 独立 Playwright Chromium（`npm run acceptance:login` 首次手动登录 + `npm run acceptance:verify` 复用会话） | 会话 Cookie / LocalStorage 仅保存在仓库外的 `<主仓库父目录>/.test-profiles/resume-pro-chromium/` |
| **Tier 3：脱敏结构沉淀为离线回归 Fixture** | 发现某站点控件兼容性缺陷，需长期防回归 | `acceptance:verify --outline <仓库外路径>` 采集纯结构 DOM 快照（零输入值、零原始文本）→ 人工复核后手写合成离线页面进 `tests/browser/` | 仅允许将 100% 虚构数据的离线 fixture 提交到 git，永久纳入 CI 回归 |

---

## 前置准备

1. 安装浏览器测试依赖（仅首次或依赖更新时执行）：

```bash
npm ci --prefix tests/browser
npm run install:browsers --prefix tests/browser
```

2. 确认隔离环境状态与独立 Chromium 内核可用：

```bash
npm run acceptance:status
```

> 默认隔离 Profile 目录位于主仓库**外部**的兄弟目录：`../.test-profiles/resume-pro-chromium`（在 git worktree 中会自动解析回主仓库的父目录，避免多个 worktree 重复登录）。也可通过 `--profile-dir <仓库外绝对路径>` 或环境变量 `RESUME_PRO_TEST_PROFILE_DIR` 指定。

---

## 常用命令速查

### 1. 初始化隔离 Profile（`acceptance:init`）

创建位于 git 仓库外的隔离 Profile 目录、初始化 `sites.json` 与本地导航页 `starter.html`；如需配合 Tier 1 邮箱 OTP，可一并把测试邮箱写入仓库外的 `local-config.json`：

```bash
npm run acceptance:init -- --test-email test-candidate@example.test
```

> `acceptance:init` 与 `acceptance:status` 输出中均会对邮箱做脱敏掩码（如 `tes***@example.test`），不会明文回显完整邮箱。

### 2. 启动隔离浏览器完成一次手动登录（`acceptance:login`）

启动**独立 Playwright Chromium**（自动挂载本仓 `extension/` 扩展），打开 `starter.html` 或指定招聘站网址，由操作人员完成一次扫码/短信/邮箱登录：

```bash
# 打开默认本地引导页 starter.html
npm run acceptance:login

# 直接打开目标招聘站并记录安全元数据（仅记录 host、标签、登录方式与时间戳）
npm run acceptance:login -- \
  --url https://jobs.example.test/campus \
  --site 示例校招 \
  --auth wechat-qr
```

可选参数：
- `--auth <gmail-otp|phone-sms|wechat-qr|email-password>`：标记该站点的登录方式；
- `--no-extension`：仅测试页面会话，不挂载扩展；
- `--timeout <秒>`：设置最长打开时长，超时后仅精确结束本次启动的子进程 PID；
- 登录完成后直接关闭浏览器窗口即可，会话数据自动保存在隔离 Profile 内，外部生命周期锁 `<profileDir>.acceptance-lock.json` 自动释放。

### 3. 复用持久化登录态执行自动化校验（`acceptance:verify`）

使用同一个隔离 Profile 通过 `playwright-core` `launchPersistentContext` 访问目标页面，检查扩展是否成功加载、页面控件数量、是否被重定向到登录页，以及是否存在登录墙或验证码墙：

```bash
npm run acceptance:verify -- \
  --url https://jobs.example.test/campus/apply \
  --record \
  --json
```

如需保留页面截图或脱敏结构大纲用于排障，**输出路径必须位于 git 仓库之外**（例如系统临时目录或 `.test-profiles` 目录）：

```bash
npm run acceptance:verify -- \
  --url https://jobs.example.test/campus/apply \
  --screenshot /tmp/resume-pro-artifacts/apply.png \
  --outline /tmp/resume-pro-artifacts/apply-outline.json \
  --json
```

可选参数：
- `--headed`：以有头模式运行（默认使用现代 Playwright Chromium 的 `--headless=new` 加载 MV3 扩展；若某站点在 headless 下表现异常或需要肉眼观察，可切到 `--headed`）；
- `--timeout-ms <毫秒>`：导航超时（默认 `25000`）；
- `--no-extension`：禁用扩展加载；
- `--record`：将本次验证时间与状态写回 `<profileDir>/sites.json` 并同步刷新 `starter.html`；
- 输出隐私与退出码：`verify` 默认在日志/JSON 中脱敏 URL（剔除 query/hash 并将敏感路径段替换为 `:param`）、不输出原始 `document.title`（仅返回 `hasTitle`），且当扩展未加载或检测到登录墙/验证码墙时返回非零退出码（`1`）。

### 4. 只读提取测试邮箱验证码与激活链接（`acceptance:otp`）

从专用测试邮箱中**只读**查询最近邮件并提取 4–8 位数字（或 6 位含字母数字）验证码与 HTTPS 验证链接，自动过滤年份、颜色十六进制、手机号、端口号以及退订/隐私链接：

```bash
# 使用已保存在 local-config.json 中的测试邮箱
npm run acceptance:otp -- --from jobs.example.test --newer-than 15m --json

# 临时指定测试邮箱与附加关键词
npm run acceptance:otp -- \
  --account test-candidate@example.test \
  --from jobs.example.test \
  --query "验证码" \
  --max 5 \
  --json

# 离线管道模式：直接从 stdin 提取（适合本地自测或脚本对接）
echo "您的登录验证码为：482916，10分钟内有效。" | npm run acceptance:otp -- --stdin --json
```

> 本命令严格只调用只读子命令 `gmail readonly read`，绝不执行任何邮件修改、删除或发送操作；CLI JSON 输出仅包含结构化验证码（`code`/`confidence`/`reason`，不含原始邮件上下文行）与验证链接，不会把无关邮件原文转储到终端。

### 5. 查看状态（`acceptance:status`）

查看独立 Playwright Chromium 路径、Profile 路径及仓库外安全校验结果、占用空间、当前锁状态、脱敏测试邮箱配置以及已登记站点列表：

```bash
npm run acceptance:status
npm run acceptance:status -- --json
```

### 6. 安全清空隔离 Profile（`acceptance:reset`）

需要重置所有登录态和本地缓存时，必须显式传入 `--confirm`：

```bash
npm run acceptance:reset -- --confirm
```

安全保护机制会在删除前强制校验：
1. 必须传入 `--confirm`；
2. 目标目录必须通过仓库外安全校验，不能是根目录、用户主目录、系统浏览器目录、不可解析的悬空符号链接，也不能包含任何层级的 git 仓库（递归检查 `.git`）；
3. 目标路径必须位于 `.test-profiles` 目录下或目录名包含 `resume-pro`，且若目标目录已存在且非空，必须具备验收工具初始化标记（`.acceptance-profile.json`、`sites.json`、`starter.html` 或 `local-config.json`）；
4. 通过位于目标目录外部的原子生命周期锁 `<profileDir>.acceptance-lock.json` 串行化删除过程，若仍有活跃 CLI / 浏览器进程或未确认启动状态的锁则拒绝删除。

---

## 虚构测试候选人资料

真站测试请使用仓库内提供的 100% 虚构测试简历模板：[tests/fixtures/real-site-persona.sample.json](../tests/fixtures/real-site-persona.sample.json)（示例姓名 `林测试`、示例邮箱 `test-candidate@example.test`、示例手机号 `13800138000`、`示例理工大学`、`示例科技有限公司`）。

请勿在真站测试中填入真实个人简历、身份证号、真实手机号或日常个人邮箱。

---

## 严格安全与隐私红线

1. **绝不触碰日常主浏览器**：工具严格拒绝任何 `msedge` / Microsoft Edge 可执行文件以及 Edge / Chrome / Brave 系统用户数据目录，仅启动独立 Playwright Chromium，并在退出时只按本次 `spawn` 的精确子进程 PID 清理。
2. **Profile 强制隔离在 git 仓库外**：`assertSafeProfileDir` 会拒绝任何位于 git 工作树内或包含 `.git` 的目录，并沿父链与符号链接真实路径校验；`assertSafeOutputPath` 默认拒绝向 git 仓库内写入截图和结构大纲。
3. **只保存安全元数据**：`<profileDir>/sites.json` 只记录域名、站点标签、登录方式、时间戳与验证状态，绝不保存密码、Token 或 Cookie；`<profileDir>/local-config.json` 位于仓库外且在默认状态输出中自动脱敏。
4. **脱敏大纲零泄露**：`verify --outline` 仅输出 `origin`/`host`（不落盘原始 URL `pathname`/query）、安全过滤后的 class 名（剔除长数字串与哈希/敏感标识类）、受闭集白名单约束的 ARIA role 与输入控件类型/`readonly`/`disabled` 等结构属性，绝不包含任何输入框 `value` 或页面原始文本。
5. **严禁绕过人机验证**：`verify` 仅做只读检测并在发现滑块或人机验证码时返回 `captchaDetected: true`，提示由人工介入处理，绝不内置任何验证码识别或绕过逻辑。
