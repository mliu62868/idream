"use client";

// SPEC: Character Asset Studio 顶部的「首张身份肖像 / 图片生产准备」面板与路由失效提示 —— 只吃 props。
import type { CharacterWorkspaceDetail } from "@idream/shared/admin";
import { RefreshCcw, WandSparkles } from "lucide-react";
import { WorkspaceButton, textAreaClass } from "@/features/operations/WorkspaceUi";
import { useAdminI18n } from "@/components/admin/i18n";
import { CharacterImageCostEstimateNote } from "./CharacterImageCostEstimate";
import { ImagePackResetNotice, draftSelectedImageCount } from "./ImagePackResetNotice";
import type { CharacterAssetGenerationAction, CharacterAssetStudioBusy } from "./character-asset-studio-view";
import { ImageProductionReadinessCard } from "./CharacterAssetStudioStage";

export function CharacterAssetRouteStaleNotice({
  className,
  disabled,
  label,
  onRegenerate,
  staleCount,
}: {
  className: string;
  disabled: boolean;
  label: string;
  onRegenerate: () => void;
  staleCount: number;
}) {
  const { t } = useAdminI18n();
  return (
    <div className={className}>
      <span>
        {t(
          "The active image route changed. {count} selected assets remain in history but cannot be published.", { count: staleCount },
        )}
      </span>
      <WorkspaceButton
        disabled={disabled}
        onClick={onRegenerate}
      >
        {label}
      </WorkspaceButton>
    </div>
  );
}

export function CharacterAssetStudioSetupPanel({
  bootstrapMode,
  busy,
  canGenerate,
  canSelectDraft,
  data,
  generationAction,
  imageProductionRepairable,
  onContinueVisual,
  onGenerate,
  onPrepare,
  onRefresh,
  onRegenerate,
  readinessDescriptionId,
  regenerateLabel,
  brief,
  onBriefChange,
  mutationContextLocked,
  recovering,
}: {
  bootstrapMode: boolean;
  busy: CharacterAssetStudioBusy;
  canGenerate: boolean;
  canSelectDraft: boolean;
  data: CharacterWorkspaceDetail;
  generationAction: CharacterAssetGenerationAction;
  imageProductionRepairable: boolean;
  onContinueVisual: () => void;
  onGenerate: () => void;
  onPrepare: () => void;
  onRefresh: () => void;
  onRegenerate: () => void;
  readinessDescriptionId: string;
  regenerateLabel: string;
  brief: string;
  onBriefChange: (brief: string) => void;
  mutationContextLocked: boolean;
  recovering: boolean;
}) {
  const { t } = useAdminI18n();
  const identityBootstrap = data.visual.identityBootstrap;
  const bootstrapProfile = identityBootstrap.profile;
  return (
    <section
      aria-labelledby="asset-pack-title"
      className="space-y-3 rounded-lg border border-[var(--ad-border)] bg-[var(--ad-surface)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          {bootstrapMode ? <p className="text-xs text-[var(--ad-text-muted)]">{t("First identity portrait")}</p> : null}
          <h3 className="font-semibold" id="asset-pack-title">
            {t(bootstrapMode
              ? "Establish the face customers will recognize"
              : imageProductionRepairable ? "Enable image production" : "Image production setup")}
          </h3>
        </div>
        <WorkspaceButton className="min-h-9" disabled={busy !== null} onClick={onRefresh}>
          <RefreshCcw className="h-4 w-4" /> {t("Refresh")}
        </WorkspaceButton>
      </div>
      {bootstrapMode ? (
        <>
          <p className="text-sm text-[var(--ad-text-muted)]">
            {bootstrapProfile
              ? t(
                  identityBootstrap.state === "recoverable_empty_history"
                    ? "No reference image is needed. Your selected portrait becomes identity version {version}; earlier candidates remain in history."
                    : "No reference image is needed. Your selected portrait becomes the reference for later images.",
                  { version: identityBootstrap.nextIdentityVersion },
                )
              : t("No active text-to-image bootstrap profile is available. Generation remains blocked until one is published.")}
          </p>
          <details className="text-sm">
            <summary className="cursor-pointer font-semibold">{t("Adjust the creative brief")}</summary>
            <p className="mt-2 text-xs text-[var(--ad-text-muted)]">
              {t("The generation runtime is checked before any Run is created.")}
            </p>
            <textarea
              aria-label={`${t("Primary portrait")} ${t("creative brief")}`}
              className={`${textAreaClass} mt-2 min-h-24`}
              disabled={mutationContextLocked}
              onChange={(event) => onBriefChange(event.target.value)}
              value={brief}
            />
          </details>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <CharacterImageCostEstimateNote
              estimates={data.visual.imageGenerationEstimates}
              imageCount={1}
              profileKey={bootstrapProfile?.profileKey}
              variant="manual"
            />
            <WorkspaceButton
              aria-describedby={generationAction.disabled ? generationAction.descriptionId : undefined}
              disabled={generationAction.disabled}
              onClick={onGenerate}
              tone="primary"
            >
              <WandSparkles className="h-4 w-4" /> {generationAction.text}
            </WorkspaceButton>
          </div>
          {generationAction.disabled ? (
            <p className="text-sm text-[var(--ad-text-muted)]" id={generationAction.descriptionId}>
              {t(generationAction.description)}
            </p>
          ) : null}
        </>
      ) : (
        <>
          {data.project.draftAssetRouteAuthority?.status === "stale" ? (
            <CharacterAssetRouteStaleNotice
              className="flex flex-col gap-3 rounded-lg bg-[var(--ad-yellow-bg)] p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
              disabled={!canGenerate || busy !== null}
              label={regenerateLabel}
              onRegenerate={onRegenerate}
              staleCount={data.project.draftAssetRouteAuthority.stalePurposes.length}
            />
          ) : null}
          {recovering ? (
            <WorkspaceButton disabled={generationAction.disabled} onClick={onGenerate} tone="primary">
              {generationAction.text}
            </WorkspaceButton>
          ) : null}
          <ImageProductionReadinessCard
            blockers={data.visual.readiness.blockers}
            canRepair={imageProductionRepairable && canSelectDraft && !mutationContextLocked}
            descriptionId={readinessDescriptionId}
            onContinue={onContinueVisual}
            onRepair={onPrepare}
            repairing={busy === "prepare"}
          />
          {imageProductionRepairable ? (
            <ImagePackResetNotice count={draftSelectedImageCount(data)} />
          ) : null}
        </>
      )}
    </section>
  );
}
