-- Product decision 2026-11-29: RedGraft LTX 2.5 is the default video route again.
-- H3 Mystic V5 becomes explicit-only (recipe v7) and is published disabled, because
-- its dedicated ComfyUI runner (comfyui-video-h3, :8190) is no longer started.
-- Re-enable later by publishing a new enabled v7+ row once the runner is back.
--
-- Apply with Generation admission quiesced and all H3 work settled. The v6 row is
-- archived, not edited, so historical jobs and attempts keep their exact pins.
BEGIN;
LOCK TABLE "generation_model_profiles" IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  previous record;
BEGIN
  IF EXISTS (SELECT 1 FROM "generation_model_profiles"
    WHERE "profileKey" = 'profile_video_h3_v1' AND "version" = 7)
  THEN
    RETURN; -- replay is inert
  END IF;

  SELECT * INTO STRICT previous FROM "generation_model_profiles"
    WHERE "profileKey" = 'profile_video_h3_v1' AND "status" = 'active';
  IF previous."version" <> 6
    OR previous."workflowKey" IS DISTINCT FROM 'minimax-h3-mystic-i2v'
    OR previous."runnerConfig" ? 'publicSelection'
  THEN
    RAISE EXCEPTION 'Expected the active H3 Mystic v6 default publication';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM "generation_model_profiles"
    WHERE "profileKey" = 'profile_video_redgraft_ltx25_v1' AND "status" = 'active'
      AND "enabled" = true AND "version" IN (8, 9))
  THEN
    RAISE EXCEPTION 'An enabled RedGraft LTX 2.5 v8/v9 publication must be active first';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "generation_jobs" job
    WHERE job."status" IN ('queued','moderating_input','running','moderating_output')
      AND (job."profileId" = previous."profileKey"
        OR job."model" LIKE 'minimax-h3-%'
        OR job."controls"->>'workflowKey' LIKE 'minimax-h3-%')
  ) OR EXISTS (
    SELECT 1 FROM "generation_attempts"
    WHERE ("profileKey" = previous."profileKey" OR "workflowKey" LIKE 'minimax-h3-%')
      AND "status" IN ('queued','running','unknown')
  ) THEN
    RAISE EXCEPTION 'Pending H3 work must finish before retiring the H3 default';
  END IF;

  INSERT INTO "generation_model_profiles"
    SELECT (jsonb_populate_record(NULL::"generation_model_profiles",
      to_jsonb(previous) || jsonb_build_object(
        'id', 'profile_video_h3_v1-mystic-explicit-v7',
        'version', 7,
        'enabled', false,
        'runnerConfig', previous."runnerConfig" || '{"publicSelection":{"explicitOnly":true}}'::jsonb,
        'dryRunSummary', COALESCE(previous."dryRunSummary", '{}'::jsonb) || jsonb_build_object(
          'selectionPolicy', 'explicit_only', 'previousProfileId', previous."id",
          'selectionPublishedBy', '2026-11-29-ltx-default-video'),
        'publishedAt', CURRENT_TIMESTAMP, 'archivedAt', NULL,
        'createdAt', CURRENT_TIMESTAMP, 'updatedAt', CURRENT_TIMESTAMP
      ))).*;
  UPDATE "generation_model_profiles" SET "status" = 'archived',
    "archivedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
    WHERE "id" = previous."id";
END $$;
COMMIT;
