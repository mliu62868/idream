import type pg from "pg";
import { describe, expect, it } from "vitest";
import {
  createHistoricalJob, createHistoricalProfile, expectHistoricalCutoverRejected,
  historicalCutoverSql, historicalProfiles as profiles, withHistoricalImageCatalog,
} from "./historical-image-cutover-fixtures";

const sql = await historicalCutoverSql(new URL("../../../db/sql/2026-12-12-omni-default-image-model.sql", import.meta.url));
const fastSql = await historicalCutoverSql(new URL("../../../db/sql/2026-12-12-omni-fast-preview-profile.sql", import.meta.url));
const easyCacheSql = await historicalCutoverSql(new URL("../../../db/sql/2026-12-12-omni-step-cache-default.sql", import.meta.url));
const modelRoot = "/srv/shared models";
const workflowRoot = "/srv/idream/packages/gen/workflows";
const omniSha = "90ad49ec21d9477f8ae4f976ba9a9a5d97b8c4248b813eae2cc214a2f50f490e";

// The released RedCraft / FineView rows (2026-10-23 unification), explicit here
// because the current seed already publishes Omni.
const redcraftConfig = {
  baseModel: "Qwen-Image 2.1", civitaiModelId: 958009, civitaiVersionId: 3407259, civitaiFileId: 3299030,
  diffusionModelPath: `${modelRoot}/diffusion_models/fineview_qw21_turbo_fixed_int8.safetensors`,
  diffusionModelSha256: "712b44d2a79b30ed1aa11f19fc4e2cd0f1f46a43dc3bde5d6fe2a07e36b68f0f",
  textEncoderPath: `${modelRoot}/text_encoders/qwen3vl_8b_int8_convrot.safetensors`,
  textEncoderSha256: "8bfd0f6e12abf2d2d697ecc888e5e90b0d6741d6708f05799f53afa560452e8f",
  textEncoderPrecision: "int8_convrot", textEncoderDevice: "mps", conditioningPasses: 1,
  vaePath: `${modelRoot}/vae/texture_fix_vae_for_qwen_image_2.1_bf16.safetensors`,
  vaeSha256: "36f56608b02077a50a08ea3dbcdb88351298ceba49948f41f9f87186378e6908",
  vaeTemporalPadding: "torch_cat", precisionPolicy: "int8_exact_bf16_resident_mps",
};
const routes = [
  { profileKey: "profile_image_default_v1", pipelineModel: "redcraft-qw21t", workflowKey: "redcraft-qw21t", pin: 3, next: 4, cost: 1, maxCount: 4,
    semantics: { publicSelection: { surface: "generator_image_edit" }, capabilities: { textToImage: true, lora: false } } },
  { profileKey: "character-image-single-identity-redcraft", pipelineModel: "redcraft-image-edit", workflowKey: "qwen-image-edit-img2img", pin: 6, next: 7, cost: 1.3, maxCount: 1,
    semantics: { templateIntent: "single_face_reference_identity_restaging", publicSelection: { explicitOnly: true }, capabilities: { textToImage: false, lora: false } } },
  { profileKey: "chat-image-edit", pipelineModel: "redcraft-image-edit", workflowKey: "qwen-image-edit-img2img", pin: 6, next: 7, cost: 1, maxCount: 1,
    semantics: { publicSelection: { surface: "generator_image_edit" }, capabilities: { textToImage: false, lora: false } } },
  { profileKey: "character-image-variation", pipelineModel: "redcraft-multi-reference", workflowKey: "qwen-image-edit-multi-reference", pin: 8, next: 9, cost: 1.5, maxCount: 1,
    semantics: { publicSelection: { surface: "generator_image_edit" }, capabilities: { textToImage: false, lora: false } } },
  { profileKey: "character-image-multi-identity", pipelineModel: "redcraft-multi-identity", workflowKey: "qwen-image-edit-multi-identity", pin: 7, next: 8, cost: 1.4, maxCount: 1,
    semantics: { capabilities: { textToImage: false, initImage: false, lora: false } } },
] as const;

async function prepareRedcraftCatalog(client: pg.Client) {
  for (const route of routes) {
    await createHistoricalProfile(client, {
      id: `${route.profileKey}-redcraft`, profileKey: route.profileKey, label: `${route.profileKey} (RedCraft / FineView)`,
      pipelineModel: route.pipelineModel, workflowKey: route.workflowKey, version: route.pin + 10,
      sourceModelPath: redcraftConfig.diffusionModelPath, convertedModelPath: null, modelFormat: "safetensors",
      defaultWidth: 832, defaultHeight: 1024, steps: 6, sampler: "er_sde", scheduler: "simple", cfgScale: 1,
      costMultiplier: route.cost, maxCount: route.maxCount, concurrencyLimit: 1, enabled: true, rolloutPercent: 100,
      runnerConfig: { ...redcraftConfig, ...route.semantics, apiModelId: route.pipelineModel, workflowVersion: route.pin,
        workflowPath: `${workflowRoot}/${route.workflowKey}.json` },
    });
  }
}

describe("Qwen 2.1 Omni default image cutover", () => {
  it("publishes Omni on every Qwen route, keeps route keys and billing, archives RedCraft, and replays inertly", async () => withHistoricalImageCatalog(async (client) => {
    await prepareRedcraftCatalog(client);
    const before = await profiles(client);
    await client.query(sql);
    const after = await profiles(client);
    for (const route of routes) {
      const previous = before.find((p) => p.profileKey === route.profileKey);
      expect(after.find((p) => p.id === previous?.id)).toEqual({ ...previous, status: "archived", archivedAt: expect.any(Date), updatedAt: expect.any(Date) });
      const current = after.find((p) => p.profileKey === route.profileKey && p.status === "active");
      expect(current).toMatchObject({
        id: `${route.profileKey}-omni-v${route.pin + 11}`, version: route.pin + 11,
        pipelineModel: route.pipelineModel, workflowKey: route.workflowKey,
        sourceModelPath: `${modelRoot}/diffusion_models/chatrlabs_omni_qw21_step90000_int8_convrot.safetensors`,
        steps: 8, sampler: "euler", scheduler: "simple", cfgScale: 1,
        costMultiplier: route.cost, maxCount: route.maxCount, enabled: true, rolloutPercent: 100,
        runnerConfig: {
          ...redcraftConfig, ...route.semantics, apiModelId: route.pipelineModel,
          workflowPath: `${workflowRoot}/${route.workflowKey}.json`, workflowVersion: route.next,
          civitaiModelId: 3034876, civitaiVersionId: 3448331, civitaiFileId: 3352482,
          diffusionModelPath: `${modelRoot}/diffusion_models/chatrlabs_omni_qw21_step90000_int8_convrot.safetensors`,
          diffusionModelSha256: omniSha, precisionPolicy: "int8_bf16_resident_mps_merged_lora",
          turboLora: {
            path: `${modelRoot}/loras/chatrlabs-omni-turbo-8step-fp32.safetensors`,
            sha256: "77e8863bed85e7baebd31e242810a708e11071674e42b7c21b0ff9c88cd94b43",
            repository: "chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1", rank: 64, strength: 1, merged: true,
          },
        },
        dryRunSummary: { source: "2026-12-12-omni-default-image-model", previousProfileId: previous?.id },
      });
      expect(current?.label).toContain("Qwen 2.1 Omni");
    }
    await client.query(sql);
    expect(await profiles(client)).toEqual(after);
  }));

  it("refuses pending Qwen image work and drifted RedCraft rows without writing", async () => withHistoricalImageCatalog(async (client) => {
    await prepareRedcraftCatalog(client);
    const job = await createHistoricalJob(client, {
      id: "test-omni-pending-job", mode: "image", status: "queued", model: "redcraft-image-edit",
      profileId: "chat-image-edit", controls: { workflowKey: "qwen-image-edit-img2img", workflowVersion: 6 },
    });
    await expectHistoricalCutoverRejected(client, sql, "Pending Qwen 2.1 image work must finish");
    await client.query("UPDATE generation_jobs SET status = 'completed' WHERE id = $1", [job.id]);

    for (const [field, value] of [["diffusionModelSha256", "0".repeat(64)], ["workflowVersion", 5]] as const) {
      await client.query(`UPDATE generation_model_profiles SET "runnerConfig" = jsonb_set("runnerConfig", $1::text[], to_jsonb($2::text::jsonb))
        WHERE "profileKey" = 'chat-image-edit'`, [`{${field}}`, JSON.stringify(value)]);
      await expectHistoricalCutoverRejected(client, sql, "differs from the released RedCraft configuration");
      await client.query(`UPDATE generation_model_profiles SET "runnerConfig" = jsonb_set("runnerConfig", $1::text[], to_jsonb($2::text::jsonb))
        WHERE "profileKey" = 'chat-image-edit'`, [`{${field}}`, JSON.stringify(field === "workflowVersion" ? 6 : redcraftConfig.diffusionModelSha256)]);
    }
    await client.query(`UPDATE generation_model_profiles SET "runnerConfig" = jsonb_set("runnerConfig", '{diffusionModelPath}', to_jsonb('/srv/../diffusion_models/fineview_qw21_turbo_fixed_int8.safetensors'::text)),
      "sourceModelPath" = '/srv/../diffusion_models/fineview_qw21_turbo_fixed_int8.safetensors' WHERE "profileKey" = 'chat-image-edit'`);
    await expectHistoricalCutoverRejected(client, sql, "differs from the released RedCraft configuration");
  }));
});

describe("Qwen 2.1 Omni fast preview profile", () => {
  it("adds an explicit-only four-step text route from the published default and replays inertly", async () => withHistoricalImageCatalog(async (client) => {
    await prepareRedcraftCatalog(client);
    await expectHistoricalCutoverRejected(client, fastSql, "run 2026-12-12-omni-default-image-model.sql first");
    await client.query(sql);
    const before = await profiles(client);
    await client.query(fastSql);
    const after = await profiles(client);
    expect(after.filter((p) => p.profileKey !== "profile_image_fast_v1")).toEqual(before);
    const standard = before.find((p) => p.profileKey === "profile_image_default_v1" && p.status === "active");
    const fast = after.filter((p) => p.profileKey === "profile_image_fast_v1");
    expect(fast).toHaveLength(1);
    const { publicSelection: _publicSelection, ...standardConfig } = standard!.runnerConfig as Record<string, unknown>;
    expect(fast[0]).toMatchObject({
      id: "profile_image_fast_v1-omni-v1", version: 1, status: "active",
      pipelineModel: "omni-qw21-turbo4", workflowKey: "omni-qw21-turbo4",
      sourceModelPath: standard!.sourceModelPath, steps: 4, sampler: "euler", scheduler: "simple", cfgScale: 1,
      costMultiplier: 0.5, maxCount: 4, requiredEntitlement: null, enabled: true, rolloutPercent: 100,
      allowedOrientations: standard!.allowedOrientations,
      runnerConfig: {
        ...standardConfig, apiModelId: "omni-qw21-turbo4", workflowVersion: 1,
        workflowPath: `${workflowRoot}/omni-qw21-turbo4.json`,
        turboLora: {
          path: `${modelRoot}/loras/chatrlabs-omni-turbo-4step-fp32.safetensors`,
          sha256: "9d46f2cfcf01d6980017b72e2ea11ab6ca937cd9495cb9185665e352fba543fc",
          repository: "chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1", rank: 64, strength: 1, merged: true,
        },
        publicSelection: { explicitOnly: true },
        capabilities: { textToImage: true, stableSeed: true, referenceImages: false, initImage: false, lora: false },
      },
    });
    await client.query(fastSql);
    expect(await profiles(client)).toEqual(after);
    await client.query(`UPDATE generation_model_profiles SET "workflowKey" = 'redcraft-qw21t' WHERE "profileKey" = 'profile_image_fast_v1'`);
    await expectHistoricalCutoverRejected(client, fastSql, "already exists with a different configuration");
  }));
});

describe("Qwen 2.1 Omni default EasyCache", () => {
  const stepCache = { node: "EasyCache", reuseThreshold: 0.2, startPercent: 0.15, endPercent: 0.95 };

  it("republishes only the default route on workflow v5 with the step cache and replays inertly", async () => withHistoricalImageCatalog(async (client) => {
    await prepareRedcraftCatalog(client);
    await expectHistoricalCutoverRejected(client, easyCacheSql, "differs from the published Omni v4 configuration");
    await client.query(sql);
    const before = await profiles(client);
    await client.query(easyCacheSql);
    const after = await profiles(client);
    const previous = before.find((p) => p.profileKey === "profile_image_default_v1" && p.status === "active")!;
    expect(after.find((p) => p.id === previous.id)).toEqual({ ...previous, status: "archived", archivedAt: expect.any(Date), updatedAt: expect.any(Date) });
    const current = after.filter((p) => p.profileKey === "profile_image_default_v1" && p.status === "active");
    expect(current).toHaveLength(1);
    expect(current[0]).toEqual({
      ...previous, id: `profile_image_default_v1-omni-easycache-v${previous.version + 1}`, version: previous.version + 1,
      runnerConfig: { ...(previous.runnerConfig as Record<string, unknown>), workflowVersion: 5, stepCache },
      dryRunSummary: expect.objectContaining({ source: "2026-12-12-omni-step-cache-default", previousProfileId: previous.id }),
      publishedAt: expect.any(Date), createdAt: expect.any(Date), updatedAt: expect.any(Date),
    });
    // Edit, identity and variation routes keep their uncached workflows.
    expect(after.filter((p) => p.profileKey !== "profile_image_default_v1"))
      .toEqual(before.filter((p) => p.profileKey !== "profile_image_default_v1"));
    await client.query(easyCacheSql);
    expect(await profiles(client)).toEqual(after);

    // The fast preview can still be added afterwards, without the step cache.
    await client.query(fastSql);
    const fast = (await profiles(client)).find((p) => p.profileKey === "profile_image_fast_v1");
    expect(fast?.runnerConfig).toMatchObject({ workflowVersion: 1, apiModelId: "omni-qw21-turbo4" });
    expect(fast?.runnerConfig).not.toHaveProperty("stepCache");
  }));

  it("refuses pending default-route work and a drifted default without writing", async () => withHistoricalImageCatalog(async (client) => {
    await prepareRedcraftCatalog(client);
    await client.query(sql);
    const job = await createHistoricalJob(client, {
      id: "test-easycache-pending-job", mode: "image", status: "running", model: "redcraft-qw21t",
      profileId: "profile_image_default_v1", controls: { workflowKey: "redcraft-qw21t", workflowVersion: 4 },
    });
    await expectHistoricalCutoverRejected(client, easyCacheSql, "Pending default image work must finish");
    await client.query("UPDATE generation_jobs SET status = 'completed' WHERE id = $1", [job.id]);
    await client.query(`UPDATE generation_model_profiles SET steps = 6
      WHERE "profileKey" = 'profile_image_default_v1' AND status = 'active'`);
    await expectHistoricalCutoverRejected(client, easyCacheSql, "differs from the published Omni v4 configuration");
  }));
});
