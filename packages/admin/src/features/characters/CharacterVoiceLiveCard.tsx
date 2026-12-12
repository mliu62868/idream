"use client";

import type { CharacterWorkspaceDetail } from "@idream/shared/admin";
import { AudioLines, Play, RotateCcw } from "lucide-react";
import { useAdminI18n } from "@/components/admin/i18n";
import { WorkspaceButton } from "@/features/operations/WorkspaceUi";
import { deliveryPresetLabel, voiceProviderLabel } from "@/features/voice/VoiceSettingsControls";
import { CHARACTER_IMMEDIATE_EFFECT_COPY } from "./character-immediate-effects";
import { catalogVoiceLabel, voiceProfileName } from "./character-voice-model";
import { InlineAlert } from "./CharacterVoiceAlerts";
import type { CatalogVoicePreview, CatalogVoicePreviewError, VoicePreviewBusy } from "./use-character-voice-preview";

// SPEC: 日常主路径的第一眼 —— 这个角色此刻线上用的是哪个声音、从哪来，能否试听，
// 以及「恢复系统默认」这个唯一需要确认的写入入口。
export function CharacterVoiceLiveCard({
  data,
  canActivate,
  canPreview,
  busy,
  resetting,
  previewBusy,
  catalogPreview,
  previewError,
  livePreviewSignature,
  onPreviewLive,
  onRequestReset,
}: {
  data: CharacterWorkspaceDetail;
  canActivate: boolean;
  canPreview: boolean;
  busy: boolean;
  resetting: boolean;
  previewBusy: VoicePreviewBusy;
  catalogPreview: CatalogVoicePreview | null;
  previewError: CatalogVoicePreviewError | null;
  livePreviewSignature: string;
  onPreviewLive: () => void;
  onRequestReset: () => void;
}) {
  const { t } = useAdminI18n();
  const voice = data.voice;
  const active = voice.activeProfile;
  const liveProvider = active?.provider ?? voice.systemDefaults.provider;
  const liveModel = active?.model ?? (liveProvider === voice.provider ? voice.runtimeModel : null);
  const liveVoiceName = active
    ? voiceProfileName(voice, active, t)
    : catalogVoiceLabel(voice, voice.effectiveVoiceId);

  const rendering = previewBusy?.scope === "live";
  const liveAudio = active?.preview ? (
    <audio
      aria-label={t("Active character voice preview")}
      className="h-10 w-full min-w-0 @2xl:w-64"
      controls
      preload="metadata"
      src={active.preview.url}
    />
  ) : canPreview && catalogPreview?.signature === livePreviewSignature ? (
    <audio
      aria-label={t("System voice preview")}
      autoPlay
      className="h-10 w-full min-w-0 @2xl:w-64"
      controls
      src={catalogPreview.src}
    />
  ) : (
    // An override's effective id is a private alias the catalog preview cannot render.
    <WorkspaceButton
      disabled={active !== null || !canPreview || previewBusy !== null || busy}
      onClick={onPreviewLive}
      type="button"
    >
      {rendering ? (
        <AudioLines aria-hidden="true" className="h-4 w-4 animate-pulse" />
      ) : (
        <Play aria-hidden="true" className="h-4 w-4" />
      )}
      {active
        ? t("Preview unavailable")
        : rendering ? t("Rendering…") : t("Preview")}
    </WorkspaceButton>
  );

  return (
    <section
      aria-labelledby="character-voice-authority"
      className="@container min-w-0 rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)] p-4 sm:p-5"
      data-testid="voice-control-room"
    >
      <div className="flex flex-col gap-3 @4xl:flex-row @4xl:items-center @4xl:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="text-sm font-semibold text-[var(--ad-green-text)]" id="character-voice-authority">
              {t("Current live voice")}
            </h3>
            <p className="text-lg font-semibold text-[var(--ad-ink)] [overflow-wrap:anywhere]">
              {liveVoiceName}
            </p>
          </div>
          <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs [overflow-wrap:anywhere]">
            <MetaItem label={t("Model")} value={voiceProviderLabel(liveProvider, liveModel)} />
            <MetaItem
              label={t("Current source")}
              value={voice.authoritySource === "character_clone" ? t("Character override") : t("System inheritance")}
            />
            {active ? (
              <MetaItem label={t("Version")} value={`v${active.version}`} />
            ) : null}
            {liveProvider === "fish_audio" ? (
              <MetaItem
                label={t("Voice delivery")}
                value={t(deliveryPresetLabel(active?.delivery.preset ?? voice.systemDefaults.delivery.preset))}
              />
            ) : null}
          </dl>
        </div>
        <div className="flex min-w-0 flex-col gap-2 @2xl:flex-row @2xl:items-center @4xl:shrink-0">
          {liveAudio}
          {voice.currentVoiceId !== null ? (
            <WorkspaceButton
              disabled={!canActivate || busy}
              onClick={onRequestReset}
              type="button"
            >
              <RotateCcw aria-hidden="true" className="h-4 w-4" />
              {resetting ? t("Restoring system default…") : t("Use system default voice")}
            </WorkspaceButton>
          ) : null}
        </div>
      </div>
      {active?.sampleText ? (
        <details className="mt-2 text-xs text-[var(--ad-text-muted)]">
          <summary className="cursor-pointer py-1 font-semibold">{t("Preview script")}</summary>
          <p className="whitespace-pre-line leading-5 [overflow-wrap:anywhere]">{active.sampleText}</p>
        </details>
      ) : null}
      {!active && !canPreview ? (
        <p className="mt-2 text-xs text-[var(--ad-text-muted)]">{t("You need voice preview access to render a sample.")}</p>
      ) : null}
      {/* SPEC: 激活、重置都绕过发布直接改线上；动作所在的位置必须说出来。 */}
      <p
        className="mt-2 text-xs leading-5 text-[var(--ad-yellow-text)]"
        data-testid="voice-live-effect-note"
      >
        {t(CHARACTER_IMMEDIATE_EFFECT_COPY)}
      </p>
      {previewError?.scope === "live" && previewError.signature === livePreviewSignature ? <InlineAlert tone="error">{t(previewError.text)}</InlineAlert> : null}
    </section>
  );
}

function MetaItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="inline text-[var(--ad-text-muted)]">{label} </dt>
      <dd className="inline font-semibold text-[var(--ad-ink)]">{value}</dd>
    </div>
  );
}
