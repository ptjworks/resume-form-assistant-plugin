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
| `POST platform-moderation` | 校验管理员身份，提供举报处理、申诉和个人信息删除请求登记 |
| `POST platform-delete-account` | 核验会话及注销验证码，持久记录已确认的注销，再清理头像和账号 |

需要登录的入口通过 Supabase Auth 实时核验 Bearer token。业务操作尚未接入时统一返回 `501`。账号删除后保留帖子、评论、投票和点赞汇总，同时移除原账号关联。注销流程在 Auth 删除前通过 Storage API 清理头像文件。

## 服务端发布门禁（#606）

`platform_private.release_state` 的注册、社区两项独立，首次部署默认全关。缺行时也默认关闭。仅数据库维护者可操作，普通账号及 Edge Functions 的 `service_role` 都无权直接修改这张表。Cloudflare 远端开关负责桌面入口，服务端门禁负责真正的 API 权限。维护期间应保持桌面账号入口可用，以便已有账号登录、注销，及从已知内容 ID 请求删除或举报。社区浏览关闭后帖子界面会收起，用户仍可从「设置 → 隐私与关于」向 `contact@19991107.xyz` 提出请求。

在正式项目确认身份和目标后，维护者可通过 SQL Editor 暂停社区或同时暂停注册。

```sql
update platform_private.release_state set community_enabled = false;
-- 若同时暂停注册：
update platform_private.release_state set registration_enabled = false, community_enabled = false;
select registration_enabled, community_enabled from platform_private.release_state;
```

关闭后普通游客预览、登录用户的 Data API 读表/RPC 和媒体签名均关闭；所有普通发布和互动写入在最终数据库事务再次核对。已持有写锁的短事务在关闭生效前完成，已经返回或正在传输的数据无法撤回，既有媒体签名最多持续原定 60 秒。关闭注册会撤销尚未完成的验证码和验证票据；重开时还会撤销关闭期间从备份恢复的旧票据。已在途的邮件有可能送达，但不能完成新的注册。账号登录、注销、作者删除、举报、管理员与清理 API 保留。

当前支持两项独立的关闭、限定测试名单、公开三种模式。正式受控验收只使用专用合成测试邮箱，不临时向公网打开普通社区或注册。本机 CI 在验收默认关闭之后只打开隔离堆栈供原功能测试，随后关闭两项并验收限定名单。

#### 封号与客服申诉

封号后，用户不能修改昵称和头像、恢复默认头像、浏览或操作在线社区。公开和限定模式均执行这项限制。互动暂停与封号分别处理。本机功能、退出登录、注销和撤回同意保留。管理员须核对原来信与申请人身份，按申诉或个人信息请求处理。提交移除头像请求不会自动解除封禁，重新确认同意也不会自动解封。

## 限定正式预发布名单

`registration_enabled` 和 `community_enabled` 为 `false` 时必定关闭。为 `true` 时，分别用 `registration_restricted`、`community_restricted` 决定是否限定；限定名单为空时默认拒绝，最多各 32 项。名单保存在非公开的 `platform_private.release_state`，普通客户端及 Edge 的 `service_role` 都不能读取或修改列表。管理员身份本身不具有普通社区资格。

1. 维护者确认使用专用合成邮箱（不得使用真实用户或实际管理员邮箱），在自己的可信本机内存计算注册 recipient key。公式为 `email.trim().toLowerCase()`，以现有 `PLATFORM_ACCOUNT_OTP_KEY` 的 UTF-8 字节作 HMAC-SHA-256 密钥，以 `email:` 加规范化邮箱的 UTF-8 字节为消息，得到 64 字符小写十六进制摘要。维护者可对 ASCII 合成邮箱用以下无回显终端计算。原始邮箱和密钥不进入 SQL、聊天、仓库或测试日志；只把计算出的摘要录入私有 SQL 配置。

   ```sh
   python3 - <<'PY'
   from getpass import getpass
   import hashlib, hmac
   address = getpass('专用合成邮箱: ').strip().lower()
   if not address.isascii(): raise SystemExit('请使用 ASCII 合成邮箱')
   key = getpass('现有 OTP 密钥: ')
   if len(key) < 32: raise SystemExit('密钥长度不合规')
   print(hmac.new(key.encode('utf-8'), ('email:' + address).encode('utf-8'), hashlib.sha256).hexdigest())
   PY
   ```

2. 维护者通过目标项目的私有 SQL Editor 配置名单。占位符需替换为上一步的专用摘要，不能将实际值提交。本轮先只允许名单注册，社区保持限定模式且暂无批准账号。

   ```sql
   update platform_private.release_state set
       registration_enabled = true, registration_restricted = true,
       registration_recipient_keys = array['<测试摘要>']::text[],
       community_enabled = true, community_restricted = true,
       community_user_ids = '{}';
   ```

3. 专用测试邮箱走正常验证码注册流程。限定注册时，所有合法发码请求在核对全局开关、地址格式和四项确认后，统一返回随机挑战 ID 和重发等待时间。针对邮箱的资格判断、限流、投递和启用验证码由 Supabase 的 `EdgeRuntime.waitUntil` 托管，回执不表示已送达。若运行环境缺少后台任务能力，限定发码统一暂停。部署验收须确认请求返回后后台任务能执行完成，模拟邮件服务失败和撤销资格后仍无有效挑战。开放注册和注销的发码保留同步错误反馈。限定测试只使用专用合成邮箱维护名单，不应把该模式当作面向真实用户的完整抗枚举机制。注册本身不会给社区资格。维护者在注册完成后及时（验证码挑战原有的十分钟窗口内）由对应私有摘要查到完成登记的 Auth UUID，确认是刚完成验证的预定合成邮箱，随后显式批准。查询与审批均无需邮箱明文。已存在但未经过限定注册验证的账号、真实管理员、旧的或恢复来的登记均没有此批准资格；登记已过期时应使用新的专用合成邮箱重新完成受控登记，而不是手工直接追加 UUID。

   ```sql
   select completed_user from platform_private.account_challenges
   where recipient_key = '<测试摘要>' and restricted_admission_eligible
       and completed_user is not null and not cancelled and expires_at > clock_timestamp();
   select platform_private.approve_restricted_community('<已核实的测试 UUID>'::uuid, '<测试摘要>');
   ```

4. 撤销注册名单或普通社区资格时分别使用 `array_remove`，不要改动原始邮箱/密钥。任何注册门禁状态或邮箱名单变化会取消全部未完成注册验证码、验证票据和认领。任何社区门禁状态或 UUID 名单变化会作废旧的未提交发布预留，请用新请求重新发布。实际 Auth 邮箱改绑、取消确认或注销会原子撤销该 UUID 的资格和旧注册批准证据，改回旧邮箱、删除后用同邮箱重建都不能继承资格。

   ```sql
   update platform_private.release_state set
       registration_recipient_keys = array_remove(registration_recipient_keys, '<待撤销测试摘要>');
   update platform_private.release_state set
       community_user_ids = array_remove(community_user_ids, '<待撤销测试 UUID>'::uuid);
   ```

   结束受控验收时保持注册与社区均关闭，并清空两份名单。已经发出的验证码邮件无法撤回，但撤权后的验证、认领和 Auth 提交不能继续；既有签名图片地址最多继续原定 60 秒，正在签名的普通请求会在返回前再次核对资格。已经发出或正在传输的浏览响应无法撤回。

### 备份恢复

恢复必须在与公众隔离的项目完成。`release_state` 是迁移种子表，包含该表的备份按现有种子恢复流程处理（必要时按已批准的 `RESTORE_TRUNCATE=1` 流程）；即使备份源为全开，`COPY` 导入时也强制设为全关，包括恢复会话使用 `session_replication_role=replica` 的情况。旧备份未包含该表时，目标迁移的种子保持默认关闭。还原数据库后应查询两项均为 `false`、限定标志均为 `false`、两份名单为空，继续注销台账及图片恢复验收；不要在验收结束前开启门禁。旧列 COPY 和包含新列的 COPY 都清空名单与标志，恢复的已完成注册记录也失去受控批准证据。注册门禁重新开启的事务会撤销恢复来的未完成注册票据。

## 注册政策登记及独立确认（#606）

正式政策与发布门禁独立。`platform_private.policy_documents` 由数据库 owner 在维护者确认对外文案后登记文档版本、SHA-256、可追溯的文本来源和真实确认记录。用 `review_ref` 引用维护者确认记录，单独保留适用的法律依据和审核材料。相同文档版本不可覆盖哈希，也不能删除历史证据所用文本。`policy_registration_sets` 把批准的用户协议、隐私政策、独立境外数据告知绑定为不可变注册集合。年满 18 周岁是独立本人自我声明，其声明文本版本和摘要对应已批准的用户协议；它不是实际年龄核验，服务不收生日、身份证、人脸或第三方实名材料。当前尚没有实际专业批准元数据，不能把测试或审阅稿登记成正式批准数据。

维护者在 `policy_activation` 上以已批准集合版本显式打开正式注册合同，社区规则也须有已批准版本且当前完整注册集合存在。仅暂停新注册时应关闭独立的发布 `registration_enabled` 门禁，保留已批准合同指针。默认两个合同指针都是空，正式正常注册不能由 v1 请求或仅客户端 manifest 绕过。

注册发码前客户端明确提交四项独立 action 的自述值和对应版本、摘要；服务器比较当前批准集合的完全一致绑定，只有匹配才预留验证码发送额度。验证码挑战及验证、认领、最终 Auth 插入都复验有效集合。正式注册在同一 Auth 事务写入四条私有 `registration_policy_consents` 证据，保存账号 UUID、集合、行动、文档键及版本/摘要和服务器收到独立确认的时间（不是对实际年龄或每次客户端点击时刻的核验）。现有 v1 记录不回填为正式证据。最终证据按现有账号注销策略删除，未完成挑战的临时政策绑定随挑战清理，过期绑定由清理任务分批移除。政策切换取消旧注册票据并清理待办绑定。已有账号登录、退出、注销、删除和举报等权利入口仍可用。

第 26 项迁移将历史确认与当前权限分别保存。`account_policy_authority` 保留当前账号权利状态、随机 revision、实际完成确认的历史注册集合和授权 epoch。`account_policy_events` 追加真实注册、重签及撤回事件，绑定请求编号、前后 revision、实际确认文本和服务器处理时间。旧账号及旧 v1 流程不自动生成正式当前权限。客户端通过已验证身份的 `platform-account` 请求 `policy_status`、`policy_withdraw` 或 `policy_confirm`，状态和请求编号仅对应当前本人。撤回立即保留历史证据但关闭普通认证浏览及新增互动，仍保留登录、举报、申诉、本人删除、注销及恢复默认头像等入口。已有内容可由其他仍具有相应权限的用户照常浏览；被封禁或暂停互动另按既有处理规则。再次确认须独立提交当前批准的四项动作和完整版本摘要，服务端在同一事务更新权限及证据。陈旧请求通过 revision 和表示当次批准文本的 registration epoch 拒绝，重复请求只读当前状态。正式确认也受账号注销状态保护。

任何已激活注册集合切换都更换展示 epoch 并撤销旧的待完成票据。只有维护者在 `policy_nonmaterial_compatibility` 明确登记两份已批准集合的有方向兼容关系及真实专业审核引用，才能在不涉及实质变更的切换时保持原授权 epoch。其他切换、进入或退出隔离测试、清空激活指针及恢复均重新生成授权 epoch。兼容切换不改写旧用户的真实确认文本，也不给已撤回账号恢复权限。正式事后撤回和重签操作仍需独立权利记录与专业审核安排。

仅独立合成测试环境允许维护者显式设置 `policy_activation.test_enabled=true`，且测试合同与正式合同互斥。Edge Functions 还必须设置 `PLATFORM_POLICY_TEST_MODE=true`；缺少该隔离标志时即使数据库 test_enabled 开启，公开 Edge 也不允许测试 v1。service-role 的 legacy 注册 RPC 仅供受信任维护者在显式隔离 test mode 执行旧 v1 测试夹具，在正式或默认状态不可用于注册。生产项目不设置这一环境标志。还原数据库时保留不可变审批历史与正式证据，但 `COPY` 即使使用 replica 模式也会将 activation 的测试标志和两个合同指针清空，恢复后需重新审核激活，不复用旧票据。恢复的账号权限一律重新生成 revision 并清空旧授权 epoch，历史事件及已知撤回保留。即使重新启用相同批准文本，也须逐一按独立可信记录核对，无法核实的账号明确重新确认。当前正式独立记录尚未启用，逐账号对账流程尚未获审阅，不能以恢复数据或历史同意自动放行。

恢复图片使用已关闭所有普通及限定门禁、关闭测试模式且无激活协议的隔离目标。新发帖图片在上传之前和 Storage 实际保存元数据时都核对有效的未完成请求、现行权限及对象预约。普通请求被撤回、退役或已提交后不能重新上传。历史图片恢复通过仅数据库 owner 有权调用的 `resume_backup_restore.grant_post_image_lease` 和 `release_post_image_lease`，针对准确的对象路径取得两分钟租约并释放。任何发布或政策状态切换都撤销租约。恢复不会新增帖子、媒体关联或投稿回执。旧于第 26 项迁移的恢复继续按原版本流程。

### 独立权利记录传递（第 27 项迁移）

`rights_journal_source` 默认为未配置。仅数据库 owner 能在公开及限定发布门禁全部关闭、名单清空、隔离测试和正式策略指针关闭的隔离状态首次启用明确的 `ledger_id` 和新的 `source_generation`。第 30 项迁移允许在发布门禁全部关闭、名单清空和隔离测试关闭的维护状态，直接将既有活动台账轮换为同一台账的新代际，保留现行已批准正式策略指针及账号授权 epoch，避免维护导致无关重签。首次启用、清空、删除来源或变更既有台账标识仍须完全隔离。`rights_journal_source_history` 保留已使用的代际，不能重新激活旧代际。已有真实记录仍保存在 `account_policy_events`，不补造之前的独立传递记录。新来源启用后的真实注册、确认或撤回在原事务追加 `rights_journal_delivery`，用户权利在数据库立即生效，不等待独立对象写入或回执。

已启用独立台账时，注销删除 Auth 身份、现行权限及历史确认行。已送达行按原规则级联移除。尚未送达的活动事件在同一事务内只保留待签收的原事件，沿用原代际和请求编号，独立端核验成功并由发布任务提交回执后清除。长时间失败须人工排查，未完成前不能轮换来源。恢复的快照一律禁止重新投递，注销台账补删和授权核对仍须单独执行。部署第 31、32 项新增迁移前，需先核对私有备份工具、目标表结构、保留安排和历史快照的处理。

独立传递由现有 `platform-cleanup` 每次最多处理 8 条未确认事件。只有当前数据库来源同时与 Edge 的以下配置完全匹配时才可传递，默认未配置的来源不会进行外部请求。

| 配置 | 用途 |
| --- | --- |
| `PLATFORM_RIGHTS_JOURNAL_URL` | 经批准的独立 Worker 完整 HTTPS 地址，路径 `/v1/account-policy-events` |
| `PLATFORM_RIGHTS_JOURNAL_LEDGER_ID` | 对应 Worker 的 32 位小写十六进制独立台账标识 |
| `PLATFORM_RIGHTS_JOURNAL_SOURCE_GENERATION` | owner 已在当前库激活的来源 UUID |
| `PLATFORM_RIGHTS_JOURNAL_HMAC_KEY` | 与其他台账及环境独立的 64 位小写十六进制传输签名密钥 |
| `PLATFORM_RIGHTS_JOURNAL_TRUSTED_PUBLIC_KEYS` | 允许验签的 Ed25519 公钥 JSON 映射，键为原始公钥的 SHA-256 小写十六进制摘要，值为 32 字节原始公钥的小写十六进制表示，轮换时保留尚需验签的旧公钥 |

传递正文以独立 Worker 的固定字段顺序和原事件的六位小数 UTC 时间序列化，服务核对完整正文及 Ed25519 签名回执后才记录独立送达。未送达或来源不符表现为清理任务未完成，允许重试但不改变既有账号权利，日志不写事件正文或签名密钥。独立服务临时不可用时继续记录本库待传递事件，保留当前数据库来源以免遗漏新发起的权利请求。变更或关闭旧来源前须先将仍在该来源的实际待传递记录全部确认送达，否则数据库拒绝变更。维护时直接切换至新的独立来源并同步发布者配置，经读回核对后再恢复普通门禁。无需为普通轮换清空现行正式策略指针。独立清理限于非现行且已核对的封存历史代际。旧来源已恢复且标记不可重传的历史记录不阻止新来源启用。

恢复时数据快照内的来源指针强制为空，原快照的传递行保留回执和历史但均标为不可重传。仍需先核对独立注销台账及实际注销，再取得独立权利记录的可信来源截止点和完整签名链，按每一账号的实际前后 revision 及审核结论核对，不能按时间戳或对象列表顺序猜测最终状态。同一批传递可并发，回执抵达顺序无权决定用户的当前审核状态。未核实或缺失的账号必须重新明确确认。尚未实现从该独立记录自动恢复账号权限，不得据送达回执独自解开门禁。外部台账的保留期限、独立账号删除及清理对账操作，以及正式密钥、Worker 和桶的配置仍须专业审阅与正式授权。

## 本地验证

在本目录运行以下命令。数据库验证使用 Docker 上的本地 Supabase 项目。

```sh
node --test check-client-keys.test.mjs
node check-client-keys.mjs
npx --yes deno@2.9.6 test supabase/functions/_shared/handlers.test.ts supabase/functions/_shared/cleanup.test.ts supabase/functions/_shared/rights-journal.test.ts
npx --yes supabase@3.4.0 start -x realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/release-gate.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/restricted-release.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/policy-registration.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/community-policy.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/account-policy.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/rights-journal.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/support-retention.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/interaction-hold-review.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/rights-journal-maintenance.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/appeal-unban.sql
# 后续功能测试只在隔离本机堆栈打开两项。
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'update platform_private.release_state set registration_enabled=true, community_enabled=true'
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'update platform_private.policy_activation set test_enabled=true'
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/access.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/community.sql
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 < tests/operation-log.sql
# 最后在本机关闭两项，验证直接 REST 和云函数权利入口，不干扰前面的空日志检查。
docker exec -i supabase_db_resume-platform psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'update platform_private.release_state set registration_enabled=false, community_enabled=false'
status_file=$(mktemp)
npx --yes supabase@3.4.0 status -o json > "$status_file"
npx --yes deno@2.9.6 run --allow-read="$status_file" --allow-net=127.0.0.1,localhost tests/release-gate-integration.ts "$status_file"
npx --yes deno@2.9.6 run --allow-read="$status_file" --allow-net=127.0.0.1,localhost --allow-run=docker tests/restricted-release-integration.ts "$status_file" --docker
npx --yes deno@2.9.6 run --allow-read="$status_file" --allow-net=127.0.0.1,localhost --allow-run=docker tests/policy-registration-integration.ts "$status_file" --docker
npx --yes deno@2.9.6 run --allow-read="$status_file" --allow-net=127.0.0.1,localhost --allow-run=docker tests/account-policy-integration.ts "$status_file" --docker
npx --yes deno@2.9.6 run --allow-read="$status_file" --allow-net=127.0.0.1,localhost --allow-run=docker tests/rights-journal-integration.ts "$status_file" --docker
npx --yes deno@2.9.6 run --allow-read="$status_file" --allow-net=127.0.0.1,localhost --allow-run=docker tests/support-hold-review-integration.ts "$status_file" --docker
rm -f "$status_file"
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
2. 在 Supabase Dashboard 的 **Authentication → Email Templates → Magic Link** 中，将主题设为「网申快填 登录验证码」，将正文替换为 [magic_link.html](supabase/templates/magic_link.html) 的内容并保存。`{{ .Token }}` 会显示六位验证码。已有账号的登录邮件使用该项目的 Supabase Auth SMTP。保持邮件登录开启、关闭公开注册，并设置验证码为 6 位、10 分钟有效、60 秒发送间隔。
3. 用受控的真实邮箱，在开发版完成注册、重开应用确认会话、退出后用收到的六位码重新登录，再确认注销并在测试项目检查邮箱和头像已删除。

新账号和注销的验证码邮件由云函数发出，配置 `PLATFORM_RESEND_API_KEY`、`PLATFORM_ACCOUNT_FROM` 和至少 32 字符的随机 `PLATFORM_ACCOUNT_OTP_KEY`。用于封禁邮箱识别的摘要也依赖最后这个密钥，测试和正式项目分别管理。轮换密钥前要保留历史封禁检查能力。验证码每分钟总投递量由 `PLATFORM_ACCOUNT_MAIL_PER_MINUTE` 控制，默认 10，最小值为 2。至少 1 个名额保留给注销，默认保留 2 个。

注册先验证邮箱，最后提交时在 Auth 的同一创建事务中检查封禁并写入昵称和同意记录。中途关闭清理本次验证进度。头像照片在桌面端裁为 256×256 PNG 后上传，服务端拒绝携带元数据的 PNG。确认注销后，账号保留清理进度。遇到临时故障，可以在账号抽屉选择「继续注销」。注销删除头像对象和账号，保留已发布内容及匿名汇总。

后端 CI 的账号测试使用隔离 Supabase 和 Mailpit。测试内替代 Resend 发信请求，检查取消注册、提交注册、重名、改名、上传头像、注销和真实 Supabase 邮箱验证码登录。



### 注销台账

部署账号服务前，在独立私有 R2 台账的追加 Worker 配置好环境标识和签名密钥，然后给 Edge Functions 设置 `PLATFORM_DELETION_LEDGER_URL`（完整 HTTPS 地址，路径为 `/v1/account-deletions`）、`PLATFORM_DELETION_LEDGER_ID`（与 Worker 相同的 32 位小写十六进制台账标识）和 `PLATFORM_DELETION_LEDGER_KEY`（与 Worker 相同的 64 位小写十六进制签名密钥）。测试和正式环境分别使用自己的台账桶与签名密钥。

验证码核验和注销准备完成后，`platform-delete-account` 会先收取台账确认，再移除头像和 Auth 账号。台账不可达或回执丢失时，账号保留为待注销，桌面可以用原入口继续。台账先接收账号 UUID。Auth 删除事务同时写下一条含 UUID、台账标识和完成时间的待发布回执。云函数尽快发布，现有清理任务定期重试，收到同一时间的 R2 确认后清除待发布项。恢复管理员用备份仓库的 `restore.sh deletions` 调用本仓库的离线补删入口，按台账补删后再恢复图片。补删入口复用当前注销和封禁清理逻辑。

被封账号从 Auth 删除时首次写入邮箱摘要，按 UTC 日历满一年解除注册限制，随后由现有清理任务分批删除摘要。账号仍存在时，封禁状态继续由 `banned_at` 管理。普通注销不留下摘要。

恢复旧备份时，已有摘要沿用原记录时间。补建摘要使用原注销事务确认的完成时间。只有已核验意向的记录仍会补删账号，涉及封禁摘要时将进入待核实状态并阻止恢复项目切换流量。原始完成证据到达后重跑即可清除待核实状态。恢复项目关闭源台账写入配置。快照之后发生的封禁、解封和换邮箱须用独立记录核对。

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

管理员核对可信的未成年人线索时，可以从举报详情进入「核对账号互动状态」，或通过受控邮箱核对账号 UUID 后在「互动暂停」查询。第 29 项迁移增加人工复核记录和待处理列表。暂停当天按北京时间为第 0 天，7 个中国大陆工作日内须实际人工复核，自暂停日起 30 个自然日内作出明确初步决定。两个截止点均为相应日期的下一日北京时间零点。暂停前先查询私有未暂停状态的随机 revision，人工复核、继续暂停决定和解除则依据当前暂停 revision。每项操作使用独立编号，实际暂停或解除后更新状态标识，陈旧暂停请求不能在解除后重新生效。每次继续调查或维持暂停须登记最少理由代码并选择最迟 30 个自然日内的下一次复核日期。逾期显示提醒，仍须人工作出实际决定，不会自动解除或升级为封禁。线索原文、年龄信息及核验材料留在受控邮箱。

暂停拒绝新增或编辑帖子、评论、投票、新增点赞、收藏和关注，并作废未完成的发布请求。浏览历史内容、撤销已有互动、拉黑、举报、自删、登录和注销仍按原有权限处理。暂停本身不隐藏内容、不修改永久封禁状态，也不产生注销后的封禁邮箱摘要。曾参与实际暂停、后续维持或解除决定的管理员须在相关申诉中回避。后续处置与已有申诉的独立负责人、在途邮件处理发生冲突，或会使已有申诉失去最后一名独立复核者时，后台拒绝该次决定，继续保持当前状态。后来收到的申诉若暂无未参与原处置的可用管理员，须另行安排独立人工复核并继续保留案件。已确认的删除请求仍走正常入口。

备份恢复会保留快照当时的 `platform_private.interaction_holds` 和真实复核历史，活动暂停和私有 `interaction_hold_states` 的随机 revision 均重新生成。快照前的旧决定或旧暂停请求无法重放。第 29 项迁移之前的旧暂停保留真实暂停时间并计算待办，不自动填写人工复核时间或初步决定。恢复操作员须在门禁关闭时，用可信的独立运营记录核对快照之后发生的暂停、复核、解除及账号注销，再考虑开闸。注销台账只证明账号注销和已确认的完成时间，不能重建快照之后的互动暂停决定。


### 账号封禁申诉的独立复核与实际解除（第 35 项迁移）

管理员从真实封禁操作编号登记申诉。首封邮件的 Message-ID 和单个回信地址按原线程规则绑定。原处置管理员不得认领、解除或决定结案。独立负责人完成人工首复、受控账号归属核验和材料清理后，在详情页核对原操作、原线程及当前授权版本，选择必要的原因代码并单独确认“解除本案原账号封禁”。仅发件地址一致不能作为账号归属的充分证明。邮箱原文和额外核验材料留在受控邮箱，后台只保留必要复核代码、审核人、原处置引用、时间和操作回执。API 在处理请求时临时核对原线程编号和已验证的 Auth 身份，不在新增业务表、事件或历史列表记录完整地址、消息正文和邮件编号。

该操作只清除这项确定的原封禁。帖子隐藏、内容删除、互动暂停、隐私授权和其他独立处置各自生效。已有审核决议与邮件送达分开记录。相同请求编号和操作内容的重试返回当前真实状态，版本、原操作或账号封禁代际已变化的请求不能再次解除。错绑、删除中、未验证、原处置无法核实、材料尚未清理、存在分歧或在途发送时停止操作。过往资料缺少精确绑定的封禁须由获授权维护者另行核对，不能根据最晚一条日志或相同时间推断关联。活动封禁的原处置记录保留至解除或被取代，此后按已有审核与申诉记录保留规则处理。

后台新增的账号封禁申诉结案通知统一由服务端生成固定主题和正文，始终标明原处置及时间。维持和建议调整不会解除封禁。仅有已提交的真实解除记录且当前仍匹配该次解除时，才可为“本案原账号封禁已解除”发起新发送。发信失败时保留实际解除结果及原有邮件尝试。后续重新封禁、账号状态变化或恢复后不再新发旧成功通知。对已经预约的真实历史发送结果，可由有权的独立管理员依据服务商记录完成原尝试对账，不改变更新的账号状态。升级前已预约的建议类结论仅能以原正文、原结果重试或按旧回执核对，不能转成实际解除。首次回复及站外受控邮箱的人工正文仍须由运营人员核对。后台不会把人工填写的普通结案结果当作已解除成功。

后台邮件不可用、账号后来重新封禁或注销时，先核实是否已有发送尝试。结果未明的预约须先在服务商核实。已接受的按原回执对账，明确未接受的按原流程释放预约。未确认前不能补发或改登记历史结案。首次回复、材料清理、分歧处理及交接仍按原规则执行。无人可独立复核时保持未结案并持续跟进。

仅当受控邮箱原线程中**确已发出**符合要求的通知，未参与原处置的现任负责人才能使用「登记历史告知并结案」。逐一核对原处置编号、解除回执及时间、受理时绑定的回信地址、首封来信与已发通知的不同 Message-ID，以及实际发送时间（北京时间，有毫秒时按实际记录填写）。不把原解除时间向下取整。若两者处于同一秒且邮箱只记录到秒，请先查受控发送日志中的更细时间。仍不能核实先后时继续跟进，不能猜填或把原邮件时间向后挪动。确认没有在途请求后，可在原线程补充一封只说明历史事实的告知，凭该新邮件本身的真实发送记录办理。在受控邮箱核对邮件确属原线程、已发送且无已知退信，文字只说明本案原封禁何时解除，其他处置仍单独生效。没有发信记录、证据缺失或内容无法核实时保持跟进，不能仅凭建议或勾选结案。通知已人工发出时请勿再使用自动结案发信。

「历史告知」记录操作人的人工核验，区别于服务商接收回执，也不证明送达。首封来信和回信地址按原受理摘要核对，账号注销后无需找回身份。新增记录只在原解除回执附加已发通知编号摘要与发送时间，并由案件事件记录负责人、登记时间和历史结果。后台不发送新邮件，也不查询或改写当前账号来执行这次结案。仍须按原流程清理结案邮件、核对保留依据，摘要随原案件到期并获准清理时一并删除。

数据恢复保留封禁和真实审核历史，复制恢复的 `account_ban_bindings` 会清除活动正向操作关联并旋转随机 revision。恢复负责人在门禁关闭时核对独立可信的最新封禁、解除及注销记录后，再考虑开放相应服务。历史快照不能证明之后没有再次封禁，不能直接复用旧版审核结果或批量回填依据。

### 申诉与个人信息删除请求

两名管理员使用各自的平台账号和同一管理员权限。打开「申诉与个人信息请求」，从受控邮箱登记首封来信的 Message-ID 和实际收到时间。请先核对原邮件的回信地址。浏览器提交 Message-ID 摘要和该封来信与回信地址的联合摘要，邮箱域名统一小写，本地部分和加号标签保留。登记人须核实原信及回复对象，系统无法鉴别伪造的来信。申诉还要从「操作记录」选择原处置。原记录仍须可核对到一名管理员，曾参与该处置的管理员可登记或提交分歧，由另一名管理员认领复核。普通举报继续使用原操作。

同一版本的案件只能由一个人认领。交接沿用原首复时间。首封来信当天为第 0 天，北京时间第 7 个中国大陆工作日结束前完成首复。默认周一至周五，维护者可在私有 `support_calendar` 按日期配置法定假日和补班。显示的截止时间是下一日零点，登记时固定。上线前和年度更新时应核对国务院公布的适用工作日历。

维护者可在审核云函数设置仅限 `19991107.xyz` 发信权限的 `PLATFORM_SUPPORT_RESEND_KEY`。发送密钥只由云函数读取。登记案件后，负责人从原邮件复制回信地址、首封来信的 Message-ID 和主题，再在面板填写回复。服务端以 `contact@19991107.xyz` 发信，每次在发信前核对 Message-ID 和登记时绑定的回信地址，地址不符会拒绝发件且不会占用发送记录。迁移前没有地址摘要的案件只能在原线程人工回信，须先核对未决的发送记录。新后台、审核函数和迁移需一并升级。Resend 接收邮件后记录回复或结案；实际投递情况在 Resend 控制台核对。后台数据库只保存摘要、发送记录和服务商邮件 ID。

如果发送结果不明，后台会暂时锁住交接和结案。刷新后，结案重试显示并锁定上次预留的处理结果；结果缺失或与案件类型不符时暂停重试，先核对服务商记录。首复和结案重试都需要重新填写相同的收件地址、首封来信 Message-ID、主题和正文。Resend 保证幂等的时限是 24 小时，后台在首次尝试 23 小时后停止重试。操作人应到 Resend 日志确认原请求是否已接收。确认已接收时填邮件 ID，确认未接收时解除本次锁定；只在能判定结果后处理，且需等两分钟让在途请求结束。受控邮箱里的邮件和 Resend 的发件记录各有自己的保留规则。

1. 审核云函数未设置发件密钥时，负责人先在后台认领首复，再使用受控邮箱沿原线程发送。发送后登记真实发送时间。发送结果不明时先查已发件，确认未发送才释放首复。首复保留期间无法交接，避免两人各回一次。若负责人失去管理员权限，有资格复核的另一名管理员可接手。已有首复认领时，接手前须在邮箱核对实际发送情况。
2. 申请人身份或材料的核验在已批准的邮箱流程中处理。正文、联系地址和核验材料留在邮箱，公开举报和案件审计仅保留各自所需的操作信息。核验后删除材料及其可控副本，再在案件页登记清理。
3. 对申诉有分歧时记录分歧，保留原处置并等待补证。收到补证后由原复核人继续。案件结果仅记录处理决定，处置执行仍需走已授权的流程。
4. 在原线程发送结案通知后登记结案。结案满 30 天，维护者在邮箱清理双方受控的收发件和可控副本，再在后台确认。页面显示清理日期并拒绝提前确认。Cloudflare 路由后的邮箱清理是人工流程，需要用实际目标邮箱完成上线验收。

第 28 项迁移增加未结案周期人工复核和结案保留审核。未结案或有分歧的案件继续保留。负责人（申诉须独立复核者）每次记录最少进展代码及下一次复核日期，最迟 30 个自然日内再次复核，页面列出待跟进案件。邮件发送结果不明时仍可登记人工复核进展，保留原邮件尝试和核对流程。

后台结案记录到期点为 `closed_at` 按北京时间加 6 个日历月的确切本地时间。邮件和材料清理确认、未决争议、关联活动暂停、法律保留和专业审批是独立清理条件。未完成项和保留依据未知显示待跟进，不能静默视为已经清理。专业审阅完成后可由数据库 owner 在 `platform_private.support_retention_approval` 登记真实批准引用及时间。活动批准代际随批准变化或撤回而轮换，私有 `support_retention_approval_history` 保存历史批准。管理员只可在当前批准有效时明确确认该案件无额外保留理由，且须完成邮件、材料及发送状态核对，无关联活动暂停。继续保留的案件选择必要理由代码和下一次最迟 30 天的复核日期。已有 `platform_purge_expired_records` 每批限定数量清理到期、当前批准代际已明确确认无额外保留理由并满足上述条件的结案及关联事件、发送记录。恢复强制关闭全局批准并撤销快照的正向清理确认，保留真实时间、审阅历史和已知保留状态。重新启用批准后仍须逐案重新确认。当前没有正式的专业批准记录。

本地通过 Mailpit 验证原始线程、附件清理和 30 天确认。CI 用合成邮件和两个测试管理员运行 `tests/support-mail-integration.ts`。

`tests/moderation-integration.ts` 在隔离本机栈验证举报、权限、并发隐藏、恢复、删除和日志。对本机函数设置阈值和发布参数后，加 `--edge-http` 可经网关执行。 `tests/account-integration.ts` 覆盖实际注销以及同一邮箱重新注册被拒绝。生产社区开关继续遵循 #561 的上线条件。

### 审核媒体的定时清理

内容删除或结案时会尝试清理释放的旧配图和旧头像。为了让超出单批上限或暂时失败的任务继续执行，在独立测试项目配置每分钟运行的 Supabase Cron。清理函数复用现有队列，当前使用或仍被其他待审举报引用的媒体继续保留。

1. 为函数环境设置 `PLATFORM_CLEANUP_JOB_KEY`，使用 `openssl rand -hex 32` 生成独立凭证。把同一值保存到项目 Vault 的 `platform_cleanup_job_key`，项目 API URL 保存到 `platform_cleanup_project_url`。
2. 应用迁移并部署 `platform-cleanup` 后，在测试数据库运行 [schedule-cleanup.sql](supabase/schedule-cleanup.sql)。重复运行会更新同名任务。回滚时先在该数据库运行 `select cron.unschedule('platform-media-cleanup');`。
3. 在 Edge 日志或 `net._http_response` 验证调用成功，再核对待回收对象。Cron 任务执行记录用于确认请求已发出。函数一次处理两条队列各一批，后续调用继续处理剩余对象或重试暂时失败的删除。

本机用本页的阈值、发布参数和测试清理凭证运行真实 Edge Runtime。CI 通过 `tests/cleanup-integration.ts` 验证删除评论、跨批回收、继续保留被引用的对象以及失败后重试。上线仍受 #561 和 #606 的条件约束。

## 操作记录与到期清理（#606）

登录、发帖、删帖、处理举报的操作记录保留 6 个月，到期自动删除。

**记录了什么。** 私有表 `platform_private.operation_log`，每行只有：事件编号、账号编号、动作、对象类型（帖子或评论）、对象编号、发生时间。动作限于：发帖 `post_create`、编辑帖子 `post_edit`、作者删帖 `post_delete`、发评论 `comment_create`、删评论 `comment_delete`、提交举报 `report_submit`。

**不记什么。** 帖子和评论内容、标题、邮箱、IP、昵称、验证码和会话令牌都不进这张表，表结构里也没有可存放它们的字段。失败、被拒绝（敏感词、限流、重复提交、无权限）和重试的请求不产生记录。已经是占位的评论再次删除不重复记录。

**怎么写入。** 记录由 `platform_community_commit`、`platform_community_delete`、`platform_community_comment_create`、`platform_community_comment_delete`、`platform_community_report` 在同一个事务里调用 `platform_private.record_operation` 写入，没有用触发器。记录写失败时，原操作一并回滚。带投票的帖子经 `platform_community_commit_poll` 调用 `platform_community_commit`，同样只记一次发帖。

**谁能读。** 表启用了行级安全，`public`、`anon`、`authenticated` 没有任何权限，只有服务角色（云函数）可读写。目前没有对外的读取接口。账号编号外键指向 `auth.users` 并设为 `on delete set null`，账号注销后这些记录保留，但与账号脱钩。

**管理员动作。** 管理员处理举报（隐藏、恢复、删除、封号）和自动隐藏已经写在 `platform_moderation_log`，不在操作记录里重复。

**登录记录。** `platform_private.login_log` 只存随机账号 UUID 和成功登录建立新 Auth 会话的时间。Auth 新建会话时在同一事务写入，刷新既有会话和登录失败均不产生新记录。普通客户端没有读取权限，账号注销后 UUID 置空，历史会话不补录。供应商认证日志另按其设置和套餐处理，见下文。

**保留和清理。** 操作及举报记录的期限在 `platform_private.record_retention()` 定义，当前为 6 个月。`platform_purge_expired_records(batch)` 每次最多从每张表删除 `batch` 行（默认 500，范围 1–5000），返回删除的总行数。清理范围包括：

- `platform_private.login_log`：从 `signed_in_at` 起按 UTC 日历月计算，满 6 个月后纳入分批清理。
- `platform_private.operation_log`：`created_at` 早于 6 个月。
- `platform_moderation_log`：`created_at` 早于 6 个月。仍被案件或活动暂停引用的原处置保留。
- `platform_reports`：已结案（`resolved_at` 非空）且结案时间早于 6 个月。未结案的举报不删。
- `platform_private.support_cases`：结案 6 个北京时间日历月届满，具有当前批准代际逐案清理确认，且必要清理和保留条件均满足时，分批移除案件及关联事件、发送记录。
- `platform_private.interaction_hold_review_events`：自已结束暂停的最近一次真实审核操作起满 6 个北京时间日历月，且无仍保留的相关申诉案件时分批清理。
- `platform_private.banned_email_fingerprints`：自注销完成的时间起满一个 UTC 日历年。到期摘要在清理前已不再限制注册。旧台账记录缺少完整确认时按恢复手册核对。

现有的每分钟 `platform-cleanup` 任务在回收图片和头像之外调用这个函数，所以积压会分成多次短事务逐步清掉，无需另建定时任务，也不需要重新运行 [schedule-cleanup.sql](supabase/schedule-cleanup.sql)。只需部署新迁移和更新后的 `platform-cleanup`。

**对现有功能的影响。** 已结案的举报只被 `platform_community_report` 的“已经举报过”判断读取（同一账号对同一帖子版本或同一条评论），其余路径（自动隐藏计数、待审队列、详情、版本计数）都只看 `resolved_at is null` 的举报。因此到期后，同一账号可以再次举报同一帖子版本或评论。`platform_moderation_log` 只被管理页的最近 50 条历史读取。

### 查看 Auth 自带的登录记录保留期

本次没有改动 Supabase Auth 自己的记录（`auth.audit_log_entries`、`auth.sessions`、`auth.refresh_tokens`）。在测试项目的 SQL Editor 里按以下步骤确认：

```sql
select count(*), min(created_at), max(created_at) from auth.audit_log_entries;
select count(*), min(created_at) from auth.sessions;
select jobname, schedule from cron.job; -- 是否已有清理任务
select has_table_privilege('postgres', 'auth.audit_log_entries', 'delete'); -- 能否用 pg_cron 清理
```

`min(created_at)` 比当前时间早很多，说明表没有自动清理。`audit_log_entries` 的 payload 含登录邮箱和 IP。供应商数据库审计和平台日志的写入、导出与保留期应另行核实，并按合规审阅结论处理。正式 Free 项目控制台日志当前按供应商政策保留 24 小时。应用的最少字段登录记录和现有六个月清理由上述迁移处理，新旧备份恢复应按恢复手册核对。
