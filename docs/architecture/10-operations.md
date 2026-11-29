# 10 · 运行与发布

更新日期：2026-09-10

## 1. 运行拓扑

完整产品的进程结构由 `scripts/runtime-topology.cjs` 唯一定义，
`ecosystem.config.js` 只负责物化，gated PM2 wrapper 与 worker ownership
检查消费同一份定义：

| 进程 | 作用 |
| --- | --- |
| `main-web` | 产品 HTTP/BFF、Main PostgreSQL authority |
| `admin-web` | 运营 UI |
| `chat` | 本地 AgentRun + 内嵌 Pi/igrep + SSE |
| `gen-image` / `gen-video` | 图片/视频 provider worker；mock video 时不注册 video worker |
| `gen-finalizer` | Generation terminal relay/finalize，以及 Main 语音过期租约恢复 |
| `main-event-consumer` | Main durable events |
| `admin-command-worker` | Admin command execution |
| `fish-audio` | 默认语音与参考音频克隆，本机运行 IndexTTS 2.5 |
| `pocket-tts` | Pocket 目录与角色声音进程 |

PM2 是生命周期管理器；一方服务和 Web 启动器使用 Bun，Main/Admin 的 Next 开发子进程使用 Node，以支持冷启动时的 Turbopack 外部包解析。Docker Compose 只提供本地 PostgreSQL/Redis。

官方 wrapper 以同一个 `PM2_HOME/idream-transition.lock` 串行执行 drain、重启、ownership 检查和 queue resume；同一 PM2 daemon 的不同工作树也共享此锁。已有锁时在任何 PM2 或队列操作前拒绝，正常返回或抛错都会释放。进程被强行终止后可能留下锁：先读取其中的 PID、创建时间和仓库位置，核对该进程及切换子进程均已结束，再移除该锁并重新走官方 wrapper。不能删除仍有进程持有的锁，也不能绕过队列排空或 ownership 拒绝。

Main/Admin 开发启动器必须等到其 Next 子进程结束，再显式以该退出码退出。仅设置 `process.exitCode` 会被 PM2 宿主的 IPC 保活，导致端口已经消失但 PM2 仍显示 online，不能触发故障恢复。`scripts/development-process-exit.test.cjs` 用真实 Node/Bun 子进程和仍被引用的 IPC 验证此边界。浏览器拒绝连接时核对实际 HTTP readiness 与子进程；恢复仍使用仓库 wrapper，不以 PM2 online 单独判定成功。

```bash
bun run pm2:start
bun run pm2:status
bun run pm2:restart

bun run build
bun run pm2:start:production
```

生产启动/重启只用仓库 wrapper；直接操作 PM2 会绕过 source revision、queue fence 和 readiness。
development 的 source watch 明确是 `non-certifying-source-watch`；只有绑定单一
source revision 的 production immutable topology 才能签发运行态证明。

### 语音过期租约恢复

`gen-finalizer` 每分钟至多检查一个过期 `running` VoiceClipRequest，使用游标跳过不可恢复的历史数据；TTS 恢复独立运行，同一进程只允许一个在途恢复，停机时等待它结束。沿用已有请求、合成参数、报价同意和 provider 幂等键，成功交付与 usage/扣费仍在 Main 的同一事务内提交。自动恢复最多将 `attemptNo` 推进到 3，之后由运营处理；`failed`、`skipped`、历史 `provider_outcome_unknown` 和已有在途运营回收命令不自动执行。

`voice_request_requires_recovery` 对账项显式报告过期租约及 unknown（包括编码在 `errorCode` 中的历史行）。未知 provider 结果禁止直接回收；不能通过清空错误、换幂等键或另起请求绕过隔离。`voice_succeeded_delivery_mismatch`、`voice_usage_authority_mismatch`、`voice_usage_debit_mismatch` 检查交付归属与扣费证据，允许正常媒体删除及历史交付重放。

账号擦除会保留在途 Main 语音写入和视频合成的所有者证据，包括过期或已被接班的旧调用；产品终态与租约过期都不代表它已停止 I/O。删除失败的文件保持可枚举，历史 TTS provider 未确认擦除也不会硬删账号。进程崩溃后残留的执行者不能仅按时间自动清空：先通过官方 wrapper 停止相关进程，核对未决 provider/Blob 请求与已登记文件，再按受控运维流程收敛证据并重跑擦除。发布新增字段前先执行对应 Prisma migration；官方声音归属修复 SQL 在 migration 后执行，开发测试证据不代替生产迁移和进程切换。

## 2. 数据权威与运行目录

| 数据 | 位置 | 说明 |
| --- | --- | --- |
| 产品/Chat Turn/计费/Generation metadata | Main PostgreSQL | 唯一产品数据库 |
| 媒体字节 | Blob/R2/S3 | DB 保存引用、校验和与交付事实 |
| Chat AgentRun | `CHAT_FS_ROOT/runs` | 未决恢复与 7 天失败诊断，不是产品消息 |
| companion memory | Pi/igrep canonical root | 从已提交 Turn 派生 |
| private run memory | Pi/igrep private root | 隔离、短期、不可进入 canonical memory |
| Chat token stream | Redis | 暂态 SSE transport |

`packages/chat` 不配置 PostgreSQL URL、role、Prisma 或 BullMQ prefix。Main/Gen 仍共享经过校验的 Redis/BullMQ authority。

## 3. 环境变量边界

### Main

- `DATABASE_URL`
- `BETTER_AUTH_URL` / `BETTER_AUTH_SECRET`
- `CHAT_SERVICE_URL` / `CHAT_BFF_SIGNING_SECRET`
- `INTERNAL_TOKEN`
- `REDIS_URL` / `BULLMQ_PREFIX`
- `VOICE_PROVIDER=fish-audio` / `FISH_AUDIO_MODEL=indextts-2.5-mlx-8bit` 通过现有 registry、幂等和删除接口提供 IndexTTS 2.5 默认语音
- `VOICE_IDENTITY_PROVIDER=fish-audio`：可选的参考音频克隆入口；未设置时新角色声音候选跟随默认 provider；已激活 profile 始终以自身持久化 provider 为权威
- `FISH_AUDIO_*` / `POCKET_TTS_*`：两个独立 runtime 的 endpoint、token、model、language 与 voice registry
- Main moderation、billing、Blob、Generation 和 Sentry 配置

外链图片导入的 S3/R2 存储默认关闭条件写入；仅在目标 bucket 和客户端已完成供应商实测及配置约束后设置 `BLOB_FENCED_IMPORT_SEMANTICS=verified-unversioned-v1`。该声明要求 bucket 从未启用版本管理（暂停版本管理同样不允许）、通过 IAM/运维策略阻止运行期间启用或切换版本管理，并确保 endpoint 对 `If-Match` PUT 与并发 DELETE 提供 AWS S3 的原子排序语义。S3 运行时检查 bucket versioning，并使用随机内容验证已删除对象的旧 ETag 和现有对象的错误 ETag 均被拒绝；清理也会验证对象不存在。无权限读取 versioning、返回异常或条件未实现时，导入和其围栏清理失败关闭并保留恢复记录。顺序探测不能证明 endpoint 的并发行为或配置不会变化，管理员必须对实际 endpoint 验证并持续监控这些条件。普通 Blob 写入不受该设置影响。

Cloudflare R2 不实现 `GetBucketVersioning`。只有显式配置 `BLOB_PROVIDER=r2`、标准 HTTPS endpoint `<32 位十六进制账户 ID>.r2.cloudflarestorage.com` 及上述运维声明时，才按该声明使用无版本契约，仍会探测条件写入；其他 endpoint 和配置不享有此例外。此分支依赖供应商当前契约和运营验证，不能证明目标 bucket 的历史版本已被清除，也不代表已完成真实 R2 验收。若供应商版本策略或实际配置改变，应停用导入及围栏清理，重新评估和验收，不得将不支持 versioning 查询泛化为无版本证明。

围栏准备对象及其 key 均为随机值，不含用户图片或稳定用户标识；若准备请求的结果不明，不能假定远端不会晚到创建标记。不得复用该 key 或在不明准备状态下发送图片 PUT。后台在 24 小时后回收可验证的过期 staging；独立的匿名清理记录在账号删除后继续保留，并在每次成功清理后隔 24 小时再次检查，以回收迟到的随机标记。失败会重试并发出不含 key 的聚合告警。此记录和周期性存储请求会持续产生开销；只有后台持续运行、存储可用且迟到写入最终结束时，才能期待后续巡检将标记删除，不能据此证明账号删除瞬间或未来任意时刻存储均为空。

发布时先排空旧版写者并保留未决删除证据，再由用户或 CI 应用 `20261028010000_import_marker_reaper` migration，随后一起部署新写者和 event-consumer。清理记录及导入素材的删除凭据绑定原存储 authority；切换 provider、endpoint、bucket 或 region 后不会猜测旧对象的位置，而会保留记录并告警，恢复原配置或经核验证据处置后才能继续。历史无条件 PUT 不会因升级自动变安全，账号擦除会对这些未决 staging 保守等待；必须结合原存储的清单、写入终态和历史配置核实，不得仅凭对象当前不存在或等待固定时间认定安全。已被旧版本删除且没有留下 key 的记录需要从供应商侧清单和日志调查。备份、WAL 和历史版本的擦除仍需按各自策略处理。

当前产品工作不将法律保全作为重点，也不主动扩展相关功能或流程。现有实现中，清理会检查账号、素材和生成任务的 legal hold，并在 hold 释放后重试。当前 hold 创建与外部对象删除没有共享的串行化协议：正在创建 hold 时必须先停用并排空相关清理与账号擦除工作，确认保全记录生效后再恢复；不能把一次检查视为对并发创建的保障。

下列只读查询可盘点仍需处置的历史 staging 和被其阻塞的账号擦除；结果不输出账号 ID、URL 或对象 key：

```sql
SELECT u.status AS account_status, COALESCE(d.status, 'none') AS deletion_status,
       COUNT(*) AS stage_count, COUNT(DISTINCT m."ownerId") AS account_count,
       MIN(m."createdAt") AS oldest_at
FROM media_assets m
JOIN users u ON u.id = m."ownerId"
LEFT JOIN account_deletions d ON d."userId" = m."ownerId"
WHERE starts_with(m.id, 'media_url_stage_') AND m."storageKey" IS NOT NULL
  AND (m.metadata->>'importWriteProtocol') IS DISTINCT FROM 'fenced-v1'
GROUP BY u.status, COALESCE(d.status, 'none');

SELECT status, COUNT(*) AS deletion_count
FROM account_deletions
WHERE "lastError"->>'code' = 'account_deletion_legacy_import_pending'
GROUP BY status;
```

通过 `FISH_AUDIO_MODEL_PATH=/path/to/model bun run voice:indextts:install` 预装锁定依赖及模型、W2V-BERT、CAMPPlus。网关启动时离线校验并加载这些文件。参考 WAV 提供声纹条件，转录随声音登记留存。表演预设控制情绪混合，语速使用保音高变速。

切换前先确认没有未完成语音任务，再更新配置，通过 `bun run pm2:restart` 受控重启，并在 Admin「生成配置 → 默认声音」（`/admin/ops/profiles?tab=voice`）保存匹配当前 provider 的系统默认声音。`FISH_AUDIO_LANGUAGE=auto` 时 IndexTTS 报告其五种语言，固定语言时只报告该语言。Pocket 常驻服务目录和既有角色声音。新 Clip、Call 和旁白记录实际模型。Ming 3.0 0.5B 已退出语音网关，已交付 Clip 从 Main 持久资产重播。Fish S2 Pro 的网关重试只接受精确匹配的缓存。

### Chat

- `CHAT_PORT` / `CHAT_FS_ROOT` / `CHAT_REDIS_URL`
- `MAIN_WEB_URL` / `INTERNAL_TOKEN`
- `CHAT_BFF_SIGNING_SECRET`
- `PI_IGREP_COMMAND`：固定版本的 provider-neutral CLI
- `PI_IGREP_CANONICAL_ROOT` / `PI_IGREP_PRIVATE_ROOT`
- `CHAT_MODEL_PROVIDER` / `CHAT_MODEL_BASE_URL` / `CHAT_MODEL_NAME` / `CHAT_MODEL_API_KEY`：Turn 与 full readiness 共用唯一模型配置
- `PI_MAX_*` / `PI_AGENT_DEADLINE_MS`：并发、step 与 attempt deadline

Chat 没有独立 moderation provider。输入/输出产品策略属于 Main。

### Gen

- `GEN_REDIS_URL` / `BULLMQ_PREFIX`
- `GEN_IMAGE_PROVIDER` / `GEN_VIDEO_PROVIDER`：取值为 `mock` 或 `backend`。legacy `pipeline` adapter 已于 2026-09-12 删除。
- ComfyUI 端点：`COMFYUI_IMAGE_API_URL`（默认 8189）/ `COMFYUI_VIDEO_API_URL`（默认 8188）/ `COMFYUI_H3_API_URL`（默认 8190）。H3 自 2026-11-29 起为显式路线且发布停用：`comfyui:start` 与 Gen preflight 只在 `COMFYUI_ENABLE_H3=1` 时启动 / 要求 8190 runner。
  `COMFYUI_API_URL` 是 image 与 video 的共享回退，**H3 不继承它**（H3 是独立 listener）。
  回退链只在 `packages/shared/src/contracts/env.ts` 的 `comfyUiEndpoint` 定义一处；gen 运行时、launch gate 与恢复演练环境都调用它，
  由 `comfyui-endpoint-authority.test.ts` 守住"字面量只有一处"。把某个模态显式设为空字符串表示"该模态没有端点"，不会回退。
- provider/model/workflow exact pins
- Blob 与 Main terminal ingest credentials

ComfyUI runner 启动器按 `COMFYUI_TRANSIENT_RETENTION_HOURS` 定期清理自己的工作副本（生产默认 24，开发默认关闭，0 为关闭，否则不得小于 6）。范围只有 input/output 顶层、名称匹配 Gen 上传规则或已提交工作流 `filename_prefix` 的文件；子目录、退役工作流文件和手工基准不受影响。启动 runner 时须设置 `APP_ENV=production` 或显式设置该变量，否则擦除承诺的上限不成立。

同一 host 的图片、视频和媒体基准必须使用相同的 `GEN_ACCELERATOR_LOCK_PATH`。
持有租约期间，macOS 上由 `caffeinate -i` 阻止空闲睡眠；它挡不住合盖，运行机须另行配置。
Gen 通过 Bun FFI 持有永久 inode 的 OS `flock`，覆盖完整 submit/poll；关闭 FD 或进程崩溃由内核释放。
文件内 PID/token 仅供诊断，不能据此删除或替换仍有 worker/基准使用的 inode。
此锁与旧 existence/PID/mtime 协议不能混跑，旧 stale-owner 回收会 unlink 新 worker 正持有的 inode。
升级时先运行 `bun run pm2:stop`，经 wrapper
排空并停止全部 `gen-image`、`gen-video`，再以相应 `pm2:start` 或 `pm2:start:production`
wrapper 启动新 source；不能单 worker rolling/reload。旧文件可原位保留，无需手动 unlink。
它与上面的 `PM2_HOME/idream-transition.lock` 是两个不同协议，不能套用 transition lock 的删除恢复步骤。
native 加载失败时拒绝进入 provider，无不安全回退。Darwin 使用 libSystem；Linux 当前实现绑定 glibc 的
`libc.so.6` / `__errno_location` ABI。macOS 已通过 native 多进程与崩溃恢复回归，实际 Linux 部署目标仍需运行同一回归后资格确认。

每个服务加载自己的 env 文件。`check:launch` 通过显式 `--launch-env-file`、`--admin-env-file`、`--chat-env-file`、`--gen-env-file` 合成只读检查视图，禁止靠 ambient fallback 混淆 authority。

## 4. Readiness

- liveness 只说明进程活着；发布必须使用 full readiness。
- Chat admission readiness 只检查可写 `CHAT_FS_ROOT`、Redis 与签名配置；full certification 另行检查Pi/igrep 精确包版本、公共 API、provider/model、工具桥、原文召回与 profile pin。
- Gen readiness 检查 worker ownership、provider/workflow/model bytes 和 terminal ingress。
- Main readiness 检查 migration、Turn ledger、Character/Soul pins、Generation/settlement 和跨服务 secrets。
- Voice live probe 验证配置的系统和独立身份 provider。Fish 路径验证可播放输出及 clone → synthesize → delete。Pocket 路径验证可播放输出、英语目录及 preset alias → synthesize → delete。生产 PM2 检查对应进程和 `/health`。

```bash
bun run check:launch -- \
  --launch-env-file .tmp/production-main.env \
  --admin-env-file .tmp/production-admin.env \
  --chat-env-file .tmp/production-chat.env \
  --gen-env-file .tmp/production-gen.env \
  --report .tmp/check-launch.json
```

所有运行报告必须绑定同一 `IDREAM_SOURCE_REVISION`。历史报告不能改名后用于新 revision。

四个进程的 Sentry canary 分别刷新，不能用 Main 的报告代替其他服务：

```bash
bun run launch:probe:sentry:main -- --report .tmp/launch-sentry-main-probe.json
bun run launch:probe:sentry:admin -- --report .tmp/launch-sentry-admin-probe.json
bun run launch:probe:sentry:chat -- --report .tmp/launch-sentry-chat-probe.json
bun run launch:probe:sentry:gen -- --report .tmp/launch-sentry-gen-probe.json
```

## 5. 数据库迁移与 Chat cutover

数据库模式只由 Main Prisma migration 管理。迁移和旧数据导入由用户/CI执行。

| 动作 | 入口 |
| --- | --- |
| Main migration | `bun run --filter @idream/main db:migrate:deploy` |
| Chat Turn authority migration | `20260827120000_main_chat_turn_authority` |
| 旧 Chat 产品事实导入 | `db/sql/2026-08-27-chat-turns-to-main.sql` |

Cutover 顺序：

1. 停止新 Turn admission，drain Chat/Gen，确认无 active/unknown attempt。
2. 备份 Main、旧 Chat schema、Blob、AgentRun 与 DSH workspace。
3. 用户/CI部署 Main migration并执行导入脚本。
4. 对账 session、Turn、selected reply、attachment、Scene 与计费引用。
5. 以 Main history + 本地 AgentRun 启动，旧 Chat schema 只读观察。
6. 观察期后另行评审旧 schema/roles 的不可逆删除。

导入脚本不删除旧数据；仓库 agent 不直接连接生产库改表。

## 6. 发布顺序

1. 固定 source revision，构建 immutable artifact。
2. pause Generation admission/queues；等待 active attempt terminal 或明确对账。
3. 停止 Main/Admin/Chat/event/admin workers，再停止 Gen；finalizer 最后；PM2 wrapper 在 drain 与 ownership fence 后停止 Fish 和 Pocket 两个语音 runtime。
4. 执行 migration/cutover（如有）。
5. 启动进程，等待期望实例数和 full readiness。
6. 运行 Main/Chat/Gen probes 与最小真实生成。
7. 明确 resume queues；任何步骤失败时保持 paused。

PM2 `online`、HTTP 200 或 mock 成功都不能单独作为发布通过证据。

## 7. 备份与恢复

同一静默边界的 recovery checkpoint 至少包含：

- Main PostgreSQL custom dump + migration/schema/logical manifests；
- `CHAT_FS_ROOT` AgentRun archive + file checksum manifest；
- DSH canonical/private workspace archive + manifest；此处 DSH 是既有备份格式字段，新 Pi runtime 保持该格式与 canonical intake 不变；
- local Blob archive，或独立 versioned recovery bucket 的 object inventory；
- quiescence receipt、source revision、时间和总 manifest SHA-256。

恢复必须进入 disposable DB/AgentRun/DSH/Blob 目标，比较 checksum、schema、计数、稳定 durable backlog 和引用完整性。数据库 restore 成功不等于聊天执行证据或媒体可恢复。

`bun run recovery:rehearse` 的 schema 2 已移除旧 Chat PG/inbox/file-mutation
假设，并把 Main PostgreSQL、AgentRun、DSH canonical/private、Blob 与 queue
receipt 固定进同一 checkpoint digest。schema-1 的历史 bundle 只保留历史证据。
producer/executor/launch gate 按目标数据库、当前 migration 名称与 checksum、
AgentRun/DSH 路径、Blob 与 Redis/queue prefix authority、恢复格式、manifest SHA
及有效期核验，不以应用 source revision 相等作为 bundle 复用条件。

单纯应用源码变化不要求重复相同的恢复演练；上述 authority、迁移或恢复格式
变化，或证据超过有效期时，须重新生成、隔离恢复全部 authority 并核准。
损坏或核准 digest 不匹配的 bundle 不得沿用，应修复证据并重新核准，必要时重做演练。
launch gate 要求 `RECOVERY_REHEARSAL_BUNDLE` 和 bundle
外记录的 `RECOVERY_REHEARSAL_APPROVED_SHA256`；有效期取
`RECOVERY_REHEARSAL_MAX_AGE_MINUTES`，默认 1440 分钟。实际判定见
[producer](../../packages/main/src/server/readiness/recovery-rehearsal-producer.ts)、
[executor](../../packages/main/src/server/readiness/recovery-rehearsal-executor.ts)、
[bundle verifier](../../packages/main/src/server/readiness/recovery-rehearsal-authority.ts)
与 [launch gate](../../packages/main/src/server/launch-readiness.ts)。本节不表示当前已执行新的恢复演练或取得生产资格。

## 8. 验证门

本地变更最少运行：

```bash
bun run test
bun run typecheck
bun run build
bun run lint
```

发布还需：

- fresh/upgrade migration rehearsal；
- Main/Chat/Gen 真实进程 readiness；
- authenticated Playwright 用户与运营旅程；
- 最低充分的真实图片/视频/语音 provider 请求；
- request/attempt/artifact/delivery/settlement、耗时、费用和持久化证据；
- production recovery 与观察窗。

任何失败、跳过或因无生产权限未执行的步骤都必须在结论中明确列出。

## 9. 日志与告警

- 结构化日志关联 request/turn/attempt/toolCall/generation/delivery/settlement identity。
- 不记录 secret、完整敏感正文或签名 payload。
- 告警覆盖：Main terminal CAS 冲突、ACK 延迟、active AgentRun 泄漏、SSE 重连异常、生成队列积压、provider 失败率、重复/缺失 settlement、Blob delivery drift。
- Sentry release 必须与 source revision 一致；四服务分别上报并以 canary probe 验证。
