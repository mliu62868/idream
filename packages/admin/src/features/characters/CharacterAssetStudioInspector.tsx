"use client";

// SPEC: Character Asset Studio 右侧检查器（新图编排 / 当前候选）与当前候选决策条 —— 只吃 props。
import type { CharacterWorkspaceDetail, CreativeRunDetail } from "@idream/shared/admin";
import { Check, Loader2, Sparkles, WandSparkles, X } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { WorkspaceButton, textAreaClass } from "@/features/operations/WorkspaceUi";
import { useAdminI18n } from "@/components/admin/i18n";
import { cn } from "@/lib/utils";
import { CharacterImageCostEstimateNote } from "./CharacterImageCostEstimate";
import { candidateState, purposeConfig, type CharacterAssetPurpose } from "./character-asset-studio-authority";
import type { CharacterAssetGenerationAction, CharacterAssetStudioBusy } from "./character-asset-studio-view";

type CandidateItem = CreativeRunDetail["items"][number];
type PurposeText = Record<CharacterAssetPurpose, string>;

export function CharacterAssetInspector({
  activePurpose,
  batchCount,
  briefs,
  busy,
  canSelectDraft,
  estimates,
  generationAction,
  mutationContextLocked,
  negativePrompts,
  onGenerate,
  orientation,
  profileKey,
  recurringProductionReady,
  selectedItem,
  setBatchCount,
  setBriefs,
  setNegativePrompts,
  setWorkspaceMode,
  workspaceMode,
}: {
  activePurpose: CharacterAssetPurpose;
  batchCount: 1 | 2 | 4;
  briefs: PurposeText;
  busy: CharacterAssetStudioBusy;
  canSelectDraft: boolean;
  estimates: CharacterWorkspaceDetail["visual"]["imageGenerationEstimates"];
  generationAction: CharacterAssetGenerationAction;
  mutationContextLocked: boolean;
  negativePrompts: PurposeText;
  onGenerate: () => void;
  orientation: string | null | undefined;
  profileKey: string | undefined;
  recurringProductionReady: boolean;
  selectedItem: CandidateItem | null;
  setBatchCount: (count: 1 | 2 | 4) => void;
  setBriefs: Dispatch<SetStateAction<PurposeText>>;
  setNegativePrompts: Dispatch<SetStateAction<PurposeText>>;
  setWorkspaceMode: (mode: "library" | "review") => void;
  workspaceMode: "library" | "review";
}) {
  const { t } = useAdminI18n();
  const activeConfig = purposeConfig[activePurpose];
  const composing = recurringProductionReady && (workspaceMode === "library" || !selectedItem?.asset);
  if (!composing && !selectedItem?.asset) return null;
  const activeMode = composing ? "library" : "review";
  return (
    <aside
      className="rounded-lg border border-[var(--ad-border)] bg-[var(--ad-surface)] p-4"
      aria-labelledby={composing ? "new-image-title" : undefined}
      aria-label={!composing ? t("Current candidate decision inspector") : undefined}
    >
      {recurringProductionReady ? (
        <div className="flex border-b border-[var(--ad-border)]" role="tablist" aria-label={t("Image inspector mode")}>
          {(["review", "library"] as const).map((mode) => (
            <button
              aria-controls="character-image-inspector"
              aria-selected={mode === activeMode}
              className="min-h-10 scroll-mt-24 border-b-2 border-transparent px-3 text-sm text-[var(--ad-text-muted)] aria-selected:border-[var(--ad-ink)] aria-selected:font-semibold aria-selected:text-[var(--ad-ink)] disabled:opacity-50"
              disabled={mode === "review" && !selectedItem?.asset}
              id={mode === "library" ? "new-image-title" : "inspect-image-title"}
              key={mode}
              onClick={() => setWorkspaceMode(mode)}
              onKeyDown={(event) => {
                if (!selectedItem?.asset || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home" ? "review" : event.key === "End" ? "library" : mode === "library" ? "review" : "library";
                setWorkspaceMode(next);
                document.getElementById(next === "library" ? "new-image-title" : "inspect-image-title")?.focus();
              }}
              role="tab"
              tabIndex={mode === activeMode ? 0 : -1}
              type="button"
            >
              {t(mode === "library" ? "New image" : "Inspect")}
            </button>
          ))}
        </div>
      ) : null}
      {composing ? (
        <div aria-labelledby="new-image-title" id="character-image-inspector" role="tabpanel">
          <label className="mt-3 block text-xs font-semibold text-[var(--ad-text-muted)]">
            {t("What should be different this time?")}
            <textarea
              aria-label={`${t(activeConfig.label)} ${t("creative brief")}`}
              className={`${textAreaClass} mt-1 min-h-28`}
              disabled={mutationContextLocked}
              onChange={(event) =>
                setBriefs((current) => ({
                  ...current,
                  [activePurpose]: event.target.value,
                }))
              }
              value={briefs[activePurpose]}
            />
          </label>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ad-text-muted)]">
            <span>{t("Aspect ratio")}: {orientation ?? t("Default")}</span>
            <div aria-label={t("Images per request")} className="inline-flex items-center gap-1" role="group">
              <span className="mr-1 font-semibold">{t("Images per request")}</span>
              {([1, 2, 4] as const).map((option) => (
                <button
                  aria-pressed={batchCount === option}
                  className={cn(
                    "min-h-9 min-w-9 rounded border px-2 font-semibold",
                    batchCount === option
                      ? "border-[var(--ad-ink)] bg-[var(--ad-ink)] text-[var(--ad-surface)]"
                      : "border-[var(--ad-border)] text-[var(--ad-ink)] hover:bg-black/[0.03]",
                  )}
                  disabled={mutationContextLocked}
                  key={option}
                  onClick={() => setBatchCount(option)}
                  type="button"
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
          <details className="mt-3 text-xs">
            <summary className="cursor-pointer font-semibold">
              {t("Settings")}
            </summary>
            <label className="mt-3 block font-semibold text-[var(--ad-text-muted)]">
              {t("Negative prompt")}
              <textarea
                aria-label={t("Negative prompt")}
                className={`${textAreaClass} mt-1 min-h-24`}
                disabled={mutationContextLocked}
                onChange={(event) =>
                  setNegativePrompts((current) => ({
                    ...current,
                    [activePurpose]: event.target.value,
                  }))
                }
                value={negativePrompts[activePurpose]}
              />
            </label>
            <p className="mt-2 leading-5 text-[var(--ad-text-muted)]">
              {t(
                "Identity and quality safeguards are automatic. Add only exclusions specific to this image.",
              )}
            </p>
          </details>
          <CharacterImageCostEstimateNote
            className="mt-3 text-xs leading-5 text-[var(--ad-text-muted)]"
            estimates={estimates}
            imageCount={batchCount}
            profileKey={profileKey}
            variant="manual"
          />
          <WorkspaceButton
            aria-describedby={
              generationAction.disabled
                ? generationAction.descriptionId
                : undefined
            }
            className="mt-3 w-full justify-center"
            disabled={generationAction.disabled}
            onClick={onGenerate}
            tone="primary"
          >
            <WandSparkles className="h-4 w-4" /> {generationAction.text}
          </WorkspaceButton>
          {generationAction.disabled ? (
            <p className="mt-2 text-xs leading-5 text-[var(--ad-text-muted)]" id={generationAction.descriptionId}>
              {t(generationAction.description)}
            </p>
          ) : null}
        </div>
      ) : (
        <p
          aria-labelledby={recurringProductionReady ? "inspect-image-title" : undefined}
          className="mt-2 text-sm leading-6 text-[var(--ad-text-muted)]"
          id="character-image-inspector"
          role={recurringProductionReady ? "tabpanel" : undefined}
        >
          {t("Choose the image that fits this Character. Selection updates the draft; publishing updates the live Character.")}
        </p>
      )}
      {!canSelectDraft && busy === null && selectedItem?.asset ? (
        <p className="mt-2 text-sm">{t("Character editing permission is required to select an image.")}</p>
      ) : null}
    </aside>
  );
}

export function CharacterAssetDecisionBar({
  bootstrapMode,
  busy,
  canGenerate,
  canUseDecisionAction,
  comparisonItem,
  decisionActionLabel,
  mutationContextLocked,
  onApprove,
  onCloseComparison,
  onGenerateVariation,
  refreshWarning,
  selectedItem,
  variationRouteReady,
}: {
  bootstrapMode: boolean;
  busy: CharacterAssetStudioBusy;
  canGenerate: boolean;
  canUseDecisionAction: boolean;
  comparisonItem: CandidateItem | null;
  decisionActionLabel: string;
  mutationContextLocked: boolean;
  onApprove: () => void;
  onCloseComparison: () => void;
  onGenerateVariation: (assetId: string) => void;
  refreshWarning: string | null;
  selectedItem: CandidateItem;
  variationRouteReady: boolean;
}) {
  const { t } = useAdminI18n();
  return (
    <section
      aria-label={t("Current candidate actions")}
      className="space-y-2 rounded-lg border border-[var(--ad-border)] bg-[var(--ad-surface)] p-3"
    >
      <p className="truncate text-sm font-semibold">
        {t("Candidate {number} · {state}", {
          number: selectedItem.ordinal + 1,
          state: t(candidateState(selectedItem)),
        })}
      </p>
      <div className="flex flex-wrap gap-2">
        {comparisonItem ? (
          <WorkspaceButton onClick={onCloseComparison}>
            <X className="h-4 w-4" />
            <span className="sm:hidden">{t("Image")}</span>
            <span className="hidden sm:inline">
              {t("Back to generated image")}
            </span>
          </WorkspaceButton>
        ) : null}
        {selectedItem?.asset ? (
          <WorkspaceButton className="grow" disabled={mutationContextLocked || !canUseDecisionAction || busy !== null || Boolean(refreshWarning)}
            onClick={onApprove} tone="primary">
            {busy === "select" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            {t(decisionActionLabel)}
          </WorkspaceButton>
        ) : null}
        {!bootstrapMode ? (
          <WorkspaceButton
            disabled={
              mutationContextLocked ||
              !variationRouteReady ||
              !canGenerate ||
              busy !== null ||
              !selectedItem.asset
            }
            onClick={() =>
              selectedItem?.asset
                ? onGenerateVariation(selectedItem.asset.id)
                : undefined
            }
          >
            <Sparkles className="h-4 w-4" />
            <span className="sm:hidden">{t("Similar")}</span>
            <span className="hidden sm:inline">{t("More like this")}</span>
          </WorkspaceButton>
        ) : null}
      </div>
    </section>
  );
}
