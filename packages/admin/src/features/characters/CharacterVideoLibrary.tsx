"use client";

import type { ChangeEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CharacterWorkspaceDetail } from "@idream/shared/admin";
import { Loader2, Search, Trash2, Upload, Video, WandSparkles, X } from "lucide-react";
import { apiGet } from "@/components/admin/api";
import { useAdminI18n } from "@/components/admin/i18n";
import { ConfirmDialog, type ConfirmSpec } from "@/components/admin/ui/ConfirmDialog";
import {
  assetArchiveBlocker,
  assetsListPath,
  bulkArchiveAssets,
  type ContentAsset,
} from "@/components/admin/assets/assets-api";
import { WorkspaceButton, fieldClass } from "@/features/operations/WorkspaceUi";
import { adminV2Operation } from "@/lib/admin-v2-operation";
import { readActiveDurableMutationIntent } from "@/lib/durable-mutation-intent";
import { useAuthorityResource } from "@/lib/authority-resource";
import { characterVideoSourceOptions, usableLibraryVideoSource } from "./character-video-sources";
import { useCharacterLibraryAssets } from "./use-character-library-assets";
import {
  CharacterVideoStudio,
  type RunCommittedMutation,
} from "./CharacterVideoStudio";
import type { CharacterChatLibrarySource } from "./CharacterChatLibrary";
import { operatorReasonOrDefault, CHARACTER_LIBRARY_ARCHIVE_DEFAULT_REASON } from "./character-library-archive";

type CharacterVideoLibraryProps = {
  actorId: string;
  data: CharacterWorkspaceDetail;
  canRead: boolean;
  canReadProduction: boolean;
  canImport: boolean;
  canCreate: boolean;
  canArchive: boolean;
  initialSourceAssetId?: string;
  onCreateImage: () => void;
  /** Opens this video in the Chat media library tab. */
  onSetUpChatContent?: (source: CharacterChatLibrarySource) => void;
  onProjectReload: () => Promise<void>;
  runCommittedMutation: RunCommittedMutation;
};

export function CharacterVideoLibrary({
  actorId,
  data,
  canRead,
  canReadProduction,
  canImport,
  canCreate,
  canArchive,
  initialSourceAssetId,
  onCreateImage,
  onSetUpChatContent,
  onProjectReload,
  runCommittedMutation,
}: CharacterVideoLibraryProps) {
  const { t } = useAdminI18n();
  const [uploading, setUploading] = useState(false);
  const activeVideo = data.mediaOperations.operations.find((operation) =>
    operation.modality === "video" && operation.requestId &&
    ["pending", "queued", "running", "moderating_input", "moderating_output", "finalizing", "unknown"].includes(operation.status ?? "")
  );
  const [creatorOpen, setCreatorOpen] = useState(() => Boolean(
    initialSourceAssetId || readActiveDurableMutationIntent({ scope: `character-video:create:${actorId}:${data.character.id}` }),
  ));
  // 恢复任务时展开制作区，任务结束后保留结果，直到运营手动关闭。
  if (canReadProduction && activeVideo && !creatorOpen) setCreatorOpen(true);
  const showCreator = canReadProduction && creatorOpen;
  // 旧图不一定在详情的源图池里。地址栏只给出 ID，必须从所属角色的图库重新取得素材。
  const lookupId = initialSourceAssetId && showCreator && canCreate &&
    !characterVideoSourceOptions(data).some((source) => source.assetId === initialSourceAssetId)
    ? initialSourceAssetId : "";
  const librarySource = useAuthorityResource({
    key: JSON.stringify([data.character.id, lookupId]),
    enabled: Boolean(lookupId),
    load: useCallback(async () => {
      const result = await adminV2Operation("GET /api/v2/admin/characters/:id/image-sources", {
        path: { id: data.character.id },
        query: new URLSearchParams({ purpose: "character_library", search: lookupId }),
      });
      return result.items.find((asset) => asset.id === lookupId && usableLibraryVideoSource(asset)) ?? null;
    }, [data.character.id, lookupId]),
  }, { retainDataOnError: false });
  const extraSource = lookupId ? librarySource.data : null;
  const studioData = extraSource ? {
    ...data,
    visual: {
      ...data.visual,
      videoSources: [...data.visual.videoSources, {
        mediaAssetId: extraSource.id,
        available: true,
        url: extraSource.url,
        thumbnailUrl: extraSource.thumbnailUrl,
      }],
    },
  } : data;
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [archiveSpec, setArchiveSpec] = useState<ConfirmSpec | null>(null);
  const archiveGeneration = useRef(0);
  useEffect(() => () => { archiveGeneration.current += 1; }, [canArchive]);
  if (archiveSpec && !canArchive) setArchiveSpec(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const { assets, search, setSearch, loadAssets, loading, loadError, nextCursor } = useCharacterLibraryAssets(
    canRead,
    useCallback(async (term, cursor) => {
      const result = await apiGet<{ items: ContentAsset[]; nextCursor?: string | null }>(
        assetsListPath({
          mediaType: "video",
          targetId: data.character.id,
          search: term || undefined,
          cursor,
          limit: 25,
        }),
      );
      return { ...result, items: result.items.filter((asset) => asset.platformStatus !== "archived") };
    }, [data.character.id]),
    t("Character videos could not be loaded"),
  );

  const refreshAfterProduction = useCallback(async () => {
    await onProjectReload();
    await loadAssets();
  }, [loadAssets, onProjectReload]);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!file || uploading || !canImport) return;
    if (file.size > 100 * 1024 * 1024) {
      setError(t("Video must be 100 MB or smaller"));
      return;
    }
    const extension = file.name.toLowerCase().match(/\.(mp4|webm)$/)?.[1];
    const type = file.type || (extension ? `video/${extension}` : "");
    if (!["video/mp4", "video/webm"].includes(type)) {
      setError(t("Choose an MP4 or WebM video"));
      return;
    }
    setUploading(true);
    setError(null);
    setMessage(null);
    const form = new FormData();
    form.set("purpose", "character_video_library");
    // 空 MIME 经 multipart 传输会变成 application/octet-stream，服务端仍按实际字节校验。
    form.set("video", file.type ? file : new File([file], file.name, { type, lastModified: file.lastModified }));
    try {
      await adminV2Operation(
        "POST /api/v2/admin/characters/:id/video-sources",
        {
          path: { id: data.character.id },
          // SPEC: 上传的意图由「哪个文件」定义 —— form 不进签名，没有它两次不同的上传会共用一把键。
          intent: `${file.name}:${file.size}:${file.lastModified}`,
          form,
        },
      );
      setMessage(t("Video imported to this Character's library"));
      await loadAssets();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Video import failed"));
    } finally {
      setUploading(false);
    }
  }

  function requestArchive(asset: ContentAsset) {
    const generation = archiveGeneration.current;
    setArchiveSpec({
      title: "Remove video from library?",
      summary: t("Videos used by an active campaign or release must be replaced first."),
      consequence: {
        effect: "The video will be archived and hidden from this Character's library.",
        reversible: false,
      },
      reasonOptional: true,
      reasonLabel: "Removal reason (optional)",
      submitLabel: "Remove from library",
      onSubmit: async (reason) => {
        if (generation !== archiveGeneration.current) return;
        try {
          await bulkArchiveAssets({
            assetIds: [asset.id],
            reason: operatorReasonOrDefault(reason, CHARACTER_LIBRARY_ARCHIVE_DEFAULT_REASON),
          });
          if (generation !== archiveGeneration.current) return;
          setMessage(t("Video removed from the library"));
          await loadAssets();
        } catch (cause) {
          if (generation !== archiveGeneration.current) return;
          const blocker = assetArchiveBlocker(cause);
          if (blocker?.kind === "dependency" && blocker.dependencies.length > 0) {
            throw new Error(t("Replace this video where it is in use before removing it."));
          }
          throw cause;
        }
      },
    });
  }

  // 角色任务与完整视频库分别授权。发布者可查看任务，但不能发起制作。
  if (!canRead && !canReadProduction) {
    return (
      <section className="rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)] p-8">
        <Video className="h-6 w-6" />
        <h3 className="mt-4 font-semibold">{t("No video library permission")}</h3>
      </section>
    );
  }

  const query = search.trim().toLowerCase();
  const visibleAssets = assets;
  const readOnlyRuns = canReadProduction && !canCreate;
  const ToggleIcon = showCreator ? X : readOnlyRuns ? Video : WandSparkles;
  const toggleLabel = readOnlyRuns
    ? t(showCreator ? "Close video tasks" : "View video tasks")
    : t(showCreator ? "Close creator" : "Create video");

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="min-w-0 flex-[1_1_14rem] break-words text-lg font-semibold">
          {t(canRead ? "All videos for {name}" : "Character video", { name: data.preview.draft.name })}
        </h3>
        <div className="flex flex-wrap gap-2">
          {canCreate || canImport ? (
            <>
              <input
                accept="video/mp4,video/webm,.mp4,.webm"
                aria-label={t("Import video")}
                disabled={!canImport || uploading}
                hidden
                onChange={(event) => void upload(event)}
                ref={inputRef}
                type="file"
              />
              <WorkspaceButton disabled={!canImport || uploading} onClick={() => inputRef.current?.click()}>
                {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {t("Import video")}
              </WorkspaceButton>
            </>
          ) : null}
          {canReadProduction ? (
            <WorkspaceButton
              aria-expanded={showCreator}
              disabled={Boolean(activeVideo)}
              onClick={() => setCreatorOpen((open) => !open)}
              tone={showCreator || readOnlyRuns ? "default" : "primary"}
            >
              <ToggleIcon className="h-4 w-4" />
              {activeVideo ? t("Video generation in progress") : toggleLabel}
            </WorkspaceButton>
          ) : null}
        </div>
      </div>

      {!canRead && readOnlyRuns ? <p className="text-sm text-[var(--ad-text-muted)]">{t("No video library permission")}</p> : null}
      {error ? <p className="rounded-lg bg-[var(--ad-red-bg)] p-3 text-sm text-[var(--ad-red-text)]" role="alert">{t(error)}</p> : null}
      {message ? <p className="rounded-lg bg-[var(--ad-green-bg)] p-3 text-sm text-[var(--ad-green-text)]" role="status">{message}</p> : null}
      {loadError ? (
        <div className="rounded-lg bg-[var(--ad-red-bg)] p-4 text-sm text-[var(--ad-red-text)]" role="alert">
          <p className="font-semibold">{t("Character videos could not be loaded")}</p>
          {assets.length > 0 ? <p className="mt-1">{t("Showing previously loaded items.")}</p> : null}
          <details className="mt-2">
            <summary className="cursor-pointer">{t("Error details")}</summary>
            <p className="mt-1 break-words">{t(loadError)}</p>
          </details>
          <WorkspaceButton className="mt-3" disabled={loading} onClick={() => void loadAssets()}>{t("Retry")}</WorkspaceButton>
        </div>
      ) : null}

      {showCreator ? (
        <section aria-label={t(readOnlyRuns ? "Video tasks" : "Video creator")} className="rounded-xl border border-[var(--ad-border)] bg-black/[0.015] p-3 sm:p-4">
          {librarySource.error ? (
            <div role="alert" className="mb-3 flex items-center gap-3 text-sm text-[var(--ad-red-text)]">
              {t("Could not verify the video source")}
              <WorkspaceButton onClick={() => void librarySource.refresh()}>{t("Retry")}</WorkspaceButton>
            </div>
          ) : null}
          <CharacterVideoStudio
            actorId={actorId}
            data={studioData}
            initialSourceAssetId={initialSourceAssetId}
            onCreateImage={onCreateImage}
            onProjectReload={refreshAfterProduction}
            permissions={{ read: canReadProduction, create: canCreate }}
            runCommittedMutation={runCommittedMutation}
          />
        </section>
      ) : null}

      {canRead ? (
        <section aria-busy={loading} aria-label={t("Character video library")}>
          <label className="relative mb-3 block max-w-md">
            <span className="sr-only">{t("Search videos")}</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[var(--ad-text-muted)]" />
            <input
              className={`${fieldClass} pl-9`}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("Search videos")}
              value={search}
            />
          </label>
          {/* SPEC: Only a successful read can establish an empty library. */}
          {loading && assets.length === 0 ? (
            <div className="grid min-h-48 place-items-center rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)]">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : (loadError || activeVideo) && assets.length === 0 ? null : visibleAssets.length === 0 ? (
            <div className="grid min-h-52 place-items-center rounded-xl border border-dashed border-[var(--ad-border)] bg-black/[0.015] p-8 text-center">
              <div>
                <Video className="mx-auto h-7 w-7 text-[var(--ad-text-muted)]" />
                <h3 className="mt-3 font-semibold">{t(query ? "No matching videos" : "No videos yet")}</h3>
                {query ? (
                  <WorkspaceButton className="mt-3" onClick={() => setSearch("")}>{t("Clear search")}</WorkspaceButton>
                ) : (
                  <p className="mt-1 text-sm text-[var(--ad-text-muted)]">{t("Create or import the first video for this Character.")}</p>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {visibleAssets.map((asset) => (
                <article className="overflow-hidden rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)]" key={asset.id}>
                  <video
                    aria-label={t("Video for {name}", { name: data.character.name })}
                    className="aspect-video w-full bg-black object-contain"
                    controls
                    poster={asset.thumbnailUrl && asset.thumbnailUrl !== asset.url ? asset.thumbnailUrl : undefined}
                    preload="metadata"
                    src={asset.url}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0 flex-[1_1_5rem]">
                      <p className="text-sm font-semibold">{t(asset.sourceJob ? "Generated" : "Imported")}</p>
                      <p className="mt-0.5 truncate text-[11px] text-[var(--ad-text-muted)]">{asset.id}</p>
                    </div>
                    {canReadProduction && onSetUpChatContent ? <WorkspaceButton onClick={() => onSetUpChatContent({ id: asset.id, url: asset.url, thumbnailUrl: asset.thumbnailUrl ?? null })}>{t("Set up chat content")}</WorkspaceButton> : null}
                    {canArchive ? (
                      <button
                        aria-label={t("Remove video from library")}
                        className="grid min-h-10 min-w-10 place-items-center rounded-md text-[var(--ad-text-muted)] hover:bg-[var(--ad-red-bg)] hover:text-[var(--ad-red-text)]"
                        onClick={() => requestArchive(asset)}
                        type="button"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          )}
          {nextCursor ? <WorkspaceButton className="mt-4" disabled={loading} onClick={() => void loadAssets(nextCursor)}>{t("Load more videos")}</WorkspaceButton> : null}
        </section>
      ) : (
        <p className="text-sm text-[var(--ad-text-muted)]">
          {t(canCreate ? "You can create videos here. Browsing the full video library requires separate access." : "No video library permission")}
        </p>
      )}
      {archiveSpec ? <ConfirmDialog onClose={() => setArchiveSpec(current => current === archiveSpec ? null : current)} spec={archiveSpec} /> : null}
    </div>
  );
}
