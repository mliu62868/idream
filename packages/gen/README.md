# @idream/gen

Generation Service — image + video. Slow async workers: payload self-contained,
write blob only, no DB authority. Image/video attempts persist one durable
terminal record and enqueue it to Main's BullMQ relay. Character Preview is an
ordinary `ai.image.generate` Attempt with a Main-owned source projection.

## Playwright-managed workers

Main's Playwright configuration runs Gen's real image and video pipelines from
source (`packages/main/src/e2e/start-playwright-gen-worker.ts image|video`) plus
one Main-side `gen-finalizer` process, in addition to its four URL services.
The image worker consumes `ai.image.generate` jobs, including Character
Preview, from the run-scoped Redis/BullMQ namespace. Main keeps its production
profile pins (runner `comfyui`), so the workers run with the `backend` adapter
while provider I/O uses `createMockGenProviders()`. Because the workers have no
HTTP ports, Playwright waits for their stdout readiness records and stops them
with graceful `SIGTERM`. The harness explicitly pins the higher-priority
`GEN_*` variables so Gen cannot inherit `packages/gen/.env` Redis or provider
authority. Image/video jobs resume a persisted terminal record before invoking
their provider, so interrupted relay admission cannot repeat expensive
generation. Main outages retry only the independent relay row; the finalizer
projects all image/video outcomes from the same terminal record authority.

## Backend abstraction (`GEN_IMAGE_PROVIDER=backend`)

The `backend` adapter in `providers.image` (see `src/providers.ts`) executes
released workflows directly on a local generation backend:

- **`GenBackend`** (`src/backend/types.ts`) — a small `submit`/`poll`/`health`
  contract implemented per backend kind: `ComfyUIBackend` (`src/backend/comfyui.ts`,
  drives ComfyUI's native `/prompt` → `/history` → `/view` HTTP API) and
  `DrawThingsBackend` (`src/backend/drawthings.ts`, shells out to the official
  `draw-things-cli`).
- **Workflow descriptors** (`src/backend/workflow.ts`, JSON files under
  `packages/gen/workflows/`) are discriminated by backend kind. ComfyUI
  workflows declare an `apiPrompt` graph; CLI workflows declare backend config.
  All workflows expose named input slots (`prompt`, `width`, `height`, `seed`,
  `steps`, ...), bound to either a `{nodeId, field}` or a CLI `argFlag`. Adding
  a new model is "drop a descriptor JSON," not "write new wiring code."
- **`BackendRegistry`** (`src/backend/registry.ts`) loads every descriptor from
  `GEN_WORKFLOW_DIR`, indexes them by `modelId`, and resolves each to its
  backend instance.
- **`BackendImageModel`** (`src/backend/backend-image-model.ts`) is the
  `ImageModel` adapter: it resolves `input.model` through the registry, maps
  `orientation`/`controls` to slot values, and loops submit→poll once per
  requested image.

### Pointing at a local ComfyUI

Set `COMFYUI_IMAGE_API_URL` (default `http://127.0.0.1:8189`) and
`COMFYUI_VIDEO_API_URL` (default `http://127.0.0.1:8188`) to the isolated native
image and RedGraft/LTX APIs. `COMFYUI_H3_API_URL` defaults to
`http://127.0.0.1:8190` for MiniMax H3. `bun run comfyui:start` starts image with
PyTorch attention and RedGraft/LTX with model-scoped MPSGraph attention and split fallback.
The H3 runner (exact PyTorch SDPA) starts only with `COMFYUI_ENABLE_H3=1`; since
2026-11-29 H3 is explicit-only and its profile is published disabled. Set `GEN_IMAGE_PROVIDER=backend` to route `providers.image`
through it. `GEN_WORKFLOW_DIR` defaults to
`packages/gen/workflows` (repo-root relative); the smoke script below resolves
it explicitly so it works regardless of cwd.

The active Qwen image graphs load a fresh standalone CLIP for each prompt.
Once every positive, negative, and reference branch has materialized
conditioning, `IDreamUnloadOffDeviceModels` destroys that CLIP owner while
leaving the diffusion model and VAE available to the sampler and decoder.
Fresh loaders are deliberately non-cacheable so a later prompt never observes
the destroyed owner.

#### FP8 on Apple Silicon (MPS)

PyTorch MPS has no native Float8 dtype. The runner needs the
[ComfyUI-AppleSilicon-FP8](https://github.com/pawel-mazurkiewicz/ComfyUI-AppleSilicon-FP8)
custom node in `custom_nodes/` — it re-applies its runtime patches on every
ComfyUI startup, so a ComfyUI upgrade needs **no re-patching**. Do NOT install
the older `fp4-fp8-for-torch-mps` pip package alongside it; both patch the
same MPS ops and stack unpredictably.

After every ComfyUI upgrade (then `bun run comfyui:restart`):

```bash
cd packages/gen && bun run preflight
```

`preflight` hard-checks the node directory (via `COMFYUI_ROOT`, or the legacy
`COMFYUI_VENV_PYTHON` layout when no root is set), model
visibility, every RedCraft image route's diffusion / ConvRot INT8 encoder /
TextureFix VAE SHA-256, and every production video recipe's pinned model SHA-256
against the bytes under `COMFYUI_MODEL_ROOT`. For Qwen edits it also proves
that the local image listener resolves each model uniquely from that root;
run the probe on the ComfyUI host. `smoke:backend` requires an explicit
model. If a supported route fails after an upgrade, update the node
itself and restart:

```bash
git -C "<comfyui>/custom_nodes/ComfyUI-AppleSilicon-FP8" pull
```

Per-patch status is logged at startup — inspect with
`pm2 logs comfyui-video comfyui-image --nostream | grep AppleSilicon-FP8`. A venv rebuild
(major ComfyUI Desktop upgrade) keeps the node but may drop its pip deps;
reinstall with the venv python: `pip install -r <node dir>/requirements.txt`.

### Qwen image routes

All active image-generation profiles use one Qwen 2.1 Uncensored Omni checkpoint.
The input contracts remain separate: `redcraft-qw21t@4` handles text and an
optional reference, `qwen-image-edit-img2img@7` handles one source,
`qwen-image-edit-multi-identity@8` handles identity plus identity/look, and
`qwen-image-edit-multi-reference@9` handles identity plus source. Their model
route IDs are `redcraft-qw21t`, `redcraft-image-edit`, `redcraft-multi-identity`
and `redcraft-multi-reference`; these identify workflows, not different weights.
Profiles must pin the matching descriptor key and version.

The dispatch contract preserves published reference weights through 10.
Current Qwen graphs bind references by their semantic role and frozen order;
their image slots do not apply this numeric weight to selection or
conditioning. A preserved weight is not evidence of weighted identity
fidelity; qualify any future workflow that actually applies it separately.

Krea text-to-image and Identity Edit routes are retired. Their descriptors,
Draw Things patches, smoke controls, and benchmark entry point have been
removed. The database retirement script is
[`2026-10-04-retire-krea-image-profiles.sql`](../../db/sql/2026-10-04-retire-krea-image-profiles.sql);
it rebinds published presets to Qwen and archives old profiles while preserving
historical attempt and billing records. Old Krea diffusion weights and Identity Edit LoRA have been deleted,
including their retirement archive. Draw Things Krea registrations are removed.

### Pointing at Draw Things

Install the official `draw-things-cli`, set `DRAWTHINGS_CLI` when it is not on
`PATH`, and select `pornmaster-zimage-drawthings-txt2img` on a model profile.
On macOS the CLI automatically reuses the Draw Things app model directory;
`DRAWTHINGS_MODELS_DIR` overrides it. Worker generations are offline by default
(`DRAWTHINGS_OFFLINE=true`) so missing models fail instead of downloading at
request time.

The host defaults to one image worker, and `gen-video` takes one job at a time so
a queued video stays out of the lease race and an image waits behind only the video
already running. Image and video backend calls also share
`GEN_ACCELERATOR_LOCK_PATH`, so separate ComfyUI processes cannot execute large
MPS jobs concurrently on the same unified-memory GPU. Bun holds an OS `flock`
on one permanent inode for the full submit/poll window; closing the descriptor
or a worker crash releases the lock. File contents are diagnostic metadata,
not ownership authority. Never unlink or replace this file while any worker
or benchmark using it is alive.

The previous existence/PID/mtime lease and this native lease cannot run together:
the old stale-owner reclaimer can unlink the new worker's held inode.
For this protocol upgrade, use `bun run pm2:stop` to drain and stop both
`gen-image` and `gen-video`, then the matching `pm2:start` or
`pm2:start:production` wrapper to start the new source. Do not roll or reload
one worker at a time. An old unlocked file can stay in place. Native loading
fails closed; there is no existence-lock fallback. Darwin uses libSystem;
Linux currently requires the glibc `libc.so.6` / `__errno_location` ABI. The
native multiprocess/crash regression has passed on macOS; run that regression
on the actual Linux target before qualifying its deployment.

```bash
cd packages/gen
GEN_IMAGE_PROVIDER=backend \
  DRAWTHINGS_CLI=/opt/homebrew/bin/draw-things-cli \
  bun run smoke:backend -- \
  --model pornmaster-zimage-drawthings \
  --out /tmp/drawthings-smoke.png
```

### Running the backend smoke

All four image graphs use the same Qwen-Image-2.1-Uncensored-Omni INT8 ConvRot
checkpoint with its eight-step Turbo LoRA merged at load, the ConvRot INT8
Qwen3-VL encoder on MPS and the TextureFix BF16 VAE. Their fixed recipe is eight
steps, `euler/simple`, CFG 1 and `ModelSamplingFlux` (max 0.6935, base 0.5 at the
1024×1024 reference grid), the author's ComfyUI Turbo recipe.
`IDreamQwen21VAELoader` retains the model-scoped `torch.cat` temporal-padding
correction for MPS reference latents. Source-image and identity-reference slots
retain their distinct roles and ordering; references are never silently dropped.

### Default Qwen 2.1 Uncensored Omni

Product decision 2026-12-12: Omni replaces RedCraft 3.0 / FineView QW21 Fixed on
every Qwen 2.1 image route. The route keys (`profile_image_default_v1`,
`redcraft-qw21t`, `redcraft-image-edit`, `redcraft-multi-reference`,
`redcraft-multi-identity` and the `qwen-image-edit-*` workflow keys) are
unchanged so historical Jobs keep resolving; only weights, recipe and workflow
pins changed (redcraft-qw21t v4, img2img v7, multi-identity v8, multi-reference
v9). `profile_image_default_v1` provides text-to-image, single-reference
Character generation and source-only edits with a batch limit of four; the edit
and identity profiles keep their pricing and access policy. The default canvas
remains 832×1024.

Fresh databases use seed; existing databases publish immutable new versions with
[`2026-12-12-omni-default-image-model.sql`](../../db/sql/2026-12-12-omni-default-image-model.sql)
after quiescing admission and workers through the repository PM2 wrapper. The
cutover refuses pending Qwen image work and drifted RedCraft rows, archives the
RedCraft rows and leaves historical Jobs, Attempts, delivered assets and ledger
entries unchanged.

This binds civitai model3034876/version3448331/file3352482 (also published at
`chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized`), installed as
`diffusion_models/chatrlabs_omni_qw21_step90000_int8_convrot.safetensors`:
SHA256 `90ad49ec21d9477f8ae4f976ba9a9a5d97b8c4248b813eae2cc214a2f50f490e`, and
`loras/chatrlabs-omni-turbo-8step-fp32.safetensors` from
`chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1`:
SHA256 `77e8863bed85e7baebd31e242810a708e11071674e42b7c21b0ff9c88cd94b43`.
`IDreamQwen21ResidentWeights` materializes the INT8 weights once as BF16 and
merges the LoRA update (`B @ A`, FP32 sum then BF16) into the same tensors, so
sampling has no adapter overhead. Comfy's `LoraLoaderModelOnly` cannot follow
the resident node (its merge path requantizes). If memory is short and
residency is skipped, the same LoRA is applied per step as an unmerged residual.
Keep enough unified memory for the roughly 13.3 GiB resident diffusion model
and its cached INT8 source, encoder, activations and VAE.

Resident Qwen graphs also keep one complete, lossless prefix KV entry across
requests. Repeating the exact prompt/reference/geometry can reuse it with a
different seed; changed inputs, model options or weights invalidate it. A real
model unload frees the entry. The measured 1 MP references add roughly 2.1 GiB
of retained unified memory. First requests and new prompts do not receive this
cache-hit benefit. See the [M4 optimization comparison](../../docs/research/REDCRAFT_M4_OPTIMIZATION_2026-10-16.md)
for the residency and cache mechanics.

Preflight pins diffusion/LoRA/encoder/VAE bytes and required runtime nodes.
Smoke uses the descriptor's eight-step default unless `--steps` is supplied:

```bash
bun run --filter @idream/gen smoke:backend --model redcraft-qw21t --out /tmp/omni-text.png
bun run --filter @idream/gen smoke:backend --model redcraft-qw21t --ref /absolute/path/adult-reference.png --ref-role identity_anchor --out /tmp/omni-edit.png
```

### Fast preview (four-step)

`profile_image_fast_v1` runs `omni-qw21-turbo4@1`: the same checkpoint, encoder,
VAE and recipe as the default text route with the four-step Turbo LoRA
(`loras/chatrlabs-omni-turbo-4step-fp32.safetensors`, SHA256
`9d46f2cfcf01d6980017b72e2ea11ab6ca937cd9495cb9185665e352fba543fc`) merged
instead and four steps. It is text-to-image only, costs half the default
(`costMultiplier` 0.5) and is `explicitOnly`: listed in the generator after the
default, never picked by automatic, Character-bootstrap or recommended-route
selection. It takes about half the default's time with visibly softer skin
texture and lower contrast. Existing databases add it with
[`2026-12-12-omni-fast-preview-profile.sql`](../../db/sql/2026-12-12-omni-fast-preview-profile.sql)
after the Omni cutover. Switching between the two routes rebuilds the resident
weights with the other LoRA (about 3 s); only one resident copy is kept.

The [Omni versus RedCraft comparison](../../docs/research/OMNI_VS_REDCRAFT_NSFW_AB_2026-12-11.md)
found clearly better adult anatomy, realism and prompt adherence with similar
identity retention (8 pairs, single reviewer), and per-step parity once the LoRA
is merged; the default costs about 15 s more per text-to-image (8 versus 6
steps). Earlier RedCraft, REDQW21 and Viggle records remain historical evidence.

The image PM2 definition pins Python from its Qwen21 installation;
`bun run comfyui:restart` reloads that definition. Earlier REDQW21/Viggle
implementation and timing records remain historical evidence, not current
runtime configuration. See [the previous implementation record](../../docs/research/QWEN21_MAC_ACCELERATION_IMPLEMENTATION_2026-10-01.md).

Excluded content is expressed as positive instructions.
Source edits use the requested output dimensions; identity and look references
are bounded to approximately 1 MP while preserving their aspect ratios.
The controlled local probe preserved source framing and applied the requested
edit, but source-plus-identity editing retained much of the source face even
at 16 steps / CFG 2. This route is not yet qualified for reliable face replacement.

`src/backend/smoke.ts` drives `providers.image.generate()` for the
selected workflow against its live backend, asserts the returned
PNG passes `assertGeneratedImageSanity`, and writes it to a temp path (or
`--out <path>`). It is manual-only — not part of `vitest run` — since it
requires the corresponding real backend:

```bash
cd packages/gen
GEN_IMAGE_PROVIDER=backend \
  COMFYUI_IMAGE_API_URL=http://127.0.0.1:8189 \
  bun run smoke:backend -- \
  --model redcraft-image-edit \
  --ref /absolute/path/to/reference.png \
  --out /tmp/backend-smoke.png
```

Cold-start cost depends on the explicitly selected model. The smoke command has
no implicit model fallback, so an unspecified or archived model cannot be
exercised accidentally.

## Production video backend (`GEN_VIDEO_PROVIDER=backend`)

The production video worker uses the same backend registry and resolves one of
the pinned video descriptors through `BackendVideoModel`. Both routes require
exactly one `source_image` reference. Before blob persistence,
`ffprobe` reads the actual stream envelope and `ffmpeg` fully decodes the file;
the worker rejects corrupt media or output that drifts from its recipe-specific
dimensions, duration, fps, or required audio stream. Missing verification
binaries fail closed.

The checked-in descriptors pin the exact RedGraft LTX 2.5 and MiniMax H3
workflows tested on ComfyUI/MPS:

```dotenv
GEN_VIDEO_PROVIDER=backend
GEN_VIDEO_TIMEOUT_MS=1800000
COMFYUI_VIDEO_API_URL=http://127.0.0.1:8188
COMFYUI_H3_API_URL=http://127.0.0.1:8190
# Optional when the binaries are not on PATH:
# GEN_FFPROBE_BIN=/opt/homebrew/bin/ffprobe
# GEN_FFMPEG_BIN=/opt/homebrew/bin/ffmpeg
```

```text
default model: minimax-h3-mystic-v5-int8-convrot
default workflow: minimax-h3-mystic-i2v (workflow v5, profile v6)
default output: 512x512, 124 frames / 5.167 seconds, 24 fps, MP4 with audio

explicit multi-scene model: redgraft-ltx25-fast2k-int8-convrot
explicit workflow: redgraft-ltx25-i2v
explicit output: 448x768 (7:12 portrait, 480p tier), 121 frames / 5.042 seconds, 24 fps, MP4 with audio
video options: orientation=7:12, quality=preview
input: one published source image
```

Ordinary video requests without a model select `profile_video_redgraft_ltx25_v1`
(product decision 2026-11-29), regardless of operator labels or price ordering.
`profile_video_h3_v1` (v7) is explicit-only and currently published disabled. H3's request contract is the integer value
`seconds=5`, which the worker binds to its native 124-frame grid. Workflow v5 uses
H3 FL2VA INT8 ConvRot, Mystic XXX V5 FL2VA (Civitai version 3416478, file
3309543), and LightX2V Turbo 8-step, both adapter strengths 1. The runner stays
on 8190 with exact SDPA. The immutable recipe pins all six model assets and
the executable graph, including adapter order. Ref2VA weights are not used by
this first-frame I2V contract. Generate exposes RedGraft as an explicit multi-scene
option; sequence requests pin RedGraft and keep their existing options and receipts.

For an existing v4 installation, quiesce admission and finish outstanding H3
work before applying `db/sql/2026-11-02-h3-mystic-v5.sql`. After verifying and
enabling Mystic v5, apply `db/sql/2026-11-02-h3-default-video.sql` to publish v6
with automatic selection enabled. Historical profiles and attempts retain their
pins; neither SQL changes pricing. Deploy matching Main/Admin/Gen source through
the PM2 wrapper. The seed's `not_run` summary is configuration, not live qualification.

Readiness retains separate evidence slots: `VIDEO_GENERATION_PROBE_REPORT` and
`GENERATION_VIDEO_PERSISTENCE_PROBE_REPORT` describe RedGraft;
`VIDEO_H3_GENERATION_PROBE_REPORT` and `GENERATION_VIDEO_H3_PERSISTENCE_PROBE_REPORT`
describe H3. `probe:video` now defaults to H3 and its report slot; use
`--model redgraft-ltx25-i2v` to probe the explicit sequence route.

RedGraft workflow v5 uses `IDreamMPSGraphAttention` in explicit BF16 mode on
both sampling stages. It preserves the 8+3 Euler schedule, CFG 1, current
weights, MLX Q8 Gemma and accelerated Conv VAE. Long compatible attention
shapes use MPSGraph; short or unsupported calls retain the original split
implementation. BF16 accumulation changes pixels and motion details, so this
is a separately qualified recipe, not a bit-exact replacement.

The 8188 PM2 definition pins a separate Torch 2.11 / mps-sdpa 0.2.0 environment
and persistent native extension cache. Comfy source stays on the validated
0.34.2 checkout. Set `COMFYUI_ROOT` and `COMFYUI_VENV_PYTHON` independently in
Gen's environment. Install the exact dependencies from
`comfyui_nodes/idream_mps_attention/requirements.txt` into that video environment.
After draining through the root README's PM2 wrapper, `bun run comfyui:restart:video`
restarts only 8188. Image and H3 retain their separate dependencies.

`db/sql/2026-10-02-redgraft-mpsgraph.sql` publishes immutable profile v6/v7
after admission/worker quiescence. An already active options-v5 becomes active
v7 with the same 3/5-second, portrait/square, preview/standard choices; a
disabled draft remains disabled. Old jobs and profiles retain their pins.
See [the controlled A/B/A, numerical and recovery evidence](../../docs/research/LTX25_MPSGRAPH_IMPLEMENTATION_2026-10-02.md).

`db/sql/2026-10-05-redgraft-480p.sql` publishes the current default as immutable
profile v8/v9 and workflow v5 after admission/worker quiescence. The new 7:12
preview option is 448×768; its standard option is 896×1536. Explicit 2:3 and
1:1 choices retain their previous sizes. Old profiles and job pins remain
unchanged. The single native 448×768 sample took 210.574 seconds of ComfyUI
execution on M4 Max; resource waiting is recorded separately. See
[the 480p validation](../../docs/research/REDGRAFT_LTX25_480P_VALIDATION_2026-10-05.md).

Every checked-in ComfyUI image/video workflow places
`IDreamUnloadOffDeviceModels` after every text/reference conditioning branch
and before the first sampler. The node detaches only models whose load device
differs from the MPS render device, then evicts the active RAM-cache entries
that otherwise keep CPU text-loader outputs alive. Pending diffusion/VAE
consumers retain their own executor references, so sampling and decode continue
without reloading the text encoder mid-render. The launch profiles pin ComfyUI's
RAM-pressure cache (`--cache-ram 10 128`); do not switch them to a different
cache mode without re-running the physical RSS and full-path probes.

Both recipes pin every executable checkpoint, text encoder, VAE, and LTX
upscaler by relative model path plus SHA-256. Set `COMFYUI_MODEL_ROOT` to the
exact model directory used by the target runner. Startup preflight and each
release probe hash the actual bytes from that root; matching filenames are not
sufficient for the launch gate. Every new immutable TerminalRecord also pins
the Gen execution source revision, so a new checker cannot relabel an old run
as current launch evidence.

The shared custom-node configuration loads `comfyui_nodes/idream_ltx25_mps_vae`. Its constructor
hook recognizes the convolutional LTX 2.5 VAE and replaces eligible decoder
Conv3D arithmetic with bounded Conv2D depth sums on MPS. It preserves Comfy's
dynamic weight-loading context and the existing tile/blending rules. CPU/CUDA,
the encoder, and other VAE configurations retain their original operations.
In the prior Torch 2.10 environment, the same captured 121-frame latent
measured 199.88 seconds for stock decode and 32.16 seconds for this plugin,
with a maximum per-frame RGB RMSE of 0.00192. The native Comfy decode node
measured 32.17 seconds; full I2V latency was not remeasured.
See [the VAE replay evidence](../../docs/research/LTX25_VAE_ACCELERATION_2026-10-02.md).

Unless startup receives an explicit `IDREAM_SOURCE_REVISION`, the PM2 wrapper
computes `IDREAM_SOURCE_REVISION` with
`idream_worktree_sha256_v1`. That computed form includes every Git-tracked file
and every non-ignored untracked file, including documentation, so a docs-only
edit invalidates its freshness exactly like a code edit. Explicit immutable
release revisions remain opaque exact-match authority. See
`docs/architecture/10-operations.md` for the drain and reprobe procedure.

Sync the checked-in descriptors into the ComfyUI API workflow directory with:

```bash
bun run sync:comfyui-workflows
```

The 30-minute provider timeout is intentional. On the current M4 Max host, the
executor-bound `0fdf96b06508` evidence snapshot measured MiniMax H3 direct at
667.438 seconds total (565 seconds for 8-step sampling). An earlier isolated
RedGraft product probe took 893.807 seconds end to end for 121 frames. Historical
LTX 2.3 timings remain evidence for old outputs, not an executable route. The
active routes use different resolution/frame contracts and warm/cold states, so
these values are operating baselines rather than a controlled model benchmark.

The PM2 `gen-video` process intentionally runs with `watch: false` in both
development and production. A source-file restart can otherwise interrupt an
in-flight clip after coins were reserved. Main's video stale timeout is 35
minutes, deliberately longer than this provider timeout, and Main does not
quarantine an attempt while a worker still holds its Bull source row, up to six
times that threshold.

### What a runner failure becomes

ComfyUI is ours, so its own record decides an outcome wherever it can. `unknown`
holds a user's coins for operator review, so it is kept for what truly cannot be
established.

| Situation | Outcome |
| --- | --- |
| Runner down when a job reaches it | Waits up to `GEN_COMFYUI_READY_TIMEOUT_MS` before the invocation boundary, outside the device lease; then a safe transport retry |
| `/prompt` connection refused | Definitive and retryable: no prompt can exist |
| Runner restarted, or its queue was cleared, mid-prompt | Definitive and retryable, as soon as two reads find the prompt in neither `/history` nor `/queue` |
| `/history` unreachable | Keeps polling for 3 minutes so the restarted runner can answer |
| Execution budget expired | Cancels the prompt and waits up to 3 minutes under the lease. Finished output is delivered; a stopped prompt is definitive and retryable |
| Prompt still running after cancellation, or the runner stays silent | `unknown` |

Budgets count time the host was awake, so a sleeping machine does not expire a
render. A closed laptop still sleeps during renders, however, despite the lease's
`caffeinate -i`: run workers on a host that stays awake with its lid closed, or
keep the lid open. A run that looks ten times slower is worth checking against
`pmset -g log` before suspecting the code.

Nothing crosses into blob storage with provider metadata. ComfyUI writes the full
prompt and workflow into PNG text chunks and MP4 tags, so the pipeline strips PNG
chunks without touching pixels and the backend remuxes every MP4 (no metadata, moov
first, identical video packets). Copies in the runner's own output directory keep
theirs, and nothing cleans that directory yet.

**Checkpoint format:** use the exact format and bytes pinned by the selected
workflow descriptor and checked by `preflight`. Current image routes pin the
Omni INT8 ConvRot checkpoint and materialize BF16 resident weights (with the merged Turbo LoRA) on MPS. For a route requiring FP8 runtime
handling, follow the MPS patch setup above. Do not convert or rename weights
outside that artifact contract. For offline conversion, distinguish
scaled FP8 (`weight * weight_scale`) from plain FP8; see the dated
[format conversion record](../../docs/superpowers/specs/2026-07-07-image-generation-redesign-design.md#格式转换).
