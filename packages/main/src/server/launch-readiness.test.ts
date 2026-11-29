import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LEGACY_MAIN_TO_CHAT_EVENTS,
  MAIN_TO_CHAT_EVENTS,
} from "@idream/shared/contracts";
import {
  characterVideoProductionRecipe,
  chatFsRootFingerprint,
  minimaxH3VideoProductionRecipe,
  redgraftLtx25VideoProductionRecipe,
  type CharacterVideoProductionRecipe,
} from "@idream/shared";
import { describe, expect, it, vi } from "vitest";
import {
  assessLaunchReadiness as assessLaunchReadinessRaw,
  assessRuntimePreparation,
  currentLaunchCapabilities,
  formatLaunchReadinessReport,
  formatRuntimePreparationReport,
  parseLaunchReadinessCliArgs,
  writeLaunchReadinessReport,
  type LaunchReadinessReport,
} from "./launch-readiness";
import { loadRecoveryServiceEnvironment } from "./readiness/recovery-service-environment";
import { inspectMainToChatFailedBacklog } from "./readiness/main-to-chat-backlog-authority";
import { PROBE_NAMES } from "./readiness/probe-report";
import type {
  AdminTextProbeEvidence,
  AgeVerificationProbeEvidence,
  BlobStorageProbeEvidence,
  ChatModelProbeEvidence,
  ChatProbeRuntimeEvidence,
  ChatServiceProbeEvidence,
  GenerationPersistenceProbeEvidence,
  ImagePipelineProbeEvidence,
  PaymentProviderProbeEvidence,
  ProductConfigProbeEvidence,
  PublicCatalogProbeEvidence,
  SafetyGatewayProbeEvidence,
  SentryCanaryProbeEvidence,
  SentryCanaryService,
  VideoGenerationProbeEvidence,
  VoiceModelProbeEvidence,
  WebSurfaceProbeEvidence,
} from "./readiness/evidence";

const now = new Date("2026-06-25T00:00:00.000Z");
const externalModerationServiceUrl = "https://moderation.ourdream.internal";
const externalModerationApiKey = "production-moderation-token-0123456789";
const externalModerationProbeReport = ".tmp/launch-safety-probe.json";

const productionEnv = {
  APP_ENV: "production",
  IDREAM_ADMIN_APP_ENV: "production",
  IDREAM_CHAT_APP_ENV: "production",
  IDREAM_GEN_APP_ENV: "production",
  IDREAM_MAIN_SOURCE_REVISION: "idream@0123456789abcdef",
  IDREAM_ADMIN_SOURCE_REVISION: "idream@0123456789abcdef",
  IDREAM_CHAT_SOURCE_REVISION: "idream@0123456789abcdef",
  IDREAM_GEN_SOURCE_REVISION: "idream@0123456789abcdef",
  BETTER_AUTH_URL: "https://ourdream.ai",
  MAIN_WEB_URL: "https://ourdream.ai",
  ADMIN_WEB_URL: "https://admin.ourdream.ai",
  DATABASE_URL: "postgresql://app:secret@db.ourdream.internal:5432/idream",
  BETTER_AUTH_SECRET: "production-auth-secret-0123456789abcdef",
  INTERNAL_TOKEN: "production-internal-token-0123456789",
  IDREAM_ADMIN_INTERNAL_TOKEN: "production-internal-token-0123456789",
  IDREAM_CHAT_INTERNAL_TOKEN: "production-internal-token-0123456789",
  IDREAM_GEN_INTERNAL_TOKEN: "production-internal-token-0123456789",
  CRON_SECRET: "production-cron-token-0123456789",
  REDIS_URL: "redis://redis.ourdream.internal:6379/0",
  BULLMQ_PREFIX: "idream:prod",
  IDREAM_GEN_BULLMQ_PREFIX: "idream:prod",
  CHAT_PROVIDER: "pipeline",
  CHAT_FS_ROOT: "/var/lib/idream/chat",
  CHAT_MODEL_PROVIDER: "pipeline",
  CHAT_MODEL_BASE_URL: "https://pipeline.ourdream.internal",
  CHAT_MODEL_NAME: "chat-default",
  CHAT_MODEL_API_KEY: "production-pipeline-token-0123456789",
  ADMIN_TEXT_PROBE_REPORT: ".tmp/launch-admin-text-probe.json",
  ADMIN_TEXT_PROBE_MAX_AGE_MINUTES: "1440",
  ADMIN_TEXT_PROBE_CHARACTER_ID: "reviewed-character-1",
  VOICE_PROVIDER: "pocket-tts",
  MODERATION_PROVIDER: "mock",
  PAYMENT_PROVIDER: "btcpay",
  BLOB_PROVIDER: "r2",
  AGE_VERIFICATION_PROVIDER: "gocam",
  CHAT_SERVICE_URL: "https://chat.ourdream.internal",
  CHAT_BFF_SIGNING_SECRET: "production-chat-bff-secret-0123456789",
  IDREAM_CHAT_BFF_SIGNING_SECRET:
    "production-chat-bff-secret-0123456789",
  ADMIN_BFF_SIGNING_SECRET: "production-admin-bff-secret-0123456789",
  IDREAM_ADMIN_BFF_SIGNING_SECRET:
    "production-admin-bff-secret-0123456789",
  CHAT_SERVICE_PROBE_REPORT: ".tmp/launch-chat-service-probe.json",
  PRODUCT_CONFIG_PROBE_REPORT: ".tmp/launch-product-config-probe.json",
  PUBLIC_CATALOG_PROBE_REPORT: ".tmp/public-catalog-probe.json",
  WEB_SURFACE_PROBE_REPORT: ".tmp/launch-web-surface-probe.json",
  GEN_IMAGE_PROVIDER: "backend",
  GEN_VIDEO_PROVIDER: "backend",
  COMFYUI_IMAGE_API_URL: "https://comfyui.ourdream.internal",
  PIPELINE_API_URL: "https://pipeline.ourdream.internal",
  POCKET_TTS_API_URL: "https://pocket.ourdream.internal/v1",
  PIPELINE_API_TOKEN: "production-pipeline-token-0123456789",
  PIPELINE_CHAT_MODEL_DEFAULT: "chat-default",
  PIPELINE_IMAGE_MODEL_DEFAULT: "pornmaster-zimage-turbo",
  POCKET_TTS_MODEL: "pocket-tts",
  PIPELINE_VIDEO_MODEL_DEFAULT: "video-default",
  COMFYUI_API_URL: "https://comfyui-video.ourdream.internal",
  PIPELINE_IMAGE_PROBE_REPORT: ".tmp/launch-image-probe.json",
  VIDEO_GENERATION_PROBE_REPORT: ".tmp/launch-video-probe.json",
  VIDEO_H3_GENERATION_PROBE_REPORT: ".tmp/launch-video-h3-probe.json",
  GENERATION_IMAGE_PERSISTENCE_PROBE_REPORT:
    ".tmp/launch-image-persistence-probe.json",
  GENERATION_VIDEO_PERSISTENCE_PROBE_REPORT:
    ".tmp/launch-video-persistence-probe.json",
  GENERATION_VIDEO_H3_PERSISTENCE_PROBE_REPORT:
    ".tmp/launch-video-h3-persistence-probe.json",
  VOICE_MODEL_PROBE_REPORT: ".tmp/launch-voice-probe.json",
  BLOB_STORAGE_PROBE_REPORT: ".tmp/launch-blob-probe.json",
  BTCPAY_BASE_URL: "https://btcpay.ourdream.ai",
  BTCPAY_STORE_ID: "store-1",
  BTCPAY_API_KEY: "btcpay-api-key",
  BTCPAY_WEBHOOK_SECRET: "btcpay-webhook-secret",
  PAYMENT_PROVIDER_PROBE_REPORT: ".tmp/launch-payment-probe.json",
  AGE_VERIFY_SERVICE_URL: "https://age.ourdream.internal",
  AGE_VERIFY_API_KEY: "production-age-token-0123456789",
  AGE_VERIFY_WEBHOOK_SECRET: "production-age-webhook-secret-0123456789",
  AGE_VERIFY_LINK_BACK_URL: "https://ourdream.ai/age-verification/return",
  AGE_VERIFY_CALLBACK_URL:
    "https://ourdream.ai/api/v1/age-verification/webhooks/gocam",
  AGE_VERIFICATION_PROBE_REPORT: ".tmp/launch-age-probe.json",
  BLOB_BUCKET: "idream-private-media",
  BLOB_ENDPOINT: "https://a1b2c3d4e5f6.r2.cloudflarestorage.com",
  BLOB_ACCESS_KEY_ID: "blob-access-key",
  BLOB_SECRET_ACCESS_KEY: "blob-secret-key",
  SENTRY_DSN: "https://public@o123456.ingest.sentry.io/987654",
  SENTRY_RELEASE: "idream@0123456789abcdef",
  NEXT_PUBLIC_SENTRY_DSN: "https://public@o123456.ingest.sentry.io/987654",
  NEXT_PUBLIC_APP_ENV: "production",
  SENTRY_MAIN_PROBE_REPORT: ".tmp/launch-sentry-main-probe.json",
  SENTRY_MAIN_PROBE_MAX_AGE_MINUTES: "1440",
  SENTRY_ADMIN_PROBE_REPORT: ".tmp/launch-sentry-admin-probe.json",
  SENTRY_ADMIN_PROBE_MAX_AGE_MINUTES: "1440",
  SENTRY_CHAT_PROBE_REPORT: ".tmp/launch-sentry-chat-probe.json",
  SENTRY_CHAT_PROBE_MAX_AGE_MINUTES: "1440",
  SENTRY_GEN_PROBE_REPORT: ".tmp/launch-sentry-gen-probe.json",
  SENTRY_GEN_PROBE_MAX_AGE_MINUTES: "1440",
} satisfies Record<string, string>;

const externalModerationEnv = {
  ...productionEnv,
  MODERATION_PROVIDER: "safety-gateway",
  MODERATION_SERVICE_URL: externalModerationServiceUrl,
  MODERATION_API_KEY: externalModerationApiKey,
  SAFETY_GATEWAY_PROBE_REPORT: externalModerationProbeReport,
} satisfies Record<string, string>;

function passingImageProbe(
  override: Partial<ImagePipelineProbeEvidence> = {},
): ImagePipelineProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:55:00.000Z",
    durationMs: 12_345,
    provider: "backend",
    pipelineUrl: null,
    model: "redcraft-krea2-redmix3-txt2img",
    orientation: "1:1",
    count: 1,
    blobRoot: "/var/lib/idream/blob",
    generationJobId: "probe_123",
    backendKind: "comfyui",
    backendTarget: "https://comfyui.ourdream.internal",
    workflowKey: "redcraft-krea2-redmix3-txt2img",
    workflowVersion: 1,
    blobAuthority: {
      provider: productionEnv.BLOB_PROVIDER,
      endpoint: productionEnv.BLOB_ENDPOINT,
      bucket: productionEnv.BLOB_BUCKET,
      root: null,
    },
    terminal: {
      ref: "gen/terminal-records/attempt_probe/terminal.json",
      checksum: "a".repeat(64),
      outcome: "succeeded",
      assets: 1,
      error: null,
    },
    ...override,
  };
}

function passingVideoProbe(
  override: Partial<VideoGenerationProbeEvidence> = {},
  recipe: CharacterVideoProductionRecipe = redgraftLtx25VideoProductionRecipe,
): VideoGenerationProbeEvidence {
  const backendTarget = override.backendTarget ?? (
    recipe.workflowKey === minimaxH3VideoProductionRecipe.workflowKey
      ? "http://127.0.0.1:8190"
      : productionEnv.COMFYUI_API_URL
  );
  return {
    ok: true,
    checkedAt: "2026-06-24T23:55:30.000Z",
    durationMs: 620_000,
    provider: "backend",
    sourceRevision: productionEnv.IDREAM_GEN_SOURCE_REVISION,
    backendKind: "comfyui",
    backendTarget,
    workflowKey: recipe.workflowKey,
    workflowVersion: recipe.workflowVersion,
    model: recipe.workflowKey,
    seconds: recipe.durationSeconds,
    referenceSha256: "c".repeat(64),
    modelAssets: recipe.modelAssets.map((asset) => ({ ...asset })),
    runtimeModelRoot: {
      authority: "local_listener_process",
      backendTarget,
      listenerPid: 123,
      processCommandSha256: "e".repeat(64),
      expectedModelRoot: "/srv/comfy/models",
      configuredModelRoots: ["/srv/comfy/models"],
      assetBindings: recipe.modelAssets.map((asset) => ({
        path: asset.path,
        runtimePath: path.join("/srv/comfy/models", asset.path),
      })),
    },
    generationJobId: "probe_video_123",
    blobAuthority: {
      provider: productionEnv.BLOB_PROVIDER,
      endpoint: productionEnv.BLOB_ENDPOINT,
      bucket: productionEnv.BLOB_BUCKET,
      root: null,
    },
    terminal: {
      ref: "gen/terminal-records/attempt_video_probe/terminal.json",
      checksum: "d".repeat(64),
      sourceRevision: productionEnv.IDREAM_GEN_SOURCE_REVISION,
      outcome: "succeeded",
      assets: 1,
      error: null,
    },
    ...override,
  };
}

function passingH3VideoProbe(
  override: Partial<VideoGenerationProbeEvidence> = {},
) {
  return passingVideoProbe(override, minimaxH3VideoProductionRecipe);
}

function passingGenerationPersistenceProbe(
  mode: "image" | "video",
  override: Partial<GenerationPersistenceProbeEvidence> = {},
): GenerationPersistenceProbeEvidence {
  const isVideo = mode === "video";
  return {
    ok: true,
    checkedAt: isVideo
      ? "2026-06-24T23:58:30.000Z"
      : "2026-06-24T23:58:00.000Z",
    observedAt: isVideo
      ? "2026-06-24T23:58:00.000Z"
      : "2026-06-24T23:57:30.000Z",
    mode,
    generationJobId: isVideo ? "job_video_123" : "job_image_123",
    attemptId: isVideo ? "attempt_video_123" : "attempt_image_123",
    attemptNo: 1,
    jobStatus: "completed",
    attemptStatus: "succeeded",
    provider: "backend",
    executionSourceRevision: productionEnv.IDREAM_GEN_SOURCE_REVISION,
    profileKey: isVideo
      ? redgraftLtx25VideoProductionRecipe.profileKey
      : "image-premium",
    profileVersion: 1,
    workflowKey: isVideo
      ? redgraftLtx25VideoProductionRecipe.workflowKey
      : "redcraft-krea2-redmix3-txt2img",
    workflowVersion: 1,
    terminal: {
      ref: isVideo
        ? "gen/terminal-records/attempt_video_123/terminal.json"
        : "gen/terminal-records/attempt_image_123/terminal.json",
      checksum: (isVideo ? "d" : "a").repeat(64),
      receiptId: isVideo ? "receipt_video_123" : "receipt_image_123",
      receiptState: "processed",
      outboxState: "delivered",
      transportCount: 1,
      transportStatus: "succeeded",
      artifactCount: 1,
      deliveredCount: 1,
      mediaAssetCount: 1,
      settlementCount: 1,
      spendSettlementCount: 1,
    },
    error: null,
    ...override,
  };
}

function passingBlobProbe(
  override: Partial<BlobStorageProbeEvidence> = {},
): BlobStorageProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:56:00.000Z",
    durationMs: 1_234,
    provider: productionEnv.BLOB_PROVIDER,
    endpoint: productionEnv.BLOB_ENDPOINT,
    bucket: productionEnv.BLOB_BUCKET,
    key: "launch-probes/probe.txt",
    bytes: 96,
    put: { ok: true, size: 96, error: null },
    signedGetUrl: {
      ok: true,
      host: "a1b2c3d4e5f6.r2.cloudflarestorage.com",
      pathname: "/idream-private-media/launch-probes/probe.txt",
      expiresInSeconds: 60,
      error: null,
    },
    readback: {
      ok: true,
      source: "signed-url",
      status: 200,
      bytes: 96,
      matches: true,
      sha256: "abc123",
      error: null,
    },
    delete: { ok: true, error: null },
    ...override,
  };
}

function passingSafetyProbe(
  override: Partial<SafetyGatewayProbeEvidence> = {},
): SafetyGatewayProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:57:00.000Z",
    durationMs: 456,
    provider: productionEnv.MODERATION_PROVIDER,
    serviceUrl: externalModerationServiceUrl,
    targetType: "text",
    status: "passed",
    policyCode: null,
    confidence: 0.42,
    error: null,
    ...override,
  };
}

function passingChatServiceProbe(
  override: Partial<ChatServiceProbeEvidence> = {},
): ChatServiceProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:57:30.000Z",
    durationMs: 234,
    serviceUrl: productionEnv.CHAT_SERVICE_URL,
    userId: "seed-chat-probe-user",
    actorDataClass: "audit",
    dedicatedActor: true,
    usedSignedBff: true,
    health: {
      ok: true,
      status: 200,
      service: "chat",
      error: null,
    },
    signedRequest: {
      ok: true,
      status: 200,
      sessionsCount: 0,
      error: null,
    },
    runtimeAuthority: {
      ok: true,
      status: 200,
      chatFsRootFingerprint: chatFsRootFingerprint(
        productionEnv.CHAT_FS_ROOT,
      ),
      sourceRevision: productionEnv.IDREAM_CHAT_SOURCE_REVISION,
      error: null,
    },
    unsignedRequest: {
      ok: true,
      status: 401,
      error: null,
    },
    conversation: {
      ok: true,
      attempted: true,
      preflightCleanup: { ok: true, status: 200, error: null },
      createSession: { ok: true, status: 201, error: null },
      sendMessage: { ok: true, status: 202, error: null },
      stream: {
        ok: true,
        status: 200,
        sawStart: true,
        sawDelta: true,
        sawDone: true,
        error: null,
      },
      getSession: {
        ok: true,
        status: 200,
        assistantMessageId: "msg_probe_assistant",
        assistantSent: true,
        assistantStatus: "sent",
        derivationSettled: true,
        runtime: passingRuntimeEvidence("normal"),
        error: null,
      },
      regenerateAnchor: {
        ok: true,
        status: 202,
        assistantMessageId: "msg_probe_assistant",
        originalAttempt: 1,
        regeneratedAttempt: 2,
        originalSceneVersion: 0,
        regeneratedSceneVersion: 0,
        recallMatched: true,
        wakeObserved: true,
        memorySearchHit: true,
        regeneratedRuntime: passingRuntimeEvidence("normal"),
        error: null,
      },
      noMemory: {
        ok: true,
        status: 202,
        assistantMessageId: "msg_probe_no_memory_assistant",
        authorityPinned: true,
        runtime: passingRuntimeEvidence("private"),
        error: null,
      },
      blockedInput: {
        ok: true,
        status: 202,
        status_: "blocked",
        error: null,
      },
      cleanup: {
        ok: true,
        status: 404,
        memoryCleared: true,
        sessionDeleted: true,
        sessionGone: true,
        error: null,
      },
      error: null,
    },
    error: null,
    ...override,
  };
}

function passingRuntimeEvidence(mode: "normal" | "private"): ChatProbeRuntimeEvidence {
  return {
    ok: true,
    runtime: "embedded_pi",
    memoryMode: mode,
    provider: "openai",
    model: "companion-model",
    profileDigest: "a".repeat(64),
    runtimeInstanceId: "11111111-1111-4111-8111-111111111111",
    igrepVersion: "0.1.169",
    piVersion: "1.5.2",
    igrepSearchCalls: 0,
    igrepSearchFailures: 0,
    ...(mode === "normal"
      ? {
          wakeCalls: 1,
          wakeFailures: 0,
          memorySearchCalls: 1,
          memorySearchHits: 1,
          memorySearchEvidenceMatches: 1,
          memorySearchFailures: 0,
          memoryOutcome: "projected",
        }
      : {
          wakeCalls: 0,
          wakeFailures: 0,
          memorySearchCalls: 0,
          memorySearchHits: 0,
          memorySearchEvidenceMatches: 0,
          memorySearchFailures: 0,
          memoryOutcome: "disabled",
        }),
    error: null,
  };
}

function passingChatProbe(
  override: Partial<ChatModelProbeEvidence> = {},
): ChatModelProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:58:00.000Z",
    durationMs: 789,
    provider: productionEnv.CHAT_MODEL_PROVIDER,
    baseUrl: productionEnv.CHAT_MODEL_BASE_URL,
    model: productionEnv.CHAT_MODEL_NAME,
    chunks: 1,
    characters: 24,
    assistantPreview: "Launch readiness acknowledged.",
    done: true,
    error: null,
    ...override,
  };
}

function passingAdminTextProbe(
  override: Partial<AdminTextProbeEvidence> = {},
): AdminTextProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:58:15.000Z",
    durationMs: 2_345,
    provider: productionEnv.CHAT_PROVIDER,
    pipelineUrl: productionEnv.PIPELINE_API_URL,
    model: productionEnv.PIPELINE_CHAT_MODEL_DEFAULT,
    adminSourceRevision: productionEnv.IDREAM_ADMIN_SOURCE_REVISION,
    adminUrl: productionEnv.ADMIN_WEB_URL,
    characterId: "reviewed-character-1",
    authMode: "cookie",
    correlationId: "admin-text-probe-correlation-123",
    requestIds: {
      characterAssist: "admin-text-probe-correlation-123-assist",
      productionDirections: "admin-text-probe-correlation-123-directions",
    },
    characterAssist: {
      ok: true,
      status: 200,
      descriptionCharacters: 72,
      nameIdeas: 3,
      detailsMarkdownCharacters: 86,
      firstMessageCharacters: 46,
      visualBriefCharacters: 62,
      runtime: {
        provider: productionEnv.CHAT_PROVIDER,
        pipelineUrl: productionEnv.PIPELINE_API_URL,
        model: productionEnv.PIPELINE_CHAT_MODEL_DEFAULT,
        sourceRevision: productionEnv.IDREAM_MAIN_SOURCE_REVISION,
      },
      error: null,
    },
    productionDirections: {
      ok: true,
      status: 200,
      directions: 4,
      source: "model",
      scenePromptCharacters: 286,
      runtime: {
        provider: productionEnv.CHAT_PROVIDER,
        pipelineUrl: productionEnv.PIPELINE_API_URL,
        model: productionEnv.PIPELINE_CHAT_MODEL_DEFAULT,
        sourceRevision: productionEnv.IDREAM_MAIN_SOURCE_REVISION,
      },
      error: null,
    },
    cleanup: {
      fixture: "not_created",
      immutableModerationAudit: "retained_by_authority",
    },
    error: null,
    ...override,
  };
}

function passingVoiceProbe(
  override: Partial<VoiceModelProbeEvidence> = {},
): VoiceModelProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:58:30.000Z",
    durationMs: 1_111,
    provider: productionEnv.VOICE_PROVIDER,
    baseUrl: productionEnv.POCKET_TTS_API_URL,
    model: productionEnv.POCKET_TTS_MODEL,
    voiceCatalogAvailable: true,
    voiceCatalogVerified: true,
    voiceCatalogSize: 21,
    voiceId: "default",
    key: "voice/probe.mp3",
    audioDurationMs: 1_234,
    bytes: 2048,
    contentType: "audio/mpeg",
    error: null,
    ...override,
  };
}

function passingPocketIdentityProbe(
  override: NonNullable<VoiceModelProbeEvidence["identity"]> = {},
): NonNullable<VoiceModelProbeEvidence["identity"]> {
  return {
    ok: true,
    provider: "pocket-tts",
    baseUrl: "https://pocket.ourdream.internal/v1",
    model: "pocket-tts",
    voiceId: "alba",
    key: "voice/pocket-identity-probe.wav",
    audioDurationMs: 1_234,
    voiceCloningAvailable: false,
    voiceCloneVerified: null,
    voiceCatalogAvailable: true,
    voiceCatalogVerified: true,
    voiceCatalogSize: 21,
    bytes: 2_048,
    contentType: "audio/wav",
    error: null,
    ...override,
  };
}

function passingProductConfigProbe(
  override: Partial<ProductConfigProbeEvidence> = {},
): ProductConfigProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:58:45.000Z",
    durationMs: 222,
    videoFeatureEnabled: false,
    activeImageProfiles: 1,
    activeImageExecutionBindings: [
      {
        profileId: "profile-image-backend-v1",
        runner: "comfyui",
        model: "redcraft-krea2-redmix3-txt2img",
        workflowKey: "redcraft-krea2-redmix3-txt2img",
        workflowVersion: 1,
      },
    ],
    invalidActiveImageProfileIds: [],
    activeImageCharacterTemplates: 1,
    activeImageFreeplayTemplates: 1,
    activeImagePricingRules: 1,
    activeVideoProfiles: 0,
    activeVideoExecutionBindings: [],
    invalidActiveVideoProfileIds: [],
    activeVideoCharacterTemplates: 0,
    activeVideoFreeplayTemplates: 0,
    activeVideoPricingRules: 0,
    activeVoicePricingRules: 1,
    publicCharacters: 16,
    publicCharactersWithSystemPrompt: 16,
    error: null,
    ...override,
  };
}

function passingVideoEnabledProductConfigProbe(
  override: Partial<ProductConfigProbeEvidence> = {},
) {
  return passingProductConfigProbe({
    videoFeatureEnabled: true,
    activeVideoProfiles: 2,
    activeVideoExecutionBindings: [
      minimaxH3VideoProductionRecipe,
      redgraftLtx25VideoProductionRecipe,
    ].map((recipe) => ({
      profileId: recipe.profileKey,
      profileKey: recipe.profileKey,
      model: recipe.workflowKey,
      workflowKey: recipe.workflowKey,
      workflowVersion: recipe.workflowVersion,
    })),
    invalidActiveVideoProfileIds: [],
    activeVideoCharacterTemplates: 1,
    activeVideoPricingRules: 1,
    ...override,
  });
}

function passingDefaultVideoProductConfigProbe(
  override: Partial<ProductConfigProbeEvidence> & { sourceRevision?: string | null } = {},
) {
  return passingVideoEnabledProductConfigProbe({
    activeVideoProfiles: 1,
    activeVideoExecutionBindings: [{
      profileId: characterVideoProductionRecipe.profileKey,
      profileKey: characterVideoProductionRecipe.profileKey,
      model: characterVideoProductionRecipe.workflowKey,
      workflowKey: characterVideoProductionRecipe.workflowKey,
      workflowVersion: characterVideoProductionRecipe.workflowVersion,
    }],
    ...override,
  });
}

function passingWebSurfaceProbe(
  override: Partial<WebSurfaceProbeEvidence> = {},
): WebSurfaceProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:59:15.000Z",
    durationMs: 345,
    mainUrl: productionEnv.MAIN_WEB_URL,
    adminUrl: productionEnv.ADMIN_WEB_URL,
    home: {
      ok: true,
      status: 200,
      bytes: 30_000,
      contentType: "text/html; charset=utf-8",
      containsBrand: true,
      nextErrorShell: false,
      assets: { ok: true, checked: 8, failures: [] },
      error: null,
    },
    generate: {
      ok: true,
      status: 200,
      bytes: 30_000,
      contentType: "text/html; charset=utf-8",
      containsGenerator: true,
      nextErrorShell: false,
      assets: { ok: true, checked: 8, failures: [] },
      error: null,
    },
    apiAgeGate: {
      ok: true,
      status: 403,
      code: "forbidden",
      reason: "age_gate_required",
      error: null,
    },
    admin: {
      ok: true,
      status: 200,
      bytes: 8_000,
      contentType: "text/html; charset=utf-8",
      protected: true,
      protectedReason: "access_denied",
      nextErrorShell: false,
      assets: { ok: true, checked: 8, failures: [] },
      error: null,
    },
    adminApi: {
      ok: true,
      status: 401,
      code: "unauthorized",
      error: null,
    },
    error: null,
    ...override,
  };
}

function passingPublicCatalogProbe(
  override: Partial<PublicCatalogProbeEvidence> = {},
): PublicCatalogProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:59:00.000Z",
    durationMs: 111,
    counts: {
      publicCharacters: 16,
      publicCollections: 3,
      publicCreators: 13,
      publicFeedbackItems: 3,
      distinctImages: 16,
    },
    issueTotals: {
      total: 0,
      fail: 0,
      warn: 0,
    },
    error: null,
    ...override,
  };
}

function passingPaymentProbe(
  override: Partial<PaymentProviderProbeEvidence> = {},
): PaymentProviderProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:59:00.000Z",
    durationMs: 321,
    provider: productionEnv.PAYMENT_PROVIDER,
    baseUrl: productionEnv.BTCPAY_BASE_URL,
    storeId: productionEnv.BTCPAY_STORE_ID,
    canViewStore: true,
    returnedStoreId: productionEnv.BTCPAY_STORE_ID,
    canLookupInvoice: true,
    canCreateInvoice: true,
    invoiceId: "btcpay-probe-invoice-1",
    checkoutUrl: "https://btcpay.ourdream.ai/i/btcpay-probe-invoice-1",
    invoiceAmountCents: 1,
    invoiceCurrency: "USD",
    terminal: {
      authorityVersion: "payment_product_settlement_v1",
      checkoutId: "checkout-probe-1",
      checkoutStatus: "completed",
      checkoutReturnPath: "/generate",
      providerInvoiceId: "btcpay-probe-invoice-1",
      providerInvoiceStatus: "settled",
      providerInvoiceAdditionalStatus: "none",
      providerLookupVerified: true,
      providerEventId: "btcpay-event-1",
      providerEventType: "invoice.confirmed",
      providerEventProcessedAt: "2026-06-24T23:58:30.000Z",
      providerEventTargetHash: "a".repeat(64),
      providerDeliveryCount: 2,
      providerDeliveryIds: ["btcpay-delivery-1", "btcpay-delivery-2"],
      providerDeliveryPayloadHashes: ["d".repeat(64), "e".repeat(64)],
      replayVerified: true,
      subscriptionId: "subscription-probe-1",
      subscriptionStatus: "active",
      subscriptionEffectCount: 1,
      entitlementCount: 3,
      ledgerEntryId: "ledger-probe-1",
      ledgerEntryCount: 1,
    },
    error: null,
    ...override,
  };
}

function passingAgeProbe(
  override: Partial<AgeVerificationProbeEvidence> = {},
): AgeVerificationProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:59:30.000Z",
    durationMs: 654,
    provider: productionEnv.AGE_VERIFICATION_PROVIDER,
    serviceUrl: productionEnv.AGE_VERIFY_SERVICE_URL,
    jurisdiction: "US",
    providerVerificationId: "gocam-session-1",
    status: "verified",
    url: "https://go.cam/verify/session-1",
    terminal: {
      authorityVersion: "age_verified_callback_v1",
      verificationId: "age-verification-probe-1",
      verificationStatus: "verified",
      verifiedAt: "2026-06-24T23:59:20.000Z",
      callbackUrl: productionEnv.AGE_VERIFY_CALLBACK_URL,
      linkBackUrl: productionEnv.AGE_VERIFY_LINK_BACK_URL,
      providerEventId: "gocam-event-1",
      providerEventType: "age.verification",
      providerEventProcessedAt: "2026-06-24T23:59:20.000Z",
      providerEventTargetHash: "b".repeat(64),
      providerDeliveryCount: 2,
      providerDeliveryIds: ["gocam-delivery-1", "gocam-delivery-2"],
      providerDeliveryPayloadHashes: ["f".repeat(64), "f".repeat(64)],
      providerPayloadHash: "c".repeat(64),
      verificationEffectCount: 1,
      replayVerified: true,
    },
    error: null,
    ...override,
  };
}

function passingSentryProbe(
  service: SentryCanaryService = "main",
  override: Partial<SentryCanaryProbeEvidence> = {},
): SentryCanaryProbeEvidence {
  return {
    ok: true,
    checkedAt: "2026-06-24T23:59:00.000Z",
    durationMs: 321,
    provider: "sentry",
    service,
    emitter:
      service === "main"
        ? "main-nextjs"
        : service === "admin"
          ? "admin-nextjs"
          : service === "chat"
            ? "chat-node"
            : "gen-node",
    release: "idream@0123456789abcdef",
    correlationId: "sentry-canary-123",
    eventId: "0123456789abcdef0123456789abcdef",
    projectId: "987654",
    verified: true,
    verifiedAt: "2026-06-24T23:59:01.000Z",
    error: null,
    ...override,
  };
}

function passingSentryProbes() {
  return {
    sentryMainCanaryProbe: passingSentryProbe("main"),
    sentryAdminCanaryProbe: passingSentryProbe("admin"),
    sentryChatCanaryProbe: passingSentryProbe("chat"),
    sentryGenCanaryProbe: passingSentryProbe("gen"),
  };
}

function assessLaunchReadiness(
  options: Parameters<typeof assessLaunchReadinessRaw>[0] = {},
) {
  const revisionBound = {
    adminTextProbe: passingAdminTextProbe(),
    imageGenerationPersistenceProbe:
      passingGenerationPersistenceProbe("image"),
    videoGenerationPersistenceProbe:
      passingGenerationPersistenceProbe("video"),
    videoH3GenerationProbe: passingH3VideoProbe(),
    videoH3GenerationPersistenceProbe: passingGenerationPersistenceProbe(
      "video",
      {
        generationJobId: "job_video_h3_123",
        attemptId: "attempt_video_h3_123",
        profileKey: minimaxH3VideoProductionRecipe.profileKey,
        profileVersion: minimaxH3VideoProductionRecipe.recipeVersion,
        workflowKey: minimaxH3VideoProductionRecipe.workflowKey,
        workflowVersion: minimaxH3VideoProductionRecipe.workflowVersion,
      },
    ),
    ...options,
  } as Record<string, unknown>;
  for (const name of PROBE_NAMES) {
    const evidence = revisionBound[name];
    if (
      typeof evidence !== "object" ||
      evidence === null ||
      Array.isArray(evidence) ||
      "sourceRevision" in evidence
    ) {
      continue;
    }
    revisionBound[name] = {
      ...(evidence as Record<string, unknown>),
      sourceRevision: productionEnv.SENTRY_RELEASE,
    };
  }
  return assessLaunchReadinessRaw(
    revisionBound as Parameters<typeof assessLaunchReadinessRaw>[0],
  );
}

function failedIds(report: LaunchReadinessReport) {
  return report.checks
    .filter((check) => check.status === "fail")
    .map((check) => check.id);
}

function checkById(report: LaunchReadinessReport, id: string) {
  return report.checks.find((check) => check.id === id);
}

function envTemplateValues(relativePath: string) {
  const content = readFileSync(
    fileURLToPath(new URL(relativePath, import.meta.url)),
    "utf8",
  );
  return Object.fromEntries(
    content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && line.includes("="))
      .map((line) => {
        const separator = line.indexOf("=");
        return [line.slice(0, separator), line.slice(separator + 1)] as const;
      }),
  );
}

function dotenvContent(values: Record<string, string>) {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

describe("launch readiness", () => {
  it("does not treat a configured Sentry DSN as live observability evidence", () => {
    const report = assessLaunchReadiness({
      env: {
        APP_ENV: "production",
        SENTRY_DSN: "https://public@o123456.ingest.sentry.io/987654",
        SENTRY_MAIN_PROBE_REPORT: ".tmp/launch-sentry-main-probe.json",
        SENTRY_ADMIN_PROBE_REPORT: ".tmp/launch-sentry-admin-probe.json",
        SENTRY_CHAT_PROBE_REPORT: ".tmp/launch-sentry-chat-probe.json",
        SENTRY_GEN_PROBE_REPORT: ".tmp/launch-sentry-gen-probe.json",
      },
      now,
      sentryMainCanaryProbe: null,
      sentryAdminCanaryProbe: null,
      sentryChatCanaryProbe: null,
      sentryGenCanaryProbe: null,
    });

    expect(
      report.checks.find((check) => check.id === "sentry-dsn")?.status,
    ).toBe("pass");
    expect(
      report.checks.find((check) => check.id === "sentry-live-probe"),
    ).toMatchObject({
      status: "fail",
    });
  });

  it("requires an explicit production marker for browser Sentry", () => {
    const report = assessLaunchReadiness({
      env: {
        APP_ENV: "production",
        SENTRY_DSN: "https://public@o123456.ingest.sentry.io/987654",
        NEXT_PUBLIC_SENTRY_DSN:
          "https://public@o123456.ingest.sentry.io/987654",
      },
      now,
      sentryMainCanaryProbe: null,
      sentryAdminCanaryProbe: null,
      sentryChatCanaryProbe: null,
      sentryGenCanaryProbe: null,
    });

    expect(
      report.checks.find((check) => check.id === "sentry-browser-app-env"),
    ).toMatchObject({
      status: "fail",
    });
  });

  it("accepts fresh correlation-tagged Sentry canaries from all four runtimes", () => {
    const probe: SentryCanaryProbeEvidence = {
      ok: true,
      checkedAt: "2026-06-24T23:59:00.000Z",
      durationMs: 321,
      provider: "sentry",
      service: "main",
      emitter: "main-nextjs",
      release: "idream@0123456789abcdef",
      correlationId: "sentry-canary-123",
      eventId: "0123456789abcdef0123456789abcdef",
      projectId: "987654",
      verified: true,
      verifiedAt: "2026-06-24T23:59:01.000Z",
      error: null,
    };
    const report = assessLaunchReadiness({
      env: {
        APP_ENV: "production",
        SENTRY_DSN: "https://public@o123456.ingest.sentry.io/987654",
        SENTRY_RELEASE: "idream@0123456789abcdef",
        SENTRY_MAIN_PROBE_REPORT: ".tmp/launch-sentry-main-probe.json",
        SENTRY_ADMIN_PROBE_REPORT: ".tmp/launch-sentry-admin-probe.json",
        SENTRY_CHAT_PROBE_REPORT: ".tmp/launch-sentry-chat-probe.json",
        SENTRY_GEN_PROBE_REPORT: ".tmp/launch-sentry-gen-probe.json",
      },
      now,
      ...passingSentryProbes(),
      sentryMainCanaryProbe: probe,
    });

    expect(
      report.checks.find((check) => check.id === "sentry-live-probe"),
    ).toMatchObject({
      status: "pass",
    });
  });

  it.each([
    ["main", "sentryMainCanaryProbe"],
    ["admin", "sentryAdminCanaryProbe"],
    ["chat", "sentryChatCanaryProbe"],
    ["gen", "sentryGenCanaryProbe"],
  ] as const)(
    "rejects a missing %s runtime Sentry canary",
    (service, probeName) => {
      const report = assessLaunchReadiness({
        env: productionEnv,
        now,
        ...passingSentryProbes(),
        [probeName]: null,
      });

      expect(checkById(report, "sentry-live-probe")).toMatchObject({
        status: "fail",
      });
      expect(checkById(report, "sentry-live-probe")?.message).toContain(
        `${service} runtime report`,
      );
    },
  );

  it("fails closed when a probe report belongs to another source revision", () => {
    const imageProbe = passingImageProbe() as ImagePipelineProbeEvidence & {
      sourceRevision: string;
    };
    imageProbe.sourceRevision = "idream@stale-revision";
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: imageProbe,
      videoGenerationProbe: passingVideoProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      productConfigProbe: passingProductConfigProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      ...passingSentryProbes(),
      now,
    });

    expect(failedIds(report)).toContain("source-revision-authority");
  });

  it("binds the structured Gate report to its timestamp, release, evidence, and masked environment", () => {
    const first = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      productConfigProbe: passingProductConfigProbe(),
      now,
    });
    const second = assessLaunchReadiness({
      env: { ...productionEnv, BETTER_AUTH_SECRET: "another-secret-value-at-least-32-characters" },
      imagePipelineProbe: passingImageProbe({ terminal: null }),
      productConfigProbe: passingProductConfigProbe(),
      now,
    });

    expect(first).toMatchObject({
      generatedAt: now.toISOString(),
      sourceRevision: productionEnv.IDREAM_MAIN_SOURCE_REVISION,
    });
    expect(first.evidenceDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.environmentDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(second.evidenceDigest).not.toBe(first.evidenceDigest);
    expect(second.environmentDigest).toBe(first.environmentDigest);
  });

  it("fails closed when a signed service runtime belongs to another source revision", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      chatServiceProbe: passingChatServiceProbe({
        runtimeAuthority: {
          ...passingChatServiceProbe().runtimeAuthority,
          sourceRevision: "idream@stale-chat-runtime",
        },
      }),
      adminTextProbe: passingAdminTextProbe({
        adminSourceRevision: "idream@stale-admin-runtime",
      }),
      productConfigProbe: passingProductConfigProbe(),
      now,
    });

    expect(checkById(report, "source-revision-authority")?.message).toContain(
      "signed Chat runtime authority",
    );
    expect(checkById(report, "source-revision-authority")?.message).toContain(
      "Admin BFF and Main text runtime",
    );
  });

  it.each([
    ["main", "sentryMainCanaryProbe"],
    ["admin", "sentryAdminCanaryProbe"],
    ["chat", "sentryChatCanaryProbe"],
    ["gen", "sentryGenCanaryProbe"],
  ] as const)(
    "rejects a legacy %s Sentry report that does not prove its runtime emitter",
    (service, probeName) => {
      const report = assessLaunchReadiness({
        env: productionEnv,
        now,
        ...passingSentryProbes(),
        [probeName]: {
          ...passingSentryProbe(service),
          emitter: undefined,
        },
      });

      expect(checkById(report, "sentry-live-probe")).toMatchObject({
        status: "fail",
      });
      expect(checkById(report, "sentry-live-probe")?.message).toContain(
        `${service} runtime emitter`,
      );
    },
  );

  it.each([
    ["main", "sentryMainCanaryProbe", "admin"],
    ["admin", "sentryAdminCanaryProbe", "chat"],
    ["chat", "sentryChatCanaryProbe", "gen"],
    ["gen", "sentryGenCanaryProbe", "main"],
  ] as const)(
    "rejects a %s runtime report labeled as another service",
    (service, probeName, wrongService) => {
      const report = assessLaunchReadiness({
        env: productionEnv,
        now,
        ...passingSentryProbes(),
        [probeName]: passingSentryProbe(wrongService),
      });

      expect(checkById(report, "sentry-live-probe")).toMatchObject({
        status: "fail",
      });
      expect(checkById(report, "sentry-live-probe")?.message).toContain(
        `${service} runtime report service is not ${service}`,
      );
    },
  );

  it.each([
    ["main", "sentryMainCanaryProbe"],
    ["admin", "sentryAdminCanaryProbe"],
    ["chat", "sentryChatCanaryProbe"],
    ["gen", "sentryGenCanaryProbe"],
  ] as const)(
    "rejects a stale %s runtime Sentry canary",
    (service, probeName) => {
      const report = assessLaunchReadiness({
        env: productionEnv,
        now,
        ...passingSentryProbes(),
        [probeName]: passingSentryProbe(service, {
          checkedAt: "2026-06-20T00:00:00.000Z",
          verifiedAt: "2026-06-20T00:00:01.000Z",
        }),
      });

      expect(checkById(report, "sentry-live-probe")).toMatchObject({
        status: "fail",
      });
      expect(checkById(report, "sentry-live-probe")?.message).toContain(
        `${service} runtime probe is older`,
      );
    },
  );

  it("fails closed for an empty or local-development environment", () => {
    const report = assessLaunchReadiness({ env: {}, now });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toEqual(
      expect.arrayContaining([
        "app-env-production",
        "database-url",
        "web-surface-live-probe",
        "chat-provider-non-mock",
        "chat-service-live-probe",
        "voice-model-live-probe",
        "gen-image-provider",
        "pipeline-image-live-probe",
        "product-config-live-probe",
        "public-catalog-live-probe",
        "blob-bucket",
        "age-verification-live-probe",
        "blob-storage-live-probe",
        "payment-provider-live-probe",
        "sentry-dsn",
      ]),
    );
    expect(report.checks.map((check) => check.id)).not.toContain(
      "pipeline-api-url",
    );
    expect(report.checks.map((check) => check.id)).not.toContain(
      "pipeline-api-token",
    );
    expect(report.checks.map((check) => check.id)).not.toContain(
      "pipeline-image-model",
    );
  });

  it("does not require legacy pipeline credentials for a mock image provider", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_IMAGE_PROVIDER: "mock",
        PIPELINE_API_URL: "",
        PIPELINE_API_TOKEN: "",
        PIPELINE_IMAGE_MODEL_DEFAULT: "",
      },
      imagePipelineProbe: null,
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "gen-image-provider")?.status).toBe("fail");
    expect(report.checks.map((check) => check.id)).not.toContain(
      "pipeline-api-url",
    );
    expect(report.checks.map((check) => check.id)).not.toContain(
      "pipeline-api-token",
    );
    expect(report.checks.map((check) => check.id)).not.toContain(
      "pipeline-image-model",
    );
  });

  it("separates configured provider env from code implementation readiness", () => {
    const report = assessLaunchReadiness({
      env: { ...productionEnv, AGE_VERIFICATION_PROVIDER: "persona" },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toEqual(
      expect.arrayContaining(["age-verification-provider-implementation"]),
    );
    expect(failedIds(report)).not.toContain("chat-provider-non-mock");
    expect(failedIds(report)).not.toContain("chat-provider-implementation");
    expect(failedIds(report)).not.toContain("voice-provider-implementation");
    expect(failedIds(report)).not.toContain("payment-provider-implementation");
    expect(failedIds(report)).not.toContain(
      "moderation-provider-implementation",
    );
    expect(failedIds(report)).not.toContain("blob-provider-implementation");
    expect(failedIds(report)).not.toContain("gen-image-provider");
  });

  it("fails when production env is configured but the live image probe is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: null,
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("pipeline-image-live-probe");
  });

  it("fails closed when generation reports predate Blob authority evidence", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe({ blobAuthority: undefined }),
      videoGenerationProbe: passingVideoProbe({ blobAuthority: undefined }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        videoFeatureEnabled: true,
        activeVideoCharacterTemplates: 1,
        activeVideoFreeplayTemplates: 1,
        activeVideoPricingRules: 1,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "pipeline-image-live-probe")).toMatchObject({
      status: "fail",
    });
    expect(checkById(report, "video-generation-live-probe")).toMatchObject({
      status: "fail",
    });
    expect(checkById(report, "pipeline-image-live-probe")?.message).toContain(
      "Blob authority",
    );
    expect(checkById(report, "video-generation-live-probe")?.message).toContain(
      "Blob authority",
    );
  });

  it("rejects generation reports bound to a different Blob target", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe({
        blobAuthority: {
          provider: "r2",
          endpoint: "https://different.r2.cloudflarestorage.com",
          bucket: productionEnv.BLOB_BUCKET,
          root: null,
        },
      }),
      videoGenerationProbe: passingVideoProbe({
        blobAuthority: {
          provider: "r2",
          endpoint: productionEnv.BLOB_ENDPOINT,
          bucket: "different-private-media",
          root: null,
        },
      }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        videoFeatureEnabled: true,
        activeVideoCharacterTemplates: 1,
        activeVideoFreeplayTemplates: 1,
        activeVideoPricingRules: 1,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "pipeline-image-live-probe")?.message).toContain(
      "Blob endpoint",
    );
    expect(checkById(report, "video-generation-live-probe")?.message).toContain(
      "Blob bucket",
    );
  });

  it("rejects Gen Blob provider drift even when reports match the Gen override", () => {
    const driftedBlobAuthority = {
      provider: "s3",
      endpoint: productionEnv.BLOB_ENDPOINT,
      bucket: productionEnv.BLOB_BUCKET,
      root: null,
    } as const;
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_BLOB_PROVIDER: "s3",
      },
      imagePipelineProbe: passingImageProbe({
        blobAuthority: driftedBlobAuthority,
      }),
      videoGenerationProbe: passingVideoProbe({
        blobAuthority: driftedBlobAuthority,
      }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        videoFeatureEnabled: true,
        activeVideoCharacterTemplates: 1,
        activeVideoFreeplayTemplates: 1,
        activeVideoPricingRules: 1,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "pipeline-image-live-probe")?.message).toContain(
      "does not match Main BLOB_PROVIDER",
    );
    expect(checkById(report, "video-generation-live-probe")?.message).toContain(
      "does not match Main BLOB_PROVIDER",
    );
  });

  it("rejects a Gen env file target that drifts from Main even when the probe still matches Main", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        IDREAM_GEN_BLOB_ENDPOINT:
          "https://different-gen.r2.cloudflarestorage.com",
        IDREAM_GEN_BLOB_BUCKET: "different-gen-bucket",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "pipeline-image-live-probe")?.message).toContain(
      "configured Gen Blob endpoint/bucket does not match Main authority",
    );
  });

  it("passes the generation image provider check for a backend (ComfyUI) deploy", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_IMAGE_PROVIDER: "backend",
        COMFYUI_API_URL: "https://comfyui.ourdream.internal",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "gen-image-provider")?.status).toBe("pass");
    expect(checkById(report, "comfyui-api-url")?.status).toBe("pass");
    expect(failedIds(report)).not.toContain("gen-image-provider");
    expect(failedIds(report)).not.toContain("comfyui-api-url");
    // A backend deploy skips legacy gateway credentials but still requires a
    // real workflow-bound TerminalRecord probe through the backend adapter.
    expect(failedIds(report)).not.toContain("pipeline-image-live-probe");
    expect(report.checks.map((check) => check.id)).not.toContain(
      "pipeline-api-url",
    );
    expect(report.checks.map((check) => check.id)).not.toContain(
      "pipeline-api-token",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "pipeline-image-live-probe",
    );
  });

  it("rejects a backend image probe that does not cover the active public binding", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_IMAGE_PROVIDER: "backend",
        COMFYUI_API_URL: "https://comfyui.ourdream.internal",
      },
      imagePipelineProbe: passingImageProbe({
        model: "unrelated-model",
        workflowKey: "unrelated-workflow",
        workflowVersion: 9,
      }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(checkById(report, "pipeline-image-live-probe")?.message).toContain(
      "does not cover active public image profile binding",
    );
  });

  it("rejects a legacy image report without immutable terminal evidence", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe({ terminal: undefined }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(checkById(report, "pipeline-image-live-probe")?.message).toContain(
      "predates immutable terminal record evidence",
    );
  });

  it("does not treat a Gen provider terminal record as Main persistence evidence", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      productConfigProbe: passingProductConfigProbe(),
      imageGenerationPersistenceProbe: null,
      now,
    });

    expect(checkById(report, "pipeline-image-live-probe")?.status).toBe(
      "pass",
    );
    expect(
      checkById(report, "generation-image-main-persistence")?.status,
    ).toBe("fail");
  });

  it("requires fresh exact Main generation finalization evidence", () => {
    const base = passingGenerationPersistenceProbe("image");
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      productConfigProbe: passingProductConfigProbe(),
      imageGenerationPersistenceProbe: passingGenerationPersistenceProbe(
        "image",
        {
          checkedAt: "2026-06-24T23:59:00.000Z",
          observedAt: "2026-06-23T23:59:00.000Z",
          terminal: { ...base.terminal, deliveredCount: 0 },
        },
      ),
      now,
    });

    expect(
      checkById(report, "generation-image-main-persistence"),
    ).toMatchObject({ status: "fail" });
    expect(
      checkById(report, "generation-image-main-persistence")?.message,
    ).toContain("artifact, delivery, and MediaAsset counts do not match");
  });

  it("fails closed when a backend image deploy has no live generation probe", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_IMAGE_PROVIDER: "backend",
        COMFYUI_API_URL: "https://comfyui.ourdream.internal",
      },
      imagePipelineProbe: null,
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("pipeline-image-live-probe");
  });

  it("fails the ComfyUI URL check for an explicitly empty image endpoint", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_IMAGE_PROVIDER: "backend",
        COMFYUI_API_URL: undefined,
        COMFYUI_IMAGE_API_URL: "",
      },
      imagePipelineProbe: null,
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(checkById(report, "comfyui-api-url")?.status).toBe("fail");
    expect(failedIds(report)).toContain("comfyui-api-url");
  });

  it("binds backend image checks and evidence to Gen's ComfyUI authority", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_IMAGE_PROVIDER: "backend",
        COMFYUI_API_URL: "https://main-comfy.ourdream.internal",
        IDREAM_GEN_COMFYUI_IMAGE_API_URL: "https://gen-comfy.ourdream.internal",
      },
      imagePipelineProbe: passingImageProbe({
        backendTarget: "https://main-comfy.ourdream.internal",
      }),
      now,
    });

    expect(checkById(report, "pipeline-image-live-probe")?.message).toContain(
      "Gen ComfyUI authority",
    );
  });



  it("accepts a Draw Things-only backend deploy without requiring ComfyUI", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_IMAGE_PROVIDER: "backend",
        GEN_VIDEO_PROVIDER: "mock",
        COMFYUI_API_URL: undefined,
        COMFYUI_IMAGE_API_URL: "",
        DRAWTHINGS_CLI: "/opt/drawthings/draw-things-cli",
      },
      imagePipelineProbe: null,
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "gen-image-provider")?.status).toBe("pass");
    expect(checkById(report, "drawthings-cli")?.status).toBe("pass");
    expect(report.checks.map((check) => check.id)).not.toContain(
      "comfyui-api-url",
    );
  });

  it("requires a shared production BullMQ prefix across Main and Gen", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        BULLMQ_PREFIX: "idream:gen",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("bullmq-prefix");
  });

  it.each([
    ["IDREAM_ADMIN_APP_ENV", "development", "app-env-production"],
    ["IDREAM_CHAT_APP_ENV", "development", "app-env-production"],
    ["IDREAM_GEN_APP_ENV", "development", "app-env-production"],
    ["IDREAM_GEN_BULLMQ_PREFIX", "idream:gen", "bullmq-prefix"],
    ["IDREAM_CHAT_INTERNAL_TOKEN", "wrong-chat-token", "internal-token"],
    ["IDREAM_GEN_INTERNAL_TOKEN", "wrong-gen-token", "internal-token"],
    ["IDREAM_ADMIN_INTERNAL_TOKEN", "wrong-admin-token", "internal-token"],
    [
      "IDREAM_ADMIN_SOURCE_REVISION",
      "idream@another-revision",
      "source-revision-authority",
    ],
    [
      "IDREAM_CHAT_BFF_SIGNING_SECRET",
      "wrong-chat-bff-secret-0123456789abcdef",
      "chat-bff-signing-secret",
    ],
    [
      "IDREAM_ADMIN_BFF_SIGNING_SECRET",
      "wrong-admin-bff-secret-0123456789abcdef",
      "admin-bff-signing-secret",
    ],
  ] as const)(
    "fails %s when a service env authority drifts",
    (key, value, expectedFailure) => {
      const report = assessLaunchReadiness({
        env: {
          ...productionEnv,
          IDREAM_ADMIN_APP_ENV: "production",
          IDREAM_CHAT_APP_ENV: "production",
          IDREAM_GEN_APP_ENV: "production",
          IDREAM_GEN_BULLMQ_PREFIX: productionEnv.BULLMQ_PREFIX,
          IDREAM_CHAT_INTERNAL_TOKEN: productionEnv.INTERNAL_TOKEN,
          IDREAM_GEN_INTERNAL_TOKEN: productionEnv.INTERNAL_TOKEN,
          IDREAM_ADMIN_INTERNAL_TOKEN: productionEnv.INTERNAL_TOKEN,
          IDREAM_CHAT_BFF_SIGNING_SECRET:
            productionEnv.CHAT_BFF_SIGNING_SECRET,
          IDREAM_ADMIN_BFF_SIGNING_SECRET:
            productionEnv.ADMIN_BFF_SIGNING_SECRET,
          IDREAM_MAIN_SOURCE_REVISION: productionEnv.SENTRY_RELEASE,
          IDREAM_ADMIN_SOURCE_REVISION: productionEnv.SENTRY_RELEASE,
          IDREAM_CHAT_SOURCE_REVISION: productionEnv.SENTRY_RELEASE,
          IDREAM_GEN_SOURCE_REVISION: productionEnv.SENTRY_RELEASE,
          [key]: value,
        },
      });

      expect(failedIds(report)).toContain(expectedFailure);
    },
  );

  it("requires Better Auth to use the public production origin", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        BETTER_AUTH_URL: "http://localhost:3000",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("better-auth-url");
  });

  it("does not substitute Better Auth for a missing main-site origin", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        MAIN_WEB_URL: undefined,
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("main-web-url");
    expect(failedIds(report)).toContain("web-surface-live-probe");
  });

  it("does not classify bracketed IPv6 loopback as a public production origin", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        BETTER_AUTH_URL: "https://[::1]:3000",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("better-auth-url");
  });

  it("does not classify private origins as public HTTPS", () => {
    for (const url of [
      "https://10.0.0.1",
      "https://100.64.0.1",
      "https://169.254.1.1",
      "https://172.16.0.1",
      "https://192.168.1.1",
      "https://[fc00::1]",
      "https://[fe80::1]",
      "https://auth.local",
      "https://auth.internal",
    ]) {
      const report = assessLaunchReadiness({
        env: {
          ...productionEnv,
          BETTER_AUTH_URL: url,
        },
      });

      expect(checkById(report, "better-auth-url")?.status, url).toBe("fail");
    }
  });

  it("requires the split chat service to use durable file storage", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        CHAT_FS_ROOT: "./data/chat",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("chat-fs-root");
    const check = checkById(report, "chat-fs-root");
    expect(check?.remediation).toContain("AgentRun evidence and local boundaries");
    expect(check?.remediation).toContain("product sessions, Turns, attachments and billing stay in Main PostgreSQL");
  });

  it("requires public age verification return and callback URLs", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        AGE_VERIFY_LINK_BACK_URL:
          "http://localhost:3000/age-verification/return",
        AGE_VERIFY_CALLBACK_URL: "",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toEqual(
      expect.arrayContaining([
        "age-verification-link-back-url",
        "age-verification-callback-url",
      ]),
    );
  });

  it("requires packages/chat to use a real model", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        CHAT_MODEL_PROVIDER: "mock",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("chat-model-provider");
  });

  it("rejects development-looking secrets even when they are long enough", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        BETTER_AUTH_SECRET: "dev-better-auth-secret-bypass-for-local-check",
        INTERNAL_TOKEN: "development-internal-token-0123456789",
        CRON_SECRET: "local-check-cron-token-0123456789",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toEqual(
      expect.arrayContaining([
        "better-auth-secret",
        "internal-token",
        "cron-secret",
        "service-token-separation",
      ]),
    );
  });

  it("fails when production template placeholders are copied unchanged", () => {
    const templateEnv = envTemplateValues("../../.env.production.example");
    const report = assessLaunchReadiness({
      env: templateEnv,
      imagePipelineProbe: passingImageProbe({
        pipelineUrl: templateEnv.PIPELINE_API_URL,
        model: templateEnv.PIPELINE_IMAGE_MODEL_DEFAULT,
      }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe({
        provider: templateEnv.BLOB_PROVIDER,
        endpoint: templateEnv.BLOB_ENDPOINT,
        bucket: templateEnv.BLOB_BUCKET,
      }),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe({
        provider: templateEnv.MODERATION_PROVIDER,
        serviceUrl: templateEnv.MODERATION_SERVICE_URL,
      }),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toEqual(
      expect.arrayContaining([
        "database-url",
        "chat-model-api-key",
        "payment-btcpay-base-url",
        "blob-endpoint",
        "sentry-dsn",
      ]),
    );
  });

  it("parses launch gate CLI options for env files and JSON output", () => {
    expect(
      parseLaunchReadinessCliArgs([
        "--launch-env-file",
        "prod.env",
        "--report",
        ".tmp/gate.json",
        "--json",
      ]),
    ).toEqual({
      envFile: "prod.env",
      reportFile: ".tmp/gate.json",
      help: false,
      json: true,
    });
    expect(parseLaunchReadinessCliArgs(["--env-file", "prod.env"])).toEqual({
      envFile: "prod.env",
      help: false,
      json: false,
    });
    expect(parseLaunchReadinessCliArgs(["--launch-env-file=prod.env"])).toEqual(
      {
        envFile: "prod.env",
        help: false,
        json: false,
      },
    );
    expect(parseLaunchReadinessCliArgs(["--env-file=prod.env"])).toEqual({
      envFile: "prod.env",
      help: false,
      json: false,
    });
    expect(parseLaunchReadinessCliArgs([
      "--launch-env-file",
      "main.env",
      "--admin-env-file=admin.env",
      "--chat-env-file=chat.env",
      "--gen-env-file",
      "gen.env",
    ])).toEqual({
      envFile: "main.env",
      adminEnvFile: "admin.env",
      chatEnvFile: "chat.env",
      genEnvFile: "gen.env",
      help: false,
      json: false,
    });
    expect(() => parseLaunchReadinessCliArgs(["--launch-env-file"])).toThrow(
      "--launch-env-file requires a path",
    );
    expect(() => parseLaunchReadinessCliArgs(["--admin-env-file"])).toThrow(
      "--admin-env-file requires a path",
    );
    expect(() => parseLaunchReadinessCliArgs(["--report"])).toThrow(
      "--report requires a path",
    );
    expect(() => parseLaunchReadinessCliArgs(["--unknown"])).toThrow(
      "Unknown option: --unknown",
    );
  });

  it("writes the exact structured Gate report to an operator-selected artifact", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "idream-launch-report-"));
    try {
      const target = path.join(dir, "nested", "gate.json");
      const report = assessLaunchReadiness({ env: productionEnv, now });
      await writeLaunchReadinessReport(target, report);
      expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(report);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads isolated production service env files with file values taking precedence", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "idream-launch-"));
    try {
      const envFile = path.join(dir, "production.env");
      writeFileSync(
        envFile,
        dotenvContent({ ...productionEnv, LAUNCH_SCOPE: "core" }),
      );

      const loadedEnv = loadRecoveryServiceEnvironment({
        workspaceRoot: dir,
        launchEnvFile: envFile,
        chatEnvFile: envFile,
        genEnvFile: envFile,
        processEnv: {
          NODE_ENV: "test",
          APP_ENV: "development",
          DATABASE_URL: "file:./dev.db",
          CHAT_PROVIDER: "mock",
        },
        loadDefaultFiles: false,
      });
      const report = assessLaunchReadiness({
        env: loadedEnv,
        imagePipelineProbe: passingImageProbe(),
        ageVerificationProbe: passingAgeProbe(),
        blobStorageProbe: passingBlobProbe(),
        chatModelProbe: passingChatProbe(),
        voiceModelProbe: passingVoiceProbe(),
        chatServiceProbe: passingChatServiceProbe(),
        paymentProviderProbe: passingPaymentProbe(),
        safetyGatewayProbe: passingSafetyProbe(),
        productConfigProbe: passingProductConfigProbe(),
        webSurfaceProbe: passingWebSurfaceProbe(),
        publicCatalogProbe: passingPublicCatalogProbe(),
        ...passingSentryProbes(),
        now,
      });

      expect(loadedEnv.APP_ENV).toBe("production");
      expect(loadedEnv.LAUNCH_SCOPE).toBe("core");
      expect(loadedEnv.DATABASE_URL).toBe(productionEnv.DATABASE_URL);
      expect(loadedEnv.CHAT_PROVIDER).toBe("pipeline");
      expect(
        report.ok,
        checkById(report, "source-revision-authority")?.message,
      ).toBe(true);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("does not inherit product credentials omitted from an explicit launch env file", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "idream-launch-isolated-"));
    try {
      const envFile = path.join(dir, "production.env");
      writeFileSync(
        envFile,
        "APP_ENV=production\nMAIN_WEB_URL=https://ourdream.ai\n",
      );

      const loadedEnv = loadRecoveryServiceEnvironment({
        workspaceRoot: dir,
        launchEnvFile: envFile,
        chatEnvFile: envFile,
        genEnvFile: envFile,
        processEnv: {
          NODE_ENV: "test",
          PATH: "/usr/bin:/bin",
          DATABASE_URL: productionEnv.DATABASE_URL,
          CHAT_MODEL_API_KEY: productionEnv.CHAT_MODEL_API_KEY,
          PAYMENT_PROVIDER_PROBE_REPORT:
            productionEnv.PAYMENT_PROVIDER_PROBE_REPORT,
        },
        loadDefaultFiles: false,
      });

      expect(loadedEnv).toMatchObject({
        APP_ENV: "production",
        MAIN_WEB_URL: "https://ourdream.ai",
        PATH: "/usr/bin:/bin",
      });
      expect(loadedEnv.DATABASE_URL).toBeUndefined();
      expect(loadedEnv.CHAT_MODEL_API_KEY).toBe("");
      expect(loadedEnv.PAYMENT_PROVIDER_PROBE_REPORT).toBeUndefined();
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("includes launch preflight failures in an otherwise passing report", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      ...passingSentryProbes(),
      now,
      preflightChecks: [
        {
          id: "launch-env-file",
          area: "Runtime",
          status: "fail",
          message:
            "Launch env file does not exist: .tmp/production-launch.env.",
          remediation: "Create the production launch env file.",
        },
      ],
    });

    expect(report.ok).toBe(false);
    expect(report.checks[0]).toMatchObject({
      id: "launch-env-file",
      status: "fail",
    });
    expect(failedIds(report)).toContain("launch-env-file");
  });

  it("fails the launch backlog authority for exact failed Main to Chat carriers", async () => {
    const count = vi.fn().mockResolvedValue(48);

    await expect(inspectMainToChatFailedBacklog({
      mainOutboxEvent: { count },
    })).resolves.toEqual({
      ok: false,
      failed: 48,
    });
    expect(count).toHaveBeenCalledWith({
      where: {
        eventType: {
          in: [
            ...Object.values(MAIN_TO_CHAT_EVENTS),
            ...Object.values(LEGACY_MAIN_TO_CHAT_EVENTS),
          ],
        },
        status: "failed",
      },
    });
  });

  it("passes the launch backlog authority when every Main to Chat carrier is recoverable or terminal", async () => {
    const count = vi.fn().mockResolvedValue(0);

    await expect(inspectMainToChatFailedBacklog({
      mainOutboxEvent: { count },
    })).resolves.toEqual({
      ok: true,
      failed: 0,
    });
  });

  it("fails when the live image probe did not complete a generation", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe({
        ok: false,
        terminal: {
          ref: "gen/terminal-records/attempt_probe/terminal.json",
          checksum: "b".repeat(64),
          outcome: "failed",
          assets: 0,
          error: { code: "timeout", message: "Pipeline timed out" },
        },
      }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      ...passingSentryProbes(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("pipeline-image-live-probe");
  });

  it("fails when the live image probe is stale", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe({
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("pipeline-image-live-probe");
  });

  it("fails when production env is configured but the live blob storage probe is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: null,
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("blob-storage-live-probe");
  });

  it("fails when the live blob storage probe cannot read matching bytes", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe({
        readback: {
          ok: true,
          source: "signed-url",
          status: 200,
          bytes: 12,
          matches: false,
          sha256: "mismatch",
          error: null,
        },
      }),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("blob-storage-live-probe");
  });

  it("fails when the live blob storage probe is stale", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe({
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("blob-storage-live-probe");
  });

  it("fails when production env opts into the live safety gateway but the probe is missing", () => {
    const report = assessLaunchReadiness({
      env: externalModerationEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: null,
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("safety-gateway-live-probe");
  });

  it("fails when the opted-in live safety gateway probe blocks benign text", () => {
    const report = assessLaunchReadiness({
      env: externalModerationEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe({
        provider: externalModerationEnv.MODERATION_PROVIDER,
        serviceUrl: externalModerationEnv.MODERATION_SERVICE_URL,
        ok: false,
        status: "blocked",
        policyCode: "false_positive",
        confidence: 0.91,
      }),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("safety-gateway-live-probe");
  });

  it("fails when the opted-in live safety gateway probe is stale", () => {
    const report = assessLaunchReadiness({
      env: externalModerationEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe({
        provider: externalModerationEnv.MODERATION_PROVIDER,
        serviceUrl: externalModerationEnv.MODERATION_SERVICE_URL,
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("safety-gateway-live-probe");
  });

  it("fails when production env is configured but the live chat service probe is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: null,
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("chat-service-live-probe");
  });

  it("preserves dedicated actor, no-memory authority, and cleanup evidence when loading a probe report", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "idream-chat-probe-"));
    try {
      const reportPath = path.join(dir, "chat-service.json");
      writeFileSync(reportPath, JSON.stringify(passingChatServiceProbe()));
      const report = assessLaunchReadiness({
        env: {
          ...productionEnv,
          CHAT_SERVICE_PROBE_REPORT: reportPath,
        },
        imagePipelineProbe: passingImageProbe(),
        ageVerificationProbe: passingAgeProbe(),
        blobStorageProbe: passingBlobProbe(),
        chatModelProbe: passingChatProbe(),
        voiceModelProbe: passingVoiceProbe(),
        paymentProviderProbe: passingPaymentProbe(),
        safetyGatewayProbe: passingSafetyProbe(),
        productConfigProbe: passingProductConfigProbe(),
        webSurfaceProbe: passingWebSurfaceProbe(),
        publicCatalogProbe: passingPublicCatalogProbe(),
        now,
      });

      expect(
        report.checks.find((check) => check.id === "chat-service-live-probe"),
      ).toMatchObject({
        status: "pass",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires Pi proof and a stable Scene anchor for regenerated turns", () => {
    const passing = passingChatServiceProbe();
    const failingReport = assessLaunchReadiness({
      env: productionEnv,
      chatServiceProbe: passingChatServiceProbe({
        conversation: {
          ...passing.conversation,
          regenerateAnchor: {
            ...passing.conversation?.regenerateAnchor,
            regeneratedRuntime: { ...passingRuntimeEvidence("normal"), ok: false },
          },
        },
      }),
      now,
    });
    const message = failingReport.checks.find(
      (check) => check.id === "chat-service-live-probe",
    )?.message;
    expect(message).toContain("latest-turn regenerate anchoring");

    const recallFailure = assessLaunchReadiness({
      env: productionEnv,
      chatServiceProbe: passingChatServiceProbe({
        conversation: {
          ...passing.conversation,
          regenerateAnchor: {
            ...passing.conversation?.regenerateAnchor,
            memorySearchHit: false,
          },
        },
      }),
      now,
    });
    expect(recallFailure.checks.find(
      (check) => check.id === "chat-service-live-probe",
    )?.message).toContain("latest-turn regenerate anchoring");

    const sceneMismatch = assessLaunchReadiness({
      env: productionEnv,
      chatServiceProbe: passingChatServiceProbe({
        conversation: {
          ...passing.conversation,
          regenerateAnchor: {
            ...passing.conversation?.regenerateAnchor,
            regeneratedSceneVersion: 3,
          },
        },
      }),
      now,
    });
    expect(sceneMismatch.checks.find(
      (check) => check.id === "chat-service-live-probe",
    )?.message).toContain("latest-turn regenerate anchoring");

    const fractionalScene = assessLaunchReadiness({
      env: productionEnv,
      chatServiceProbe: passingChatServiceProbe({
        conversation: {
          ...passing.conversation,
          regenerateAnchor: {
            ...passing.conversation?.regenerateAnchor,
            regeneratedAttempt: 1.5,
          },
        },
      }),
      now,
    });
    expect(fractionalScene.checks.find(
      (check) => check.id === "chat-service-live-probe",
    )?.message).toContain("latest-turn regenerate anchoring");
  });

  it("fails when the signed Chat probe observed a different Chat FS authority", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      chatServiceProbe: passingChatServiceProbe({
        runtimeAuthority: {
          ok: true,
          status: 200,
          chatFsRootFingerprint: chatFsRootFingerprint(
            "/var/lib/idream/chat-other",
          ),
          error: null,
        },
      }),
      now,
    });

    expect(
      report.checks.find((check) => check.id === "chat-service-live-probe"),
    ).toMatchObject({ status: "fail" });
    expect(
      report.checks.find((check) => check.id === "chat-service-live-probe")
        ?.message,
    ).toContain("CHAT_FS_ROOT");
  });

  it("fails when the live chat service probe cannot complete a signed request", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe({
        ok: false,
        signedRequest: {
          ok: false,
          status: 401,
          error: "HTTP 401",
        },
        error: {
          code: "chat_service_probe_failed",
          message: "bad signature",
        },
      }),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("chat-service-live-probe");
  });

  it("fails when the live chat service probe does not use the dedicated audit actor", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe({
        userId: "seed-dev-user",
        actorDataClass: "internal",
        dedicatedActor: false,
      }),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(
      report.checks.find((check) => check.id === "chat-service-live-probe")
        ?.message,
    ).toContain("probe actor is not classified as audit");
    expect(
      report.checks.find((check) => check.id === "chat-service-live-probe")
        ?.message,
    ).toContain(
      "probe user id is not the dedicated actor seed-chat-probe-user",
    );
  });

  it("fails when the live chat service probe does not prove unsigned requests are rejected", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe({
        ok: false,
        unsignedRequest: {
          ok: false,
          status: 200,
          error: "HTTP 200",
        },
      }),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("chat-service-live-probe");
  });

  it("fails when the live chat service probe skips the conversation smoke", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe({
        ok: false,
        conversation: {
          ok: false,
          attempted: false,
          createSession: { ok: false, error: "skipped" },
          sendMessage: { ok: false, error: "skipped" },
          stream: { ok: false, error: "skipped" },
          getSession: { ok: false, error: "skipped" },
          noMemory: { ok: false, error: "skipped" },
          blockedInput: { ok: false, error: "skipped" },
          error: "CHAT_SERVICE_PROBE_CHARACTER_ID not set",
        },
      }),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("chat-service-live-probe");
    expect(
      report.checks.find((check) => check.id === "chat-service-live-probe")
        ?.message,
    ).toContain("conversation smoke did not complete");
  });

  it("fails when the live chat service probe cannot prove no-memory authority or cleanup", () => {
    const passing = passingChatServiceProbe();
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe({
        conversation: {
          ...passing.conversation,
          noMemory: {
            ...passing.conversation?.noMemory,
            ok: false,
            authorityPinned: false,
          },
          cleanup: {
            ...passing.conversation?.cleanup,
            ok: false,
            sessionGone: false,
          },
        },
      }),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    const message = report.checks.find(
      (check) => check.id === "chat-service-live-probe",
    )?.message;
    expect(message).toContain(
      "conversation smoke did not prove no-memory turn authority",
    );
    expect(message).toContain(
      "conversation smoke did not clean its audit state",
    );
  });

  it("fails when the live chat service probe is stale", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe({
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("chat-service-live-probe");
  });

  it("does not treat the raw provider diagnostic as Chat launch authority", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: null,
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(failedIds(report)).not.toContain("chat-model-live-probe");
    expect(report.checks.map((check) => check.id)).not.toContain(
      "chat-model-live-probe",
    );
  });

  it("fails when production env is configured but the live voice model probe is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: null,
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("voice-model-live-probe");
  });

  it("fails when the live voice model probe returns no voice asset", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe({
        ok: false,
        key: null,
        audioDurationMs: 0,
        bytes: 0,
        error: {
          code: "voice_request_failed",
          message: "gateway unavailable",
        },
      }),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("voice-model-live-probe");
  });

  it("supports Pocket TTS in the system voice provider slot", () => {
    expect(
      currentLaunchCapabilities.mainProviderImplementations.VOICE_PROVIDER,
    ).toContain("pocket-tts");
  });

  it("requires the Pocket catalog lifecycle when Pocket owns system speech", () => {
    const pocketEnv = {
      ...productionEnv,
      VOICE_PROVIDER: "pocket-tts",
      POCKET_TTS_API_URL: "https://pocket.ourdream.internal/v1",
      POCKET_TTS_MODEL: "pocket-tts",
    };
    const input = {
      env: pocketEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    };
    const catalogBroken = assessLaunchReadiness({
      ...input,
      voiceModelProbe: passingVoiceProbe({
        provider: "pocket-tts",
        baseUrl: pocketEnv.POCKET_TTS_API_URL,
        model: pocketEnv.POCKET_TTS_MODEL,
        voiceId: "alba",
        contentType: "audio/wav",
        voiceCloningAvailable: false,
        voiceCloneVerified: null,
        voiceCatalogAvailable: true,
        voiceCatalogVerified: false,
        voiceCatalogSize: 21,
      }),
    });
    const catalogReady = assessLaunchReadiness({
      ...input,
      voiceModelProbe: passingVoiceProbe({
        provider: "pocket-tts",
        baseUrl: pocketEnv.POCKET_TTS_API_URL,
        model: pocketEnv.POCKET_TTS_MODEL,
        voiceId: "alba",
        contentType: "audio/wav",
        voiceCloningAvailable: false,
        voiceCloneVerified: null,
        voiceCatalogAvailable: true,
        voiceCatalogVerified: true,
        voiceCatalogSize: 21,
      }),
    });

    expect(checkById(catalogBroken, "voice-model-live-probe")?.message).toContain(
      "Pocket TTS probe did not complete preset alias, synthesize, and delete",
    );
    expect(checkById(catalogReady, "voice-model-live-probe")?.status).toBe(
      "pass",
    );
  });

  it("requires official Pocket TTS evidence when it owns Character Voice Identity", () => {
    const pocketEnv = {
      ...productionEnv,
      VOICE_PROVIDER: "fish-audio",
      VOICE_IDENTITY_PROVIDER: "pocket-tts",
      FISH_AUDIO_API_URL: "https://fish.ourdream.internal/v1",
      FISH_AUDIO_MODEL: "fish-audio-s2-pro-8bit",
      POCKET_TTS_API_URL: "https://pocket.ourdream.internal/v1",
      POCKET_TTS_MODEL: "pocket-tts",
    };
    const input = {
      env: pocketEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    };
    const missingEvidence = assessLaunchReadiness({
      ...input,
      voiceModelProbe: passingVoiceProbe({
        provider: "fish-audio",
        baseUrl: pocketEnv.FISH_AUDIO_API_URL,
        model: pocketEnv.FISH_AUDIO_MODEL,
        voiceCloningAvailable: true,
        voiceCloneVerified: true,
      }),
    });
    const catalogBroken = assessLaunchReadiness({
      ...input,
      voiceModelProbe: passingVoiceProbe({
        provider: "fish-audio",
        baseUrl: pocketEnv.FISH_AUDIO_API_URL,
        model: pocketEnv.FISH_AUDIO_MODEL,
        voiceCloningAvailable: true,
        voiceCloneVerified: true,
        identity: passingPocketIdentityProbe({ voiceCatalogVerified: false }),
      }),
    });
    const catalogReady = assessLaunchReadiness({
      ...input,
      voiceModelProbe: passingVoiceProbe({
        provider: "fish-audio",
        baseUrl: pocketEnv.FISH_AUDIO_API_URL,
        model: pocketEnv.FISH_AUDIO_MODEL,
        voiceCloningAvailable: true,
        voiceCloneVerified: true,
        identity: passingPocketIdentityProbe(),
      }),
    });

    expect(
      checkById(missingEvidence, "voice-model-live-probe")?.message,
    ).toContain("Pocket TTS identity probe evidence is missing");
    expect(checkById(catalogBroken, "voice-model-live-probe")?.message).toContain(
      "Pocket TTS identity probe did not complete preset alias, synthesize, and delete",
    );
    expect(checkById(catalogReady, "voice-model-live-probe")?.status).toBe(
      "pass",
    );
  });

  it("requires Fish Audio probe evidence to include resident MLX cloning", () => {
    const fishEnv = {
      ...productionEnv,
      VOICE_PROVIDER: "fish-audio",
      FISH_AUDIO_API_URL: "https://fish.ourdream.internal/v1",
      FISH_AUDIO_MODEL: "fish-audio-s2-pro-8bit",
    };
    const report = assessLaunchReadiness({
      env: fishEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe({
        provider: "fish-audio",
        baseUrl: fishEnv.FISH_AUDIO_API_URL,
        model: fishEnv.FISH_AUDIO_MODEL,
        voiceCloningAvailable: true,
        voiceCloneVerified: true,
      }),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "voice-model-live-probe")?.status).toBe("pass");
  });

  it("preserves Pocket TTS catalog evidence when loading the voice probe report", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "idream-voice-probe-"));
    try {
      const reportPath = path.join(dir, "voice-model.json");
      const pocketEnv = {
        ...productionEnv,
        VOICE_PROVIDER: "fish-audio",
        VOICE_IDENTITY_PROVIDER: "pocket-tts",
        FISH_AUDIO_API_URL: "https://fish.ourdream.internal/v1",
        FISH_AUDIO_MODEL: "fish-audio-s2-pro-8bit",
        POCKET_TTS_API_URL: "https://pocket.ourdream.internal/v1",
        POCKET_TTS_MODEL: "pocket-tts",
        VOICE_MODEL_PROBE_REPORT: reportPath,
      };
      writeFileSync(
        reportPath,
        JSON.stringify(
          passingVoiceProbe({
            provider: "fish-audio",
            baseUrl: pocketEnv.FISH_AUDIO_API_URL,
            model: pocketEnv.FISH_AUDIO_MODEL,
            voiceCloningAvailable: true,
            voiceCloneVerified: true,
            identity: passingPocketIdentityProbe(),
          }),
        ),
      );
      const report = assessLaunchReadiness({
        env: pocketEnv,
        imagePipelineProbe: passingImageProbe(),
        ageVerificationProbe: passingAgeProbe(),
        blobStorageProbe: passingBlobProbe(),
        chatModelProbe: passingChatProbe(),
        chatServiceProbe: passingChatServiceProbe(),
        paymentProviderProbe: passingPaymentProbe(),
        safetyGatewayProbe: passingSafetyProbe(),
        productConfigProbe: passingProductConfigProbe(),
        webSurfaceProbe: passingWebSurfaceProbe(),
        publicCatalogProbe: passingPublicCatalogProbe(),
        now,
      });

      expect(checkById(report, "voice-model-live-probe")?.status).toBe("pass");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when the live voice model probe is stale", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe({
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("voice-model-live-probe");
  });

  it("fails when production env is configured but the live payment provider probe is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: null,
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("payment-provider-live-probe");
  });

  it("fails when the live payment provider probe cannot read the store", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe({
        ok: false,
        canViewStore: false,
        returnedStoreId: null,
        error: {
          code: "btcpay_store_read_failed",
          message: "forbidden",
        },
      }),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("payment-provider-live-probe");
  });

  it("fails when the live payment provider probe has only legacy store-read evidence", () => {
    const {
      canCreateInvoice: _canCreateInvoice,
      canLookupInvoice: _canLookupInvoice,
      invoiceId: _invoiceId,
      checkoutUrl: _checkoutUrl,
      invoiceAmountCents: _invoiceAmountCents,
      invoiceCurrency: _invoiceCurrency,
      ...legacyProbe
    } = passingPaymentProbe();

    void _canCreateInvoice;
    void _canLookupInvoice;
    void _invoiceId;
    void _checkoutUrl;
    void _invoiceAmountCents;
    void _invoiceCurrency;

    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: legacyProbe,
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("payment-provider-live-probe");
    expect(checkById(report, "payment-provider-live-probe")?.message).toContain(
      "probe could not look up the product-bound BTCPay invoice",
    );
  });

  it("rejects outbound-only BTCPay evidence without a product settlement authority", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      paymentProviderProbe: passingPaymentProbe({ terminal: null }),
      now,
    });

    expect(checkById(report, "payment-provider-live-probe")).toMatchObject({
      status: "fail",
    });
    expect(checkById(report, "payment-provider-live-probe")?.message).toContain(
      "product checkout settlement evidence is missing",
    );
  });

  it("rejects settlement replay evidence without two auditable delivery identities", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      paymentProviderProbe: passingPaymentProbe({
        terminal: {
          ...passingPaymentProbe().terminal!,
          providerDeliveryIds: ["same-delivery", "same-delivery"],
        },
      }),
      now,
    });

    expect(checkById(report, "payment-provider-live-probe")).toMatchObject({
      status: "fail",
    });
    expect(checkById(report, "payment-provider-live-probe")?.message).toContain(
      "replay was not proven idempotent",
    );
  });

  it("fails when the live payment provider probe cannot look up the product invoice", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe({
        ok: false,
        canLookupInvoice: false,
        invoiceId: null,
        checkoutUrl: null,
        error: {
          code: "btcpay_invoice_create_failed",
          message: "forbidden",
        },
      }),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("payment-provider-live-probe");
    expect(checkById(report, "payment-provider-live-probe")?.message).toContain(
      "probe could not look up the product-bound BTCPay invoice",
    );
  });

  it("fails when the live payment provider probe is stale", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe({
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("payment-provider-live-probe");
  });

  it("fails when production env is configured but the live age verification probe is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: null,
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("age-verification-live-probe");
  });

  it("rejects outbound-only Go.cam evidence without a signed verified callback authority", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      ageVerificationProbe: passingAgeProbe({ terminal: null }),
      now,
    });

    expect(checkById(report, "age-verification-live-probe")).toMatchObject({
      status: "fail",
    });
    expect(checkById(report, "age-verification-live-probe")?.message).toContain(
      "verified callback evidence is missing",
    );
  });

  it("rejects age replay evidence without one exact terminalized effect", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      ageVerificationProbe: passingAgeProbe({
        terminal: {
          ...passingAgeProbe().terminal!,
          verificationEffectCount: 2,
        },
      }),
      now,
    });

    expect(checkById(report, "age-verification-live-probe")).toMatchObject({
      status: "fail",
    });
    expect(checkById(report, "age-verification-live-probe")?.message).toContain(
      "replay was not proven idempotent",
    );
  });

  it("fails when the live age verification probe cannot audit a verified product intent", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe({
        ok: false,
        providerVerificationId: null,
        status: "failed",
        url: null,
        error: {
          code: "age_session_failed",
          message: "gateway unavailable",
        },
      }),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("age-verification-live-probe");
  });

  it("fails when the live age verification probe is stale", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe({
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("age-verification-live-probe");
  });

  it("passes when production env, provider implementations, and live probe are ready", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      ...passingSentryProbes(),
      now,
    });
    expect(
      report.ok,
      checkById(report, "source-revision-authority")?.message,
    ).toBe(true);
    expect(report.summary.fail).toBe(0);
    expect(report.summary.warn).toBe(0);
    expect(report.checks.map((check) => check.id)).toContain(
      "pipeline-image-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "chat-service-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "voice-model-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "age-verification-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "blob-storage-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "payment-provider-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "safety-gateway-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "product-config-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "public-catalog-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "web-surface-live-probe",
    );
    expect(report.checks.map((check) => check.id)).toContain(
      "gen-video-provider",
    );
  });

  it("lets the explicit core launch scope omit billing and age authority without weakening other gates", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        LAUNCH_SCOPE: "core",
        PAYMENT_PROVIDER: "mock",
        AGE_VERIFICATION_PROVIDER: "mock",
        BTCPAY_BASE_URL: "",
        BTCPAY_STORE_ID: "",
        BTCPAY_API_KEY: "",
        BTCPAY_WEBHOOK_SECRET: "",
        PAYMENT_PROVIDER_PROBE_REPORT: "",
        AGE_VERIFY_SERVICE_URL: "",
        AGE_VERIFY_API_KEY: "",
        AGE_VERIFY_WEBHOOK_SECRET: "",
        AGE_VERIFY_LINK_BACK_URL: "",
        AGE_VERIFY_CALLBACK_URL: "",
        AGE_VERIFICATION_PROBE_REPORT: "",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: null,
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: null,
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      ...passingSentryProbes(),
      now,
    });

    expect(
      report.ok,
      checkById(report, "source-revision-authority")?.message,
    ).toBe(true);
    expect(checkById(report, "launch-scope")).toMatchObject({
      status: "pass",
    });
    expect(report.checks.map((check) => check.id)).not.toEqual(
      expect.arrayContaining([
        "payment-provider-non-mock",
        "payment-api-key",
        "payment-provider-live-probe",
        "age-verification-provider-non-mock",
        "age-verification-service-url",
        "age-verification-live-probe",
      ]),
    );
  });

  it("does not let split Chat credentials satisfy Main's pipeline chat adapter", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        LAUNCH_SCOPE: "core",
        GEN_IMAGE_PROVIDER: "backend",
        PIPELINE_API_URL: "",
        PIPELINE_API_TOKEN: "",
        CHAT_MODEL_BASE_URL: "https://split-chat.ourdream.internal",
        CHAT_MODEL_API_KEY: "split-chat-model-token-0123456789",
      },
      imagePipelineProbe: passingImageProbe(),
      chatModelProbe: passingChatProbe({
        baseUrl: "https://split-chat.ourdream.internal",
      }),
      now,
    });

    expect(checkById(report, "main-chat-pipeline-api-url")).toMatchObject({
      status: "fail",
    });
    expect(checkById(report, "main-chat-pipeline-api-token")).toMatchObject({
      status: "fail",
    });
  });

  it("fails closed when Main Admin text live evidence is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      adminTextProbe: null,
      now,
    });

    expect(checkById(report, "admin-text-live-probe")).toMatchObject({
      status: "fail",
    });
  });

  it("rejects stale Main Admin text live evidence", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      adminTextProbe: passingAdminTextProbe({
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      now,
    });

    expect(checkById(report, "admin-text-live-probe")).toMatchObject({
      status: "fail",
    });
    expect(checkById(report, "admin-text-live-probe")?.message).toContain(
      "older",
    );
  });

  it("rejects Admin text evidence from a different Main pipeline URL", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      adminTextProbe: passingAdminTextProbe({
        pipelineUrl: "https://different-pipeline.ourdream.internal",
      }),
      now,
    });

    expect(checkById(report, "admin-text-live-probe")).toMatchObject({
      status: "fail",
    });
    expect(checkById(report, "admin-text-live-probe")?.message).toContain(
      "PIPELINE_API_URL",
    );
  });

  it.each(["characterAssist", "productionDirections"] as const)(
    "rejects Admin text evidence when %s fails",
    (operation) => {
      const report = assessLaunchReadiness({
        env: productionEnv,
        adminTextProbe: passingAdminTextProbe({
          [operation]: {
            ...passingAdminTextProbe()[operation],
            ok: false,
          },
        }),
        now,
      });

      expect(checkById(report, "admin-text-live-probe")).toMatchObject({
        status: "fail",
      });
    },
  );

  it("accepts fresh Main Admin text evidence only when both structured routes pass", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      adminTextProbe: passingAdminTextProbe(),
      now,
    });

    expect(checkById(report, "admin-text-live-probe")).toMatchObject({
      status: "pass",
    });
  });

  it("fails closed on an unknown launch scope instead of treating it as core", () => {
    const report = assessLaunchReadiness({
      env: { ...productionEnv, LAUNCH_SCOPE: "skip-everything" },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      ...passingSentryProbes(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(checkById(report, "launch-scope")).toMatchObject({
      status: "fail",
    });
  });

  it("fails when the web surface probe is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: null,
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("web-surface-live-probe");
  });

  it("fails when production env is configured but the public catalog probe is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: null,
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("public-catalog-live-probe");
  });

  it("fails when the public catalog probe finds launch-blocking issues", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe({
        ok: false,
        issueTotals: {
          total: 2,
          fail: 1,
          warn: 1,
        },
      }),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("public-catalog-live-probe");
    expect(checkById(report, "public-catalog-live-probe")?.message).toContain(
      "1 launch-blocking catalog issue",
    );
  });

  it("fails when the public catalog probe is stale", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe({
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("public-catalog-live-probe");
  });

  it("fails when the public catalog probe finds no launchable catalog content", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe({
        counts: {
          publicCharacters: 0,
          publicCollections: 0,
          publicCreators: 0,
          publicFeedbackItems: 0,
          distinctImages: 0,
        },
      }),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("public-catalog-live-probe");
  });

  it("fails when the web surface probe finds an unprotected admin surface", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe({
        ok: false,
        admin: {
          ok: false,
          status: 200,
          bytes: 8_000,
          contentType: "text/html; charset=utf-8",
          protected: false,
          protectedReason: null,
          nextErrorShell: false,
          error: "admin content was public",
        },
      }),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("web-surface-live-probe");
  });

  it("rejects a development login wall as production admin protection", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe({
        admin: {
          ok: true,
          status: 200,
          bytes: 8_000,
          contentType: "text/html; charset=utf-8",
          protected: true,
          protectedReason: "dev_login_wall",
          nextErrorShell: false,
          assets: { ok: true, checked: 8, failures: [] },
          error: null,
        },
      }),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("web-surface-live-probe");
    expect(checkById(report, "web-surface-live-probe")?.message).toContain(
      "production access denial",
    );
  });

  it("fails when HTML is healthy but a linked Next asset is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe({
        ok: true,
        home: {
          ok: true,
          status: 200,
          bytes: 30_000,
          contentType: "text/html; charset=utf-8",
          containsBrand: true,
          nextErrorShell: false,
          assets: {
            ok: false,
            checked: 8,
            failures: [
              {
                url: "https://app.example/_next/static/chunks/missing.js",
                status: 500,
                bytes: 21,
                contentType: "text/plain",
                error: "Linked Next asset returned HTTP 500",
              },
            ],
          },
          error: null,
        },
      }),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("web-surface-live-probe");
    expect(checkById(report, "web-surface-live-probe")?.message).toContain(
      "complete linked assets",
    );
  });

  it("fails when the web surface probe finds an unlocked admin API", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe({
        ok: false,
        adminApi: {
          ok: false,
          status: 200,
          code: null,
          error: "admin API was public",
        },
      }),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("web-surface-live-probe");
  });

  it("fails when the web surface probe is stale", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe({
        checkedAt: "2026-06-20T00:00:00.000Z",
      }),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("web-surface-live-probe");
  });

  it("fails when the product config probe is missing", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: null,
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("product-config-live-probe");
  });

  it("fails when the product config probe finds no active image model profile", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe({
        ok: false,
        activeImageProfiles: 0,
        error: {
          code: "product_config_incomplete",
          message: "missing active image model profile",
        },
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("product-config-live-probe");
  });

  it("fails when an active ComfyUI image profile has no workflow descriptor", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe({
        invalidActiveImageProfileIds: ["seed-profile-image-premium-v1"],
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("product-config-live-probe");
  });

  it("fails closed for a fresh legacy product config report without descriptor evidence", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe({
        invalidActiveImageProfileIds: undefined,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("product-config-live-probe");
  });

  it("fails when public characters have no chat system prompts", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe({
        ok: false,
        publicCharacters: 16,
        publicCharactersWithSystemPrompt: 0,
        error: {
          code: "product_config_incomplete",
          message: "public characters have no chat system prompts",
        },
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("product-config-live-probe");
  });

  it("fails when even one public character has no chat system prompt", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe({
        publicCharacters: 16,
        publicCharactersWithSystemPrompt: 15,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("product-config-live-probe");
  });

  it("fails when video_gen is enabled but the video provider is mock", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_VIDEO_PROVIDER: "mock",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        videoFeatureEnabled: true,
        activeVideoCharacterTemplates: 1,
        activeVideoFreeplayTemplates: 1,
        activeVideoPricingRules: 1,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("gen-video-provider");
    expect(failedIds(report)).not.toContain("product-config-live-probe");
  });

  it("passes the video provider check when video_gen is disabled", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_VIDEO_PROVIDER: "mock",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe({
        videoFeatureEnabled: false,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      ...passingSentryProbes(),
      now,
    });

    expect(report.ok).toBe(true);
    expect(report.summary.warn).toBe(0);
    expect(
      report.checks.find((check) => check.id === "gen-video-provider"),
    ).toMatchObject({
      status: "pass",
    });
  });

  it.each([
    {
      name: "three distinct runtime endpoints",
      env: {
        COMFYUI_API_URL: "https://legacy.ourdream.internal",
        COMFYUI_IMAGE_API_URL: "https://image.ourdream.internal",
        COMFYUI_VIDEO_API_URL: "https://video.ourdream.internal",
        COMFYUI_H3_API_URL: "https://h3.ourdream.internal",
      },
      image: "https://image.ourdream.internal",
      video: "https://video.ourdream.internal",
      h3: "https://h3.ourdream.internal",
    },
    {
      name: "Gen file authority instead of conflicting Main endpoints",
      env: {
        COMFYUI_IMAGE_API_URL: "https://wrong-main.ourdream.internal",
        COMFYUI_VIDEO_API_URL: "https://wrong-main.ourdream.internal",
        COMFYUI_H3_API_URL: "https://wrong-main.ourdream.internal",
        IDREAM_GEN_COMFYUI_IMAGE_API_URL: "https://image.ourdream.internal",
        IDREAM_GEN_COMFYUI_VIDEO_API_URL: "https://video.ourdream.internal",
        IDREAM_GEN_COMFYUI_H3_API_URL: "https://h3.ourdream.internal",
      },
      image: "https://image.ourdream.internal",
      video: "https://video.ourdream.internal",
      h3: "https://h3.ourdream.internal",
    },
    {
      name: "the legacy image/video endpoint and independent H3 default",
      env: {
        COMFYUI_API_URL: "https://legacy.ourdream.internal",
        COMFYUI_IMAGE_API_URL: undefined,
        COMFYUI_H3_API_URL: undefined,
      },
      image: "https://legacy.ourdream.internal",
      video: "https://legacy.ourdream.internal",
      h3: "http://127.0.0.1:8190",
    },
    {
      name: "the exact local Gen defaults",
      env: {
        COMFYUI_API_URL: undefined,
        COMFYUI_IMAGE_API_URL: undefined,
        COMFYUI_H3_API_URL: undefined,
      },
      image: "http://127.0.0.1:8189",
      video: "http://127.0.0.1:8188",
      h3: "http://127.0.0.1:8190",
    },
  ])("binds all generation probes to $name", ({ env, image, video, h3 }) => {
    const report = assessLaunchReadiness({
      env: { ...productionEnv, GEN_IMAGE_PROVIDER: "backend", ...env },
      imagePipelineProbe: passingImageProbe({ backendTarget: image }),
      videoGenerationProbe: passingVideoProbe({ backendTarget: video }),
      videoH3GenerationProbe: passingH3VideoProbe({ backendTarget: h3 }),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        activeImageExecutionBindings:
          passingProductConfigProbe().activeImageExecutionBindings,
      }),
      now,
    });

    for (const id of [
      "comfyui-api-url",
      "video-comfyui-api-url",
      "pipeline-image-live-probe",
      "video-generation-live-probe",
      "video-h3-generation-live-probe",
    ]) {
      expect(checkById(report, id), id).toMatchObject({ status: "pass" });
    }
  });

  it.each([
    ["image", "pipeline-image-live-probe"],
    ["video", "video-generation-live-probe"],
    ["h3", "video-h3-generation-live-probe"],
  ])("rejects %s evidence from another ComfyUI listener", (kind, checkId) => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_IMAGE_PROVIDER: "backend",
        IDREAM_GEN_COMFYUI_IMAGE_API_URL: "https://image.ourdream.internal",
        IDREAM_GEN_COMFYUI_VIDEO_API_URL: "https://video.ourdream.internal",
        IDREAM_GEN_COMFYUI_H3_API_URL: "https://h3.ourdream.internal",
      },
      imagePipelineProbe: passingImageProbe({
        backendTarget: kind === "image"
          ? "https://video.ourdream.internal"
          : "https://image.ourdream.internal",
      }),
      videoGenerationProbe: passingVideoProbe({
        backendTarget: kind === "video"
          ? "https://image.ourdream.internal"
          : "https://video.ourdream.internal",
      }),
      videoH3GenerationProbe: passingH3VideoProbe({
        backendTarget: kind === "h3"
          ? "https://video.ourdream.internal"
          : "https://h3.ourdream.internal",
      }),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        activeImageExecutionBindings:
          passingProductConfigProbe().activeImageExecutionBindings,
      }),
      now,
    });

    for (const id of [
      "pipeline-image-live-probe",
      "video-generation-live-probe",
      "video-h3-generation-live-probe",
    ]) {
      expect(checkById(report, id), id).toMatchObject({
        status: id === checkId ? "fail" : "pass",
      });
    }
    expect(checkById(report, checkId)?.message).toContain(
      "probe ComfyUI target does not match Gen ComfyUI authority",
    );
  });

  it("passes the production video provider check for a ComfyUI backend", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_VIDEO_PROVIDER: "backend",
        COMFYUI_API_URL: "https://comfyui-video.ourdream.internal",
      },
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: passingVideoProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        videoFeatureEnabled: true,
        activeVideoCharacterTemplates: 1,
        activeVideoFreeplayTemplates: 1,
        activeVideoPricingRules: 1,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "gen-video-provider")?.status).toBe("pass");
    expect(checkById(report, "video-comfyui-api-url")?.status).toBe("pass");
    expect(checkById(report, "pipeline-image-live-probe")?.status).toBe("pass");
    expect(checkById(report, "video-generation-live-probe")?.status).toBe(
      "pass",
    );
    expect(checkById(report, "video-h3-generation-live-probe")?.status).toBe(
      "pass",
    );
    expect(
      checkById(report, "generation-video-h3-main-persistence")?.status,
    ).toBe("pass");
  });

  it("fails closed when H3 lacks its own direct and Main persistence evidence", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: passingVideoProbe(),
      videoH3GenerationProbe: null,
      videoH3GenerationPersistenceProbe: null,
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "video-generation-live-probe")?.status).toBe("pass");
    expect(checkById(report, "video-h3-generation-live-probe")?.status).toBe("fail");
    expect(checkById(report, "generation-video-h3-main-persistence")?.status).toBe("fail");
    expect(
      checkById(report, "generation-video-h3-main-persistence")?.remediation,
    ).toContain(".tmp/launch-video-h3-persistence-probe.json");
  });

  it("fails closed when published RedGraft lacks direct and Main persistence evidence", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: null,
      videoGenerationPersistenceProbe: null,
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(
      checkById(report, "video-generation-live-probe")?.status,
    ).toBe("fail");
    expect(
      checkById(report, "generation-video-main-persistence")?.status,
    ).toBe("fail");
  });

  it("rejects H3 Main persistence evidence from the wrong pinned profile", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: passingVideoProbe(),
      videoH3GenerationProbe: passingH3VideoProbe(),
      videoH3GenerationPersistenceProbe: passingGenerationPersistenceProbe(
        "video",
        {
          generationJobId: "job_video_h3_wrong_profile",
          attemptId: "attempt_video_h3_wrong_profile",
          profileKey: redgraftLtx25VideoProductionRecipe.profileKey,
          workflowKey: minimaxH3VideoProductionRecipe.workflowKey,
        },
      ),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(
      checkById(report, "generation-video-h3-main-persistence")?.message,
    ).toContain("does not match the exact production profile");
  });

  it("rejects H3 persistence rechecked from a different Gen revision", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: passingVideoProbe(),
      videoH3GenerationProbe: passingH3VideoProbe(),
      videoH3GenerationPersistenceProbe: passingGenerationPersistenceProbe(
        "video",
        {
          generationJobId: "job_video_h3_old_revision",
          attemptId: "attempt_video_h3_old_revision",
          profileKey: minimaxH3VideoProductionRecipe.profileKey,
          workflowKey: minimaxH3VideoProductionRecipe.workflowKey,
          executionSourceRevision: "idream@old-gen-revision",
        },
      ),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(
      checkById(report, "generation-video-h3-main-persistence")?.message,
    ).toContain("execution revision does not match");
  });

  it("rejects a direct H3 report whose TerminalRecord came from another Gen revision", () => {
    const current = passingH3VideoProbe();
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: passingVideoProbe(),
      videoH3GenerationProbe: passingH3VideoProbe({
        terminal: {
          ...current.terminal,
          sourceRevision: "idream@old-gen-revision",
        },
      }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(
      checkById(report, "video-h3-generation-live-probe")?.message,
    ).toContain("terminal execution revision does not match");
  });

  it("rejects H3 evidence when a pinned model asset has different bytes", () => {
    const modelAssets = minimaxH3VideoProductionRecipe.modelAssets.map(
      (asset, index) => ({
        ...asset,
        sha256: index === 0 ? "0".repeat(64) : asset.sha256,
      }),
    );
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: passingVideoProbe(),
      videoH3GenerationProbe: passingH3VideoProbe({ modelAssets }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(checkById(report, "video-h3-generation-live-probe")?.message).toContain(
      "model asset bytes do not match",
    );
  });

  it("qualifies the default RedGraft route when optional H3 is unpublished", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        VIDEO_H3_GENERATION_PROBE_REPORT: undefined,
        GENERATION_VIDEO_H3_PERSISTENCE_PROBE_REPORT: undefined,
      },
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: passingVideoProbe(),
      videoGenerationPersistenceProbe: passingGenerationPersistenceProbe("video", {
        profileKey: characterVideoProductionRecipe.profileKey, workflowKey: characterVideoProductionRecipe.workflowKey,
        profileVersion: characterVideoProductionRecipe.recipeVersion,
        workflowVersion: characterVideoProductionRecipe.workflowVersion,
      }),
      videoH3GenerationProbe: null,
      videoH3GenerationPersistenceProbe: null,
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingDefaultVideoProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      ...passingSentryProbes(),
      now,
    });

    expect(failedIds(report)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(checkById(report, "source-revision-authority")?.status).toBe("pass");
    expect(checkById(report, "video-generation-live-probe")?.status).toBe("pass");
    expect(checkById(report, "generation-video-main-persistence")?.status).toBe("pass");
    expect(checkById(report, "video-h3-generation-live-probe")?.status).toBe("pass");
    expect(checkById(report, "generation-video-h3-main-persistence")?.status).toBe("pass");
  });

  it.each([
    { name: "missing product report", probe: null },
    { name: "failed product report", probe: passingDefaultVideoProductConfigProbe({ ok: false }) },
    { name: "unknown video flag", probe: passingDefaultVideoProductConfigProbe({ videoFeatureEnabled: undefined }) },
    { name: "missing bindings", probe: passingDefaultVideoProductConfigProbe({ activeVideoExecutionBindings: undefined }) },
    { name: "missing default route", probe: passingDefaultVideoProductConfigProbe({
      activeVideoProfiles: 0, activeVideoExecutionBindings: [],
    }) },
    { name: "duplicate bindings", probe: passingDefaultVideoProductConfigProbe({
      activeVideoProfiles: 2,
      activeVideoExecutionBindings: Array(2).fill(passingDefaultVideoProductConfigProbe().activeVideoExecutionBindings![0]),
    }) },
    { name: "unknown binding", probe: passingDefaultVideoProductConfigProbe({
      activeVideoProfiles: 2,
      activeVideoExecutionBindings: [
        ...passingDefaultVideoProductConfigProbe().activeVideoExecutionBindings!,
        { profileKey: "unknown-video-profile", model: "unknown-workflow", workflowKey: "unknown-workflow", workflowVersion: 1 },
      ],
    }) },
    { name: "binding drift", probe: passingDefaultVideoProductConfigProbe({
      activeVideoExecutionBindings: [{
        ...passingDefaultVideoProductConfigProbe().activeVideoExecutionBindings![0],
        workflowVersion: 999,
      }],
    }) },
    { name: "profile count mismatch", probe: passingDefaultVideoProductConfigProbe({ activeVideoProfiles: 2 }) },
    { name: "incomplete product authority", probe: passingDefaultVideoProductConfigProbe({ activeVoicePricingRules: 0 }) },
    { name: "stale product report", probe: passingDefaultVideoProductConfigProbe({ checkedAt: "2026-06-20T00:00:00.000Z" }) },
    { name: "wrong product revision", probe: passingDefaultVideoProductConfigProbe({ sourceRevision: "idream@another-revision" }) },
    { name: "missing product revision", probe: passingDefaultVideoProductConfigProbe({ sourceRevision: null }) },
  ])("does not exempt unpublished H3 using $name", ({ probe }) => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      productConfigProbe: probe,
      videoGenerationProbe: passingVideoProbe(),
      videoH3GenerationProbe: null,
      videoH3GenerationPersistenceProbe: null,
      now,
    });

    expect(report.ok).toBe(false);
    expect(checkById(report, "video-h3-generation-live-probe")?.status).toBe("fail");
    expect(checkById(report, "generation-video-h3-main-persistence")?.status).toBe("fail");
  });

  it("does not exempt unpublished H3 when the product report path is unconfigured", () => {
    const report = assessLaunchReadiness({
      env: { ...productionEnv, PRODUCT_CONFIG_PROBE_REPORT: undefined },
      productConfigProbe: passingDefaultVideoProductConfigProbe(),
      videoH3GenerationProbe: null,
      videoH3GenerationPersistenceProbe: null,
      now,
    });
    expect(checkById(report, "product-config-live-probe")?.status).toBe("fail");
    expect(checkById(report, "video-h3-generation-live-probe")?.status).toBe("fail");
    expect(checkById(report, "generation-video-h3-main-persistence")?.status).toBe("fail");
  });

  it("rejects video evidence that is not bound to the exact production recipe", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_VIDEO_PROVIDER: "backend",
        COMFYUI_API_URL: "https://comfyui-video.ourdream.internal",
      },
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: passingVideoProbe({
        workflowVersion: 999,
        referenceSha256: "not-a-source-hash",
        runtimeModelRoot: null,
      }),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        videoFeatureEnabled: true,
        activeVideoCharacterTemplates: 1,
        activeVideoPricingRules: 1,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(checkById(report, "video-generation-live-probe")?.message).toContain(
      "workflow version does not match",
    );
    expect(checkById(report, "video-generation-live-probe")?.message).toContain(
      "exact source image bytes",
    );
    expect(checkById(report, "video-generation-live-probe")?.message).toContain(
      "does not bind model hashes to the target ComfyUI listener",
    );
  });

  it("fails closed when enabled production video has no live workflow probe", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_VIDEO_PROVIDER: "backend",
        COMFYUI_API_URL: "https://comfyui-video.ourdream.internal",
      },
      imagePipelineProbe: passingImageProbe(),
      videoGenerationProbe: null,
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        videoFeatureEnabled: true,
        activeVideoCharacterTemplates: 1,
        activeVideoPricingRules: 1,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("video-generation-live-probe");
  });

  it("rejects the retired pipeline adapter for production video", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_VIDEO_PROVIDER: "pipeline",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      voiceModelProbe: passingVoiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingVideoEnabledProductConfigProbe({
        videoFeatureEnabled: true,
        activeVideoCharacterTemplates: 1,
        activeVideoFreeplayTemplates: 1,
        activeVideoPricingRules: 1,
      }),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("gen-video-provider");
  });

  it("fails when the video worker is configured for an unsupported provider", () => {
    const report = assessLaunchReadiness({
      env: {
        ...productionEnv,
        GEN_VIDEO_PROVIDER: "sdcpp",
      },
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(report.ok).toBe(false);
    expect(failedIds(report)).toContain("gen-video-provider");
  });

  it("does not show remediation text for passing checks", () => {
    const report = assessLaunchReadiness({
      env: productionEnv,
      imagePipelineProbe: passingImageProbe(),
      ageVerificationProbe: passingAgeProbe(),
      blobStorageProbe: passingBlobProbe(),
      chatModelProbe: passingChatProbe(),
      voiceModelProbe: passingVoiceProbe(),
      chatServiceProbe: passingChatServiceProbe(),
      paymentProviderProbe: passingPaymentProbe(),
      safetyGatewayProbe: passingSafetyProbe(),
      productConfigProbe: passingProductConfigProbe(),
      webSurfaceProbe: passingWebSurfaceProbe(),
      publicCatalogProbe: passingPublicCatalogProbe(),
      now,
    });

    expect(formatLaunchReadinessReport(report)).not.toMatch(
      /\[PASS\].* Remediation:/,
    );
  });

  it("keeps production env templates aligned with the launch gate", () => {
    const synthesizedServiceAuthorityKeys = new Set([
      "IDREAM_ADMIN_APP_ENV",
      "IDREAM_CHAT_APP_ENV",
      "IDREAM_GEN_APP_ENV",
      "IDREAM_ADMIN_INTERNAL_TOKEN",
      "IDREAM_CHAT_INTERNAL_TOKEN",
      "IDREAM_GEN_INTERNAL_TOKEN",
      "IDREAM_GEN_BULLMQ_PREFIX",
      "IDREAM_CHAT_BFF_SIGNING_SECRET",
      "IDREAM_ADMIN_BFF_SIGNING_SECRET",
      "IDREAM_MAIN_SOURCE_REVISION",
      "IDREAM_ADMIN_SOURCE_REVISION",
      "IDREAM_CHAT_SOURCE_REVISION",
      "IDREAM_GEN_SOURCE_REVISION",
    ]);
    const mainKeys = new Set(
      Object.keys(envTemplateValues("../../.env.production.example")),
    );
    const adminKeys = new Set(
      Object.keys(envTemplateValues("../../../admin/.env.production.example")),
    );
    const chatKeys = new Set(
      Object.keys(envTemplateValues("../../../chat/.env.production.example")),
    );
    const genKeys = new Set(
      Object.keys(envTemplateValues("../../../gen/.env.production.example")),
    );

    expect(
      [...Object.keys(productionEnv)].filter(
        (key) =>
          !synthesizedServiceAuthorityKeys.has(key) && !mainKeys.has(key),
      ),
    ).toEqual([]);
    expect(
      ["APP_ENV", "INTERNAL_TOKEN", "ADMIN_BFF_SIGNING_SECRET"].filter(
        (key) => !adminKeys.has(key),
      ),
    ).toEqual([]);
    expect(
      [
        ...[
          "CHAT_REDIS_URL",
          "CHAT_FS_ROOT",
          "CHAT_PORT",
          "CHAT_BFF_SIGNING_SECRET",
          "CHAT_MODEL_PROVIDER",
          "CHAT_MODEL_BASE_URL",
          "CHAT_MODEL_NAME",
          "CHAT_MODEL_API_KEY",
        ],
      ].filter((key) => !chatKeys.has(key)),
    ).toEqual([]);
    expect(
      [
        ...[
          "GEN_REDIS_URL",
          "INTERNAL_TOKEN",
          "GEN_IMAGE_PROVIDER",
          "GEN_VIDEO_PROVIDER",
          "GEN_MODERATION_PROVIDER",
          "PIPELINE_API_URL",
          "PIPELINE_API_TOKEN",
          "PIPELINE_IMAGE_MODEL_DEFAULT",
          "PIPELINE_VIDEO_MODEL_DEFAULT",
          "GEN_BLOB_PROVIDER",
          "BLOB_ENDPOINT",
          "BLOB_BUCKET",
          "BLOB_ACCESS_KEY_ID",
          "BLOB_SECRET_ACCESS_KEY",
        ],
      ].filter((key) => !genKeys.has(key)),
    ).toEqual([]);
  });

  it("keeps the production video worker on the workflow-native backend", () => {
    const mainValues = envTemplateValues("../../.env.production.example");
    const genValues = envTemplateValues("../../../gen/.env.production.example");

    expect(mainValues.GEN_VIDEO_PROVIDER).toBe("backend");
    expect(genValues.GEN_VIDEO_PROVIDER).toBe("backend");
    expect(genValues.GEN_VIDEO_TIMEOUT_MS).toBe("1800000");
  });

  it("pins IndexTTS for default speech while retaining Pocket character identities", () => {
    const mainValues = envTemplateValues("../../.env.production.example");

    expect(mainValues.VOICE_PROVIDER).toBe("fish-audio");
    expect(mainValues.FISH_AUDIO_API_URL).toBe("http://127.0.0.1:8062/v1");
    expect(mainValues.FISH_AUDIO_MODEL).toBe("indextts-2.5-mlx-8bit");
    expect(mainValues.FISH_AUDIO_LANGUAGE).toBe("auto");
    expect(mainValues.FISH_AUDIO_API_TOKEN).toBeTruthy();
    expect(mainValues.POCKET_TTS_API_URL).toBe("http://127.0.0.1:8063/v1");
    expect(mainValues.POCKET_TTS_MODEL).toBe("pocket-tts");
    expect(mainValues.POCKET_TTS_LANGUAGE).toBe("english");
    expect(mainValues.POCKET_TTS_API_TOKEN).toBeTruthy();
  });
});

describe("runtime preparation", () => {
  function preparationOptions() {
    return {
      env: productionEnv,
      now,
      productConfigProbe: {
        ...passingProductConfigProbe(),
        sourceRevision: productionEnv.IDREAM_MAIN_SOURCE_REVISION,
      },
      publicCatalogProbe: {
        ...passingPublicCatalogProbe(),
        sourceRevision: productionEnv.IDREAM_MAIN_SOURCE_REVISION,
      },
    };
  }

  it("parses an explicit preparation stage without changing the default CLI", () => {
    expect(parseLaunchReadinessCliArgs([])).toEqual({ help: false, json: false });
    expect(parseLaunchReadinessCliArgs([
      "--prepare-runtime",
      "--launch-env-file=main.env",
      "--json",
    ])).toEqual({
      prepareRuntime: true,
      envFile: "main.env",
      help: false,
      json: true,
    });
    expect(() => parseLaunchReadinessCliArgs(["--skip-runtime"])).toThrow(
      "Unknown option: --skip-runtime",
    );
  });

  it("keeps a prepared configuration distinct from complete launch qualification", () => {
    const options = preparationOptions();
    const prepared = assessRuntimePreparation(options);
    expect(prepared).toMatchObject({
      stage: "prepare-runtime",
      prepared: true,
      ok: false,
      launchQualified: false,
      summary: { fail: 0, warn: 0 },
      sourceRevision: productionEnv.IDREAM_MAIN_SOURCE_REVISION,
    });
    expect(prepared.pendingEvidence).toEqual(expect.arrayContaining([
      "CHAT_SERVICE_PROBE_REPORT",
      "WEB_SURFACE_PROBE_REPORT",
      "GENERATION_IMAGE_PERSISTENCE_PROBE_REPORT",
      "VOICE_MODEL_PROBE_REPORT",
    ]));
    expect(prepared.pendingEvidence.some((item) => item.includes("DNS/TLS"))).toBe(true);
    expect(prepared.pendingEvidence.some((item) => item.includes("ownership"))).toBe(true);
    expect(formatRuntimePreparationReport(prepared)).toContain("Launch qualified: NO");
    expect(formatRuntimePreparationReport(prepared)).not.toContain("Launch readiness: PASS");

    const launch = assessLaunchReadinessRaw(options);
    expect(launch.ok).toBe(false);
    expect(failedIds(launch)).toEqual(expect.arrayContaining([
      "source-revision-authority",
      "chat-service-live-probe",
      "web-surface-live-probe",
      "pipeline-image-live-probe",
      "generation-image-main-persistence",
    ]));
    expect(launch).not.toHaveProperty("prepared");
    expect(launch).not.toHaveProperty("stage");
  });

  it.each([
    ["APP_ENV", "development", "app-env-production"],
    ["DATABASE_URL", "not-a-database", "database-url"],
    ["MAIN_WEB_URL", "https://localhost", "main-web-url"],
    ["BETTER_AUTH_SECRET", "too-short", "better-auth-secret"],
    ["IDREAM_CHAT_INTERNAL_TOKEN", "different-token", "internal-token"],
    ["IDREAM_GEN_BULLMQ_PREFIX", "idream:test", "bullmq-prefix"],
    ["CHAT_MODEL_PROVIDER", "mock", "chat-model-provider"],
    ["GEN_IMAGE_PROVIDER", "mock", "gen-image-provider"],
    ["IDREAM_GEN_SOURCE_REVISION", "idream@different-release", "source-revision-configuration"],
  ])("rejects invalid %s during preparation and the complete gate", (key, value, checkId) => {
    const options = preparationOptions();
    const env = { ...options.env, [key]: value };
    const prepared = assessRuntimePreparation({ ...options, env });
    expect(prepared.prepared).toBe(false);
    expect(prepared.ok).toBe(false);
    expect(checkById(prepared, checkId)?.status).toBe("fail");
    const launch = assessLaunchReadinessRaw({ ...options, env });
    expect(launch.ok).toBe(false);
    expect(checkById(launch, key === "IDREAM_GEN_SOURCE_REVISION"
      ? "source-revision-authority" : checkId)?.status).toBe("fail");
  });

  it("requires fresh, same-source database configuration and catalog evidence", () => {
    const options = preparationOptions();
    const absent = assessRuntimePreparation({ env: options.env, now });
    expect(absent.prepared).toBe(false);
    expect(failedIds(absent)).toEqual(expect.arrayContaining([
      "product-config-live-probe",
      "public-catalog-live-probe",
      "source-revision-configuration",
    ]));
    const foreign = assessRuntimePreparation({
      ...options,
      productConfigProbe: { ...options.productConfigProbe, sourceRevision: "idream@foreign-release" },
    });
    expect(foreign.prepared).toBe(false);
    expect(checkById(foreign, "source-revision-configuration")?.status).toBe("fail");
    const stale = assessRuntimePreparation({
      ...options,
      publicCatalogProbe: { ...options.publicCatalogProbe, checkedAt: "2026-06-20T00:00:00.000Z" },
    });
    expect(stale.prepared).toBe(false);
    expect(checkById(stale, "public-catalog-live-probe")?.status).toBe("fail");
  });

  it.each([
    ["ADMIN_WEB_URL", "web-surface-live-probe"],
    ["POCKET_TTS_API_URL", "voice-model-live-probe"],
    ["SENTRY_RELEASE", "sentry-live-probe"],
  ])("rejects incomplete configuration for deferred %s evidence", (key, launchCheckId) => {
    const options = preparationOptions();
    const env = { ...options.env, [key]: "" };
    const prepared = assessRuntimePreparation({ ...options, env });
    expect(prepared.prepared).toBe(false);
    expect(checkById(prepared, "runtime-probe-configuration")?.status).toBe("fail");
    expect(checkById(assessLaunchReadinessRaw({ ...options, env }), launchCheckId)?.status).toBe("fail");
  });

  it("rejects database pricing defects and video enabled with a mock provider", () => {
    const options = preparationOptions();
    const pricing = assessRuntimePreparation({
      ...options,
      productConfigProbe: { ...options.productConfigProbe, activeImagePricingRules: 2 },
    });
    expect(pricing.prepared).toBe(false);
    expect(checkById(pricing, "product-config-live-probe")?.status).toBe("fail");
    const video = assessRuntimePreparation({
      ...options,
      env: { ...options.env, GEN_VIDEO_PROVIDER: "mock" },
      productConfigProbe: {
        ...passingVideoEnabledProductConfigProbe(),
        sourceRevision: productionEnv.IDREAM_MAIN_SOURCE_REVISION,
      },
    });
    expect(video.prepared).toBe(false);
    expect(checkById(video, "gen-video-provider")?.status).toBe("fail");
    expect(video.pendingEvidence).toContain("VIDEO_GENERATION_PROBE_REPORT");
  });

  it.each([
    "database-migration-authority",
    "main-to-chat-failed-backlog",
    "recovery-rehearsal-authority",
    "character-soul-pin-drain",
  ])("retains the original read-only %s preflight rejection", (id) => {
    const report = assessRuntimePreparation({
      ...preparationOptions(),
      preflightChecks: [{ id, area: "Authority", status: "fail", message: "Controlled authority defect" }],
    });
    expect(report.prepared).toBe(false);
    expect(checkById(report, id)).toMatchObject({ status: "fail", message: "Controlled authority defect" });
  });

  it("does not turn its JSON artifact into successful provider evidence", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "idream-runtime-preparation-"));
    try {
      const target = path.join(dir, "preparation.json");
      const prepared = assessRuntimePreparation(preparationOptions());
      await writeLaunchReadinessReport(target, prepared);
      expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(prepared);
      const launch = assessLaunchReadinessRaw({
        ...preparationOptions(),
        env: { ...productionEnv, PIPELINE_IMAGE_PROBE_REPORT: target },
      });
      expect(launch.ok).toBe(false);
      expect(checkById(launch, "pipeline-image-live-probe")?.status).toBe("fail");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
