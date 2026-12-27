# 社区远端开关 Worker（app-platform-switch，#606）

桌面应用靠它决定「账号」和「在线社区」能不能用。它只回一份只含布尔值的 JSON，没有别的接口，不读不写任何存储。

## 接口

| 请求 | 返回 |
|---|---|
| `GET /v1/switch`（也认 `HEAD`） | 200，`application/json`，`Cache-Control: no-store`，不带 Cookie |
| 其他路径 | 404 |
| 其他方法 | 405，`Allow: GET, HEAD` |

文档格式（v1）：

```json
{"v":1,"account":{"stable":false,"beta":false},"community":{"stable":false,"beta":false}}
```

- 桌面按自己的版本号选一栏：版本号带 `-beta.N`（N 从 1 起、不带前导零）读 `beta`，其余一律读 `stable`，拿不准按 `stable`。
- `beta` 缺失时测试版跟随 `stable`，上线后可以删掉 `beta` 值。
- `community` 为真而 `account` 为假，桌面按两者都关处理。
- 文档里只有布尔值，没有地址、密钥或文案。桌面不会从这里读到任何别的东西。
- 变量缺失、不是合法 JSON、大于 1 KB、任一渠道读不通，Worker 都回全关。Worker 只发出白名单里的字段，变量里多写的内容不会外泄。

桌面在普通网络故障时仅保留已存在的可信且未过期（24 小时）缓存。没有缓存、缓存损坏或过期均按全关处理；收到不可信或不合规的响应会立即关闸并废弃此前缓存。规则的完整定义在 `desktop/src-tauri/src/platform_switch.rs`，Worker（`parseSwitch`）和桌面共用 `fixtures/cases.json`，两边都有测试，改规则要两边一起改。

## 隐私

- `observability` 关闭，我们不保存请求日志，也就不保存访问者的 IP。
- Cloudflare 作为服务商仍会看到常规的 IP 和 User-Agent 等网络元数据，这一点我们控制不了。
- 桌面发出的请求没有参数、没有 Cookie、没有自定义 UA，不带版本、系统、账号和安装编号。
- 只有用户在本机主动允许账号或在线功能联网时才发请求；撤回后停止请求。每次新的联网选择都要先取得自己的开关结果，旧缓存不能替新选择授权（`desktop/src-tauri/src/platform_network.rs`、`platform_switch.rs`）。

## 怎么改开关

两种方式，日常用第一种，紧急才用第二种。

1. **改仓库配置后部署（日常）**：改 `wrangler.jsonc` 里 `vars.PLATFORM_SWITCH` 的字符串，提 PR、合并后在本目录部署（见下文）。有记录、能回看。
2. **在 Cloudflare 控制台改变量（紧急）**：Workers & Pages → `app-platform-switch` → Settings → Variables and Secrets，改 `PLATFORM_SWITCH`（类型用 Text 或 JSON 都行），保存后立即生效。事后必须补一个 PR，把仓库里的值改成一致，否则下次部署会把控制台的值盖回去。

关社区：把 `community` 的 `stable` 和 `beta` 都改成 `false`。允许联网时启动即尝试刷新，成功后约 10.8–13.2 小时再刷新。失联只沿用距上次成功不足 24 小时的缓存，断网或休眠期间不保证收到关停通知。**这只是客户端的开关，不是安全边界**：真要止损，服务端也要同时拒绝（见 #606 的服务端闸方案）。

## 本地开发和测试

需要 Node.js 22 以上，在本目录：

```sh
npm test
```

测试不需要安装任何依赖，直接用 Node 调 Worker 的 `fetch`。

## 部署

没有自动部署，仓库里没有任何 Cloudflare 凭据。

1. 只部署合进 main 的代码。
2. 用有 Cloudflare 账号权限的 wrangler 登录，先看会改什么：

   ```sh
   WRANGLER_SEND_METRICS=false npx --yes wrangler@4.149.0 deploy --dry-run
   ```

   核对：没有 KV、D1 等绑定；`workers_dev` 关；observability 关；自定义域名是下面写的那个。

3. 部署：

   ```sh
   WRANGLER_SEND_METRICS=false npx --yes wrangler@4.149.0 deploy
   ```

4. 验证（正式域名已确认）：

   ```sh
   curl -i https://switch.19991107.xyz/v1/switch
   ```

   应该是 200、`cache-control: no-store`、没有 `set-cookie`，body 是上面格式的 JSON。

## 域名

正式域名为 `switch.19991107.xyz`（`19991107.xyz` 下的新子域名，Worker 用自定义域名，不开 `*.workers.dev`，那个域名在国内被 DNS 污染）。这个名字写在两处，改名要一起改：

- `wrangler.jsonc` 的 `routes[0].pattern`
- `desktop/src-tauri/src/platform_switch.rs` 的 `SWITCH_URL`

桌面的测试 `switch_url_is_the_fixed_https_endpoint_and_matches_the_worker` 会对这两处，不一致就失败。

## 回退

`npx wrangler deployments list` 找上一个版本，`npx wrangler rollback <版本 id>`。回退前后桌面的行为都是安全的：读不到就按缓存，缓存过期就关。
