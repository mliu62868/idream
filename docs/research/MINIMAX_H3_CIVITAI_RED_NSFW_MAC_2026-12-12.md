# MiniMax H3 在 Civitai Red 上的成人向模型与 Mac 选型

核查于 2026-12-12，太平洋时间。适用于 iDream 本机 M4 Max 128 GiB，仓库 HEAD `71cd6678ea428226a481151265b8f34be089acd2`。目录与权限为当天快照，建议 12 月 19 日或候选发新版时复查。引擎判断限文中对应版本。

## 结论

**保留 Omni 图片和 LTX 2.5 视频默认档。H3 最值得投入的是角色换场景、换姿态时的身份保持。** 首选 [H3 Image 原版 INT8 ConvRot](https://civitai.red/models/3045541?modelVersionId=3463368)，分别试两款小型 LoRA。若只想试一款成人向模型，选 [Mystic XXX H3i v1](https://civitai.red/models/3080739?modelVersionId=3512542)。若只做一个最能体现 iDream 产品价值的实验，选 [Reference Fidelity E10](https://civitai.red/models/3074253?modelVersionId=3502897) 的身份编辑。两者先分开，尚无合用效果证据。

| 需求 | 优先项 | 判断依据和限制 |
| --- | --- | --- |
| 写实成人通用图片 | 原版 INT8 ＋ Mystic XXX H3i v1 | 新发布，作者提供 9 组有无 LoRA 的同条件对照。但只见同一种子、16 MP 文生图，没证明约 1 MP 和带参考图时的表现 |
| 同一角色换场景、动作、镜头 | 原版 INT8 ＋ Reference Fidelity E10 | 作者公开对照和训练任务最接近。适合 ComfyUI 先试，Anionex 当前 H3 入口不能原样识别该文件 |
| 必须选独立微调 checkpoint | [binyua 的 binyuan H3image Edit V2](https://civitai.red/models/3053265?modelVersionId=3489707) | 适合作半身换装对照。缺乏通用成人能力和 Mac 速度证据。没有找到足以直接替换 Omni 的全能 H3 图片微调 |
| 单首帧图生视频 | [H3 Eros Max v1.0 Hybrid INT8 HQ](https://civitai.red/models/2851079?modelVersionId=3481735) | 在 H3 内优先测试，内置 Turbo，作者明确面向单图。站点未列第三方收费生成授权 |
| 多角色参考和对白视频 | [SilkTie × 10Eros](https://civitai.red/models/3061357?modelVersionId=3493040) | 参考和音频是明确目标。需另建 Ref2VA 测试，且要核对上游 Eros 权利 |

排序优先考虑任务匹配、权重可取得性、样例能否归因、现有 Mac 能否验证，以及单次交付耗时。下载和点赞只作社区采用线索。以下是**试验优先级**。本次查看了公开参考图对照、样例工作流、文件头及既有本机运行记录，未下载完整权重、购买、运行新推理或改动服务。没有相同角色与机器下的成人质量盲测。

## 调研范围

按 `nextPage` 读到最后一页，检查相邻游标、每页 ID 与去重结果。两类共 2,319 个不同模型 ID，有 21 个 ID 同时出现。计数包含工作流和普通条目。表内括号为模型记录上 `nsfw=true` 的数量，查询参数允许成人条目，仍会返回其他条目。

| 公开 API 分类 | 页数 | 模型 ID | 分类内版本 | Checkpoint | LoRA |
| --- | ---: | ---: | ---: | ---: | ---: |
| [MiniMax H3 Image](https://civitai.red/api/v1/models?baseModels=MiniMax%20H3%20Image&limit=100&nsfw=true&sort=Newest) | 4 | 308（111） | 336 | 7（2） | 267（105） |
| [MiniMax H3](https://civitai.red/api/v1/models?baseModels=MiniMax%20H3&limit=100&nsfw=true&sort=Newest) | 21 | 2,032（632） | 2,942 | 45（16） | 1,345（541） |

后者混有原生图片、旧视频单帧和视频。另查 [H3 Image](https://civitai.red/api/v1/models?query=H3%20Image&limit=100&nsfw=true&sort=Newest) 998 条、[H3I](https://civitai.red/api/v1/models?query=H3I&limit=100&nsfw=true&sort=Newest) 19 条、[H3 checkpoint](https://civitai.red/api/v1/models?query=H3&types=Checkpoint&limit=100&nsfw=true&sort=Newest) 41 条和 [MiniMax checkpoint](https://civitai.red/api/v1/models?query=minimax&types=Checkpoint&limit=100&nsfw=true&sort=Newest) 33 条。这些集合重叠，不相加。逐版本核对 43 项，含一个 Krea 2 对照。匿名目录无法覆盖隐藏、地区受限或未收录的资源。

[官方 H3 Image](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image) 统一文生图和多参考编辑，支持最高约 16 MP 及最多 16 张参考。按模型说明、版本、文件和实际工作流区分 [H3 音视频](https://huggingface.co/MiniMaxAI/MiniMax-H3)、P-H3-Image 和原生图片。例如 [Stillroom H3](https://civitai.red/api/v1/models/3027217) 虽然文件名带 `h3_image`，版本说明用 FL2VA 视频 VAE 取首帧。普通格式转换、加速器和工作流不计为新的成人微调。

## 图片候选的证据

### 通用成人与角色一致性

**1. [Mystic XXX H3i v1](https://civitai.red/api/v1/model-versions/3512542)**，alcaitiff，12 月 11 日发布，171 MiB，文件 `3428369`，版本 1,356 次下载、116 赞。与视频 Mystic V5 同作者，权重不同。[作者](https://civitai.red/api/v1/models/3080739) 明说是实验版。更有价值的是版本 API 中的 `images[].meta.comfy`。

- 10 份图都指向原版 pruned INT8 ConvRot。9 份有两路采样，共用条件、初始潜变量和种子，区别为是否加载 Mystic。两路使用 8 步、Euler/simple、CFG 1，9 份均为 seed 46。工作流的尺寸选择器是 16 MP，展示时每路缩到 0.5 MP 再拼图。缩略图尺寸不能拿来估计真实生成速度。
- 这 9 份没有参考图输入，文本编码器为 NVFP4 AWQ。没有证据表明它能保脸、适合低分辨率或已在 M4 上加速。[按版本查询的成人画廊](https://civitai.red/api/v1/images?modelVersionId=3512542&limit=100&nsfw=true&sort=Newest) 当时返回 58 条，3 个账号，52 条来自作者。作品数不能当独立测试数。

**2. [Reference Fidelity E10](https://civitai.red/api/v1/model-versions/3502897)**，142 MiB，文件 `3415925`，2,169 次下载、97 赞。它改善编辑中的外观保持，单独不承担成人场景能力。[训练记录](https://huggingface.co/banyenbkk/H3_Image_Reference_Fidelity) 为 50 位成年对象、292 对改图数据、0.5 MP、rank 16。[作者的咖啡馆对照](https://huggingface.co/banyenbkk/H3_Image_Reference_Fidelity/blob/main/cafe_insertion.png) 中，原版漏掉紫色挂绳，E10 保留了挂绳、发夹和肩带，人物从站姿改为坐姿。[转面示例](https://huggingface.co/banyenbkk/H3_Image_Reference_Fidelity/blob/main/character_sheets.png) 也说明需要关注不想保留的道具。均为作者挑选的案例。作者在 [Red 说明](https://civitai.red/api/v1/models/3074253) 中提到 4 MP 试验和 16 MP 身份减弱的观察，另列出换人工作流可能无益、叠加其他 LoRA 效果不确定。适合改场景，需另测换装是否被原衣着牵制。

**3. [binyua / binyuan Edit V2](https://civitai.red/api/v1/model-versions/3489707)**，19.54 GiB，文件 `3399207`，365 次下载、23 赞。作者目标是半身到半身换装并维持人物，承认姿势仍可能失败。10 份样例元数据有 8 份用原版加训练中的编辑 LoRA，另 2 份才看见发布版 V2 与原版并列加载，且使用另一文本编码器。不能把整组表现都归到下载文件。[同一模型下](https://civitai.red/api/v1/models/3053265) 的普通 V2 为 `3480426`，[12 月 8 日 V4](https://civitai.red/api/v1/model-versions/3507733) 侧重摄影感，归在旧 H3。没有依据把它称为 Edit V4。

### 其他图片 checkpoint

| 条目 | 为什么不优先 |
| --- | --- |
| [Dark Beast 7X REF2i](https://civitai.red/api/v1/models/2242173) | [版本 3490415](https://civitai.red/api/v1/model-versions/3490415) 有永久付费标记。作者的参考流程含 Krea 2 底图、H3 双图和 SeedVR2。接口 10 份样例的资源均指向 [Krea 2 版本 3423456](https://civitai.red/api/v1/model-versions/3423456)，无法单独确认 7X 贡献。[画廊](https://civitai.red/api/v1/images?modelVersionId=3490415&limit=100&nsfw=true&sort=Newest) 前 100 条有 99 条来自作者。不建议根据跨底模总下载量付费 |
| [FineView H3I 0Day](https://civitai.red/api/v1/models/3045885) | 虽有 BF16、INT8、FP8、W4A8 及历史下载，作者仍标协议待审。[版本 3462729](https://civitai.red/api/v1/model-versions/3462729) 当前为 `usageControl=Generation`，即[只限站内生成](https://github.com/civitai/civitai/blob/4cb6b652b107ef054cc5ad5c954043f0f184a3df/src/server/controllers/__tests__/model-version.controller.generation-only.test.ts#L67-L73)。排除本地接入 |
| [FinalCut](https://civitai.red/api/v1/models/3065831) | 偏暖色温的电影风格，911 次版本下载。缺乏通用成人和身份编辑证据，站点没有 Rent |
| [官方包](https://civitai.red/api/v1/models/3045541)、[INT8/6/4](https://civitai.red/api/v1/models/3045867)、[Exact-adaLN](https://civitai.red/api/v1/models/3057968)、[GGUF 等量化](https://civitai.red/api/v1/models/3045918) | 补齐精确分类的另外四个 checkpoint。用于底模或存储格式比较。两个标 INT8 的 DiT 哈希不同，不应混作同一组测试 |

### 专项 LoRA

| 版本 | 版本下载 | 适用性 |
| --- | ---: | --- |
| [Natural Breasts v3](https://civitai.red/models/3052751?modelVersionId=3502874) | 1,236 | 局部形态首选。作者披露 4,055 张照片，含 914 张着装反例，局部掩码避开脸部。适合检查普通着装是否仍符合要求。样例为 FP8、7 步，未证明 Mac INT8 等效 |
| [Female Anatomy v2](https://civitai.red/models/3062815?modelVersionId=3490230) | 5,835 | 作者建议至少 8 MP、优先 16 MP。更适合离线高分辨率资产 |
| [Real Pussy v2](https://civitai.red/models/3054468?modelVersionId=3481871) | 6,194 | 专项细节，作者示例依赖特定采样器和很大画布。两步示例不能代表在线性能 |
| [BFS H3 I. Multi Char. Swap](https://civitai.red/models/2027766?modelVersionId=3479493) | 3,995 | 专门替换虚构角色时再比较。部分工作流含定制节点及其他 LoRA。[Comfy 官方模板](https://docs.comfy.org/tutorials/image/minimax/minimax-h3-image) 用的是另一款 [akatz-ai 适配器](https://huggingface.co/akatz-ai/MiniMax-H3-Image-Character-Swap-LoRA)，要检查源服饰是否被替换 |
| [Candid Amateur iPhone](https://civitai.red/models/3012015?modelVersionId=3492213) | 2,139 | 可试聊天随拍风格。页面的 8 帧人脸相似度数字属于 Krea 2，不能作为 H3 证据 |

## 视频选型

现有 [H3 图生视频工作流](../../packages/gen/workflows/minimax-h3-mystic-i2v.json) 是单首帧 FL2VA，含 Mystic V5 与 LightX2V 8 步。Ref2VA 是多参考条件，不能把两者当同一输入契约。已内置 Turbo 的候选先独立比较，否则叠上旧图的加速和风格 LoRA 会混淆结果。

| 单版本 | 版本下载 / 赞 | 适配判断 |
| --- | ---: | --- |
| [Eros Max v1.0](https://civitai.red/api/v1/models/2851079) | 18,113 / 899 | 首选单首帧。选 [文件 3388588](https://civitai.red/api/v1/model-versions/3481735) Hybrid INT8 HQ，21.32 GiB。6 个文件共享版本统计。另有 Ref2VA、raw 和更小量化。[画廊](https://civitai.red/api/v1/images?modelVersionId=3481735&limit=100&nsfw=true&sort=Newest) 前 100 条来自 36 个账号。作者提示常规 LoRA 可能过强，未列 Rent |
| [SilkTie × 10Eros](https://civitai.red/api/v1/models/3061357) | 1,193 / 75 | 多图、对白候选，内置 8 步，INT8 20.96 GiB。站点列 Rent，合入 Eros 后的上游授权需另查。作者动作增益未经独立验证 |
| [TriPRISM TurboFusion](https://civitai.red/api/v1/model-versions/3488344) | 8,277 / 403 | 速度实验候选。5 个文件共享统计，`3398010` 才是 h3tiny17b INT8，约 16 GiB。[作者说明](https://civitai.red/api/v1/models/3019421) 未给本机 MPS 耗时，未列 Rent。不能按体积推算采样加速 |
| [PinkCherry v1.8](https://civitai.red/api/v1/models/2838593) | 7,377 / 275 | 站点列 Rent，有 INT8 和 BF16。作者偏高分辨率与 12 步 Turbo，适合做独立来源的付费服务候选复核，时间成本不占优 |
| [Ultima Level 120](https://civitai.red/api/v1/models/3047487) | 2,585 / 492 | 成人向较明确，缺少可复核的单首帧保真比较，未列 Rent |
| [Hybrid × Ref2VA INT8 HQ](https://civitai.red/api/v1/models/3077842) | 475 / 24 | 12 月 8 日的实验合并，作者明确表示测试有限。先测原 Eros 两分支再判断 |
| [DaSiWa GXS v5 Turbo](https://civitai.red/models/2877206?modelVersionId=3457969)、[Refusion V3](https://civitai.red/models/2900456?modelVersionId=3489233) | 7,362 / 221、452 / 40 | 分别侧重通用画质和 FL2VA 参考增强，可作通用对照，缺少同条件成人质量证据 |

视频 LoRA 中，[Mystic V5](https://civitai.red/models/2856467?modelVersionId=3416478) 为已有控制组，53,781 次版本下载包含两个分支。[HMNSFW V3](https://civitai.red/models/2834417?modelVersionId=3446189) 为 21,263 次，作者给出的 18 步方案不利于本机延迟。[NSFW Unlocked V3.2_B](https://civitai.red/models/2925727?modelVersionId=3497519) 为 10,829 次，作者列明测试版形变问题，且未列 Rent。[Better NSFW Motion](https://civitai.red/models/2344781?modelVersionId=3483325) 的 Sulphur 3 版侧重动作，不宜作为通用底模。以上均不用于原生 H3 Image。

## Mac 上能加速到什么程度

本机 Apple M4 Max、40 核 GPU、128 GiB 统一内存、macOS 27.2.1。核查时共享模型盘约有 147 GiB 可用。**优先用独立 ComfyUI + MPS 验证社区权重；原版速度另用 MLX 比较。** 不改现有 8189，不把 CUDA、M5 或同名视频模型的速度当作依据。

### 可共用的文件

本次把 [Red 原版 3463368](https://civitai.red/api/v1/model-versions/3463368)、[Comfy-Org 元数据](https://huggingface.co/api/models/Comfy-Org/MiniMax-H3-Image?blobs=true) 与 [Anionex 运行时清单](https://github.com/Anionex/h3-image-mlx/blob/31d2ad6b62c1b1f791e635faac114c2416ecf7c4/src/h3_image_mlx/weights.json) 按完整 SHA-256 和字节数核对，三份均一致。下表仅展示前缀。合计 49.29 GB，即 **45.90 GiB**。加入 Mystic 和 E10 两个小文件约 46.21 GiB。另需 tokenizer 和配置，若加 9B 扩写模型还要约 6.84 GiB。文件大小不能推算峰值内存。

| 组件 | Red 文件 ID | GiB | SHA-256 前缀 |
| --- | ---: | ---: | --- |
| `minimax_h3_image_pruned_int8_convrot.safetensors` | 3384493 | 19.54 | `83eb140f1ff9` |
| `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` | 3384497 | 25.28 | `bc2ced0fbea6` |
| `minimax_h3_image_vae_fp16.safetensors` | 3384496 | 1.09 | `d80e9c2e5cfc` |

共享目录见旧 H3 视频权重、视频和音频 VAE 及 Q4_K_M 文本编码器，未见这套图片权重。旧 GGUF 与新加载器的组合未经验证。匿名 HEAD 检查中，Mystic `3428369`、Edit V2 `3399207`、Eros Hybrid `3388588` 返回 401，E10 `3415925` 返回 307。未跟进重定向或用账号下载。版本标记 Download 不能证明匿名或登录后一定能取到。

### 兼容性实查

**Reference Fidelity E10 原文件在两个引擎中的差别可直接从文件头验证。** [作者 HF 文件](https://huggingface.co/banyenbkk/H3_Image_Reference_Fidelity/blob/7672768a1e39058e2c93c28322a8f651ac321200/H3_Image_Fidelity_E10.safetensors) 与 Red 的 SHA-256 记录一致，前缀 `4d4487dddc3b`。本次只用 HTTP Range 读取它与 [INT8 DiT](https://huggingface.co/Comfy-Org/MiniMax-H3-Image/blob/bacff39403ac8e4a4cb6e34d5a130455b3da3bf2/diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors) 的 safetensors 头，遍历键名和形状。

- 按 [ComfyUI 键映射](https://github.com/Comfy-Org/ComfyUI/blob/6e6edc6617abd25c22ee730eee65404aa7dd7236/comfy/lora.py#L196-L206) 和 [up/down 解析](https://github.com/Comfy-Org/ComfyUI/blob/6e6edc6617abd25c22ee730eee65404aa7dd7236/comfy/weight_adapter/lora.py#L160-L174)，**200/200** 组 `lora_unet_…` 键及 rank 16 输入输出形状与原版投影相符。这是静态检查，实际量化加载、MPS 计算及出图有效性仍待验证。
- [Anionex H3 入口](https://github.com/Anionex/h3-image-mlx/blob/31d2ad6b62c1b1f791e635faac114c2416ecf7c4/src/h3_image_mlx/dit.py#L201-L205) 只取一个文件，[逐层查找](https://github.com/Anionex/h3-image-mlx/blob/31d2ad6b62c1b1f791e635faac114c2416ecf7c4/src/h3_image_mlx/core.py#L149-L163) 需要 `diffusion_model.*.lora_A/B.weight`。原样 **0/200** 组匹配，缺 A 会跳过。[离线合并脚本](https://github.com/Anionex/h3-image-mlx/blob/31d2ad6b62c1b1f791e635faac114c2416ecf7c4/scripts/merge_lora_int8.py#L63-L73) 也按 A/B 扫描。不能以能生成图片推断适配器生效。该结论只适用于这份 E10 和所查提交，Mystic 的张量格式未核实。

| 引擎 | 一手证据 | 选型意义 |
| --- | --- | --- |
| [ComfyUI](https://docs.comfy.org/tutorials/image/minimax/minimax-h3-image) + MPS | 需要 0.45.0+，图像模板包 0.11.104+，角色替换模板 0.11.115+。[图片运行时](../../scripts/start-comfyui-idream.cjs#L34-L60) 当前为 0.37.0，提交 `88ab4a06`，Torch 2.14.0。已有 H3 节点处理视频 | 最贴近 Gen 现有工作流。须用隔离版本并接[图片专用条件与 VAE](https://github.com/Comfy-Org/ComfyUI/blob/v0.45.0/comfy_extras/nodes_minimax_h3.py#L711-L748)。现有 [Qwen 常驻节点](../../packages/gen/comfyui_nodes/idream_qwen21/resident.py#L105-L116) 限定架构，无法直接套用 |
| [Anionex h3-image-mlx](https://github.com/Anionex/h3-image-mlx/blob/31d2ad6b62c1b1f791e635faac114c2416ecf7c4/BENCHMARKS.md) | M4 Pro 28 GiB 虚拟机，流式 INT8，1024²、6 步，3 次中位 101.56 秒。M5 Pro 常驻 W8A8 的 18.93 秒是另一平台 | 适合共用同一原版文件比较 MLX 与 MPS。不可把 M5 数字外推。自定义 INT8 还要检查[量化布局](https://github.com/Anionex/h3-image-mlx/blob/31d2ad6b62c1b1f791e635faac114c2416ecf7c4/src/h3_image_mlx/core.py#L247-L270) |
| [Phosphene 图片 MLX 8-bit](https://huggingface.co/Mrbizarro/MiniMax-H3-Image-MLX-8bit) | 作者在 M4 Max 64 GB 实测，4 MP 含模型加载，文生图 119 秒、单参考 277–291 秒、双参考 493 秒，峰值 27.5–29.3 GB。16 MP 文生图 513 秒 | 同芯片下参考图成本值得重视。专用转换权重，不能推算 Red LoRA 或本机约 1 MP 热态时延 |
| [Phosphene 视频](https://github.com/mrbizarro/Phosphene) | 作者在 M4 Max 64 GB 报告 H3 快草稿 640×384 为 118 秒，超快草稿 512×288 为 81 秒，5 秒 Standard Fast 表列 340 秒 | 值得跟踪低分辨率预览。没有 Eros Hybrid 原文件、同画布、同音频条件下的证据 |
| [mmh3 Metal](https://github.com/mmh3-org/mmh3/blob/63594b5070ac7a83403418362c759aab006e207f/docs/metal.md) 与 [Draw Things](https://drawthings.ai/downloads/) | [mmh3 图片说明](https://github.com/mmh3-org/mmh3/blob/63594b5070ac7a83403418362c759aab006e207f/docs/image.md) 的小图可先采样到 4 MP 再缩小。Draw Things 26.1123.0 支持 H3 Image，已有 [LoRA 导入测试](https://github.com/drawthingsai/draw-things-community/blob/1e45a9dc213d5b8099e2e5bad14362b9a34fd009/Libraries/ModelOp/Tests/MiniMaxH3LoRATests.swift#L168-L219) | 要记录内部采样尺寸。本机 Draw Things 26.0910.1 较旧，[现有后端](../../packages/gen/src/backend/drawthings.ts#L57-L91) 不支持多参考，暂不优先 |

## 与 iDream 的比较及验证顺序

[现行图片配置](../../packages/gen/workflows/redcraft-qw21t.json) 和[发布脚本](../../db/sql/2026-12-12-omni-step-cache-default.sql) 已是 Omni INT8、8 步、EasyCache 0.2。开发库只读核对默认 v10 → `redcraft-qw21t@5`。旧路由名和 [12 月 10 日评估](IMAGE_VIDEO_MODEL_SWITCH_DECISION_2026-12-10.md) 的 RedCraft 基线会误导今天的比较。现用配置没有开放任意 LoRA。新增 H3 需要独立工作流与资源绑定。

| 本地既有记录 | 原生或传输耗时 | 口径 |
| --- | ---: | --- |
| [Omni 默认文生图 / 单参考](OMNI_VS_REDCRAFT_NSFW_AB_2026-12-11.md#L107-L121) | 34.6 / 46.4 秒 | 832×1024，预热原生中位，各 4 例 |
| [Omni 单源编辑 / 双参考身份 / 场景加身份](OMNI_VS_REDCRAFT_NSFW_AB_2026-12-11.md#L89-L98) | 70.6 / 106.1 / 103.9 秒 | 正式编辑流程各 1 例，默认 832×1216。场景加身份已有换人成功单例 |
| [视频工作流](../../packages/gen/README.md#L317-L325) | 11 月 29 日 H3 Mystic V5 为 986.958 秒，LTX 2.5 为 198.410 和 202.681 秒 | 开发库成功传输历史，H3 512²、LTX 448×768，条件不同。另见 [LTX 原生记录](REDGRAFT_LTX25_480P_VALIDATION_2026-10-05.md)。当前 LTX 默认，H3 仅显式配置且禁用 |

图片时间未含 Main 交付。视频记录对应 `cmx1358q3004eq4l7qhmi67my`、`cmx1mzwv8002mmzl71qu0m2mt`、`cmx1mbheb000asyl7sgut648g`。不能用不同引擎、分辨率和冷热状态的数字计算速度比。

建议按以下顺序消除不确定性，先确认适用授权。

1. 用独立 ComfyUI 的原版 INT8 与 Omni 对照。默认画布 832×1024，编辑 832×1216，另做 4 MP 离线档。记录真实采样尺寸、冷启动、热态、内存峰值、换页和与 Chat 共驻情况。MLX 速度比较只换引擎，固定三份核心权重。
2. 对同一组虚构成年角色，先比较原版与 E10 的换景、动作，再比较 Edit V2 换装。在[双参考身份](../../packages/gen/workflows/qwen-image-edit-multi-identity.json#L224-L249)和[场景加身份](../../packages/gen/workflows/qwen-image-edit-multi-reference.json#L242-L264)中分别标注角色、服饰、姿态和场景的来源。检查源脸残留、道具误保留、衣着串用和错人。
3. 成人向质量用获准的既有评测集另行盲评。固定参考图、最终提示、种子集合和采样条件，每次只改一项。原版六步与作者八步配方分开报，另做同八步的 LoRA 开关对照。至少两名角色、每人三种子作为初筛，记录所有失败，不凭精选图下结论。
4. 看每张可交付作品的总时间，包括失败与重试。若 H3 只在高分辨率领先，优先运营离线资产。只有同尺寸的身份保持、指令遵循、合格率和等待时间一起支持时，再讨论默认切换。视频另用同首帧、约 5 秒、同音频要求比较动作、脸部漂移与音画同步。

## 上线条件与证据边界

- [Civitai 权限定义](https://github.com/civitai/civitai/blob/4cb6b652b107ef054cc5ad5c954043f0f184a3df/src/shared/constants/model-license-terms.constants.ts#L20-L37) 区分出售生成图、站内生成和第三方收费生成服务。后者看 `Rent`。原版、Mystic H3i、E10 和 Edit V2 页面均列 Rent。上游权利还要单独核实，例如 [AiAngelH3](https://civitai.red/api/v1/models/2940108) 虽列 Rent，作者正文却明确沿用 Eros 的站外收费限制。
- [H3 Image 社区许可](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE) 第 I、IV、V 节及附件 A 排除美国、英国、欧盟、韩国，涉及运行和输出展示。向第三方提供托管服务本身就要求 [MiniMax 事先书面授权](https://platform.minimax.io/console/license)，年化收入超过 100 万美元是另一个独立条件。[视频许可](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE) 的商业条款另列年收入超过 2,000 万美元的门槛。两者均涉及地域和商业界面标识。
- [Civitai 条款 §8.9](https://civitai.red/content/tos) 明确站外使用 H3 Image 受原协议约束。社区对内容能力的宣传不能替代许可，另须遵守用途、保护措施及公开披露要求。未核对 iDream 是否已取得单独授权，也未从时区推断部署地点。

本机证据目录为 `.scratch/h3-red-20261212/`。其中 `verified-versions.csv` 含 43 个版本的 81 个权重文件记录、权限、SHA-256 和来源，`audit.json` 记录目录、样例与静态检查结果，`sources/` 保存接口和引擎证据。统计取模型详情中的相应版本，未用跨版本总量。过滤后的画廊只反映该次查询的发帖分布。权重哈希是平台清单交叉核对，未对完整文件重新计算。
