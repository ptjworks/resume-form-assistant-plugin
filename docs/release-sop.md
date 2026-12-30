# 维护者发版 SOP：浏览器插件与桌面端

本文是每次发新版时的操作清单。两条发布链路独立；先决定本次改了哪一端，再按对应小节操作。首次桌面 MVP 的实机验收仍须按 [D14 验收工作区](desktop-mvp/acceptance/README.md) 完成。

| 发布对象 | 版本号来源 | 触发动作 | GitHub 产物 | 用户如何得到新版 |
| --- | --- | --- | --- | --- |
| 浏览器插件 | `extension/manifest.json` | **发布正式** GitHub Release `vX.Y.Z` | `wangshen-kuaitian-vX.Y.Z-chrome.zip` | Chrome 商店审核后手动上线；ZIP 可手动安装 |
| 桌面正式版 | `desktop/src-tauri/tauri.conf.json`、`Cargo.toml`、`Cargo.lock` | 推送标签 `desktop-vX.Y.Z` | Windows x64 EXE、macOS ARM64 DMG、各自 SHA-256、备用插件 ZIP | 工作流自动创建正式 GitHub Release；应用只提示下载，不自动安装 |
| 桌面测试版 | 由 `release-beta.js` 从 `main` 生成 `X.Y.Z-beta.N` | 推送标签 `desktop-vX.Y.Z-beta.N` | 同上 | 工作流自动创建 GitHub 预发布；正式版用户不会收到更新提示 |

**版本可以不同。** 例如桌面 `desktop-v0.4.0` 可以配插件 `v0.4.1`，但发版前要检查两者的 Native Messaging 协议与实际连接。根目录 `package.json` 的版本不用于插件发版；桌面 `desktop/package.json` 也不是安装包版本的权威来源。

## 每次发版共同检查

1. 功能、权限和文案已在 PR 中审完并合入 `main`；相应的 [Test](../.github/workflows/test.yml) 与 [Desktop](../.github/workflows/desktop.yml) CI 通过。发版只使用已合入的提交。
2. 确认本次目标版本和 tag 没用过；插件还要看商店是否已有该版本。**不要复用版本号或移动已经发布的 tag。**
3. 插件与桌面连接的改动，要用候选安装包和目标浏览器各做一次真实连接、填写和升级检查。CI 构建成功不能代替安装验收。
4. 首个「网申快填」版本还要按[改名升级说明](desktop-mvp/install-and-update.md#52-从-resume-pro-desktop-测试版升级到网申快填)验证旧测试版迁移：Windows 旧安装项、macOS 旧 `.app`、原档案与 AI Key、扩展 ID 和 Native Messaging 连接。
5. 记录发布 commit、tag、工作流链接、产物哈希、验收结果和已知限制。桌面首个正式版依照 [T4/T5/T6/T7](desktop-mvp/acceptance/README.md) 完成具名签收；**目前 T6 尚未接入发版工作流，维护者必须在推送正式 tag 前自行把关**。

6. 由维护者确认四份对外文案的准确版本，按[文案确认与上线检查](platform-policy-review.md)核对正文摘要、注册及社区服务端版本。公开桌面标签（含 Beta）必须通过文案检查。合入主线前核对 Chrome 商店隐私链接指向的内容。公开文案、实际部署和开放社区分别确认。

## A. 发浏览器插件正式版

首次商店 API、服务账号、GitHub Secret 已配置。细节与故障处理见 [Chrome 商店发版说明](chrome-web-store-release.md)。

1. 在 PR 中把 `extension/manifest.json` 的 `version` 升为未使用的 `X.Y.Z`，合入 `main`。Chrome 扩展版本不用 `-beta`。商店的 `0.4.0` 已手动上线；首次自动送审从 `0.4.1` 或更高版本开始，**不要补建 `v0.4.0` 正式 Release**。
2. 在 Actions 手动运行 **Release Extension**，保持 `dry_run=true`、`release_staged=false`。它会检查、测试、打 ZIP，并留下临时 artifact；不会动商店或 GitHub Release。下载 ZIP 核对 `manifest.json`、版本、扩展 ID 和主要功能。这个试跑结果不是正式 Release 附件。
3. 更新本地 `main`，核对版本与准备发布的 commit，然后创建**正式** GitHub Release。只推 `vX.Y.Z` tag 不会启动插件商店工作流；创建草稿也不会，必须点 Publish release。不要勾 Pre-release。

```bash
git switch main
git pull --ff-only
git status --short
node desktop/scripts/chrome-web-store.js check-release --tag vX.Y.Z
gh release create vX.Y.Z --target "$(git rev-parse HEAD)" --title "vX.Y.Z" --generate-notes
```

4. 查看 Actions → **Release Extension**。它会再次检查、从 tag 的 Git 树打包，把同一份 ZIP 挂到该 GitHub Release，上传 Chrome Web Store，并以 `STAGED_PUBLISH` 送审。检查工作流成功、Release 附件存在、商店的待审版本与 tag 相同。**GitHub Release 和 ZIP 此时已公开，插件内的 GitHub 更新提示也可能出现；商店用户仍要等审核与手动上线。** 失败先查具体步骤和商店草稿，按 [故障处理](chrome-web-store-release.md#6-失败之后怎么重试)处理；不要另建同版本 Release 反复上传。
5. 审核通过、状态变成 `STAGED` 后，每天运行的 Chrome Web Store Watch 会开一个带「商店提醒」标签的 issue，写好版本和下面这条命令（被拒时也会开，见[过审提醒](chrome-web-store-release.md#过审提醒)）。决定上线时在商店后台发布；也可在**该插件 tag** 上运行以下命令。它只公开已暂存的版本，不上传新包：

```bash
gh workflow run release.yml --ref vX.Y.Z -f dry_run=false -f release_staged=true
```

6. 回到商店页面和扩展内核对公开版本、安装和更新。送审成功不等于用户已收到新版。

## B. 发桌面测试版（供验收）

如需补充本轮中文更新说明，请在发版前将正文放进 `docs/release-notes/desktop-vX.Y.Z-beta.N.md`，随候选合入主线。工作流只读取与当前 Beta 标签同名的文件，并自动附上通用的安装风险提示、扩展安装方法、文件校验和及变更记录。

当 `main` 上的桌面版本已设为即将发布的正式 `X.Y.Z` 时，在与远端 `main` 一致的工作区先通过协议门禁，再从仓库根目录运行：

```bash
node desktop/scripts/check-desktop-release.js --require-policy-approval
node desktop/scripts/release-beta.js          # 预览完整 main SHA 和下一枚 beta tag
node desktop/scripts/release-beta.js --push --base-sha "$FINAL_MAIN_SHA" --expected-tag "$BETA_TAG"
```

先把已通过 CI 和批准的完整 SHA 赋给 `FINAL_MAIN_SHA`，把明确批准的预览 tag（如 `desktop-vX.Y.Z-beta.N`）赋给 `BETA_TAG`。脚本会重新读取远端 `main` 和 tag，拒绝与预览或验收记录不一致的值，并严格校验该提交里的协议门禁。随后从这一固定提交创建临时提交，把三处桌面版本改成 `X.Y.Z-beta.N`，推送 tag 后清理临时分支；`main` 不留 beta 版本提交。工作流生成 Windows EXE、macOS DMG、校验文件与备用插件 ZIP，并创建预发布。用**同一预发布**的文件做真实安装与 [D14 候选验收](desktop-mvp/acceptance/README.md)；不要把不同 beta 或临时 artifact 拼成一组候选。

### 桌面构建失败时

先看两个平台的扫描结果。Windows x64 必须扫描 `resume-pro-desktop.exe`，macOS arm64 必须扫描 `resume-pro-desktop`。文件缺失、检查器报错或命中敏感值都要停止。旧流程在扫描失败后仍可能上传中间文件，请勿拿它们补发。安装诊断失败时可以保留已通过扫描的文件排查问题，但发布仍须两个平台构建都成功。

自动重试只处理一种情况：Windows 已成功，macOS 没有领到机器、一步都没执行，且 GitHub 明确报告托管运行器容量不足。适用范围是主线和同仓库向主线提交的受信 PR 的 `Desktop` 检查，以及用主线或与主线工作流一致的受信分支手动触发的 `Release Desktop` 试跑。第一次补跑前等 2 分钟，第二次等 5 分钟，最多补跑两次。有人取消、实际步骤失败、证据不全或达到上限时，先查作业和提示，再决定如何处理。

同仓库向主线发起的 `Metrics Acceptance Packages` PR 检查也按这两次上限处理。分支与标签同名、流程与主线不同的试跑、正式版标签都交给维护者处理。标签绑定原提交和原工作流。如果要改代码，请保留原标签，用新的候选重新核对版本、说明、授权和 CI。

**桌面 Beta 默认由人决定是否补跑。** 只有维护者已确认本轮可以因容量不足自动补跑，且同意成功后可能立即公开下载，才在上面的正式推送命令末尾追加 `--allow-capacity-retry-and-publish`。该选项会创建带注记的标签，写明已批准的主线 SHA、标签名和派生提交。原来的轻量标签不能事后补授权。

控制器在每次补跑前核对原始 Windows 作业记录的注记对象、当前标签和主线，按发版脚本复算三个版本文件，确认没有其他改动，历史发布作业都未执行且没有可见的同名发布。真正创建 Release 前，有推送权限的发布作业会再查所有页，包含草稿。已存在同名发布或查询失败时停止，维护者应先核实冲突。手动试跑只构建两端，发布前的插件打包、六件复验和公开页面仍由标签流程处理。

## C. 发桌面正式版

1. 在 PR 中运行 `node desktop/scripts/set-version.js X.Y.Z`，它会同步 Tauri 配置、Cargo manifest 与锁文件；合入 `main`。如果同步维护 `desktop/package.json` 的开发元数据，也要同步其 lock，但它们不决定安装包版本。
2. 在 Actions 手动运行 **Release Desktop**，选择 `main`。此试跑会分别构建 Windows/macOS 安装包并校验，但**不会创建 Release**。Windows runner 上的安装启动只算诊断，不能代替普通用户机器上的安装验收。
3. 按 [D14 验收](desktop-mvp/acceptance/README.md) 完成所需 Windows、macOS、Chrome、Edge 和升级/恢复检查，确认无阻断缺陷。正式 tag 会重新构建，候选文件与最终文件必须按实际 SHA-256 核对；字节变化不能靠修改旧报告里的哈希放行。
4. 在干净且与远端一致的 `main` 上校验版本、打并推送正式 tag。**只推 tag**；`Release Desktop` 会在双平台构建通过后自动创建 GitHub Release，不需要先手工建。

```bash
git switch main
git pull --ff-only
git status --short
node desktop/scripts/check-desktop-release.js desktop-vX.Y.Z
node desktop/scripts/check-desktop-release.js --require-policy-approval
git tag desktop-vX.Y.Z "$(git rev-parse HEAD)"
git push origin desktop-vX.Y.Z
```

5. 查看 Actions → **Release Desktop**，确认两个平台构建成功。工作流发布前会以当前桌面和插件版本核对完整三件资产并复算各自的校验和。再到该 tag 的 Release 核对 EXE、DMG、每个文件的 `.sha256`、插件 ZIP 和发布说明；从 Release 重新下载并复算哈希，做正式包的安装/连接复验并完成发行记录。工作流目前直接发布 Release；若验收未完成，**不要先推正式 tag**。

## 插件 ZIP 保留规则

- **保留插件正式 Release 的 ZIP。** 它是送商店的同一份包，也给 Edge、手动安装和故障排查提供下载入口。由 CI 从 tag 的 Git 树生成，作为 Release 附件；**不要把 ZIP 二进制提交进 Git 仓库**。
- **现阶段保留桌面 Release 的备用 ZIP。** 桌面设置页的“下载插件包”目前指向该桌面 Release。它是该桌面 tag 的插件源码快照，文件名按 `manifest.json` 的**插件版本**命名，不代表桌面版本，也不自动等同于另一枚插件 Release 或商店已审核的字节。发桌面版时要核对包内版本、兼容性和来源 commit。
- 长期可在桌面下载入口改为定位对应的**插件正式 Release** 后，移除桌面 Release 的重复 ZIP。那之前直接删掉会让现有下载按钮失效。不要使用仓库通用的 `/releases/latest` 找插件：桌面正式版可能成为整个仓库的 latest。

## 固定下载入口与官网

对外统一使用 [官网正式版下载页](https://19991107.xyz/tools/wangshen-kuaitian/download/)。官网在访客打开页面时读取公开 GitHub Releases API，只选择非草稿、非预发布的最高数字版本 `desktop-vX.Y.Z`，并展示该 Release 的实际附件。因此正常推送正式桌面 tag、等待现有工作流发布完整附件即可，无需每次修改网址、官网版本号或维护数据库。

保留现有附件命名约定：`wangshen-kuaitian_<桌面版本>_x64-setup.exe`、`wangshen-kuaitian_<桌面版本>_aarch64.dmg`、`wangshen-kuaitian-plugin-<插件版本>.zip`。更改命名或新增平台时，同步调整官网仓库 `TshyGO/tools` 的下载解析器。附件缺失时官网会显示不可用；API 查询失败时会显示备用发布列表，不会把旧版本标成最新版。

不要使用 `releases?q=desktop-v` 搜索链接作为桌面下载入口，也不要用仓库通用的 `releases/latest`：它可能指向插件独立发布。桌面内用于当前版本配套插件的精确 tag 链接继续保留，不能替换成另一桌面版本的插件包。GitHub 的最新配套插件不代表 Chrome 商店已公开同版本；商店状态仍按上面的独立流程核对。
