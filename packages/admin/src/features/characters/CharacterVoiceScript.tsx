"use client";

import { useAdminI18n } from "@/components/admin/i18n";
import { textAreaClass } from "@/features/operations/WorkspaceUi";
import { cn } from "@/lib/utils";
import { AUDITION_MAX_CHARS, type VoiceData } from "./character-voice-model";

// Reuse the actual saved lines so two performances can be judged on equal text.
export function CharacterVoiceScript({
  voice,
  official = false,
  value,
  disabled,
  onChange,
}: {
  voice: VoiceData;
  official?: boolean;
  value: string;
  disabled: boolean;
  onChange: (text: string) => void;
}) {
  const { t } = useAdminI18n();
  const id = official ? "character-pocket-preset-preview-script" : "character-voice-preview-script";
  const max = official ? AUDITION_MAX_CHARS : 500;
  const live = voice.activeProfile?.sampleText.trim();
  const candidate = voice.candidateProfile?.sampleText.trim();
  const short = value.trim().length < 3;
  const reusable = (text?: string): text is string =>
    Boolean(text && text.length >= 3 && text.length <= max);
  const link = "min-h-8 text-xs font-semibold text-[var(--ad-blue-text)] hover:underline disabled:opacity-50";

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3">
        <label className="mr-auto text-sm font-semibold text-[var(--ad-ink)]" htmlFor={id}>
          {official ? t("Preview in English") : t("Preview script")}
        </label>
        {reusable(live) ? (
          <button className={link} disabled={disabled || live === value.trim()} onClick={() => onChange(live)} type="button">
            {t("Use live script")}
          </button>
        ) : null}
        {candidate !== live && reusable(candidate) ? (
          <button className={link} disabled={disabled || candidate === value.trim()} onClick={() => onChange(candidate)} type="button">
            {t("Use candidate script")}
          </button>
        ) : null}
      </div>
      <textarea
        aria-describedby={short ? `${id}-error` : undefined}
        aria-invalid={short}
        className={cn(textAreaClass, "mt-1.5", official ? "min-h-14" : "min-h-28")}
        disabled={disabled}
        id={id}
        maxLength={max}
        name="sampleText"
        onChange={(event) => onChange(event.target.value)}
        rows={official ? 2 : 4}
        value={value}
      />
      {short ? (
        <p className="text-xs text-[var(--ad-red-text)]" id={`${id}-error`} role="alert">
          {t("Enter at least 3 characters for the preview.")}
        </p>
      ) : null}
    </div>
  );
}
