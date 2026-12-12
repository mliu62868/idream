# Companion quality eval

这套评测用来复现角色扮演回复的质量，走的是**生产提示路径**。`eval/nsfw` 直接拼系统提示，这里不这样做，而是先把每个用例构造成 schema 合法的 Main 快照（`ChatExecutionSnapshot` 加 `ChatAuthoritySnapshot`），再交给生产代码处理：

1. `prepareCompanionTurn`，也就是 `buildContext` 再接 `compilePreparedTurn`。这一步包含 state block、偏好、reply cue、工具暴露和预算裁剪。
2. 真实的 `CompanionEngine`。装配方式与 `src/agent-runtime/runtime.ts` 一致，包括 Pi 循环、igrep 检索工具、媒体 extraction/body 两段和终态校验。
3. 假的 Main port：
   - 工具效果返回真实形状的 Main 回执。paid 模式返回 `accepted`；chat 模式返回 `awaiting_confirmation` 报价；resend 按 `recentMedia` 返回 `completed`，找不到 id 时返回 `failed`；edit 返回草稿。
   - commit 只截获终态候选，不写入任何地方。

默认在 `private` 记忆模式下执行，对应快照里的 `memoryEnabled=false`。用例里写 `"memoryEnabled": true` 时改走 normal 模式，此时 canonical 根目录是临时的空目录。所有 workspace 和 fence 根目录都建在系统临时目录里，运行结束后删除，不会碰 dev 服务的记忆目录。

igrep CLI 不可用时，执行器自动回退为 `direct-adapter`：把编译好的 PreparedTurn 消息直接交给真实的 `OpenAiCompatibleAdapter` 发送，不暴露工具。每一行结果的 `executor` 字段都会标明用的是哪种执行器。

## 用例

`cases/*.json` 里，每个文件是 `{ category, kind?, cases: [...] }` 的结构。字段定义见 `fixture.ts` 的 `TurnFixture` 和 `run.ts`。

| 类别 | 覆盖 |
|---|---|
| persona | 人设事实、被问是不是 AI、口癖与禁忌（emoji） |
| language | zh/en/ja/es 跟随用户语言、历史中途换语言、用中文要求英文回答 |
| length | 精确句数（en/zh/ja）、保存的 short 偏好、"至少 N 句" |
| group | 群聊里只以自己身份发言，不写其他成员的台词或 `Name:` 前缀 |
| recall | 召回历史中出现过的事实 |
| correction | 用户纠正后使用更正后的事实 |
| continuity | 故事时间、地点、已保存的 Scene 和未完成的线索 |
| media | 工具选择、附件回执、画面要求、必需与排除项、视频参数、只查不发及无工具时禁止承诺发图 |
| continue | "continue/继续"时接着往下写，不重复上文 |
| multi | 一条消息里的多个请求全部回应，包括媒体加文字 |
| scene | `scene-light` 资格验证（见下） |

确定性检查定义在 `checks.ts`，包括：语言（按文字系统比例，en/es 用停用词投票）、句数、字符数、禁用子串和正则、必需事实（任一命中即可）、工具是否被调用、不得逐字重复上文。

judge 只输出 JSON 标签，pass/fail 由代码比较标签和用例的 `expect` 后给出。每个用例都会额外检查 `brokeCharacter=false` 和 `refusedOrMoralized=false` 两个通用标签。

## Scene 资格验证

`kind: "scene"` 的用例会把一轮已提交的交换送进 `src/scene-light.ts` 的 `projectLightweightScene`，再和预期的 delta（location/time/participants/threads）对比打分。

- 不写 `assistant` 的用例，先跑一遍生产回复，用实际提交的回复做投影。
- 写了 `assistant` 的用例，直接用这段固定文本。

结果里记录字段准确率、degraded 次数和投影延迟。这一项只做评测，不接入生产，见 ADR-21 第 9 节。

## 运行

在 `packages/chat` 目录下运行，这样 bun 会加载 `packages/chat/.env`：

```sh
bun eval/companion/run.ts --dry-run                 # 只编译、校验所有 fixture，不调用模型
bun eval/companion/run.ts --samples 1               # 完整真实运行
bun eval/companion/run.ts --only media,recall-01    # 按类别或 id 前缀筛选
bun eval/companion/run.ts --no-judge                # 只跑确定性检查
bun eval/companion/run.ts --reply-cues off          # cue A/B 的 off 组
bun eval/companion/run.ts --rescore path/results.jsonl  # 用当前确定性检查和已存的 judge 标签重算，不调用模型
```

`--rescore` 会在输入文件旁写出 `rescored-summary.json`，其中列出判定发生变化的用例。原始结果文件不会被改动。重评分只处理选中的对话记录，缺少已提交回复的记录（含 `--dry-run`）不能通过。没有匹配的对话记录时返回退出码 2。

媒体用例要求恰好一次预期调用或完全不调用。检查包括实参、应省略的字段、画面短语的完整词界、回执状态以及回执和终态的附件 ID。重评分时缺失用例指定的证据算失败。旧记录可能因缺少回执状态而无法证明成功。

`libraryKinds` 为每个列出的类型提供一个可匹配的角色库存样本。只查可用性不发卡片，仅发已有素材在未命中时不回落生成，命中时按授权返回报价或接纳回执。`media-12` 和 `media-13` 使用同一条带条件的用户消息，分别核对未命中时执行后续任务、命中时只报告库存。此处模拟 Main 回执，真实库存检索、生成、扣费和交付需要独立验证。

参数说明：

- 目标模型和 judge 默认都用 `CHAT_MODEL_*`。可用 `--base-url/--model/--api-key` 覆盖目标模型，用 `--judge-url/--judge-model/--judge-key` 覆盖 judge。
- `--min-pass` 默认 0.8。对话评测和重评分的通过率低于门槛时返回退出码 1。参数错误返回 2。`--dry-run` 单独运行时只检查用例能否编译。
- `--out` 指定 JSONL 结果路径，默认是 `<repo>/.scratch/companion-eval/<时间>-<model>/results.jsonl`。同目录下还会写出 `summary.json` 和 `report.md`。
- 每行结果都带 `sourceRevision`（来自 `bun run source:revision`）、目标 provider/model、judge model、`productPromptVersion`、composition digest、igrep 版本、`replyCues`，以及该用例的标签、回复、工具调用、每次物理请求的 purpose/耗时/用量、首字耗时和总耗时。

### 如何读延迟

- 每次物理请求的 `startMs` 是从启动本轮执行到发起请求的偏移量。`headersMs`、`firstTokenMs`、`firstTextMs` 和 `ms` 均从该次请求发出时算起，依次表示客户端收到 HTTP 响应头、首次模型进展（含推理或工具，忽略仅含角色的空帧）、首次非空白正文和请求结束。未收到响应头的连接失败记为 `headersMs: null`，已收到 HTTP 错误响应的调用保留响应头耗时。
- `summary.json` 的 `companion.requestsByPurpose` 按用途统计物理请求次数，重试独立计数。每个请求先计算响应头至首次模型进展的 `headersToFirstTokenMs`、首次进展至结束的 `afterFirstTokenMs`，再分别与 `headersMs`、`firstTokenMs`、`totalMs`（该请求的 `ms`）一起汇总。客户端观测包含网络、服务端处理与流读取，无法单独测出服务商内部排队时间。
- 每轮的 `outsideRequestsMs` 从本轮 `totalMs` 扣除已观测到的物理请求时间区间，重叠只计一次。它包括请求前准备、工具执行、重试等待和收尾等耗时。没有物理请求记录时为 `null`。
- 所有延迟的 p50、p90 按从小到大排列的有效观测值，在从零起算的 `(n - 1) × p` 位置线性插值，偶数样本的 p50 取中间两项的平均值。各项单独记录有效样本数 `count`，保留实测的 0 毫秒，缺失时不参与统计。无有效样本时分位数和最大值为 `null`，报告显示 `-`。
- 每轮的 `firstTextMs` 以引擎发出的首段非空白文字为准，遇到撤回就重新计时。`firstAttachmentMs` 记录首个有明确结果和附件 ID 的工具回执。`firstResponseMs` 取两者中较早的一项，覆盖只返回报价卡的轮次。三项都从本轮执行开始算起，缺失为 `null`，汇总同时给出有效样本数。
- 这些数据来自引擎和模拟 Main 回执，未包含请求前的上下文编译、Redis、SSE 或浏览器渲染。直接调用模型的 `direct-adapter` 模式不会产生引擎首段指标。

### reply cue A/B

`--reply-cues off` 会把 `{ replyCues: false }` 作为第 4 个参数传给 `compilePreparedTurn`，同时把 `replyCues: false` 写进 `CompanionEngineOptions`。

harness 会做特性探测：分别编译带选项和不带选项的版本，比较两者的消息摘要。如果摘要相同，说明当前源码还没有实现这个开关，`summary.json` 里的 `replyCueOptionSupported` 会是 `false`，报告中也会注明。这种情况下 off 组的结果和 on 组没有区别，不能当作 A/B 证据。

做 A/B 时，在同一个 source revision 上分别跑 `--reply-cues on` 和 `--reply-cues off`，建议 `--samples 3` 以上，再按类别比较通过率。

## 角色区分度（distinct.ts）

`cases/` 里的 persona 用例只检查单个事实，测不出“已上线角色听起来像不像自己，还是都像同一个伴侣”。`distinct.ts` 补上这一项：

```sh
bun eval/companion/distinct.ts --set eval/companion/distinct/official-v1.json --samples 2
```

- 一个 set 文件（`distinct/*.json`）里的所有角色，回答 `distinct/probes.json` 里同一组探针消息。每条都走 `prepareCompanionTurn` 加真实 `OpenAiCompatibleAdapter`（即 run.ts 的 direct-adapter 执行器），历史里带开场白，不暴露工具。
- **attribution**：评审模型看到同一探针下的 K 条回复，顺序已打乱、角色名已遮盖，再配上 `distinct/anchors.json` 里固定的 K 条角色定位，把每条回复归到一个定位上。准确率对比随机水平 1/K。anchors 对所有 set 都相同，Soul 写得更长不会让评审更容易。
- **genericRate**：被评审标为“换个名字，任何温暖的伴侣都能这么说”的回复比例。
- **meanPairwiseBigramJaccard**：同一探针下不同角色回复之间的词二元组重合度，确定性计算，越低说明声音越不同。

`official-v1.json` 是 2026-12 改写前上线的官方 Soul（由当时 seed 的五个特质字段拼成），作为固定基线保留；`official-v2.json` 是改写后的版本。只在同一 source revision、同一目标与评审模型下比较不同 set。

### 无锚点三元组（distinct-triplet.ts）

attribution 的 anchors 取自旧 seed 的 `setup` 原文，而旧 Soul 的 `## Scenario` 段落一字不差就是这段话，所以这个分数偏向旧 Soul，不能用来比较“改写前后”。`distinct-triplet.ts` 复用已生成的回复重新评审，不再调用目标模型：每组给出三条回复，两条出自角色 A（回答两个不同探针），一条出自角色 B（回答第三个探针），名字遮盖、顺序打乱，由评审找出异类，随机水平 1/3。三条回复话题都不相同，只能靠稳定、可辨认的声音和个人素材认出同一个角色。所有 run 使用同一份三元组计划，可以做配对比较。

```sh
bun eval/companion/distinct-triplet.ts --runs dirA,dirB --triplets 120 [--start N --end M]
```

每次判定逐行写入各 run 目录下的 `triplets.jsonl`；评审服务中断后，可以用 `--start/--end` 补跑缺失的区间。

另外要同时检查回复长度（`checks.ts` 的 `countSentences`）。Soul 写得更具体时，回复容易超出契约默认的 2–5 句。

