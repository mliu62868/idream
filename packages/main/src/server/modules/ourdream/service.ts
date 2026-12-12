import { Prisma, type CharacterDraft, type CharacterPreviewJob } from "@prisma/client";
import {
  CHARACTER_STYLES,
  CHARACTER_VISIBILITY,
  GENDERS,
  MEDIA_ASSET_VISIBILITY,
} from "@idream/shared/catalog";
import { parseCharacterReleaseAssetManifest } from "@idream/shared/admin";
import { REFERRAL_REWARD } from "@idream/shared/coins";
import { resolveLocalBlobPath, resolveLocalBlobRoot } from "@idream/shared/storage/local-blob";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { createMediaEnhancement, mediaEnhancementAvailable, mediaEnhancementBodySchema, mediaEnhancementQuoteBodySchema, quoteMediaEnhancement } from "./media-enhancement";
import { createRemoteImageImport, readRemoteImageImport } from "./media-url-import";
import { isEnhanceEligible } from "./media-enhancement-source";
import { videoSequenceRequestSchema } from "@idream/shared/contracts";
import { createVideoSequence, quoteVideoSequence, readVideoSequence, readVideoSequenceByRequest, abandonVideoSequenceIntent, listVideoSequences, stopVideoSequence, retryVideoComposition, videoSequenceCapabilities } from "./video-sequence";
import type { ChatImageRequestedPayload } from "@/server/ai/schemas";
import { imageEditScopeSchema, type ConfirmedImageEdit } from "@idream/shared/chat/image-action";
import {
  isProductionVideoProfile,
  productionVideoRecipeForProfile,
} from "@/server/modules/generation/production-video-profile";
import {
  generationQuoteAuthoritySchema,
  quoteGeneration,
  type GenerationProfileSelectionAuthority,
} from "./generation-quote";
import {
  billingPortal,
  billingWebhook,
  cancelSubscription,
  checkout,
  checkoutCoinOffer,
  coinPurchaseHistory,
  reconcileCoinPurchase,
  listPlans,
  resumeSubscription,
} from "./billing-checkout";
import { listCoinOffers } from "@/server/modules/billing/coin-offers";
import {
  characterDraftDetailsWriteSchema,
  characterDraftVoiceSelectionSchema,
  mergeCurrentCharacterDraftDetails,
  readCurrentCharacterDraftDetails,
} from "./character-draft-details";
import {
  activeSubscriptionWhere,
  billingAccessDTO,
  entitlementMap,
  publicSubscriptionDTO,
} from "./subscription-lifecycle";
import {
  community,
  communityFollowedCreatorIds,
  creatorProfile,
  feed,
  feedPublicCharacterByItemId,
  followUser,
  unfollowUser,
} from "./discovery";
import { effectiveCharacterScopes, effectivePermissions } from "@/server/admin/effective-permissions";
import { characterImageLibraryAsset } from "@/server/modules/admin-v2/characters/image-sources";
import {
  operationalCharacterWhere,
  operationalContentProductionBatchWhere,
  operationalGenerationJobWhere,
  operationalMediaAssetWhere,
} from "@/server/modules/metric-data-scope";
import { resolveCommunityCampaignPlacements } from "./community-campaigns";
import { currentModerationEffectOwner } from "@/server/modules/admin-v2/moderation/moderation-effect";
import { listActiveTemplates } from "./character-templates";
import { isReusablePlatformAssetWhere } from "@/server/modules/ourdream/chat-image-reuse";
import { generationContextSelectorSchema, generationContextToken, generationContextSource, loadGenerationContext, resolveGenerationContext, signGenerationContext } from "./generation-context";
import {
  lockCharacterGenerationAuthority,
  lockCharacterMediaAssetAuthorities,
  lockMediaAssetAuthority,
} from "@/server/modules/admin-v2/characters/generation-authority-lock";
import { invalidateCharacterDraftAssetPack } from "@/server/modules/admin-v2/characters/draft-asset-authority";
import { getUserChatPersona, updateUserChatPersona, clearUserChatPersona } from "@/server/modules/chat/user-persona";
import { listGroupConversations } from "@/server/modules/chat/group-conversations";
import { proxyChatRequest } from "@/server/bff/chat-proxy";
import {
  METRIC_PRODUCT_EVENTS,
  characterExposureRecordedV2Schema,
  idempotencyKeys,
} from "@idream/shared/contracts";
import { appendCanonicalMetricEvent } from "@/server/modules/admin-v2/metrics/event-writer";
import { recordExperimentExposure } from "@/server/modules/admin-v2/experiments/runtime";
import {
  dreamcoinBalance,
  postDreamcoinEntry,
} from "@/server/modules/billing/ledger";
import {
  parseSubscriptionRefundEvidence,
  publicSubscriptionRefundDTO,
} from "@/server/modules/billing/subscription-refund";
import {
  clearSessionCookie,
  createAnonymousId,
  createSessionToken,
  getAuthCtx,
  hashPassword,
  requireAgeGate,
  requireAgeVerified,
  requireUser,
  sessionCookie,
  ageGateCookie,
  anonymousCookie,
  clearAdminSessionCookie,
  verifyPassword,
  AFFILIATE_COOKIE,
  AGE_GATE_COOKIE,
  affiliateAttributionCookie,
  parseCookieHeader,
} from "@/server/lib/auth";
import { prisma } from "@/server/lib/db";
import { nameMatch } from "@/server/lib/db/search";
import { generationCostDreamcoins } from "@/server/lib/generation-pricing";
import { env } from "@/server/lib/env";
import { AppError, Errors } from "@/server/lib/errors";
import {
  evaluateMediaAssetCustomerPublishability,
  hasHydratableMediaBlobAuthority,
  isMediaAssetOperationalForAuthority,
  isSyntheticMediaAsset,
  isUnfinishedExternalImageImport,
  resolveMediaAssetBlobLocator,
} from "@/server/lib/media-asset-authority";
import { mediaByteResponse } from "@/server/lib/media-byte-response";
import { readRemoteImage, verifySourceImageBytes, withRemoteImageValidationLimit } from "@/server/lib/safe-remote-image";
import { mediaAssetAuthorityDependencies } from "@/server/modules/admin-v2/shared/media-asset-authority-dependencies";
import { canonicalJsonEqual, canonicalJsonHash } from "@/server/modules/admin-v2/shared/idempotency";
import {
  transitionCharacterServing,
} from "@/server/modules/admin-v2/characters/transition";
import {
  isReservedInternalEmail,
  registeredUserDataClass,
} from "@/server/lib/user-data-provenance";
import { empty, fail, ok } from "@/server/lib/http";
import { cryptoRandomId } from "@/server/lib/random-id";
import {
  bodyText,
  isRecord,
  jsonBody,
  parseJsonText,
  toInputJson,
} from "@/server/lib/request-json";
import { clampInt } from "@/server/lib/request-query";
import { getOurdreamRoute, ourdreamRoutePaths } from "@/lib/ourdream-data";
import { isPublicRouteDiscoverable } from "@/lib/public-route-authority";
import { activeAnnouncements, readAnnouncements } from "@/server/announcements/store";
import { logger } from "@/server/lib/logger";
import { newPasswordProblem } from "@/lib/password-policy";
import { dispatchAccountAccess, newRecoveryCode, storeRecoveryCode } from "./account-access";
import { passwordAccountForUser } from "@/server/lib/auth/password-account";
import { dispatchChatVideo } from "@/server/modules/chat/video-action";
import { dispatchChatImageEditReview } from "@/server/modules/chat/image-edit-review";
import { dispatchChatMediaQuote } from "@/server/modules/chat/media-fulfillment-router";
import type { GenerationJobOptions } from "./generation-job-create";
import { dispatchComics } from "./comics";
import { dispatchPacks, packLibrary } from "./packs";
import { creatorStudio } from "./creator-studio";
import {
  redeemCodeDreamcoins,
  redeemCodeHashCandidates,
} from "@/server/lib/redeem-codes";
import { providers } from "@/server/providers";
import type { OurdreamRoute, OurdreamRouteTemplate } from "@/types/ourdream";
import {
  imageOrientations,
  normalizeImageOrientation,
} from "@idream/shared/media/image-orientation";
import {
  discoveryExposureIssuer,
  EXPOSURE_PLACEMENTS,
  metricExposureSubject,
  verifyExposureContext,
} from "./exposure-context";
import { createVoiceClip, quoteVoiceClip } from "./voice-clip";
import { getCharacterDraftVoiceCatalog, previewCharacterDraftVoice } from "./character-draft-voice";
import { characterVoiceSample, characterVoiceSampleProfile } from "./character-voice-sample";
import { characterQuickStartRequestSchema, generateCharacterQuickStart } from "./character-quick-start";
import { moderateText } from "@/server/moderation/text-authority";
import {
  AFFILIATE_ATTRIBUTION_WINDOW_DAYS,
  AFFILIATE_TERMS_PATH,
  affiliateDashboard,
  applyAffiliate,
  attributeAffiliateSignup,
  recordAffiliateClick,
  type AffiliateTerms,
} from "./affiliate";
import { resolveCmsRouteWithReader } from "@/server/cms/published-route";
import { trackEvent, trackEventBestEffort } from "./product-events";
import { enforceRateLimit } from "@/server/lib/rate-limit";
import { submitReport } from "./reports";
import {
  generationJobSchema,
  type GenerationCreateBody,
  type GenerationSource,
} from "./generation-request-schema";
import {
  assertCharacterIdentityAuthorityMutable,
  readableCharacter,
} from "./generation-character-authority";
import {
  featureFlagEnabled,
  hasCharacterGenerationRecipe,
  hasCompleteGenerationRecipeSet,
  isExecutableGenerationProfile,
  supportedProfileOrientations,
} from "./generation-profile-catalog";
import {
  publicFeatureProjection,
  publicOfferAvailability,
} from "./offer-availability";
import {
  filterPublicTextToImageGenerationProfiles,
  generationProfileIsExplicitSelectionOnly,
  generationProfileReferenceIncompatibilities,
  generationReferenceRouteRequirements,
  projectPublicImageEditGenerationProfiles,
} from "./generation-profile-selection";
import {
  activeCustomerUserWhere,
  isCustomerEngagementActor,
  mutedTagSlugsForUser,
  normalizeMutedTagSlugs,
  publicCharacterAudienceWhere,
  directCharacterAudienceWhere,
  publicReadableMediaAssetWhere,
  publicCollectionAudienceWhere,
  resolvePublicCharacterReleaseAssetPack,
} from "./public-content-audience";
import {
  characterDTO,
  characterInclude,
  mediaCollectionDTO,
  mediaCollectionInclude,
  collectionMediaViewUrl,
  isExternalMediaUrl,
  mediaDisplayUrl,
  mediaFileExtension,
  mediaDerivativeKey,
  mediaGridUrl,
  mediaLibraryPosterViewUrl,
  mediaViewUrl,
  visualProfileDTO,
  formatCount,
  type CharacterWithPublicRelations,
} from "./public-read-model";
import { loadCharacterRendererPreview } from "@/server/modules/admin-v2/characters/renderer-preview";
import {
  booleanFromRecord,
  jsonRecord,
  jsonStringArray,
  numberFromRecord,
  pruneUndefined,
  stringFromRecord,
} from "./json-values";
import {
  clampPrompt,
  cleanPromptText,
  compileChatImagePrompt,
} from "./generation-prompt";
import {
  createReferenceSetRevision,
  referenceManifestFromRevision,
  referenceSnapshotInputs,
  type ReferenceSetWithReferences,
} from "./generation-reference-set";
import {
  activeGenerationStatuses,
  findExistingGenerationJob,
  generationWriteRequestFingerprint,
  isUniqueConstraintError,
  wakeQueuedGenerationDispatch,
} from "./generation-job-authority";
import {
  effectiveGenerationJobStatus,
  generationExecutionErrorCode,
  readGenerationJobs,
  generationJobInclude,
  latestGenerationAttemptStatuses,
  type GenerationJobWithRelations,
} from "./generation-job-read-model";
import { createGenerationJobForUser, prepareGenerationJobForUser } from "./generation-job-create";
import {
  quoteGenerationRetry,
  resolveGenerationRetryTarget,
  retryGenerationJobForUser,
} from "./generation-job-retry";
import {
  assertIdentityImageMedia,
  assertMediaOwner,
  assertNonSyntheticMediaAsset,
  mediaMetadataWithQuality,
} from "./customer-media-authority";
import {
  MAX_CHARACTER_TAGS,
  assertDraftOwner,
  assertDraftRevision,
  characterPreviewMatchesDraft,
  previewCharacterDraft,
  submitCharacterDraft,
  updateDraftWithRevision,
} from "./character-draft-write";
import { openCharacterEditDraft, wizardVisualProjection } from "./character-edit";
import { loadForYouProfile, rankForYou, type ForYouProfile } from "./for-you-ranking";
import {
  cumulativePopularOrderBy,
  DEFAULT_POPULAR_PERIOD,
  popularPeriod,
  windowedPopularPageIds,
  type PopularPeriod,
} from "./popular-ranking";
import { duplicateCharacterForUser } from "./character-duplicate";
import { updateCharacterForUser } from "./character-update";
import { recordMediaIdentityFeedback, recordMediaIntentFeedback, readMediaIntentFeedback, mediaIntentFeedbackProjection } from "./media-feedback";
import { dispatchCustomerCareRequest } from "./customer-care";

type ApiMethod = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
type SearchRouteSuggestion = {
  description: string;
  href: string;
  template: OurdreamRouteTemplate;
  title: string;
};

const credentialProvider = "credential";

// SPEC: 校验信息直接面向注册用户。
// INTENT: 前端只渲染这几条文案，默认的 zod 文案（"Too small: expected string to have
//   >=8 characters"）读不懂，用户不知道该改哪一项。
const signupSchema = z.object({
  email: z
    .string()
    .email("Enter a valid email address.")
    .transform((value) => value.toLowerCase()),
  password: z.string({ error: "Enter a password." }),
  // INVARIANT: 显示名必填。displayName 会出现在公开创作者页与分享文案上；以前留空时
  //   静默取邮箱 @ 前缀，等于把私密的邮箱局部变成公开名。
  name: z
    .string({ error: "Enter a display name." })
    .trim()
    .min(1, "Enter a display name.")
    .max(80, "Display name must be 80 characters or fewer."),
  // Referral code captured from /signup?ref=DREAM-XXXX (invite share link).
  ref: z.string().trim().min(1).max(64).optional(),
}).superRefine((body, ctx) => {
  const problem = newPasswordProblem(body.password, body.email);
  if (problem) ctx.addIssue({ code: "custom", path: ["password"], message: problem });
});

// Referral economy (give/get): both the new user and the inviter receive dreamcoins
// when an invitee signs up with a valid ref code. Idempotent per invitee via the
// ledger idempotencyKey, so replays/retries never double-mint.
// INTENT: 邀请奖励能把一次性小号的注册额度汇集到一个账号上。每个邀请人滚动窗口内有上限，
// 且必须是正常的 active customer；超限只停发邀请人奖励，被邀请人照常注册和领奖。
const REFERRAL_INVITER_REWARD_WINDOW_MS = REFERRAL_REWARD.inviterWindowDays * 86_400_000;

const loginSchema = z.object({
  email: z
    .string()
    .email("Enter a valid email address.")
    .transform((value) => value.toLowerCase()),
  password: z.string().min(1, "Enter your password."),
});

const ageGateSchema = z.object({
  country: z.string().max(2).optional(),
  sourcePath: z.string().max(240).optional(),
  policyVersion: z.string().max(80).default("2026-06-13"),
});

const draftCreateSchema = z.object({
  gender: z.enum(GENDERS).optional(),
  style: z.enum(CHARACTER_STYLES).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  age: z.number().int().min(18).max(120).optional(),
}).strict();

const draftPatchSchema = z.object({
  expectedUpdatedAt: z.string().datetime().optional(),
  step: z.number().int().min(0).max(12).optional(),
  gender: z.enum(GENDERS).nullable().optional(),
  style: z.enum(CHARACTER_STYLES).nullable().optional(),
  name: z.string().trim().min(1).max(80).nullable().optional(),
  age: z.number().int().min(18).max(120).optional(),
  appearance: z.record(z.string(), z.unknown()).optional(),
  hair: z.record(z.string(), z.unknown()).optional(),
  body: z.record(z.string(), z.unknown()).optional(),
  advancedDetails: characterDraftDetailsWriteSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(MAX_CHARACTER_TAGS).optional(),
}).strict();

const draftSubmitSchema = z.object({
  expectedUpdatedAt: z.string().datetime().optional(),
  visibility: z.enum(CHARACTER_VISIBILITY).default("private"),
}).strict();

const draftPreviewSelectSchema = z.object({
  expectedUpdatedAt: z.string().datetime().optional(),
  previewJobId: z.string().trim().min(1),
});

const presetCreateSchema = z.object({
  type: z.enum(["background", "pose", "outfit", "mode"]),
  category: z.string().max(80).optional(),
  label: z.string().trim().min(1).max(80),
  controls: z.record(z.string(), z.unknown()).default({}),
  visibility: z.enum(["private", "public", "unlisted"]).default("private"),
});

// INTENT: 用户只能在私有与公开之间切换。「unlisted」没有任何写入入口，持链接也读不到
// （getMediaCollection 只放行公开受众或作者），接受它只会造出一个用户以为能分享、实际打不开
// 的合集。读路径仍兼容展示系统清理写入的既有 unlisted 行。
const mediaCollectionVisibilitySchema = z.enum(["private", "public"]);

const generationFeedbackSchema = z.object({
  feedbackType: z.enum(["identity_match", "identity_mismatch", "intent_match", "intent_mismatch"]),
  direction: z.string().trim().max(600).optional(),
  sourceSurface: z.enum(["chat", "generator", "gallery"]),
});

const characterLookAppearanceSchema = z
  .record(z.string(), z.unknown())
  .superRefine((value, ctx) => {
    const allowedKeys = new Set(["outfit", "hair", "accessories", "makeup", "description"]);
    for (const key of Object.keys(value)) {
      if (allowedKeys.has(key)) continue;
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: `${key} is an identity trait; a Look may only change styling`,
      });
    }
  });

const characterLookSchema = z.object({
  label: z.string().trim().min(1).max(80),
  appearanceDelta: characterLookAppearanceSchema,
  referenceAssetId: z.string().trim().min(1).optional(),
});

const characterLookPatchSchema = characterLookSchema.partial().extend({
  status: z.enum(["active", "archived"]).optional(),
  expectedVisualProfileId: z.string().trim().min(1).optional(),
});

const mediaCollectionCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  visibility: mediaCollectionVisibilitySchema.default("private"),
  mediaAssetId: z.string().optional(),
});

const mediaCollectionUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  visibility: mediaCollectionVisibilitySchema.optional(),
});

const mediaCollectionItemSchema = z.object({
  mediaAssetId: z.string(),
  publishMedia: z.boolean().default(false),
});

const profilePatchSchema = z.object({
  displayName: z.string().trim().min(1, "Enter a display name.").max(80, "Display name must be 80 characters or fewer.").optional(),
  // INVARIANT: 头像只能是站内相对路径（如本人 media 的 /api/v1/media/:id/content）。
  // 外部 URL 会让他人浏览时向任意主机发请求，且 next/image 未配置远程主机会直接渲染失败；
  // "//" 与反斜杠在浏览器里都会被解析成协议相对的外部地址。
  image: z
    .string()
    .max(2_048)
    .refine((value) => /^\/(?![/\\])/.test(value) && !value.includes("\\"), {
      message: "Profile image must be a path on this site",
    })
    .optional(),
});

const preferencesPatchSchema = z.object({
  locale: z.string().trim().min(2).max(16).optional(),
  mutedTags: z.array(z.string().trim().min(1).max(80)).max(80).optional(),
  safeModeFlags: z.record(z.string(), z.unknown()).optional(),
  notificationSettings: z.record(z.string(), z.unknown()).optional(),
});

const redeemSchema = z.object({
  code: z.string().trim().min(3).max(80),
});

const eventSchema = z.object({
  name: z.string().trim().min(1).max(120),
  props: z.record(z.string(), z.unknown()).default({}),
});

const characterExposureClientSchema = z.object({
  contextToken: z.string().min(1).max(4_096),
  exposureId: z.string().min(1),
  eventType: z.enum(["eligible_impression", "detail_view"]),
  parentExposureId: z.string().min(1).nullable().default(null),
  journeyId: z.string().min(1),
  characterId: z.string().min(1),
  placementId: z.string().min(1).nullable(),
  visibleRatio: z.number().min(0).max(1),
  visibleDurationMs: z.number().int().nonnegative(),
}).strict().superRefine((event, ctx) => {
  if (event.eventType === "eligible_impression" && event.parentExposureId !== null) {
    ctx.addIssue({ code: "custom", path: ["parentExposureId"], message: "Impressions are exposure roots" });
  }
  if (event.eventType === "detail_view" && event.parentExposureId === null) {
    ctx.addIssue({ code: "custom", path: ["parentExposureId"], message: "Detail views require an exposure chain" });
  }
});

const experimentExposureClientSchema = z.object({
  exposureId: z.string().min(1).max(200),
  assignmentId: z.string().min(1).max(200),
  surface: z.literal("community.leaderboard"),
}).strict();

export async function dispatchV1(request: Request, segments: string[]) {
  try {
    // An expected owner is a constraint, never authentication. Check it before
    // any route reads private data, replays an intent or mutates an account.
    if (request.headers.has("x-idream-viewer-scope")) {
      requireExpectedViewer(request, requireUser(await getAuthCtx(request)).id);
    }
    const response = await dispatchV1Unsafe(request, segments);
    return withPrivateNoStoreHeaders(response);
  } catch (error) {
    let response: Response;
    if (error instanceof AppError) {
      response = fail(error);
      return withPrivateNoStoreHeaders(response);
    }
    if (error instanceof z.ZodError) {
      response = fail(
        new AppError("bad_request", "Validation failed", error.flatten()),
      );
      return withPrivateNoStoreHeaders(response);
    }
    logger.error(
      { err: error, method: request.method, path: new URL(request.url).pathname },
      "Unhandled v1 route error",
    );
    response = fail(new AppError("internal", "Internal error"));
    return withPrivateNoStoreHeaders(response);
  }
}

function withPrivateNoStoreHeaders(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "private, no-store, max-age=0");
  headers.set("pragma", "no-cache");
  appendVaryHeader(headers, "Cookie");
  appendVaryHeader(headers, "Authorization");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function appendVaryHeader(headers: Headers, value: string) {
  const values = new Set(
    (headers.get("vary") ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
  values.add(value);
  headers.set("vary", [...values].join(", "));
}

async function dispatchV1Unsafe(request: Request, segments: string[]) {
  const method = request.method as ApiMethod;
  const [resource, id, action, child, grandchild] = segments;

  if (!resource) return ok({ service: "idream-api", version: "v1" });

  const accountAccessResponse = await dispatchAccountAccess(request, segments);
  if (accountAccessResponse) return accountAccessResponse;
  const editReviewResponse = await dispatchChatImageEditReview(request, segments);
  if (editReviewResponse) return editReviewResponse;
  const mediaQuoteResponse = await dispatchChatMediaQuote(request, segments);
  if (mediaQuoteResponse) return mediaQuoteResponse;
  const videoResponse = await dispatchChatVideo(request, segments, generationJobResponse);
  if (videoResponse) return videoResponse;
  const comicResponse = await dispatchComics(request, segments);
  if (comicResponse) return comicResponse;
  const packResponse = await dispatchPacks(request, segments);
  if (packResponse) return packResponse;


  if (resource === "auth") {
    // 凭据端点：便宜、可自动重复、失败无代价 —— 爆破与批量注册的入口。
    // INTENT: 限流在 signup()/login() 内、表单格式校验之后计数——填错表单（空字段、邮箱格式、
    //   弱密码）不扣额度；凭据错误、邮箱已注册仍然计数，爆破与枚举照样被挡。
    if (id === "signup" && method === "POST") return signup(request);
    if (id === "login" && method === "POST") return login(request);
    if (id === "logout" && method === "POST") return logout(request);
  }

  if (resource === "me") {
    if (!id && method === "GET") return me(request);
    if (id === "preferences" && method === "PATCH") return updatePreferences(request);
  }

  if (resource === "age-gate" && id === "accept" && method === "POST") {
    return acceptAgeGate(request);
  }

  // 公开站内公告（无需鉴权/年龄门）：banner 读取，仅回 active + 时间窗内的展示字段。
  if (resource === "announcements" && !id && method === "GET") {
    const items = activeAnnouncements(await readAnnouncements(), Date.now());
    return ok({
      items: items.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        level: a.level,
        href: a.href,
      })),
    });
  }

  if (resource === "age-verification") {
    if (id === "status" && method === "GET") return ageVerificationStatus(request);
    if (id === "sessions" && method === "POST") return createAgeVerificationSession(request);
    if (id === "webhooks" && action && method === "POST") {
      return ageVerificationWebhook(request, action);
    }
  }

  if (resource === "characters") {
    if (!id && method === "GET") return listCharacters(request);
    if (id && !action && method === "GET") return getCharacter(request, id);
    if (id && action === "voice-sample" && !child && method === "GET") return characterVoiceSampleAudio(request, id);
    if (id && action === "like" && method === "POST") return likeCharacter(request, id);
    if (id && action === "like" && method === "DELETE") return unlikeCharacter(request, id);
    if (id && action === "report" && method === "POST") {
      await enforceRateLimit(request, "contentReport");
      return submitReport(request, { targetType: "character", targetId: id });
    }
    if (id && action === "duplicate" && method === "POST") return duplicateCharacter(request, id);
    if (id && action === "edit-draft" && method === "POST") return openEditDraft(request, id);
    if (id && action === "looks" && !child && method === "GET") return listCharacterLooks(request, id);
    if (id && action === "looks" && !child && method === "POST") return createCharacterLook(request, id);
    if (id && action === "looks" && child && method === "PATCH") {
      return updateCharacterLook(request, id, child);
    }
    if (id && action === "looks" && child && method === "DELETE") {
      return archiveCharacterLook(request, id, child);
    }
    if (id && !action && method === "PATCH") return updateCharacter(request, id);
    if (id && !action && method === "DELETE") return archiveCharacter(request, id);
  }

  if (resource === "tags" && !id && method === "GET") return listTags(request);

  // Affiliate creator economy: applications/dashboard require an authenticated
  // user; click attribution is intentionally public, rate limited and deduplicated per visitor.
  if (resource === "affiliate") {
    if (id === "application" && !action && method === "POST") {
      const ctx = await getAuthCtx(request);
      const user = requireUser(ctx);
      return ok(await applyAffiliate(prisma, user.id, await jsonBody(request), await loadAffiliateTerms()), { status: 201 });
    }
    if (id === "dashboard" && !action && method === "GET") {
      const ctx = await getAuthCtx(request);
      const user = requireUser(ctx);
      return ok({
        ...(await affiliateDashboard(prisma, user.id, Object.fromEntries(new URL(request.url).searchParams))),
        terms: await loadAffiliateTerms(),
        attributionWindowDays: AFFILIATE_ATTRIBUTION_WINDOW_DAYS,
      });
    }
    if (id === "click" && !action && method === "POST") {
      const ctx = await getAuthCtx(request);
      await enforceRateLimit(request, "affiliateClick", ctx.userId);
      const body = z.record(z.string(), z.unknown()).parse(await jsonBody(request));
      const code = z.string().trim().min(1).max(120).parse(body.code);
      const landingPath = z.string().trim().min(1).max(500).parse(body.landingPath ?? "/");
      const cookie = parseCookieHeader(request.headers.get("cookie")).get(AFFILIATE_COOKIE);
      const click = await recordAffiliateClick(prisma, {
        code,
        cookieVisitorKey: cookie?.startsWith(`${code}:`) ? cookie.slice(code.length + 1) : null,
        landingPath,
        viewerUserId: ctx.userId,
      });
      if (!click) return ok({ id: null });
      const response = ok({ id: click.id }, { status: 201 });
      response.headers.append(
        "set-cookie",
        affiliateAttributionCookie(`${code}:${click.visitorKey}`, AFFILIATE_ATTRIBUTION_WINDOW_DAYS),
      );
      return response;
    }
  }
  // 前台创建页拉取可用角色模板（仅 isActive，公开只读，见 CHARACTER_MANAGEMENT_PLAN §B）。
  if (resource === "character-templates" && !id && method === "GET") {
    return listActiveTemplates();
  }
  if (resource === "search" && id === "suggest" && method === "GET") return suggest(request);

  if (resource === "character-voices") {
    const ctx = await getAuthCtx(request);
    requireAgeGate(ctx);
    if (!id && method === "GET") return ok(await getCharacterDraftVoiceCatalog());
    if (id === "preview" && !action && method === "POST") {
      const previewer = requireUser(ctx);
      requireAgeVerified(ctx);
      await enforceRateLimit(request, "voicePreview", previewer.id);
      const selection = characterDraftVoiceSelectionSchema.parse(await jsonBody(request));
      return ok(await previewCharacterDraftVoice({
        ...selection,
        text: "Hello, it's good to meet you. I'm happy we can spend some time together.",
      }));
    }
  }

  if (resource === "character-drafts") {
    if (!id && method === "POST") return createDraft(request);
    if (id === "quick-start" && !action && method === "POST") return quickStartDraft(request);
    if (id === "current" && !action && method === "GET") return currentDraft(request);
    if (id && !action && method === "GET") return exactDraft(request, id);
    if (id && !action && method === "PATCH") return updateDraft(request, id);
    if (id && action === "preview" && method === "POST") return previewDraft(request, id);
    if (id && action === "preview" && method === "GET") return previewStatus(request, id);
    if (id && action === "preview-anchor" && method === "POST") return selectPreviewAnchor(request, id);
    if (id && action === "submit" && method === "POST") return submitDraft(request, id);
    if (id && action === "tags" && method === "POST") return updateDraftTags(request, id);
  }

  // Main owns Chat product state and idempotency. proxyChatRequest is a legacy
  // name for the Turn Ledger façade; only AgentRun admission/cancel/SSE crosses
  // the Chat service boundary, which remains a hard execution dependency.
  if (resource === "chat" || resource === "messages") {
    return proxyChatRequest(request, segments);
  }

  if (resource === "generation") {
    if (id === "video-sequences") return videoSequences(request, action, child);
    if (id === "context" && !action && method === "GET") return generationContextRead(request);
    if (id === "config" && !action && method === "GET") return generationConfig(request);
    if (id === "quote" && !action && method === "POST") return generationQuote(request);
    if (id === "jobs" && !action && method === "POST") return createGenerationJob(request);
    if (id === "voice" && (!action || action === "quote") && !child && method === "POST") {
      const auth = await getAuthCtx(request);
      // Keep authentication/age rejection ahead of body decoding, including
      // malformed JSON. The common business entry also enforces these guards.
      requireUser(auth);
      requireAgeGate(auth);
      requireAgeVerified(auth);
      const input = await jsonBody(request);
      const deps = { entitlementMap, readableCharacter };
      if (action === "quote") return ok({ quote: await quoteVoiceClip(auth, input, deps) });
      const result = await createVoiceClip(auth, input, deps, undefined, request.signal);
      return ok(result.value, { status: result.kind === "created" ? 201 : 200 });
    }
    if (id === "jobs" && !action && method === "GET") return listGenerationJobs(request);
    if (id === "jobs" && action && !child && method === "GET") return getGenerationJob(request, action);
    if (
      id === "jobs" &&
      action &&
      child === "retry" &&
      grandchild === "quote" &&
      method === "POST"
    ) {
      return generationRetryQuote(request, action);
    }
    if (
      id === "jobs" &&
      action &&
      child === "retry" &&
      !grandchild &&
      method === "POST"
    ) {
      return retryGenerationJob(request, action);
    }
    if (id === "presets" && !action && method === "GET") return listPresets(request);
    if (id === "presets" && !action && method === "POST") return createPreset(request);
    if (id === "presets" && action && method === "PATCH") return updatePreset(request, action);
    if (id === "presets" && action && method === "DELETE") return archivePreset(request, action);
  }

  if (resource === "media") {
    if (!id && method === "GET") return listMedia(request);
    if (id === "import-url" && !action && method === "POST") return importMediaUrl(request);
    if (id === "import-url" && action === "request" && !child && method === "GET") return readMediaUrlImport(request);
    if (id === "collections" && !action && method === "GET") return listMediaCollections(request);
    if (id === "collections" && !action && method === "POST") return createMediaCollection(request);
    if (id === "collections" && action && !child && method === "GET") {
      return getMediaCollection(request, action);
    }
    if (id === "collections" && action && child === "items" && grandchild && method === "DELETE") {
      return removeMediaFromCollection(request, action, grandchild);
    }
    if (id === "collections" && action && !child && method === "PATCH") {
      return updateMediaCollection(request, action);
    }
    if (id === "collections" && action && child === "items" && method === "POST") {
      return addMediaToCollection(request, action);
    }
    if (id === "bulk" && method === "POST") return bulkMedia(request);
    if (id && action === "like" && method === "POST") return likeMedia(request, id);
    if (id && action === "like" && method === "DELETE") return unlikeMedia(request, id);
    if (id && action === "feedback" && method === "POST") return recordMediaFeedback(request, id);
    if (id && action === "feedback" && method === "GET") return getMediaFeedback(request, id);
    if (id && action === "use-as-character-image" && method === "POST") {
      return setMediaAsCharacterImage(request, id);
    }
    if (id && action === "add-to-identity" && method === "POST") return addMediaToIdentity(request, id);
    if (id && action === "save-as-look" && method === "POST") return saveMediaAsCharacterLook(request, id);
    if (id && action === "enhance" && method === "POST" && (!child || child === "quote")) {
      return mediaEnhancement(request, id, child === "quote");
    }
    if (id && action === "variation" && child === "quote" && method === "POST") {
      return mediaVariationQuote(request, id);
    }
    if (id && action === "variation" && !child && method === "POST") {
      return createMediaVariation(request, id);
    }
    if (id && action === "content" && method === "GET") return contentMedia(request, id);
    if (id && action === "thumbnail" && method === "GET") return contentMedia(request, id, "thumbnail");
    if (id && action === "poster" && method === "GET") return contentMedia(request, id, "poster");
    if (id && action === "download" && method === "GET") return downloadMedia(request, id);
    if (id && !action && method === "DELETE") return deleteMedia(request, id);
  }

  if (resource === "plans" && !id && method === "GET") return listPlans();
  if (resource === "billing") {
    if (id === "coin-offers" && !action && method === "GET") return listCoinOffers(request);
    if (id === "coin-checkout" && !action && method === "POST") return checkoutCoinOffer(request);
    if (id === "coin-purchases" && !action && method === "GET") return coinPurchaseHistory(request);
    if (id === "coin-purchases" && action && child === "reconcile" && method === "POST") return reconcileCoinPurchase(request, action);
    if (id === "checkout" && method === "POST") return checkout(request);
    if (id === "portal" && method === "POST") return billingPortal(request);
    if (id === "cancel" && method === "POST") return cancelSubscription(request);
    if (id === "resume" && method === "POST") return resumeSubscription(request);
    if (id === "webhooks" && action && method === "POST") return billingWebhook(request, action);
  }
  if (resource === "dreamcoins" && method === "GET") return dreamcoins(request);

  if (resource === "library" && id && method === "GET") return library(request, id);

  if (resource === "profile") {
    if (id === "chat-persona" && !action) {
      const user = requireUser(await getAuthCtx(request));
      if (method === "GET") return ok(await getUserChatPersona(user.id));
      if (method === "PUT") return ok(await updateUserChatPersona(user.id, await jsonBody(request)));
      if (method === "DELETE") {
        // Unlike bodyless resource deletion, clearing a persona requires the
        // loaded owner and CAS version; the general DELETE reader discards them.
        const body: unknown = await request.json().catch(() => null);
        return ok(await clearUserChatPersona(user.id, body));
      }
    }
    if (!id && method === "GET") return profile(request);
    if (!id && method === "PATCH") return updateProfile(request);
    if (id === "preferences" && method === "GET") return profilePreferences(request);
    if (id === "preferences" && method === "PATCH") return updatePreferences(request);
    if (id === "language" && method === "PATCH") return updateLanguage(request);
  }

  if (resource === "redeem-codes" && id === "redeem" && method === "POST") {
    // 码空间小且哈希弱，枚举收益高。
    await enforceRateLimit(request, "redeemCode");
    return redeemCode(request);
  }

  if (resource === "referrals") {
    if (!id && method === "GET") return referrals(request);
    if (id === "invite" && method === "POST") return inviteReferral(request);
  }

  if (resource === "account") {
    if (id === "sign-out-all" && method === "POST") return signOutAll(request);
  }

  const customerCareResponse = await dispatchCustomerCareRequest(request, segments);
  if (customerCareResponse) return customerCareResponse;

  if (resource === "users" && id && action === "follow") {
    if (method === "POST") return followUser(request, id);
    if (method === "DELETE") return unfollowUser(request, id);
  }

  if (resource === "events" && id === "track" && method === "POST") {
    // 匿名开放写入口：正常会话打点不少，阈值放宽但不能无界。
    await enforceRateLimit(request, "eventTrack");
    return track(request);
  }
  if (resource === "feed") return feed(request, segments);
  if (resource === "community") return community(request, segments);
  if (resource === "creators" && id && !action && method === "GET") {
    return creatorProfile(request, id);
  }
  if (resource === "creator-studio" && !id && method === "GET") return creatorStudio(request);

  throw Errors.notFound("API route not found", { path: `/${segments.join("/")}` });
}

// Read uncached: an applicant must accept the version that is published now.
async function loadAffiliateTerms(): Promise<AffiliateTerms> {
  const resolution = await resolveCmsRouteWithReader(AFFILIATE_TERMS_PATH, (path) =>
    prisma.routePage.findUnique({ where: { path } }));
  if (resolution.state === "published") {
    return {
      state: "published",
      version: resolution.page.publishedAt.toISOString(),
      title: resolution.page.title,
      path: resolution.page.path,
    };
  }
  return resolution.state === "unavailable" ? { state: "unavailable" } : { state: "unpublished" };
}

async function signup(request: Request) {
  const body = signupSchema.parse(await jsonBody(request));
  await enforceRateLimit(request, "authSignup");
  const ctx = await getAuthCtx(request);
  if (isReservedInternalEmail(body.email)) {
    throw Errors.badRequest("Email domain is reserved");
  }
  const existing = await prisma.user.findUnique({ where: { email: body.email } });
  if (existing) throw Errors.conflict("Email already registered");

  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
  const token = createSessionToken();
  const recoveryCode = newRecoveryCode();
  const user = await prisma.$transaction(async (tx) => {
    const anonymousId = await claimableAnonymousId(tx, ctx.anonymousId);
    const created = await tx.user.create({
      data: {
        email: body.email,
        emailVerified: false,
        dataClass: registeredUserDataClass(body.email),
        name: body.name,
        displayName: body.name,
        ...(anonymousId ? { anonymousId } : {}),
        accounts: {
          create: {
            providerId: credentialProvider,
            accountId: body.email,
            password: hashPassword(body.password),
          },
        },
        sessions: {
          create: {
            token,
            expiresAt,
          },
        },
        preferences: {
          create: {
            mutedTags: [],
            safeModeFlags: {},
            notificationSettings: {},
          },
        },
      },
    });
    await storeRecoveryCode(tx, created.id, recoveryCode);
    if (anonymousId) {
      await tx.ageGateAcceptance.updateMany({
        where: { anonymousId, userId: null },
        data: { userId: created.id },
      });
    }
    await postDreamcoinEntry(tx, {
      kind: "signup_bonus",
      userId: created.id,
      amount: 250,
      sourceId: `signup:${created.id}`,
      idempotencyKey: `signup_bonus:${created.id}`,
    });
    // Referral give/get: one share code can convert many invitees. Keep the
    // parent invite row (inviteeId=null) and append one conversion row per signup
    // so admin/progress views do not lose prior invitee attribution.
    if (body.ref) {
      const referral = await tx.referral.findFirst({
        where: { code: body.ref, inviteeId: null },
      });
      if (referral && referral.inviterId !== created.id) {
        // INVARIANT: the inviter row lock serializes concurrent signups on one
        // code, so the window count cannot be raced past the limit.
        await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${referral.inviterId} FOR UPDATE`;
        const inviterEligible = Boolean(await tx.user.findFirst({
          where: { id: referral.inviterId, ...activeCustomerUserWhere },
          select: { id: true },
        })) && await tx.referral.count({
          where: {
            inviterId: referral.inviterId,
            inviteeId: { not: null },
            rewardStatus: "granted",
            createdAt: { gte: new Date(Date.now() - REFERRAL_INVITER_REWARD_WINDOW_MS) },
          },
        }) < REFERRAL_REWARD.inviterLimit;
        const conversion = await tx.referral.create({
          data: {
            inviterId: referral.inviterId,
            inviteeId: created.id,
            code: referral.code,
            status: "completed",
            rewardStatus: inviterEligible ? "granted" : "not_eligible",
          },
        });
        await postDreamcoinEntry(tx, {
          kind: "referral",
          beneficiary: "invitee",
          userId: created.id,
          amount: REFERRAL_REWARD.inviteeDreamcoins,
          sourceId: conversion.id,
          idempotencyKey: `referral_invitee:${created.id}`,
        });
        if (inviterEligible) {
          await postDreamcoinEntry(tx, {
            kind: "referral",
            beneficiary: "inviter",
            userId: referral.inviterId,
            amount: REFERRAL_REWARD.inviterDreamcoins,
            sourceId: created.id,
            idempotencyKey: `referral_inviter:${created.id}`,
          });
        }
      }
    }
    await attributeAffiliateSignup(
      tx,
      parseCookieHeader(request.headers.get("cookie")).get(AFFILIATE_COOKIE),
      created.id,
    );
    await appendCanonicalMetricEvent(tx, {
      sourceEventId: `signup:${created.id}`,
      eventType: METRIC_PRODUCT_EVENTS.customerSignupCompleted,
      occurredAt: created.createdAt,
      userId: created.id,
      context: { source: "credential_signup" },
      payload: { userId: created.id },
    });
    return created;
  }).catch(async (error) => {
    // Concurrent requests can both pass the cheap pre-check. Resolve the
    // database uniqueness winner to the same public conflict contract instead
    // of leaking a Prisma P2002 as a 500.
    if (isUniqueConstraintError(error)) {
      const concurrent = await prisma.user.findUnique({
        where: { email: body.email },
        select: { id: true },
      });
      if (concurrent) throw Errors.conflict("Email already registered");
    }
    throw error;
  });
  await trackEventBestEffort(
    "signup",
    { source: "api" },
    { userId: user.id, anonymousId: ctx.anonymousId },
  );

  const response = ok({
    user: userDTO(user),
    session: { expiresAt },
    recoveryCode,
    recoveryCodeExpiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1_000).toISOString(),
  });
  response.headers.append("set-cookie", sessionCookie(token, expiresAt));
  return response;
}

async function claimableAnonymousId(
  tx: Prisma.TransactionClient,
  anonymousId: string | undefined,
) {
  if (!anonymousId) return undefined;
  const owner = await tx.user.findUnique({
    where: { anonymousId },
    select: { id: true },
  });
  return owner ? undefined : anonymousId;
}

async function login(request: Request) {
  const body = loginSchema.parse(await jsonBody(request));
  await enforceRateLimit(request, "authLogin");
  const candidate = await prisma.user.findUnique({ where: { email: body.email }, select: { id: true } });
  const account = candidate ? await passwordAccountForUser(prisma, candidate.id) : null;

  if (!account || !verifyPassword(body.password, account.password)) {
    throw Errors.unauthorized("Invalid email or password");
  }

  const token = createSessionToken();
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
  const currentUser = await prisma.$transaction(async (tx) => {
    // Account deletion uses the same User-root lock before revoking sessions.
    // Re-check beneath that lock so a login that read credentials just before
    // deletion cannot create a fresh session after revocation committed.
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM users WHERE id = ${account.userId} FOR UPDATE
    `);
    const user = await tx.user.findUnique({ where: { id: account.userId } });
    if (!user || user.status !== "active" || user.deletedAt) {
      // INTENT: 密码已验证，告诉本人账号在删除宽限期、何时完成；换了设备、没存回执的
      //   用户否则只看到 "not active"，无从得知账号状态（AC-03）。
      const deletion = await tx.accountDeletion.findUnique({
        where: { userId: account.userId },
        select: { graceEndsAt: true },
      });
      if (deletion) {
        const date = deletion.graceEndsAt.toISOString().slice(0, 10);
        throw Errors.forbidden(`This account was deleted at your request. Erasure completes by ${date}; it can no longer be signed in to.`);
      }
      throw Errors.forbidden("Account is not active");
    }
    const currentAccount = await passwordAccountForUser(tx, account.userId);
    if (!currentAccount || currentAccount.id !== account.id || !verifyPassword(body.password, currentAccount.password)) {
      throw Errors.unauthorized("Invalid email or password");
    }
    await tx.session.create({
      data: {
        userId: account.userId,
        token,
        expiresAt,
        userAgent: request.headers.get("user-agent"),
      },
    });
    return user;
  });
  await trackEventBestEffort("login", { source: "api" }, { userId: account.userId });

  const response = ok({
    user: userDTO(currentUser),
    session: { expiresAt },
  });
  response.headers.append("set-cookie", sessionCookie(token, expiresAt));
  return response;
}

async function logout(request: Request) {
  const cookies = parseRequestCookies(request);
  const tokens = [cookies.get("idream_session"), cookies.get("idream_admin_session")].filter(
    (token): token is string => Boolean(token),
  );
  if (tokens.length) await prisma.session.deleteMany({ where: { token: { in: tokens } } });
  const response = empty();
  response.headers.append("set-cookie", clearSessionCookie());
  response.headers.append("set-cookie", clearAdminSessionCookie());
  return response;
}

async function me(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = ctx.userId
    ? await prisma.user.findUnique({ where: { id: ctx.userId } })
    : null;
  const [entitlements, balance, availability] = await Promise.all([
    ctx.userId ? entitlementMap(ctx.userId) : Promise.resolve({}),
    ctx.userId ? dreamcoinBalance(ctx.userId) : Promise.resolve(0),
    publicOfferAvailability(),
  ]);

  const response = ok({
    user: user ? userDTO(user) : null,
    anonymousId: ctx.anonymousId,
    ageGate: { accepted: ctx.ageGateAccepted },
    ageVerification: { status: ctx.ageVerificationStatus },
    entitlements: publicFeatureProjection(entitlements, availability),
    dreamcoins: { balance },
  });
  // INTENT: DB 已接受、但这个浏览器还没有年龄门 cookie（换了设备登录）时补发，
  //   让下次硬加载走首帧视觉提示，不再每次闪黑屏。cookie 只由服务端在 DB 接受后写。
  if (
    ctx.ageGateAccepted &&
    parseCookieHeader(request.headers.get("cookie")).get(AGE_GATE_COOKIE) !== "true"
  ) {
    response.headers.append("set-cookie", ageGateCookie());
  }
  return response;
}

async function acceptAgeGate(request: Request) {
  const body = ageGateSchema.parse(await jsonBody(request));
  const ctx = await getAuthCtx(request);
  const anonymousId = ctx.anonymousId ?? createAnonymousId();

  const existing = await prisma.ageGateAcceptance.findFirst({
    where: {
      ...(ctx.userId ? { userId: ctx.userId } : { anonymousId }),
      policyVersion: body.policyVersion,
    },
    select: { id: true },
  });
  if (!existing) {
    await prisma.ageGateAcceptance.create({
      data: {
        userId: ctx.userId,
        anonymousId,
        country: body.country,
        sourcePath: body.sourcePath,
        policyVersion: body.policyVersion,
      },
    });
  }
  await trackEventBestEffort(
    "age_gate_accepted",
    { sourcePath: body.sourcePath },
    { userId: ctx.userId, anonymousId },
  );

  const response = ok({ accepted: true, anonymousId });
  response.headers.append("set-cookie", ageGateCookie());
  response.headers.append("set-cookie", anonymousCookie(anonymousId));
  return response;
}

async function ageVerificationStatus(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  return ok({ status: await currentAgeVerificationStatus(user.id) });
}

async function createAgeVerificationSession(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  // INVARIANT: the local intent exists before the provider can call us back.
  // A provider may finish verification before createSession returns; the
  // response path must enrich that same row, never append a newer pending row.
  const intent = await prisma.ageVerification.create({
    data: {
      userId: user.id,
      provider: env.AGE_VERIFICATION_PROVIDER,
      status: "pending",
      metadata: toInputJson({
        callbackUrl: env.AGE_VERIFY_CALLBACK_URL ?? null,
        linkBackUrl: env.AGE_VERIFY_LINK_BACK_URL ?? null,
        sessionUrl: null,
      }),
    },
  });

  let result: Awaited<ReturnType<typeof providers.ageVerification.createSession>>;
  try {
    result = await providers.ageVerification.createSession({ userId: user.id });
  } catch (error) {
    await markAgeVerificationIntentFailed(intent.id);
    throw error;
  }
  if (!result.ok) {
    await markAgeVerificationIntentFailed(intent.id);
    throw Errors.internal(result.error.message, result.error);
  }

  await prisma.ageVerification.updateMany({
    where: { id: intent.id, status: { in: ["required", "pending"] } },
    data: {
      provider: result.data.provider,
      providerVerificationId: result.data.providerVerificationId,
      status: result.data.status,
    },
  });
  // The callback may have terminalized the row while createSession was in flight.
  // Enrich its immutable launch-route snapshot without regressing that status.
  await prisma.ageVerification.update({
    where: { id: intent.id },
    data: {
      provider: result.data.provider,
      providerVerificationId: result.data.providerVerificationId,
      metadata: toInputJson({
        callbackUrl: env.AGE_VERIFY_CALLBACK_URL ?? null,
        linkBackUrl: env.AGE_VERIFY_LINK_BACK_URL ?? null,
        sessionUrl: result.data.url ?? null,
      }),
    },
  });
  const verification = await prisma.ageVerification.findUniqueOrThrow({
    where: { id: intent.id },
  });

  return ok({ verification, url: result.data.url });
}

async function markAgeVerificationIntentFailed(id: string) {
  await prisma.ageVerification.updateMany({
    where: { id, status: { in: ["required", "pending"] } },
    data: { status: "failed" },
  });
}

// SPEC (BackendFeatureSpec §5.1): identity-verification provider callback.
// INVARIANTS: idempotent by provider event id; applies the reported status to
// the user's latest age_verification exactly once.
async function ageVerificationWebhook(request: Request, provider: string) {
  if (provider !== env.AGE_VERIFICATION_PROVIDER) {
    throw Errors.badRequest(
      "Webhook provider does not match the configured age verification provider",
    );
  }
  const rawBody = await bodyText(request);
  const payload = parseJsonText(rawBody);
  const incomingEventId =
    request.headers.get("x-provider-event-id") ??
    (isRecord(payload) && typeof payload.providerEventId === "string"
      ? payload.providerEventId
      : cryptoRandomId("age_evt"));
  const incomingDeliveryId =
    request.headers.get("x-provider-delivery-id") ??
    request.headers.get("x-gocam-delivery-id") ??
    (isRecord(payload) && typeof payload.deliveryId === "string"
      ? payload.deliveryId
      : incomingEventId);

  const parsed = await providers.ageVerification.parseWebhook({
    providerEventId: incomingEventId,
    deliveryId: incomingDeliveryId,
    payload,
    rawBody,
    signature:
      request.headers.get("x-age-verify-signature") ??
      request.headers.get("x-gocam-signature") ??
      request.headers.get("x-signature") ??
      undefined,
  });
  if (!parsed.ok) throw Errors.badRequest(parsed.error.message, parsed.error);

  const eventId = parsed.data.providerEventId;
  const payloadHash = canonicalJsonHash(payload);
  const targetHash = canonicalJsonHash({
    providerVerificationId: parsed.data.providerVerificationId ?? null,
    status: parsed.data.status,
    userId: parsed.data.userId ?? null,
  });
  let event = await prisma.providerEvent.upsert({
    where: { provider_providerEventId: { provider, providerEventId: eventId } },
    update: {},
    create: {
      provider,
      providerEventId: eventId,
      type: "age.verification",
      payload: toInputJson(payload),
      targetHash,
    },
  });
  if (event.type !== "age.verification") {
    throw Errors.conflict("Age verification event type changed across deliveries", {
      providerEventId: eventId,
    });
  }
  if (!event.targetHash) {
    if (canonicalJsonHash(event.payload) !== payloadHash) {
      throw Errors.conflict("Age verification event payload changed across deliveries", {
        providerEventId: eventId,
      });
    }
    await prisma.providerEvent.updateMany({
      where: { id: event.id, targetHash: null },
      data: { targetHash },
    });
    event = await prisma.providerEvent.findUniqueOrThrow({ where: { id: event.id } });
  }
  if (event.targetHash !== targetHash) {
    throw Errors.conflict("Age verification event target changed across deliveries", {
      providerEventId: eventId,
    });
  }
  const delivery = await prisma.providerEventDelivery.upsert({
    where: {
      eventId_deliveryId: {
        eventId: event.id,
        deliveryId: parsed.data.deliveryId,
      },
    },
    update: {},
    create: {
      eventId: event.id,
      deliveryId: parsed.data.deliveryId,
      payload: toInputJson(payload),
      payloadHash,
    },
  });
  if (delivery.payloadHash !== payloadHash) {
    throw Errors.conflict("Age verification delivery payload changed", {
      providerEventId: eventId,
    });
  }
  if (event.processedAt) return ok({ processed: false, idempotent: true });

  const { userId, providerVerificationId, status } = parsed.data;
  if (userId || providerVerificationId) {
    const latest =
      userId
        ? await prisma.ageVerification.findFirst({
            where: { userId },
            orderBy: { createdAt: "desc" },
          })
        : await prisma.ageVerification.findFirst({
            where: { providerVerificationId },
            orderBy: { createdAt: "desc" },
          });
    const verifiedAt = status === "verified" ? new Date() : null;
    if (latest) {
      await prisma.ageVerification.update({
        where: { id: latest.id },
        data: { status, provider, providerVerificationId, verifiedAt },
      });
    } else if (userId) {
      await prisma.ageVerification.create({
        data: { userId, provider, providerVerificationId, status, verifiedAt, metadata: {} },
      });
    }
  }

  await prisma.providerEvent.update({
    where: { id: event.id },
    data: { processedAt: new Date() },
  });
  return ok({ processed: true });
}

// SPEC: every word of the query must match the name, description, a tag or the
// style, so "slow-burn elf" finds an elf tagged slow-burn; the whole query may
// also name one tag ("slow burn"). Explore and the search dropdown share it.
function characterSearchWhere(q: string): Prisma.CharacterWhereInput | null {
  const nameFilter = nameMatch(q);
  if (!nameFilter) return null;
  const terms = nameFilter.contains.split(" ").slice(0, 6);
  const tagNamed = (text: string): Prisma.CharacterWhereInput => ({ tags: { some: { tag: { OR: [
    { slug: slugify(text) },
    { label: { equals: text, mode: "insensitive" } },
  ] } } } });
  return { OR: [
    ...(terms.length > 1 ? [tagNamed(nameFilter.contains)] : []),
    { AND: terms.map((term): Prisma.CharacterWhereInput => ({ OR: [
      { name: { contains: term, mode: "insensitive" } },
      { description: { contains: term, mode: "insensitive" } },
      tagNamed(term),
      ...(CHARACTER_STYLES as readonly string[]).includes(term.toLowerCase())
        ? [{ style: term.toLowerCase() } as Prisma.CharacterWhereInput]
        : [],
    ] })) },
  ] };
}

async function listCharacters(request: Request) {
  const ctx = await getAuthCtx(request);
  requireAgeGate(ctx);
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const tags = url.searchParams.getAll("tags").flatMap((value) => value.split(",")).filter(Boolean);
  const limit = clampInt(url.searchParams.get("limit"), 1, 60, 28);
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  const sort = exploreSort(url.searchParams.get("sort"));
  const mutedTagSlugs = ctx.userId ? await mutedTagSlugsForUser(ctx.userId) : [];
  const gender = publicCharacterEnumFilter(url.searchParams.get("gender"), [
    "female",
    "male",
    "trans",
  ]);
  const style = publicCharacterEnumFilter(url.searchParams.get("style"), CHARACTER_STYLES);

  const where: Prisma.CharacterWhereInput = {
    AND: [
      publicCharacterAudienceWhere,
      {
        gender,
        style,
        age: {
          gte: intParam(url.searchParams.get("age_min")),
          lte: intParam(url.searchParams.get("age_max")),
        },
        tags:
          tags.length > 0
            ? {
                some: {
                  tag: {
                    slug: { in: tags.map(slugify) },
                  },
                },
              }
            : undefined,
        NOT:
          mutedTagSlugs.length > 0
            ? {
                tags: {
                  some: {
                    tag: {
                      slug: { in: mutedTagSlugs },
                    },
                  },
                },
              }
            : undefined,
      },
    ],
  };

  if (sort === "following") {
    if (!ctx.userId) {
      return ok({ items: [], nextCursor: null });
    }
    const followedCreatorIds = await communityFollowedCreatorIds(ctx.userId);
    if (followedCreatorIds.length === 0) {
      return ok({ items: [], nextCursor: null });
    }
    where.creatorId = { in: followedCreatorIds };
  }

  const searchWhere = characterSearchWhere(q);
  if (searchWhere) (where.AND as Prisma.CharacterWhereInput[]).push(searchWhere);

  const forYouProfile = sort === "for-you" && ctx.userId ? await loadForYouProfile(ctx.userId) : null;
  // INTENT: For You without a signal is the default Popular (the month window),
  // the same list a viewer gets by picking Popular with no period.
  const period: PopularPeriod | null =
    sort === "popular" ? popularPeriod(url.searchParams.get("period"))
    : sort === "for-you" && !forYouProfile ? DEFAULT_POPULAR_PERIOD
    : null;
  const characters = forYouProfile
    ? await forYouPage(where, forYouProfile, cursor, limit + 1, ctx.userId)
    : period && period !== "all"
      ? await orderedPage(where, await windowedPopularPageIds(where, period, cursor, limit + 1), ctx.userId)
      : await prisma.character.findMany({
          where,
          include: characterInclude(ctx.userId),
          orderBy: exploreOrderBy(sort),
          skip: cursor,
          take: limit + 1,
        });

  const page = characters
    .slice(0, limit)
    .filter(hasPublicListReleaseManifestAuthority);
  const placementId = exploreListPlacement(url.searchParams.get("surface"), q, sort);
  const issueExposure = discoveryExposureIssuer(
    metricExposureSubject(ctx.userId, ctx.anonymousId),
    env.BETTER_AUTH_SECRET,
  );
  return ok({
    items: page.map((character) => ({
      ...characterDTO(character, ctx.userId),
      exposureContext: issueExposure(character, placementId),
    })),
    nextCursor: characters.length > limit ? encodeCursor(cursor + limit) : null,
  });
}

// For You ranks in memory: the score mixes per-viewer tag/style weights that an
// ORDER BY cannot express. Candidates are the filtered public catalog (ids and
// ranking keys only); only the requested page is hydrated.
async function forYouPage(
  where: Prisma.CharacterWhereInput,
  profile: ForYouProfile,
  offset: number,
  take: number,
  userId: string | undefined,
) {
  const candidates = await prisma.character.findMany({
    where,
    select: {
      id: true,
      style: true,
      creatorId: true,
      createdAt: true,
      stats: { select: { chatsCount: true, likesCount: true } },
      tags: { select: { tag: { select: { slug: true } } } },
    },
  });
  const pageIds = rankForYou(candidates.map((candidate) => ({
    id: candidate.id,
    style: candidate.style,
    creatorId: candidate.creatorId,
    createdAt: candidate.createdAt,
    tagSlugs: candidate.tags.map(({ tag }) => tag.slug),
    chatsCount: candidate.stats?.chatsCount ?? 0,
    likesCount: candidate.stats?.likesCount ?? 0,
  })), profile).slice(offset, offset + take).map((candidate) => candidate.id);
  return orderedPage(where, pageIds, userId);
}

// Hydrates a page ranked in memory, keeping the rank order.
async function orderedPage(where: Prisma.CharacterWhereInput, pageIds: string[], userId: string | undefined) {
  const rows = await prisma.character.findMany({
    where: { AND: [where, { id: { in: pageIds } }] },
    include: characterInclude(userId),
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return pageIds.flatMap((id) => byId.get(id) ?? []);
}

type ExploreSort = "for-you" | "popular" | "newest" | "following";

// INVARIANT: placementId 进入签名上下文，客户端只能选这张表里的嵌入货架，不能自造。
const EXPLORE_LIST_SURFACE_PLACEMENTS = new Map<string, string>([
  ["chat-hub", EXPOSURE_PLACEMENTS.chatHub],
  ["guide-strip", EXPOSURE_PLACEMENTS.guideStrip],
  ["similar", EXPOSURE_PLACEMENTS.characterSimilar],
]);

function exploreListPlacement(surface: string | null, q: string, sort: ExploreSort): string {
  const embedded = surface ? EXPLORE_LIST_SURFACE_PLACEMENTS.get(surface) : undefined;
  if (embedded) return embedded;
  if (q.trim()) return EXPOSURE_PLACEMENTS.exploreSearch;
  return sort === "following" ? EXPOSURE_PLACEMENTS.exploreFollowing : EXPOSURE_PLACEMENTS.exploreFeed;
}

function exploreSort(value: string | null): ExploreSort {
  if (value === "popular" || value === "newest" || value === "following") return value;
  return "for-you";
}

// Newest / Following order; Popular (and For You's fallback) ranks by window
// unless period=all, which is the cumulative order.
function exploreOrderBy(sort: ExploreSort): Prisma.CharacterOrderByWithRelationInput[] {
  if (sort === "newest" || sort === "following") {
    return [{ createdAt: "desc" }, { id: "asc" }];
  }
  return cumulativePopularOrderBy;
}

function publicCharacterEnumFilter<T extends string>(value: string | null, allowed: readonly T[]) {
  if (!value || value === "any") return undefined;
  return allowed.includes(value as T) ? (value as T) : undefined;
}

async function getCharacter(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  requireAgeGate(ctx);
  const character = await prisma.character.findFirst({
    where: {
      id,
      deletedAt: null,
      OR: [
        directCharacterAudienceWhere,
        ctx.userId ? { creatorId: ctx.userId } : {},
      ].filter((item) => Object.keys(item).length > 0),
    },
    include: characterInclude(ctx.userId),
  });
  if (!character) throw Errors.notFound("Character not found");

  // SPEC: shareable = 匿名访客打开这个链接也能看到。非本人只能经由
  //   directCharacterAudienceWhere 读到它，必然可分享；本人可能读到的是尚未
  //   发布的角色，按同一判据再问一次，不在前端用 publicationState 近似。
  const shareable = character.creatorId !== ctx.userId ||
    (await prisma.character.count({
      where: { AND: [{ id: character.id }, directCharacterAudienceWhere] },
    })) > 0;

  await trackEvent("character_viewed", { characterId: character.id }, ctx);
  return ok({
    character: {
      ...(await characterDetailDTO(character, ctx.userId)),
      shareable,
      voiceSampleAvailable: (await characterVoiceSampleProfile(character.id)) !== null,
    },
  });
}

// SPEC: GET /characters/:id/voice-sample 直接返回可播放的音频字节；可见性与详情页同一判据，
//   看不到的角色与没有声音的角色一律 404。合成、缓存与计费取舍见 character-voice-sample.ts。
async function characterVoiceSampleAudio(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  requireAgeGate(ctx);
  await enforceRateLimit(request, "voiceSample", ctx.userId);
  const character = await prisma.character.findFirst({
    where: {
      id,
      deletedAt: null,
      OR: [
        directCharacterAudienceWhere,
        ctx.userId ? { creatorId: ctx.userId } : {},
      ].filter((item) => Object.keys(item).length > 0),
    },
    select: { id: true },
  });
  if (!character) throw Errors.notFound("Character not found");
  const sample = await characterVoiceSample(character.id);
  return new Response(Buffer.from(sample.body), {
    headers: {
      "content-type": sample.contentType,
      "content-length": String(sample.body.byteLength),
      // 私有角色的试听不能进共享缓存；短 max-age 让声音换版后很快听到新的。
      "cache-control": "private, max-age=300",
    },
  });
}

async function listCharacterLooks(request: Request, characterId: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  await assertIdentityTargetCharacter(characterId, user.id);
  const items = await prisma.characterLook.findMany({
    where: { characterId, ownerId: user.id, status: { not: "archived" } },
    orderBy: { updatedAt: "desc" },
  });
  const activeProfile = await prisma.characterVisualProfile.findFirst({
    where: { characterId, status: "active" }, orderBy: { version: "desc" }, select: { id: true },
  });
  return ok({ items: items.map(characterLookDTO), activeVisualProfileId: activeProfile?.id ?? null });
}

async function createCharacterLook(request: Request, characterId: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = characterLookSchema.parse(await jsonBody(request));
  await assertIdentityTargetCharacter(characterId, user.id);
  if (body.referenceAssetId) await assertIdentityImageMedia(body.referenceAssetId, user.id);

  const look = await prisma.$transaction(async (tx) => {
    await lockCharacterGenerationAuthority(tx, characterId);
    await lockCharacterMediaAssetAuthorities(
      tx,
      body.referenceAssetId ? [body.referenceAssetId] : [],
    );
    const character = await assertIdentityTargetCharacterInTx(tx, characterId, user.id);
    if (body.referenceAssetId) {
      const referenceAsset = await assertIdentityImageMediaForCharacterInTx(
        tx,
        body.referenceAssetId,
        user.id,
        character.id,
        { allowUnassigned: false },
      );
      assertHydratableLookReferenceAsset(referenceAsset);
    }
    const visualProfile = await requireActiveVisualProfileInTx(tx, character.id);
    return persistCharacterLook(tx, {
      characterId,
      visualProfileId: visualProfile.id,
      ownerId: user.id,
      label: body.label,
      appearanceDelta: toInputJson(body.appearanceDelta),
      referenceAssetId: body.referenceAssetId ?? null,
    });
  });
  return ok({ look: characterLookDTO(look) }, { status: 201 });
}

async function updateCharacterLook(request: Request, characterId: string, lookId: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = characterLookPatchSchema.parse(await jsonBody(request));
  await assertIdentityTargetCharacter(characterId, user.id);
  if (body.referenceAssetId) await assertIdentityImageMedia(body.referenceAssetId, user.id);
  const look = await prisma.$transaction(async (tx) => {
    await lockCharacterGenerationAuthority(tx, characterId);
    const character = await assertIdentityTargetCharacterInTx(
      tx,
      characterId,
      user.id,
    );
    const located = await tx.characterLook.findFirst({
      where: {
        id: lookId,
        characterId,
        ownerId: user.id,
        status: { not: "archived" },
      },
    });
    if (!located) throw Errors.notFound("Character Look not found");
    const nextReferenceAssetId = body.referenceAssetId === undefined
      ? located.referenceAssetId
      : body.referenceAssetId;
    await lockCharacterMediaAssetAuthorities(
      tx,
      nextReferenceAssetId ? [nextReferenceAssetId] : [],
    );
    const current = await tx.characterLook.findFirst({
      where: {
        id: located.id,
        characterId,
        ownerId: user.id,
        status: { not: "archived" },
        updatedAt: located.updatedAt,
      },
    });
    if (!current) {
      throw Errors.conflict("Character Look changed before the update was applied");
    }
    if (nextReferenceAssetId) {
      const referenceAsset = await assertIdentityImageMediaForCharacterInTx(
        tx,
        nextReferenceAssetId,
        user.id,
        character.id,
        { allowUnassigned: false },
      );
      assertHydratableLookReferenceAsset(referenceAsset);
    }
    const activeProfile = await requireActiveVisualProfileInTx(tx, character.id);
    const nextStatus = body.status ?? current.status;
    const nextLabel = body.label ?? current.label;
    const nextAppearanceDelta = body.appearanceDelta
      ? toInputJson(body.appearanceDelta)
      : toInputJson(current.appearanceDelta);
    const requiresRebase = current.visualProfileId !== activeProfile.id;
    if (nextStatus === "active" && requiresRebase) {
      // Metadata edits cannot consent to a different identity. The immutable
      // profile observed at confirmation must still be current under this lock.
      if (body.status !== "active" || body.expectedVisualProfileId !== activeProfile.id) {
        throw Errors.conflict("The character identity changed. Review it and confirm the Look again.");
      }
      return persistCharacterLook(tx, {
        characterId,
        visualProfileId: activeProfile.id,
        ownerId: user.id,
        label: nextLabel,
        appearanceDelta: nextAppearanceDelta,
        referenceAssetId: nextReferenceAssetId,
        rebasedFromLookId: current.id,
      });
    }
    return tx.characterLook.update({
      where: { id: current.id },
      data: {
        label: body.label,
        appearanceDelta: body.appearanceDelta
          ? toInputJson(body.appearanceDelta)
          : undefined,
        referenceAssetId: body.referenceAssetId,
        status: body.status,
        activeKey:
          nextStatus === "active"
            ? characterLookActiveKey(user.id, characterId, nextLabel)
            : null,
      },
    });
  });
  return ok({ look: characterLookDTO(look) });
}

async function archiveCharacterLook(request: Request, characterId: string, lookId: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  await assertIdentityTargetCharacter(characterId, user.id);
  const updated = await prisma.$transaction(async (tx) => {
    await lockCharacterGenerationAuthority(tx, characterId);
    await assertIdentityTargetCharacterInTx(tx, characterId, user.id);
    const current = await tx.characterLook.findFirst({
      where: {
        id: lookId,
        characterId,
        ownerId: user.id,
        status: { not: "archived" },
      },
      select: { id: true, referenceAssetId: true, updatedAt: true },
    });
    if (!current) return { count: 0 };
    await lockCharacterMediaAssetAuthorities(
      tx,
      current.referenceAssetId ? [current.referenceAssetId] : [],
    );
    return tx.characterLook.updateMany({
      where: {
        id: current.id,
        characterId,
        ownerId: user.id,
        status: { not: "archived" },
        updatedAt: current.updatedAt,
      },
      data: { status: "archived", activeKey: null },
    });
  });
  if (updated.count === 0) throw Errors.notFound("Character Look not found");
  return empty();
}

async function likeCharacter(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  const [character, countsAsEngagement] = await Promise.all([
    prisma.character.findFirst({
      where: {
        AND: [
          directCharacterAudienceWhere,
          { id },
        ],
      },
      select: { id: true },
    }),
    isCustomerEngagementActor(user.id),
  ]);
  if (!character) throw Errors.notFound("Character not found");
  await prisma.$transaction(async (tx) => {
    const created = await tx.characterLike.createMany({
      data: [{ userId: user.id, characterId: id }],
      skipDuplicates: true,
    });
    if (created.count > 0 && countsAsEngagement) {
      await tx.characterStats.upsert({
        where: { characterId: id },
        update: { likesCount: { increment: 1 } },
        create: { characterId: id, likesCount: 1 },
      });
    }
  });
  return ok({ liked: true, ...(await likeTotals(id)) });
}

// INTENT: 点赞后详情页要显示新计数；返回服务端真实值，不让客户端自行 ±1
//   （fixture/内部账号的点赞不计入公开计数）。
async function likeTotals(characterId: string) {
  const stats = await prisma.characterStats.findUnique({
    where: { characterId },
    select: { likesCount: true },
  });
  const likesCount = stats?.likesCount ?? 0;
  return { likesCount, likes: formatCount(likesCount) };
}

// INVARIANT: 与 likeCharacter 同一道门——能点的赞必须能取消。
async function unlikeCharacter(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  const countsAsEngagement = await isCustomerEngagementActor(user.id);
  const deleted = await prisma.characterLike.deleteMany({
    where: { userId: user.id, characterId: id },
  });
  if (deleted.count > 0 && countsAsEngagement) {
    await prisma.characterStats.updateMany({
      where: { characterId: id, likesCount: { gt: 0 } },
      data: { likesCount: { decrement: 1 } },
    });
  }
  return ok({ liked: false, ...(await likeTotals(id)) });
}

async function listTags(request: Request) {
  const ctx = await getAuthCtx(request);
  const mutedTagSlugs = new Set(ctx.userId ? await mutedTagSlugsForUser(ctx.userId) : []);
  const tags = await prisma.tag.findMany({
    include: {
      _count: {
        select: {
          characters: {
            where: {
              character: publicCharacterAudienceWhere,
            },
          },
        },
      },
    },
    orderBy: [{ category: "asc" }, { label: "asc" }],
  });
  return ok({
    items: tags.map(({ _count, ...tag }) => ({
      ...tag,
      isMutedByUser: mutedTagSlugs.has(tag.slug),
      publicCharacterCount: _count.characters,
    })),
  });
}

async function suggest(request: Request) {
  const ctx = await getAuthCtx(request);
  requireAgeGate(ctx);
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const normalized = q.trim();
  if (!normalized) return ok({ characters: [], tags: [], routes: [] });
  const mutedTagSlugs = ctx.userId ? await mutedTagSlugsForUser(ctx.userId) : [];

  const [characters, tags] = await Promise.all([
    prisma.character.findMany({
      where: {
        AND: [
          publicCharacterAudienceWhere,
          {
            ...characterSearchWhere(normalized),
            NOT:
              mutedTagSlugs.length > 0
                ? {
                    tags: {
                      some: {
                        tag: {
                          slug: { in: mutedTagSlugs },
                        },
                      },
                    },
                  }
                : undefined,
          },
        ],
      },
      include: characterInclude(ctx.userId),
      orderBy: exploreOrderBy("popular"),
      take: 8,
    }),
    prisma.tag.findMany({
      where: {
        isMutedByDefault: false,
        label: { contains: normalized, mode: "insensitive" },
        slug: mutedTagSlugs.length > 0 ? { notIn: mutedTagSlugs } : undefined,
        // Explore drops a tag chip with no public character, so suggesting one
        // would open an unfiltered list.
        characters: { some: { character: publicCharacterAudienceWhere } },
      },
      orderBy: [{ category: "asc" }, { label: "asc" }],
      take: 8,
    }),
  ]);

  const issueExposure = discoveryExposureIssuer(
    metricExposureSubject(ctx.userId, ctx.anonymousId),
    env.BETTER_AUTH_SECRET,
  );
  return ok({
    characters: characters.map((character) => ({
      ...characterDTO(character, ctx.userId),
      exposureContext: issueExposure(character, EXPOSURE_PLACEMENTS.searchSuggest),
    })),
    routes: suggestRoutes(normalized, 6),
    tags,
  });
}

async function createDraft(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = draftCreateSchema.parse(await jsonBody(request));
  const draft = await prisma.characterDraft.create({
    data: {
      ownerId: user.id,
      gender: body.gender,
      style: body.style,
      name: body.name,
      appearance: {},
      hair: {},
      body: {},
      advancedDetails: body.age === undefined ? {} : { age: body.age },
      tags: [],
    },
  });
  await trackEvent("character_create_started", { draftId: draft.id }, ctx);
  return ok({ draft });
}

// Suggests wizard fields from one sentence; writes nothing (see character-quick-start.ts).
async function quickStartDraft(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  await enforceRateLimit(request, "characterQuickStart", user.id);
  const { brief } = characterQuickStartRequestSchema.parse(await jsonBody(request));
  const draft = await generateCharacterQuickStart(brief, {
    available: env.CHAT_PROVIDER !== "mock",
    stream: (input) => providers.chat.stream(input),
    moderate: (content, layer) => moderateText("character_quick_start", user.id, content, layer),
  });
  return ok({ draft });
}

async function updateDraft(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = draftPatchSchema.parse(await jsonBody(request));
  const currentDraft = await assertDraftOwner(id, user.id);
  const currentDetails = readCurrentCharacterDraftDetails(currentDraft.advancedDetails);
  // The name is not a visual trait and stays out of the preview prompt, so
  // renaming keeps the confirmed face.
  const identityChanged =
    (body.gender !== undefined && body.gender !== currentDraft.gender) ||
    (body.style !== undefined && body.style !== currentDraft.style) ||
    (body.age !== undefined && body.age !== currentDetails.age) ||
    jsonFieldChanged(body.appearance, currentDraft.appearance) ||
    jsonFieldChanged(body.hair, currentDraft.hair) ||
    jsonFieldChanged(body.body, currentDraft.body) ||
    // The preview prompt includes the visual persona fields from advancedDetails.
    // Keep the confirmed image only when those fields are unchanged; otherwise a
    // later submit could pair an old face with newly edited appearance text.
    visualAdvancedDetailsChanged(body.advancedDetails, currentDraft.advancedDetails);
  const nextAdvancedDetails =
    body.advancedDetails !== undefined || body.age !== undefined
      ? mergeCurrentCharacterDraftDetails({
          current: currentDraft.advancedDetails,
          patch: body.advancedDetails,
          age: body.age,
        })
      : undefined;

  const draft = await updateDraftWithRevision(currentDraft, body.expectedUpdatedAt, {
    step: body.step,
    gender: body.gender,
    style: body.style,
    name: body.name,
    appearance: body.appearance ? toInputJson(body.appearance) : undefined,
    hair: body.hair ? toInputJson(body.hair) : undefined,
    body: body.body ? toInputJson(body.body) : undefined,
    advancedDetails: nextAdvancedDetails
      ? toInputJson(nextAdvancedDetails)
      : undefined,
    tags: body.tags ? toInputJson(body.tags.map(slugify)) : undefined,
    previewJobId: identityChanged ? null : undefined,
  });

  return ok({ draft });
}

function jsonFieldChanged(next: Record<string, unknown> | undefined, current: unknown) {
  // PostgreSQL JSONB reorders object keys; saving unchanged traits must retain the confirmed identity.
  return next !== undefined && !canonicalJsonEqual(next, current ?? {});
}

function visualAdvancedDetailsChanged(
  next: Record<string, unknown> | undefined,
  current: unknown,
) {
  // INVARIANT: description is the only advancedDetails field in the preview
  // prompt (character-draft-write.ts characterPreviewPrompt); age is compared
  // separately. Everything else — opening line, Soul text, voice — is not.
  if (!next || !("description" in next)) return false;
  const nextDescription = typeof next.description === "string" ? next.description.trim() : "";
  return nextDescription !== (readCurrentCharacterDraftDetails(current).description?.trim() ?? "");
}

async function currentDraft(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  // Edit drafts belong to their Character's Edit entry, never to Create resume.
  const latest = await prisma.characterDraft.findFirst({
    where: { ownerId: user.id, editsCharacterId: null },
    orderBy: { updatedAt: "desc" },
  });
  const latestDetails = latest
    ? readCurrentCharacterDraftDetails(latest.advancedDetails)
    : null;
  const historicalSubmission = latest && !latestDetails?.submittedCharacterId
    ? await prisma.characterContentVersion.findFirst({
        where: { sourceType: "user", sourceId: latest.id },
        select: { characterId: true },
      })
    : null;
  const draft = latest && !latestDetails?.submittedCharacterId && !historicalSubmission
    ? latest
    : null;
  if (!draft) return ok({ draft: null, previewJob: null, asset: null });
  return ok(await draftResumePayload(draft, user.id));
}

// Studio links name one owned, unsubmitted Create draft; never substitute latest.
async function exactDraft(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const draft = await prisma.characterDraft.findFirst({ where: { id, ownerId: user.id, editsCharacterId: null } });
  if (!draft || readCurrentCharacterDraftDetails(draft.advancedDetails).submittedCharacterId ||
    await prisma.characterContentVersion.findFirst({ where: { sourceType: "user", sourceId: id }, select: { characterId: true } })) {
    throw Errors.notFound("This draft is no longer available.");
  }
  const response = ok(await draftResumePayload(draft, user.id));
  response.headers.set("cache-control", "private, no-store");
  return response;
}

// The durable half of wizard resume: the draft, its matching preview job and asset.
async function draftResumePayload(draft: CharacterDraft, userId: string) {
  const storedPreviewJob = draft.previewJobId
    ? await prisma.characterPreviewJob.findFirst({
        where: { id: draft.previewJobId, draftId: draft.id },
      })
    : await prisma.characterPreviewJob.findFirst({
        where: { draftId: draft.id },
        orderBy: { createdAt: "desc" },
      });
  const previewJob = storedPreviewJob && await characterPreviewMatchesDraft(draft, storedPreviewJob.id)
    ? await previewWithExecutionStatus(storedPreviewJob, userId)
    : null;
  // A confirmed preview that no longer matches (its prompt predates the current
  // format, or a visual trait changed) must not read back as "confirmed" with no
  // image; drop the confirmation so the wizard asks for a fresh choice.
  if (draft.previewJobId && !previewJob) {
    const updatedAt = new Date(Math.max(Date.now(), draft.updatedAt.getTime() + 1));
    const cleared = await prisma.characterDraft.updateMany({ where: { id: draft.id, previewJobId: draft.previewJobId, updatedAt: draft.updatedAt }, data: { previewJobId: null, updatedAt } });
    if (!cleared.count) throw Errors.versionConflict("This draft changed during recovery. Load the latest saved draft to continue.");
    draft = { ...draft, previewJobId: null, updatedAt };
  }
  const asset = previewJob?.resultAssetId
    ? await prisma.mediaAsset.findUnique({ where: { id: previewJob.resultAssetId } })
    : null;
  return {
    draft: {
      ...draft,
      advancedDetails: readCurrentCharacterDraftDetails(draft.advancedDetails),
    },
    previewJob,
    asset: asset ? mediaDTO(asset) : null,
    previewCandidates: await draftPreviewCandidates(draft),
  };
}

// SPEC: 另一台设备没有本地批次信封，只能靠服务端找回候选图。返回草稿下所有已完成、
//   且仍与当前外貌输入一致的候选（新的在前），而不是只取最新一条 —— 最新那张失败
//   或仍在跑时，之前成功的候选不能跟着丢。
async function draftPreviewCandidates(draft: CharacterDraft) {
  const jobs = await prisma.characterPreviewJob.findMany({
    where: { draftId: draft.id, status: "completed", resultAssetId: { not: null } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, resultAssetId: true },
  });
  const matching = [];
  for (const job of jobs) {
    if (await characterPreviewMatchesDraft(draft, job.id)) matching.push(job);
  }
  const assets = new Map((await prisma.mediaAsset.findMany({
    where: { id: { in: matching.map((job) => job.resultAssetId!) } },
  })).map((asset) => [asset.id, mediaDTO(asset)]));
  return matching.flatMap((job) => {
    const asset = assets.get(job.resultAssetId!);
    return asset
      ? [{ previewJobId: job.id, assetId: asset.id, url: asset.url, isSynthetic: asset.isSynthetic }]
      : [];
  });
}

// POST characters/:id/edit-draft — CR-06: open (or derive) the owner's edit
// draft; the Create wizard edits it and its submit appends new versions.
async function openEditDraft(request: Request, characterId: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const { draft, character, published } = await openCharacterEditDraft({ userId: user.id, characterId });
  const image = character.imageAssetId
    ? await prisma.mediaAsset.findUnique({ where: { id: character.imageAssetId } })
    : null;
  return ok({
    ...(await draftResumePayload(draft, user.id)),
    character: {
      id: character.id,
      name: character.name,
      visibility: character.visibility,
      imageUrl: image ? mediaDTO(image).url : null,
      // Published: the edit becomes a revision for the Release pipeline; look and voice stay fixed.
      published,
      // The wizard compares against these to know whether the current identity still fits.
      visual: {
        gender: character.gender,
        style: character.style,
        age: character.age,
        ...wizardVisualProjection(character.appearance),
      },
    },
  });
}

async function previewDraft(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const idempotencyKey = requireGenerationWriteIdempotencyKey(request);
  const accepted = await previewCharacterDraft({ userId: user.id, draftId: id, idempotencyKey });
  return ok({ previewJob: await previewWithExecutionStatus(accepted.previewJob, user.id) });
}

async function previewWithExecutionStatus(job: CharacterPreviewJob, userId: string) {
  if (!["queued", "running"].includes(job.status)) return job;
  const request = await prisma.generationJob.findFirst({
    where: { userId, sourceType: "character_preview", sourceId: job.id },
    select: { id: true, status: true },
    orderBy: { createdAt: "desc" },
  });
  if (!request) return job;
  const attempts = await latestGenerationAttemptStatuses([request.id]);
  const status = effectiveGenerationJobStatus(request.status, attempts.get(request.id) ?? null);
  // Reuse the Generation execution read model. Preview still owns completion
  // and failure; a stale running Attempt cannot revive a terminal preview.
  return {
    ...job,
    status: status === "running" ? status : job.status,
    errorCode: generationExecutionErrorCode(request.status, attempts.get(request.id) ?? null, job.errorCode),
  };
}

// GET character-drafts/:id/preview — poll one async preview by durable identity.
// Omitting previewJobId preserves the operator-facing "latest preview" read.
async function previewStatus(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  const draft = await assertDraftOwner(id, user.id);
  const requestedPreviewJobId = new URL(request.url).searchParams
    .get("previewJobId")
    ?.trim();
  const job = await prisma.characterPreviewJob.findFirst({
    where: {
      draftId: draft.id,
      ...(requestedPreviewJobId ? { id: requestedPreviewJobId } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
  if (!job) return ok({ previewJob: null, asset: null });
  if (job.status === "completed" && job.resultAssetId) {
    const asset = await prisma.mediaAsset.findUnique({ where: { id: job.resultAssetId } });
    return ok({ previewJob: job, asset: asset ? mediaDTO(asset) : null });
  }
  return ok({ previewJob: await previewWithExecutionStatus(job, user.id), asset: null });
}

async function selectPreviewAnchor(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = draftPreviewSelectSchema.parse(await jsonBody(request));
  const selected = await prisma.$transaction(async (tx) => {
    // Serialize confirmation with draft edits; the validated traits and the
    // saved anchor must belong to the same current draft.
    await tx.$queryRaw`SELECT id FROM character_drafts WHERE id = ${id} AND "ownerId" = ${user.id} FOR UPDATE`;
    const current = await tx.characterDraft.findFirst({ where: { id, ownerId: user.id } });
    if (!current) throw Errors.notFound("Character draft not found");
    if (body.expectedUpdatedAt !== undefined) assertDraftRevision(current, body.expectedUpdatedAt);
    const job = await tx.characterPreviewJob.findFirst({
      where: { id: body.previewJobId, draftId: id, status: "completed", resultAssetId: { not: null } },
    });
    if (!job?.resultAssetId) throw Errors.badRequest("Preview anchor must be a completed preview image");
    const asset = await tx.mediaAsset.findFirst({
      where: { id: job.resultAssetId, ownerId: user.id, deletedAt: null, type: "image" },
    });
    if (!asset) throw Errors.notFound("Preview anchor asset not found");
    assertNonSyntheticMediaAsset(asset, "Demo preview images cannot be used as a character identity");
    if (!await characterPreviewMatchesDraft(current, job.id, tx)) {
      throw Errors.badRequest("This preview no longer matches the draft. Generate new candidates before confirming an identity.");
    }
    const draft = await tx.characterDraft.update({ where: { id }, data: { previewJobId: job.id, updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)) } });
    return { draft, previewJob: job, asset: mediaDTO(asset) };
  });
  return ok(selected);
}

async function submitDraft(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = draftSubmitSchema.parse(await jsonBody(request));
  const { character, edited, pendingPublication, visibilityWarning } = await submitCharacterDraft({
    userId: user.id,
    draftId: id,
    visibility: body.visibility,
    expectedUpdatedAt: body.expectedUpdatedAt,
  });
  // Input moderation already ran synchronously inside the submit action; no async pass.
  // A committed Character remains a successful save when optional telemetry is unavailable.
  await trackEventBestEffort(edited ? "character_edited" : "character_created", { characterId: character.id }, ctx);
  return ok({ character, pendingPublication, visibilityWarning });
}

async function updateDraftTags(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = z.object({ tags: z.array(z.string()).max(MAX_CHARACTER_TAGS), expectedUpdatedAt: z.string().datetime().optional() }).parse(await jsonBody(request));
  const current = await assertDraftOwner(id, user.id);
  const draft = await updateDraftWithRevision(current, body.expectedUpdatedAt, { tags: toInputJson(body.tags.map(slugify)) });
  return ok({ draft });
}

const galleryDeliverableFilters: Prisma.MediaAssetWhereInput[] = [
  // Preset descriptors are private identity evidence, not playable clips.
  { OR: [
    { contentType: null },
    { contentType: { not: "application/vnd.idream.pocket-tts-preset+json" } },
  ] },
  // The reserved import is not deliverable until its verified bytes commit.
  { OR: [
    { metadata: { path: ["source"], equals: Prisma.AnyNull } },
    { NOT: { metadata: { path: ["source"], equals: "external_url_import" } } },
    { metadata: { path: ["importState"], equals: "completed" } },
  ] },
  // 仅在序列交付了成片后收起中间场景与旁白。失败或停止时，已交付片段留在图库。
  { NOT: { sourceJob: { videoScene: { sequence: { mediaAssetId: { not: null } } } } } },
  { NOT: { videoNarrationScenes: { some: { sequence: { mediaAssetId: { not: null } } } } } },
];

async function generationConfig(request: Request) {
  const ctx = await getAuthCtx(request);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const entitlements = ctx.userId ? await entitlementMap(ctx.userId) : {};
  const balance = ctx.userId ? await dreamcoinBalance(ctx.userId) : 0;
  const [profiles, recipes, presets, videoEnabled, savedVideo] = await Promise.all([
    prisma.generationModelProfile.findMany({
      where: { status: "active", enabled: true },
      orderBy: [{ mode: "asc" }, { costMultiplier: "asc" }, { label: "asc" }],
    }),
    prisma.generationRecipe.findMany({
      where: { status: "active" },
      orderBy: [{ mode: "asc" }, { useCase: "asc" }, { version: "desc" }],
    }),
    prisma.generationPreset.findMany({
      where: {
        scope: { in: ["built_in", "community"] },
        status: "active",
        visibility: "public",
      },
      orderBy: [{ scope: "asc" }, { type: "asc" }, { label: "asc" }],
    }),
    featureFlagEnabled("video_gen"),
    ctx.userId ? prisma.mediaAsset.findFirst({
      where: { ownerId: ctx.userId, type: "video", deletedAt: null, AND: galleryDeliverableFilters },
      select: { id: true },
    }) : null,
  ]);
  const imageBaseCost = await generationCost("image", 1);
  const videoBaseCost = videoEnabled ? await generationCost("video", 1) : null;

  // INVARIANT: an explicit-only route (such as the cheaper fast preview) is
  // listed for selection but never supplies the form's default limits.
  const publicImageProfiles = (await filterPublicTextToImageGenerationProfiles(
    profiles.filter((profile) => profile.mode === "image"),
  )).sort(
    (left, right) =>
      Number(generationProfileIsExplicitSelectionOnly(left)) -
      Number(generationProfileIsExplicitSelectionOnly(right)),
  );
  const publicImageEditProfiles =
    await projectPublicImageEditGenerationProfiles(
      profiles.filter((profile) => profile.mode === "image"),
    );
  const executableVideoProfiles = profiles
    .filter(
      (profile) =>
        isProductionVideoProfile(profile) &&
        isExecutableGenerationProfile(profile),
    )
    // INVARIANT: explicit-only profiles are discoverable but never become the
    // implicit UI default, even if an operator changes labels or pricing.
    .sort(
      (left, right) =>
        Number(
          productionVideoRecipeForProfile(left)?.explicitSelectionOnly ?? true,
        ) -
        Number(
          productionVideoRecipeForProfile(right)?.explicitSelectionOnly ?? true,
        ),
    );
  const visibleImageProfiles = publicImageProfiles.filter((profile) =>
    profile.requiredEntitlement
      ? Boolean(entitlements[profile.requiredEntitlement])
      : true,
  );
  const visibleImageEditProfiles = publicImageEditProfiles.filter(
    ({ profile }) =>
      profile.requiredEntitlement
        ? Boolean(entitlements[profile.requiredEntitlement])
        : true,
  );
  const videoProfiles = executableVideoProfiles.filter((profile) =>
    profile.requiredEntitlement
      ? Boolean(entitlements[profile.requiredEntitlement])
      : true,
  );
  const imageRecipes = recipes.filter((recipe) => recipe.mode === "image");
  const videoRecipes = recipes.filter((recipe) => recipe.mode === "video");
  const defaultImageProfile = visibleImageProfiles[0];
  const imageAvailability = !defaultImageProfile
    ? {
        state: "unavailable" as const,
        reason:
          publicImageProfiles.length > 0
            ? ("entitlement_required" as const)
            : ("no_active_model" as const),
      }
    : !hasCompleteGenerationRecipeSet(imageRecipes)
      ? {
          state: "unavailable" as const,
          reason: "no_active_recipe" as const,
        }
      : { state: "available" as const };
  const videoAvailability = !videoEnabled
    ? {
        state: "unavailable" as const,
        reason: "feature_disabled" as const,
      }
    : videoProfiles.length === 0
      ? {
        state: "unavailable" as const,
        reason:
            executableVideoProfiles.length > 0
              ? ("entitlement_required" as const)
              : ("no_active_model" as const),
        }
      : !hasCharacterGenerationRecipe(videoRecipes)
        ? {
            state: "unavailable" as const,
            reason: "no_active_recipe" as const,
          }
        : { state: "available" as const };
  const availableImageProfile =
    imageAvailability.state === "available" ? defaultImageProfile : undefined;

  return ok({
    viewer: {
      authenticated: Boolean(ctx.userId),
      scope: ctx.userId
        ? `user:${ctx.userId}`
        : ctx.anonymousId
          ? `anonymous:${ctx.anonymousId}`
          : null,
    },
    entitlements: publicFeatureProjection(entitlements, {
      videoGeneration: videoAvailability.state === "available",
    }),
    dreamcoins: { balance },
    pricing: {
      image: {
        baseCost: imageBaseCost,
        maxCount: availableImageProfile?.maxCount ?? null,
      },
      video: {
        baseCost: videoBaseCost,
      },
    },
    image: {
      availability: imageAvailability,
      enhance: { available: await mediaEnhancementAvailable(entitlements), scale: 2 },
      orientations: availableImageProfile
        ? supportedProfileOrientations(availableImageProfile.allowedOrientations)
        : [],
      models:
        imageAvailability.state === "available"
          ? visibleImageProfiles.map(profileConfigDTO)
          : [],
      editModels: visibleImageEditProfiles.map(
        ({ profile, referenceMode }) => ({
          ...profileConfigDTO(profile),
          referenceMode,
        }),
      ),
      recipes: imageRecipes.map(recipeConfigDTO),
    },
    video: {
      enabled: videoEnabled,
      hasSavedMedia: savedVideo !== null,
      availability: videoAvailability,
      requiredEntitlement: "video_generation",
      models:
        videoAvailability.state === "available"
          ? videoProfiles.map(profileConfigDTO)
          : [],
      recipes: videoRecipes.map(recipeConfigDTO),
    },
    presets: presets.map((preset) => ({
      id: preset.id,
      type: preset.type,
      scope: preset.scope,
      category: preset.category,
      label: preset.label,
      controls: preset.controls,
      visibility: preset.visibility,
    })),
  });
}

async function generationContextRead(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  requireExpectedViewer(request, user.id);
  const source = generationContextSelectorSchema.parse(Object.fromEntries(new URL(request.url).searchParams));
  const context = await loadGenerationContext(user.id, source);
  const token = signGenerationContext({ version: 2, userId: user.id, source, digest: context.digest,
    ...(source.kind === "comic" && context.sourceMedia ? { comicGrant: { mediaAssetId: context.sourceMedia.id, allowRemix: true as const } } : {}) });
  return ok({ context: { token, source: context.source, identityMode: context.identityMode,
    characterId: context.characterId, characterName: context.characterName, prompt: context.prompt,
    scene: context.scene, sourceMedia: context.sourceMedia, pins: context.pins,
    returnHref: context.returnHref, sourceLabel: context.sourceLabel } }, { headers: { "cache-control": "private, no-store, max-age=0" } });
}

async function generationQuote(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  requireExpectedViewer(request, user.id);
  const body = generationJobSchema.parse(await jsonBody(request));
  return generationQuoteForUser(user.id, body, "public_generator");
}

async function videoSequences(request: Request, action?: string, child?: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  requireExpectedViewer(request, user.id);
  if (request.method === "GET" && action === "capabilities" && !child) return ok({ capabilities: await videoSequenceCapabilities(user.id) });
  if (request.method === "POST" && action === "quote" && !child) return ok({ quote: await quoteVideoSequence(user.id, videoSequenceRequestSchema.parse(await jsonBody(request))) });
  if (request.method === "POST" && !action) return ok({ sequence: await createVideoSequence(user.id, videoSequenceRequestSchema.parse(await jsonBody(request)), requireGenerationWriteIdempotencyKey(request)) }, { status: 202 });
  if (request.method === "GET" && action === "request" && !child) {
    const key = z.string().min(8).max(160).parse(new URL(request.url).searchParams.get("key"));
    return ok({ sequence: await readVideoSequenceByRequest(user.id, key) });
  }
  if (request.method === "POST" && action === "request" && child === "abandon") return ok(await abandonVideoSequenceIntent(user.id, videoSequenceRequestSchema.parse(await jsonBody(request)), requireGenerationWriteIdempotencyKey(request)));
  if (request.method === "GET" && !action) return ok({ sequences: await listVideoSequences(user.id) });
  if (request.method === "GET" && action && !child) return ok({ sequence: await readVideoSequence(user.id, action) });
  if (request.method === "POST" && action && child === "stop") return ok({ sequence: await stopVideoSequence(user.id, action) });
  if (request.method === "POST" && action && child === "retry-composition") return ok({ sequence: await retryVideoComposition(user.id, action) });
  throw Errors.notFound("Video sequence route not found");
}

async function generationQuoteForUser(
  userId: string,
  body: GenerationCreateBody,
  profileSelectionAuthority: GenerationProfileSelectionAuthority,
  options: {
    source?: GenerationSource;
  } = {},
) {
  const quoted = await quoteGeneration({
    userId,
    body,
    profileSelectionAuthority,
    source: options.source,
  });
  return ok({ quote: quoted.quote });
}

async function createGenerationJob(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  requireExpectedViewer(request, user.id);
  const body = generationJobSchema.parse(await jsonBody(request));
  const idempotencyKey = requireGenerationWriteIdempotencyKey(request);
  const requestFingerprint = generationWriteRequestFingerprint(
    "generation.create",
    body,
  );
  const existing = await findExistingGenerationJob(user.id, {
    idempotencyKey,
    requestFingerprint,
  });
  if (existing) await wakeQueuedGenerationDispatch(existing);
  const job = existing ?? await (async () => {
    const contextToken = generationContextToken(body);
    const source = contextToken
      ? generationContextSource(await resolveGenerationContext(user.id, contextToken), contextToken, idempotencyKey)
      : await resolveFeedRemixGenerationSource(
      user.id,
      body,
      idempotencyKey,
    );
    return createGenerationJobForUser(user.id, body, {
      idempotencyKey,
      requestFingerprint,
      source,
      profileSelectionAuthority: "public_generator",
    });
  })();
  const queued = await prisma.generationJob.findUniqueOrThrow({
    where: { id: job.id },
    include: generationJobInclude(),
  });
  return ok(await generationJobResponse(queued), { status: 202 });
}

// The expected viewer binds private reads and retained forms to their account. It is
// never authentication: the current session remains the only user authority.
function requireExpectedViewer(request: Request, userId: string) {
  const expected = request.headers.get("x-idream-viewer-scope");
  if (expected !== null && expected !== `user:${userId}`) {
    throw Errors.conflict("Your account changed. Reload this page, or sign in to the original account to check its request.");
  }
}

function requireGenerationWriteIdempotencyKey(request: Request) {
  const value = request.headers.get("idempotency-key")?.trim();
  if (!value) {
    throw Errors.badRequest(
      "Idempotency-Key header is required for generation writes",
    );
  }
  if (value.length < 8 || value.length > 160) {
    throw Errors.badRequest(
      "Idempotency-Key must be between 8 and 160 characters",
    );
  }
  return value;
}

async function resolveFeedRemixGenerationSource(
  userId: string,
  body: GenerationCreateBody,
  idempotencyKey: string,
): Promise<GenerationSource | undefined> {
  const itemId = body.remixFeedItemId?.trim();
  if (!itemId) return undefined;
  if (body.freeplay || !body.characterId) {
    throw Errors.badRequest("Choose a feed character before remixing");
  }
  const character = await feedPublicCharacterByItemId(itemId);
  if (!character) throw Errors.notFound("Feed item not found");
  if (character.id !== body.characterId) {
    throw Errors.badRequest("Remix feed item does not match the selected character");
  }
  return {
    sourceType: "feed_remix",
    sourceId: `feed:${itemId}:user:${userId}:remix:${idempotencyKey}`,
    sourceMeta: toInputJson({
      feedItemId: itemId,
      sourceCharacterId: character.id,
      sourceCreatorId: character.creatorId,
      sourceCharacterName: character.name,
    }),
  };
}

export async function chatImageGenerationRequest(
  payload: ChatImageRequestedPayload, turnAttempt?: number, confirmedEdit?: ConfirmedImageEdit, quoteOperation?: "recolor",
): Promise<{ body: GenerationCreateBody; options: GenerationJobOptions }> {
  if (payload.subject !== "companion" && payload.subject !== "scene") {
    throw Errors.badRequest("Choose whether the requested image includes the companion before generating");
  }
  if (turnAttempt !== undefined && !payload.exchangeId) {
    throw Errors.badRequest("A Chat image attachment requires its Turn identity");
  }
  const user = await prisma.user.findUnique({ where: { id: payload.userId } });
  if (!user || user.status !== "active" || user.deletedAt) {
    throw Errors.forbidden("User cannot generate images");
  }
  const releasePin = await chatReleaseGenerationPin(payload);
  const recolor = confirmedEdit?.operation.kind === "recolor" || quoteOperation === "recolor";
  const sceneOnly = payload.subject === "scene" || recolor;
  const prompt = compileChatImagePrompt(
    payload.promptHint ?? "candid in-character photo",
    sceneOnly ? "unspecified" : payload.intent.requestedNudity,
    { userInstruction: sceneOnly ? undefined : payload.conversationContext ?? undefined },
  );
  const sourceImageAssetId = payload.controls.sourceImageAssetId;
  const editScope = payload.controls.editScope ? imageEditScopeSchema.parse(payload.controls.editScope) : undefined;
  if (editScope && !sourceImageAssetId) throw Errors.badRequest("Image edit scope requires a delivered source image");
  // Editing has no crop/resize control. Main derives the output geometry from
  // the same verified source bytes that admission freezes for Gen.
  const orientation = sourceImageAssetId ? "original" : normalizeImageOrientation(payload.controls.orientation, "4:5");
  return {
    body: {
      mode: "image",
      characterId: sceneOnly ? undefined : payload.characterId,
      freeplay: sceneOnly,
      // Companion requests retain the sealed identity. A scene-only request
      // uses the existing Freeplay route; Chat ownership is separate provenance.
      consistencyMode: "strict",
      prompt,
      visualProfileId: sceneOnly ? undefined : releasePin?.visualProfileId ?? payload.visualProfileId,
      // Explicit whitelist — never blind-spread payload.controls, it's an untrusted
      // passthrough bag from chat and could otherwise leak arbitrary keys into the job.
      controls: {
        orientation,
        ...(sourceImageAssetId ? { sourceImageAssetId } : {}),
      },
      presetIds: [],
      orientation,
      outputCount: payload.controls.outputCount,
      // A source-only edit is pinned to the dedicated img2img profile. Character
      // edits leave profile selection open so the complete identity + source
      // reference shape can select a compatible multi-reference workflow.
      // Explicit profile requests are fail-closed; source intent is never
      // silently discarded in favor of plain text-to-image generation.
      model:
        recolor ? "chat-image-recolor" : sourceImageAssetId && sceneOnly
          ? "chat-image-edit"
          : undefined,
    },
    options: {
      idempotencyKey: idempotencyKeys.chatImage(payload.attachmentId),
      ...(confirmedEdit ? { confirmedEdit, requireQuoteAuthority: true } : editScope?.mode === "local" ? { localizedEdit: editScope } : {}),
      chatAttachment: turnAttempt !== undefined && payload.exchangeId
        ? { sessionId: payload.sessionId, turnId: payload.exchangeId, attempt: turnAttempt, ...(confirmedEdit ? { confirmedEdit: true as const } : {}) }
        : undefined,
      source: {
        sourceType: "chat_image",
        sourceId: payload.attachmentId,
        sourceMeta: toInputJson({
          sessionId: payload.sessionId,
          exchangeId: payload.exchangeId ?? null,
          messageId: payload.messageId,
          characterReleaseId: payload.characterReleaseId ?? null,
          chatCharacterId: payload.characterId,
          imageSubject: payload.subject,
          ...(recolor ? { identityMode: "source_only" } : {}),
          promptHint: payload.promptHint,
          conversationContext: payload.conversationContext,
        }),
      },
      // A legacy editorial Release has no native Visual Profile and uses its
      // exact qualified portrait projection. Modern Releases never fall back:
      // their sealed identity and Reference Set are the generation authority.
      fallbackToActiveOnStaleVisualProfile:
        !sceneOnly && releasePin?.legacy === true && releasePin.visualProfileId === null,
      expectedVisualProfileVersion:
        sceneOnly ? undefined : releasePin?.visualProfileVersion ?? payload.visualProfileVersion,
      expectedReferenceSetRevisionId:
        sceneOnly ? undefined : releasePin?.referenceSetRevisionId ?? undefined,
      requireCharacterVisualIdentity: !sceneOnly,
    },
  };
}

export async function createChatImageGenerationJob(payload: ChatImageRequestedPayload, turnAttempt?: number, confirmedMediaQuoteCost?: number) {
  const { body, options } = await chatImageGenerationRequest(payload, turnAttempt);
  if (options.chatAttachment && confirmedMediaQuoteCost !== undefined) {
    options.chatAttachment.confirmedMediaQuoteCost = confirmedMediaQuoteCost;
  }
  const admit = await prepareGenerationJobForUser(payload.userId, body, options);
  return admit();
}

async function chatReleaseGenerationPin(payload: ChatImageRequestedPayload) {
  if (!payload.characterReleaseId) return null;
  const release = await prisma.characterRelease.findUnique({
    where: { id: payload.characterReleaseId },
    select: {
      id: true,
      projectId: true,
      snapshotHash: true,
      visualProfileId: true,
      visualProfileVersion: true,
      referenceSetRevisionId: true,
      legacy: true,
      status: true,
    },
  });
  const project = release
    ? await prisma.characterProject.findUnique({
        where: { id: release.projectId },
        select: { characterId: true },
      })
    : null;
  if (
    !release ||
    project?.characterId !== payload.characterId ||
    !["published", "superseded"].includes(release.status)
  ) {
    throw Errors.gone("Pinned Character Release is unavailable for Chat image generation");
  }
  if (
    !release.legacy &&
    (
      !release.visualProfileId ||
      !release.visualProfileVersion ||
      !release.referenceSetRevisionId
    )
  ) {
    throw Errors.conflict("Pinned Character Release has no complete visual identity authority");
  }
  if (
    (payload.releaseSnapshotHash && payload.releaseSnapshotHash !== release.snapshotHash) ||
    (payload.visualProfileId && payload.visualProfileId !== release.visualProfileId) ||
    (payload.visualProfileVersion && payload.visualProfileVersion !== release.visualProfileVersion) ||
    (payload.referenceSetRevisionId &&
      payload.referenceSetRevisionId !== release.referenceSetRevisionId)
  ) {
    throw Errors.conflict("Chat image identity does not match the pinned Character Release");
  }
  return release;
}

async function listGenerationJobs(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const mode = url.searchParams.get("mode");
  const limit = clampInt(url.searchParams.get("limit"), 1, 50, 20);
  const offset = decodeCursor(url.searchParams.get("cursor"));
  const jobs = await prisma.generationJob.findMany({
    where: {
      userId: user.id,
      mode: mode && mode !== "all" ? mode : undefined,
      status:
        status === "active"
          ? { in: activeGenerationStatuses() }
          : status
            ? status
            : undefined,
    },
    include: generationJobInclude(),
    orderBy: { createdAt: "desc" },
    skip: offset,
    take: limit + 1,
  });
  const page = jobs.slice(0, limit);
  return ok({
    items: await readGenerationJobs(page),
    nextCursor: jobs.length > limit ? encodeCursor(offset + limit) : null,
  });
}

async function getGenerationJob(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const job = await prisma.generationJob.findFirst({
    where: { id, userId: user.id },
    include: generationJobInclude(),
  });
  if (!job) throw Errors.notFound("Generation job not found");
  return ok(await generationJobResponse(job));
}

function requireGenerationRetryIdempotencyKey(request: Request) {
  const value = request.headers.get("idempotency-key")?.trim();
  if (!value) {
    throw Errors.badRequest(
      "Idempotency-Key header is required for generation retry",
    );
  }
  if (value.length < 8 || value.length > 160) {
    throw Errors.badRequest(
      "Idempotency-Key must be between 8 and 160 characters",
    );
  }
  return value;
}

async function generationRetryQuote(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  return ok(
    await quoteGenerationRetry({ userId: user.id, generationJobId: id }),
  );
}

async function retryGenerationJob(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const retryIdempotencyKey = requireGenerationRetryIdempotencyKey(request);
  // INVARIANT: 重放判定必须发生在读 body 之前 —— 重放请求不带新的报价令牌，
  // 先读 body 会把一次安全的重放变成 409。
  const target = await resolveGenerationRetryTarget({
    userId: user.id,
    generationJobId: id,
    idempotencyKey: retryIdempotencyKey,
  });
  if (target.kind === "replay") {
    return ok(await generationJobResponse(target.job), { status: 202 });
  }
  const body = z
    .object({
      quoteAuthority: generationQuoteAuthoritySchema.optional(),
    })
    .strict()
    .parse(await jsonBody(request));
  const queued = await retryGenerationJobForUser({
    userId: user.id,
    job: target.job,
    idempotencyKey: retryIdempotencyKey,
    quoteAuthority: body.quoteAuthority,
  });
  return ok(await generationJobResponse(queued), { status: 202 });
}

async function listPresets(request: Request) {
  const url = new URL(request.url);
  const type = url.searchParams.get("type");
  const scope = url.searchParams.get("scope");
  const category = url.searchParams.get("category");
  const q = url.searchParams.get("q");
  const ctx = await getAuthCtx(request);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const items = await prisma.generationPreset.findMany({
    where: {
      status: "active",
      type: type ?? undefined,
      scope: scope ?? undefined,
      category: category ?? undefined,
      // A catalog entry is shared only after public publication; owners retain
      // access to their own private and unlisted reusable presets.
      OR: [
        { scope: { in: ["built_in", "community"] }, visibility: "public" },
        ...(ctx.userId ? [{ ownerId: ctx.userId }] : []),
      ],
      label: q ? { contains: q, mode: "insensitive" } : undefined,
    },
    orderBy: [{ scope: "asc" }, { type: "asc" }, { label: "asc" }],
  });
  return ok({ items });
}

async function createPreset(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = presetCreateSchema.parse(await jsonBody(request));
  const preset = await prisma.generationPreset.create({
    data: {
      ownerId: user.id,
      scope: "user",
      type: body.type,
      category: body.category,
      label: body.label,
      controls: toInputJson(body.controls),
      visibility: body.visibility,
    },
  });
  return ok({ preset });
}

async function archivePreset(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  await prisma.generationPreset.updateMany({
    where: { id, ownerId: user.id },
    data: { status: "archived" },
  });
  return ok({ archived: true });
}

async function updatePreset(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = z
    .object({
      label: z.string().trim().min(1).max(80).optional(),
      category: z.string().max(80).optional(),
      controls: z.record(z.string(), z.unknown()).optional(),
      visibility: z.enum(["private", "public", "unlisted"]).optional(),
    })
    .parse(await jsonBody(request));
  // Owners edit their own presets; admins may also manage built-in/community presets.
  const where: Prisma.GenerationPresetWhereInput =
    user.role === "admin" ? { id } : { id, ownerId: user.id };
  const updated = await prisma.generationPreset.updateMany({
    where,
    data: {
      label: body.label,
      category: body.category,
      controls: body.controls ? toInputJson(body.controls) : undefined,
      visibility: body.visibility,
    },
  });
  if (updated.count === 0) throw Errors.notFound("Preset not found");
  const preset = await prisma.generationPreset.findUnique({ where: { id } });
  return ok({ preset });
}

async function importMediaUrl(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const key = requireGenerationWriteIdempotencyKey(request);
  const { url } = z.object({ url: z.string().trim().min(1).max(4096) }).strict().parse(await jsonBody(request));
  await enforceRateLimit(request, "mediaImport", user.id);
  const result = await createRemoteImageImport(user.id, key, url);
  return ok({ assetId: result.assetId }, { status: result.replayed ? 200 : 201 });
}

async function readMediaUrlImport(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const key = z.string().trim().min(8).max(160).parse(new URL(request.url).searchParams.get("key"));
  return ok(await readRemoteImageImport(user.id, key));
}

async function listMedia(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const url = new URL(request.url);
  const liked = url.searchParams.get("liked") === "1";
  const type = url.searchParams.get("type");
  const assetId = url.searchParams.has("assetId")
    ? z.string().min(1).max(200).parse(url.searchParams.get("assetId"))
    : undefined;
  const rawTypes = url.searchParams.get("types");
  if (rawTypes !== null && type !== null) {
    throw Errors.badRequest("Choose either type or types, not both");
  }
  const types = rawTypes === null ? undefined : z.array(z.enum(["image", "video", "voice"]))
    .min(1).max(3).parse(rawTypes.split(",").map(value => value.trim()));
  const visibility = url.searchParams.get("visibility");
  const q = url.searchParams.get("q")?.trim() ?? "";
  // Media has no persisted title: the customer card uses a kind label. Search
  // those labels and the existing prompt text, never arbitrary runtime metadata.
  const matchingTypes = Object.entries({
    image: "generated image",
    video: "generated video",
    voice: "generated voice clip",
  }).filter(([, label]) => label.includes(q.toLowerCase())).map(([kind]) => kind);
  const limit = clampInt(url.searchParams.get("limit"), 1, 80, 40);
  const offset = decodeCursor(url.searchParams.get("cursor"));
  const assets = await prisma.mediaAsset.findMany({
    where: {
      id: assetId,
      ownerId: user.id,
      deletedAt: null,
      AND: galleryDeliverableFilters,
      // Apply the gallery's allowed kinds before its cursor/limit, so liked
      // voice clips cannot consume an image/video page or break its contract.
      type: types ? { in: types } : type ?? undefined,
      visibility: visibility ?? undefined,
      likes: liked ? { some: { userId: user.id } } : undefined,
      OR: q ? [
        { prompt: { contains: q, mode: "insensitive" } },
        { type: { in: matchingTypes } },
      ] : undefined,
    },
    include: {
      sourceJob: {
        select: {
          characterId: true,
          sourceType: true,
          sourceId: true,
          sourceMeta: true,
        },
      },
      character: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    skip: offset,
    take: limit + 1,
  });
  const page = assets.slice(0, limit);
  const imageEditCharacterIds = [
    ...new Set(
      page
        .map((asset) => asset.characterId ?? asset.sourceJob?.characterId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const [editableCharacters, readableImageEditCharacters, activeImageProfiles] =
    await Promise.all([
      imageEditCharacterIds.length > 0
        ? prisma.character.findMany({
          where: {
            id: { in: imageEditCharacterIds },
            creatorId: user.id,
            deletedAt: null,
          },
          select: { id: true },
        })
        : [],
      imageEditCharacterIds.length > 0
        ? prisma.character.findMany({
          where: {
            id: { in: imageEditCharacterIds },
            deletedAt: null,
            status: "approved",
            age: { gte: 18 },
            OR: [
              directCharacterAudienceWhere,
              { creatorId: user.id },
            ],
          },
          select: {
            id: true,
            visualProfiles: {
              where: { status: "active" },
              orderBy: { version: "desc" },
              take: 1,
              select: { id: true },
            },
          },
        })
        : [],
      prisma.generationModelProfile.findMany({
        where: { mode: "image", status: "active", enabled: true },
        orderBy: [
          { costMultiplier: "asc" },
          { version: "desc" },
        ],
      }),
    ]);
  const editableCharacterIds = new Set(
    editableCharacters.map((character) => character.id),
  );
  const imageEditReferenceRequirementsByCharacterId = new Map(
    await Promise.all(
      readableImageEditCharacters.map(async (character) => {
        const visualProfileId = character.visualProfiles[0]?.id;
        return [
          character.id,
          visualProfileId
            ? await generationReferenceRouteRequirements(visualProfileId)
            : [],
        ] as const;
      }),
    ),
  );
  const publicImageEditProfiles =
    await projectPublicImageEditGenerationProfiles(activeImageProfiles);
  const projectedItems = page.map((asset) => {
    const imageEditCharacterId =
      asset.characterId ?? asset.sourceJob?.characterId ?? null;
    const referenceRequirements = imageEditCharacterId
      ? imageEditReferenceRequirementsByCharacterId.get(imageEditCharacterId)
      : [];
    // 只有图片能被图生图编辑。过去这里不看 type，于是语音和视频资产也带着一份
    // 可用编辑模型清单发给客户端 —— 前端靠自己按 type 过滤才没露出坏控件，
    // 但契约上说不通，也让「这份资产能不能编辑」有了两个互相矛盾的答案。
    const imageEditModelIds =
      asset.type !== "image" || referenceRequirements === undefined
        ? []
        : publicImageEditProfiles.flatMap(
          ({ profile, workflowDescriptor }) =>
            generationProfileReferenceIncompatibilities({
              profile,
              workflowDescriptor,
              pinnedReferences: referenceRequirements,
              sourceImageAssetId: asset.id,
              lookReferenceAssetId: null,
            }).length === 0
              ? [profile.profileKey]
              : [],
        );
    return mediaDTO(asset, {
      intentFeedbackOwnerId: user.id,
      editableCharacterIds,
      imageEditModelIds,
    });
  });
  return ok({
    items: projectedItems,
    nextCursor: assets.length > limit ? encodeCursor(offset + limit) : null,
  });
}

async function listMediaCollections(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const collections = await prisma.mediaCollection.findMany({
    where: { ownerId: user.id },
    include: mediaCollectionInclude(),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return ok({ collections: collections.map(mediaCollectionDTO) });
}

const collectionItemsCursorSchema = z.object({
  scope: z.string().length(64),
  sortOrder: z.number().int().nonnegative(),
  id: z.string().min(1).max(200),
}).strict();

async function getMediaCollection(request: Request, collectionId: string) {
  const ctx = await getAuthCtx(request);
  requireAgeGate(ctx);
  const url = new URL(request.url);
  const limit = clampInt(url.searchParams.get("limit"), 1, 60, 12);
  const scope = canonicalJsonHash({ collectionId, viewerId: ctx.userId ?? null });
  let cursor: z.infer<typeof collectionItemsCursorSchema> | null = null;
  const encodedCursor = url.searchParams.get("cursor");
  if (encodedCursor) {
    try {
      if (encodedCursor.length > 2_048) throw new Error("Cursor too large");
      cursor = collectionItemsCursorSchema.parse(JSON.parse(Buffer.from(encodedCursor, "base64url").toString("utf8")));
      if (cursor.scope !== scope) throw new Error("Collection or viewer changed");
    } catch {
      throw Errors.badRequest("Collection cursor does not match the current view. Refresh the collection.");
    }
  }
  // SPEC: recheck the public audience on every page; an owner may also manage private or empty collections.
  const data = await prisma.$transaction(async (tx) => {
    const collection = await tx.mediaCollection.findFirst({
      where: { id: collectionId, OR: [publicCollectionAudienceWhere, ...(ctx.userId ? [{ ownerId: ctx.userId }] : [])] },
      include: mediaCollectionInclude(),
    });
    if (!collection) throw Errors.notFound("Collection not found");
    const canManage = collection.ownerId === ctx.userId;
    const items = await tx.mediaCollectionItem.findMany({
      where: {
        collectionId,
        ...(cursor ? { OR: [{ sortOrder: { gt: cursor.sortOrder } }, { sortOrder: cursor.sortOrder, mediaAssetId: { gt: cursor.id } }] } : {}),
      },
      orderBy: [{ sortOrder: "asc" }, { mediaAssetId: "asc" }],
      take: limit + 1,
      include: { mediaAsset: { select: { id: true, type: true, url: true, thumbnailUrl: true, storageKey: true, contentType: true, deletedAt: true, safetyStatus: true, metadata: true } } },
    });
    const page = items.slice(0, limit);
    const last = page.at(-1);
    return {
      collection: { ...mediaCollectionDTO(collection), itemCount: await tx.mediaCollectionItem.count({ where: { collectionId } }) },
      canManage,
      items: page.map(({ mediaAsset }) => ({
        id: mediaAsset.id,
        type: mediaAsset.type,
        // An unavailable member remains removable by its owner without exposing its bytes.
        url: mediaAsset.deletedAt || mediaAsset.safetyStatus !== "passed" || !isMediaAssetOperationalForAuthority(mediaAsset.metadata) ? null : collectionMediaViewUrl(mediaAsset),
        // Same availability rule as `url`: an unavailable member exposes no derivative either.
        thumbnailUrl: mediaAsset.deletedAt || mediaAsset.safetyStatus !== "passed" || !isMediaAssetOperationalForAuthority(mediaAsset.metadata) ? null : mediaGridUrl(mediaAsset, null),
      })),
      nextCursor: items.length > limit && last ? Buffer.from(JSON.stringify({ scope, sortOrder: last.sortOrder, id: last.mediaAssetId })).toString("base64url") : null,
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  return ok(data, { headers: { "cache-control": "no-store" } });
}

// SPEC: 公开合集只让「因它而公开」的媒体随它进退。合集把 private 成员提升为 public_pack 时
// 打上 publicViaCollection 标记；移出或改私有后，不再属于任何公开合集的带标记成员退回 private。
// INVARIANT: 不带标记的 public_pack（例如角色发布图、先前已公开的媒体）永不被合集收回；
// 只有仍在面向用户发布的角色 / 活动保留全局公开权。私人引用只阻止删除，
// Comic 通过自己的 scoped content 交付，不要求源素材公开。
const COLLECTION_PUBLICITY_MARKER = "publicViaCollection";

async function publishMediaForPublicCollection(
  tx: Prisma.TransactionClient,
  ownerId: string,
  mediaAssetIds: readonly string[],
) {
  if (mediaAssetIds.length === 0) return;
  await lockCharacterMediaAssetAuthorities(tx, mediaAssetIds);
  await tx.$executeRaw`
    UPDATE media_assets
    SET visibility = 'public_pack',
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(${COLLECTION_PUBLICITY_MARKER}::text, true)
    WHERE id IN (${Prisma.join(mediaAssetIds)})
      AND "ownerId" = ${ownerId}
      AND "deletedAt" IS NULL
      AND visibility = 'private'`;
  await tx.mediaAsset.updateMany({
    where: { id: { in: [...mediaAssetIds] }, ownerId, deletedAt: null },
    data: { visibility: "public_pack" },
  });
}

async function retractCollectionOnlyPublicMedia(
  tx: Prisma.TransactionClient,
  ownerId: string,
  mediaAssetIds: readonly string[],
) {
  if (mediaAssetIds.length === 0) return;
  const candidates = await tx.mediaAsset.findMany({
    where: {
      id: { in: [...mediaAssetIds] },
      ownerId,
      deletedAt: null,
      visibility: "public_pack",
      metadata: { path: [COLLECTION_PUBLICITY_MARKER], equals: true },
      collections: { none: { collection: { visibility: "public" } } },
    },
    select: { id: true },
  });
  const ids = candidates.map((asset) => asset.id);
  await lockCharacterMediaAssetAuthorities(tx, ids);
  for (const id of ids) {
    // A second collection may have committed its publication while this
    // transaction waited for the shared media lock. Recheck under that lock.
    if (await tx.mediaCollectionItem.findFirst({ where: { mediaAssetId: id, collection: { visibility: "public" } }, select: { mediaAssetId: true } })) continue;
    const dependencies = await mediaAssetAuthorityDependencies(tx, id);
    const publishedCharacterIds = [...new Set(dependencies.flatMap(dependency =>
      dependency.kind === "character_primary_image" || dependency.kind === "character_release"
        ? [dependency.characterId] : []))];
    const publishedCharacter = publishedCharacterIds.length ? await tx.character.findFirst({
      where: { AND: [{ id: { in: publishedCharacterIds } }, directCharacterAudienceWhere] },
      select: { id: true },
    }) : null;
    if (publishedCharacter || (await resolveCommunityCampaignPlacements(tx, 1, id)).length > 0) continue;
    await tx.$executeRaw`
      UPDATE media_assets
      SET visibility = 'private', metadata = metadata - ${COLLECTION_PUBLICITY_MARKER}::text
      WHERE id = ${id} AND visibility = 'public_pack'`;
  }
}

async function removeMediaFromCollection(request: Request, collectionId: string, mediaAssetId: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const result = await prisma.$transaction(async (tx) => {
    // All membership and visibility writes serialize on the collection, so removing the last item cannot leave it public.
    const owned = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM media_collections WHERE id = ${collectionId} AND "ownerId" = ${user.id} FOR UPDATE`);
    if (!owned.length) throw Errors.notFound("Collection not found");
    const removed = await tx.mediaCollectionItem.deleteMany({ where: { collectionId, mediaAssetId } });
    const remaining = await tx.mediaCollectionItem.count({ where: { collectionId } });
    if (!remaining) await tx.mediaCollection.update({ where: { id: collectionId }, data: { visibility: "private" } });
    if (removed.count > 0) await retractCollectionOnlyPublicMedia(tx, user.id, [mediaAssetId]);
    const collection = await tx.mediaCollection.findUniqueOrThrow({ where: { id: collectionId }, include: mediaCollectionInclude() });
    return { removed: removed.count > 0, collection };
  });
  if (result.removed) await trackEvent("media_collection_item_removed", { collectionId, mediaAssetId }, ctx);
  return ok({ removed: result.removed, collection: mediaCollectionDTO(result.collection) });
}

async function createMediaCollection(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = mediaCollectionCreateSchema.parse(await jsonBody(request));
  const media = body.mediaAssetId ? await assertMediaOwner(body.mediaAssetId, user.id) : null;
  if (body.visibility === "public") {
    if (!media) {
      throw Errors.badRequest(
        "A public collection must contain at least one publishable media asset",
      );
    }
    assertPublicCollectionMediaAsset(media);
  }

  const collection = await prisma.$transaction(async (tx) => {
    const created = await tx.mediaCollection.create({
      data: {
        ownerId: user.id,
        name: body.name,
        visibility: body.visibility,
      },
    });
    if (media) {
      if (body.visibility === "public") {
        await publishMediaForPublicCollection(tx, user.id, [media.id]);
      }
      await tx.mediaCollectionItem.create({
        data: {
          collectionId: created.id,
          mediaAssetId: media.id,
          sortOrder: 0,
        },
      });
    }
    return tx.mediaCollection.findUniqueOrThrow({
      where: { id: created.id },
      include: mediaCollectionInclude(),
    });
  });

  await trackEvent("media_collection_created", {
    collectionId: collection.id,
    visibility: collection.visibility,
    mediaAssetId: media?.id ?? null,
  }, ctx);

  return ok({ collection: mediaCollectionDTO(collection) }, { status: 201 });
}

async function updateMediaCollection(request: Request, collectionId: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = mediaCollectionUpdateSchema.parse(await jsonBody(request));
  const collection = await prisma.$transaction(async (tx) => {
    const owned = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM media_collections WHERE id = ${collectionId} AND "ownerId" = ${user.id} FOR UPDATE`);
    if (!owned.length) throw Errors.notFound("Collection not found");
    // INVARIANT: 被举报处置撤下的合集，作者不能自己改回公开；只有申诉撤销裁决才会放回。
    if (
      body.visibility && body.visibility !== "private" &&
      await currentModerationEffectOwner(tx, "media_collection", collectionId)
    ) {
      throw Errors.forbidden(
        "This collection was removed from Community after a report. Appeal the decision from Help Desk to restore it.",
      );
    }
    if (body.visibility === "public") {
      const items = await tx.mediaCollectionItem.findMany({
        where: { collectionId },
        include: { mediaAsset: true },
      });
      if (items.length === 0) {
        throw Errors.badRequest(
          "A public collection must contain at least one publishable media asset",
        );
      }
      for (const item of items) {
        assertPublicCollectionMediaAsset(item.mediaAsset);
      }
      await publishMediaForPublicCollection(
        tx,
        user.id,
        items.map((item) => item.mediaAssetId),
      );
    }
    await tx.mediaCollection.update({
      where: { id: collectionId },
      data: {
        name: body.name,
        visibility: body.visibility,
      },
    });
    if (body.visibility === "private") {
      const members = await tx.mediaCollectionItem.findMany({
        where: { collectionId },
        select: { mediaAssetId: true },
      });
      await retractCollectionOnlyPublicMedia(
        tx,
        user.id,
        members.map((item) => item.mediaAssetId),
      );
    }
    return tx.mediaCollection.findUniqueOrThrow({
      where: { id: collectionId },
      include: mediaCollectionInclude(),
    });
  });

  await trackEvent("media_collection_updated", {
    collectionId,
    visibility: body.visibility ?? collection.visibility,
  }, ctx);

  return ok({ collection: mediaCollectionDTO(collection) });
}

async function addMediaToCollection(request: Request, collectionId: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = mediaCollectionItemSchema.parse(await jsonBody(request));
  const media = await assertMediaOwner(body.mediaAssetId, user.id);
  const updated = await prisma.$transaction(async (tx) => {
    const [collection] = await tx.$queryRaw<Array<{ id: string; visibility: string }>>(Prisma.sql`SELECT id, visibility FROM media_collections WHERE id = ${collectionId} AND "ownerId" = ${user.id} FOR UPDATE`);
    if (!collection) throw Errors.notFound("Collection not found");
    const maximum = await tx.mediaCollectionItem.aggregate({ where: { collectionId }, _max: { sortOrder: true } });
    const sortOrder = (maximum._max.sortOrder ?? -1) + 1;
    if (collection.visibility === "public") {
      await lockCharacterMediaAssetAuthorities(tx, [media.id]);
      const currentMedia = await tx.mediaAsset.findFirst({ where: { id: media.id, ownerId: user.id, deletedAt: null } });
      if (!currentMedia) throw Errors.notFound("Media asset not found");
      assertPublicCollectionMediaAsset(currentMedia);
      if (currentMedia.visibility !== "public_pack" && !body.publishMedia) {
        throw Errors.conflict("This collection is public. Confirm that you want to publish this media before adding it.");
      }
      await publishMediaForPublicCollection(tx, user.id, [media.id]);
    }
    await tx.mediaCollectionItem.upsert({
      where: {
        collectionId_mediaAssetId: {
          collectionId,
          mediaAssetId: media.id,
        },
      },
      update: {},
      create: {
        collectionId,
        mediaAssetId: media.id,
        sortOrder,
      },
    });
    return tx.mediaCollection.findUniqueOrThrow({
      where: { id: collectionId },
      include: mediaCollectionInclude(),
    });
  });

  await trackEvent("media_collection_item_added", {
    collectionId,
    mediaAssetId: media.id,
  }, ctx);

  return ok({ collection: mediaCollectionDTO(updated) });
}

async function likeMedia(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  await assertMediaOwner(id, user.id);
  await prisma.mediaLike.upsert({
    where: { userId_mediaAssetId: { userId: user.id, mediaAssetId: id } },
    update: {},
    create: { userId: user.id, mediaAssetId: id },
  });
  await prisma.mediaAsset.update({ where: { id }, data: { liked: true } });
  return ok({ liked: true });
}

async function unlikeMedia(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const media = await prisma.mediaAsset.findFirst({ where: { id, ownerId: user.id }, select: { metadata: true } });
  if (media && isUnfinishedExternalImageImport(media.metadata)) throw Errors.notFound("Media not found");
  await prisma.mediaLike.deleteMany({ where: { userId: user.id, mediaAssetId: id } });
  await prisma.mediaAsset.updateMany({ where: { id, ownerId: user.id }, data: { liked: false } });
  return ok({ liked: false });
}

async function recordMediaFeedback(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = generationFeedbackSchema.parse(await jsonBody(request));
  if (body.feedbackType === "intent_match" || body.feedbackType === "intent_mismatch") {
    return ok(await recordMediaIntentFeedback({ userId: user.id, mediaAssetId: id,
      feedbackType: body.feedbackType, sourceSurface: body.sourceSurface, direction: body.direction }));
  }
  return ok(
    await recordMediaIdentityFeedback({
      userId: user.id,
      mediaAssetId: id,
      feedbackType: body.feedbackType,
      sourceSurface: body.sourceSurface,
    }),
  );
}

async function getMediaFeedback(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx); requireAgeVerified(ctx);
  return ok(await readMediaIntentFeedback({ userId: user.id, mediaAssetId: id }));
}

async function setMediaAsCharacterImage(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = z.object({ characterId: z.string().optional() }).parse(await jsonBody(request));
  const asset = await assertIdentityImageMedia(id, user.id);
  const character = await assertIdentityTargetCharacter(body.characterId ?? asset.characterId, user.id);
  const result = await prisma.$transaction(async (tx) => {
    await lockCharacterGenerationAuthority(tx, character.id);
    const lockedCharacter = await assertIdentityTargetCharacterInTx(tx, character.id, user.id);
    await lockCharacterMediaAssetAuthorities(tx, [asset.id]);
    const lockedAsset = await assertIdentityImageMediaForCharacterInTx(
      tx,
      asset.id,
      user.id,
      lockedCharacter.id,
      { allowUnassigned: true },
    );
    if (body.characterId === undefined && lockedAsset.characterId !== lockedCharacter.id) {
      throw Errors.conflict("Media identity target changed before character-image promotion");
    }
    await assertCharacterDisplayImageMutable(tx, lockedCharacter.id);
    await tx.character.update({
      where: { id: lockedCharacter.id },
      data: { imageAssetId: lockedAsset.id },
    });
    await tx.mediaAsset.update({
      where: { id: lockedAsset.id },
      data: {
        characterId: lockedCharacter.id,
        metadata: mediaMetadataWithQuality(lockedAsset.metadata, {
          selectedAsCharacterImage: true,
        }),
      },
    });
    return { imageAssetId: lockedAsset.id };
  });

  return ok({
    characterId: character.id,
    imageAssetId: result.imageAssetId,
  });
}

async function addMediaToIdentity(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = z.object({ characterId: z.string().optional() }).parse(await jsonBody(request));
  const asset = await assertIdentityImageMedia(id, user.id);
  const character = await assertIdentityTargetCharacter(body.characterId ?? asset.characterId, user.id);
  const result = await prisma.$transaction(async (tx) => {
    await lockCharacterGenerationAuthority(tx, character.id);
    const lockedCharacter = await assertIdentityTargetCharacterInTx(tx, character.id, user.id);
    const activeProfile = await tx.characterVisualProfile.findFirst({
      where: { characterId: character.id, status: "active" },
      orderBy: { version: "desc" },
    });
    if (!activeProfile) {
      throw Errors.conflict(
        "Establish a Character identity anchor before adding identity references",
      );
    }
    if (jsonStringArray(activeProfile.anchorAssetIds).length === 0) {
      throw Errors.conflict(
        "Establish a Character identity anchor before adding identity references",
      );
    }
    const currentReferenceSet = await tx.referenceSetRevision.findFirst({
      where: { visualProfileId: activeProfile.id, status: "active" },
      include: { references: { orderBy: { position: "asc" } } },
      orderBy: { revision: "desc" },
    });
    await lockCharacterMediaAssetAuthorities(tx, [
      asset.id,
      // anchorAssetIds 是候选图池，可含参考集之外的图，仍要锁；referenceAssetIds 是参考集的
      // 影子副本，其内容已由下面的 currentReferenceSet 覆盖。
      ...jsonStringArray(activeProfile.anchorAssetIds),
      ...(currentReferenceSet?.references.map((reference) => reference.mediaAssetId) ?? []),
    ]);
    const lockedAsset = await assertIdentityImageMediaForCharacterInTx(
      tx,
      asset.id,
      user.id,
      lockedCharacter.id,
      { allowUnassigned: true },
    );
    if (body.characterId === undefined && lockedAsset.characterId !== lockedCharacter.id) {
      throw Errors.conflict("Media identity target changed before reference promotion");
    }
    const baseReferences =
      currentReferenceSet?.references.map((reference) => ({
        mediaAssetId: reference.mediaAssetId,
        position: reference.position,
        role: reference.role,
        weight: reference.weight,
        selectionReason: reference.selectionReason,
      })) ?? referenceSnapshotInputs(activeProfile);
    const alreadyPinned = baseReferences.some(
      (reference) => reference.mediaAssetId === lockedAsset.id,
    );
    const referenceAuthorityChanged = !alreadyPinned || !currentReferenceSet;
    if (referenceAuthorityChanged) {
      await assertCharacterIdentityAuthorityMutable(tx, character.id);
    }
    await tx.mediaAsset.update({
      where: { id: lockedAsset.id },
      data: {
        characterId: lockedCharacter.id,
        metadata: mediaMetadataWithQuality(lockedAsset.metadata, {
          addedToReferences: true,
          visualProfileId: activeProfile.id,
          visualProfileVersion: activeProfile.version,
        }),
      },
    });
    const referenceSetRevision = alreadyPinned
      ? currentReferenceSet ??
        await createReferenceSetRevision(
          tx,
          activeProfile,
          "gallery_reference_existing",
          baseReferences,
        )
      : await createReferenceSetRevision(
          tx,
          activeProfile,
          "gallery_reference",
          [
            ...baseReferences,
            {
              mediaAssetId: lockedAsset.id,
              position: baseReferences.length,
              role: "identity_reference",
              weight: 0.75,
              selectionReason: "user_promoted_identity_reference",
            },
          ],
        );
    await tx.referenceCandidate.updateMany({
      where: { mediaAssetId: lockedAsset.id, status: "candidate" },
      data: { status: "promoted", promotedRevisionId: referenceSetRevision.id },
    });
    if (referenceAuthorityChanged) {
      await invalidateCharacterDraftAssetPack(tx, lockedCharacter.id);
    }
    return { visualProfile: activeProfile, referenceSetRevision };
  });

  return ok({
    visualProfile: visualProfileDTO(
      result.visualProfile,
      result.referenceSetRevision?.references.map((reference) => reference.mediaAssetId) ?? [],
    ),
    referenceSetRevision: referenceSetRevisionDTO(result.referenceSetRevision),
  });
}

async function saveMediaAsCharacterLook(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = characterLookSchema.omit({ referenceAssetId: true }).parse(await jsonBody(request));
  const asset = await assertIdentityImageMedia(id, user.id);
  const character = await assertIdentityTargetCharacter(asset.characterId, user.id);
  const look = await prisma.$transaction(async (tx) => {
    await lockCharacterGenerationAuthority(tx, character.id);
    await lockCharacterMediaAssetAuthorities(tx, [asset.id]);
    const lockedCharacter = await assertIdentityTargetCharacterInTx(
      tx,
      character.id,
      user.id,
    );
    const lockedAsset = await assertIdentityImageMedia(asset.id, user.id, tx);
    if (lockedAsset.characterId !== lockedCharacter.id) {
      throw Errors.conflict("Media identity target changed before saving the Character Look");
    }
    assertHydratableLookReferenceAsset(lockedAsset);
    const visualProfile = await requireActiveVisualProfileInTx(tx, lockedCharacter.id);
    return persistCharacterLook(tx, {
      characterId: lockedCharacter.id,
      visualProfileId: visualProfile.id,
      ownerId: user.id,
      label: body.label,
      appearanceDelta: toInputJson(body.appearanceDelta),
      referenceAssetId: lockedAsset.id,
    });
  });
  return ok({ look: characterLookDTO(look) }, { status: 201 });
}

async function persistCharacterLook(
  tx: Prisma.TransactionClient,
  input: {
    characterId: string;
    visualProfileId: string;
    ownerId: string;
    label: string;
    appearanceDelta: Prisma.InputJsonValue;
    referenceAssetId: string | null;
    rebasedFromLookId?: string;
  },
) {
  await tx.characterLook.updateMany({
    where: {
      ownerId: input.ownerId,
      characterId: input.characterId,
      label: input.label,
      status: "active",
    },
    data: { status: "archived", activeKey: null },
  });
  return tx.characterLook.create({
    data: {
      ...input,
      status: "active",
      activeKey: characterLookActiveKey(input.ownerId, input.characterId, input.label),
    },
  });
}

function characterLookActiveKey(ownerId: string, characterId: string, label: string) {
  return `${ownerId}:${characterId}:${label.trim().toLowerCase()}`;
}

function assertHydratableLookReferenceAsset(asset: {
  id: string;
  storageKey: string | null;
  url: string | null;
  metadata: Prisma.JsonValue;
}) {
  if (hasHydratableMediaBlobAuthority(asset)) return;
  throw Errors.conflict(
    "Character Look image does not have retrievable blob authority",
    { mediaAssetId: asset.id },
  );
}

async function resolveMediaVariationGenerationInput(
  userId: string,
  id: string,
  input: {
    outputCount: number;
    consistencyMode: "balanced" | "strict" | "creative";
    model?: string;
    orientation?: string;
    prompt?: string;
    negativePrompt?: string;
  },
) {
  const asset = await assertIdentityImageMedia(id, userId);
  const sourceJob = asset.sourceJobId
    ? await prisma.generationJob.findFirst({
        where: { id: asset.sourceJobId, userId },
      })
    : null;
  const characterId =
    asset.characterId ?? sourceJob?.characterId ?? undefined;
  const sourceControls = jsonRecord(sourceJob?.controls);
  const sourceOrientation = normalizeImageOrientation(
    sourceJob?.orientation ??
      stringControl(
        sourceControls,
        "orientation",
        stringFromMediaDimensions(asset.width, asset.height),
      ),
    "4:5",
  );
  const orientation = normalizeImageOrientation(
    input.orientation,
    sourceOrientation,
  );
  const controls = pruneUndefined({
    orientation,
    backgroundPresetId: stringFromRecord(
      sourceControls,
      "backgroundPresetId",
    ),
    posePresetId: stringFromRecord(sourceControls, "posePresetId"),
    outfitPresetId: stringFromRecord(
      sourceControls,
      "outfitPresetId",
    ),
    sourceImageAssetId: asset.id,
  });
  return {
    asset,
    sourceJob,
    body: {
      mode: "image" as const,
      characterId,
      freeplay: !characterId,
      consistencyMode: input.consistencyMode,
      model: input.model,
      prompt: variationScenePrompt(
        asset.prompt ?? sourceJob?.prompt,
        input.prompt,
      ),
      ...(input.negativePrompt?.trim()
        ? { negativePrompt: input.negativePrompt.trim() }
        : {}),
      controls,
      presetIds: sourceJob ? jsonStringArray(sourceJob.presetIds) : [],
      orientation,
      outputCount: input.outputCount,
    },
  };
}

async function mediaEnhancement(request: Request, id: string, quoteOnly: boolean) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const raw = await jsonBody(request);
  if (quoteOnly) {
    mediaEnhancementQuoteBodySchema.parse(raw);
    return ok(await quoteMediaEnhancement(user.id, id));
  }
  const body = mediaEnhancementBodySchema.parse(raw);
  const job = await createMediaEnhancement(user.id, id, body, requireGenerationWriteIdempotencyKey(request));
  const persisted = await prisma.generationJob.findUniqueOrThrow({ where: { id: job.id }, include: generationJobInclude() });
  return ok(await generationJobResponse(persisted), { status: 202 });
}

async function mediaVariationQuote(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const input = z
    .object({
      consistencyMode: z
        .enum(["balanced", "strict", "creative"])
        .default("balanced"),
      model: z.string().trim().min(1).max(120).optional(),
    })
    .strict()
    .parse(await jsonBody(request));
  const variation = await resolveMediaVariationGenerationInput(
    user.id,
    id,
    {
      outputCount: 1,
      consistencyMode: input.consistencyMode,
      model: input.model,
    },
  );
  return generationQuoteForUser(
    user.id,
    variation.body,
    "public_image_edit",
    {
      source: {
        sourceType: "media_variation",
        sourceId: `media:${variation.asset.id}:variation:quote`,
      },
    },
  );
}

async function createMediaVariation(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = z
    .object({
      outputCount: z.number().int().min(1).max(4).default(1),
      consistencyMode: z.enum(["balanced", "strict", "creative"]).default("balanced"),
      model: z.string().trim().min(1).max(120).optional(),
      prompt: z.string().trim().min(1).max(2_000).optional(),
      negativePrompt: z.string().trim().max(1_000).optional(),
      orientation: z.enum(imageOrientations).optional(),
      quoteAuthority: generationQuoteAuthoritySchema,
    })
    .parse(await jsonBody(request));
  const idempotencyKey = requireGenerationWriteIdempotencyKey(request);
  const requestFingerprint = generationWriteRequestFingerprint(
    "media.variation.create",
    body,
    id,
  );
  const existing = await findExistingGenerationJob(user.id, {
    idempotencyKey,
    requestFingerprint,
  });
  if (existing) await wakeQueuedGenerationDispatch(existing);
  const job = existing ?? await (async () => {
    const variation = await resolveMediaVariationGenerationInput(
      user.id,
      id,
      {
        outputCount: body.outputCount,
        consistencyMode: body.consistencyMode,
        model: body.model,
        orientation: body.orientation,
        prompt: body.prompt,
        negativePrompt: body.negativePrompt,
      },
    );
    const { asset, sourceJob } = variation;
    return createGenerationJobForUser(
      user.id,
      {
        ...variation.body,
        quoteAuthority: body.quoteAuthority,
      },
      {
        idempotencyKey,
        requestFingerprint,
        source: {
          sourceType: "media_variation",
          sourceId: `media:${asset.id}:variation:${idempotencyKey}`,
          sourceMeta: toInputJson({
            sourceMediaId: asset.id,
            sourceJobId: sourceJob?.id ?? null,
          }),
        },
        profileSelectionAuthority: "public_image_edit",
        requireQuoteAuthority: true,
      },
    );
  })();
  const queued = await prisma.generationJob.findUniqueOrThrow({
    where: { id: job.id },
    include: generationJobInclude(),
  });
  return ok(await generationJobResponse(queued), { status: 202 });
}

async function bulkMedia(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = z
    .object({
      ids: z.array(z.string()).min(1).max(100),
      action: z.enum(["delete", "visibility"]),
      visibility: z.enum(MEDIA_ASSET_VISIBILITY).optional(),
    })
    .parse(await jsonBody(request));

  if (body.action === "delete") {
    const deleted = await softDeleteOwnedMediaAssets(user.id, body.ids);
    return ok({ deleted });
  }

  const targetVisibility = body.visibility ?? "private";
  const updated = await prisma.$transaction(async (tx) => {
    const discovered = await tx.mediaAsset.findMany({
      where: {
        id: { in: body.ids },
        ownerId: user.id,
        deletedAt: null,
      },
      select: { id: true },
    });
    const ownedAssetIds = discovered.map((asset) => asset.id).sort();
    await lockCharacterMediaAssetAuthorities(tx, ownedAssetIds);
    if (ownedAssetIds.length === 0) return 0;

    const found = await tx.mediaAsset.findMany({
      where: {
        id: { in: ownedAssetIds },
        ownerId: user.id,
        deletedAt: null,
      },
      select: { id: true, metadata: true },
    });
    const current = found.filter(asset => !isUnfinishedExternalImageImport(asset.metadata));
    if (
      targetVisibility === "public_pack"
      && current.some((asset) => isSyntheticMediaAsset(asset.metadata))
    ) {
      throw Errors.badRequest("Synthetic media cannot be made public");
    }
    if (targetVisibility !== "public_pack") {
      for (const asset of current) {
        await assertCustomerMediaAuthorityMutationAllowed(tx, asset.id);
      }
    }
    const result = await tx.mediaAsset.updateMany({
      where: {
        id: { in: current.map((asset) => asset.id) },
        ownerId: user.id,
        deletedAt: null,
      },
      data: { visibility: targetVisibility },
    });
    // The owner chose this visibility themselves, so a collection leaving must
    // no longer take it back (see COLLECTION_PUBLICITY_MARKER).
    const ids = current.map((asset) => asset.id);
    if (ids.length > 0) {
      await tx.$executeRaw`
        UPDATE media_assets SET metadata = metadata - ${COLLECTION_PUBLICITY_MARKER}::text
        WHERE id IN (${Prisma.join(ids)}) AND "ownerId" = ${user.id} AND metadata ? ${COLLECTION_PUBLICITY_MARKER}::text`;
    }
    return result.count;
  });
  return ok({ updated });
}

async function downloadMedia(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const asset = await assertReadableMediaAsset(id, user.id);
  const blobLocator = resolveMediaAssetBlobLocator(asset);
  const key = blobLocator?.key;
  if (!key) {
    const remoteUrl = absoluteHttpMediaUrl(asset.url);
    if (remoteUrl) return ok({ url: asset.type === "image" ? `${mediaViewUrl(asset)}?download=1` : remoteUrl });
    throw Errors.unavailable("Media storage authority is incomplete", {
      assetId: asset.id,
    });
  }
  if ((process.env.BLOB_PROVIDER ?? "mock") === "mock") {
    return ok({ url: `${mediaViewUrl(asset)}?download=1` });
  }
  const signed = await providers.blob.signGetUrl({
    key,
    expiresInSeconds: signedUrlTtlSeconds(),
    downloadFilename: mediaDownloadFilename(asset),
  });
  if (!signed.ok) {
    throw Errors.unavailable(
      "Media download is temporarily unavailable",
      signed.error,
    );
  }
  return ok({ url: signed.data.url });
}

// INVARIANT: derivatives pass through every access branch below. A derivative
// shows what its asset shows, so it can't have weaker checks than the original.
async function contentMedia(request: Request, id: string, variant: MediaContentVariant = "original") {
  const previewToken = new URL(request.url).searchParams.get("characterPreview");
  if (previewToken) {
    const preview = await loadCharacterRendererPreview(previewToken);
    const exactAsset = preview
      ? Object.values(preview.assetPack).find((asset) => asset.assetId === id)
      : null;
    if (!preview || !exactAsset) throw Errors.notFound("Media not found");
    const asset = await prisma.mediaAsset.findFirst({
      where: {
        id,
        characterId: preview.authority.characterId,
        type: "image",
        safetyStatus: "passed",
        deletedAt: null,
      },
    });
    if (!asset || !isMediaAssetOperationalForAuthority(asset.metadata)) {
      throw Errors.notFound("Media not found");
    }
    // INVARIANT: 签名预览只能读取 token 精确钉住的三张图；它不授予普通媒体库权限。
    return contentMediaAsset(request, asset, variant);
  }
  const ctx = await getAuthCtx(request);
  const permissions = ctx.userId ? await effectivePermissions(ctx.userId, ctx.role) : null;
  // Shared media URLs authenticate with sessions, including permission-bundle operators.
  // They are also used by Main images, which have no Admin BFF transport signature.
  if (permissions?.has("content.asset.read") || permissions?.has("creative.asset.read")) {
    const asset = await prisma.mediaAsset.findFirst({
      where: { id, deletedAt: null },
    });
    if (!asset) throw Errors.notFound("Media not found");
    return contentMediaAsset(request, asset, variant);
  }
  const characterScopedAsset = ctx.userId && permissions
    ? await characterScopedOperatorMediaAsset(ctx.userId, ctx.role, permissions, id)
    : null;
  if (characterScopedAsset) return contentMediaAsset(request, characterScopedAsset, variant);

  requireAgeGate(ctx);
  const publicAsset = await findPublicReadableMediaAsset(id);
  if (publicAsset) return contentMediaAsset(request, publicAsset, variant);

  const user = requireUser(ctx);
  requireAgeVerified(ctx);
  return contentMediaAsset(request, await assertReadableMediaAsset(id, user.id), variant);
}

// A scoped operator can access the image library and the Character's video Runs,
// not every asset tagged with that Character (which includes private customer media).
const CHARACTER_PRODUCTION_READ = ["character.project.read", "creative.run.read"] as const;
// Saved samples are part of GET /api/v2/admin/characters/:id. Rendering a fresh
// catalog sample has its own permission and never grants access to private files.
const CHARACTER_VOICE_PREVIEW_READ = ["character.project.read", "character.release.read", "character.performance.read"] as const;

async function characterVideoRunAsset(id: string, characterId: string) {
  const item = await prisma.contentProductionItem.findUnique({
    where: {
      mediaAssetId: id,
      status: { in: ["generated", "approved", "published"] },
      batch: operationalContentProductionBatchWhere({
        purpose: "character_video", targetType: "character", targetId: characterId,
        lifecycleState: { in: ["active", "closed"] }, status: { not: "archived" },
      }),
      job: { is: operationalGenerationJobWhere({
        characterId, mode: "video", sourceType: "content_production_item", status: "completed",
      }) },
      mediaAsset: { is: operationalMediaAssetWhere({
        characterId, type: "video", deletedAt: null, safetyStatus: "passed",
        character: { is: operationalCharacterWhere({ deletedAt: null }) },
      }) },
    },
    select: { id: true, job: { select: { id: true, sourceId: true } }, mediaAsset: true },
  });
  const asset = item?.mediaAsset;
  if (!asset || !item.job || item.job.sourceId !== item.id || item.job.id !== asset.sourceJobId) return null;
  return isMediaAssetOperationalForAuthority(asset.metadata) && resolveMediaAssetBlobLocator(asset) ? asset : null;
}

async function characterVoicePreviewAsset(id: string, characterId: string) {
  const asset = await prisma.mediaAsset.findFirst({
    where: operationalMediaAssetWhere({
      id, characterId, type: "voice", contentType: "audio/wav", deletedAt: null, safetyStatus: "passed",
      character: { is: operationalCharacterWhere({ deletedAt: null }) },
      voiceReferenceProfiles: { none: {} },
    }),
    include: {
      voicePreviewProfiles: {
        where: { status: { in: ["active", "candidate", "archived"] } },
        select: { characterId: true, provider: true, providerVoiceId: true },
      },
    },
  });
  if (!asset?.characterId || !asset.storageKey?.trim() || !isMediaAssetOperationalForAuthority(asset.metadata)) return null;
  const metadata = jsonRecord(asset.metadata);
  if (metadata.purpose !== "voice_preset_preview" && metadata.purpose !== "voice_clone_preview") return null;
  // A matching Character or a preview label alone cannot authorize a recording.
  return asset.voicePreviewProfiles.some((profile) =>
    profile.characterId === asset.characterId && profile.provider === metadata.provider &&
    profile.providerVoiceId === metadata.providerVoiceId
  ) ? asset : null;
}

async function characterScopedOperatorMediaAsset(
  userId: string,
  role: Parameters<typeof effectivePermissions>[1],
  permissions: ReadonlySet<string>,
  id: string,
) {
  if (!permissions.has("character.project.read")) return null;
  const asset = await prisma.mediaAsset.findFirst({
    where: { id, deletedAt: null },
    select: { type: true, characterId: true },
  });
  if (!asset?.characterId) return null;
  const { characterId, type } = asset;
  const required = type === "voice" ? CHARACTER_VOICE_PREVIEW_READ : CHARACTER_PRODUCTION_READ;
  if (!required.every((key) => permissions.has(key))) return null;
  const scopes = await effectiveCharacterScopes(userId, role, required);
  const inScope = required.every((key) => {
    const scope = scopes.get(key);
    return scope === null || scope?.has(characterId);
  });
  if (!inScope) return null;
  if (type === "image") return characterImageLibraryAsset(id, characterId);
  if (type === "video") return characterVideoRunAsset(id, characterId);
  if (type === "voice") return characterVoicePreviewAsset(id, characterId);
  return null;
}

type MediaContentVariant = "original" | "thumbnail" | "poster";

async function derivativeMediaResponse(request: Request, key: string, contentType = "image/webp") {
  if ((process.env.BLOB_PROVIDER ?? "mock") === "mock") {
    const body = await readFile(localBlobPath(key)).catch(() => null);
    if (!body) return null;
    return localMediaResponse(request, { id: "", type: "image", contentType, storageKey: key, url: "" }, body);
  }
  const signed = await providers.blob.signGetUrl({ key, expiresInSeconds: signedUrlTtlSeconds() });
  if (!signed.ok) {
    throw Errors.unavailable("Media is temporarily unavailable", signed.error);
  }
  return Response.redirect(signed.data.url, 302);
}

async function contentMediaAsset(
  request: Request,
  asset: Awaited<ReturnType<typeof assertReadableMediaAsset>>,
  variant: MediaContentVariant = "original",
) {
  if (isUnfinishedExternalImageImport(asset.metadata)) throw Errors.notFound("Media not found");
  if (variant === "poster") {
    // Read the delivered asset's pinned poster, even after the library item is
    // withdrawn. A missing poster must never return video bytes as an image.
    const metadata = jsonRecord(asset.metadata);
    const delivery = jsonRecord(metadata.libraryDelivery ?? null);
    const key = delivery.posterKey;
    if (asset.type !== "video" || metadata.source !== "character_media_library" || delivery.schemaVersion !== 1
      || asset.thumbnailUrl !== mediaLibraryPosterViewUrl(asset) || typeof key !== "string" || !key) {
      throw Errors.notFound("Media poster not found");
    }
    const response = await derivativeMediaResponse(request, key, "image/jpeg");
    if (!response) throw Errors.notFound("Media poster not found");
    return response;
  }
  // An asset without a thumbnail can still serve the original at its existing
  // thumbnail URL. Asset download links always serve the original.
  const derivativeKey = variant === "thumbnail" && new URL(request.url).searchParams.get("download") !== "1"
    ? mediaDerivativeKey(asset)
    : null;
  if (derivativeKey) {
    const response = await derivativeMediaResponse(request, derivativeKey);
    if (response) return response;
  }
  const key = resolveMediaAssetBlobLocator(asset)?.key;

  if (key && (process.env.BLOB_PROVIDER ?? "mock") === "mock") {
    const body = await readFile(localBlobPath(key)).catch(() => null);
    if (!body) throw Errors.notFound("Media not found");
    return localMediaResponse(request, asset, body);
  }

  if (!key) {
    const remoteUrl = absoluteHttpMediaUrl(asset.url);
    if (remoteUrl && asset.type === "image") {
      return withRemoteImageValidationLimit(async () => {
        const { bytes } = await readRemoteImage(remoteUrl);
        const verified = await verifySourceImageBytes(bytes, asset.id);
        const headers = localMediaHeaders(request, { ...asset, contentType: verified.contentType });
        headers.set("x-content-type-options", "nosniff");
        return mediaByteResponse(request, verified.bytes, headers);
      });
    }
    if (remoteUrl) return Response.redirect(remoteUrl, 302);
    throw Errors.unavailable("Media storage authority is incomplete", {
      assetId: asset.id,
    });
  }
  const signed = await providers.blob.signGetUrl({
    key,
    expiresInSeconds: signedUrlTtlSeconds(),
    downloadFilename:
      new URL(request.url).searchParams.get("download") === "1"
        ? mediaDownloadFilename(asset)
        : undefined,
  });
  if (!signed.ok) {
    throw Errors.unavailable(
      "Media is temporarily unavailable",
      signed.error,
    );
  }
  return Response.redirect(signed.data.url, 302);
}

function absoluteHttpMediaUrl(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

function localMediaResponse(
  request: Request,
  asset: {
    id: string;
    type: string;
    contentType?: string | null;
    storageKey: string | null;
    url: string;
  },
  body: Buffer,
) {
  return mediaByteResponse(request, body, localMediaHeaders(request, asset));
}

function localMediaHeaders(
  request: Request,
  asset: {
    id: string;
    type: string;
    contentType?: string | null;
    storageKey: string | null;
    url: string;
  },
) {
  const url = new URL(request.url);
  const headers = new Headers({
    "cache-control": "private, no-store, max-age=0",
    "content-type": asset.contentType ?? "application/octet-stream",
    pragma: "no-cache",
    vary: "Cookie, Authorization",
  });
  if (url.searchParams.get("download") === "1") {
    headers.set("content-disposition", `attachment; filename="${mediaDownloadFilename(asset)}"`);
  }
  return headers;
}

function localBlobPath(key: string) {
  const root = resolveLocalBlobRoot();
  const target = resolveLocalBlobPath(key);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw Errors.notFound("Media not found");
  }
  return target;
}

function mediaDownloadFilename(asset: {
  id: string;
  type: string;
  contentType?: string | null;
  storageKey: string | null;
  url: string;
}) {
  return `idream-${asset.type}-${asset.id}${mediaFileExtension(asset)}`;
}

async function deleteMedia(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  await softDeleteOwnedMediaAssets(user.id, [id]);
  return ok({ deleted: true });
}

async function softDeleteOwnedMediaAssets(
  ownerId: string,
  requestedAssetIds: readonly string[],
) {
  const requestedIds = [...new Set(requestedAssetIds)];
  return prisma.$transaction(async (tx) => {
    const discovered = await tx.mediaAsset.findMany({
      where: {
        id: { in: requestedIds },
        ownerId,
        deletedAt: null,
      },
      select: { id: true },
    });
    const ownedAssetIds = discovered.map((asset) => asset.id).sort();
    await lockCharacterMediaAssetAuthorities(tx, ownedAssetIds);
    if (ownedAssetIds.length === 0) return 0;

    const current = await tx.mediaAsset.findMany({
      where: {
        id: { in: ownedAssetIds },
        ownerId,
        deletedAt: null,
      },
      select: { id: true, metadata: true },
    });
    const currentAssetIds = current.filter(asset => !isUnfinishedExternalImageImport(asset.metadata)).map((asset) => asset.id).sort();
    if (currentAssetIds.length === 0) return 0;
    for (const assetId of currentAssetIds) {
      await assertCustomerMediaAuthorityMutationAllowed(tx, assetId);
    }
    const deleted = await tx.mediaAsset.updateMany({
      where: {
        id: { in: currentAssetIds },
        ownerId,
        deletedAt: null,
      },
      data: { deletedAt: new Date() },
    });
    return deleted.count;
  });
}

async function assertCustomerMediaAuthorityMutationAllowed(
  tx: Prisma.TransactionClient,
  assetId: string,
) {
  const dependencies = await mediaAssetAuthorityDependencies(tx, assetId);
  if (dependencies.length === 0) return;
  throw Errors.conflict(
    "This image is in use. Replace or withdraw it from the linked Character, campaign, or Comic before making it private or deleting it.",
    {
      code: "media_asset_authority_dependency_active",
      mediaAssetId: assetId,
      dependencies,
      repairPath: dependencies[0]?.repairPath ?? "/generator?tab=gallery",
    },
  );
}

async function dreamcoins(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  const [balance, ledger] = await Promise.all([
    dreamcoinBalance(user.id),
    prisma.dreamcoinLedger.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
  ]);
  return ok({ balance, ledger });
}

async function library(request: Request, tab: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  if (tab === "packs") return ok({ items: await packLibrary(user.id), emptyCta: "/packs/new" });

  if (tab === "recent") {
    // Chat remains authoritative in the chat service, but the library home must
    // still feel populated if the event-fed recent_chats projection lags.
    const [sessions, likedCharacters, createdCharacters, media] = await Promise.all([
      prisma.recentChat.findMany({
        where: { userId: user.id, status: { not: "deleted" }, groupId: null },
        include: { character: { include: characterInclude(user.id) } },
        orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
        take: 12,
      }),
      prisma.characterLike.findMany({
        // INVARIANT: a stale like is not a visibility grant. Library must use
        // the same Release-backed audience predicate as every public surface.
        where: {
          userId: user.id,
          character: directCharacterAudienceWhere,
        },
        include: { character: { include: characterInclude(user.id) } },
        orderBy: { createdAt: "desc" },
        take: 12,
      }),
      prisma.character.findMany({
        where: { creatorId: user.id, deletedAt: null },
        include: characterInclude(user.id),
        orderBy: { createdAt: "desc" },
        take: 12,
      }),
      prisma.mediaAsset.findMany({
        where: {
          ownerId: user.id,
          deletedAt: null,
          // Recent and Media both expose playable customer media, not voice identity descriptors.
          OR: [
            { contentType: null },
            { contentType: { not: "application/vnd.idream.pocket-tts-preset+json" } },
          ],
          // Match the gallery before taking the Recent page: composed videos
          // replace their intermediate clips and speech tracks. Until then,
          // paid scene assets remain available as the delivered result.
          AND: [
            { NOT: { sourceJob: { videoScene: { sequence: { mediaAssetId: { not: null } } } } } },
            { NOT: { videoNarrationScenes: { some: { sequence: { mediaAssetId: { not: null } } } } } },
          ],
        },
        include: { character: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: 12,
      }),
    ]);

    const entries = new Map<string, { item: Record<string, unknown>; sortAt: Date }>();
    const addEntry = (key: string, item: Record<string, unknown>, sortAt: Date) => {
      const existing = entries.get(key);
      if (!existing || existing.sortAt < sortAt) entries.set(key, { item, sortAt });
    };

    for (const session of sessions) {
      const character = characterDTO(session.character, user.id);
      addEntry(
        `chat:${session.sessionId}`,
        {
          id: session.sessionId,
          type: "chat",
          title: session.title ?? character.title,
          character,
          createdAt: session.createdAt,
        },
        session.lastMessageAt ?? session.createdAt,
      );
    }
    for (const like of likedCharacters) {
      addEntry(`character:${like.characterId}`, characterDTO(like.character, user.id), like.createdAt);
    }
    for (const character of createdCharacters) {
      addEntry(`character:${character.id}`, characterDTO(character, user.id), character.createdAt);
    }
    for (const asset of media) {
      addEntry(`media:${asset.id}`, mediaDTO(asset), asset.createdAt);
    }

    const items = [...entries.values()]
      .sort((a, b) => b.sortAt.getTime() - a.sortAt.getTime())
      .slice(0, 12)
      .map((entry) => entry.item);
    return ok({ items });
  }

  if (tab === "characters") {
    const likes = await prisma.characterLike.findMany({
      where: {
        userId: user.id,
        character: directCharacterAudienceWhere,
      },
      include: { character: { include: characterInclude(user.id) } },
      orderBy: { createdAt: "desc" },
    });
    return ok({ items: likes.map((like) => characterDTO(like.character, user.id)) });
  }

  if (tab === "created") {
    const characters = await prisma.character.findMany({
      where: { creatorId: user.id, deletedAt: null },
      include: characterInclude(user.id),
      orderBy: { createdAt: "desc" },
    });
    return ok({ items: characters.map((character) => characterDTO(character, user.id)) });
  }

  if (tab === "presets") {
    const presets = await prisma.generationPreset.findMany({
      where: { ownerId: user.id, status: "active" },
      orderBy: { updatedAt: "desc" },
    });
    return ok({ items: presets });
  }

  if (tab === "media") return listMedia(request);
  if (tab === "group-chats") {
    const groups = await listGroupConversations(user.id);
    // INVARIANT: emptyCta only OVERRIDES the client's own empty-state CTA
    // (ProfileWorkspace.tsx: `emptyCta ?? defaults[tab].ctaHref`). The client
    // default for this tab is already "/chat/groups", so returning it here was a
    // second definition of the same constant on the other side of the boundary —
    // a client-side change to that route would have been silently overridden.
    return ok({ items: groups.map(group => ({ id: group.id, type: "group_chat", title: group.title, status: group.status, description: group.members.map(member => member.name).join(" · ") })), emptyCta: null });
  }
  throw Errors.notFound("Library tab not found");
}

async function profile(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  const [
    fullUser,
    balance,
    subscription,
    refundCheckout,
    entitlements,
    availability,
  ] = await Promise.all([
    prisma.user.findUnique({ where: { id: user.id }, include: { preferences: true } }),
    dreamcoinBalance(user.id),
    prisma.subscription.findFirst({
      where: activeSubscriptionWhere(user.id),
      include: { plan: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.checkoutSession.findFirst({
      where: {
        userId: user.id,
        status: { in: ["refund_pending", "refunded", "provider_unknown"] },
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: { reconciliationEvidence: true },
    }),
    entitlementMap(user.id),
    publicOfferAvailability(),
  ]);
  const publicSubscription = subscription
    ? await publicSubscriptionDTO(subscription)
    : null;
  const refund = parseSubscriptionRefundEvidence(
    refundCheckout?.reconciliationEvidence,
  );
  return ok({
    user: fullUser,
    balance,
    subscription: publicSubscription,
    billingAccess: subscription ? billingAccessDTO(subscription) : null,
    refund: refund ? publicSubscriptionRefundDTO(refund) : null,
    entitlements: publicFeatureProjection(entitlements, availability),
  });
}

async function updateProfile(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  const body = profilePatchSchema.parse(await jsonBody(request));
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      displayName: body.displayName,
      name: body.displayName,
      image: body.image,
    },
  });
  return ok({ user: userDTO(updated) });
}

async function profilePreferences(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  const preferences = await readPreferences(user.id);
  return ok({ preferences });
}

async function updatePreferences(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  const body = preferencesPatchSchema.parse(await jsonBody(request));
  const mutedTags = body.mutedTags ? normalizeMutedTagSlugs(body.mutedTags) : undefined;
  const preferences = await prisma.userPreferences.upsert({
    where: { userId: user.id },
    update: {
      locale: body.locale,
      mutedTags: mutedTags ? toInputJson(mutedTags) : undefined,
      safeModeFlags: body.safeModeFlags ? toInputJson(body.safeModeFlags) : undefined,
      notificationSettings: body.notificationSettings
        ? toInputJson(body.notificationSettings)
        : undefined,
    },
    create: {
      userId: user.id,
      locale: body.locale ?? "en",
      mutedTags: toInputJson(mutedTags ?? []),
      safeModeFlags: toInputJson(body.safeModeFlags ?? {}),
      notificationSettings: toInputJson(body.notificationSettings ?? {}),
    },
  });
  return ok({ preferences });
}

async function updateLanguage(request: Request) {
  const body = z.object({ locale: z.string().min(2).max(16) }).parse(await jsonBody(request));
  const nextRequest = new Request(request.url, {
    method: "PATCH",
    headers: request.headers,
    body: JSON.stringify({ locale: body.locale }),
  });
  return updatePreferences(nextRequest);
}

async function redeemCode(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  const body = redeemSchema.parse(await jsonBody(request));
  const code = await prisma.redeemCode.findFirst({
    where: { codeHash: { in: redeemCodeHashCandidates(body.code) } },
    orderBy: { createdAt: "desc" },
  });
  if (!code || code.status !== "active" || (code.expiresAt && code.expiresAt < new Date())) {
    throw Errors.notFound("Redeem code not found");
  }
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM redeem_codes WHERE id = ${code.id} FOR UPDATE`;
    const lockedCode = await tx.redeemCode.findUnique({
      where: { id: code.id },
    });
    if (
      !lockedCode ||
      lockedCode.status !== "active" ||
      (lockedCode.expiresAt && lockedCode.expiresAt < new Date())
    ) {
      throw Errors.notFound("Redeem code not found");
    }
    const coins = redeemCodeDreamcoins(lockedCode.reward);
    if (coins === null) {
      logger.error(
        {
          redeemCodeId: lockedCode.id,
          rewardType:
            lockedCode.reward === null
              ? "null"
              : Array.isArray(lockedCode.reward)
                ? "array"
                : typeof lockedCode.reward,
        },
        "redeem code reward authority is invalid",
      );
      throw Errors.internal("Redeem code reward is invalid");
    }

    // Reward exactly once per user — surface a graceful conflict on replay.
    const already = await tx.redeemCodeRedemption.findUnique({
      where: {
        redeemCodeId_userId: {
          redeemCodeId: lockedCode.id,
          userId: user.id,
        },
      },
    });
    if (already) throw Errors.conflict("Code already redeemed");

    if (lockedCode.maxRedemptions !== null) {
      const redemptions = await tx.redeemCodeRedemption.count({
        where: { redeemCodeId: lockedCode.id },
      });
      if (redemptions >= lockedCode.maxRedemptions) {
        throw Errors.conflict("Code redemption limit reached");
      }
    }

    const created = await tx.redeemCodeRedemption.create({
      data: { redeemCodeId: lockedCode.id, userId: user.id },
    });
    await postDreamcoinEntry(tx, {
      kind: "redeem",
      userId: user.id,
      amount: coins,
      sourceId: created.id,
      idempotencyKey: `redeem:${created.id}`,
    });
    return { coins, redemption: created };
  });

  return ok({ redemption: result.redemption, dreamcoins: result.coins });
}

async function referrals(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  const referrals = await prisma.referral.findMany({
    where: { inviterId: user.id },
    orderBy: { createdAt: "desc" },
  });
  return ok({ code: referralCode(user.id), referrals });
}

async function inviteReferral(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  const code = referralCode(user.id);
  const existing = await prisma.referral.findFirst({
    where: { inviterId: user.id, code, inviteeId: null },
    orderBy: { createdAt: "asc" },
  });
  const referral =
    existing ??
    (await prisma.referral.create({
      data: {
        inviterId: user.id,
        code,
      },
    }));
  return ok({ referral, shareUrl: `/signup?ref=${referral.code}` });
}

async function signOutAll(request: Request) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  await prisma.session.deleteMany({ where: { userId: user.id } });
  const response = ok({ signedOut: true });
  response.headers.append("set-cookie", clearSessionCookie());
  return response;
}

async function track(request: Request) {
  const ctx = await getAuthCtx(request);
  const body = eventSchema.parse(await jsonBody(request));
  if (body.name === METRIC_PRODUCT_EVENTS.experimentExposed) {
    requireAgeGate(ctx);
    const exposure = experimentExposureClientSchema.parse(body.props);
    const subject = metricExposureSubject(ctx.userId, ctx.anonymousId);
    if (!subject) throw Errors.badRequest("Experiment exposure needs an authenticated or anonymous subject");
    const assignment = await prisma.experimentAssignment.findUnique({ where: { id: exposure.assignmentId } });
    if (!assignment || assignment.subjectType !== subject.subjectType || assignment.subjectId !== subject.subjectId) {
      throw Errors.badRequest("Experiment assignment does not belong to the current subject");
    }
    const recorded = await recordExperimentExposure(prisma, {
      ...exposure,
      occurredAt: new Date().toISOString(),
    }, { environment: env.APP_ENV });
    return ok({ exposure: recorded });
  }
  if (body.name === METRIC_PRODUCT_EVENTS.characterExposureRecorded) {
    requireAgeGate(ctx);
    const exposure = characterExposureClientSchema.parse(body.props);
    const subject = metricExposureSubject(ctx.userId, ctx.anonymousId);
    if (!subject) throw Errors.badRequest("Character exposure needs an authenticated or anonymous subject");
    const signedContext = verifyExposureContext(
      exposure.contextToken,
      subject,
      env.BETTER_AUTH_SECRET,
    );
    if (!signedContext) throw Errors.badRequest("Character exposure context is invalid or expired");
    const expectedExposureId = exposure.eventType === "eligible_impression"
      ? signedContext.impressionExposureId
      : signedContext.detailExposureId;
    const expectedParentId = exposure.eventType === "eligible_impression"
      ? null
      : signedContext.impressionExposureId;
    if (
      exposure.exposureId !== expectedExposureId ||
      exposure.parentExposureId !== expectedParentId ||
      exposure.journeyId !== signedContext.journeyId ||
      exposure.characterId !== signedContext.characterId ||
      exposure.placementId !== signedContext.placementId
    ) {
      throw Errors.badRequest("Character exposure does not match its signed context");
    }
    // 曝光 id 在 journey + Character + placement 内确定：重放（刷新后重新测得的
    // 可见比例不同）以首次记录为准，而不是撞上"同 id 不同内容"的冲突。
    const recorded = await prisma.analyticsEvent.findUnique({
      where: {
        sourceService_sourceEventId: {
          sourceService: "main",
          sourceEventId: `character_exposure:${exposure.exposureId}`,
        },
      },
    });
    if (recorded) return ok({ event: recorded });
    const authority = await prisma.character.findFirst({
      where: {
        AND: [
          publicCharacterAudienceWhere,
          { id: signedContext.characterId },
        ],
      },
      select: { id: true },
    });
    if (!authority) throw Errors.notFound("Live Character not found");
    const release = await prisma.characterRelease.findFirst({
      where: {
        id: signedContext.characterReleaseId,
        characterContentVersionId: signedContext.characterContentVersionId,
        status: "published",
      },
    });
    if (!release) throw Errors.conflict("Signed Character Release attribution is no longer valid");
    const contentVersion = await prisma.characterContentVersion.findUnique({
      where: { id: signedContext.characterContentVersionId },
      select: { id: true, characterId: true },
    });
    if (!contentVersion || contentVersion.characterId !== authority.id) {
      throw Errors.conflict("Character Release attribution is inconsistent");
    }
    const payload = characterExposureRecordedV2Schema.parse({
      exposureId: exposure.exposureId,
      eventType: exposure.eventType,
      parentExposureId: exposure.parentExposureId,
      journeyId: exposure.journeyId,
      characterId: exposure.characterId,
      placementId: exposure.placementId,
      visibleRatio: exposure.visibleRatio,
      visibleDurationMs: exposure.visibleDurationMs,
      userId: ctx.userId ?? null,
      anonymousId: ctx.userId ? null : (ctx.anonymousId ?? null),
      characterContentVersionId: contentVersion.id,
      characterReleaseId: release.id,
    });
    const event = await prisma.$transaction((tx) => appendCanonicalMetricEvent(tx, {
      sourceEventId: `character_exposure:${payload.exposureId}`,
      eventType: METRIC_PRODUCT_EVENTS.characterExposureRecorded,
      occurredAt: new Date(),
      userId: payload.userId,
      anonymousId: payload.anonymousId,
      trustClass: "typed_client",
      context: {
        servingVersion: signedContext.servingVersion,
        exposureContextVersion: signedContext.version,
      },
      payload,
    }));
    return ok({ event });
  }
  const event = await trackEvent(body.name, body.props, ctx);
  return ok({ event });
}

async function duplicateCharacter(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const duplicate = await duplicateCharacterForUser({
    userId: user.id,
    characterId: id,
  });
  return ok({ character: duplicate });
}

async function updateCharacter(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  const body = z
    .object({
      name: z.string().min(1).max(80).optional(),
      description: z.string().min(1).max(1_500).optional(),
      visibility: z.enum(CHARACTER_VISIBILITY).optional(),
    })
    .parse(await jsonBody(request));
  await updateCharacterForUser({
    userId: user.id,
    characterId: id,
    patch: body,
  });
  return getCharacter(request, id);
}

async function archiveCharacter(request: Request, id: string) {
  const ctx = await getAuthCtx(request);
  const user = requireUser(ctx);
  requireAgeGate(ctx);
  requireAgeVerified(ctx);
  await prisma.$transaction(async (tx) => {
    await lockCharacterGenerationAuthority(tx, id);
    const character = await tx.character.findFirst({
      where: { id, creatorId: user.id },
      select: { id: true, imageAssetId: true, status: true },
    });
    if (!character) return false;
    if (character.status === "archived") return false;
    const activeGeneration = await tx.generationJob.findFirst({
      where: {
        characterId: character.id,
        status: { in: activeGenerationStatuses() },
      },
      select: { id: true, status: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    if (activeGeneration) {
      throw Errors.conflict(
        "Character cannot be archived while image or video generation is active",
        {
          characterId: character.id,
          generationJobId: activeGeneration.id,
          generationStatus: activeGeneration.status,
        },
      );
    }
    if (character.imageAssetId) {
      await lockMediaAssetAuthority(tx, character.imageAssetId);
    }
    const serving = await tx.characterServing.findUnique({
      where: { characterId: character.id },
    });
    if (serving) {
      await transitionCharacterServing(tx, {
        servingId: serving.id,
        to: "retired",
        expectedVersion: serving.version,
        data: { currentReleaseId: null },
      });
    }
    await tx.characterSubmission.updateMany({
      where: { characterId: character.id, status: "pending" },
      data: {
        status: "rejected",
        reviewReason: "character_archived",
        reviewedAt: new Date(),
      },
    });
    await tx.character.update({
      where: { id: character.id },
      data: {
        status: "archived",
        deletedAt: new Date(),
        imageAssetId: null,
      },
    });
    const activeProjects = await tx.characterProject.findMany({
      where: {
        characterId: character.id,
        activeKey: { not: null },
      },
      select: { id: true },
    });
    for (const project of activeProjects) {
      await tx.characterProject.update({
        where: { id: project.id },
        data: { activeKey: null, version: { increment: 1 } },
      });
    }
    return true;
  });
  return ok({ archived: true });
}

function hasPublicListReleaseManifestAuthority(
  character: CharacterWithPublicRelations,
) {
  const currentRelease = character.serving?.currentRelease ?? null;
  if (!currentRelease) return false;
  return currentRelease.legacy ||
    parseCharacterReleaseAssetManifest(
      currentRelease.releasePlacementManifest,
    ) !== null;
}

async function characterDetailDTO(
  character: CharacterWithPublicRelations,
  viewerId?: string | null,
) {
  const base = characterDTO(character, viewerId);
  const currentRelease = character.serving?.currentRelease ?? null;
  if (
    !currentRelease ||
    currentRelease.legacy ||
    currentRelease.status !== "published" ||
    character.serving?.state !== "live"
  ) {
    return {
      ...base,
      currentReleaseId: currentRelease?.id ?? null,
      heroImage: base.image,
      heroThumbnailUrl: base.thumbnailUrl,
      heroImageAssetId: base.imageAssetId,
      imageAuthority: {
        source: currentRelease?.legacy
          ? "legacy_projection"
          : "character_projection",
        releaseId: currentRelease?.id ?? null,
      },
    };
  }

  const assetPack = await resolvePublicCharacterReleaseAssetPack(prisma, {
    characterId: character.id,
    imageAssetId: character.imageAssetId,
    releasePlacementManifest: currentRelease.releasePlacementManifest,
  });
  if (!assetPack) throw Errors.notFound("Character not found");
  const heroImage = assetPack.hero.storageKey
    ? mediaViewUrl(assetPack.hero)
    : mediaDisplayUrl(assetPack.hero);
  return {
    ...base,
    currentReleaseId: currentRelease.id,
    heroImage,
    heroThumbnailUrl: assetPack.hero.thumbnailUrl && !isExternalMediaUrl(assetPack.hero.thumbnailUrl) ? assetPack.hero.thumbnailUrl : heroImage,
    heroImageAssetId: assetPack.hero.id,
    imageAuthority: {
      source: "release",
      releaseId: currentRelease.id,
    },
  };
}

function userDTO(user: {
  id: string;
  email: string;
  displayName: string | null;
  name: string | null;
  image: string | null;
  role: string;
  status: string;
  createdAt: Date;
}) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName ?? user.name,
    image: user.image,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
  };
}

function mediaDTO(asset: {
  id: string;
  ownerId?: string;
  sourceJobId?: string | null;
  characterId?: string | null;
  type: string;
  url: string;
  thumbnailUrl: string | null;
  storageKey?: string | null;
  contentType?: string | null;
  width?: number | null;
  height?: number | null;
  prompt: string | null;
  visibility: string;
  safetyStatus: string;
  metadata?: Prisma.JsonValue;
  liked: boolean;
  createdAt: Date;
  character?: { name: string } | null;
  sourceJob?: {
    characterId?: string | null;
    sourceType: string;
    sourceId: string | null;
    sourceMeta?: Prisma.JsonValue | null;
  } | null;
}, options: {
  intentFeedbackOwnerId?: string;
  editableCharacterIds?: ReadonlySet<string>;
  imageEditModelIds?: readonly string[];
} = {}) {
  const displayUrl = asset.storageKey ? mediaViewUrl(asset) : mediaDisplayUrl(asset);
  const metadata = jsonRecord(asset.metadata);
  const quality = jsonRecord(metadata.quality);
  const visualProfileVersion =
    numberFromRecord(metadata, "visualProfileVersion") ??
    numberFromRecord(quality, "visualProfileVersion");
  const characterId = asset.characterId ?? null;
  const ownsIntent = Boolean(options.intentFeedbackOwnerId && options.intentFeedbackOwnerId === asset.ownerId);
  const { intentFeedback: _intent, intentFeedbackHistory: _history, ...publicQuality } = quality;
  return {
    id: asset.id,
    characterId,
    // Lets the gallery title a card by who is in it instead of "Generated image".
    ...(asset.character?.name ? { characterName: asset.character.name } : {}),
    canEditIdentity: Boolean(characterId && options.editableCharacterIds?.has(characterId)),
    intentFeedbackAvailable: Boolean(ownsIntent && (asset.type === "image" || asset.type === "video") && (asset.sourceJobId || (asset.type === "video" && metadata.source === "video_sequence" && typeof metadata.sequenceId === "string"))),
    intentFeedback: ownsIntent ? mediaIntentFeedbackProjection(quality.intentFeedback) : null,
    imageEditModelIds: options.imageEditModelIds ?? [],
    enhanceEligible: isEnhanceEligible(asset),
    enhancement: asset.sourceJob?.sourceType === "media_enhance"
      ? { sourceMediaId: stringFromRecord(jsonRecord(asset.sourceJob.sourceMeta), "sourceMediaId"), scale: 2 }
      : null,
    type: asset.type,
    url: displayUrl,
    thumbnailUrl: mediaGridUrl(asset, asset.storageKey || (asset.thumbnailUrl && isExternalMediaUrl(asset.thumbnailUrl)) ? displayUrl : (asset.thumbnailUrl ?? displayUrl)),
    prompt: asset.prompt,
    visibility: asset.visibility,
    safetyStatus: asset.safetyStatus,
    liked: asset.liked,
    contentType: asset.contentType ?? null,
    width: asset.width ?? null,
    height: asset.height ?? null,
    visualProfileId:
      stringFromRecord(metadata, "visualProfileId") ?? stringFromRecord(quality, "visualProfileId") ?? null,
    visualProfileVersion: visualProfileVersion ?? null,
    identity: {
      selectedAsCharacterImage: booleanFromRecord(quality, "selectedAsCharacterImage", false),
      addedToReferences: booleanFromRecord(quality, "addedToReferences", false),
    },
    quality: Object.keys(publicQuality).length > 0 ? publicQuality : null,
    isSynthetic: isSyntheticMediaAsset(asset.metadata),
    provenance: mediaProvenanceDTO(asset.sourceJob),
    createdAt: asset.createdAt,
  };
}

function mediaProvenanceDTO(sourceJob?: {
  sourceType: string;
  sourceId: string | null;
  sourceMeta?: Prisma.JsonValue | null;
} | null) {
  if (!sourceJob || sourceJob.sourceType === "generator") return null;
  const meta = jsonRecord(sourceJob.sourceMeta);

  if (sourceJob.sourceType === "feed_remix") {
    const feedItemId = stringFromRecord(meta, "feedItemId");
    const sourceCharacterId = stringFromRecord(meta, "sourceCharacterId");
    const sourceCharacterName = stringFromRecord(meta, "sourceCharacterName");
    return {
      sourceType: sourceJob.sourceType,
      sourceId: sourceJob.sourceId,
      label: "Remixed from Feed",
      feedItemId: feedItemId ?? null,
      sourceCharacterId: sourceCharacterId ?? null,
      sourceCharacterName: sourceCharacterName ?? null,
      href: feedItemId ? `/feed?item=${encodeURIComponent(feedItemId)}` : null,
    };
  }

  if (sourceJob.sourceType === "comic_remix") {
    const comicId = stringFromRecord(meta, "comicId");
    return { sourceType: sourceJob.sourceType, sourceId: sourceJob.sourceId,
      label: "Remixed from Comic", comicId: comicId ?? null,
      comicVersion: typeof meta.comicVersion === "number" ? meta.comicVersion : null,
      comicPageId: stringFromRecord(meta, "comicPageId") ?? null,
      href: comicId ? `/comics/${encodeURIComponent(comicId)}` : null };
  }

  if (sourceJob.sourceType === "media_variation") {
    return {
      sourceType: sourceJob.sourceType,
      sourceId: sourceJob.sourceId,
      label: "Variation",
      sourceMediaId: stringFromRecord(meta, "sourceMediaId") ?? null,
      href: null,
    };
  }

  if (sourceJob.sourceType === "chat_image" || sourceJob.sourceType === "chat_handoff" || sourceJob.sourceType === "chat_video") {
    return {
      sourceType: sourceJob.sourceType,
      sourceId: sourceJob.sourceId,
      label: "From chat",
      chatSessionId: stringFromRecord(meta, "sessionId") ?? null,
      href: null,
    };
  }

  if (sourceJob.sourceType === "video_sequence_scene") {
    const ordinal = numberFromRecord(meta, "ordinal");
    return {
      sourceType: sourceJob.sourceType,
      sourceId: sourceJob.sourceId,
      label: ordinal === undefined ? "Video scene" : `Video scene ${ordinal + 1}`,
      href: null,
    };
  }

  return {
    sourceType: sourceJob.sourceType,
    sourceId: sourceJob.sourceId,
    label: "Generated source",
    href: null,
  };
}

async function generationJobResponse(job: GenerationJobWithRelations) {
  const [projected] = await readGenerationJobs([job]);
  const sourceJob = {
    sourceType: job.sourceType,
    sourceId: job.sourceId,
    sourceMeta: job.sourceMeta,
  };
  return {
    job: projected!,
    assets: job.assets.map((asset) => mediaDTO({ ...asset, sourceJob }, { intentFeedbackOwnerId: job.userId })),
    events: job.events.map((event) => ({
      id: event.id,
      type: event.type,
      message: event.message,
      metadata: event.metadata,
      createdAt: event.createdAt,
    })),
    cost: projected!.cost,
  };
}

function parseRequestCookies(request: Request) {
  const header = request.headers.get("cookie");
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name) cookies.set(name, decodeURIComponent(value.join("=")));
  }
  return cookies;
}

function suggestRoutes(query: string, limit: number): SearchRouteSuggestion[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return [];

  const querySlug = slugify(query);
  const queryTerms = normalizedQuery.split(/\s+/).filter(Boolean);
  return ourdreamRoutePaths
    .filter(
      (routePath) =>
        isSearchableRouteSuggestionPath(routePath) &&
        isPublicRouteDiscoverable(routePath),
    )
    .map((routePath) => getOurdreamRoute(routePath))
    .filter((route): route is OurdreamRoute => Boolean(route))
    .map((route) => ({
      route,
      score: scoreRouteSuggestion(route, normalizedQuery, querySlug, queryTerms),
    }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return left.route.title.localeCompare(right.route.title);
    })
    .slice(0, limit)
    .map(({ route }) => ({
      description: route.description,
      href: route.path,
      template: route.template,
      title: route.title,
    }));
}

function isSearchableRouteSuggestionPath(routePath: string) {
  return (
    routePath === "/ai-girl" ||
    routePath === "/ai-girlfriend" ||
    routePath === "/ai-boyfriend" ||
    routePath === "/ai-instructions" ||
    routePath === "/free-ai-girlfriend" ||
    routePath === "/games" ||
    routePath === "/generate" ||
    routePath === "/nude-ai" ||
    routePath === "/resources-hub" ||
    routePath === "/romantasy" ||
    routePath === "/type" ||
    routePath === "/videos" ||
    routePath.startsWith("/ai-girlfriend/") ||
    routePath.startsWith("/comparison/") ||
    routePath.startsWith("/generate/") ||
    routePath.startsWith("/generator/") ||
    routePath.startsWith("/guides/") ||
    routePath.startsWith("/sex-chat/") ||
    routePath.startsWith("/type/") ||
    routePath.startsWith("/videos/") ||
    routePath.includes("alternatives")
  );
}

function scoreRouteSuggestion(
  route: OurdreamRoute,
  normalizedQuery: string,
  querySlug: string,
  queryTerms: string[],
) {
  const normalizedTitle = normalizeSearchText(route.title);
  const normalizedDescription = normalizeSearchText(route.description);
  const normalizedPath = normalizeSearchText(route.path.replaceAll("/", " "));
  const routeSlug = slugify(route.path);
  const searchableText = `${normalizedTitle} ${normalizedPath} ${normalizedDescription}`;

  if (normalizedTitle === normalizedQuery) return 120;
  if (normalizedTitle.startsWith(normalizedQuery)) return 100;
  if (normalizedTitle.includes(normalizedQuery)) return 90;
  if (querySlug && routeSlug.includes(querySlug)) return 85;
  if (queryTerms.every((term) => searchableText.includes(term))) return 70;
  if (normalizedDescription.includes(normalizedQuery)) return 55;
  return 0;
}

function normalizeSearchText(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function stringControl(
  controls: Record<string, unknown>,
  key: string,
  fallback: string,
) {
  const value = controls[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function intParam(value: string | null) {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function encodeCursor(value: number) {
  return Buffer.from(String(value), "utf8").toString("base64url");
}

function decodeCursor(value: string | null) {
  if (!value) return 0;
  const decoded = Number.parseInt(Buffer.from(value, "base64url").toString("utf8"), 10);
  return Number.isFinite(decoded) && decoded >= 0 ? decoded : 0;
}

async function findPublicReadableMediaAsset(id: string) {
  const media = await prisma.mediaAsset.findFirst({
    where: {
      AND: [
        publicReadableMediaAssetWhere,
        { id },
      ],
    },
  });
  if (media && evaluateMediaAssetCustomerPublishability({ metadata: media.metadata }).publishable) return media;
  // A verified campaign exposes its artwork only while the exact placement is live.
  return (await resolveCommunityCampaignPlacements(prisma, 1, id))[0]?.mediaAsset ?? null;
}

async function assertReadableMediaAsset(id: string, userId: string) {
  const media = await prisma.mediaAsset.findFirst({
    where: {
      id,
      deletedAt: null,
      OR: [
        ...(isReusablePlatformAssetWhere(userId).OR ?? []),
        publicReadableMediaAssetWhere,
      ],
    },
  }) ?? await findPublicReadableMediaAsset(id);
  if (
    !media ||
    !isMediaAssetOperationalForAuthority(media.metadata)
  ) {
    throw Errors.notFound("Media not found");
  }
  return media;
}

async function assertIdentityImageMediaForCharacterInTx(
  tx: Prisma.TransactionClient,
  id: string,
  userId: string,
  characterId: string,
  options: { readonly allowUnassigned: boolean },
) {
  const asset = await assertIdentityImageMedia(id, userId, tx);
  if (
    asset.characterId !== characterId &&
    !(options.allowUnassigned && asset.characterId === null)
  ) {
    throw Errors.conflict(
      "Media already belongs to another Character. Clone it before using it for a different Character.",
      {
        mediaAssetId: asset.id,
        mediaCharacterId: asset.characterId,
        targetCharacterId: characterId,
      },
    );
  }
  return asset;
}

function assertPublicCollectionMediaAsset(asset: {
  id: string;
  type: string;
  url: string;
  deletedAt: Date | null;
  safetyStatus: string;
  metadata: Prisma.JsonValue;
}) {
  assertNonSyntheticMediaAsset(
    asset,
    "Synthetic media cannot be published in a public collection",
  );
  if (
    asset.deletedAt !== null ||
    !["image", "video"].includes(asset.type) ||
    !asset.url.trim() ||
    asset.safetyStatus !== "passed" ||
    !isMediaAssetOperationalForAuthority(asset.metadata)
  ) {
    throw Errors.badRequest(
      "Public collections require available, reviewed media",
      { mediaAssetId: asset.id },
    );
  }
}

async function assertIdentityTargetCharacter(characterId: string | null | undefined, userId: string) {
  if (!characterId) throw Errors.badRequest("Choose a character for this identity action");
  const character = await prisma.character.findFirst({
    where: { id: characterId, creatorId: userId, deletedAt: null },
  });
  if (!character) throw Errors.notFound("Owned character not found");
  return character;
}

async function assertIdentityTargetCharacterInTx(
  tx: Prisma.TransactionClient,
  characterId: string,
  userId: string,
) {
  const character = await tx.character.findFirst({
    where: { id: characterId, creatorId: userId, deletedAt: null },
  });
  if (!character) throw Errors.notFound("Owned character not found");
  return character;
}

async function assertCharacterDisplayImageMutable(
  tx: Prisma.TransactionClient,
  characterId: string,
) {
  const serving = await tx.characterServing.findUnique({
    where: { characterId },
    select: { currentReleaseId: true },
  });
  if (serving?.currentReleaseId) {
    throw Errors.conflict(
      "Release-managed Character display images must change through Character Assets and Release",
      {
        currentReleaseId: serving.currentReleaseId,
        deepLink: `/admin/characters/${characterId}?tab=assets`,
      },
    );
  }
  await assertCharacterIdentityAuthorityMutable(tx, characterId);
}

async function requireActiveVisualProfileInTx(
  tx: Prisma.TransactionClient,
  characterId: string,
) {
  const active = await tx.characterVisualProfile.findFirst({
    where: { characterId, status: "active" },
    orderBy: { version: "desc" },
  });
  if (!active) {
    throw Errors.conflict(
      "Establish a Character identity anchor before saving reusable Looks",
    );
  }
  if (jsonStringArray(active.anchorAssetIds).length === 0) {
    throw Errors.conflict(
      "Establish a Character identity anchor before saving reusable Looks",
    );
  }
  return active;
}

type CharacterLookDTOInput = {
  id: string;
  characterId: string;
  visualProfileId: string;
  ownerId: string;
  label: string;
  appearanceDelta: Prisma.JsonValue;
  referenceAssetId: string | null;
  status: string;
  rebasedFromLookId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function characterLookDTO(look: CharacterLookDTOInput) {
  return {
    id: look.id,
    characterId: look.characterId,
    visualProfileId: look.visualProfileId,
    ownerId: look.ownerId,
    label: look.label,
    appearanceDelta: look.appearanceDelta,
    referenceAssetId: look.referenceAssetId,
    status: look.status,
    rebasedFromLookId: look.rebasedFromLookId,
    createdAt: look.createdAt,
    updatedAt: look.updatedAt,
  };
}

function referenceSetRevisionDTO(revision: ReferenceSetWithReferences) {
  return {
    id: revision.id,
    visualProfileId: revision.visualProfileId,
    revision: revision.revision,
    status: revision.status,
    selectorVersion: revision.selectorVersion,
    createdFrom: revision.createdFrom,
    availableAtSnapshot: revision.availableAtSnapshot,
    references: referenceManifestFromRevision(revision),
    createdAt: revision.createdAt,
  };
}

function stringFromMediaDimensions(width: number | null, height: number | null) {
  if (!width || !height) return "4:5";
  const ratio = width / height;
  if (Math.abs(ratio - 1) < 0.08) return "1:1";
  if (ratio > 1.4) return "16:9";
  if (ratio < 0.62) return "9:16";
  if (ratio < 0.82) return "4:5";
  return "3:4";
}

function variationScenePrompt(
  prompt: string | null | undefined,
  editInstruction?: string | null,
) {
  const clean = cleanPromptText(prompt, 1_200);
  const requested = /Requested scene:\s*([^.]*)/i.exec(clean)?.[1]?.trim();
  const scene = requested && requested.length > 0 ? requested : clean;
  const safeScene =
    scene && !/Locked identity:|Character:|Subject:/i.test(scene)
      ? scene
      : "the selected image composition, pose, outfit, lighting, and mood";
  const edit = cleanPromptText(editInstruction, 1_200);
  if (edit) {
    return clampPrompt(
      [
        "Edit the selected source image",
        `Requested edit: ${edit}`,
        "Preserve the same character identity and every source detail that the requested edit does not change",
        `Source context: ${safeScene}`,
      ].join(". "),
      1_600,
    );
  }
  return clampPrompt(`More like this image: ${safeScene}`, 900);
}

async function currentAgeVerificationStatus(userId: string) {
  const latest = await prisma.ageVerification.findFirst({
    where: { userId },
    orderBy: { createdAt: "desc" },
  });
  return latest?.status ?? "not_required";
}

function signedUrlTtlSeconds() {
  const configured = Number.parseInt(
    process.env.SIGNED_URL_TTL_SECONDS ?? process.env.SIGNED_URL_TTL ?? "900",
    10,
  );
  return Number.isFinite(configured) && configured > 0 ? configured : 900;
}

async function generationCost(mode: "image" | "video", outputCount: number, multiplier = 1) {
  return generationCostDreamcoins(mode, outputCount, multiplier);
}

function profileConfigDTO(profile: {
  id: string;
  profileKey: string;
  label: string;
  mode: string;
  allowedOrientations: Prisma.JsonValue;
  defaultWidth: number;
  defaultHeight: number;
  costMultiplier: number;
  requiredEntitlement: string | null;
  maxCount: number;
  rolloutPercent: number;
  version: number;
}) {
  return {
    id: profile.profileKey,
    label: profile.label,
    profileId: profile.profileKey,
    rowId: profile.id,
    version: profile.version,
    mode: profile.mode,
    orientations: supportedProfileOrientations(profile.allowedOrientations),
    defaultWidth: profile.defaultWidth,
    defaultHeight: profile.defaultHeight,
    costMultiplier: profile.costMultiplier,
    entitlement: profile.requiredEntitlement,
    maxCount: profile.maxCount,
    rolloutPercent: profile.rolloutPercent,
  };
}

function recipeConfigDTO(recipe: {
  id: string;
  recipeKey: string;
  label: string;
  mode: string;
  useCase: string;
  version: number;
}) {
  return {
    id: recipe.recipeKey,
    rowId: recipe.id,
    label: recipe.label,
    mode: recipe.mode,
    useCase: recipe.useCase,
    version: recipe.version,
  };
}

async function readPreferences(userId: string) {
  const preferences = await prisma.userPreferences.findUnique({
    where: { userId },
  });
  return preferences ?? {
    userId,
    locale: "en",
    mutedTags: [],
    safeModeFlags: {},
    notificationSettings: {},
    updatedAt: null,
  };
}

function referralCode(userId: string) {
  return `DREAM-${userId.slice(-8).toUpperCase()}`;
}
