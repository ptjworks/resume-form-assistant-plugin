# 平台后端（#601）

该目录是 Phase 2 的 Supabase 后端。开发版使用独立测试项目。桌面端通过 Rust 后台访问，后端只存账号资料和用户明确发布的内容。

## 数据与权限

- Supabase Auth 管理邮箱、会话和登录记录。公开资料表只包含账号 ID 和昵称，头像和帖子图片用独立的图片 ID。封禁状态和同意记录只对本人和管理员可读。
- 访客可读取公开资料、已发布内容及公开汇总。收藏、关注名单、拉黑和提醒按所属账号授权。投票和点赞的原始记录在未暴露给 Data API 的 `platform_private`，投过票或到截止时间才返回票数汇总。
- 客户端角色没有平台表写权限。需要内容过滤或权限判断的写操作由对应的云函数承接。管理员名单在 `platform_private.admins`，审核权限查询当前名单和封禁状态。
- 私有图片桶为 `platform-avatars` 和 `platform-post-images`，对象名使用图片 ID。客户端用 `GET /functions/v1/platform-media?id=<图片 ID>` 取一个 60 秒的签名路径，并把返回的 `path` 拼到同一个 Supabase Project URL。隐藏或删除内容后停止签发新链接，已发出的链接到期失效。
- 云函数从环境读取 `SUPABASE_PUBLISHABLE_KEYS` / `SUPABASE_SECRET_KEYS`，兼容本地旧版的 `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY`。管理员密钥只传给云函数。仓库的 Test 工作流会检查桌面端、扩展和管理网页路径中的管理员密钥。如果 #604 增加管理网页目录，构建前把该目录加入检查范围。

## 云函数入口

| 入口 | #601 行为 |
| --- | --- |
| `POST platform-publish` | 校验用户会话，授权后的业务操作由发布功能实现 |
| `GET platform-media` | 校验图片可见性并签发临时路径 |
| `POST platform-media` | 校验用户会话，上传验证由图片发布功能实现 |
| `POST platform-moderation` | 校验用户会话和管理员权限，管理操作由 #604 实现 |
| `POST platform-delete-account` | 校验用户会话，注销与二次验证码核验由 #556 实现 |

需要登录的入口通过 Supabase Auth 实时核验 Bearer token。业务操作尚未接入时统一返回 `501`。资料的外键规定了账号删除后保留帖子、评论、投票和点赞汇总，同时移除原账号关联。#556 的注销流程还需在 Auth 删除前通过 Storage API 清理头像文件。

## 本地验证

在本目录运行以下命令。数据库验证使用 Docker 上的本地 Supabase 项目。

```sh
node --test check-client-keys.test.mjs
node check-client-keys.mjs
npx --yes deno@2.9.6 test supabase/functions/_shared/handlers.test.ts
npx --yes supabase@3.4.0 start -x realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/access.sql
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
