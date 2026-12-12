"use client";

import { characterVideoProductionRecipe, type CharacterWorkspaceDetail } from "@idream/shared/admin";
import { useCallback } from "react";
import { apiGet } from "@/components/admin/api";
import { assetsListPath, type ContentAsset } from "@/components/admin/assets/assets-api";
import { useAuthorityResource } from "@/lib/authority-resource";
import { adminV2Operation } from "@/lib/admin-v2-operation";
import { MessageCircle } from "lucide-react";
import { useAdminI18n } from "@/components/admin/i18n";
import { WorkspaceButton } from "@/features/operations/WorkspaceUi";
import { CharacterChatLibrary, type CharacterChatLibrarySource } from "./CharacterChatLibrary";
import { chatPackImageProfiles } from "./chat-pack-options";
import { characterVideoSourceOptions } from "./character-video-sources";

export type CharacterChatMediaType = "image" | "video";

// SPEC: 「聊天素材库」是角色工作区「素材」分组下的独立 tab：图片 / 视频两套聊天素材在此浏览、
// 编辑描述、审核发布与批量预生成。图片 / 视频库卡片上的「设置聊天内容」把所选素材带到这里打开。
export function CharacterChatMediaPanel({
  data,
  mediaType,
  onMediaTypeChange,
  source,
  sourceId,
  canReadVideos,
  onCloseSource,
  canRead,
  canWrite,
  canPublish,
}: {
  data: CharacterWorkspaceDetail;
  mediaType: CharacterChatMediaType;
  onMediaTypeChange: (next: CharacterChatMediaType) => void;
  source: CharacterChatLibrarySource | null;
  sourceId: string | null;
  canReadVideos: boolean;
  onCloseSource: () => void;
  canRead: boolean;
  canWrite: boolean;
  canPublish: boolean;
}) {
  const { t } = useAdminI18n();
  // 刷新或前进后退只带素材 ID。重新按角色和类型核实来源，不接受网址里提供的媒体地址。
  const allowed = mediaType === "image" || canReadVideos;
  const lookupId = canRead && (!source || !allowed) && sourceId ? sourceId : "";
  const lookup = useAuthorityResource({
    key: JSON.stringify([data.character.id, mediaType, lookupId, allowed]),
    enabled: Boolean(lookupId && allowed),
    load: useCallback(async () => {
      if (mediaType === "video") {
        const result = await apiGet<{ items: ContentAsset[] }>(assetsListPath({
          targetId: data.character.id, mediaType, search: lookupId,
        }));
        const asset = result.items.find(item => item.id === lookupId && item.type === "video" && item.platformStatus !== "archived");
        return asset ? { id: asset.id, url: asset.url, thumbnailUrl: asset.thumbnailUrl ?? null } : null;
      }
      const page = await adminV2Operation("GET /api/v2/admin/characters/:id/image-sources", {
        path: { id: data.character.id },
        query: new URLSearchParams({ purpose: "character_library", search: lookupId }),
      });
      return page.items.find(asset => asset.id === lookupId) ?? null;
    }, [data.character.id, lookupId, mediaType]),
  }, { retainDataOnError: false });
  const selected = allowed ? source ?? lookup.data : null;
  if (!canRead) {
    return (
      <section className="rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)] p-8">
        <MessageCircle className="h-6 w-6" />
        <h3 className="mt-4 font-semibold">{t("No chat media library permission")}</h3>
      </section>
    );
  }
  return (
    <div className="space-y-4">
      <div aria-label={t("Chat media type")} className="flex flex-wrap gap-2" role="group">
        {(["image", "video"] as const).map((type) => (
          <WorkspaceButton
            aria-pressed={mediaType === type}
            key={type}
            onClick={() => onMediaTypeChange(type)}
            tone={mediaType === type ? "primary" : "default"}
          >
            {t(type === "image" ? "Images" : "Videos")}
          </WorkspaceButton>
        ))}
      </div>
      {lookupId && !selected && (!allowed || !lookup.loading) ? (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
          {t(!allowed ? "No video library permission" : lookup.error
            ? "Chat media could not be loaded" : "This source is no longer in this character's library.")}
          {lookup.error ? <WorkspaceButton onClick={() => void lookup.refresh()}>{t("Retry")}</WorkspaceButton> : null}
          <WorkspaceButton onClick={onCloseSource}>{t("Close")}</WorkspaceButton>
        </div>
      ) : null}
      {lookupId && allowed && lookup.loading ? (
        <p role="status">{t("Loading chat description")}</p>
      ) : (
        <CharacterChatLibrary
          canPublish={canPublish}
          canWrite={canWrite}
          characterId={data.character.id}
          key={mediaType}
          mediaType={mediaType}
          onCloseSource={onCloseSource}
          packProfiles={mediaType === "image" ? chatPackImageProfiles(data)
            : [{ key: characterVideoProductionRecipe.profileKey, label: characterVideoProductionRecipe.modelLabel }]}
          packSources={mediaType === "video" ? characterVideoSourceOptions(data) : undefined}
          source={selected}
        />
      )}
    </div>
  );
}
