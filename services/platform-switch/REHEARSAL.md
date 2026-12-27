# 本机演练：亲眼看到开关 关 → 开 → 关

不连任何真实服务：开关来自本机假服务，Supabase 地址指向一个不存在的本机端口（账号和社区的请求会失败，
但入口的出现和消失、「心得」页签的来回，都能看到）。只在调试构建里生效，正式构建忽略这些环境变量。

占用：假服务用 **127.0.0.1:8793**，开发版用 Tauri 固定的 **1420**（vite）。其他开发会话已经占了 1420 就先停掉它。
数据放在独立目录，不碰你平时的数据。

## 准备（一次）

```sh
mkdir -p /tmp/switch-drill/data /tmp/switch-drill/cache
printf '%s' '{"v":1,"account":{"stable":false,"beta":false},"community":{"stable":false,"beta":false}}' > /tmp/switch-drill/switch.json
```

## 终端 1：假开关服务

```sh
node services/platform-switch/scripts/fake-switch.mjs /tmp/switch-drill/switch.json 8793
```

## 终端 2：开发版

在仓库根目录（macOS 默认 SDK 链接失败时先 `export SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`）：

```sh
RESUMEPRO_DATA_DIR=/tmp/switch-drill/data RESUMEPRO_CACHE_DIR=/tmp/switch-drill/cache \
RESUME_PLATFORM_TEST_URL=http://127.0.0.1:54321 \
RESUME_PLATFORM_TEST_PUBLISHABLE_KEY=sb_publishable_drill_placeholder \
RESUME_PLATFORM_TEST_SWITCH_URL=http://127.0.0.1:8793/v1/switch \
npm --prefix desktop run desktop:dev
```

## 看什么

调试构建每 12 小时才刷新一次，演练时用「重启开发版」触发立即刷新（启动后马上读一次）。开关值在缓存里 24 小时有效，所以关掉后要看到「关」，请改文件再重启。

1. **关**（初始文件）：顶部没有头像和「社区」，导航里有「心得」。
2. 改成全开，重启开发版：出现头像和「社区」，「心得」页签消失（入口并进社区）。
   ```sh
   printf '%s' '{"v":1,"account":{"stable":true,"beta":true},"community":{"stable":true,"beta":true}}' > /tmp/switch-drill/switch.json
   ```
3. 改回全关，再重启：头像和「社区」消失，「心得」页签回来，本机心得照常可用。
   ```sh
   printf '%s' '{"v":1,"account":{"stable":false,"beta":false},"community":{"stable":false,"beta":false}}' > /tmp/switch-drill/switch.json
   ```
4. 只开账号：把 `community` 两项留 `false`、`account` 两项改 `true`：有头像，没有「社区」。
5. 读不到：停掉终端 1 的假服务后重启开发版 —— 缓存还在 24 小时内，入口保持上次的样子；把 `/tmp/switch-drill/data/platform-switch.json` 删掉再重启，入口全关。

> 运行中（不重启）的翻转由 Rust 在 12 小时的刷新点发事件触发，前端的收尾已有自动化测试覆盖
> （`desktop/src/platform-switch-entry.test.tsx`）。想在界面上马上看到运行中的翻转，可以把 `desktop/src-tauri/src/platform_switch.rs`
> 里的 `REFRESH_SECONDS` 临时改成 20 再起开发版，看完改回去。

## 收尾

在两个终端按 Ctrl-C，然后：

```sh
rm -rf /tmp/switch-drill
```

## 免名单的本机回归

在仓库根目录用 Node 22+ 和已有离线 Cargo 依赖运行：

```sh
node --test services/platform-switch/test/*.test.mjs
node services/platform-switch/scripts/desktop-rehearsal.mjs
cargo test --manifest-path desktop/src-tauri/Cargo.toml --locked --offline --lib platform_switch::
```

第二条启动临时环回 HTTP 服务，把实际 Worker 的响应交给桌面 Rust 读入。Beta 依次验证缺配置、仅账号、账号和社区、全关、重开、坏配置，各阶段重启读缓存并对照稳定版始终全关。最后一条覆盖失联、缓存到期和异常响应。

业务闸门另测。只在独占、可丢弃的本机 Supabase 栈运行，需迁完平台库并启用合成测试政策，两个正式版本为空，两道业务闸门和两个限制位全关、名单空。开关切换会取消未完成的注册挑战。让 `psql` 在 PATH 中，`status_file` 指向本机 Supabase 状态 JSON（含 DB_URL）。从仓库根目录运行：

```sh
deno run --no-config --allow-read="$status_file" --allow-net=127.0.0.1,localhost --allow-run=psql services/platform/tests/public-switch-integration.ts "$status_file"
```

这里的账号阶段只验证新注册。后端公开后任何渠道都可直连，Beta 标记只决定客户端入口。紧急关闭要先关后端并验证直连被拒，再关远端入口。桌面可能还持有 24 小时内的缓存。合成测试政策只用于演练，脚本也验证关闭测试模式时注册仍被审核闸门拒绝。
