import { Prisma, PrismaClient } from "@prisma/client";
import {
  compileCharacterSoul,
  minimaxH3VideoProductionRecipe,
  redgraftLtx25VideoProductionRecipe,
} from "@idream/shared";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { categoryFilters } from "../src/lib/ourdream-data";
import { createPrismaClientOptions } from "../src/server/lib/prisma-adapter";
import {
  PRODUCTION_H3_VIDEO_PROFILE,
  PRODUCTION_REDGRAFT_LTX25_VIDEO_PROFILE,
} from "../src/server/modules/generation/production-video-profile";
import {
  safetyDocuments,
  safetyDocumentVersion,
} from "../src/lib/ourdream-safety-data";
import {
  officialCharacterSeeds,
  officialFeedbackItems,
  resolveOfficialColdStartPersonaWrite,
} from "../src/lib/official-cold-start-content";
import { ensureOfficialEditorialCatalogQualification } from "../src/server/modules/ourdream/public-catalog-qualification";
import { materializeOfficialCoverSource } from "../src/server/modules/ourdream/official-cover-source";
import { readBundledEditorialImage, persistBundledEditorialImage } from "../src/server/lib/bundled-editorial-image";
import { createBlobStore } from "../src/server/providers/blob/factory";

process.env.DB_PROVIDER ??= "postgresql";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5433/idream";

const prisma = new PrismaClient(createPrismaClientOptions());

const SYSTEM_USER_ID = "seed-system-creator";
const ADMIN_USER_ID = "seed-admin-user";
const DEV_USER_ID = "seed-dev-user";
const CHAT_PROBE_USER_ID = "seed-chat-probe-user";
const SUPPORT_USER_ID = "seed-support-user";
const OPS_USER_ID = "seed-ops-user";
const ANALYST_USER_ID = "seed-analyst-user";
const COMFYUI_MODEL_ROOT =
  process.env.COMFYUI_MODEL_ROOT ?? "/Users/kk/ComfyUI-Shared/models";
const QWEN21_TEXT_ENCODER_PATH = path.join(
  COMFYUI_MODEL_ROOT,
  "text_encoders",
  "qwen3vl_8b_int8_convrot.safetensors",
);
const QWEN21_TEXT_ENCODER_CONFIG = {
  textEncoderPath: QWEN21_TEXT_ENCODER_PATH,
  textEncoderSha256: "8bfd0f6e12abf2d2d697ecc888e5e90b0d6741d6708f05799f53afa560452e8f",
  textEncoderRepository: "Comfy-Org/Qwen-Image-2.1",
  textEncoderRevision: "cb504a4090723e43f17ad01cec0359490e2de613",
  textEncoderPrecision: "int8_convrot",
  textEncoderDevice: "cpu",
};
const QWEN21_IMAGE_MODEL_PATH = path.join(COMFYUI_MODEL_ROOT, "diffusion_models", "chatrlabs_omni_qw21_step90000_int8_convrot.safetensors");
const QWEN21_IMAGE_MODEL_CONFIG = {
  baseModel: "Qwen-Image 2.1",
  civitaiModelId: 3034876,
  civitaiVersionId: 3448331,
  civitaiFileId: 3352482,
  diffusionModelPath: QWEN21_IMAGE_MODEL_PATH,
  diffusionModelSha256: "90ad49ec21d9477f8ae4f976ba9a9a5d97b8c4248b813eae2cc214a2f50f490e",
  // Merged into the resident BF16 weights at load (IDreamQwen21ResidentWeights).
  turboLora: {
    path: path.join(COMFYUI_MODEL_ROOT, "loras", "chatrlabs-omni-turbo-8step-fp32.safetensors"),
    sha256: "77e8863bed85e7baebd31e242810a708e11071674e42b7c21b0ff9c88cd94b43",
    repository: "chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1",
    rank: 64,
    strength: 1,
    merged: true,
  },
  ...QWEN21_TEXT_ENCODER_CONFIG,
  textEncoderDevice: "mps",
  conditioningPasses: 1,
  vaePath: path.join(COMFYUI_MODEL_ROOT, "vae", "texture_fix_vae_for_qwen_image_2.1_bf16.safetensors"),
  vaeSha256: "36f56608b02077a50a08ea3dbcdb88351298ceba49948f41f9f87186378e6908",
  vaeTemporalPadding: "torch_cat",
  precisionPolicy: "int8_bf16_resident_mps_merged_lora",
};

// One checkpoint serves every image route; workflow slots retain their task semantics.
function qwen21ImageRunnerConfig(workflowKey: string, apiModelId: string, workflowVersion: number) {
  return {
    ...QWEN21_IMAGE_MODEL_CONFIG, apiModelId, workflowVersion,
    workflowPath: fileURLToPath(new URL(`../../gen/workflows/${workflowKey}.json`, import.meta.url)),
  };
}
const QWEN21_IMAGE_RUNNER_CONFIG = {
  ...qwen21ImageRunnerConfig("redcraft-qw21t", "redcraft-qw21t", 5),
  // Native EasyCache in the v5 descriptor (2026-12-12-omni-step-cache-default.sql).
  stepCache: { node: "EasyCache", reuseThreshold: 0.2, startPercent: 0.15, endPercent: 0.95 },
  publicSelection: { surface: "generator_image_edit" },
  capabilities: { textToImage: true, stableSeed: true, referenceImages: true, initImage: true, lora: false },
};

// Explicit-only fast preview: same checkpoint, merged four-step Turbo LoRA, text only.
const QWEN21_FAST_PREVIEW_RUNNER_CONFIG = {
  ...qwen21ImageRunnerConfig("omni-qw21-turbo4", "omni-qw21-turbo4", 1),
  turboLora: {
    ...QWEN21_IMAGE_MODEL_CONFIG.turboLora,
    path: path.join(COMFYUI_MODEL_ROOT, "loras", "chatrlabs-omni-turbo-4step-fp32.safetensors"),
    sha256: "9d46f2cfcf01d6980017b72e2ea11ab6ca937cd9495cb9185665e352fba543fc",
  },
  publicSelection: { explicitOnly: true },
  capabilities: { textToImage: true, stableSeed: true, referenceImages: false, initImage: false, lora: false },
};

const sensitiveTags = new Set(["teen", "bdsm", "virgin"]);

const communityCollections = [
  {
    id: "seed-collection-slow-burn-favorites",
    name: "Slow Burn Favorites",
    characterIds: ["melissa-burke", "sarah-mercer", "raya-reyes", "emily-coming-home"],
  },
  {
    id: "seed-collection-high-drama",
    name: "High Drama Roleplay",
    characterIds: ["truth-confessional", "truth-stepmother", "eleanor-dawn", "bailey-price"],
  },
  {
    id: "seed-collection-fantasy-escapes",
    name: "Fantasy Escapes",
    characterIds: ["summoned-world", "lola-moonstruck", "diana-weird-girl", "kennedy-graham"],
  },
] as const;

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function parseAge(value: string) {
  const age = Number.parseInt(value, 10);
  return Number.isFinite(age) && age >= 18 ? age : 18;
}

function inputJsonObject(value: unknown): Prisma.InputJsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Prisma.InputJsonObject)
    : {};
}

function nonBlankJsonString(value: unknown) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function tagCategory(label: string) {
  const slug = slugify(label);

  if (["asian", "latina"].includes(slug)) return "ethnicity";
  if (["blonde", "redhead"].includes(slug)) return "hair";
  if (["busty", "athletic", "thick"].includes(slug)) return "body";
  if (["submissive", "dominant", "bdsm", "romantic", "slow-burn"].includes(slug)) {
    return "relationship";
  }
  if (["vampire", "cosplay", "elf", "demon"].includes(slug)) return "theme";
  return "theme";
}

function inferredTagSlugs(card: (typeof officialCharacterSeeds)[number]) {
  const haystack = `${card.title} ${card.description}`.toLowerCase();
  return categoryFilters
    .filter((label) => label !== "All")
    .map(slugify)
    .filter((slug) => haystack.includes(slug.replace(/-/g, " ")));
}

async function seedUsers() {
  await prisma.user.upsert({
    where: { id: SYSTEM_USER_ID },
    update: { dataClass: "internal" },
    create: {
      id: SYSTEM_USER_ID,
      email: "system@idream.local",
      emailVerified: true,
      displayName: "System Creator",
      role: "admin",
      dataClass: "internal",
    },
  });

  await prisma.user.upsert({
    where: { id: ADMIN_USER_ID },
    update: { dataClass: "internal" },
    create: {
      id: ADMIN_USER_ID,
      email: "admin@idream.local",
      emailVerified: true,
      displayName: "Admin",
      role: "admin",
      dataClass: "internal",
    },
  });

  await prisma.user.upsert({
    where: { id: DEV_USER_ID },
    update: { dataClass: "internal" },
    create: {
      id: DEV_USER_ID,
      email: "user@idream.local",
      emailVerified: true,
      displayName: "Dev User",
      role: "user",
      dataClass: "internal",
    },
  });

  await prisma.user.upsert({
    where: { id: CHAT_PROBE_USER_ID },
    update: {
      role: "user",
      status: "active",
      dataClass: "audit",
      deletedAt: null,
    },
    create: {
      id: CHAT_PROBE_USER_ID,
      email: "chat-probe@idream.local",
      emailVerified: true,
      displayName: "Chat Launch Probe",
      role: "user",
      status: "active",
      dataClass: "audit",
    },
  });

  // The launch chat-service probe has a dedicated audit actor. It is never a
  // dev-login account and never shares a customer/developer conversation.
  // Keep its eligibility deterministic so a fresh seed can exercise the full
  // create → send → stream → read path instead of stopping at the age gate.
  await prisma.ageGateAcceptance.upsert({
    where: { id: "seed-chat-probe-user-age-gate" },
    update: {
      userId: CHAT_PROBE_USER_ID,
      sourcePath: "/launch-probe",
      policyVersion: "seed-v1",
    },
    create: {
      id: "seed-chat-probe-user-age-gate",
      userId: CHAT_PROBE_USER_ID,
      sourcePath: "/launch-probe",
      policyVersion: "seed-v1",
    },
  });

  // Live probes are operational checks, not customer consumption. Without this
  // entitlement, the deterministic probe user reaches the daily message cap
  // after repeated health checks and turns a healthy service red.
  await prisma.entitlement.upsert({
    where: { userId_key: { userId: CHAT_PROBE_USER_ID, key: "unlimited_messages" } },
    update: { value: true, source: "manual", expiresAt: null },
    create: {
      id: "seed-chat-probe-user-unlimited-messages",
      userId: CHAT_PROBE_USER_ID,
      key: "unlimited_messages",
      value: true,
      source: "manual",
    },
  });

  await prisma.user.upsert({
    where: { id: SUPPORT_USER_ID },
    update: { dataClass: "internal" },
    create: {
      id: SUPPORT_USER_ID,
      email: "support@idream.local",
      emailVerified: true,
      displayName: "Support",
      role: "support",
      dataClass: "internal",
    },
  });

  await prisma.user.upsert({
    where: { id: OPS_USER_ID },
    update: { dataClass: "internal" },
    create: {
      id: OPS_USER_ID,
      email: "ops@idream.local",
      emailVerified: true,
      displayName: "Ops",
      role: "ops",
      dataClass: "internal",
    },
  });

  await prisma.user.upsert({
    where: { id: ANALYST_USER_ID },
    update: { dataClass: "internal" },
    create: {
      id: ANALYST_USER_ID,
      email: "analyst@idream.local",
      emailVerified: true,
      displayName: "Analyst",
      role: "analyst",
      dataClass: "internal",
    },
  });

  await prisma.dreamcoinLedger.upsert({
    where: { id: "seed-admin-signup-bonus" },
    update: {},
    create: {
      id: "seed-admin-signup-bonus",
      userId: ADMIN_USER_ID,
      delta: 1_000,
      balanceAfter: 1_000,
      reason: "signup_bonus",
      sourceId: "seed",
    },
  });

  await prisma.dreamcoinLedger.upsert({
    where: { id: "seed-user-signup-bonus" },
    update: {},
    create: {
      id: "seed-user-signup-bonus",
      userId: DEV_USER_ID,
      delta: 250,
      balanceAfter: 250,
      reason: "signup_bonus",
      sourceId: "seed",
    },
  });

}

async function seedTags() {
  for (const label of categoryFilters.filter((item) => item !== "All")) {
    const slug = slugify(label);

    await prisma.tag.upsert({
      where: { slug },
      update: {
        label,
        category: tagCategory(label),
        isSensitive: sensitiveTags.has(slug),
        isMutedByDefault: slug === "teen",
      },
      create: {
        slug,
        label,
        category: tagCategory(label),
        isSensitive: sensitiveTags.has(slug),
        isMutedByDefault: slug === "teen",
      },
    });
  }
}

async function seedCharacters(
  cards: readonly (typeof officialCharacterSeeds)[number][] = officialCharacterSeeds,
) {
  const blob = createBlobStore();
  for (const card of cards) {
    const mediaAssetId = `seed-image-${card.id}`;
    const age = parseAge(card.age);
    const tags = inferredTagSlugs(card);
    const detailsMarkdown = card.detailsMarkdown.trim();
    const personaDetails: Prisma.InputJsonObject = {
      detailsMarkdown,
      firstMessage: card.firstMessage,
    };
    const seedAppearance: Prisma.InputJsonObject = {
      sourceImage: card.image,
      identityAnchor: card.identityAnchor,
      stableTraits: [...card.stableTraits],
    };
    const compiledSoul = compileCharacterSoul({
      name: card.title,
      age,
      gender: "female",
      characterPromise: card.description,
      detailsMarkdown,
    });
    if (!compiledSoul.ok) {
      throw new Error(
        `Official seed Soul failed to compile for ${card.id}: ${JSON.stringify(compiledSoul.diagnostics)}`,
      );
    }
    const systemPrompt = compiledSoul.snapshot.compiled.systemPrompt;
    const [existingAsset, existingCharacter] = await Promise.all([
      prisma.mediaAsset.findUnique({
        where: { id: mediaAssetId },
        select: { metadata: true, ownerId: true },
      }),
      prisma.character.findUnique({
        where: { id: card.id },
        select: {
          advancedDetails: true,
          appearance: true,
          serving: {
            select: {
              currentRelease: { select: { legacy: true } },
            },
          },
          systemPrompt: true,
        },
      }),
    ]);
    const existingMetadata = inputJsonObject(existingAsset?.metadata);
    const existingAdvancedDetails = inputJsonObject(
      existingCharacter?.advancedDetails,
    );
    const officialAppearance: Prisma.InputJsonObject = {
      ...inputJsonObject(existingCharacter?.appearance),
      ...seedAppearance,
    };
    const existingProvenance = inputJsonObject(
      existingAdvancedDetails.provenance,
    );
    const hasExistingStructuredPersona =
      [
        "detailsMarkdown",
        "firstMessage",
      ].every((key) =>
        Boolean(nonBlankJsonString(existingAdvancedDetails[key])),
      );
    const originalOwnerId =
      nonBlankJsonString(existingMetadata.originalOwnerId) ??
      nonBlankJsonString(existingProvenance.legacyCreatorId) ??
      (existingAsset?.ownerId && existingAsset.ownerId !== SYSTEM_USER_ID
        ? existingAsset.ownerId
        : null);
    const officialMetadata: Prisma.InputJsonObject = {
      ...existingMetadata,
      seedSource: "src/lib/official-cold-start-content.ts",
      originalCreator: card.originalCreator,
      ...(originalOwnerId ? { originalOwnerId } : {}),
      ownership: "platform_official",
    };
    const personaWrite = resolveOfficialColdStartPersonaWrite({
      currentReleaseLegacy:
        existingCharacter?.serving?.currentRelease?.legacy,
      seedAdvancedDetails: personaDetails,
      existingAdvancedDetails,
      compiledSystemPrompt: systemPrompt,
      existingSystemPrompt: existingCharacter?.systemPrompt,
      existingPersonaComplete: hasExistingStructuredPersona,
    });
    const officialAdvancedDetails: Prisma.InputJsonObject = {
      ...personaWrite.advancedDetails,
      provenance: {
        ...existingProvenance,
        seedSource: "src/lib/official-cold-start-content.ts",
        originalCreator: card.originalCreator,
        ownership: "platform_official",
      },
    };

    // Existing ownership and operational metadata are not seed-owned. New
    // official imports must own readable bytes before catalog qualification.
    if (!existingAsset) {
      const bundled = await readBundledEditorialImage(card.image);
      if (!bundled) throw new Error(`Official cover is missing or unreadable: ${card.id}`);
      const source = await persistBundledEditorialImage(mediaAssetId, bundled, blob);
      await prisma.mediaAsset.create({
        data: {
          id: mediaAssetId,
          ownerId: SYSTEM_USER_ID,
          type: "image",
          url: card.image,
          thumbnailUrl: card.image,
          ...source,
          prompt: card.description,
          visibility: "public_pack",
          safetyStatus: "passed",
          metadata: officialMetadata,
        },
      });
    }

    await prisma.character.upsert({
      where: { id: card.id },
      update: {
        creatorId: SYSTEM_USER_ID,
        style: card.style,
        appearance: officialAppearance,
        systemPrompt: personaWrite.systemPrompt,
        advancedDetails: officialAdvancedDetails,
      },
      create: {
        id: card.id,
        creatorId: SYSTEM_USER_ID,
        name: card.title,
        age,
        description: card.description,
        systemPrompt,
        visibility: "public",
        status: "approved",
        source: "official",
        style: card.style,
        gender: "female",
        imageAssetId: mediaAssetId,
        vivid: card.vivid ?? false,
        appearance: officialAppearance,
        advancedDetails: officialAdvancedDetails,
      },
    });
    const attachedAsset = await prisma.mediaAsset.updateMany({
      where: {
        id: mediaAssetId,
        OR: [{ characterId: null }, { characterId: card.id }],
      },
      data: { characterId: card.id },
    });
    if (attachedAsset.count !== 1) {
      throw new Error(
        `Official seed asset ${mediaAssetId} is already owned by another Character`,
      );
    }
    if (existingAsset) {
      // An interrupted seed may have left the original asset unattached.
      // Restore bytes only after binding it; materialization independently
      // verifies the original ownership, provenance and operational state.
      await materializeOfficialCoverSource({ db: prisma, blob, characterId: card.id });
    }

    await prisma.characterStats.upsert({
      where: { characterId: card.id },
      update: {},
      create: {
        characterId: card.id,
        likesCount: 0,
        chatsCount: 0,
      },
    });

    for (const slug of tags) {
      const tag = await prisma.tag.findUnique({ where: { slug } });
      if (!tag) continue;

      await prisma.characterTag.upsert({
        where: {
          characterId_tagId: {
            characterId: card.id,
            tagId: tag.id,
          },
        },
        update: {},
        create: {
          characterId: card.id,
          tagId: tag.id,
        },
      });
    }
  }
}

async function seedOfficialCatalogQualifications(
  cards: readonly (typeof officialCharacterSeeds)[number][] = officialCharacterSeeds,
) {
  for (const card of cards) {
    const currentRelease = await prisma.character.findUnique({
      where: { id: card.id },
      select: {
        serving: {
          select: {
            currentRelease: { select: { legacy: true } },
          },
        },
      },
    });
    // INVARIANT: a modern operator Release supersedes the cold-start editorial
    // import. Repeat seeds must not replace it merely because its avatar is no
    // longer the original seed asset.
    if (currentRelease?.serving?.currentRelease?.legacy === false) {
      continue;
    }
    await ensureOfficialEditorialCatalogQualification(prisma, {
      characterId: card.id,
      expectedAssetId: `seed-image-${card.id}`,
      expectedSeedSource: "src/lib/official-cold-start-content.ts",
    });
  }
}

async function seedCommunityCollections() {
  for (const collection of communityCollections) {
    await prisma.mediaCollection.upsert({
      where: { id: collection.id },
      update: {
        ownerId: SYSTEM_USER_ID,
        source: "official",
      },
      create: {
        id: collection.id,
        ownerId: SYSTEM_USER_ID,
        name: collection.name,
        visibility: "public",
        source: "official",
      },
    });

    await prisma.mediaCollectionItem.createMany({
      data: collection.characterIds.map((characterId, index) => ({
        collectionId: collection.id,
        mediaAssetId: `seed-image-${characterId}`,
        sortOrder: index,
      })),
      skipDuplicates: true,
    });
  }
}

async function seedOfficialFeedbackItems() {
  for (const item of officialFeedbackItems) {
    await prisma.productFeedbackItem.upsert({
      where: { sourceKey: item.sourceKey },
      update: {},
      create: {
        ...item,
        source: "official",
        voteCount: 0,
      },
    });
  }
}

async function seedPlans() {
  const plans = [
    {
      slug: "premium",
      name: "Premium",
      billingPeriod: "monthly",
      priceCents: 1_999,
      includedDreamcoins: 1_500,
      features: {
        unlimitedMessages: true,
        imageGeneration: true,
        videoGeneration: false,
        voiceEnabled: true,
        voiceMinutes: 30,
      },
    },
    {
      slug: "premium",
      name: "Premium",
      billingPeriod: "yearly",
      priceCents: 9_990,
      includedDreamcoins: 18_000,
      features: {
        unlimitedMessages: true,
        imageGeneration: true,
        videoGeneration: false,
        voiceEnabled: true,
        voiceMinutes: 30,
      },
    },
    {
      slug: "deluxe",
      name: "Deluxe",
      billingPeriod: "monthly",
      priceCents: 5_999,
      includedDreamcoins: 6_000,
      features: {
        unlimitedMessages: true,
        imageGeneration: true,
        videoGeneration: true,
        voiceEnabled: true,
        voiceMinutes: 120,
        premiumModels: true,
      },
    },
    {
      slug: "deluxe",
      name: "Deluxe",
      billingPeriod: "yearly",
      priceCents: 29_990,
      includedDreamcoins: 72_000,
      features: {
        unlimitedMessages: true,
        imageGeneration: true,
        videoGeneration: true,
        voiceEnabled: true,
        voiceMinutes: 120,
        premiumModels: true,
      },
    },
  ];

  for (const plan of plans) {
    await prisma.plan.upsert({
      where: {
        slug_billingPeriod: {
          slug: plan.slug,
          billingPeriod: plan.billingPeriod,
        },
      },
      update: {},
      create: plan,
    });
  }
}

async function seedPresets() {
  const presets: Array<{
    id: string;
    scope?: "built_in" | "community";
    type: "background" | "pose" | "outfit" | "mode";
    label: string;
    category?: string | null;
    controls: Record<string, string>;
  }> = [
    {
      id: "seed-preset-background-bedroom",
      type: "background",
      label: "Bedroom",
      controls: { background: "bedroom", lighting: "soft" },
    },
    {
      id: "seed-preset-background-studio",
      type: "background",
      label: "Studio",
      controls: { background: "studio", lighting: "cinematic" },
    },
    {
      id: "seed-preset-background-neon-rooftop",
      scope: "community",
      type: "background",
      label: "Neon Rooftop",
      category: "community",
      controls: { background: "neon rooftop", lighting: "pink skyline" },
    },
    {
      id: "seed-preset-pose-portrait",
      type: "pose",
      label: "Portrait",
      controls: { crop: "portrait", pose: "standing" },
    },
    {
      id: "seed-preset-outfit-casual",
      type: "outfit",
      label: "Casual",
      controls: { outfit: "casual" },
    },
    {
      id: "seed-preset-outfit-evening-glam",
      scope: "community",
      type: "outfit",
      label: "Evening Glam",
      category: "community",
      controls: { outfit: "evening glam", accessories: "silver jewelry" },
    },
    {
      id: "seed-preset-mode-realistic",
      type: "mode",
      label: "Realistic",
      controls: { style: "realistic" },
    },
    {
      id: "seed-preset-mode-anime",
      type: "mode",
      label: "Anime",
      controls: { style: "anime" },
    },
    {"id": "seed-preset-background-rainy-cafe", "type": "background", "label": "Rainy Café", "category": "Everyday", "controls": {"background": "a quiet cafe beside a rain-streaked window", "lighting": "warm interior lamps and soft window light"}},
    {"id": "seed-preset-background-sunlit-garden", "type": "background", "label": "Sunlit Garden", "category": "Outdoors", "controls": {"background": "a leafy garden path with flowering plants", "lighting": "soft late-afternoon daylight"}},
    {"id": "seed-preset-background-city-evening", "type": "background", "label": "City Evening", "category": "Evening", "controls": {"background": "a city street at blue hour with distant shop lights", "lighting": "gentle evening reflections"}},
    {"id": "seed-preset-background-quiet-library", "type": "background", "label": "Quiet Library", "category": "Everyday", "controls": {"background": "a reading corner with bookshelves and a wooden desk", "lighting": "warm reading lamp"}},
    {"id": "seed-preset-pose-seated-portrait", "type": "pose", "label": "Seated Portrait", "category": "Studio", "controls": {"pose": "seated comfortably with relaxed shoulders, looking toward the camera"}},
    {"id": "seed-preset-pose-walking", "type": "pose", "label": "Walking", "category": "Outdoors", "controls": {"pose": "walking naturally, caught mid-step in a candid moment"}},
    {"id": "seed-preset-pose-over-shoulder", "type": "pose", "label": "Over the Shoulder", "category": "Studio", "controls": {"pose": "turned slightly away, looking back over one shoulder"}},
    {"id": "seed-preset-pose-relaxed-reading", "type": "pose", "label": "Relaxed Reading", "category": "Everyday", "controls": {"pose": "sitting comfortably and reading an open book"}},
    {"id": "seed-preset-outfit-knitwear", "type": "outfit", "label": "Knitwear", "category": "Everyday", "controls": {"outfit": "a soft knitted sweater and simple everyday trousers"}},
    {"id": "seed-preset-outfit-evening-dress", "type": "outfit", "label": "Evening Dress", "category": "Evening", "controls": {"outfit": "an elegant evening dress with subtle accessories"}},
    {"id": "seed-preset-outfit-athletic", "type": "outfit", "label": "Athletic", "category": "Outdoors", "controls": {"outfit": "a fitted sports top, track pants and running shoes"}},
    {"id": "seed-preset-outfit-tailored-suit", "type": "outfit", "label": "Tailored Suit", "category": "Studio", "controls": {"outfit": "a tailored suit over a plain shirt"}},
    {"id": "seed-preset-mode-editorial-photo", "type": "mode", "label": "Editorial Photo", "category": "Studio", "controls": {"style": "editorial portrait photography, natural skin texture, restrained color grading"}},
    {"id": "seed-preset-mode-cinematic", "type": "mode", "label": "Cinematic", "category": "Evening", "controls": {"style": "cinematic composition, atmospheric lighting, subtle film color"}},
    {"id": "seed-preset-mode-watercolor", "type": "mode", "label": "Watercolor", "category": "Illustration", "controls": {"style": "watercolor illustration with soft pigment washes and visible paper texture"}},
    {"id": "seed-preset-mode-line-art", "type": "mode", "label": "Line Art", "category": "Illustration", "controls": {"style": "clean expressive line illustration with restrained flat colors"}},
  ];

  for (const preset of presets) {
    await prisma.generationPreset.upsert({
      where: { id: preset.id },
      update: {},
      create: {
        id: preset.id,
        scope: preset.scope ?? "built_in",
        type: preset.type,
        label: preset.label,
        category: preset.category ?? null,
        controls: preset.controls,
        visibility: "public",
        status: "active",
      },
    });
  }
}

async function ensureDefaultPricingRule(input: {
  id: string;
  ruleKey: string;
  label: string;
  mode: "image" | "video" | "voice" | "chat_curated_video";
  baseCost: number;
  publishedAt: Date;
}) {
  const activeAuthorities = await prisma.pricingRule.findMany({
    where: { mode: input.mode, status: "active" },
    select: { id: true },
    take: 2,
  });
  if (activeAuthorities.length > 1) {
    throw new Error(`Multiple active pricing rules exist for ${input.mode}`);
  }
  if (activeAuthorities.length === 1) return;

  const existingHistory = await prisma.pricingRule.findFirst({
    where: { mode: input.mode },
    select: { id: true },
  });
  if (existingHistory) {
    throw new Error(
      `Pricing authority for ${input.mode} has history but no active rule; publish one explicitly`,
    );
  }

  const authority = {
    ruleKey: input.ruleKey,
    label: input.label,
    mode: input.mode,
    baseCost: input.baseCost,
    multiplier: 1,
    status: "active",
    version: 1,
    effectiveFrom: input.publishedAt,
    publishedAt: input.publishedAt,
    archivedAt: null,
  };
  await prisma.pricingRule.create({
    data: { id: input.id, ...authority },
  });
}

async function seedAdminControlPlane() {
  await prisma.featureFlag.upsert({
    where: { key: "chat_video" },
    update: { label: "Chat video", description: "Explicit quoted video requests from delivered chat images." },
    create: { key: "chat_video", label: "Chat video", description: "Explicit quoted video requests from delivered chat images.", enabled: false, rolloutPercent: 100, targetRoles: [], targetPlans: ["deluxe"], hardPolicy: false },
  });

  await prisma.featureFlag.upsert({
    where: { key: "video_gen" },
    update: {
      label: "Video generation",
      description: "Single gate for all video generation traffic.",
    },
    create: {
      key: "video_gen",
      label: "Video generation",
      description: "Single gate for all video generation traffic.",
      enabled: true,
      rolloutPercent: 100,
      targetRoles: [],
      targetPlans: ["deluxe"],
      hardPolicy: false,
    },
  });

  await prisma.featureFlag.upsert({
    where: { key: "voice_gen" },
    update: {
      label: "Voice generation",
      description: "Single gate for all on-demand voice (TTS) traffic.",
    },
    create: {
      key: "voice_gen",
      label: "Voice generation",
      description: "Single gate for all on-demand voice (TTS) traffic.",
      enabled: true,
      rolloutPercent: 100,
      targetRoles: [],
      targetPlans: ["free", "premium", "deluxe"],
      hardPolicy: false,
    },
  });

  // image_edit 开关已退役（2026-09-13）：图片编辑面在 2026-07-24 随 Dark Beast
  // identity-source profile 正式对用户开放，准入由 generation profile 的
  // publicSelection 发布状态决定，`featureFlagEnabled("image_edit")` 全仓零调用方。
  // 一个开了关不产生任何效果的运营开关比没有更糟——运营以为自己关掉了这个面。
  // 不要照着 video_gen / voice_gen 的样子把它加回来，除非同时接上读取方。

  await prisma.generationRecipe.upsert({
    where: { id: "seed-template-image-character-v1" },
    update: {},
    create: {
      id: "seed-template-image-character-v1",
      recipeKey: "template_image_character_default",
      label: "Image character default",
      mode: "image",
      useCase: "character",
      body: "Character image generation template with appearance, pose, outfit, background, style, and quality blocks.",
      negativeBase: "low quality, distorted anatomy, extra fingers, watermark, text",
      presetOrder: ["background", "pose", "outfit", "mode"],
      safetyHints: { hardPolicies: ["age_under_18", "real_person_nonconsensual"] },
      sampleMatrix: [{ character: "seed", orientation: "4:5", presets: ["background", "pose"] }],
      dryRunSummary: { sampleCount: 6, validationPassRate: 1, blockedRate: 0, source: "seed_matrix_validation" },
      version: 1,
      status: "active",
      publishedAt: new Date("2026-06-24T00:00:00.000Z"),
    },
  });

  await prisma.generationRecipe.upsert({
    where: { id: "seed-template-image-freeplay-v1" },
    update: {},
    create: {
      id: "seed-template-image-freeplay-v1",
      recipeKey: "template_image_freeplay_default",
      label: "Image freeplay default",
      mode: "image",
      useCase: "freeplay",
      body: "Freeplay image generation template with user prompt, style, preset fragments, and quality blocks.",
      negativeBase: "low quality, distorted anatomy, watermark, text",
      presetOrder: ["background", "pose", "outfit", "mode"],
      safetyHints: { hardPolicies: ["age_under_18", "real_person_nonconsensual"] },
      sampleMatrix: [{ freeplay: true, orientation: "1:1" }],
      dryRunSummary: { sampleCount: 4, validationPassRate: 1, blockedRate: 0, source: "seed_matrix_validation" },
      version: 1,
      status: "active",
      publishedAt: new Date("2026-06-24T00:00:00.000Z"),
    },
  });

  await prisma.generationRecipe.upsert({
    where: { id: "seed-template-video-character-v1" },
    update: {},
    create: {
      id: "seed-template-video-character-v1",
      recipeKey: "template_video_character_default",
      label: "Video character beta",
      mode: "video",
      useCase: "character",
      body: "Video generation beta template. Draftable while video_gen is disabled.",
      negativeBase: "low quality, flicker, watermark, text",
      presetOrder: ["pose", "mode"],
      safetyHints: { disabledUntilFlag: "video_gen" },
      sampleMatrix: [{ character: "seed", seconds: 4 }],
      dryRunSummary: { sampleCount: 2, validationPassRate: 1, blockedRate: 0, source: "seed_matrix_validation" },
      version: 1,
      status: "active",
      publishedAt: new Date("2026-06-24T00:00:00.000Z"),
    },
  });

  await prisma.generationRecipe.upsert({
    where: { id: "seed-template-video-freeplay-v1" },
    update: {},
    create: {
      id: "seed-template-video-freeplay-v1",
      recipeKey: "template_video_freeplay_default",
      label: "Source image video",
      mode: "video",
      useCase: "freeplay",
      body: "Animate the supplied source image according to the requested motion. Preserve its subjects, objects, setting and framing unless the request changes them. Do not introduce a person unless requested.",
      negativeBase: "low quality, flicker, watermark, text",
      presetOrder: ["pose", "mode"],
      safetyHints: { disabledUntilFlag: "video_gen" },
      sampleMatrix: [{ freeplay: true, sourceImage: true, seconds: 4 }],
      dryRunSummary: { status: "not_run", source: "seed_configuration_state" },
      version: 1,
      status: "active",
      publishedAt: new Date("2026-10-02T00:00:00.000Z"),
    },
  });

  const existingProfileKeys = new Set(
    (await prisma.generationModelProfile.findMany({
      select: { profileKey: true },
    })).map((profile) => profile.profileKey),
  );

  // One image checkpoint across text, edit and identity workflows. Existing
  // databases use 2026-12-12-omni-default-image-model.sql; seed never repins history.
  if (!existingProfileKeys.has("profile_image_default_v1")) {
    await prisma.generationModelProfile.upsert({
      where: { id: "seed-profile-image-default-redcraft-v8" },
      update: {},
      create: {
        id: "seed-profile-image-default-redcraft-v8",
        profileKey: "profile_image_default_v1",
        label: "Default image · Qwen 2.1 Omni",
        mode: "image",
        runner: "comfyui",
        pipelineModel: "redcraft-qw21t",
        workflowKey: "redcraft-qw21t",
        sourceModelPath: QWEN21_IMAGE_MODEL_PATH,
        convertedModelPath: null,
        modelFormat: "safetensors",
        runnerConfig: QWEN21_IMAGE_RUNNER_CONFIG,
        defaultWidth: 832,
        defaultHeight: 1024,
        allowedOrientations: ["1:1", "4:5", "3:4", "9:16", "16:9"],
        steps: 8,
        sampler: "euler",
        scheduler: "simple",
        cfgScale: 1,
        costMultiplier: 1,
        requiredEntitlement: null,
        // Preserve the retired Premium route's batch capacity on the single model.
        maxCount: 4,
        concurrencyLimit: 1,
        enabled: true,
        rolloutPercent: 100,
        version: 8,
        status: "active",
        dryRunSummary: {
          status: "not_run",
          source: "seed_configuration_state",
          notes: "Qwen 2.1 Uncensored Omni with the merged eight-step Turbo LoRA, euler/simple, Flux shift and CFG1. Seed configuration is not live qualification evidence.",
        },
        publishedAt: new Date("2026-10-23T00:00:00.000Z"),
      },
    });
  }

  // Existing databases use 2026-12-12-omni-fast-preview-profile.sql.
  if (!existingProfileKeys.has("profile_image_fast_v1")) {
    await prisma.generationModelProfile.upsert({
      where: { id: "seed-profile-image-fast-omni-v1" },
      update: {},
      create: {
        id: "seed-profile-image-fast-omni-v1",
        profileKey: "profile_image_fast_v1",
        label: "Fast preview · Qwen 2.1 Omni",
        mode: "image",
        runner: "comfyui",
        pipelineModel: "omni-qw21-turbo4",
        workflowKey: "omni-qw21-turbo4",
        sourceModelPath: QWEN21_IMAGE_MODEL_PATH,
        convertedModelPath: null,
        modelFormat: "safetensors",
        runnerConfig: QWEN21_FAST_PREVIEW_RUNNER_CONFIG,
        defaultWidth: 832,
        defaultHeight: 1024,
        allowedOrientations: ["1:1", "4:5", "3:4", "9:16", "16:9"],
        steps: 4,
        sampler: "euler",
        scheduler: "simple",
        cfgScale: 1,
        costMultiplier: 0.5,
        requiredEntitlement: null,
        maxCount: 4,
        concurrencyLimit: 1,
        enabled: true,
        rolloutPercent: 100,
        version: 1,
        status: "active",
        dryRunSummary: {
          status: "not_run",
          source: "seed_configuration_state",
          notes: "Qwen 2.1 Omni with the merged four-step Turbo LoRA: about half the latency of the default with visibly softer texture. Explicit selection only. Seed configuration is not live qualification evidence.",
        },
        publishedAt: new Date("2026-12-12T00:00:00.000Z"),
      },
    });
  }

  if (!existingProfileKeys.has("character-image-single-identity-redcraft")) {
    await prisma.generationModelProfile.upsert({
      where: { id: "seed-profile-character-image-single-identity-redcraft-v1" },
      update: {},
      create: {
        id: "seed-profile-character-image-single-identity-redcraft-v1",
        profileKey: "character-image-single-identity-redcraft",
        label: "Character Single-Reference Identity (Qwen 2.1 Omni)",
        mode: "image",
        runner: "comfyui",
        pipelineModel: "redcraft-image-edit",
        workflowKey: "qwen-image-edit-img2img",
        sourceModelPath: QWEN21_IMAGE_MODEL_PATH,
        convertedModelPath: null,
        modelFormat: "safetensors",
        runnerConfig: {
          ...qwen21ImageRunnerConfig("qwen-image-edit-img2img", "redcraft-image-edit", 7),
          templateIntent: "single_face_reference_identity_restaging",
          publicSelection: { explicitOnly: true },
          capabilities: {
            textToImage: false,
            stableSeed: true,
            referenceImages: true,
            initImage: true,
            lora: false,
          },
        },
        defaultWidth: 832,
        defaultHeight: 1216,
        allowedOrientations: ["4:5", "3:4", "1:1"],
        steps: 8,
        sampler: "euler",
        scheduler: "simple",
        cfgScale: 1,
        costMultiplier: 1.3,
        requiredEntitlement: null,
        maxCount: 1,
        concurrencyLimit: 1,
        enabled: true,
        rolloutPercent: 100,
        version: 8,
        status: "active",
        dryRunSummary: {
          status: "not_run",
          source: "seed_configuration_state",
          notes: "Qwen 2.1 Omni with its fixed eight-step Turbo euler/simple recipe. Seed configuration is not live qualification evidence.",
        },
        publishedAt: new Date("2026-10-23T00:00:00.000Z"),
      },
    });
  }

  if (!existingProfileKeys.has("chat-image-edit")) {
    await prisma.generationModelProfile.upsert({
    where: { id: "seed-profile-chat-image-edit-v1" },
    update: {
      profileKey: "chat-image-edit",
      label: "Chat Image Edit (Qwen 2.1 Omni)",
      mode: "image",
      runner: "comfyui",
      pipelineModel: "redcraft-image-edit",
      workflowKey: "qwen-image-edit-img2img",
      sourceModelPath: QWEN21_IMAGE_MODEL_PATH,
      convertedModelPath: null,
      modelFormat: "safetensors",
      runnerConfig: {
        ...qwen21ImageRunnerConfig("qwen-image-edit-img2img", "redcraft-image-edit", 7),
        publicSelection: { surface: "generator_image_edit" },
        capabilities: {
          textToImage: false,
          stableSeed: true,
          referenceImages: true,
          initImage: true,
          lora: false,
        },
      },
      defaultWidth: 832,
      defaultHeight: 1216,
      allowedOrientations: ["4:5", "16:9", "original"],
      steps: 8,
      sampler: "euler",
      scheduler: "simple",
      cfgScale: 1,
      costMultiplier: 1.5,
      requiredEntitlement: null,
      maxCount: 1,
      concurrencyLimit: 1,
      enabled: true,
      rolloutPercent: 100,
      version: 7,
      status: "active",
      dryRunSummary: { status: "not_run", source: "seed_configuration_state", notes: "Qwen 2.1 Omni with its fixed eight-step Turbo euler/simple recipe. Seed configuration is not live qualification evidence." },
      publishedAt: new Date("2026-10-23T00:00:00.000Z"),
    },
    create: {
      id: "seed-profile-chat-image-edit-v1",
      profileKey: "chat-image-edit",
      label: "Chat Image Edit (Qwen 2.1 Omni)",
      mode: "image",
      runner: "comfyui",
      pipelineModel: "redcraft-image-edit",
      workflowKey: "qwen-image-edit-img2img",
      sourceModelPath: QWEN21_IMAGE_MODEL_PATH,
      convertedModelPath: null,
      modelFormat: "safetensors",
      runnerConfig: {
        ...qwen21ImageRunnerConfig("qwen-image-edit-img2img", "redcraft-image-edit", 7),
        publicSelection: { surface: "generator_image_edit" },
        capabilities: {
          textToImage: false,
          stableSeed: true,
          referenceImages: true,
          initImage: true,
          lora: false,
        },
      },
      defaultWidth: 832,
      defaultHeight: 1216,
      allowedOrientations: ["4:5", "16:9", "original"],
      steps: 8,
      sampler: "euler",
      scheduler: "simple",
      cfgScale: 1,
      costMultiplier: 1.5,
      requiredEntitlement: null,
      maxCount: 1,
      concurrencyLimit: 1,
      enabled: true,
      rolloutPercent: 100,
      version: 7,
      status: "active",
      dryRunSummary: { status: "not_run", source: "seed_configuration_state", notes: "Qwen 2.1 Omni with its fixed eight-step Turbo euler/simple recipe. Seed configuration is not live qualification evidence." },
      publishedAt: new Date("2026-10-23T00:00:00.000Z"),
    },
    });
  }

  if (!existingProfileKeys.has("character-image-variation")) {
    await prisma.generationModelProfile.upsert({
      where: { id: "seed-profile-character-image-variation-v1" },
      update: {
        profileKey: "character-image-variation",
        label: "Character Image Variation (Qwen 2.1 Omni)",
        mode: "image",
        runner: "comfyui",
        pipelineModel: "redcraft-multi-reference",
        workflowKey: "qwen-image-edit-multi-reference",
        sourceModelPath: QWEN21_IMAGE_MODEL_PATH,
        convertedModelPath: null,
        modelFormat: "safetensors",
        runnerConfig: {
          ...qwen21ImageRunnerConfig("qwen-image-edit-multi-reference", "redcraft-multi-reference", 9),
          publicSelection: { surface: "generator_image_edit" },
          capabilities: {
            textToImage: false,
            stableSeed: true,
            referenceImages: true,
            initImage: true,
            lora: false,
          },
        },
        defaultWidth: 832,
        defaultHeight: 1216,
        allowedOrientations: ["4:5", "16:9", "original"],
        steps: 8,
        sampler: "euler",
        scheduler: "simple",
        cfgScale: 1,
        costMultiplier: 1.5,
        requiredEntitlement: null,
        maxCount: 1,
        concurrencyLimit: 1,
        enabled: true,
        rolloutPercent: 100,
        version: 9,
        status: "active",
        dryRunSummary: {
          status: "not_run",
          source: "seed_configuration_state",
          notes:
            "Qwen 2.1 Omni preserves the distinct semantic reference slots. Seed configuration is not live qualification evidence.",
        },
        publishedAt: new Date("2026-10-23T00:00:00.000Z"),
      },
      create: {
        id: "seed-profile-character-image-variation-v1",
        profileKey: "character-image-variation",
        label: "Character Image Variation (Qwen 2.1 Omni)",
        mode: "image",
        runner: "comfyui",
        pipelineModel: "redcraft-multi-reference",
        workflowKey: "qwen-image-edit-multi-reference",
        sourceModelPath: QWEN21_IMAGE_MODEL_PATH,
        convertedModelPath: null,
        modelFormat: "safetensors",
        runnerConfig: {
          ...qwen21ImageRunnerConfig("qwen-image-edit-multi-reference", "redcraft-multi-reference", 9),
          publicSelection: { surface: "generator_image_edit" },
          capabilities: {
            textToImage: false,
            stableSeed: true,
            referenceImages: true,
            initImage: true,
            lora: false,
          },
        },
        defaultWidth: 832,
        defaultHeight: 1216,
        allowedOrientations: ["4:5", "16:9", "original"],
        steps: 8,
        sampler: "euler",
        scheduler: "simple",
        cfgScale: 1,
        costMultiplier: 1.5,
        requiredEntitlement: null,
        maxCount: 1,
        concurrencyLimit: 1,
        enabled: true,
        rolloutPercent: 100,
        version: 9,
        status: "active",
        dryRunSummary: {
          status: "not_run",
          source: "seed_configuration_state",
          notes:
            "Qwen 2.1 Omni preserves the distinct semantic reference slots. Seed configuration is not live qualification evidence.",
        },
        publishedAt: new Date("2026-10-23T00:00:00.000Z"),
      },
    });
  }

  if (!existingProfileKeys.has("character-image-multi-identity")) {
    await prisma.generationModelProfile.upsert({
      where: { id: "seed-profile-character-image-multi-identity-v1" },
      update: {
        profileKey: "character-image-multi-identity",
        label: "Character Multi-Reference Identity (Qwen 2.1 Omni)",
        mode: "image",
        runner: "comfyui",
        pipelineModel: "redcraft-multi-identity",
        workflowKey: "qwen-image-edit-multi-identity",
        sourceModelPath: QWEN21_IMAGE_MODEL_PATH,
        convertedModelPath: null,
        modelFormat: "safetensors",
        runnerConfig: {
          ...qwen21ImageRunnerConfig("qwen-image-edit-multi-identity", "redcraft-multi-identity", 8),
          capabilities: {
            textToImage: false,
            stableSeed: true,
            referenceImages: true,
            initImage: false,
            lora: false,
          },
        },
        defaultWidth: 832,
        defaultHeight: 1216,
        allowedOrientations: ["4:5", "16:9"],
        steps: 8,
        sampler: "euler",
        scheduler: "simple",
        cfgScale: 1,
        costMultiplier: 1.4,
        requiredEntitlement: null,
        maxCount: 1,
        concurrencyLimit: 1,
        enabled: true,
        rolloutPercent: 100,
        version: 7,
        status: "active",
        dryRunSummary: {
          status: "not_run",
          source: "seed_configuration_state",
          notes:
            "Qwen 2.1 Omni preserves the distinct semantic reference slots. Seed configuration is not live qualification evidence.",
        },
        publishedAt: new Date("2026-10-23T00:00:00.000Z"),
      },
      create: {
        id: "seed-profile-character-image-multi-identity-v1",
        profileKey: "character-image-multi-identity",
        label: "Character Multi-Reference Identity (Qwen 2.1 Omni)",
        mode: "image",
        runner: "comfyui",
        pipelineModel: "redcraft-multi-identity",
        workflowKey: "qwen-image-edit-multi-identity",
        sourceModelPath: QWEN21_IMAGE_MODEL_PATH,
        convertedModelPath: null,
        modelFormat: "safetensors",
        runnerConfig: {
          ...qwen21ImageRunnerConfig("qwen-image-edit-multi-identity", "redcraft-multi-identity", 8),
          capabilities: {
            textToImage: false,
            stableSeed: true,
            referenceImages: true,
            initImage: false,
            lora: false,
          },
        },
        defaultWidth: 832,
        defaultHeight: 1216,
        allowedOrientations: ["4:5", "16:9"],
        steps: 8,
        sampler: "euler",
        scheduler: "simple",
        cfgScale: 1,
        costMultiplier: 1.4,
        requiredEntitlement: null,
        maxCount: 1,
        concurrencyLimit: 1,
        enabled: true,
        rolloutPercent: 100,
        version: 7,
        status: "active",
        dryRunSummary: {
          status: "not_run",
          source: "seed_configuration_state",
          notes:
            "Qwen 2.1 Omni preserves the distinct semantic reference slots. Seed configuration is not live qualification evidence.",
        },
        publishedAt: new Date("2026-10-23T00:00:00.000Z"),
      },
    });
  }

  const retiredLtx23Profiles = await prisma.generationModelProfile.findMany({
    where: {
      OR: [
        { id: "seed-profile-video-beta-v1" },
        { profileKey: "profile_video_beta_v1" },
        { pipelineModel: "ltx23-gtanimation-int4-convrot" },
        { workflowKey: "ltx23-gtanimation-i2v" },
      ],
    },
    select: { id: true, archivedAt: true },
  });
  for (const profile of retiredLtx23Profiles) {
    await prisma.generationModelProfile.update({
      where: { id: profile.id },
      data: {
        enabled: false,
        rolloutPercent: 0,
        status: "archived",
        archivedAt: profile.archivedAt ?? new Date(),
      },
    });
  }

  if (!existingProfileKeys.has(minimaxH3VideoProductionRecipe.profileKey)) {
    const recipe = minimaxH3VideoProductionRecipe;
    const profile = PRODUCTION_H3_VIDEO_PROFILE;
    await prisma.generationModelProfile.upsert({
      where: { id: "seed-profile-video-h3-v1" },
      update: {},
      create: {
        id: "seed-profile-video-h3-v1",
        ...profile,
        label: recipe.modelLabel,
        mode: "video",
        convertedModelPath: null,
        costMultiplier: 1,
        // Explicit-only and published disabled since 2026-11-29: its dedicated
        // runner is opt-in (COMFYUI_ENABLE_H3=1), so a fresh seed must not
        // advertise a route nothing executes.
        enabled: false,
        status: "active",
        dryRunSummary: {
          status: "not_run",
          source: "seed_configuration_state",
          resolution: `${recipe.width}x${recipe.height}`,
          frames: recipe.frameCount,
          seconds: recipe.expectedDurationSeconds,
          fps: recipe.fps,
          notes:
            "H3 FL2VA INT8 ConvRot with Mystic V5 and Turbo 8-step adapters. This seed configures the route; it does not qualify the installation or reuse the superseded REDMix probe.",
        },
        publishedAt: new Date("2026-11-02T00:00:00.000Z"),
      },
    });
  }

  if (!existingProfileKeys.has(redgraftLtx25VideoProductionRecipe.profileKey)) {
    const recipe = redgraftLtx25VideoProductionRecipe;
    const profile = PRODUCTION_REDGRAFT_LTX25_VIDEO_PROFILE;
    await prisma.generationModelProfile.upsert({
      where: { id: "seed-profile-video-redgraft-ltx25-v1" },
      update: {},
      create: {
        id: "seed-profile-video-redgraft-ltx25-v1",
        ...profile,
        label: recipe.modelLabel,
        mode: "video",
        convertedModelPath: null,
        costMultiplier: 1,
        enabled: true,
        status: "active",
        dryRunSummary: {
          status: "not_run",
          source: "seed_configuration_state",
          qualificationReference: "docs/research/REDGRAFT_LTX25_480P_VALIDATION_2026-10-05.md",
          resolution: `${recipe.width}x${recipe.height}`,
          frames: recipe.frameCount,
          seconds: recipe.expectedDurationSeconds,
          fps: recipe.fps,
          notes:
            "RedGraft default is 448x768/121-frame I2V with AAC audio, MPSGraph BF16 attention and MLX Q8 Gemma on fixed ComfyUI 0.34.2 / PyTorch 2.11. The referenced validation covers the native backend, without Main billing verification. This seed is configuration, not qualification of the installation being seeded.",
        },
        publishedAt: new Date("2026-10-02T00:00:00.000Z"),
      },
    });
  }

  await ensureDefaultPricingRule({
    id: "seed-pricing-image-default-v1",
    ruleKey: "generation_image_default",
    label: "Image generation default",
    mode: "image",
    baseCost: 5,
    publishedAt: new Date("2026-06-24T00:00:00.000Z"),
  });

  if (!existingProfileKeys.has("chat-image-recolor")) {
    await prisma.generationModelProfile.create({ data: {
      id: "seed-profile-chat-image-recolor-v1", profileKey: "chat-image-recolor", label: "Local image recolor",
      mode: "image", runner: "local-image", pipelineModel: "local-recolor", workflowKey: "local-recolor",
      modelFormat: "native", runnerConfig: {
        workflowVersion: 1, publicSelection: { surface: "chat_image_recolor", explicitOnly: true },
        capabilities: { textToImage: false, initImage: true, referenceImages: true, stableSeed: false, lora: false },
      },
      defaultWidth: 2048, defaultHeight: 2048, allowedOrientations: ["original"], steps: 1,
      sampler: "native", scheduler: "native", cfgScale: 1, costMultiplier: 0, maxCount: 1,
      status: "active", enabled: true, rolloutPercent: 100,
      publishedAt: new Date("2026-10-30T00:00:00.000Z"),
      dryRunSummary: { status: "not_run", source: "seed_configuration_state", notes: "Deterministic masked recoloring; only an owner-confirmed mask can admit this route." },
    } });
  }

  // The native 2× model was exercised on the shared MPS backend before this
  // route was published. It is never an automatic text/character generator.
  if (!existingProfileKeys.has("image-enhance-2x")) {
    await prisma.generationModelProfile.create({ data: {
      id: "seed-profile-image-enhance-2x-v1", profileKey: "image-enhance-2x", label: "Enhance 2×",
      mode: "image", runner: "comfyui", pipelineModel: "realesrgan-x2plus-enhance", workflowKey: "realesrgan-x2plus-enhance",
      sourceModelPath: "upscale_models/RealESRGAN_x2plus.pth", modelFormat: "pytorch",
      runnerConfig: {
        workflowVersion: 1, publicSelection: { surface: "gallery_enhance", explicitOnly: true },
        capabilities: { textToImage: false, initImage: true, referenceImages: true, stableSeed: false, lora: false },
        enhancement: { scale: 2 },
        modelAsset: { filename: "RealESRGAN_x2plus.pth", sha256: "49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb", source: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth", license: "BSD-3-Clause" },
      },
      defaultWidth: 1024, defaultHeight: 1024, allowedOrientations: ["original"], steps: 1,
      sampler: "native", scheduler: "native", cfgScale: 1, costMultiplier: 1, maxCount: 1,
      status: "active", enabled: true, rolloutPercent: 100,
      publishedAt: new Date("2026-09-02T21:37:19.133Z"),
      dryRunSummary: { status: "runtime_verified_mps", source: "native_realesrgan_x2plus", sourceWidth: 512, sourceHeight: 640, width: 1024, height: 1280, elapsedMs: 3260, sourceSha256: "f5080a1fb7c9ff5db42fd8ed3fb3c1c3a068090e77e2e395424425133d6bdfe1", outputSha256: "4943ceb81006bfb4986b526578085309eece0f6f2dc38297c2380d2be7d8a18b" },
    } });
  }
  if (!await prisma.generationRecipe.findFirst({ where: { recipeKey: "image-enhance-2x" } })) {
    await prisma.generationRecipe.create({ data: {
      id: "seed-recipe-image-enhance-2x-v1", recipeKey: "image-enhance-2x", label: "Enhance 2×",
      mode: "image", useCase: "enhance", body: "Enhance the source image at its original aspect ratio by exactly 2×.",
      presetOrder: [], safetyHints: {}, sampleMatrix: [], status: "active", publishedAt: new Date("2026-09-02T21:37:19.133Z"),
    } });
  }

  await ensureDefaultPricingRule({
    id: "seed-pricing-video-default-v1",
    ruleKey: "generation_video_default",
    label: "Video generation default",
    mode: "video",
    baseCost: 100,
    publishedAt: new Date("2026-06-24T00:00:00.000Z"),
  });

  // Per-clip overflow price once a user's monthly voice-minute allowance is spent.
  await ensureDefaultPricingRule({
    id: "seed-pricing-voice-default-v1",
    ruleKey: "generation_voice_default",
    label: "Voice clip overflow",
    mode: "voice",
    baseCost: 2,
    publishedAt: new Date("2026-06-28T00:00:00.000Z"),
  });

  // Official character pre-generated chat video delivery price (open to all
  // customers with Dreamcoin balance; never silently upgrades to live video).
  await ensureDefaultPricingRule({
    id: "seed-pricing-chat-curated-video-default-v1",
    ruleKey: "chat_curated_video_default",
    label: "Curated character video delivery",
    mode: "chat_curated_video",
    baseCost: 30,
    publishedAt: new Date("2026-11-21T00:00:00.000Z"),
  });
}

// SPEC: policy_versions 是发布过的政策原文存档，只增不改。
// INTENT: 版本号此前写死成 seed-2026-06-13，而 upsert 的 update 会用新正文覆盖同一行——
//   改一次安全文案就把「当时发布的是什么」这份记录悄悄改掉了。版本号改为按正文派生后，
//   改文案追加新行，旧行原样保留；内容没变时重复 seed 依然是幂等的。
//   站点 /safety/** 仍然只渲染代码里的那一份（ourdream-local-safety-docs），这张表不是
//   渲染来源，是存档——两边由同一个 safetyDocuments 派生，结构上不会漂移。
async function seedPolicies() {
  for (const document of safetyDocuments) {
    const slug = `safety${document.path}`;
    const version = safetyDocumentVersion(document);
    await prisma.policyVersion.upsert({
      where: { slug_version: { slug, version } },
      update: {},
      create: {
        slug,
        version,
        title: document.title,
        body: document.markdown,
        sourceUrl: `https://ourdream.ai/safety${document.path}`,
      },
    });
  }
}

async function main() {
  const officialCharacterId =
    process.env.IDREAM_SEED_OFFICIAL_CHARACTER_ID?.trim();
  if (officialCharacterId) {
    const card = officialCharacterSeeds.find(
      (candidate) => candidate.id === officialCharacterId,
    );
    if (!card) {
      throw new Error(
        `Unknown official Character seed: ${officialCharacterId}`,
      );
    }
    // SPEC: Operators may refresh one cold-start Character without replaying
    // unrelated catalog, billing, preset, or control-plane seed mutations.
    await seedCharacters([card]);
    await seedOfficialCatalogQualifications([card]);
    return;
  }
  await seedUsers();
  await seedTags();
  await seedCharacters();
  await seedOfficialCatalogQualifications();
  await seedCommunityCollections();
  await seedOfficialFeedbackItems();
  await seedPlans();
  await seedPresets();
  await seedAdminControlPlane();
  await seedPolicies();
}

main()
  .then(async () => {
    await prisma.$disconnect();
    console.log("[seed] complete");
  })
  .catch(async (error: unknown) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
