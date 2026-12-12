-- Product decision 2026-12-12: Qwen-Image-2.1-Uncensored-Omni (step 90000,
-- INT8 ConvRot) with its merged eight-step Turbo LoRA replaces the RedCraft 3.0
-- / FineView checkpoint on every Qwen 2.1 image route. Evidence:
-- docs/research/OMNI_VS_REDCRAFT_NSFW_AB_2026-12-11.md.
--
-- Route keys (profileKey, pipelineModel, workflowKey) stay stable; only the
-- weights, recipe and workflow descriptor pins change. Install the matching
-- descriptors (redcraft-qw21t v4, img2img v7, multi-identity v8,
-- multi-reference v9), the Omni weight and the Turbo LoRA first, and quiesce
-- Generation admission through the repository PM2 wrapper.
--
-- Each active RedCraft row is archived, not edited, so historical Jobs,
-- Attempts, assets and ledger entries keep their exact pins. Pending affected
-- image work or a drifted configuration aborts the cutover; replay is inert.
BEGIN;
LOCK TABLE generation_model_profiles IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE generation_jobs IN SHARE MODE;
DO $$
DECLARE
  route record;
  previous_profile generation_model_profiles%ROWTYPE;
  profile_count integer;
  next_version integer;
  model_root text;
  omni_config jsonb;
  redcraft_sha constant text := '712b44d2a79b30ed1aa11f19fc4e2cd0f1f46a43dc3bde5d6fe2a07e36b68f0f';
  omni_sha constant text := '90ad49ec21d9477f8ae4f976ba9a9a5d97b8c4248b813eae2cc214a2f50f490e';
  workflow_keys text[] := ARRAY[
    'redcraft-qw21t','qwen-image-edit-img2img',
    'qwen-image-edit-multi-identity','qwen-image-edit-multi-reference'
  ];
BEGIN
  IF EXISTS (
    SELECT 1 FROM generation_jobs job
    WHERE job.status IN ('queued','moderating_input','running','moderating_output')
      AND (job.model LIKE 'redcraft%' OR job.controls->>'workflowKey' = ANY(workflow_keys))
  ) OR EXISTS (
    -- 'unknown' is terminal (finishedAt set) and awaits reconciliation only;
    -- it never executes again, so it does not block a weight change.
    SELECT 1 FROM generation_attempts
    WHERE "workflowKey" = ANY(workflow_keys) AND status IN ('queued','running')
  ) THEN
    RAISE EXCEPTION 'Pending Qwen 2.1 image work must finish before the Omni cutover';
  END IF;

  FOR route IN SELECT * FROM (VALUES
    ('profile_image_default_v1','redcraft-qw21t','redcraft-qw21t',3,4,'Default image · Qwen 2.1 Omni'),
    ('character-image-single-identity-redcraft','redcraft-image-edit','qwen-image-edit-img2img',6,7,
      'Character Single-Reference Identity (Qwen 2.1 Omni)'),
    ('chat-image-edit','redcraft-image-edit','qwen-image-edit-img2img',6,7,'Chat Image Edit (Qwen 2.1 Omni)'),
    ('character-image-variation','redcraft-multi-reference','qwen-image-edit-multi-reference',8,9,
      'Character Image Variation (Qwen 2.1 Omni)'),
    ('character-image-multi-identity','redcraft-multi-identity','qwen-image-edit-multi-identity',7,8,
      'Character Multi-Reference Identity (Qwen 2.1 Omni)')
  ) AS definitions(profile_key,pipeline_model,workflow_key,old_pin,new_pin,label)
  LOOP
    SELECT count(*) INTO profile_count FROM generation_model_profiles
      WHERE "profileKey" = route.profile_key AND status = 'active';
    IF profile_count <> 1 THEN
      RAISE EXCEPTION 'Expected exactly one active image profile for %, found %', route.profile_key, profile_count;
    END IF;
    SELECT * INTO STRICT previous_profile FROM generation_model_profiles
      WHERE "profileKey" = route.profile_key AND status = 'active';

    IF previous_profile."runnerConfig"->>'diffusionModelSha256' = omni_sha
      AND previous_profile."runnerConfig"->>'workflowVersion' = route.new_pin::text
    THEN CONTINUE; END IF; -- already published

    -- Deployment paths come from the published row, never from the SQL host.
    model_root := previous_profile."runnerConfig"->>'diffusionModelPath';
    IF previous_profile.mode IS DISTINCT FROM 'image' OR previous_profile.runner IS DISTINCT FROM 'comfyui'
      OR previous_profile."pipelineModel" IS DISTINCT FROM route.pipeline_model
      OR previous_profile."workflowKey" IS DISTINCT FROM route.workflow_key
      OR previous_profile."runnerConfig"->>'apiModelId' IS DISTINCT FROM route.pipeline_model
      OR previous_profile."runnerConfig"->>'workflowVersion' IS DISTINCT FROM route.old_pin::text
      OR previous_profile."runnerConfig"->>'diffusionModelSha256' IS DISTINCT FROM redcraft_sha
      OR previous_profile."runnerConfig"->>'workflowPath' NOT LIKE '%/' || route.workflow_key || '.json'
      OR model_root IS NULL
      OR model_root !~ '^/.+/diffusion_models/fineview_qw21_turbo_fixed_int8\.safetensors$'
      OR model_root ~ '/\.{1,2}/'
      OR previous_profile."sourceModelPath" IS DISTINCT FROM model_root
      OR previous_profile.steps IS DISTINCT FROM 6 OR previous_profile.sampler IS DISTINCT FROM 'er_sde'
      OR previous_profile.scheduler IS DISTINCT FROM 'simple' OR previous_profile."cfgScale" IS DISTINCT FROM 1
      OR previous_profile."publishedAt" IS NULL OR previous_profile."archivedAt" IS NOT NULL
    THEN RAISE EXCEPTION 'Image profile % differs from the released RedCraft configuration', route.profile_key; END IF;
    model_root := regexp_replace(model_root, '/diffusion_models/fineview_qw21_turbo_fixed_int8\.safetensors$', '');

    -- Keep encoder, VAE, capabilities, selection and template semantics.
    omni_config := previous_profile."runnerConfig" || jsonb_build_object(
      'civitaiModelId',3034876,'civitaiVersionId',3448331,'civitaiFileId',3352482,
      'diffusionModelPath',model_root || '/diffusion_models/chatrlabs_omni_qw21_step90000_int8_convrot.safetensors',
      'diffusionModelSha256',omni_sha,
      'turboLora',jsonb_build_object(
        'path',model_root || '/loras/chatrlabs-omni-turbo-8step-fp32.safetensors',
        'sha256','77e8863bed85e7baebd31e242810a708e11071674e42b7c21b0ff9c88cd94b43',
        'repository','chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1',
        'rank',64,'strength',1,'merged',true),
      'precisionPolicy','int8_bf16_resident_mps_merged_lora',
      'workflowVersion',route.new_pin
    );

    SELECT max(version) + 1 INTO next_version FROM generation_model_profiles WHERE "profileKey" = route.profile_key;
    -- Billing, entitlements, rollout, dimensions and batch capacity carry over.
    INSERT INTO generation_model_profiles SELECT (jsonb_populate_record(
      NULL::generation_model_profiles, to_jsonb(previous_profile) || jsonb_build_object(
        'id',route.profile_key || '-omni-v' || next_version,
        'label',route.label,
        'sourceModelPath',omni_config->>'diffusionModelPath','convertedModelPath',NULL,
        'runnerConfig',omni_config,'steps',8,'sampler','euler','scheduler','simple',
        'version',next_version,'status','active',
        'dryRunSummary',jsonb_build_object('status','not_run','source','2026-12-12-omni-default-image-model',
          'previousProfileId',previous_profile.id,
          'notes','Configuration publication; live qualification is recorded separately.'),
        'publishedAt',CURRENT_TIMESTAMP,'archivedAt',NULL,'createdAt',CURRENT_TIMESTAMP,'updatedAt',CURRENT_TIMESTAMP
      )
    )).*;
    UPDATE generation_model_profiles SET status = 'archived',"archivedAt" = CURRENT_TIMESTAMP,"updatedAt" = CURRENT_TIMESTAMP
      WHERE id = previous_profile.id;
  END LOOP;
END $$;
COMMIT;
