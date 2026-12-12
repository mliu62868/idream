"use client";

import {
  DEFAULT_FISH_AUDIO_DELIVERY,
  type CharacterWorkspaceDetail,
  type FishAudioDeliverySettings,
} from "@idream/shared/admin";
import { AudioLines, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { useAdminI18n } from "@/components/admin/i18n";
import type { OperatorErrorCopy } from "@/components/admin/ui/request-error-copy";
import { WorkspaceButton, textAreaClass } from "@/features/operations/WorkspaceUi";
import { VoiceDeliveryEditor } from "@/features/voice/VoiceSettingsControls";
import { cn } from "@/lib/utils";
import {
  cloneReadiness,
  cloneStatusDetail,
  defaultCloneSampleText,
  voiceReferenceError,
  voiceReferenceTranscriptHelp,
  type ModelStatus,
} from "./character-voice-model";
import { ActionErrorAlert, InlineAlert } from "./CharacterVoiceAlerts";
import { CharacterVoiceScript } from "./CharacterVoiceScript";

export type VoiceCloneDraftState = ReturnType<typeof useCharacterVoiceCloneDraft>;

// INVARIANT: 克隆草稿归面板而不归表单 —— 运营在「官方声音 / 克隆」之间来回切换时，
// 已选的参考音频、转写与试听脚本都不能丢。
// 文件输入框的 ref 归面板持有（render 期不读 ref）；clearReference 只清草稿状态。
export function useCharacterVoiceCloneDraft(data: CharacterWorkspaceDetail, locale: string) {
  const [file, setFile] = useState<File | null>(null);
  const [referenceText, setReferenceText] = useState("");
  const [sampleText, setSampleText] = useState(
    defaultCloneSampleText(data.voice.provider, locale, data.character.name),
  );
  const [delivery, setDelivery] = useState<FishAudioDeliverySettings>({
    ...DEFAULT_FISH_AUDIO_DELIVERY,
  });
  const readiness = cloneReadiness({ file, referenceText, sampleText });
  const readyCount = readiness.filter(Boolean).length;
  return {
    file,
    setFile,
    referenceText,
    setReferenceText,
    sampleText,
    setSampleText,
    delivery,
    setDelivery,
    readiness,
    readyCount,
    ready: readyCount === readiness.length,
    // After a committed clone the reference is consumed; the preview script stays.
    clearReference: () => {
      setFile(null);
      setReferenceText("");
    },
  };
}

// SPEC: 二级能力：上传参考录音克隆专属声音，先渲染试听候选，激活另走候选审阅。
export function CharacterVoiceCloneForm({
  data,
  draft,
  fileInputRef,
  canWrite,
  busy,
  cloning,
  cloneStatus,
  actionError,
  onSubmit,
}: {
  data: CharacterWorkspaceDetail;
  draft: VoiceCloneDraftState;
  fileInputRef: RefObject<HTMLInputElement | null>;
  canWrite: boolean;
  busy: boolean;
  cloning: boolean;
  cloneStatus: ModelStatus;
  actionError: OperatorErrorCopy | null;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { t } = useAdminI18n();
  const voice = data.voice;
  const disabled = !canWrite || cloneStatus !== "ready" || busy;
  const fileError = voiceReferenceError(draft.file);
  const transcriptTooShort = draft.referenceText.length > 0 && !draft.readiness[1];
  return (
    <form id="voice-candidate-builder" onSubmit={onSubmit}>
      {cloneStatus !== "ready" ? (
        <div className="px-5 sm:px-6">
          <InlineAlert tone="warn">{t(cloneStatusDetail(voice.provider, cloneStatus) ?? "")}</InlineAlert>
        </div>
      ) : null}
      <div className="space-y-4 px-4 pt-4 sm:px-5">
        <section aria-labelledby="voice-reference-identity" className="min-w-0">
          <h4 className="text-sm font-semibold text-[var(--ad-ink)]" id="voice-reference-identity">
            {t("Voice reference audio")}
          </h4>
          <div className="mt-1.5 grid items-center gap-2 @2xl:grid-cols-2">
            <div className="flex min-h-11 min-w-0 items-center rounded-md border border-[var(--ad-border)] p-1 focus-within:ring-2 focus-within:ring-[var(--ad-ink)]">
              <input
                accept=".wav,.mp3,.flac,.ogg,audio/wav,audio/mpeg,audio/flac,audio/ogg"
                aria-describedby="character-voice-reference-help"
                aria-invalid={!!fileError}
                className="sr-only"
                disabled={disabled}
                id="character-voice-reference"
                name="audio"
                onChange={(event) => draft.setFile(event.target.files?.[0] ?? null)}
                ref={fileInputRef}
                type="file"
              />
              <label
                className={cn(
                  "inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded px-2 text-sm font-semibold text-[var(--ad-ink)] hover:bg-black/[0.04]",
                  disabled && "cursor-not-allowed opacity-50",
                )}
                htmlFor="character-voice-reference"
              >
                <Upload aria-hidden="true" className="h-3.5 w-3.5" />
                {t("Choose audio")}
              </label>
              <span className="min-w-0 flex-1 truncate px-2 text-xs text-[var(--ad-text)]" title={draft.file?.name}>
                {draft.file?.name ?? t("No audio selected")}
              </span>
              {draft.file ? (
                <button
                  aria-label={t("Remove recording")}
                  className="grid h-9 w-9 shrink-0 place-items-center rounded hover:bg-black/[0.04]"
                  disabled={disabled}
                  onClick={() => {
                    draft.setFile(null);
                    if (fileInputRef.current) fileInputRef.current.value = "";
                  }}
                  type="button"
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </button>
              ) : null}
            </div>
            {draft.file && !fileError ? <ReferencePreview file={draft.file} /> : null}
          </div>
          <p className="mt-1 text-xs text-[var(--ad-text-muted)]" id="character-voice-reference-help">
            {fileError ? (
              <span className="text-[var(--ad-red-text)]" role="alert">{t(fileError)}</span>
            ) : draft.file ? t("The recording stays on this device until you submit.") : t("WAV, MP3, FLAC or OGG · 1 KB to 15 MB")}
          </p>
        </section>
        <div className="grid gap-4 @2xl:grid-cols-2">
          <label className="block min-w-0 text-sm font-semibold text-[var(--ad-ink)]">
            {t("Reference transcript")}
            <textarea
              aria-describedby="voice-reference-transcript-help"
              aria-invalid={transcriptTooShort}
              className={cn(textAreaClass, "mt-1.5 min-h-28 font-normal")}
              disabled={disabled}
              id="character-voice-reference-transcript"
              maxLength={2_000}
              name="referenceText"
              onChange={(event) => draft.setReferenceText(event.target.value)}
              placeholder={t("Enter the exact words spoken in the reference recording.")}
              value={draft.referenceText}
            />
            <span className="block text-xs font-normal text-[var(--ad-text-muted)]" id="voice-reference-transcript-help">
              {transcriptTooShort ? (
                <span className="text-[var(--ad-red-text)]">{t("Enter at least 3 characters from the recording.")}</span>
              ) : t(voiceReferenceTranscriptHelp(voice.provider, voice.runtimeModel))}
            </span>
          </label>
          <CharacterVoiceScript
            disabled={disabled}
            onChange={draft.setSampleText}
            value={draft.sampleText}
            voice={voice}
          />
        </div>
      </div>
      {voice.provider === "fish_audio" ? (
        <section
          aria-labelledby="character-performance-direction"
          className="mx-4 mt-4 border-t border-[var(--ad-border)] pt-4 sm:mx-5"
        >
          <h4 className="text-sm font-semibold text-[var(--ad-ink)]" id="character-performance-direction">
            {t("Voice delivery")}
          </h4>
          <div className="mt-3">
            <VoiceDeliveryEditor
              delivery={draft.delivery}
              runtimeModel={voice.runtimeModel}
              disabled={disabled}
              onChange={draft.setDelivery}
              t={t}
            />
          </div>
        </section>
      ) : null}
      {actionError ? (
        <div className="px-5 sm:px-6">
          <ActionErrorAlert copy={actionError} t={t} />
        </div>
      ) : null}
      <div className="mt-4 flex flex-col gap-3 border-t border-[var(--ad-border)] bg-[var(--ad-surface-subtle)]/60 px-4 py-3 sm:px-5 @xl:flex-row @xl:items-center @xl:justify-between">
        <p className="text-sm text-[var(--ad-text-muted)]" role="status">
          {draft.ready
            ? t("Save as a candidate for review. The live voice stays the same.")
            : t("{done} of {total} required inputs ready", {
              done: draft.readyCount,
              total: draft.readiness.length,
            })}
        </p>
        <WorkspaceButton
          disabled={disabled || !draft.ready}
          tone="primary"
          type="submit"
        >
          {cloning ? (
            <AudioLines aria-hidden="true" className="h-4 w-4 animate-pulse" />
          ) : (
            <Upload aria-hidden="true" className="h-4 w-4" />
          )}
          {cloning ? t("Cloning and rendering preview…") : t("Clone and render preview")}
        </WorkspaceButton>
      </div>
    </form>
  );
}

function ReferencePreview({ file }: { file: File }) {
  const { t } = useAdminI18n();
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    const url = URL.createObjectURL(file);
    audio.src = url;
    return () => {
      audio.pause();
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return (
    <audio
      aria-label={t("Reference recording preview")}
      className="h-10 w-full min-w-0"
      controls
      preload="metadata"
      ref={ref}
    />
  );
}
