# 平台后端（#601）

该目录是 Phase 2 的 Supabase 后端。开发版使用独立测试项目。桌面端通过 Rust 后台访问，后端只存账号资料和用户明确发布的内容。

## 数据与权限

- Supabase Auth 管理邮箱、会话和登录记录。公开资料表只包含账号 ID 和昵称，头像和帖子图片用独立的图片 ID。封禁状态和同意记录只对本人和管理员可读。
- 游客只能读取最近十条公开帖的列表预览和其中的缩略图。搜索、全文、评论、资料、汇总及放大图片需要有效账号会话。收藏、关注名单、拉黑和提醒按所属账号授权。投票和点赞的原始记录在未暴露给 Data API 的 `platform_private`，投过票或到截止时间才返回票数汇总。
- 客户端角色没有平台表写权限。需要内容过滤或权限判断的写操作由对应的云函数承接。管理员名单在 `platform_private.admins`，审核权限查询当前名单和封禁状态。
- 私有图片桶为 `platform-avatars` 和 `platform-post-images`，对象名使用图片 ID。Rust 后台携带会话调用 `GET /functions/v1/platform-media?id=<图片 ID>`，在同一个 Supabase Project URL 取回 60 秒签名路径对应的图片。隐藏或删除内容后停止签发新链接，已发出的链接到期失效。
- 云函数从环境读取 `SUPABASE_PUBLISHABLE_KEYS` / `SUPABASE_SECRET_KEYS`，兼容本地旧版的 `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY`。管理员密钥只传给云函数。仓库的 Test 工作流会检查桌面端、扩展和管理网页路径中的管理员密钥。管理网页位于 `services/platform/admin`，已纳入检查范围。

## 云函数入口

| 入口 | 行为 |
| --- | --- |
| `POST platform-publish` | 检查社区规范状态，过滤、发布、编辑和删除帖子 |
| `POST platform-interactions` | 校验会话，提交或删除评论、标记提醒已读、投票和设置点赞 |
| `GET platform-media` | 校验会话和图片可见性，签发临时路径 |
| `POST platform-media` | 校验用户会话，其他上传能力暂未接入 |
| `POST platform-moderation` | 校验管理员身份，提供举报列表、原文、图片及处置操作 |
| `POST platform-delete-account` | 核验会话和注销验证码，删除账号与头像 |

需要登录的入口通过 Supabase Auth 实时核验 Bearer token。业务操作尚未接入时统一返回 `501`。账号删除后保留帖子、评论、投票和点赞汇总，同时移除原账号关联。注销流程在 Auth 删除前通过 Storage API 清理头像文件。

## 本地验证

在本目录运行以下命令。数据库验证使用 Docker 上的本地 Supabase 项目。

```sh
node --test check-client-keys.test.mjs
node check-client-keys.mjs
npx --yes deno@2.9.6 test supabase/functions/_shared/handlers.test.ts
npx --yes supabase@3.4.0 start -x realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/access.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/community.sql
npx --yes supabase@3.4.0 stop
```

数据库权限测试在事务中创建合成账号和内容，验证后回滚。验证通过后再在维护者指定的测试项目检查部署结果。

## 桌面端账号（#556）

开发版通过桌面 Rust 进程连接独立测试项目。从仓库根目录运行 `npm --prefix desktop run desktop:dev` 时提供以下环境变量。

| 环境变量 | 值 |
| --- | --- |
| `RESUME_PLATFORM_TEST_URL` | 专用 Supabase 测试项目的 Project URL，或本机 Supabase URL |
| `RESUME_PLATFORM_TEST_PUBLISHABLE_KEY` | 同一项目的 publishable key |
| `RESUME_PLATFORM_TEST_REGION` | 托管测试项目的实际区域，`singapore`、`tokyo` 或 `seoul` |

1. 在独立测试项目应用账号迁移，然后部署 `platform-account` 和 `platform-delete-account` 云函数。
2. 在 Supabase Dashboard 的 **Authentication → Email Templates → Magic Link** 中，将主题设为「ResumePro 登录验证码」，将正文替换为 [magic_link.html](supabase/templates/magic_link.html) 的内容并保存。`{{ .Token }}` 会显示六位验证码。已有账号的登录邮件使用该项目的 Supabase Auth SMTP。保持邮件登录开启、关闭公开注册，并设置验证码为 6 位、10 分钟有效、60 秒发送间隔。
3. 用受控的真实邮箱，在开发版完成注册、重开应用确认会话、退出后用收到的六位码重新登录，再确认注销并在测试项目检查邮箱和头像已删除。

新账号和注销的验证码邮件由云函数发出，配置 `PLATFORM_RESEND_API_KEY`、`PLATFORM_ACCOUNT_FROM` 和至少 32 字符的随机 `PLATFORM_ACCOUNT_OTP_KEY`。用于封禁邮箱识别的摘要也依赖最后这个密钥，测试和正式项目分别管理。轮换密钥前要保留历史封禁检查能力。验证码每分钟总投递量由 `PLATFORM_ACCOUNT_MAIL_PER_MINUTE` 控制，默认 10，最小值为 2。至少 1 个名额保留给注销，默认保留 2 个。

注册先验证邮箱，最后提交时在 Auth 的同一创建事务中检查封禁并写入昵称和同意记录。中途关闭清理本次验证进度。头像照片在桌面端裁为 256×256 PNG 后上传，服务端拒绝携带元数据的 PNG。确认注销后，账号保留清理进度。遇到临时故障，可以在账号抽屉选择「继续注销」。注销删除头像对象和账号，保留已发布内容及匿名汇总。

后端 CI 的账号测试使用隔离 Supabase 和 Mailpit。测试内替代 Resend 发信请求，检查取消注册、提交注册、重名、改名、上传头像、注销和真实 Supabase 邮箱验证码登录。


## 桌面端社区开发版（#558）

在独立测试项目应用社区迁移，并更新 `platform-publish`、`platform-media`、`platform-account` 和 `platform-delete-account`。按账号章节配置桌面环境，再设置 `RESUME_PLATFORM_TEST_COMMUNITY=1` 启动调试版本。关于验收数据，使用 `RESUMEPRO_DATA_DIR` 和 `RESUMEPRO_CACHE_DIR` 指向独立的绝对路径。正式构建的社区入口关闭。

发布函数的 `PLATFORM_COMMUNITY_POSTS_PER_WINDOW`、`PLATFORM_COMMUNITY_POST_WINDOW_SECONDS` 和 `PLATFORM_COMMUNITY_DUPLICATE_WINDOW_SECONDS` 从函数环境读取。发布词表由维护者写入测试项目的 `platform_private.sensitive_words`。本机投递、心得、原图和草稿留在桌面端。服务器只接受最终公开版本和处理后的 JPEG，全文搜索使用文字包含匹配，相关排序依次考虑公司标签、标题和正文。

图片先以固定的请求标识写入私有桶。提交事务记录对应的媒体和缩略图，按相同请求重试可以取回原结果。删除帖子时，同一事务移除媒体记录、缩略图和评论并登记待删除的文件，由发布函数通过 Storage API 删除对象。暂时无法删除的文件和过期的暂存对象会在后续社区写入时重试。

`tests/community.sql` 验证 12 条合成帖的匿名权限、匹配次序和事务。后端 CI 的 `tests/community-integration.ts` 另外连接本机 Auth、Data API 和 Storage，验证公开读取、图片签名、发布重试和删除。

## 社区互动接口（#602）

独立测试项目需应用互动迁移并部署 `platform-interactions` 和更新后的 `platform-publish`。桌面端通过现有 Rust 请求通道携带登录会话。下表的写入均向 `/functions/v1/platform-interactions` 提交 JSON，以 `operation` 选动作。服务器根据会话确定操作账号，根据帖子和实际回复目标确定提醒收件人。

| 操作 | 参数 | 成功响应 |
| --- | --- | --- |
| `comment_create` | `post_id`、`request_id`（客户端生成 UUID）、`content`（1–2000 字符）、可选 `reply_to`（被回复的评论 ID） | `{id}`。重试时使用同一个请求 ID 和原内容 |
| `comment_delete` | `post_id`、`comment_id` | `{kept_placeholder}` |
| `notification_read` | `notification_id` | `{read_at}` |
| `vote` | `post_id`、`option_id` | `{option_id}` |
| `like` | `post_id`、`active`（布尔值） | `{active}` |

评论默认每账号 60 秒最多 10 条。同一账号在同一帖子、同一实际回复目标下重复提交相同内容，30 秒内返回 `409 duplicate_comment`。频率超限返回 `429 rate_limited`。用原请求 ID 和原内容重试会返回原评论 ID。删除评论后，该条评论仍计入当期额度。数据库维护者可以在 `platform_private.comment_limits` 配置 `max_comments`、`window_seconds` 和 `duplicate_seconds`。

读取使用登录会话访问下列 Data API。评论和提醒列表按指定顺序分页。

| 用途 | 路径和字段 |
| --- | --- |
| 读一级评论 | `GET /rest/v1/platform_comments`。按 `post_id` 和 `parent_id=is.null` 筛选，使用 `order=created_at.desc,id.desc` |
| 读楼内回复 | 同一张表，以 `parent_id=eq.<楼主 ID>` 筛选，使用 `order=created_at.asc,id.asc`。回复楼内回复时，用 `reply_to_user_id` 关联公开昵称显示 @，用 `reply_to_comment_id` 标识实际被回复的评论 |
| 收件箱与定位 | `GET /rest/v1/platform_notifications?order=created_at.desc,id.desc`。用 `comment_id` 调用 `POST /rest/v1/rpc/platform_community_comment_anchor`，请求 `{target}`，返回 `{post_id, root, comment}` 及可见的作者和回复对象昵称。桌面端先展示关联评论，点击「查看全部评论」后才按页读取其余讨论。目标不可见或已移除时返回 `null`。评论 `status=deleted` 时显示占位 |
| 投票详情 | `POST /rest/v1/rpc/platform_community_poll`，请求 `{target}`，返回问题、按顺序排列的选项、截止状态、本人选项和当前可见票数 |
| 票数和点赞总数 | `POST /rest/v1/rpc/platform_post_stats`，请求 `{target}`（帖子 ID）。有效账号都能查看可见帖子的点赞总数。`vote_totals` 在投过票或截止后返回以选项 ID 为键的票数 |
| 本人状态 | `POST /rest/v1/rpc/platform_community_member_state`，请求 `{target}`（帖子 ID），返回 `{liked, favorited, voted_option_id}` |
| 私有收藏 | 沿用 `platform-publish` 的 `favorite` 操作，以及 `platform_community_bookmarks` 读取 |

新建带投票的帖子时，`platform-publish` 使用 `save_poll` 操作，`submission.poll` 包含 `question`、2–4 个字符串 `options` 和带时区的 ISO 时间 `closes_at`。问题最多 120 字符，每个选项最多 80 字符，截止时间须在未来。普通发布和编辑使用 `save`，编辑保留原投票。重复投票和投票截止分别返回 `409 already_voted` 和 `409 poll_closed`。评论和投票文案走发布过滤，过滤失败使用现有 `422 personal_information` 或 `422 blocked_word`。

`tests/interactions-integration.ts` 用两个本机账号验证跨账号评论和提醒、定位、删除与并发、投票可见时机、登录后可见的点赞总数和私有收藏。

本机 Supabase 启动后，在本目录用以下测试配置运行 Edge Runtime。

```sh
env_file=$(mktemp)
cat > "$env_file" <<'EOF'
PLATFORM_COMMUNITY_POSTS_PER_WINDOW=3
PLATFORM_COMMUNITY_POST_WINDOW_SECONDS=60
PLATFORM_COMMUNITY_DUPLICATE_WINDOW_SECONDS=60
EOF
npx --yes supabase@3.4.0 functions serve --env-file "$env_file"
```

在另一个终端的同一目录运行集成测试，经本机网关发送请求。

```sh
status_file=$(mktemp)
npx --yes supabase@3.4.0 status -o json > "$status_file"
npx --yes deno@2.9.6 run --allow-read="$status_file" --allow-net=127.0.0.1,localhost \
  tests/interactions-integration.ts "$status_file" --edge-http
```

使用原生 Supabase stack 时，用 `supabase stack status --output-format json` 生成同一个状态文件。

## 关注、个人主页和拉黑（#603）

在 #602 合并后，维护者验收版使用独立测试项目。暂停验收流量，先应用社交迁移，再部署 `platform-interactions` 和 `platform-media`。确认新版媒体签名可用后恢复验收。旧版媒体函数调用的签名接口会在迁移后移除，回滚时需将迁移与媒体函数一并恢复至同一版本。开发版仍使用本页的社区开关。

- `platform_community_feed` 增加可选的 `author` 和 `following_only`。关注页按帖子发布时间向后翻页，包含关注前已公开的帖子。游客预览继续使用独立入口。
- `platform_community_profile` 接收 `{target}`，返回公开资料和关注、粉丝计数，以及当前账号对该用户的关注状态。关注、粉丝与黑名单使用 `platform_community_connections`，以会话账号为名单拥有者，通过 `followers` 或 `blocked_only` 选择，支持 `after_id` 分页。收藏继续使用本人收藏接口。
- `platform-interactions` 的 `follow` 和 `block` 接收 `{profile_id, active}`。新增关注时写一条提醒。拉黑移除双方已有的关注关系，登录后双方互相隐藏个人主页、内容和相关提醒，并限制互动。私有媒体签名在签发前后使用已验证的查看者会话。游客继续使用公开预览。收藏记录保留，解除拉黑后恢复可见，关注须重新添加。

双账号验收沿用 `tests/interactions-integration.ts`。桌面端从帖子或评论打开作者主页，关注后在「关注」页查看该作者的新旧公开帖，再检查自己的关注、粉丝名单和收藏。两个账号互相关注，再从一个账号拉黑。检查双方的最新、搜索、收藏、旧链接和互动，以及第三方与游客的公开读取。发起人从「社区 → 我的 → 黑名单」解除。

## 社区举报和管理开发版（#604）

在独立测试项目应用审核迁移并部署 `platform-interactions`、`platform-moderation` 和 `platform-cleanup`。在云函数环境配置 `PLATFORM_MODERATION_REPORT_THRESHOLD`（至少两个不同账号）和 `PLATFORM_MODERATION_WEB_ORIGIN`（管理页精确 Origin）。桌面端沿用 #558 的测试环境变量。举报通过 `platform-interactions` 的 `report` 操作提交 `target_type`、`target_id` 和 `reason`，举报帖子另提交当前详情的 `expected_edit`（`edited_at` 或 `null`）。服务器确认版本、提交者和阈值。原因值为 `rules`、`advertising`、`personal_information`、`abuse`、`profile`。双向拉黑隐藏的内容也无法举报。自动隐藏按帖子的当前版本或评论本身统计不同账号。同一账号对同一版本或同一条评论计一次。帖子编辑后，同一账号可以举报新版本。旧版本的举报仍留在人工审核队列。

管理页使用已有账号的六位登录验证码。维护者在测试数据库的 `platform_private.admins` 中登记测试管理员的账号 ID。将管理页静态文件放在受控 HTTPS 站点，或在本机测试时用 loopback Origin。把以下公开配置写入管理页旁的 `config.json`。

```json
{
  "url": "https://YOUR_TEST_PROJECT.supabase.co",
  "publishable_key": "sb_publishable_REPLACE_WITH_TEST_KEY"
}
```

本地示例从平台后端目录运行 `python3 -m http.server 4174 --bind 127.0.0.1 --directory admin`，对应的云函数 Origin 为 `http://127.0.0.1:4174`。网页只在内存保存本次会话，云函数核验权限后才加载队列和原文。私有图片使用 60 秒签名路径。每个待处理举报记录对应的内容版本，管理页按需签发该版本的配图。举报头像或昵称时一并记录当时的资料。结案或目标物理删除后释放快照，已替换的配图和头像由现有清理流程删除。账号注销优先清理头像和昵称。手动隐藏保留待处理项，管理员可以恢复或删除。封号立即隐藏相关内容并阻止写入，注销后继续隐藏。普通账号注销不生成封禁摘要。

`tests/moderation-integration.ts` 在隔离本机栈验证举报、权限、并发隐藏、恢复、删除和日志。对本机函数设置阈值和发布参数后，加 `--edge-http` 可经网关执行。 `tests/account-integration.ts` 覆盖实际注销以及同一邮箱重新注册被拒绝。生产社区开关继续遵循 #561 的上线条件。

### 审核媒体的定时清理

内容删除或结案时会尝试清理释放的旧配图和旧头像。为了让超出单批上限或暂时失败的任务继续执行，在独立测试项目配置每分钟运行的 Supabase Cron。清理函数复用现有队列，当前使用或仍被其他待审举报引用的媒体继续保留。

1. 为函数环境设置 `PLATFORM_CLEANUP_JOB_KEY`，使用 `openssl rand -hex 32` 生成独立凭证。把同一值保存到项目 Vault 的 `platform_cleanup_job_key`，项目 API URL 保存到 `platform_cleanup_project_url`。
2. 应用迁移并部署 `platform-cleanup` 后，在测试数据库运行 [schedule-cleanup.sql](supabase/schedule-cleanup.sql)。重复运行会更新同名任务。回滚时先在该数据库运行 `select cron.unschedule('platform-media-cleanup');`。
3. 在 Edge 日志或 `net._http_response` 验证调用成功，再核对待回收对象。Cron 任务执行记录用于确认请求已发出。函数一次处理两条队列各一批，后续调用继续处理剩余对象或重试暂时失败的删除。

本机用本页的阈值、发布参数和测试清理凭证运行真实 Edge Runtime。CI 通过 `tests/cleanup-integration.ts` 验证删除评论、跨批回收、继续保留被引用的对象以及失败后重试。上线仍受 #561 和 #606 的条件约束。
