"use client";

import type { CharacterWorkspaceDetail } from "@idream/shared/admin";
import { CheckCircle2 } from "lucide-react";
import { useAdminI18n } from "@/components/admin/i18n";
import type { OperatorErrorCopy } from "@/components/admin/ui/request-error-copy";
import { WorkspaceButton } from "@/features/operations/WorkspaceUi";
import { deliveryPresetLabel, voiceProviderLabel } from "@/features/voice/VoiceSettingsControls";
import { CHARACTER_IMMEDIATE_EFFECT_COPY } from "./character-immediate-effects";
import { voiceProfileName, type VoiceProfile } from "./character-voice-model";
import { ActionErrorAlert } from "./CharacterVoiceAlerts";

// SPEC: 有候选声音时的主动作：先试听，再激活。激活绕过发布直接改线上，
// 所以「立即生效」标示必须贴着激活按钮。
export function CharacterVoiceCandidateReview({
  data,
  candidate,
  canActivate,
  busy,
  activating,
  actionError,
  onActivate,
}: {
  data: CharacterWorkspaceDetail;
  candidate: VoiceProfile;
  canActivate: boolean;
  busy: boolean;
  activating: boolean;
  actionError: OperatorErrorCopy | null;
  onActivate: () => void;
}) {
  const { t } = useAdminI18n();
  const activationProviderAvailable = data.voice.candidateRuntimeStatus === "ready";
  return (
    <section
      aria-labelledby="voice-candidate-review-title"
      className="@container min-w-0 rounded-xl border border-[var(--ad-blue-text)]/40 bg-[var(--ad-blue-bg)] p-4 sm:p-5"
      data-testid="voice-candidate-primary-action"
      id="voice-candidate-review"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-[var(--ad-blue-text)]" id="voice-candidate-review-title">
          {t("Voice pending review")}
        </h3>
        <p className="text-lg font-semibold text-[var(--ad-ink)] [overflow-wrap:anywhere]">
          {voiceProfileName(data.voice, candidate, t)}
        </p>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--ad-text)] [overflow-wrap:anywhere]">
        <span>{voiceProviderLabel(candidate.provider, candidate.model)} · v{candidate.version}</span>
        {candidate.provider === "fish_audio" ? (
          <span>
            {t(deliveryPresetLabel(candidate.delivery.preset))} · {t("{value}% intensity", { value: candidate.delivery.intensity })} · {candidate.delivery.speed.toFixed(2)}×
          </span>
        ) : null}
      </div>
      <div className="mt-3 flex min-w-0 flex-col gap-2 @lg:flex-row @lg:items-center">
        {candidate.preview ? (
          <audio
            aria-label={t("Candidate voice preview")}
            className="h-10 w-full min-w-0"
            controls
            preload="metadata"
            src={candidate.preview.url}
          />
        ) : (
          <p className="text-sm text-[var(--ad-text)]">{t("No preview is available for this candidate.")}</p>
        )}
        <WorkspaceButton
          className="shrink-0"
          disabled={!canActivate || !activationProviderAvailable || busy}
          onClick={onActivate}
          tone="primary"
          type="button"
        >
          <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
          {activating ? t("Activating voice…") : t("Activate voice")}
        </WorkspaceButton>
      </div>
      <details className="mt-2 text-xs leading-5 text-[var(--ad-text)] [overflow-wrap:anywhere]">
        <summary className="cursor-pointer py-1 font-semibold">{t("Preview script")}</summary>
        <p className="whitespace-pre-line">{candidate.sampleText}</p>
        {candidate.reference.transcript ? (
          <>
            <p className="mt-2 font-semibold">{t("Reference transcript")} · {candidate.reference.filename}</p>
            <p className="whitespace-pre-line">{candidate.reference.transcript}</p>
          </>
        ) : null}
      </details>
      <p className="mt-2 text-xs leading-5 text-[var(--ad-text)]">
        {t("Creating a candidate keeps the current voice unchanged. Listen first.")}
      </p>
      <p className="text-xs leading-5 text-[var(--ad-yellow-text)]" data-testid="voice-effect-note">
        {t(CHARACTER_IMMEDIATE_EFFECT_COPY)}
      </p>
      {!canActivate && !busy ? (
        <p className="mt-2 text-xs text-[var(--ad-text)]">
          {t("Read-only: character.release.publish is required to activate a voice.")}
        </p>
      ) : null}
      {canActivate && !activationProviderAvailable ? (
        <p className="mt-2 text-xs text-[var(--ad-yellow-text)]" role="alert">
          {t("The candidate provider must be ready before this voice can be activated.")}
        </p>
      ) : null}
      {actionError ? <ActionErrorAlert copy={actionError} t={t} /> : null}
    </section>
  );
}
