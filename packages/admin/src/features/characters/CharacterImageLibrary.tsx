"use client";

import type { ChangeEvent, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ImageIcon, Loader2, Search, Trash2, Upload, WandSparkles, X } from "lucide-react";
import {
  type CharacterImageSourceAsset,
  type CharacterWorkspaceDetail,
} from "@idream/shared/admin";
import { adminDateLocale, useAdminI18n } from "@/components/admin/i18n";
import { AssetImage } from "@/components/admin/ui/AssetImage";
import { ConfirmDialog, type ConfirmSpec } from "@/components/admin/ui/ConfirmDialog";
import {
  assetArchiveBlocker,
  bulkArchiveAssets,
} from "@/components/admin/assets/assets-api";
import { WorkspaceButton, fieldClass } from "@/features/operations/WorkspaceUi";
import { adminV2Operation } from "@/lib/admin-v2-operation";
import { readActiveDurableMutationIntent } from "@/lib/durable-mutation-intent";
import { useCharacterLibraryAssets } from "./use-character-library-assets";
import { usableLibraryVideoSource } from "./character-video-sources";
import { CharacterAssetStudio } from "./CharacterAssetStudio";
import type { CharacterAssetProjectMutation } from "./character-asset-studio-authority";
import type { CharacterChatLibrarySource } from "./CharacterChatLibrary";
import { operatorReasonOrDefault, CHARACTER_LIBRARY_ARCHIVE_DEFAULT_REASON } from "./character-library-archive";
import { characterAssetPurposeLabel, characterAssetPurposes, purposeConfig, type CharacterAssetPurpose } from "./character-asset-studio-authority";
import { draftImageSelectionFrozen, useCharacterDraftImageSelection } from "./useCharacterDraftImageSelection";

const BULK_ARCHIVE_LIMIT = 100;
// The server names files it did not receive a name for; such a name says nothing.
const GENERIC_FILENAME = /^image-source\.[a-z0-9]+$/i;

type CharacterImageLibraryProps = {
  actorId: string;
  data: CharacterWorkspaceDetail;
  canRead: boolean;
  canReadProduction: boolean;
  canCreate: boolean;
  canArchive: boolean;
  placements?: ReactNode;
  onCreateVideo?: (assetId: string) => void;
  onContinue: (tab: "visual" | "release") => void;
  /** Opens this image in the Chat media library tab. */
  onSetUpChatContent?: (source: CharacterChatLibrarySource) => void;
  onProjectReload: () => Promise<void>;
  commitProjectMutation: CharacterAssetProjectMutation;
};

function isPlacementPurpose(purpose: string): purpose is CharacterAssetPurpose {
  return (characterAssetPurposes as readonly string[]).includes(purpose);
}

export function CharacterImageLibrary({
  actorId,
  data,
  canRead,
  canReadProduction,
  canCreate,
  canArchive,
  placements,
  onContinue,
  onCreateVideo,
  onSetUpChatContent,
  onProjectReload,
  commitProjectMutation,
}: CharacterImageLibraryProps) {
  const { locale, t } = useAdminI18n();
  const [archiveSelection, setArchiveSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [placingAssetId, setPlacingAssetId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const activeImage = data.mediaOperations.operations.find((operation) =>
    operation.modality === "image" && operation.requestId &&
    ["pending", "queued", "running", "moderating_input", "moderating_output", "finalizing", "unknown"].includes(operation.status ?? "")
  );
  const { completed, total, missingPurposes } = data.journey.assetPack.draft;
  const incomplete = completed < total && !draftImageSelectionFrozen(data);
  // SPEC: 没有生图权限的人（发布运营）只在有进行中的生成时打开创作区查看进度，
  //       不会因为「还没有身份」被带进一个只能看到禁用生图按钮的创作区。
  const [generatorOpen, setGeneratorOpen] = useState(() =>
    (canReadProduction && canCreate && incomplete) || (canCreate && data.visual.identityBootstrap.allowed) || Boolean(activeImage) || Boolean(
      readActiveDurableMutationIntent({ scope: `character-asset:create:${actorId}:${data.character.id}` }) ??
      readActiveDurableMutationIntent({ scope: `character-asset:selection:${actorId}:${data.character.id}` }),
    ),
  );
  const showGenerator = generatorOpen;
  const activeImageLabel = activeImage?.status === "unknown"
    ? "Generation result awaiting confirmation"
    : "Image request in progress";
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [archiveSpec, setArchiveSpec] = useState<ConfirmSpec | null>(null);
  const archiveGeneration = useRef(0);
  useEffect(() => () => { archiveGeneration.current += 1; }, [canArchive]);
  if (archiveSpec && !canArchive) setArchiveSpec(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const { assets, search, setSearch, loadAssets, loading, loadError, nextCursor } = useCharacterLibraryAssets(
    canRead,
    useCallback((term, cursor) => adminV2Operation("GET /api/v2/admin/characters/:id/image-sources", {
      path: { id: data.character.id },
      query: new URLSearchParams({
        purpose: "character_library",
        ...(term ? { search: term } : {}),
        ...(cursor ? { cursor } : {}),
      }),
    }), [data.character.id]),
    t("Character images could not be loaded"),
  );

  const selection = useCharacterDraftImageSelection({
    actorId,
    data,
    canWrite: canCreate,
    commitProjectMutation,
    reloadProject: async () => {
      await Promise.all([onProjectReload(), loadAssets()]);
    },
    feedback: {
      error: (next) => setError(next),
    },
  });
  const selectionFrozen = draftImageSelectionFrozen(data);

  async function placeAsset(purpose: CharacterAssetPurpose, asset: CharacterImageSourceAsset) {
    setPlacingAssetId(asset.id);
    setMessage(null);
    try {
      await selection.selectLibraryAsset(purpose, asset, () => {
        setMessage(t("Image placed. It goes live with the next Release."));
        void loadAssets();
      });
    } finally {
      setPlacingAssetId(null);
    }
  }

  function toggleArchiveSelection(assetId: string) {
    setArchiveSelection((current) => {
      const next = new Set(current);
      if (!next.delete(assetId) && next.size < BULK_ARCHIVE_LIMIT) next.add(assetId);
      return next;
    });
  }

  const refreshAfterProduction = useCallback(async () => {
    await Promise.all([onProjectReload(), loadAssets()]);
  }, [loadAssets, onProjectReload]);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!file || uploading || !canCreate) return;
    if (file.size > 15 * 1024 * 1024) {
      setError(t("Image must be 15 MB or smaller"));
      return;
    }
    if (file.type && !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setError(t("Choose a JPG, PNG, or WebP image"));
      return;
    }
    setUploading(true);
    setError(null);
    setMessage(null);
    const form = new FormData();
    form.set("purpose", "character_library");
    form.set("image", file, file.name);
    try {
      await adminV2Operation(
        "POST /api/v2/admin/characters/:id/image-sources",
        {
          path: { id: data.character.id },
          // SPEC: 上传的意图由「哪个文件」定义 —— form 不进签名，没有它两次不同的上传会共用一把键。
          intent: `${file.name}:${file.size}:${file.lastModified}`,
          form,
        },
      );
      setMessage(t(data.visual.identityBootstrap.allowed
        ? "Image imported. Establish an identity to use it as a display image."
        : "Image imported. Choose which display image it fills."));
      // 上传已提交。视频源列表来自角色详情，刷新出错时保留成功回执，避免重复上传。
      await refreshAfterProduction().catch(() => setError(t("Character assets could not be refreshed")));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Image import failed"));
    } finally {
      setUploading(false);
    }
  }

  // SPEC: 依赖检查由服务端决定且全成或全拒（assets/bulk）；原因选填，留空用默认。
  function requestArchive(assetIds: readonly string[]) {
    const generation = archiveGeneration.current;
    const single = assetIds.length === 1;
    setArchiveSpec({
      title: single ? "Remove image from library?" : t("Remove {count} images from the library?", { count: assetIds.length }),
      summary: single
        ? t("An image used as a display image must be replaced first.")
        : t("If any of these images is in use, none will be removed. Replace it as a display image first."),
      consequence: {
        effect: single ? "The image will be archived and hidden from this Character's library." : "These images will be archived and hidden from this Character's library.",
        reversible: false,
      },
      reasonOptional: true,
      reasonLabel: "Removal reason (optional)",
      submitLabel: "Remove from library",
      onSubmit: async (reason) => {
        if (generation !== archiveGeneration.current) return;
        try {
          await bulkArchiveAssets({
            assetIds,
            reason: operatorReasonOrDefault(reason, CHARACTER_LIBRARY_ARCHIVE_DEFAULT_REASON),
          });
          if (generation !== archiveGeneration.current) return;
          setMessage(single ? t("Image removed from the library") : t("{count} images removed from the library", { count: assetIds.length }));
          setArchiveSelection(new Set());
          await refreshAfterProduction().catch(() => setError(t("Character assets could not be refreshed")));
        } catch (cause) {
          if (generation !== archiveGeneration.current) return;
          const blocker = assetArchiveBlocker(cause);
          if (blocker?.kind === "dependency" && blocker.dependencies.length > 0) {
            throw new Error(t(single
              ? "Replace this display image before removing it."
              : "At least one of these images is in use as a display image, so none were removed. Replace it first."));
          }
          throw cause;
        }
      },
    });
  }

  if (!canRead) {
    return (
      <section className="rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)] p-8">
        <ImageIcon className="h-6 w-6" />
        <h3 className="mt-4 font-semibold">{t("No image library permission")}</h3>
      </section>
    );
  }

  const query = search.trim().toLowerCase();
  const visibleAssets = assets;
  const feedback = (
    <>
      {error ? <p className="rounded-lg bg-[var(--ad-red-bg)] p-3 text-sm text-[var(--ad-red-text)]" role="alert">{t(error)}</p> : null}
      {message ? <p className="rounded-lg bg-[var(--ad-green-bg)] p-3 text-sm text-[var(--ad-green-text)]" role="status">{message}</p> : null}
    </>
  );
  const creator = showGenerator ? (
    <section aria-label={t("Image creator")} className="rounded-xl border border-[var(--ad-border)] bg-black/[0.015] p-3 sm:p-4">
      <CharacterAssetStudio
        actorId={actorId}
        commitProjectMutation={commitProjectMutation}
        data={data}
        libraryAssets={assets}
        key={`${actorId}:${data.character.id}:production`}
        onContinue={onContinue}
        onCreateVideo={onCreateVideo}
        onProjectReload={refreshAfterProduction}
        permissions={{
          read: canReadProduction,
          create: canCreate,
          selectDraft: canCreate,
        }}
      />
    </section>
  ) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="break-words text-lg font-semibold">{t("All images for {name}", { name: data.preview.draft.name })}</h3>
          {incomplete && missingPurposes[0] ? (
            <p className="mt-1 text-xs text-[var(--ad-text-muted)]">
              {t("Next image: {slot}", { slot: t(characterAssetPurposeLabel(missingPurposes[0])) })}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {placements ? <a className="inline-flex min-h-9 items-center px-1 text-sm font-semibold underline underline-offset-4" href="#character-placement-title">{t("Choose from library")}</a> : null}
          {canCreate ? (
            <>
              <input
                accept="image/jpeg,image/png,image/webp"
                aria-label={t("Import image")}
                hidden
                onChange={(event) => void upload(event)}
                ref={inputRef}
                type="file"
              />
              <WorkspaceButton disabled={uploading} onClick={() => inputRef.current?.click()}>
                {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload aria-hidden="true" className="h-4 w-4" />}
                {t(incomplete ? "Import existing image" : "Import image")}
              </WorkspaceButton>
            </>
          ) : null}
          {canCreate || activeImage || showGenerator ? (
            <WorkspaceButton aria-expanded={showGenerator} disabled={!canReadProduction} onClick={() => setGeneratorOpen((open) => !open)} tone={showGenerator ? "default" : "primary"}>
              {showGenerator ? <X aria-hidden="true" className="h-4 w-4" /> : <WandSparkles aria-hidden="true" className="h-4 w-4" />}
              {t(showGenerator ? "Close creator" : activeImage ? "View generation" : "Create images")}
            </WorkspaceButton>
          ) : null}
        </div>
      </div>
      {feedback}
      {loadError ? (
        <div className="rounded-lg bg-[var(--ad-red-bg)] p-4 text-sm text-[var(--ad-red-text)]" role="alert">
          <p className="font-semibold">{t("Character images could not be loaded")}</p>
          {assets.length > 0 ? <p className="mt-1">{t("Showing previously loaded items.")}</p> : null}
          <details className="mt-2">
            <summary className="cursor-pointer">{t("Error details")}</summary>
            <p className="mt-1 break-words">{t(loadError)}</p>
          </details>
          <WorkspaceButton className="mt-3" disabled={loading} onClick={() => void loadAssets()}>{t("Retry")}</WorkspaceButton>
        </div>
      ) : null}

      {activeImage ? <p className="rounded-lg bg-[var(--ad-blue-bg)] p-3 text-sm" role="status">{t(activeImageLabel)}</p> : null}
      {creator}
      {placements}

      <section aria-busy={loading} aria-label={t("Character image library")}>
        <label className="relative mb-3 block max-w-md">
          <span className="sr-only">{t("Search images")}</span>
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[var(--ad-text-muted)]" />
          <input
            className={`${fieldClass} pl-9`}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Search by file name, tag, description or date")}
            value={search}
          />
        </label>
        {canArchive && archiveSelection.size > 0 ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm" data-testid="image-library-bulk-actions">
            <span>{t("{count} selected", { count: archiveSelection.size })}</span>
            <WorkspaceButton onClick={() => requestArchive([...archiveSelection])} tone="danger">
              <Trash2 className="h-4 w-4" /> {t("Remove from library")}
            </WorkspaceButton>
            <WorkspaceButton onClick={() => setArchiveSelection(new Set())}>{t("Clear selection")}</WorkspaceButton>
          </div>
        ) : null}
        {/* SPEC: Only a successful read can establish an empty library. */}
        {loading && assets.length === 0 ? (
          <div className="grid min-h-48 place-items-center rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)]">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : loadError && assets.length === 0 ? null : visibleAssets.length === 0 ? (
          <div className="grid min-h-52 place-items-center rounded-xl border border-dashed border-[var(--ad-border)] bg-black/[0.015] p-8 text-center">
            <div>
              <ImageIcon className="mx-auto h-7 w-7 text-[var(--ad-text-muted)]" />
              <h3 className="mt-3 font-semibold">{t(query ? "No matching images" : activeImage ? activeImageLabel : "No images yet")}</h3>
              {query ? (
                <WorkspaceButton className="mt-3" onClick={() => setSearch("")}>{t("Clear search")}</WorkspaceButton>
              ) : (
                activeImage ? null : <p className="mt-1 text-sm text-[var(--ad-text-muted)]">{t("Create or import the first image for this Character.")}</p>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            {visibleAssets.map((asset) => {
              const usedIn = asset.qualification?.selectedPurposes ?? [];
              const placeable = (asset.qualification?.selectablePurposes ?? []).filter(isPlacementPurpose);
              return (
              <article className="group overflow-hidden rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)]" key={asset.id}>
                <AssetImage asset={{
                  url: asset.url,
                  thumbnailUrl: asset.thumbnailUrl ?? asset.url,
                }} />
                <div className="p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">
                        {t(
                          asset.qualification?.source === "generation"
                            ? "Generated"
                            : asset.qualification?.source === "operator_upload"
                              ? "Imported"
                              : "Legacy",
                        )}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-[var(--ad-text-muted)]">
                        {[
                          new Date(asset.createdAt).toLocaleString(adminDateLocale(locale)),
                          GENERIC_FILENAME.test(asset.filename) ? null : asset.filename,
                        ].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <span className="rounded-sm bg-black/[0.05] px-2 py-1 text-[10px] font-semibold uppercase tracking-wide">
                      {t((asset.qualification?.state ?? "candidate").replaceAll("_", " "))}
                    </span>
                  </div>
                  {usedIn.length > 0 ? (
                    <p className="mt-2 flex flex-wrap items-center gap-1 text-xs font-semibold text-[var(--ad-green-text)]" data-testid="image-placements">
                      <Check aria-hidden="true" className="h-3.5 w-3.5" />
                      {t("Used as {slots}", {
                        slots: usedIn.filter(isPlacementPurpose).map((purpose) => t(purposeConfig[purpose].label)).join(" · "),
                      })}
                    </p>
                  ) : null}
                  {asset.qualification?.blockers.length ? (
                    <p className="mt-2 text-xs leading-5 text-[var(--ad-yellow-text)]">
                      {t("Needs attention: {reasons}", {
                        reasons: asset.qualification.blockers
                          .map((blocker) => t(blocker.replaceAll("_", " ")))
                          .join(", "),
                      })}
                    </p>
                  ) : null}
                  {/* INVARIANT: 三个槽位用三张不同图片，已占用槽位的图不再提供其它槽位。 */}
                  {canCreate && usedIn.length === 0 && placeable.length > 0 ? (
                    <div className="mt-3 flex flex-wrap gap-1.5" data-testid="image-placement-actions">
                      {placeable.map((purpose) => (
                        <button
                          className="min-h-9 rounded-md border border-[var(--ad-border)] px-2 text-xs font-semibold hover:bg-black/[0.03] disabled:cursor-not-allowed disabled:opacity-40"
                          disabled={selectionFrozen || placingAssetId !== null || Boolean(selection.intent)}
                          key={purpose}
                          onClick={() => void placeAsset(purpose, asset)}
                          type="button"
                        >
                          {t(purposeConfig[purpose].actionLabel)}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {onCreateVideo && canReadProduction && usableLibraryVideoSource(asset) ? (
                      <WorkspaceButton className="min-h-9 px-2 text-xs" onClick={() => onCreateVideo(asset.id)}>
                        {t("Use for video")}
                      </WorkspaceButton>
                    ) : null}
                    {canReadProduction && onSetUpChatContent ? <WorkspaceButton className="min-h-9 px-2 text-xs" onClick={() => onSetUpChatContent({ id: asset.id, url: asset.url, thumbnailUrl: asset.thumbnailUrl ?? null })}>{t("Set up chat content")}</WorkspaceButton> : null}
                    {canArchive ? (
                      <>
                        <button
                          aria-label={t("Remove image from library")}
                          className="grid min-h-10 min-w-10 place-items-center rounded-md text-[var(--ad-text-muted)] hover:bg-[var(--ad-red-bg)] hover:text-[var(--ad-red-text)]"
                          onClick={() => requestArchive([asset.id])}
                          type="button"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                        <label className="ml-auto inline-flex min-h-10 items-center gap-1.5 text-xs text-[var(--ad-text-muted)]">
                          <input
                            checked={archiveSelection.has(asset.id)}
                            onChange={() => toggleArchiveSelection(asset.id)}
                            type="checkbox"
                          />
                          {t("Select")}
                        </label>
                      </>
                    ) : null}
                  </div>
                </div>
              </article>
              );
            })}
          </div>
        )}
        {nextCursor ? (
          <WorkspaceButton className="mt-4" disabled={loading} onClick={() => void loadAssets(nextCursor)}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {t("Load more images")}
          </WorkspaceButton>
        ) : null}
      </section>
      {archiveSpec ? <ConfirmDialog onClose={() => setArchiveSpec(current => current === archiveSpec ? null : current)} spec={archiveSpec} /> : null}
    </div>
  );
}
