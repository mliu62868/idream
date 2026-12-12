-- Product decision 2026-12-12: the default Omni text / single-reference route
-- (redcraft-qw21t) adds ComfyUI's native EasyCache step cache at threshold 0.2.
-- Measured on M4 Max: 2-3 of 8 steps skipped, text-to-image median 47.8 s ->
-- 34.6 s, single reference 61.7 s -> 46.4 s, mean pixel difference 1.9-4.0/255
-- and no visible quality loss; 0.4 visibly degraded skin texture. Evidence:
-- docs/research/OMNI_VS_REDCRAFT_NSFW_AB_2026-12-11.md ("EasyCache").
--
-- Run after 2026-12-12-omni-default-image-model.sql. Install the redcraft-qw21t
-- v5 descriptor first (ComfyUI must expose the EasyCache node) and quiesce
-- Generation admission through the repository PM2 wrapper. Weights, recipe,
-- billing and every other route stay unchanged; the edit routes keep their
-- uncached workflows, and the four-step fast preview has no steps to skip.
--
-- The active v4 row is archived, not edited, so historical Jobs, Attempts,
-- assets and ledger entries keep their exact pins. Pending default-route work
-- or a drifted configuration aborts the cutover; replay is inert.
BEGIN;
LOCK TABLE generation_model_profiles IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE generation_jobs IN SHARE MODE;
DO $$
DECLARE
  previous_profile generation_model_profiles%ROWTYPE;
  profile_count integer;
  next_version integer;
  step_cache constant jsonb := jsonb_build_object(
    'node','EasyCache','reuseThreshold',0.2,'startPercent',0.15,'endPercent',0.95);
  omni_sha constant text := '90ad49ec21d9477f8ae4f976ba9a9a5d97b8c4248b813eae2cc214a2f50f490e';
  turbo8_sha constant text := '77e8863bed85e7baebd31e242810a708e11071674e42b7c21b0ff9c88cd94b43';
BEGIN
  SELECT count(*) INTO profile_count FROM generation_model_profiles
    WHERE "profileKey" = 'profile_image_default_v1' AND status = 'active';
  IF profile_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one active profile_image_default_v1, found %', profile_count;
  END IF;
  SELECT * INTO STRICT previous_profile FROM generation_model_profiles
    WHERE "profileKey" = 'profile_image_default_v1' AND status = 'active';

  IF previous_profile."runnerConfig"->>'workflowVersion' = '5'
    AND previous_profile."runnerConfig"->'stepCache' = step_cache
  THEN RETURN; END IF; -- already published

  IF EXISTS (
    SELECT 1 FROM generation_jobs job
    WHERE job.status IN ('queued','moderating_input','running','moderating_output')
      AND (job.model = 'redcraft-qw21t' OR job.controls->>'workflowKey' = 'redcraft-qw21t')
  ) OR EXISTS (
    -- 'unknown' is terminal (finishedAt set) and awaits reconciliation only.
    SELECT 1 FROM generation_attempts
    WHERE "workflowKey" = 'redcraft-qw21t' AND status IN ('queued','running')
  ) THEN
    RAISE EXCEPTION 'Pending default image work must finish before the EasyCache cutover';
  END IF;

  IF previous_profile.mode IS DISTINCT FROM 'image' OR previous_profile.runner IS DISTINCT FROM 'comfyui'
    OR previous_profile."pipelineModel" IS DISTINCT FROM 'redcraft-qw21t'
    OR previous_profile."workflowKey" IS DISTINCT FROM 'redcraft-qw21t'
    OR previous_profile."runnerConfig"->>'apiModelId' IS DISTINCT FROM 'redcraft-qw21t'
    OR previous_profile."runnerConfig"->>'workflowVersion' IS DISTINCT FROM '4'
    OR previous_profile."runnerConfig"->>'diffusionModelSha256' IS DISTINCT FROM omni_sha
    OR previous_profile."runnerConfig"->'turboLora'->>'sha256' IS DISTINCT FROM turbo8_sha
    OR previous_profile."runnerConfig"->>'workflowPath' !~ '/redcraft-qw21t\.json$'
    OR previous_profile."runnerConfig" ? 'stepCache'
    OR previous_profile.steps IS DISTINCT FROM 8 OR previous_profile.sampler IS DISTINCT FROM 'euler'
    OR previous_profile.scheduler IS DISTINCT FROM 'simple' OR previous_profile."cfgScale" IS DISTINCT FROM 1
    OR previous_profile."publishedAt" IS NULL OR previous_profile."archivedAt" IS NOT NULL
  THEN RAISE EXCEPTION 'profile_image_default_v1 differs from the published Omni v4 configuration'; END IF;

  SELECT max(version) + 1 INTO next_version FROM generation_model_profiles
    WHERE "profileKey" = 'profile_image_default_v1';
  -- Billing, entitlements, rollout, dimensions, selection and capacity carry over.
  INSERT INTO generation_model_profiles SELECT (jsonb_populate_record(
    NULL::generation_model_profiles, to_jsonb(previous_profile) || jsonb_build_object(
      'id','profile_image_default_v1-omni-easycache-v' || next_version,
      'runnerConfig',previous_profile."runnerConfig" || jsonb_build_object('workflowVersion',5,'stepCache',step_cache),
      'version',next_version,'status','active',
      'dryRunSummary',jsonb_build_object('status','not_run','source','2026-12-12-omni-step-cache-default',
        'previousProfileId',previous_profile.id,
        'notes','Configuration publication; live qualification is recorded separately.'),
      'publishedAt',CURRENT_TIMESTAMP,'archivedAt',NULL,'createdAt',CURRENT_TIMESTAMP,'updatedAt',CURRENT_TIMESTAMP
    )
  )).*;
  UPDATE generation_model_profiles SET status = 'archived',"archivedAt" = CURRENT_TIMESTAMP,"updatedAt" = CURRENT_TIMESTAMP
    WHERE id = previous_profile.id;
END $$;
COMMIT;
