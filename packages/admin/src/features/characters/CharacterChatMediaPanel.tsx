"use client";

import { characterVideoProductionRecipe, type CharacterWorkspaceDetail } from "@idream/shared/admin";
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
  onCloseSource,
  canRead,
  canWrite,
  canPublish,
}: {
  data: CharacterWorkspaceDetail;
  mediaType: CharacterChatMediaType;
  onMediaTypeChange: (next: CharacterChatMediaType) => void;
  source: CharacterChatLibrarySource | null;
  onCloseSource: () => void;
  canRead: boolean;
  canWrite: boolean;
  canPublish: boolean;
}) {
  const { t } = useAdminI18n();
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
      {mediaType === "image" ? (
        <CharacterChatLibrary
          canPublish={canPublish}
          canWrite={canWrite}
          characterId={data.character.id}
          key="image"
          mediaType="image"
          onCloseSource={onCloseSource}
          packProfiles={chatPackImageProfiles(data)}
          source={source}
        />
      ) : (
        <CharacterChatLibrary
          canPublish={canPublish}
          canWrite={canWrite}
          characterId={data.character.id}
          key="video"
          mediaType="video"
          onCloseSource={onCloseSource}
          packProfiles={[{ key: characterVideoProductionRecipe.profileKey, label: characterVideoProductionRecipe.modelLabel }]}
          packSources={characterVideoSourceOptions(data)}
          source={source}
        />
      )}
    </div>
  );
}
