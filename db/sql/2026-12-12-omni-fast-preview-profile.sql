-- Product decision 2026-12-12: add an explicit-only four-step fast preview
-- image profile next to the Omni default. Evidence (latency and quality versus
-- eight steps): docs/research/OMNI_VS_REDCRAFT_NSFW_AB_2026-12-11.md.
--
-- Run after 2026-12-12-omni-default-image-model.sql. Install the
-- omni-qw21-turbo4 v1 descriptor and the four-step Turbo LoRA first. The new
-- profile copies the published Omni default's model, encoder and VAE pins and
-- swaps only the workflow, LoRA and step count. It is text-to-image only,
-- costs half the default and is never chosen automatically (explicitOnly).
-- Adding a profile does not touch Jobs or other profiles; replay is inert.
BEGIN;
LOCK TABLE generation_model_profiles IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  standard generation_model_profiles%ROWTYPE;
  profile_count integer;
  fast_config jsonb;
  omni_sha constant text := '90ad49ec21d9477f8ae4f976ba9a9a5d97b8c4248b813eae2cc214a2f50f490e';
  turbo4_sha constant text := '9d46f2cfcf01d6980017b72e2ea11ab6ca937cd9495cb9185665e352fba543fc';
BEGIN
  SELECT count(*) INTO profile_count FROM generation_model_profiles WHERE "profileKey" = 'profile_image_fast_v1';
  IF profile_count > 0 THEN
    IF NOT EXISTS (
      SELECT 1 FROM generation_model_profiles
      WHERE "profileKey" = 'profile_image_fast_v1' AND status = 'active'
        AND "workflowKey" = 'omni-qw21-turbo4' AND "runnerConfig"->'turboLora'->>'sha256' = turbo4_sha
    ) THEN
      RAISE EXCEPTION 'profile_image_fast_v1 already exists with a different configuration';
    END IF;
    RETURN;
  END IF;

  SELECT count(*) INTO profile_count FROM generation_model_profiles
    WHERE "profileKey" = 'profile_image_default_v1' AND status = 'active';
  IF profile_count <> 1 THEN
    RAISE EXCEPTION 'Expected one active profile_image_default_v1, found %', profile_count;
  END IF;
  SELECT * INTO standard FROM generation_model_profiles
    WHERE "profileKey" = 'profile_image_default_v1' AND status = 'active';
  IF standard."workflowKey" IS DISTINCT FROM 'redcraft-qw21t'
    -- v5 (2026-12-12-omni-step-cache-default.sql) only adds the step cache.
    OR standard."runnerConfig"->>'workflowVersion' NOT IN ('4','5')
    OR standard."runnerConfig"->>'diffusionModelSha256' IS DISTINCT FROM omni_sha
    OR standard."runnerConfig"->'turboLora'->>'path' !~ '/loras/chatrlabs-omni-turbo-8step-fp32\.safetensors$'
    OR standard."runnerConfig"->>'workflowPath' !~ '/redcraft-qw21t\.json$' THEN
    RAISE EXCEPTION 'The default image profile is not the published Omni configuration; run 2026-12-12-omni-default-image-model.sql first';
  END IF;

  fast_config := (standard."runnerConfig" - 'publicSelection' - 'templateIntent' - 'stepCache') || jsonb_build_object(
    'apiModelId','omni-qw21-turbo4','workflowVersion',1,
    'workflowPath',regexp_replace(standard."runnerConfig"->>'workflowPath','redcraft-qw21t\.json$','omni-qw21-turbo4.json'),
    'turboLora',(standard."runnerConfig"->'turboLora') || jsonb_build_object(
      'path',regexp_replace(standard."runnerConfig"->'turboLora'->>'path','turbo-8step-fp32\.safetensors$','turbo-4step-fp32.safetensors'),
      'sha256',turbo4_sha),
    'publicSelection',jsonb_build_object('explicitOnly',true),
    'capabilities',jsonb_build_object('textToImage',true,'stableSeed',true,'referenceImages',false,'initImage',false,'lora',false)
  );

  INSERT INTO generation_model_profiles SELECT (jsonb_populate_record(
    NULL::generation_model_profiles, to_jsonb(standard) || jsonb_build_object(
      'id','profile_image_fast_v1-omni-v1','profileKey','profile_image_fast_v1',
      'label','Fast preview · Qwen 2.1 Omni',
      'pipelineModel','omni-qw21-turbo4','workflowKey','omni-qw21-turbo4',
      'runnerConfig',fast_config,'steps',4,'sampler','euler','scheduler','simple','cfgScale',1,
      'costMultiplier',0.5,'requiredEntitlement',NULL,'maxCount',4,'rolloutPercent',100,'enabled',true,
      'version',1,'status','active',
      'dryRunSummary',jsonb_build_object('status','not_run','source','2026-12-12-omni-fast-preview-profile',
        'notes','Configuration publication; live qualification is recorded separately.'),
      'publishedAt',CURRENT_TIMESTAMP,'archivedAt',NULL,'createdAt',CURRENT_TIMESTAMP,'updatedAt',CURRENT_TIMESTAMP
    )
  )).*;
END $$;
COMMIT;
