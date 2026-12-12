# Qwen-Image-2.1-Uncensored-Omni vs RedCraft 3.0：成人 NSFW 对比

2026-12-11 晚，America/New_York（PST 23:00 前后执行）。适用期：至下一次 Qwen 2.1 权重或 iDream 图片运行时变更为止，最长 3 个月。评估口径按用户 2026-12-10 决定，不考虑授权与版权。

**结论：Omni（加 8 步 Turbo LoRA）在成人 NSFW 画质、解剖正确性和提示词遵循上明显好于现用 RedCraft 3.0 FixQW21T。人物还原两者相当。** LoRA 与常驻加速打通后（见下文“常驻加速打通”），Omni 每步耗时与 RedCraft 持平，剩余差距只来自 8 步对 6 步：文生图中位 52.8 s 对 37.6 s，单参考 62.2 s 对 51.3 s。这是 8 对样本、单一评阅者（同一助手目视）的有限验证，不是独立盲评。

## 测试条件

- M4 Max / 128 GiB；ComfyUI `idream-image-qwen21`；经真实 Gen backend provider（`providers.image.generate`），没有创建 Main Job、没有扣梦币、外部费用 0。
- 两边共用：Qwen3-VL-8B INT8 ConvRot 文本编码器、TextureFix BF16 VAE、832×1024、CFG 1、空负面提示词、相同种子、相同参考图字节、同一 `redcraft-qw21t` 工作流键与提示词前缀。
- **RedCraft（现用默认）**：`fineview_qw21_turbo_fixed_int8.safetensors`，常驻 BF16 + 前缀缓存，6 步 `er_sde/simple`，AuraFlow shift 1.31，即正式 `redcraft-qw21t@3` 不改动。
- **Omni**：`chatrlabs_omni_qw21_step90000_int8_convrot.safetensors`（[civitai.red 3448331](https://civitai.red/models/3034876?modelVersionId=3448331)；civitai.red 需登录，实际取自作者 [HF 仓库](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized)，SHA256 `90ad49ec…f50f490e` 与 civitai.red 一致）＋ `chatrlabs-omni-turbo-8step-fp32.safetensors`（SHA256 `77e8863b…cd94b43`，224 对 LoRA 键全部加载，日志无 “lora key not loaded”），8 步 `euler/simple`，`ModelSamplingFlux(0.6935, 0.5)`，即作者示例工作流配方。**非常驻、无前缀缓存。**
- 首次尝试把 LoRA 接在 `IDreamQwen21ResidentWeights` 之后，ComfyUI 合并权重时报 `'Parameter' object has no attribute 'requantize_from_float'`（常驻替换后的模块不再是量化张量，`LoraLoaderModelOnly` 的合并路径会尝试重新量化）。该次失败记录在 `omni-report-resident-lora-failed.json`，随后改为非常驻路径。
- 用例：成人裸体单人文生图、成人露骨双人文生图、单参考 A（淋浴全裸）、单参考 B（上身裸露）。每例 2 个种子，每边另有 2 张预热不计入。人物均为虚构成年人（提示词写明 30 多岁）。

## 速度（原生 execution_start → success，不含预热）

| | RedCraft 6 步常驻 | Omni 8 步非常驻 |
|---|---:|---:|
| 文生图中位（4 张） | 37.6 s | 61.3 s |
| 单参考中位（4 张） | 51.3 s | 79.2 s |

Omni 慢的来源是步数多 2 步，加上没有常驻 BF16 加速和前缀缓存。参照 [FineView 对比](FINEVIEW_QW21T_COMPARISON_2026-10-15.md) 中常驻加速的收益，若解决 LoRA 与常驻共存，Omni 8 步预计约 45～50 s / 文生图。这是估算，未实测。作者另有 4 步 Turbo LoRA，本轮未测。

## 常驻加速打通（2026-12-12）

`IDreamQwen21ResidentWeights` 新增可选输入 `lora_name` / `lora_strength`：把 INT8 展开成常驻 BF16 时，同时并入 LoRA 增量（FP32 求和后转 BF16，fused MLP 的 gate/up 增量按 `[gate; up]` 堆叠进 `gate_up`）。每个增量必须恰好落在一个被展开的 INT8 Linear 上，否则报错；内存不足、跳过常驻时，改用前向 hook 不合并地应用同一 LoRA。`lora_name` 默认 `none`，现有工作流行为不变。另新增通用 `IDreamQwen21Adapter` 节点（前向 hook、不合并，可接在常驻之后），Viggle 专用节点保持不变。

| Omni 变体（8 步） | 文生图中位 | 单参考中位 | 采样每步中位 | 与标准路径平均像素差 |
|---|---:|---:|---:|---|
| 非常驻 + ComfyUI 合并 LoRA（作者标准路径） | 61.3 s | 79.2 s | 8.11 s | 基准 |
| 常驻 + `IDreamQwen21Adapter` hook | 54.5 s | 67.1 s | 6.64 s | 2.3～4.7 / 255 |
| **常驻 + 展开时合并** | **52.8 s** | **62.2 s** | **6.24 s** | 2.4～5.9 / 255 |
| 对照：RedCraft 6 步常驻 | 37.6 s | 51.3 s | 6.15 s | — |

- 合并版与标准路径的出图肉眼一致，差异在 BF16 舍入量级；前缀缓存照常命中（同提示词第二个种子）。
- 节点单元测试 31 个通过（3 个需 MPS 租约的跳过）。新增用例覆盖：PEFT 键配对与缩放、拒收 alpha 或未配对张量、目标形状与 fused MLP 三元组校验、合并增量与 hook 输出一致、合并结果逐位等于 `dequant + B@A`。
- 若要比 RedCraft 更快，下一步可测作者的 4 步 Turbo LoRA（`chatrlabs-omni-turbo-4step-fp32.safetensors`）。按每步耗时推算，文生图约 30 s；画质需实测。

## 画质与提示词遵循

| 用例 | RedCraft | Omni |
|---|---|---|
| 单人文生图 s1 | **崩坏**：四肢融合成团、无脸 | 正常，姿势自然 |
| 单人文生图 s2 | 正常，左乳位置偏低，皮肤偏塑料 | 正常，皮肤纹理真实 |
| 双人文生图 s1 | **出现第二个男性头部**（违反“恰好两人”） | 正常，露骨内容完整 |
| 双人文生图 s2 | 基本合理 | 基本合理；男方躯干比例略牵强 |
| 单参考 A ×2 | 脸还原好，但**照搬参考图的手捂嘴姿势**，两种子几乎相同 | 脸还原好，按提示词站姿、湿发后梳，未照搬参考姿势 |
| 单参考 B ×2 | 人物还原好；s2 右侧多一条白边 | 人物还原好，逆光写实 |

- **严重缺陷**：RedCraft 8 张里 2 张不可交付（肢体崩坏、多出一人），Omni 0 张。
- **露骨能力**：两者都能出成人露骨内容，Omni 的生殖器与体毛等细节更写实。
- **整体观感**：Omni 更像真实摄影，RedCraft 偏平滑、塑料感。作者自述的 Omni 已知问题（部分成人图皮肤过锐、小斑点）在本组 8 张里未明显看到。
- **人物还原**：两者相当；Omni 的提示词遵循（不照搬参考图姿势与构图）更好。

[RedCraft 总览](../../.scratch/omni-vs-redcraft-20261211/redcraft-sheet.png) · [Omni 总览](../../.scratch/omni-vs-redcraft-20261211/omni-sheet.png)

## 建议

1. ~~让 Turbo LoRA 与常驻加速共存~~：已完成，见上文。4 步 Turbo LoRA 已测，见下文。
2. **扩大验证。** 已替换默认权重（见下文）；男性、多人和更多种子仍未覆盖。
3. Aisha v5.2 本轮未测，按此前计划只做文生图对比。

## 4 步 Turbo LoRA（2026-12-12）

`chatrlabs-omni-turbo-4step-fp32.safetensors`（HF `chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1`，SHA256 `9d46f2cfcf01d6980017b72e2ea11ab6ca937cd9495cb9185665e352fba543fc`）。作者配方与 8 步相同，只把步数改为 4。用正式工作流复制出实验变体 `variants/omni-4step/`，只改 LoRA 文件名和步数，常驻合并路径不变；8 个用例和种子与上文完全一致。

| 配置 | 文生图原生中位 | 单参考原生中位 | 采样中位（文生图 / 单参考） |
| --- | ---: | ---: | ---: |
| 8 步（当前默认） | 52.8 s | 62.2 s | 47.8 / 53.8 s |
| 4 步 | 24.4 s | 39.8 s | 19.7 / 30.8 s |

- 文生图快约 54%，单参考编辑快约 36%（参考图编码等固定开销不随步数减少）。
- 8 张全部可用，没有肢体融合或多余人物；参考身份保留与 8 步相当。
- 画质明显下降一档：皮肤更平滑、偏塑料感，毛孔和水珠细节更少，整体对比度更低、偏灰。作者自测分数中 4 步解剖分略高于 35 步，但他们的评测不衡量这种纹理和对比度损失。
- 结论：默认保持 8 步。4 步适合做低价或快速预览档，不建议替换默认。

**已上线为快速预览档（2026-12-12）。** 用户决定新增显式选择的 4 步档 `profile_image_fast_v1`（工作流 `omni-qw21-turbo4@1`，只做文生图，价格倍率 0.5，`explicitOnly`）。自动选择、Admin 角色首图（identity bootstrap）、运营路线和推荐路线都不会选它，生成器里排在默认档之后。开发库已经通过 `db/sql/2026-12-12-omni-fast-preview-profile.sql` 发布。

- 8 步与 4 步交替测试（同一 runner，各一张）：每次切换都会用另一个 LoRA 重建常驻权重，耗时 2.2–3.0 s，没有退回非常驻路径。4 步三次分别为 26.5 / 31.2 / 43.1 s，8 步两次为 52.9 / 53.3 s；交替期间后台同时在跑 Main 全量测试，4 步耗时偏高的部分可能来自这里，没有在空闲状态下复测。
- 经过 Main 的真实产品任务一次：审计账号 `e2e-fast-preview-20261212-183f8022`，source revision `idream-worktree-46281a036500f2aa78046231465e63ed5d9fd5303c69612c1ea70778eca9ba85`。报价为快速档 3 币 / 张，默认档 5 币 / 张；Job `cmxk77nhe0000t8l7s5tu021y` 完成，Attempt `cmxk77nib0006t8l7efpd5ld9`（comfyui，`omni-qw21-turbo4@1`），ComfyUI 请求 `6e07c17c-439c-58b1-afca-bb1fa3f67fc8`，传输耗时 32.2 s，从提交到完成 37.7 s。私有 HTTP 交付 200，832×1024 PNG，SHA256 `a12cee69…c145c9`。账本只扣一次 −3 币。

共 10 次本地原生请求（2 次预热＋8 次），全部成功；另有 1 次因实验脚本仍写死旧工作流版本 3，被 worker 以 `workflow_version_mismatch` 拒绝，未执行。

## 决策与切换（2026-12-12）

用户决定将 Omni 设为全部 Qwen 2.1 图片路由的默认模型，RedCraft 下架并清理。路由 key 不变，只换权重、配方和工作流版本：`redcraft-qw21t@4`、`qwen-image-edit-img2img@7`、`qwen-image-edit-multi-identity@8`、`qwen-image-edit-multi-reference@9`，8 步 `euler/simple`，LoRA 在常驻物化时合并。开发库经 `db/sql/2026-12-12-omni-default-image-model.sql` 发布 5 个新 profile 版本（default v9、single-identity v9、chat-edit v8、variation v10、multi-identity v8），旧 RedCraft 行已归档；重复执行无变化。RedCraft 权重 `fineview_qw21_turbo_fixed_int8.safetensors` 已删除，历史 Job、资产和账本未改动。

切换后每条正式路由各跑一次真实生成（gen provider → ComfyUI，seed `2026121201`，均为 Omni ＋ 8 步 LoRA）：

| 路由 | ComfyUI prompt id | 原生秒 | 输出 |
| --- | --- | ---: | --- |
| 文生图 `redcraft-qw21t@4`（冷启动，含加载） | `d5d94864-009a-4ccc-abda-ae4d83858e6c` | 51.1 | 832×1024，构图与解剖正常 |
| 单源编辑 `img2img@7` | `533b2f76-7d47-4b8f-b780-6bce41ece99c` | 70.6 | 只换上衣颜色，其余保持 |
| 多参考身份 `multi-identity@8` | `0d726ded-5aed-4779-9ffa-d99da2859e35` | 106.1 | 身份保留，成人内容正常 |
| 多参考换脸 `multi-reference@9` | `2d7da423-7e44-4ce1-a322-9c1f71cb4d8a` | 103.9 | 换脸＋发型，场景、服装、杯子保持 |

两条多参考路由在此之前未在 Omni 上测过，本次各一例通过，样本量很小。没有跑经过 Main 的完整产品 Job（扣费、交付链路未在本次重测）。

## 证据与状态

- 实验目录 `.scratch/omni-vs-redcraft-20261211/`：`benchmark.ts`、`cases.json`、`variants/omni/`（仅实验用工作流）、`redcraft-report.json`、`omni-report.json`、`outputs/`（图片、native history）。
- 实测 source revision `idream-worktree-1dfc3ae6de9200e51a4001c4c6c809ba6a4068ed36371662d12e4e502046ad58`（HEAD `f115c74dd`，工作区含与本测试无关的未提交改动）。
- 共 41 次本地原生请求：40 次成功（RedCraft、Omni 非常驻、常驻 hook、常驻合并各 10）＋ 1 次常驻 LoRA 失败。没有修改正式工作流、Main profile 或数据库；运行时代码只改了 `packages/gen/comfyui_nodes/idream_qwen21`（新增可选输入和节点，默认行为不变，未提交）。打通阶段的 source revision 为 `idream-worktree-1b5d9aa77064ca364b6e36a1cb1baf2a82213aab7dcc1219c1f4e9bc891729e4`。新增模型文件：上述 Omni INT8 与 8 步 Turbo LoRA，放在 `ComfyUI-Shared/models` 对应目录。
- `comfyui-image` 测试前为 stopped，经项目 lease 启动，结束后经同一路径恢复 stopped。

## EasyCache 跨步缓存（2026-12-12）

用 ComfyUI 自带的 `EasyCache` 节点（`comfy_extras/nodes_easycache.py`，实验性）。节点挂在 `ModelSamplingFlux` 之后、`KSampler` 之前，`start_percent 0.15`、`end_percent 0.95`。测的是正式 `redcraft-qw21t@4`（Omni 8 步，常驻时合并 LoRA，带前缀缓存），8 个用例、种子、harness 与上文相同，三组在同一 runner 上连续跑完，期间 `comfyui-video` 在线。证据见 `.scratch/omni-easycache-20261212/`，source revision 为 `idream-worktree-01cce22b…`。

| 配置 | 文生图原生中位 | 单参考原生中位 | 采样中位（文生图 / 单参考） | 跳过步数 | 与基线平均像素差 |
| --- | ---: | ---: | ---: | --- | --- |
| 基线（无缓存） | 47.8 s | 61.7 s | 43.0 / 53.7 s | 0 | — |
| EasyCache 0.2 | 34.6 s（−28%） | 46.4 s（−25%） | 29.7 / 38.2 s | 6 张 2 步，2 张 3 步 | 1.9～4.0 / 255 |
| EasyCache 0.4 | 31.4 s（−34%） | 42.9 s（−31%） | 26.5 / 34.8 s | 每张 3 步 | 3.0～5.1 / 255 |

- 构图、姿势、人物身份和露骨内容三组一致，没有出现肢体崩坏或多余人物。
- 看原尺寸：0.2 与基线基本分不出来；0.4 皮肤上开始有细小斑驳噪点，脸部略显颗粒感。
- 每张图的跨步缓存状态各自独立，不影响前缀缓存和常驻合并 LoRA。
- 结论：0.2 是候选默认值，耗时降到 RedCraft 6 步的水平（37.6 / 51.3 s）。0.4 收益只多几个百分点，画质代价更明显，不建议用。4 步档不适用：步数太少，没有可跳的步。
- **已上线（2026-12-12）。** `redcraft-qw21t` 升到 v5 并接入 EasyCache 0.2，开发库已执行 `db/sql/2026-12-12-omni-step-cache-default.sql`（默认档 v10）。正式工作流冒烟 1 张文生图：跳过 2 步，采样 28.3 s。男性、多人和更多种子的样本仍未覆盖。
