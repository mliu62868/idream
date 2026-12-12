# 图片 / 编辑 / 图生视频模型切换评估（Civitai Red 2026-12-10 快照）

- **核验时间**：2026-12-10（美国太平洋时间）
- **来源**：`civitai.red` 匿名公开 API v1（`/api/v1/enums`、`/api/v1/models?types=Checkpoint&sort=Newest|Most Downloaded&period=Month`、`/api/v1/models/:id`）＋官方 / 媒体公开报道＋仓库现行配置与既有实测文档。
- **证据边界**：只读调研。**未下载新权重，未在本机 M4 Max（128 GB）/ ComfyUI MPS 上推理**；下文中新模型的耗时均为按参数量比例的**估算**，不是实测。
- **评估口径（2026-12-10 用户决定）**：**暂不考虑授权与版权问题**，只按效果、速度、能力与本机可运行性选型。文中保留的授权信息仅作备查，不参与排序；正式公开上线前需另行核对。
- **前序文档**：[2026-11-27 盘点与候选调研](IMAGE_VIDEO_MODEL_INVENTORY_AND_CIVITAI_RED_SURVEY_2026-11-27.md)。本文只记录它之后的变化，并给出切换结论。

## 结论

| 能力 | 现用 | 结论 | 优先 A/B |
| --- | --- | --- | --- |
| 文生图（默认档） | Qwen-Image 2.1（RedCraft 3.0 FixQW21T，`8189`，6 步 er_sde，缓存命中热态中位约 54 s/张，见 [六步对八步](REDCRAFT_SIX_VS_EIGHT_2026-10-21.md)） | **暂不换底座** | 同架构换权重：`Aisha NSFW v5.2 Refined Turbo`（12-07）、`Qwen-Image-2.1-Uncensored-Omni`（生成＋编辑同一权重） |
| 编辑／多参考／角色身份 | 同上，多参考换脸仍会保留源脸 | **MiniMax H3 Image 是唯一值得 PoC 的新底座**，先测速度 | Qwen 侧先加 `BFS Head Swap`；H3 Image 侧测官方 W4A8/INT8、`binyuan H3image edit V4`、`DarkBeast 7X REF2i` |
| 图生视频（默认档） | RedGraft LTX 2.5（`8188`，448×768 约 210 s/条，11-29 起默认） | **不换底座** | 同架构换权重：`LTX2.5 Realism Remix v1.0`（11-28）、`Stubelius Remix v1` |
| 图生视频（高质量档，可选） | H3 已退役，仅保留 explicit-only 发布 | 可作为可选慢速高质量档复测 | `H3 Eros Max v1.0`、`TriPRISM h3tiny17b`（17B 裁剪版）对比原 Mystic V5 |

一句话：**不计授权后，H3 Image 是能力最强的开源图片底座（16 张参考图统一编辑），而且 Mac 上已有可用的加速路线：公开实测 1024² 约 90～100 s，与现用 Qwen 同一量级。它真正的短板是 NSFW 生态只有一个月，基本是“底模＋LoRA”，NSFW 全量微调权重很少。** 因此默认档暂时保留 Qwen 2.1＋LTX 2.5，在同架构内换更好的权重；H3 Image 是下一代首选，下一步做本机速度＋编辑 PoC，是否切换由实测决定。

## 一、用户点名的两个模型

### 1. 「qwen-image-2」：已经在用它的后继版本

- Qwen-Image **2.0** 于 2026-02 发布，**2.1**（7B，开源）于 2026-09 发布，iDream 自 10 月起已全面使用 2.1。**Qwen-Image 3.0 只提供托管服务，没有开放权重**；也没有 2.2 版本。Red 上 `Qwen 2` 分类基本只剩 2.1 LoRA 和工作流。
- 因此“切到 qwen-image-2”不是一个可执行的选项。能做的只是**在 2.1 内换权重**：
  - **Aisha 💜 NSFW [Qwen 2.1 Base/Turbo]**：[v5.2 Refined](https://civitai.red/models/3009275?modelVersionId=3506603)（`3506603`，12-07），同时训练了 T2I 和 I2I；HF 上提供 INT8/INT4 ConvRot；商用位 `Image, RentCivit, Rent, Sell, SellMerge`。“Edit Turbo” 版本作者标注尚未发布。**这是唯一需要做配对 A/B 的图片权重**，可直接替换 `8189` 上的 diffusion 权重，工作流不用改。
  - [Qwen-Image-2.1-Uncensored-Omni](https://civitai.red/models/3034876?modelVersionId=3448331)（`chatrlabs`，step 90K，11-05，8.1k 下载）：生成与编辑由同一权重完成，作者声明未额外加 prompt filter 或输出安全检查；同一版本提供 9 种精度，含 **INT8 ConvRot 6.76 GB**，与现用格式一致，可直接替换。按本文口径不计授权，**与 Aisha 并列为第一批 A/B**；它对编辑和多参考路由的价值可能高于 Aisha，因为 Aisha 的 Edit 版本尚未发布。
  - [Big Love Qiara1](https://civitai.red/models/897413)（11-01，INT8 6.7 GB）：商用位只有 `Image, RentCivit`，可作为画质参考。
  - 11-27 以后新出的 `Quantic Perfection`（SFW+）和 `DQ` 系列（下载量为 0）不值得关注。
- 2.1 的 LoRA 月下载头部仍是 `Lenovo UltraReal`、`NiceGirls UltraReal`、[`BFS - Best Face Swap (Qwen 2.1 Head Swap v1.1)`](https://civitai.red/models/2027766?modelVersionId=3356102)（123k）。BFS 直接对应现用 `qwen-image-edit-multi-reference` 换脸时仍保留源脸的已知问题。

### 2. MiniMax H3 Image：不计授权后是最强候选，卡在本机速度

**能力：** 2026-11-10 前后开源，一个模型统一文生图和编辑，最多 16 张参考图，6 步 CFG 1，原生最高 16 MP。

**体量（明显大于 Qwen 2.1）：**

| 组件 | H3 Image | 现用 Qwen 2.1 |
| --- | --- | --- |
| DiT | 社区／Comfy-Org 常用的 pruned 版：BF16 37.5 GB、INT8 ConvRot 19.5～21 GB、W6A8 15.6 GB、W4A8 11.7～12.8 GB、GGUF Q4_K_M 13.4 GB / Q2_K 8.6 GB；官方全量 BF16 约 66～69 GB（媒体称 33.1B） | INT8 ConvRot 6.76 GB（7B） |
| 文本编码器 | Qwen3-VL-32B MiniMax-H3：INT8 ConvRot 25.3 GB、NVFP4 14.6 GB、Q4_K_M GGUF（与已退役 H3 视频共用同一编码器） | Qwen3-VL-8B INT8 |
| VAE | 1.09 GB（16× 下采样，24 通道） | 0.63 GB |
| 合计常驻 | INT8 约 47 GB；W4A8＋NVFP4 编码器约 27 GB | 约 13～15 GB |

DiT 文件约是 Qwen 2.1 的 3 倍，编码器约是 Qwen 2.1 的 3 倍。

**NSFW 社区（Red，12-10 全量计数）：** H3 Image 共有 284 个条目，其中 LoRA 243 个（作者标记 NSFW 的 99 个）、Checkpoint 只有 7 个（标记 NSFW 的 2 个）、工作流 31 个。作为对照：上线约 2.5 个月的 Qwen 2.1 有 LoRA 318 个、Checkpoint 33 个；上线约 2 个月的 MOSS 有 LoRA 超过 1,375 个、Checkpoint 超过 66 个（分页上限内）。特点：
- **LoRA 增长很快，且解剖类 LoRA 已经齐全**：[Real Pussy v2.0](https://civitai.red/models/3054468)（8.3k）、[Female Anatomy v2](https://civitai.red/models/3062815)（6.5k）、[Natural Breasts v3.0](https://civitai.red/models/3052751)（5.2k，12-05）、[Breast Size Slider](https://civitai.red/models/3052536)（4.8k）、POV Blowjob H3I、Grippy Pussy、按罩杯分类的系列、dushuai 的 Nude collection（12-09～12-10 连续发布），以及 [Reference Fidelity](https://civitai.red/models/3074253) 和 [BFS 多角色换脸](https://civitai.red/models/2027766?modelVersionId=3479493)。
- **几乎没有 NSFW 全量微调底模**：只有 [DarkBeast 7X REF2i](https://civitai.red/models/2242173?modelVersionId=3490415)（需用 Buzz 解锁）、[binyuan edit V2/V4](https://civitai.red/models/3053265)、[FinalCut](https://civitai.red/models/3065831)（偏电影质感）。还没有出现 RedCraft／Dirty-Moss 那样的头部 NSFW 一体化权重，目前只能靠官方底模叠 LoRA。
- 单个 LoRA 的下载量（最高约 8k）比 Qwen 2.1（UltraReal 23.9 万）和 MOSS（Dirty-Moss 4.1 万）低一到两个数量级。社区成长快，但还只有一个月。

**Mac 加速（有，并且比预期好）：**

| 路线 | 公开数据（1024²、6 步） | 对 iDream 的意义 |
| --- | --- | --- |
| ComfyUI 原生 MPS（INT8） | M5 Pro Mac mini 64 GB：**89.6 s**，峰值 31.4 GB；2048² 164.9 s；4096² 547 s（社区数据，收录在 h3-image-mlx 的 BENCHMARKS） | 与现有 `8189` 同一技术栈；M4 Max GPU 核数更多，但没有 M5 的矩阵加速单元，需要实测 |
| [**h3-image-mlx**](https://github.com/Anionex/h3-image-mlx)（Anionex，MLX，0.1.0a10） | M4 Pro 28 GB（portable 后端、streamed INT8、macOS 26.3）：**101.6 s**，峰值 2.3 GB；M5 Pro resident W8A8 TensorOps：**18.9～19.9 s**（同机 ComfyUI 87.2 s）；M5 Air 16 GB streamed：70.5 s | 唯一有 M4 家族实测的路线。**M4 Max 的 GPU 核数约为 M4 Pro 的 2 倍，改用 resident 模式后估计 1024² 约 50～70 s（估算，未实测）**，与现在 Qwen 六步约 54 s 同量级或稍慢。M1～M4 走 portable 后端，作者写明“Physical M1–M4 generation times remain unmeasured”。支持编辑，最多 16 张参考图（作者在 M5 Pro 上验证过 1～2 张）。直接读取 Comfy-Org INT8 ConvRot；可通过 `H3_DIT` 加载同布局的社区 DiT。**LoRA 仍是实验性功能**，一次只能挂一个，也可以用脚本把 LoRA 烘进 INT8 |
| mlx-serve（[ddalcu 8bit/4bit](https://huggingface.co/ddalcu/MiniMax-H3-Image-MLX-Serve-8bit)） | M5 Ultra：2048² 13～15 s，单参考编辑 22～24 s；M1～M4 上 8bit 峰值 27.4 GB | 拒绝 LoRA，6 步固定，不适合 NSFW |
| h3metal / 本仓库的 H3 视频 MLX 实验 | h3metal 面向 M5/M6；本仓库 9 月测过 H3 **视频** MLX，相比 ComfyUI 没有优势（873 s 对 887 s） | 视频的结论不能直接套用到图片：图片 token 少，瓶颈不同 |

**暂不直接切换默认档的理由（授权已按口径排除在外）：**

1. **速度在 M4 Max 上没有实测。** 公开数据显示 ComfyUI MPS 在 M5 Pro 上约 90 s，MLX 在 M4 Pro 上约 100 s。乐观估计本机 1024² 在 50～120 s 之间，约为现用 Qwen（832×1024 六步热态约 54 s）的 1～2 倍，**并不像最初按参数比例估算的那样慢 3～4 倍**。但 M5 的加速单元在 M4 上没有，必须实测才能决定。
2. **内存。** ComfyUI INT8 路线峰值约 31 GB；MLX resident 约 21 GB，streamed 只有 2～3 GB（但会更慢）。本机 128 GB 装得下，但需与 Chat 的 oMLX 模型、LTX runner 一起测，仓库已有 resident Qwen 内存不足的事故记录。
3. **NSFW 生态。** 目前是“底模＋LoRA”的阶段，缺少成熟的 NSFW 一体化权重；而 MLX 路线对 LoRA 的支持还是实验性的。
4. **MPS 兼容风险。** H3 视频在 MPS 上曾出现 INT8/FP8 算子缺失，仓库为此做过专门修复。H3 Image 在 ComfyUI 中需要 v0.45.0+，我们的 runner 版本和算子路径都要重新验证。不过 H3 视频的 MPS 修复（ConvRot INT8、SDPA、GGUF 编码器）可以部分复用。
5. **替换成本。** 现有 4 条 Qwen 工作流、resident 权重、预处理与身份前缀都要重做；图片和视频若都用 H3，可以共用 Qwen3-VL-32B 编码器，这是统一 H3 的潜在收益。

（备查，不参与本文排序：H3 Community License 排除美国、欧盟、英国、韩国，并要求显著标示模型名，见 [8 月评估 §5](REDGRAFT_LTX25_VS_REDCRAFT_H3_LTX25_IDREAM_VIDEO_ASSESSMENT_2026-08-28.md)。）

**PoC 方法与切换门槛：** 在本机按现用口径测 832×1024、6 步、CFG 1，分别跑纯文生图、单参考和 2～3 张参考的身份＋造型编辑：

- 速度：稳态单张 **≤ 120 s** 才考虑作为编辑／多参考档；**≤ 90 s** 且画质与身份保持明显优于 Qwen 2.1，才考虑取代默认档。
- 内存：与 Chat 的 oMLX 模型和 LTX runner 同时常驻时，不能触发 [resident 内存不足](../../packages/gen/README.md) 那类回退。
- 优先测的运行时与量化：① ComfyUI MPS＋Comfy-Org／[tsolful INT8 ConvRot](https://civitai.red/models/3045867)（与现有 `8189` 同栈）；② [h3-image-mlx](https://github.com/Anionex/h3-image-mlx) resident INT8（同一权重文件，M4 上走 portable 后端）；③ 内存不够时再试 W4A8 或 [GGUF Q6_K](https://civitai.red/models/3045918)。
- 优先测的权重：[binyuan H3image edit V2/V4](https://civitai.red/models/3053265)（12-08，编辑向微调）、[DarkBeast 7X REF2i](https://civitai.red/models/2242173?modelVersionId=3490415)（与 RedCraft 同作者，单参考锁脸，需用 Buzz 解锁）、[FinalCut](https://civitai.red/models/3065831)（电影质感）；LoRA 叠加 [Reference Fidelity](https://civitai.red/models/3074253)、[BFS Multi Char. Swap](https://civitai.red/models/2027766?modelVersionId=3479493)，以及 Natural Breasts／Female Anatomy 等解剖 LoRA。

## 二、其它新底座逐一排除

| 底座 | 现状（12-10） | 判断 |
| --- | --- | --- |
| **MOSS Image**（OpenMOSS 5B，Apache 2.0，10-16） | Red 上写实 NSFW 微调最密集的底座：[Dirty-Moss V3](https://civitai.red/models/3015644)（12-10，41k）、Stable Yogi Moss v2.5（12-10）、Moody Moss Mix V7.1、[PornMaster Moss](https://civitai.red/models/3008033)、[SNOFS Moss v1.1](https://civitai.red/models/3057904)（12-05）、Jib Mix Moss V3；INT8 约 5 GB，会非常快 | 编辑能力来自社区 LoRA，最多 4 张参考图，ComfyUI 节点仍是实验性，且视觉塔看不到参考图。**无法替代 Qwen 2.1 的统一编辑与身份链路。** 授权最干净、速度最快，只适合以后单独立项“纯文生图极速档” |
| **Flux.3 Klein** | 仍只有官方底模和量化版，无成人向完整微调（同 11-24 结论） | 排除 |
| **Krea 2 / Turbo** | T2I 微调仍很活跃（FinePorn v7、Moody Krea 2、SNOFS） | 项目已为统一编辑链路退役 Krea，不回头 |
| **Krea 3、Qwen-Image 3.0、HappyWan、HappyHorse、Wan 3.0** | Red 上只有 CivitaiOfficial 的空占位条目（下载为 0），或只能通过托管 API 使用 | 无开放权重，不适用于自托管 |
| **HiDream-O1、Ernie、Boogu** | 12 月几乎没有新的 NSFW Checkpoint | 排除 |
| **Wan 2.2 I2V-A14B** | 最后一个开源 Wan；无音频，生态早已转向 H3 / LTX | 排除 |
| **LTX 3 / 2.6** | 未发布，LTX 2.5（08-11）仍是最新开源版本 | — |

## 三、视频：保持 LTX 2.5，只做同架构权重 A/B

- H3 视频生态在 Red 上依然最热，体量远超 LTX 2.5：[NSFW Unlocked V3.2_B](https://civitai.red/models/2925727)（12-01，102k）、[H3 Eros Max](https://civitai.red/models/2851079)（99k）、Singularity TriPRISM、FL2VA Refusion V3.0。11-29 退役 H3 的理由是**速度约为 LTX 的 3 倍，且 Mystic V5 画质从未通过验收**，与授权无关，所以不计授权也不改变默认档的决定。
- 如果要一个可选的**慢速高质量档**，值得复测两项：
  - [**TriPRISM-TurboFusion `h3tiny17b`**](https://civitai.red/models/3019421?modelVersionId=3488344)：把 33B DiT 裁剪到约 17B（INT8 ConvRot 16.0 GB / W4A8 10.12 GB），已内置 lightx2v TurboFusion，8 步。按计算量估算，采样从约 565 s 降到约 290 s，整条约 350～400 s（**估算**），仍慢于 LTX 的 210 s，但差距从 3 倍缩到约 2 倍。
  - [**H3 Eros Max v1.0**](https://civitai.red/models/2851079?modelVersionId=3481735)：H3 下载量最高的 NSFW 一体化底模，内置 8 步 Turbo，主打 I2V 首帧忠实度；另有 `w3_Micro` 9.31 GB 版本可测内存。
  - 对比基线用原 Mystic V5 配方，LoRA 可叠加 NSFW Unlocked V3.2_B、[Better NSFW motion](https://civitai.red/models/2344781)。
- LTX 2.5 在 11-27 之后的新 Checkpoint：
  - [**LTX2.5 Realism Remix v1.0**](https://civitai.red/models/3067918?modelVersionId=3493636)（`KOVARESEARCHENVIRONMENT`，11-28，INT8 ConvRot 20.03 GB / BF16 39.13 GB，商用位全开）：按层手术融合 10Eros v1.5 + Sulphur 2，注意力层保留其动作与提示遵循，MLP 层去除动漫化和塑料肤质，主打真人 I2V 不漂移成半动漫。**这正好对应首帧为真人角色的 I2V，是第一优先 A/B。**
  - [**Stubelius Remix v1**](https://civitai.red/models/2915609?modelVersionId=3395164)（10-09，INT8 / NVFP4，商用位全开）：已烘入 distilled LoRA 与 OmniNFT，偏 I2V 调校，官方配方为 8 步 + 3～4 步放大，与现用配方一致。
  - `LTX-2.5 QuantFunc A4W4 INT4`（14.71 GB）：需要专用 INT4 kernel，MPS 上大概率无法加速，暂不测。
- 注意：RedGraft 是 `int8mix` 15.86 GB，两个候选都是 20 GB INT8 ConvRot。`8188` runner 走 MPSGraph BF16 路径，**接入前要先确认 loader 能加载 ConvRot INT8，或者需要用 BF16 版本**，并实测峰值内存与 210 s 基线的差异。

## 四、建议执行顺序

保持同一角色首帧 / 参考图、最终编码提示词、分辨率、种子和配方，记录权重 SHA-256、冷启动与稳态耗时、峰值内存、身份保持与成年 NSFW 正确性：

1. **图片同架构（`8189`，零改动）**：RedCraft 3.0 FixQW21T 对比 Aisha v5.2 Refined Turbo 和 Uncensored-Omni（均用 INT8 ConvRot），覆盖 T2I、单参考和身份档；另在 multi-reference 路由上测 BFS Head Swap v1.1。
2. **视频同架构（`8188`）**：RedGraft 对比 Realism Remix v1.0，再对比 Stubelius Remix v1，各取 2 个角色 × 2 个种子。
3. **H3 Image 速度 PoC**：先只测速度和内存（W4A8 / INT8 / GGUF Q6_K 各 1 张）。超过 120 s 就停，不进入画质对比；通过后再做编辑和多参考的画质 A/B。
4. **可选高质量视频档**：`h3tiny17b` 与 Eros Max 的速度实测，决定要不要重新启用 explicit-only H3 发布。
5. **暂不立项**：MOSS 极速档（等产品需要“纯 T2I 快速档”时再说）。

## 来源

- Civitai Red API：[`/api/v1/enums`](https://civitai.red/api/v1/enums)、各条目链接见正文
- MiniMax H3 Image：[h3-image-mlx](https://github.com/Anionex/h3-image-mlx)（含 BENCHMARKS.md / docs/PERFORMANCE.md）、[mlx-serve 8bit](https://huggingface.co/ddalcu/MiniMax-H3-Image-MLX-Serve-8bit)、[HF 模型卡](https://huggingface.co/MiniMaxAI/minimax-h3-image)、[官方博客](https://minimax.io/blog/minimax-h3-image)、[ComfyUI 支持](https://blog.comfy.org/p/minimax-h3-image-is-now-available)、[comfyui-wiki](https://comfyui-wiki.com/models/minimax/minimax-h3-image)、[M1 Max GGUF 实测](https://lilting.ch/en/articles/minimax-h3-image-gguf-m1-max)
- H3 授权：[H3 License QA](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/QA-about-License.md)、[地域排除报道](https://rits.shanghai.nyu.edu/ai/minimax-ships-h3-weights-with-the-us-and-eu-excluded/)、[H3-Image 授权分析](https://datanorth.ai/news/minimax-h3-image-licence-eu-us)、[授权申请表](https://platform.minimax.io/h3-license)
- Qwen-Image：[2.1 发布](https://www.marktechpost.com/2026/09/21/alibaba-qwen-releases-qwen-image-2-1/?amp=1)、[2.0](https://the-decoder.com/qwen-image-2-0-renders-ancient-chinese-calligraphy-and-powerpoint-slides-with-near-perfect-text-accuracy/)、[3.0 无权重](https://www.creativeainews.com/articles/qwen-image-3-0-closed-no-weights-2026/)
- MOSS Image：[HF](https://huggingface.co/OpenMOSS-Team/MOSS-Image-Base)、[技术报告](https://arxiv.org/pdf/2610.23374)、[社区编辑 LoRA](https://comfyui-wiki.com/news/2026-10-22-moss-image-edit-lora)
- 其它：[HappyWan 无权重](https://oakgen.ai/blog/is-happywan-open-source)、[Krea 3](https://www.layer3labs.io/guides/krea-3-explained)、[LTX 2.5](https://huggingface.co/Lightricks/LTX-2.5)
