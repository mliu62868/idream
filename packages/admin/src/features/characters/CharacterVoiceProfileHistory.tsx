"use client";

import type { CharacterWorkspaceDetail } from "@idream/shared/admin";
import { ChevronDown, History } from "lucide-react";
import { useAdminI18n } from "@/components/admin/i18n";
import { StatusBadge } from "@/features/operations/WorkspaceUi";
import { voiceProviderLabel } from "@/features/voice/VoiceSettingsControls";
import { archivedVoiceProfiles, voiceProfileName } from "./character-voice-model";

// SPEC: 二级信息：已退役的声音版本（不含当前线上与待审候选），默认折叠。
export function CharacterVoiceProfileHistory({ data }: { data: CharacterWorkspaceDetail }) {
  const { t, locale } = useAdminI18n();
  const archivedProfiles = archivedVoiceProfiles(data.voice);
  if (archivedProfiles.length === 0) return null;
  return (
    <details
      className="group overflow-hidden rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)]"
      onToggle={({ currentTarget }) => {
        if (!currentTarget.open) {
          for (const sample of currentTarget.querySelectorAll("audio")) sample.pause();
        }
      }}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 sm:px-6">
        <span className="inline-flex items-center gap-2 text-sm font-semibold">
          <History aria-hidden="true" className="h-4 w-4 text-[var(--ad-text-muted)]" />
          {t("Voice history")}
        </span>
        <span className="inline-flex items-center gap-2">
          <StatusBadge value={`${archivedProfiles.length}`} />
          <ChevronDown aria-hidden="true" className="h-4 w-4 text-[var(--ad-text-muted)] group-open:rotate-180" />
        </span>
      </summary>
      <ul className="divide-y divide-[var(--ad-border)] border-t border-[var(--ad-border)]">
        {archivedProfiles.map((profile) => (
          <li className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm sm:px-6" key={profile.id}>
            <span className="min-w-0">
              <strong className="font-semibold">{voiceProfileName(data.voice, profile, t)}</strong>
              <span className="text-[var(--ad-text-muted)]">
                {" "}· {voiceProviderLabel(profile.provider, profile.model)} · v{profile.version} ·{" "}
                {new Date(profile.createdAt).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}
              </span>
            </span>
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              {profile.preview ? (
                <audio
                  aria-label={t("Voice history preview v{version}", { version: profile.version })}
                  className="h-10 w-64 max-w-full"
                  controls
                  preload="none"
                  src={profile.preview.url}
                />
              ) : null}
              <StatusBadge value={profile.status} />
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
