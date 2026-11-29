import { z } from "zod";
import {
  adminCursorQuerySchema,
  adminCommandRequestSchema,
  adminEntityRefSchema,
  adminIdSchema,
  adminIsoDateTimeSchema,
  adminListResponseSchema,
  adminPrioritySchema,
  adminVerificationStateSchema,
  creativeRunFillSkipSchema,
  creativeRunGroupIdsSchema,
} from "./common";

export const creativeRunRetryFailedCommandRequestSchema = adminCommandRequestSchema;
export const creativeRunAttachIncidentRequestSchema = z.object({
  entityVersion: z.number().int().nonnegative(),
  incidentId: adminIdSchema,
  reason: z.string().trim().min(3).max(2_000),
}).strict();

export const characterRouteEvaluationMatrixSchemaVersion =
  "character-identity-v1";
// SPEC: H3 Mystic is an explicit-only pinned video recipe; RedGraft LTX is the default
// (product decision 2026-11-29: H3 V5 quality unqualified, ~3x slower than LTX).
// INTENT: H3's trained frame grid starts at 124 frames, so the request remains
// the integer five-second contract while output verification uses 124 / 24.
export const minimaxH3VideoProductionRecipe = {
  recipeVersion: 7,
  profileKey: "profile_video_h3_v1",
  modelLabel: "MiniMax H3 Mystic V5",
  runner: "comfyui",
  pipelineModel: "minimax-h3-mystic-v5-int8-convrot",
  workflowKey: "minimax-h3-mystic-i2v",
  workflowVersion: 5,
  sourceModelPath:
    "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors",
  checkpointFilename:
    "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
  mysticLoraFilename: "MysticXXX_MMH3-V5.safetensors",
  turboLoraFilename: "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
  loraStrength: 1,
  textEncoderFilename: "qwen3vl-32B-MiniMax-H3-Q4_K_M.gguf",
  videoVaeFilename: "minimax_h3_video_vae_fp16.safetensors",
  audioVaeFilename: "minimax_h3_audio_vae_fp32.safetensors",
  shiftVideo: 12,
  shiftAudio: 3,
  modelFormat: "safetensors",
  comfyWorkflowId: "4d20caa6-ecab-4c24-8be0-41ef1da93f34",
  comfyWorkflowName: "iDream MiniMax H3 Mystic V5 I2V",
  outputFilenamePrefix: "idream-minimax-h3-mystic",
  durationSeconds: 5,
  expectedDurationSeconds: 124 / 24,
  frameCount: 124,
  fps: 24,
  width: 512,
  height: 512,
  orientation: "1:1",
  outputCount: 1,
  sourceImageCount: 1,
  steps: 8,
  sampler: "euler",
  scheduler: "simple",
  cfgScale: 1,
  workflowGraphSha256:
    "88ac21c2897072152253764287bef05bfb4fb12bacc87ac5d7af42e6b51932af",
  modelAssets: [
    { path: "loras/MysticXXX_MMH3-V5.safetensors", sha256: "4168917daeb6e570a004bc6994f73d091b9f3e887f7e946bd00c0f2f7573e5f3" },
    { path: "loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", sha256: "2339acdf19bfe123f46b971ea35d367a84adb85de43627e1eceafa5a5b2b111e" },
    { path: "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors", sha256: "e889202c41dafb67b10d67b97f0d8541508036a6090af23425a5c2615d03c47a" },
    { path: "text_encoders/qwen3vl-32B-MiniMax-H3-Q4_K_M.gguf", sha256: "1bf75e038c5895b97b6ea16cc1e3d32076254b06ec3df10657650d86dc82279e" },
    { path: "vae/minimax_h3_video_vae_fp16.safetensors", sha256: "7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522" },
    { path: "vae/minimax_h3_audio_vae_fp32.safetensors", sha256: "8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48" },
  ],
  requiredEntitlement: "video_generation",
  concurrencyLimit: 1,
  rolloutPercent: 100,
  explicitSelectionOnly: true,
  capabilities: [
    "video",
    "img2video",
    "referenceImages",
    "stableSeed",
    "audio",
  ],
  evaluatorDimensions: ["artifact", "identity", "intent"],
} as const;

// SPEC: RedGraft is the default video route, including variable video options and sequences.
export const redgraftLtx25VideoProductionRecipe = {
  recipeVersion: 8,
  optionsProfileVersion: 9,
  profileKey: "profile_video_redgraft_ltx25_v1",
  modelLabel: "RedGraft LTX 2.5 Fast 2K",
  runner: "comfyui",
  pipelineModel: "redgraft-ltx25-fast2k-int8-convrot",
  workflowKey: "redgraft-ltx25-i2v",
  workflowVersion: 5,
  sourceModelPath:
    "diffusion_models/redgraftLTX25Fast2K_ltx25RedgraftNSFW.safetensors",
  checkpointFilename:
    "redgraftLTX25Fast2K_ltx25RedgraftNSFW.safetensors",
  modelFormat: "safetensors",
  comfyWorkflowId: "7b4d10fa-cce3-4d8b-a2d7-64b132a5c25d",
  comfyWorkflowName: "iDream RedGraft LTX 2.5 I2V",
  outputFilenamePrefix: "idream-redgraft-ltx25",
  durationSeconds: 5,
  expectedDurationSeconds: 121 / 24,
  frameCount: 121,
  fps: 24,
  width: 448,
  height: 768,
  orientation: "7:12",
  outputCount: 1,
  sourceImageCount: 1,
  steps: 13,
  sampler: "euler",
  scheduler: "manual_sigmas",
  cfgScale: 1,
  workflowGraphSha256:
    "580d16c686623cfb83bd72ad05594deed1caf48824523b8eff87831db4d05217",
  modelAssets: [
    {
      path: "diffusion_models/redgraftLTX25Fast2K_ltx25RedgraftNSFW.safetensors",
      sha256: "ab59bb5e74e76937b55a6876fb23c4b58261e798227eb544f7d8a2934728c882",
    },
    {
      path: "latent_upscale_models/ltx-2.3-spatial-upscaler-x2-1.1.safetensors",
      sha256: "5f416311fa8172b65af67530758964708d29a317b830d689a51143b7f91913ed",
    },
    {
      path: "text_encoders/gemma4-12b-ltx-v1-mlx-q8.safetensors",
      sha256: "dcb072acbec50ea10ca22d3dcc24667f1a85b6788dc6f9ed8e4da4edff8c7790",
    },
    {
      path: "vae/ltx-2.5-audio-vae-bf16.safetensors",
      sha256: "c52733d37f6a7fb7949c3dc0fb468c6cb2169e4d836983a73babb9f0d54837a5",
    },
    {
      path: "vae/ltx-2.5-video-vae-conv-bf16.safetensors",
      sha256: "685b06ee3d9b2039647698fc4ea33175112462fc374e2777312c907897dfce8d",
    },
  ],
  requiredEntitlement: "video_generation",
  concurrencyLimit: 1,
  rolloutPercent: 100,
  explicitSelectionOnly: false,
  capabilities: [
    "video",
    "img2video",
    "referenceImages",
    "stableSeed",
    "audio",
  ],
  evaluatorDimensions: ["artifact", "identity", "intent"],
} as const;

export const characterVideoProductionRecipe =
  redgraftLtx25VideoProductionRecipe;

export const characterVideoProductionRecipes = [
  redgraftLtx25VideoProductionRecipe,
  minimaxH3VideoProductionRecipe,
] as const;

export type CharacterVideoProductionRecipe =
  (typeof characterVideoProductionRecipes)[number];

export type VideoComfyUiModality = "h3" | "video";

// SPEC: H3 跑在独立的 ComfyUI listener 上，其他视频配方共用 video listener。
// INVARIANT: 上线检查和 Today 服务状态共用这一个判定，默认路线换了两边一起跟着换。
export function comfyUiModalityForVideoRecipe(
  recipe: Pick<CharacterVideoProductionRecipe, "workflowKey">,
): VideoComfyUiModality {
  return recipe.workflowKey === minimaxH3VideoProductionRecipe.workflowKey ? "h3" : "video";
}

export function characterVideoProductionRecipeForWorkflow(
  workflowKey: string,
): CharacterVideoProductionRecipe | null {
  return characterVideoProductionRecipes.find(
    (recipe) => recipe.workflowKey === workflowKey,
  ) ?? null;
}
export const characterRouteEvaluationOutputsPerDirection = 4;
export const characterRouteEvaluationMatrixDirections = [
  {
    id: "eval-front-soft",
    title: "Front portrait, soft light",
    scenePrompt: "Front-facing portrait with a calm expression and clean soft lighting.",
    mood: "calm",
    setting: "neutral studio",
    outfit: "signature everyday outfit",
    camera: "portrait close-up",
    lighting: "soft frontal light",
  },
  {
    id: "eval-three-quarter",
    title: "Three-quarter portrait",
    scenePrompt: "Three-quarter portrait preserving the exact face, hair, and body identity.",
    mood: "warm",
    setting: "quiet interior",
    outfit: "signature everyday outfit",
    camera: "three-quarter medium portrait",
    lighting: "soft window light",
  },
  {
    id: "eval-profile",
    title: "Side profile",
    scenePrompt: "Natural side-profile portrait with the character identity clearly visible.",
    mood: "reflective",
    setting: "minimal interior",
    outfit: "simple fitted outfit",
    camera: "side-profile close-up",
    lighting: "gentle rim light",
  },
  {
    id: "eval-smile",
    title: "Expressive smile",
    scenePrompt: "Warm smiling portrait without changing the character's stable identity.",
    mood: "playful",
    setting: "bright living room",
    outfit: "casual companion look",
    camera: "eye-level medium close-up",
    lighting: "bright natural light",
  },
  {
    id: "eval-low-light",
    title: "Low-light portrait",
    scenePrompt: "Intimate low-light portrait that keeps facial identity and hairstyle stable.",
    mood: "intimate",
    setting: "evening bedroom",
    outfit: "elegant evening look",
    camera: "cinematic close-up",
    lighting: "warm practical low light",
  },
  {
    id: "eval-outdoor",
    title: "Outdoor daylight",
    scenePrompt: "Outdoor daylight portrait preserving the exact canonical identity.",
    mood: "confident",
    setting: "city garden",
    outfit: "daytime street style",
    camera: "waist-up portrait",
    lighting: "open shade daylight",
  },
  {
    id: "eval-seated",
    title: "Seated medium shot",
    scenePrompt: "Relaxed seated medium shot with natural hands and stable body proportions.",
    mood: "comfortable",
    setting: "cozy lounge",
    outfit: "soft casual outfit",
    camera: "seated medium shot",
    lighting: "balanced interior light",
  },
  {
    id: "eval-standing",
    title: "Standing full body",
    scenePrompt: "Standing full-body portrait preserving face, hair, body type, and signature traits.",
    mood: "self-assured",
    setting: "clean apartment",
    outfit: "signature full-body look",
    camera: "full-body portrait",
    lighting: "soft directional light",
  },
  {
    id: "eval-dynamic",
    title: "Natural movement",
    scenePrompt: "A natural walking moment with stable identity and realistic body structure.",
    mood: "lively",
    setting: "sunlit corridor",
    outfit: "casual movement-friendly outfit",
    camera: "dynamic medium-full shot",
    lighting: "directional daylight",
  },
  {
    id: "eval-chat",
    title: "Companion chat moment",
    scenePrompt: "Close companion chat moment with direct eye contact and exact identity preservation.",
    mood: "affectionate",
    setting: "private conversational space",
    outfit: "relaxed companion outfit",
    camera: "chat-ready close-up",
    lighting: "warm flattering light",
  },
] as const;
export const characterRouteEvaluationSampleCount =
  characterRouteEvaluationMatrixDirections.length *
  characterRouteEvaluationOutputsPerDirection;

export function characterRouteEvaluationMatrixKey(style: string) {
  return `${style}-identity-v1`;
}

function isCanonicalCharacterRouteEvaluationMatrix(input: {
  readonly directions?: readonly unknown[];
  readonly outputsPerDirection?: number;
  readonly count: number;
}) {
  return input.count === characterRouteEvaluationSampleCount &&
    input.outputsPerDirection === characterRouteEvaluationOutputsPerDirection &&
    JSON.stringify(input.directions) ===
      JSON.stringify(characterRouteEvaluationMatrixDirections);
}

function characterVideoRunValidationIssues(input: {
  readonly purpose: string;
  readonly profileId: string;
  readonly referenceAssetIds: readonly string[];
  readonly count: number;
  readonly orientation?: string;
  readonly directions?: readonly unknown[];
  readonly outputsPerDirection?: number;
}) {
  const isSingleVideo = input.purpose === "character_video";
  const isVideoPack = input.purpose === "character_library_video_pack";
  if (!isSingleVideo && !isVideoPack) return [];
  const issues: Array<{
    readonly path: readonly string[];
    readonly message: string;
  }> = [];
  // Historical receipts must still parse after a default changes. New runs
  // independently require the current default at Main admission.
  const recipe = characterVideoProductionRecipes.find((candidate) => candidate.profileKey === input.profileId);
  if (!recipe) {
    issues.push({
      path: ["profileId"],
      message: "Character video production must use the pinned production video profile",
    });
    return issues;
  }
  if (isSingleVideo) {
    if (input.referenceAssetIds.length !== recipe.sourceImageCount) {
      issues.push({
        path: ["referenceAssetIds"],
        message: "Character video production requires exactly one source image",
      });
    }
    if (input.count !== recipe.outputCount) {
      issues.push({
        path: ["count"],
        message: "Character video production creates exactly one clip per Run",
      });
    }
    if (input.directions || input.outputsPerDirection !== undefined) {
      issues.push({
        path: ["directions"],
        message: "Character video production does not support image direction fan-out",
      });
    }
  } else {
    if (input.referenceAssetIds.length < 1 || input.referenceAssetIds.length > 10) {
      issues.push({
        path: ["referenceAssetIds"],
        message: "Character library video packs require between 1 and 10 source images",
      });
    }
    if (input.count !== input.referenceAssetIds.length) {
      issues.push({
        path: ["count"],
        message: "Character library video pack count must equal the number of source images",
      });
    }
    if (input.directions && input.directions.length !== input.referenceAssetIds.length) {
      issues.push({
        path: ["directions"],
        message: "Video pack directions, when provided, must match the source image count",
      });
    }
    if (input.outputsPerDirection !== undefined && input.outputsPerDirection !== 1) {
      issues.push({
        path: ["outputsPerDirection"],
        message: "Video packs produce one clip per source image",
      });
    }
  }
  if (
    input.orientation !== undefined &&
    input.orientation !== recipe.orientation
  ) {
    issues.push({
      path: ["orientation"],
      message: `Character video production requires the ${recipe.orientation} production envelope`,
    });
  }
  return issues;
}

export const creativeRunPurposeSchema = z.enum([
  "character_cover",
  "character_hero",
  "character_chat",
  "character_video",
  "character_library_image_pack",
  "character_library_video_pack",
  "feed",
  "homepage",
  "seo",
  "template_cover",
  "campaign",
  "model_eval",
  "identity_calibration",
]);

export const creativeRunCreateRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    purpose: creativeRunPurposeSchema,
    targetType: z.enum(["character", "route_page", "campaign", "template", "none"]),
    targetId: adminIdSchema.optional(),
    profileId: adminIdSchema,
    recipeId: adminIdSchema.optional(),
    presetIds: z.array(adminIdSchema).max(12).default([]),
    referenceAssetIds: z.array(adminIdSchema).max(10).default([]),
    bootstrapIdentity: z.boolean().default(false),
    fillMissing: z.literal(true).optional(),
    orientation: z.string().trim().min(1).max(20).optional(),
    count: z.number().int().min(1).max(40).default(4),
    runCount: z.union([z.literal(2), z.literal(4)]).optional(),
    brief: z.string().trim().min(1).max(2_000),
    negativePrompt: z.string().trim().max(2_000).optional(),
    directions: z.array(z.object({
      id: adminIdSchema,
      title: z.string().trim().min(2).max(80),
      scenePrompt: z.string().trim().min(12).max(1_200),
      mood: z.string().trim().min(1).max(120),
      setting: z.string().trim().min(1).max(120),
      outfit: z.string().trim().min(1).max(120),
      camera: z.string().trim().min(1).max(120),
      lighting: z.string().trim().min(1).max(120),
    }).strict()).min(1).max(12).optional(),
    outputsPerDirection: z.number().int().min(1).max(24).optional(),
    routeEvaluationMatrixKey: z.string().trim().min(1).max(160).optional(),
    identityExperiment: z.object({
      mode: z.enum(["text_to_image", "image_to_image"]),
      negativePrompt: z.string().trim().max(2_000).default(""),
      seedStrategy: z.enum(["random", "locked", "reuse_source"]),
      baseSeed: z.string().trim().min(1).max(200).optional(),
      sourceAssetId: adminIdSchema.optional(),
      strength: z.number().min(0.1).max(1).default(0.65),
    }).strict().optional(),
    consistencyMode: z.enum(["strict", "balanced", "creative"]).default("balanced"),
    dueAt: adminIsoDateTimeSchema.optional(),
    priority: adminPrioritySchema.default("normal"),
    reason: z.string().trim().min(3).max(2_000),
  })
  .strict()
  .superRefine((request, ctx) => {
    // Each explicit placement Run keeps its own single-image source lineage.
    if (request.runCount && (
      request.targetType !== "character" ||
      !["character_cover", "character_hero", "character_chat"].includes(request.purpose) ||
      request.count !== 1 || request.fillMissing || request.bootstrapIdentity || request.directions
    )) {
      ctx.addIssue({ code: "custom", path: ["runCount"], message: "Only explicit single-image Character placements can start multiple Runs" });
    }
    if (request.fillMissing && (
      request.targetType !== "character" ||
      !["character_cover", "character_hero", "character_chat"].includes(request.purpose) ||
      request.count !== 1 || request.bootstrapIdentity ||
      request.referenceAssetIds.length > 0 || request.directions ||
      request.routeEvaluationMatrixKey || request.identityExperiment
    )) {
      ctx.addIssue({
        code: "custom",
        path: ["fillMissing"],
        message: "Fill a missing Character placement with one image, without bootstrap, variants, or source images",
      });
    }
    const characterPurpose = [
      "character_cover",
      "character_hero",
      "character_chat",
      "character_video",
      "character_library_image_pack",
      "character_library_video_pack",
      "identity_calibration",
    ]
      .includes(request.purpose);
    const genericPurpose = ["feed", "homepage", "seo", "template_cover", "campaign"]
      .includes(request.purpose);
    if (request.purpose !== "character_library_video_pack" && request.referenceAssetIds.length > 4) {
      ctx.addIssue({
        code: "custom",
        path: ["referenceAssetIds"],
        message: "At most 4 reference assets are allowed for this Run purpose",
      });
    }
    if (request.targetType !== "none" && !request.targetId) {
      ctx.addIssue({ code: "custom", path: ["targetId"], message: "Target ID is required for this target type" });
    }
    if (request.targetType === "none" && request.targetId) {
      ctx.addIssue({ code: "custom", path: ["targetId"], message: "Target ID must be omitted for a targetless Run" });
    }
    if (characterPurpose && request.targetType !== "character") {
      ctx.addIssue({
        code: "custom",
        path: ["targetType"],
        message: "Character asset purposes must use the dedicated Character target workflow",
      });
    }
    if (genericPurpose && request.targetType !== "none") {
      ctx.addIssue({
        code: "custom",
        path: ["targetType"],
        message: "Generic image Runs must remain targetless until an artifact is reviewed",
      });
    }
    if (!request.directions && request.outputsPerDirection !== undefined) {
      ctx.addIssue({ code: "custom", path: ["outputsPerDirection"], message: "Outputs per direction requires persisted directions" });
    }
    const outputLimit =
      request.purpose === "model_eval"
        ? 40
        : request.purpose === "character_library_image_pack"
          ? 30
          : request.purpose === "character_library_video_pack"
            ? 10
            : 24;
    if (request.count > outputLimit) {
      ctx.addIssue({
        code: "custom",
        path: ["count"],
        message: `A ${request.purpose === "model_eval" ? "model evaluation" : "Creative"} Run cannot exceed ${outputLimit} outputs`,
      });
    }
    if (request.directions && request.directions.length * (request.outputsPerDirection ?? 1) > outputLimit) {
      ctx.addIssue({ code: "custom", path: ["outputsPerDirection"], message: `This Run cannot exceed ${outputLimit} outputs` });
    }
    if (
      request.bootstrapIdentity &&
      (request.targetType !== "character" || request.purpose !== "character_cover")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["bootstrapIdentity"],
        message: "Identity bootstrap is only valid for a Character primary portrait Run",
      });
    }
    if (request.bootstrapIdentity && request.referenceAssetIds.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["referenceAssetIds"],
        message: "Identity bootstrap cannot depend on an existing Character reference",
      });
    }
    for (const issue of characterVideoRunValidationIssues(request)) {
      ctx.addIssue({
        code: "custom",
        path: [...issue.path],
        message: issue.message,
      });
    }
    if (request.targetType !== "character" && request.referenceAssetIds.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["referenceAssetIds"],
        message: "Generic image production is text-to-image only and cannot accept reference assets",
      });
    }
    if (request.purpose === "model_eval" && request.targetType !== "character") {
      ctx.addIssue({
        code: "custom",
        path: ["targetType"],
        message: "Identity route evaluation must pin a Character and its current reference authority",
      });
    }
    if (request.purpose === "model_eval" && request.referenceAssetIds.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["referenceAssetIds"],
        message: "Route evaluation uses only the Character's sealed canonical Reference Set",
      });
    }
    if (
      request.purpose === "model_eval" &&
      !isCanonicalCharacterRouteEvaluationMatrix(request)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["directions"],
        message: "Route evaluation must use the canonical 10-direction, 40-sample matrix",
      });
    }
    if (
      request.purpose === "model_eval" &&
      !request.routeEvaluationMatrixKey
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["routeEvaluationMatrixKey"],
        message: "Route evaluation must pin the canonical matrix key",
      });
    }
    if (
      request.purpose !== "model_eval" &&
      request.routeEvaluationMatrixKey !== undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["routeEvaluationMatrixKey"],
        message: "Only route evaluation Runs may pin a route evaluation matrix key",
      });
    }
    if (request.purpose === "identity_calibration" && !request.identityExperiment) {
      ctx.addIssue({
        code: "custom",
        path: ["identityExperiment"],
        message: "Identity calibration must preserve an immutable experiment snapshot",
      });
    }
    if (request.purpose !== "identity_calibration" && request.identityExperiment) {
      ctx.addIssue({
        code: "custom",
        path: ["identityExperiment"],
        message: "Only identity calibration Runs may include an identity experiment snapshot",
      });
    }
    if (request.purpose === "identity_calibration" && request.referenceAssetIds.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["referenceAssetIds"],
        message: "Identity calibration sources must be pinned through the experiment snapshot",
      });
    }
    if (
      request.identityExperiment?.mode === "text_to_image" &&
      request.identityExperiment.sourceAssetId
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["identityExperiment", "sourceAssetId"],
        message: "Text-to-image calibration cannot include a source image",
      });
    }
    if (
      request.identityExperiment?.mode === "image_to_image" &&
      !request.identityExperiment.sourceAssetId
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["identityExperiment", "sourceAssetId"],
        message: "Image-to-image calibration requires a source image",
      });
    }
    if (
      request.identityExperiment?.seedStrategy === "locked" &&
      !request.identityExperiment.baseSeed
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["identityExperiment", "baseSeed"],
        message: "Locked seed calibration requires a base seed",
      });
    }
    if (
      request.identityExperiment?.seedStrategy === "reuse_source" &&
      request.identityExperiment.mode !== "image_to_image"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["identityExperiment", "seedStrategy"],
        message: "Source seed reuse is only valid for image-to-image calibration",
      });
    }
  });

export const creativeRunCreateResultSchema = z.union([
  z.object({
    batch: z.object({ id: adminIdSchema }).strict(),
    runIds: creativeRunGroupIdsSchema.optional(),
    replayed: z.boolean(),
  }).strict(),
  z.object({
    skip: creativeRunFillSkipSchema,
    replayed: z.boolean(),
  }).strict(),
]);

export const creativeRunGenericPurposeSchema = z.enum([
  "campaign",
  "homepage",
  "feed",
  "seo",
  "template_cover",
]);

export const creativeRunCreateOptionsSchema = z.object({
  purposes: z.array(z.object({
    value: creativeRunGenericPurposeSchema,
    label: z.string().trim().min(1),
    description: z.string().trim().min(1),
    defaultOrientation: z.string().trim().min(1),
    runtimePlacementSupported: z.boolean(),
  }).strict()).min(1).readonly(),
  profiles: z.array(z.object({
    profileKey: adminIdSchema,
    profileVersion: z.number().int().positive(),
    label: z.string().trim().min(1),
    workflowKey: z.string().trim().min(1),
    workflowVersion: z.number().int().positive(),
    allowedOrientations: z.array(z.string().trim().min(1)).min(1).readonly(),
    recommended: z.boolean(),
  }).strict()).readonly(),
  readiness: z.object({
    ready: z.boolean(),
    blocker: z.string().trim().min(1).nullable(),
  }).strict(),
  characterAssetStudioHref: z.string().trim().min(1),
}).strict();

export const creativeReviewQualityEvidenceSchema = z.object({
  artifactFree: z.boolean(),
  singleSubject: z.boolean(),
  intentMatch: z.boolean(),
  noVisibleText: z.boolean(),
}).strict();

export const CHARACTER_IDENTITY_APPROVAL_MIN_SCORE = 90;

export const creativeReviewEvidenceSchema = z.object({
  quality: creativeReviewQualityEvidenceSchema,
  automaticComposition: z.object({
    schemaVersion: z.literal("1"),
    evaluatorVersion: z.literal("generated-image-sanity-v2"),
    composition: z.object({
      status: z.literal("passed"),
      reason: z.literal("single_continuous_frame_detected"),
    }).strict(),
  }).strict().optional(),
}).strict();

export const creativeReviewDecisionRequestSchema = z.object({
  entityVersion: z.number().int().nonnegative(),
  supersedesDecisionId: adminIdSchema.optional(),
  decision: z.enum(["approved", "rejected"]),
  identityConsistency: z.enum(["passed", "failed", "unscored"]),
  score: z.number().int().min(0).max(100).optional(),
  quality: creativeReviewQualityEvidenceSchema.optional(),
  reason: z.string().trim().min(3).max(2_000),
});

function isSafeCampaignHref(value: string) {
  if (
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\u0000-\u001F\u007F]/.test(value)
  ) {
    return false;
  }
  if (value.startsWith("/")) {
    try {
      return new URL(value, "https://community.invalid").origin ===
        "https://community.invalid";
    } catch {
      return false;
    }
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.username === "" &&
      url.password === "";
  } catch {
    return false;
  }
}

export const creativePlacementPublishRequestSchema = z.object({
  entityVersion: z.number().int().nonnegative(),
  itemId: adminIdSchema,
  assetId: adminIdSchema,
  slot: z.literal("campaign"),
  targetType: z.literal("campaign"),
  targetId: adminIdSchema,
  eyebrow: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(120),
  ctaLabel: z.string().trim().min(1).max(60).optional(),
  href: z.string().trim().min(1).max(512).refine(
    isSafeCampaignHref,
    "Expected a safe internal path or HTTPS URL",
  ).optional(),
  reason: z.string().trim().min(3).max(2_000),
}).strict().superRefine((value, context) => {
  if (Boolean(value.ctaLabel) === Boolean(value.href)) return;
  context.addIssue({
    code: "custom",
    message: "CTA label and href must be provided together",
    path: value.ctaLabel ? ["href"] : ["ctaLabel"],
  });
});

export const creativePlacementVerificationRequestSchema = z.object({
  entityVersion: z.number().int().nonnegative(),
  reason: z.string().trim().min(3).max(2_000),
});

export const creativePlacementWithdrawalRequestSchema = z.object({
  entityVersion: z.number().int().nonnegative(),
  reason: z.string().trim().min(3).max(2_000),
});

export const creativeRunAttachIncidentResultSchema = z.object({
  runId: adminIdSchema,
  incidentId: adminIdSchema,
  relatedAttemptIds: z.array(adminIdSchema).readonly(),
  runVersion: z.number().int().positive(),
  incidentVersion: z.number().int().positive(),
}).strict();

export const creativeReviewDecisionResultSchema = z.object({
  runId: adminIdSchema,
  itemId: adminIdSchema,
  decisionId: adminIdSchema,
  decision: z.enum(["approved", "rejected"]),
  workflowStage: z.enum(["brief", "directions", "generation", "review", "placement", "verification"]),
  version: z.number().int().positive(),
}).strict();

export const creativePlacementPublishResultSchema = z.object({
  runId: adminIdSchema,
  placementId: adminIdSchema,
  verificationState: adminVerificationStateSchema,
  rollbackPlacementId: adminIdSchema.nullable(),
  runVersion: z.number().int().positive(),
}).strict();

export const creativePlacementVerificationResultSchema = z.object({
  runId: adminIdSchema,
  placementId: adminIdSchema,
  verificationState: adminVerificationStateSchema,
  checks: z.object({
    runtimeSurfaceSupported: z.boolean(),
    placementVisibleInRuntime: z.boolean(),
    renderedAssetMatches: z.boolean(),
    assetValid: z.boolean(),
  }).strict(),
  runVersion: z.number().int().positive(),
}).strict();

export const creativePlacementWithdrawalResultSchema = z.object({
  runId: adminIdSchema,
  placementId: adminIdSchema,
  verificationState: z.literal("overridden"),
  runVersion: z.number().int().positive(),
}).strict();

export const creativeLifecycleStateSchema = z.enum(["draft", "active", "closed", "archived"]);
export const creativeRunItemStatusSchema = z.enum([
  "queued",
  "generated",
  "approved",
  "rejected",
  "regenerate_requested",
  "published",
  "failed",
]);
export const creativeRunItemExecutionStateSchema = z.enum([
  "dispatching",
  "provider_queued",
  "generating",
  "finalizing",
  "ready",
  "failed",
  "unknown",
]);
export const creativeIdentityReviewModeSchema = z.enum([
  "defines_identity",
  "preserves_identity",
  "not_applicable",
]);
export const creativeWorkflowStageSchema = z.enum([
  "brief",
  "directions",
  "generation",
  "review",
  "placement",
  "verification",
]);
export const creativeExecutionOutcomeSchema = z.enum([
  "pending",
  "running",
  "succeeded",
  "partially_succeeded",
  "failed",
  "cancelled",
]);
export const creativeReviewStateSchema = z.enum(["not_ready", "pending", "in_review", "complete"]);
export const creativeDeploymentStateSchema = z.enum(["unplaced", "partially_placed", "placed"]);
export const creativeSettlementViewSchema = z.enum([
  "not_required",
  "captured",
  "partially_refunded",
  "refunded",
]);

export const creativeRetryEligibilitySchema = z
  .object({
    eligibleItemIds: z.array(adminIdSchema).readonly(),
    eligibleCount: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.eligibleItemIds.length !== value.eligibleCount) {
      ctx.addIssue({
        code: "custom",
        path: ["eligibleCount"],
        message: "Eligible count must match the frozen item set",
      });
    }
  });

export const creativeRunCountsSchema = z
  .object({
    generated: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    reviewed: z.number().int().nonnegative(),
    approved: z.number().int().nonnegative(),
    placed: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((counts, ctx) => {
    const issues: Array<[keyof typeof counts, boolean, string]> = [
      ["generated", counts.generated + counts.failed <= counts.total, "Generated plus failed exceeds total"],
      ["reviewed", counts.reviewed <= counts.generated, "Reviewed exceeds generated"],
      ["approved", counts.approved <= counts.reviewed, "Approved exceeds reviewed"],
      ["placed", counts.placed <= counts.approved, "Placed exceeds approved"],
    ];
    for (const [field, valid, message] of issues) {
      if (!valid) ctx.addIssue({ code: "custom", path: [field], message });
    }
  });

export type CreativeRunCounts = z.infer<typeof creativeRunCountsSchema>;
export type CreativeExecutionOutcome = z.infer<typeof creativeExecutionOutcomeSchema>;

export function deriveCreativeExecutionOutcome(
  counts: CreativeRunCounts,
): Extract<CreativeExecutionOutcome, "succeeded" | "partially_succeeded" | "failed"> {
  creativeRunCountsSchema.parse(counts);
  if (counts.total > 0 && counts.generated === counts.total) return "succeeded";
  if (counts.generated > 0) return "partially_succeeded";
  return "failed";
}


const creativeRunBaseSchema = z
  .object({
    id: adminIdSchema,
    purpose: z.string().trim().min(1),
    target: adminEntityRefSchema,
    ownerId: adminIdSchema.nullable(),
    dueAt: adminIsoDateTimeSchema.nullable(),
    priority: adminPrioritySchema,
    lifecycleState: creativeLifecycleStateSchema,
    workflowStage: creativeWorkflowStageSchema,
    executionOutcome: creativeExecutionOutcomeSchema,
    reviewState: creativeReviewStateSchema,
    deploymentState: creativeDeploymentStateSchema,
    verificationState: adminVerificationStateSchema,
    counts: creativeRunCountsSchema,
    relatedIncidentIds: z.array(adminIdSchema).readonly().optional(),
    version: z.number().int().nonnegative(),
    createdAt: adminIsoDateTimeSchema,
    updatedAt: adminIsoDateTimeSchema,
  })
  .strict();

function validateCreativeRunOutcome(
  run: z.infer<typeof creativeRunBaseSchema>,
  ctx: { addIssue(issue: { code: "custom"; path: string[]; message: string }): void },
) {
    if (!creativeRunCountsSchema.safeParse(run.counts).success) return;
    if (
      ["succeeded", "partially_succeeded", "failed"].includes(run.executionOutcome) &&
      deriveCreativeExecutionOutcome(run.counts) !== run.executionOutcome
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["executionOutcome"],
        message: "Execution outcome does not match item facts",
      });
    }
}

export const creativeRunSchema = creativeRunBaseSchema.superRefine(validateCreativeRunOutcome);

export const creativeAssetLineageSchema = z
  .object({
    briefId: adminIdSchema,
    directionId: adminIdSchema,
    generationProfileKey: z.string().trim().min(1),
    generationProfileVersion: z.string().trim().min(1),
    workflowKey: z.string().trim().min(1),
    workflowVersion: z.string().trim().min(1),
    requestId: adminIdSchema,
    attemptId: adminIdSchema,
    assetId: adminIdSchema,
    reviewDecisionId: adminIdSchema.nullable(),
    placementVersionId: adminIdSchema.nullable(),
  })
  .strict();

export const creativeRunQuerySchema = adminCursorQuerySchema.extend({
  purpose: creativeRunPurposeSchema.optional(),
  lifecycleState: creativeLifecycleStateSchema.optional(),
  workflowStage: creativeWorkflowStageSchema.optional(),
  executionOutcome: creativeExecutionOutcomeSchema.optional(),
  ownerId: adminIdSchema.optional(),
  priority: adminPrioritySchema.optional(),
  targetType: z.enum(["character", "route_page", "campaign", "template", "none"]).optional(),
  targetId: adminIdSchema.optional(),
  sort: z.enum(["id_asc", "updated_desc"]).default("id_asc"),
});

export const creativeRunListResponseSchema = adminListResponseSchema(creativeRunSchema);

export const creativeRunItemDetailSchema = z
  .object({
    id: adminIdSchema,
    ordinal: z.number().int().nonnegative(),
    status: creativeRunItemStatusSchema,
    executionState: creativeRunItemExecutionStateSchema,
    identityReviewMode: creativeIdentityReviewModeSchema,
    version: z.number().int().nonnegative(),
    retryability: z.string(),
    failure: z
      .object({
        errorCode: z.string().trim().min(1),
        operatorGuidance: z.string().trim().min(1),
      })
      .strict()
      .nullable()
      .optional(),
    direction: z.object({
      title: z.string().trim().min(1),
      scenePrompt: z.string().trim().min(1),
      mood: z.string().trim().min(1),
      setting: z.string().trim().min(1),
      outfit: z.string().trim().min(1),
      camera: z.string().trim().min(1),
      lighting: z.string().trim().min(1),
    }).strict().nullable(),
    lineage: z
      .object({
        briefId: adminIdSchema,
        directionId: adminIdSchema.nullable(),
        directionHash: z.string().trim().min(1).nullable(),
        generationProfileKey: z.string().trim().min(1).nullable(),
        generationProfileVersion: z.string().trim().min(1).nullable(),
        workflowKey: z.string().trim().min(1).nullable(),
        workflowVersion: z.string().trim().min(1).nullable(),
        requestId: adminIdSchema.nullable(),
        attemptId: adminIdSchema.nullable(),
        providerRequestId: z.string().trim().min(1).nullable(),
        seed: z.string().trim().min(1).nullable().optional(),
        assetId: adminIdSchema.nullable(),
        reviewDecisionId: adminIdSchema.nullable(),
        placementVersionId: adminIdSchema.nullable(),
      })
      .strict(),
    asset: z
      .object({
        id: adminIdSchema,
        url: z.string().trim().min(1),
        thumbnailUrl: z.string().trim().min(1).nullable(),
        width: z.number().int().positive().nullable(),
        height: z.number().int().positive().nullable(),
        automaticComposition: z
          .object({
            evaluatorVersion: z.string().trim().min(1),
            status: z.enum(["passed", "failed", "unscored"]),
            reason: z.string().trim().min(1).nullable(),
          })
          .strict()
          .nullable()
          .optional(),
      })
      .strict()
      .nullable(),
    review: z
      .object({
        id: adminIdSchema,
        supersedesDecisionId: adminIdSchema.nullable(),
        decision: z.enum(["approved", "rejected"]),
        identityConsistency: z.enum(["passed", "failed", "unscored"]),
        score: z.number().int().min(0).max(100).nullable(),
        quality: creativeReviewQualityEvidenceSchema.nullable(),
        reason: z.string(),
        reviewerId: adminIdSchema,
        createdAt: adminIsoDateTimeSchema,
      })
      .strict()
      .nullable(),
    placement: z
      .object({
        id: adminIdSchema,
        slot: z.string(),
        targetType: z.string(),
        targetId: adminIdSchema,
        status: z.string(),
        verificationState: adminVerificationStateSchema,
        verifiedAt: adminIsoDateTimeSchema.nullable(),
        rollbackPlacementId: adminIdSchema.nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export const creativeRunDetailSchema = creativeRunBaseSchema
  .extend({
    title: z.string().trim().min(1),
    reviewContext: z.object({
      brief: z.string().trim().min(1),
      negativePrompt: z.string().nullable().optional(),
      orientation: z.string().trim().min(1).nullable(),
      profile: z.object({
        key: z.string().trim().min(1).nullable(),
        version: z.number().int().positive().nullable(),
        label: z.string().trim().min(1).nullable(),
      }).strict(),
      recipe: z.object({
        key: z.string().trim().min(1).nullable(),
        version: z.number().int().positive().nullable(),
        label: z.string().trim().min(1).nullable(),
      }).strict(),
      referenceAssetCount: z.number().int().nonnegative(),
      experiment: z.object({
        mode: z.enum(["text_to_image", "image_to_image"]),
        positivePrompt: z.string().trim().min(1),
        negativePrompt: z.string(),
        seedStrategy: z.enum(["random", "locked", "reuse_source"]),
        baseSeed: z.string().nullable(),
        sourceAssetId: adminIdSchema.nullable(),
        strength: z.number().min(0.1).max(1),
      }).strict().nullable().optional(),
    }).strict(),
    settlementView: creativeSettlementViewSchema,
    retryEligibility: creativeRetryEligibilitySchema,
    legacyState: z.string().trim().min(1),
    items: z.array(creativeRunItemDetailSchema).readonly(),
  })
  .strict()
  .superRefine(validateCreativeRunOutcome);

export type CreativeRun = z.infer<typeof creativeRunSchema>;
export type CreativeRunCreateOptions = z.infer<typeof creativeRunCreateOptionsSchema>;
export type CreativeAssetLineage = z.infer<typeof creativeAssetLineageSchema>;
export type CreativeRunQuery = z.infer<typeof creativeRunQuerySchema>;
export type CreativeRunDetail = z.infer<typeof creativeRunDetailSchema>;
export type CreativeRunRetryFailedCommandRequest = z.infer<
  typeof creativeRunRetryFailedCommandRequestSchema
>;
export type CreativeReviewDecisionRequest = z.infer<typeof creativeReviewDecisionRequestSchema>;
export type CreativePlacementPublishRequest = z.infer<typeof creativePlacementPublishRequestSchema>;
export type CreativePlacementVerificationRequest = z.infer<typeof creativePlacementVerificationRequestSchema>;
export type CreativePlacementWithdrawalRequest = z.infer<typeof creativePlacementWithdrawalRequestSchema>;
export type CreativeRunAttachIncidentResult = z.infer<typeof creativeRunAttachIncidentResultSchema>;
export type CreativeReviewDecisionResult = z.infer<typeof creativeReviewDecisionResultSchema>;
export type CreativePlacementPublishResult = z.infer<typeof creativePlacementPublishResultSchema>;
export type CreativePlacementVerificationResult = z.infer<typeof creativePlacementVerificationResultSchema>;
export type CreativePlacementWithdrawalResult = z.infer<typeof creativePlacementWithdrawalResultSchema>;
