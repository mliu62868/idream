import type { CharacterWorkspaceDetail, SystemVoiceCatalogVoiceId } from "@idream/shared/admin";
import { useRef, useState } from "react";
import { adminV2Operation } from "@/lib/admin-v2-operation";
import {
  livePreviewScript,
  voicePreviewRequestBody,
  voicePreviewSignature,
  type VoicePreviewScope,
} from "./character-voice-model";

export type CatalogVoicePreview = {
  src: string;
  signature: string;
  playId: number;
};

export type CatalogVoicePreviewError = {
  scope: VoicePreviewScope;
  signature: string;
  text: string;
};

export type VoicePreviewBusy = {
  scope: VoicePreviewScope;
  voiceId: SystemVoiceCatalogVoiceId;
} | null;

// Keep the live sample available for comparison. Cache just the last script per
// catalog voice for this panel, never in persistent storage or across characters.
export function useCharacterVoicePreview({
  data,
  locale,
  canPreview,
  busy,
  auditionText,
}: {
  data: CharacterWorkspaceDetail;
  locale: string;
  canPreview: boolean;
  busy: boolean;
  auditionText: string;
}) {
  const voice = data.voice;
  const [previewBusy, setPreviewBusy] = useState<VoicePreviewBusy>(null);
  const [live, setLive] = useState<CatalogVoicePreview | null>(null);
  const [audition, setAudition] = useState<CatalogVoicePreview | null>(null);
  const [error, setError] = useState<CatalogVoicePreviewError | null>(null);
  const samples = useRef(new Map<string, CatalogVoicePreview>());
  const lastAudition = useRef(0);
  const liveText = livePreviewScript(voice.systemDefaults.provider, locale, data.character.name);
  const liveSignature = voicePreviewSignature(
    data.character.id, voice, voice.effectiveVoiceId, voice.systemDefaults.delivery, liveText,
  );

  function clearAudition() {
    // Leaving the builder or editing the selection cancels autoplay, even if
    // the user comes back before an old render finishes.
    lastAudition.current++;
    setAudition(null);
    setError((previous) => previous?.scope === "audition" ? null : previous);
  }

  async function previewCatalogVoice(
    voiceId: SystemVoiceCatalogVoiceId,
    scope: VoicePreviewScope,
  ) {
    if (!canPreview || previewBusy || busy) return;
    const delivery = voice.systemDefaults.delivery;
    const text = scope === "audition" ? auditionText : liveText;
    if (text.length < 3) return;
    const signature = voicePreviewSignature(data.character.id, voice, voiceId, delivery, text);
    const playId = ++lastAudition.current;
    setError(null);
    if (scope === "audition") {
      const cached = samples.current.get(voiceId);
      if (cached?.signature === signature) {
        setAudition({ ...cached, playId });
        return;
      }
      setAudition(null);
    }
    setPreviewBusy({ scope, voiceId });
    try {
      const preview = await adminV2Operation("POST /api/v2/admin/voice-defaults/preview", {
        body: voicePreviewRequestBody({
          scope,
          provider: voice.systemDefaults.provider,
          voiceId,
          text,
          delivery,
        }),
      });
      const sample = {
        signature,
        playId,
        src: `data:${preview.contentType};base64,${preview.audioBase64}`,
      };
      if (scope === "live") {
        setLive(sample);
      } else {
        samples.current.set(voiceId, sample);
        if (playId === lastAudition.current) setAudition(sample);
      }
    } catch (cause) {
      if (scope === "audition" && playId !== lastAudition.current) return;
      setError({
        scope,
        signature,
        text: cause instanceof Error ? cause.message : "The system voice preview could not be rendered",
      });
    } finally {
      setPreviewBusy(null);
    }
  }

  return {
    previewBusy, live, liveSignature, audition, error, previewCatalogVoice, clearAudition,
  };
}
