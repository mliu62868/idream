import type { Prisma } from "@prisma/client";
import {
  assignWorkflowReferenceSlots,
  workflowRunsWithoutReferences,
} from "@idream/shared/gen-workflow";
import { prisma } from "@/server/lib/db";
import { Errors } from "@/server/lib/errors";
import { generationWorkflowDescriptor } from "@/server/modules/generation/generation-catalog";
import {
  isProductionVideoProfile,
  isDefaultProductionVideoProfile,
} from "@/server/modules/generation/production-video-profile";
import { isExecutableGenerationProfile } from "./generation-profile-catalog";
import { cleanPromptText, imageNegativePrompt } from "./generation-prompt";
import { canonicalSha256 } from "@/server/modules/admin-v2/shared/canonical-json";

export type GenerationReferenceRouteRequirement = {
  readonly assetId: string;
  readonly role: "identity_anchor" | "identity_reference";
};

type GenerationReferenceProfile = {
  readonly profileKey: string;
  readonly version: number;
  readonly runner: string;
  readonly runnerConfig: Prisma.JsonValue | null;
  readonly workflowKey: string | null;
  readonly pipelineModel: string;
};

export async function generationReferenceRouteRequirements(
  visualProfileId: string,
  referenceSetRevisionId?: string,
): Promise<GenerationReferenceRouteRequirement[]> {
  const revision = await prisma.referenceSetRevision.findFirst({
    where: referenceSetRevisionId
      ? { id: referenceSetRevisionId, visualProfileId }
      : { visualProfileId, status: "active" },
    orderBy: { revision: "desc" },
    select: {
      references: {
        orderBy: { position: "asc" },
        select: { mediaAssetId: true, role: true },
      },
    },
  });
  return (
    revision?.references.map((reference) => ({
      assetId: reference.mediaAssetId,
      role: normalizedGenerationReferenceRole(reference.role),
    })) ?? []
  );
}

export function generationRequirementsFromManifest(
  value: unknown,
): GenerationReferenceRouteRequirement[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const record = jsonRecord(entry);
    const assetId = stringFromRecord(record, "mediaAssetId");
    const role = stringFromRecord(record, "role");
    if (
      !assetId ||
      !role ||
      role === "source_image" ||
      role === "look_reference"
    ) {
      return [];
    }
    return [
      {
        assetId,
        role: normalizedGenerationReferenceRole(role),
      },
    ];
  });
}

export function normalizedGenerationReferenceRole(
  role: string,
): GenerationReferenceRouteRequirement["role"] {
  return role === "primary_face" || role === "identity_anchor"
    ? "identity_anchor"
    : "identity_reference";
}

export function generationProfileReferenceIncompatibilities(input: {
  readonly profile: GenerationReferenceProfile;
  readonly workflowDescriptor: Awaited<
    ReturnType<typeof generationWorkflowDescriptor>
  >;
  readonly pinnedReferences: readonly GenerationReferenceRouteRequirement[];
  readonly sourceImageAssetId: string | null;
  readonly lookReferenceAssetId: string | null;
}) {
  const capabilities = generationModelCapabilities(
    input.profile.runnerConfig ?? {},
  );
  const reasons: string[] = [];
  if (
    (input.pinnedReferences.length > 0 || input.lookReferenceAssetId) &&
    !capabilities.referenceImages
  ) {
    reasons.push("profile_reference_images_unsupported");
  }
  if (input.sourceImageAssetId && !capabilities.initImage) {
    reasons.push("profile_source_image_unsupported");
  }
  const workflow = input.workflowDescriptor;
  const requiredRoles = [
    ...input.pinnedReferences.map((reference) => reference.role),
    ...(input.lookReferenceAssetId ? (["look_reference"] as const) : []),
    ...(input.sourceImageAssetId ? (["source_image"] as const) : []),
  ];
  if (!workflow && requiredRoles.length > 0) {
    reasons.push("workflow_descriptor_missing");
  }
  if (workflow) {
    if (
      requiredRoles.length > 0 &&
      (!workflow.capabilities.includes("referenceImages") ||
        workflow.identity.mode === "none")
    ) {
      reasons.push("workflow_reference_images_unsupported");
    }
    const acceptedRoles = new Set(workflow.identity.acceptedRoles);
    if (
      acceptedRoles.size > 0 &&
      requiredRoles.some((role) => !acceptedRoles.has(role))
    ) {
      reasons.push("workflow_reference_role_unsupported");
    }
    const slotAuthority = assignWorkflowReferenceSlots(workflow, requiredRoles);
    if (!slotAuthority.ok) {
      reasons.push(
        slotAuthority.reason === "reference_cardinality_mismatch"
          ? "workflow_reference_cardinality_mismatch"
          : "workflow_reference_slot_assignment_unsupported",
      );
    }
    if (
      input.lookReferenceAssetId &&
      !workflow.identity.supportsLookReference
    ) {
      reasons.push("workflow_look_reference_unsupported");
    }
    if (
      input.sourceImageAssetId &&
      (input.pinnedReferences.length > 0 ||
        Boolean(input.lookReferenceAssetId)) &&
      !workflow.identity.supportsSourceImageWithIdentity
    ) {
      reasons.push("workflow_source_with_identity_unsupported");
    }
  }
  return [...new Set(reasons)];
}

export function assertGenerationProfileCanDispatchReferences(input: {
  readonly profile: GenerationReferenceProfile;
  readonly workflowDescriptor: Awaited<
    ReturnType<typeof generationWorkflowDescriptor>
  >;
  readonly pinnedReferences: readonly GenerationReferenceRouteRequirement[];
  readonly sourceImageAssetId: string | null;
  readonly lookReferenceAssetId: string | null;
}) {
  const incompatibilities = generationProfileReferenceIncompatibilities(input);
  if (incompatibilities.length === 0) return;
  throw Errors.conflict(
    "Selected generation profile cannot preserve the complete pinned Character reference authority",
    {
      profileId: input.profile.profileKey,
      profileVersion: input.profile.version,
      pinnedReferenceAssetIds: input.pinnedReferences.map(
        (reference) => reference.assetId,
      ),
      sourceImageAssetId: input.sourceImageAssetId,
      lookReferenceAssetId: input.lookReferenceAssetId,
      incompatibilities,
    },
  );
}

export type GenerationProfileCatalogScope =
  | "executable"
  | "public_text_to_image"
  | "public_character_image"
  | "public_image_edit";

type GenerationProfileSelectionCommon = {
  readonly requested?: string;
  readonly referenceRequirements?: {
    readonly pinnedReferences: readonly GenerationReferenceRouteRequirement[];
    readonly sourceImageAssetId: string | null;
    readonly lookReferenceAssetId: string | null;
  };
  readonly accessibleEntitlements?: Readonly<Record<string, Prisma.JsonValue>>;
};

export type GenerationProfileSelectionInput =
  | (GenerationProfileSelectionCommon & {
      readonly mode: "image";
      readonly catalogScope?: GenerationProfileCatalogScope;
    })
  | (GenerationProfileSelectionCommon & {
      readonly mode: "video";
      readonly catalogScope?: "executable";
    });

export async function selectGenerationProfile(
  input: GenerationProfileSelectionInput,
) {
  const {
    mode,
    requested,
    referenceRequirements,
    catalogScope = "executable",
    accessibleEntitlements,
  } = input;
  const where: Prisma.GenerationModelProfileWhereInput = {
    mode,
    status: "active",
    enabled: true,
    OR: requested
      ? [
          { profileKey: requested },
          { id: requested },
          { pipelineModel: requested },
        ]
      : undefined,
  };
  const queriedCandidates = await prisma.generationModelProfile.findMany({
    where,
    orderBy: requested
      ? [{ version: "desc" }]
      : [{ costMultiplier: "asc" }, { version: "desc" }],
  });
  // Pixel enhancement has its own source/hash quote; a generic image request
  // cannot select it as a cheaper character/text generation route.
  const generationCandidates = queriedCandidates.filter(
    (candidate) => generationProfilePublicSelection(candidate).surface !== "gallery_enhance",
  );
  const automaticCandidates = requested
    ? generationCandidates
    : generationCandidates.filter(
        (candidate) => !generationProfileIsExplicitSelectionOnly(candidate),
      );
  const eligibleCandidates =
    mode === "video"
      ? automaticCandidates.filter(
          (candidate) =>
            isProductionVideoProfile(candidate) &&
            (requested || isDefaultProductionVideoProfile(candidate)) &&
            isExecutableGenerationProfile(candidate),
        )
      : catalogScope === "public_text_to_image"
        ? await filterPublicTextToImageGenerationProfiles(automaticCandidates)
        : catalogScope === "public_character_image"
          ? await filterPublicCharacterImageGenerationProfiles(automaticCandidates)
        : catalogScope === "public_image_edit"
          ? (
              await projectPublicImageEditGenerationProfiles(
                automaticCandidates,
              )
            ).map(({ profile }) => profile)
          : automaticCandidates.filter(isExecutableGenerationProfile);
  const accessibleCandidates =
    !requested && accessibleEntitlements
      ? eligibleCandidates.filter(
          (candidate) =>
            !candidate.requiredEntitlement ||
            Boolean(accessibleEntitlements[candidate.requiredEntitlement]),
        )
      : eligibleCandidates;
  const gatedCandidates =
    !requested && accessibleEntitlements
      ? eligibleCandidates.filter(
          (candidate) => !accessibleCandidates.includes(candidate),
        )
      : [];
  if (referenceRequirements) {
    for (const candidateGroup of [accessibleCandidates, gatedCandidates]) {
      for (const candidate of candidateGroup) {
        const workflowDescriptor = await generationWorkflowDescriptor(
          candidate.workflowKey ?? candidate.pipelineModel,
        );
        if (
          generationProfileReferenceIncompatibilities({
            profile: candidate,
            workflowDescriptor,
            ...referenceRequirements,
          }).length === 0
        ) {
          return candidate;
        }
      }
    }
    if (eligibleCandidates.length === 0) {
      if (requested) {
        throw Errors.conflict("Requested generation profile is unavailable", {
          mode,
          requestedProfile: requested,
        });
      }
      throw Errors.unavailable(
        "No active generation model profile is configured",
        { mode, reason: "no_active_model" },
      );
    }
    throw Errors.conflict(
      requested
        ? "The selected generation profile cannot preserve pinned Character references"
        : "No active generation profile can preserve pinned Character references",
      {
        requestedProfile: requested ?? null,
        pinnedReferenceAssetIds: referenceRequirements.pinnedReferences.map(
          (reference) => reference.assetId,
        ),
        sourceImageAssetId: referenceRequirements.sourceImageAssetId,
        lookReferenceAssetId: referenceRequirements.lookReferenceAssetId,
      },
    );
  }
  const requestedProfile = requested ? eligibleCandidates[0] : null;
  if (requested && !requestedProfile) {
    throw Errors.conflict("Requested generation profile is unavailable", {
      mode,
      requestedProfile: requested,
    });
  }
  const fallbackProfile =
    requestedProfile ??
    accessibleCandidates[0] ??
    gatedCandidates[0] ??
    eligibleCandidates[0];
  if (!fallbackProfile) {
    throw Errors.unavailable(
      "No active generation model profile is configured",
      { mode, reason: "no_active_model" },
    );
  }
  return fallbackProfile;
}

export async function findActiveRecipe(
  mode: "image" | "video",
  useCase: string,
  db: Pick<Prisma.TransactionClient, "generationRecipe"> = prisma,
) {
  return db.generationRecipe.findFirst({
    where: { mode, useCase, status: "active" },
    // Versions are ordered within a key; the newest publication owns the default across keys.
    orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { version: "desc" }, { id: "asc" }],
  });
}

export async function selectRecipe(
  mode: "image" | "video",
  useCase: string,
  db: Pick<Prisma.TransactionClient, "generationRecipe"> = prisma,
) {
  const recipe = await findActiveRecipe(mode, useCase, db);
  if (!recipe) {
    throw Errors.unavailable(
      "No active generation prompt recipe is configured",
      { mode, useCase, reason: "no_active_recipe" },
    );
  }
  return recipe;
}

type RecipeNegativeInput = Pick<Prisma.GenerationRecipeGetPayload<Record<string, never>>, "recipeKey" | "version" | "useCase" | "negativeBase">;
export type NegativeRecipeSnapshot = { recipeKey: string; version: number; body: string };

// An optional negative recipe supplements the selected image recipe; it never selects or replaces that image recipe.
// The draft override is only for validating exactly the negative version that an operator is about to publish.
export async function resolveImageRecipeNegative(
  recipe: RecipeNegativeInput,
  db: Pick<Prisma.TransactionClient, "generationRecipe"> = prisma,
  draftNegative?: NegativeRecipeSnapshot,
) {
  const selected = draftNegative ?? await db.generationRecipe.findFirst({
    where: { mode: "negative", useCase: recipe.useCase, status: "active" },
    orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { version: "desc" }, { id: "asc" }],
    select: { recipeKey: true, version: true, body: true },
  });
  const negativeRecipe = selected ? { recipeKey: selected.recipeKey, version: selected.version, body: selected.body } : null;
  const combinedBase = negativeRecipe ? cleanPromptText([recipe.negativeBase, negativeRecipe.body].filter(Boolean).join(", "), Infinity) : null;
  // The production default assembler has a 700-character base budget. A validated
  // negative publication must not promise exclusions that this assembler drops.
  if (combinedBase && combinedBase.length > 700) {
    throw Errors.badRequest("Shorten the combined image base and negative recipe body to 700 characters.");
  }
  return {
    base: negativeRecipe ? imageNegativePrompt(combinedBase, null) : recipe.negativeBase,
    negativeRecipe,
    promptRecipeFingerprint: canonicalSha256({ recipeKey: recipe.recipeKey, recipeVersion: recipe.version, negativeBase: recipe.negativeBase, negativeRecipe }),
  };
}

type PublicTextToImageGenerationProfile = {
  readonly mode: string;
  readonly runner: string;
  readonly runnerConfig: Prisma.JsonValue | null;
  readonly workflowKey: string | null;
  readonly pipelineModel: string;
  readonly allowedOrientations: Prisma.JsonValue;
  readonly maxCount: number;
  readonly rolloutPercent: number;
};

export function generationProfileDeclaresTextToImage(profile: {
  readonly runnerConfig: Prisma.JsonValue | null;
}) {
  return jsonRecord(jsonRecord(profile.runnerConfig).capabilities)
    .textToImage === true;
}

async function isPublicTextToImageGenerationProfile(
  profile: PublicTextToImageGenerationProfile,
) {
  if (
    profile.mode !== "image" ||
    !isExecutableGenerationProfile(profile)
  ) {
    return false;
  }

  const configuredCapabilities = jsonRecord(
    jsonRecord(profile.runnerConfig).capabilities,
  );
  const configuredTextToImage = configuredCapabilities.textToImage;
  if (configuredTextToImage === false) return false;

  const workflow = await generationWorkflowDescriptor(
    profile.workflowKey ?? profile.pipelineModel,
  );
  // INVARIANT: no descriptor, no public route. This used to admit a profile
  // whose runner was anything but `comfyui` — the legacy OpenAI-compatible
  // gateway took a bare model name and had no workflow to describe. That adapter
  // and its runner values retired on 2026-09-12, so `comfyui` is the only runner
  // left and the exception could never fire again; leaving it in would only
  // promise a route that nothing can execute.
  if (!workflow) return false;
  return workflowRunsWithoutReferences(workflow);
}

export async function filterPublicTextToImageGenerationProfiles<
  T extends PublicTextToImageGenerationProfile,
>(profiles: readonly T[]): Promise<T[]> {
  const eligibility = await Promise.all(
    profiles.map(async (profile) => ({
      profile,
      eligible: await isPublicTextToImageGenerationProfile(profile),
    })),
  );
  return eligibility.flatMap(({ profile, eligible }) =>
    eligible ? [profile] : [],
  );
}

/** Public choices can use routes already eligible for automatic Character
 * generation, or routes explicitly published for image editing. Experimental
 * explicit-only routes still need their own public publication authority. */
export async function filterPublicCharacterImageGenerationProfiles<
  T extends PublicTextToImageGenerationProfile,
>(profiles: readonly T[]): Promise<T[]> {
  const results = await Promise.all(profiles.map(async (profile) => {
    const publication = generationProfilePublicSelection(profile);
    if (profile.mode !== "image" || !isExecutableGenerationProfile(profile) ||
      !generationModelCapabilities(profile.runnerConfig ?? {}).referenceImages ||
      publication.surface === "gallery_enhance" ||
      (publication.explicitOnly === true && !["generator_character_image", "generator_image_edit"].includes(String(publication.surface)))) return false;
    const workflow = await generationWorkflowDescriptor(profile.workflowKey ?? profile.pipelineModel);
    return workflow && workflow.version === jsonRecord(profile.runnerConfig).workflowVersion &&
      workflow.capabilities.includes("referenceImages") && workflow.identity.mode !== "none"
      ? true : false;
  }));
  return profiles.filter((_, index) => results[index]);
}

export async function selectableCharacterGenerationProfiles(input: {
  pinnedReferences: readonly GenerationReferenceRouteRequirement[];
  sourceImageAssetId: string | null;
  lookReferenceAssetId: string | null;
  entitlements: Readonly<Record<string, Prisma.JsonValue>>;
}) {
  const profiles = await filterPublicCharacterImageGenerationProfiles(await prisma.generationModelProfile.findMany({
    where: { mode: "image", status: "active", enabled: true },
    orderBy: [{ costMultiplier: "asc" }, { label: "asc" }, { version: "desc" }],
  }));
  const choices = await Promise.all(profiles.map(async (profile) => {
    if (profile.requiredEntitlement && !input.entitlements[profile.requiredEntitlement]) return null;
    const workflowDescriptor = await generationWorkflowDescriptor(profile.workflowKey ?? profile.pipelineModel);
    return generationProfileReferenceIncompatibilities({ profile, workflowDescriptor, ...input }).length === 0 ? profile : null;
  }));
  const seen = new Set<string>();
  return choices.filter((profile): profile is NonNullable<typeof profile> => {
    if (!profile || seen.has(profile.profileKey)) return false;
    seen.add(profile.profileKey);
    return true;
  });
}

export type PublicImageEditReferenceMode =
  | "source_only"
  | "identity_source";

function generationProfilePublicSelection(profile: {
  readonly runnerConfig: Prisma.JsonValue | null;
}) {
  return jsonRecord(jsonRecord(profile.runnerConfig).publicSelection);
}

export function generationProfileIsExplicitSelectionOnly(profile: {
  readonly runnerConfig: Prisma.JsonValue | null;
}) {
  return generationProfilePublicSelection(profile).explicitOnly === true;
}

export async function projectPublicImageEditGenerationProfiles<
  T extends PublicTextToImageGenerationProfile,
>(profiles: readonly T[]) {
  const projections = await Promise.all(
    profiles.map(async (profile) => {
      const publicSelection = generationProfilePublicSelection(profile);
      if (
        publicSelection.surface !== "generator_image_edit" ||
        profile.mode !== "image" ||
        !isExecutableGenerationProfile(profile) ||
        !generationModelCapabilities(profile.runnerConfig ?? {}).initImage
      ) {
        return null;
      }
      const workflow = await generationWorkflowDescriptor(
        profile.workflowKey ?? profile.pipelineModel,
      );
      if (
        !workflow ||
        jsonRecord(profile.runnerConfig).workflowVersion !== workflow.version ||
        !workflow.capabilities.includes("img2img") ||
        !workflow.inputs.some(
          (input) =>
            input.type === "image" &&
            "referenceRoles" in input &&
            input.referenceRoles?.includes("source_image"),
        )
      ) {
        return null;
      }
      const referenceMode: PublicImageEditReferenceMode =
        workflow.identity.supportsSourceImageWithIdentity
          ? "identity_source"
          : "source_only";
      return { profile, referenceMode, workflowDescriptor: workflow };
    }),
  );
  return projections.flatMap((projection) =>
    projection ? [projection] : [],
  );
}

function generationModelCapabilities(runnerConfig: Prisma.JsonValue) {
  const config = jsonRecord(runnerConfig);
  const capabilities = jsonRecord(config.capabilities);
  return {
    textToImage: booleanFromRecord(capabilities, "textToImage", true),
    stableSeed: booleanFromRecord(capabilities, "stableSeed", true),
    referenceImages: booleanFromRecord(
      capabilities,
      "referenceImages",
      false,
    ),
    initImage: booleanFromRecord(capabilities, "initImage", false),
    lora: booleanFromRecord(capabilities, "lora", false),
  };
}

function jsonRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringFromRecord(value: Record<string, unknown>, key: string) {
  const child = value[key];
  return typeof child === "string" && child.trim() ? child.trim() : undefined;
}

function booleanFromRecord(
  value: Record<string, unknown>,
  key: string,
  fallback: boolean,
) {
  const child = value[key];
  return typeof child === "boolean" ? child : fallback;
}
