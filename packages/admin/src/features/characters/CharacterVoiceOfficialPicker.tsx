"use client";

import type { CharacterWorkspaceDetail } from "@idream/shared/admin";
import { AudioLines, Check, Play } from "lucide-react";
import { useAdminI18n } from "@/components/admin/i18n";
import type { OperatorErrorCopy } from "@/components/admin/ui/request-error-copy";
import { WorkspaceButton } from "@/features/operations/WorkspaceUi";
import { cn } from "@/lib/utils";
import { CHARACTER_IMMEDIATE_EFFECT_COPY } from "./character-immediate-effects";
import {
  catalogVoiceLabel,
  officialStatusDetail,
  voicePreviewSignature,
  type ModelStatus,
  type Translate,
} from "./character-voice-model";
import { ActionErrorAlert, InlineAlert } from "./CharacterVoiceAlerts";
import { CharacterVoiceScript } from "./CharacterVoiceScript";
import type { CatalogVoicePreview, CatalogVoicePreviewError, VoicePreviewBusy } from "./use-character-voice-preview";

// SPEC: 日常主路径：在官方声音里选一个、试听、一键应用为角色声音。
// 有发布权时应用即激活（立即生效）；没有时只提交候选，等有权限的同事激活。
export function CharacterVoiceOfficialPicker({
  data,
  canWrite,
  canActivate,
  canPreview,
  busy,
  applying,
  officialStatus,
  selectedPresetVoiceId,
  livePresetVoiceId,
  presetSampleText,
  previewBusy,
  catalogPreview,
  previewError,
  actionError,
  onPresetSampleTextChange,
  onSelectVoice,
  onAuditionVoice,
  onApply,
}: {
  data: CharacterWorkspaceDetail;
  canWrite: boolean;
  canActivate: boolean;
  canPreview: boolean;
  busy: boolean;
  applying: boolean;
  officialStatus: ModelStatus;
  selectedPresetVoiceId: string;
  livePresetVoiceId: string | null;
  presetSampleText: string;
  previewBusy: VoicePreviewBusy;
  catalogPreview: CatalogVoicePreview | null;
  previewError: CatalogVoicePreviewError | null;
  actionError: OperatorErrorCopy | null;
  onPresetSampleTextChange: (value: string) => void;
  onSelectVoice: (voiceId: string) => void;
  onAuditionVoice: (voiceId: string) => void;
  onApply: () => void;
}) {
  const { t } = useAdminI18n();
  const voice = data.voice;
  const active = voice.activeProfile;
  const catalogVoiceIds = voice.presetRuntime.catalogVoiceIds;
  const auditionText = presetSampleText.trim();
  const auditionSignature = voicePreviewSignature(
    data.character.id,
    voice,
    selectedPresetVoiceId,
    voice.systemDefaults.delivery,
    auditionText,
  );
  const selectedIsLiveOverride =
    active !== null && active.presetVoiceId === selectedPresetVoiceId;
  const officialApplyReady =
    canWrite &&
    officialStatus === "ready" &&
    selectedPresetVoiceId.length > 0 &&
    auditionText.length >= 3 &&
    !selectedIsLiveOverride;

  return (
    <div data-testid="voice-preset-builder">
      <div className="space-y-3 px-4 pt-4 sm:px-5">
        <CharacterVoiceScript
          disabled={(!canWrite && !canPreview) || busy}
          official
          onChange={onPresetSampleTextChange}
          value={presetSampleText}
          voice={voice}
        />
        {catalogVoiceIds.length ? (
          <fieldset className="min-w-0">
            <legend className="sr-only">{t("Choose a voice")}</legend>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2 xl:grid-cols-5">
              {catalogVoiceIds.map((voiceId) => (
                <OfficialVoiceTile
                  busy={previewBusy?.scope === "audition" && previewBusy.voiceId === voiceId}
                  canPreview={canPreview && !busy && previewBusy === null && auditionText.length >= 3 && officialStatus === "ready"}
                  disabled={(!canWrite && !canPreview) || busy || officialStatus !== "ready"}
                  inUse={voiceId === livePresetVoiceId}
                  key={voiceId}
                  label={catalogVoiceLabel(voice, voiceId)}
                  onAudition={() => onAuditionVoice(voiceId)}
                  onSelect={() => onSelectVoice(voiceId)}
                  selected={voiceId === selectedPresetVoiceId}
                  t={t}
                  voiceId={voiceId}
                />
              ))}
            </div>
          </fieldset>
        ) : null}
      </div>
      {officialStatus !== "ready" ? (
        <div className="px-5 sm:px-6">
          <InlineAlert tone="warn">{t(officialStatusDetail(officialStatus) ?? "")}</InlineAlert>
        </div>
      ) : null}
      {!canPreview && voice.activeProfile ? (
        <p className="px-4 pt-3 text-xs text-[var(--ad-text-muted)] sm:px-5">{t("You need voice preview access to render a sample.")}</p>
      ) : null}
      {previewError?.scope === "audition" && previewError.signature === auditionSignature ? (
        <div className="px-5 sm:px-6">
          <InlineAlert tone="error">{t(previewError.text)}</InlineAlert>
        </div>
      ) : null}
      {actionError ? (
        <div className="px-5 sm:px-6">
          <ActionErrorAlert copy={actionError} t={t} />
        </div>
      ) : null}
      <div className="mt-4 flex flex-col gap-3 border-t border-[var(--ad-border)] bg-[var(--ad-surface-subtle)]/60 px-4 py-3 sm:px-5 @2xl:flex-row @2xl:items-center @2xl:justify-between">
        <div className="flex min-w-0 flex-col gap-2 @2xl:flex-row @2xl:items-center @2xl:gap-4">
          <p className="text-sm">
            <span className="text-[var(--ad-text-muted)]">{t("Selected")} </span>
            <strong className="font-semibold text-[var(--ad-ink)]">
              {selectedPresetVoiceId ? catalogVoiceLabel(voice, selectedPresetVoiceId) : "—"}
            </strong>
          </p>
          {canPreview && catalogPreview?.signature === auditionSignature ? (
            <audio
              aria-label={t("Preview {voice}", { voice: catalogVoiceLabel(voice, selectedPresetVoiceId) })}
              autoPlay
              className="h-10 w-full min-w-0 @2xl:w-64"
              key={catalogPreview.playId}
              controls
              src={catalogPreview.src}
            />
          ) : null}
        </div>
        <WorkspaceButton
          className="sm:shrink-0"
          disabled={!officialApplyReady || busy || previewBusy !== null}
          onClick={onApply}
          tone="primary"
          type="button"
        >
          {applying ? (
            <AudioLines aria-hidden="true" className="h-4 w-4 animate-pulse" />
          ) : (
            <Check aria-hidden="true" className="h-4 w-4" />
          )}
          {applying
            ? t("Applying voice…")
            : selectedIsLiveOverride
              ? t("Already in use")
              : canActivate
                ? t("Use as character voice")
                : t("Submit as candidate")}
        </WorkspaceButton>
      </div>
      {canWrite && !active && livePresetVoiceId === selectedPresetVoiceId ? (
        <p className="px-4 pt-2 text-xs text-[var(--ad-text)] sm:px-5">
          {t("Pin the inherited voice to this character. Future default changes won’t apply.")}
        </p>
      ) : null}
      {canWrite ? (
        <p
          className="px-4 py-2 text-xs text-[var(--ad-yellow-text)] sm:px-5"
          data-testid={canActivate ? "voice-apply-effect-note" : undefined}
        >
          {canActivate ? t(CHARACTER_IMMEDIATE_EFFECT_COPY) : t("Save as a candidate for review. The live voice stays the same.")}
        </p>
      ) : null}
    </div>
  );
}

function OfficialVoiceTile({
  busy,
  canPreview,
  disabled,
  inUse,
  label,
  onAudition,
  onSelect,
  selected,
  t,
  voiceId,
}: {
  busy: boolean;
  canPreview: boolean;
  disabled: boolean;
  inUse: boolean;
  label: string;
  onAudition: () => void;
  onSelect: () => void;
  selected: boolean;
  t: Translate;
  voiceId: string;
}) {
  const inputId = `character-official-voice-${voiceId}`;
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-lg border bg-[var(--ad-surface)] pl-3 pr-1 transition-[border-color,box-shadow] duration-150 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-[var(--ad-ink)]",
        selected
          ? "border-[var(--ad-ink)] shadow-[inset_0_0_0_1px_var(--ad-ink)]"
          : "border-[var(--ad-border)] hover:border-[#bdbbb3]",
      )}
      data-voice-id={voiceId}
    >
      <label
        className={cn("flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-2", disabled && "cursor-not-allowed")}
        htmlFor={inputId}
      >
        <input
          checked={selected}
          className="sr-only"
          disabled={disabled}
          id={inputId}
          name="character-official-voice"
          onChange={onSelect}
          type="radio"
          value={voiceId}
        />
        <span
          aria-hidden="true"
          className={cn(
            "grid h-4 w-4 shrink-0 place-items-center rounded-full border",
            selected ? "border-[var(--ad-ink)] bg-[var(--ad-ink)] text-white" : "border-[#b9b7af]",
          )}
        >
          {selected ? <Check className="h-3 w-3" strokeWidth={3} /> : null}
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-[var(--ad-ink)] [overflow-wrap:anywhere]">{label}</span>
          {inUse ? (
            <span className="block text-[11px] font-semibold leading-4 text-[var(--ad-green-text)]">{t("In use")}</span>
          ) : null}
        </span>
      </label>
      <button
        aria-label={t("Preview {voice}", { voice: label })}
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md text-[var(--ad-text)] transition-colors hover:bg-black/[0.05] disabled:cursor-not-allowed disabled:opacity-40"
        disabled={!canPreview}
        onClick={onAudition}
        type="button"
      >
        {busy ? (
          <AudioLines aria-hidden="true" className="h-4 w-4 animate-pulse" />
        ) : (
          <Play aria-hidden="true" className="h-4 w-4" />
        )}
      </button>
    </div>
  );
}
