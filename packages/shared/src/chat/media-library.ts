import { z } from "zod";
import type { ChatToolDefinition } from "./openai-compatible-model";
import { EDIT_LAST_IMAGE_TOOL, EDIT_LAST_IMAGE_TOOL_DEFINITION } from "./image-action";

export const MEDIA_STATUS_LANGUAGES = ["en", "zh", "zh-Hant", "ja", "ko", "ru", "ar", "hi", "th", "es", "fr", "de", "pt"] as const;
export const REQUEST_CHARACTER_MEDIA_TOOL = "request_character_media" as const;
export const RESEND_SESSION_MEDIA_TOOL = "resend_session_media" as const;
export const companionMediaToolNameSchema = z.enum([REQUEST_CHARACTER_MEDIA_TOOL, RESEND_SESSION_MEDIA_TOOL, EDIT_LAST_IMAGE_TOOL]);
// Main-side lockless read-only fulfillment routing budget before falling back to live Gen.
export const CHAT_MEDIA_FULFILLMENT_ROUTE_BUDGET_MS = 1_500;

const wordBoundaries = new Intl.Segmenter("und", { granularity: "word" });

// A partial word (e.g. "hat" in "that") is not evidence. Unicode word
// boundaries also work for descriptions written without spaces.
export function containsLibraryPhrase(observation: string, phrase: string): boolean {
  if (!phrase) return false;
  if (observation === phrase) return true;
  let start = observation.indexOf(phrase);
  if (start < 0) return false;
  const words = wordBoundaries.segment(observation);
  while (start >= 0) {
    const end = start + phrase.length;
    if (words.containing(start)?.index === start && (end === observation.length || words.containing(end)?.index === end)) return true;
    start = observation.indexOf(phrase, start + 1);
  }
  return false;
}

const fact = z.string().trim().min(1).max(160);
const mediaId = z.string().trim().min(1).max(160);

export const requestCharacterMediaArgsSchema = z.object({
  kind: z.enum(["image", "video"]),
  direction: z.string().trim().min(1).max(1_200),
  subject: z.enum(["companion", "scene"]),
  requestedNudity: z.enum(["unspecified", "none", "partial", "full"]).default("unspecified"),
  mustHave: z.array(fact).max(16).default([]),
  mustExclude: z.array(fact).max(16).default([]),
  mode: z.enum(["auto", "force_new", "existing_only", "availability"]).default("auto"),
  orientation: z.enum(["portrait", "landscape", "square"]).optional(),
  minDurationSeconds: z.number().finite().nonnegative().max(600).optional(),
  maxDurationSeconds: z.number().finite().positive().max(600).optional(),
  hasAudio: z.boolean().optional(),
}).strict().superRefine((value, context) => {
  if (
    value.minDurationSeconds !== undefined
    && value.maxDurationSeconds !== undefined
    && value.minDurationSeconds > value.maxDurationSeconds
  ) {
    context.addIssue({
      code: "custom",
      path: ["maxDurationSeconds"],
      message: "Maximum duration must cover the minimum duration",
    });
  }
  if (
    value.kind === "image"
    && (value.minDurationSeconds !== undefined
      || value.maxDurationSeconds !== undefined
      || value.hasAudio !== undefined)
  ) {
    context.addIssue({
      code: "custom",
      path: ["kind"],
      message: "Duration and audio constraints apply only to video",
    });
  }
});

export const resendSessionMediaArgsSchema = z.object({
  previousMediaAssetId: mediaId,
}).strict();

export const requestCharacterMediaResultSchema = z.discriminatedUnion("status", [
  z.object({
    accepted: z.literal(true),
    duplicate: z.boolean(),
    status: z.literal("accepted"),
    attachmentId: mediaId,
    kind: z.enum(["image", "video"]),
    generationJobId: mediaId.nullable(),
    mediaAssetId: z.null(),
    costDreamcoins: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    accepted: z.literal(true),
    duplicate: z.boolean(),
    status: z.literal("awaiting_confirmation"),
    confirmationKind: z.literal("paid_media_quote"),
    attachmentId: mediaId,
    kind: z.enum(["image", "video"]),
    generationJobId: z.null(),
    mediaAssetId: z.null(),
    costDreamcoins: z.number().int().positive(),
  }).strict(),
  z.object({
    accepted: z.literal(true),
    duplicate: z.boolean(),
    status: z.literal("completed"),
    attachmentId: mediaId,
    kind: z.enum(["image", "video"]),
    generationJobId: mediaId.nullable(),
    mediaAssetId: mediaId,
    costDreamcoins: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    accepted: z.literal(true),
    duplicate: z.literal(false),
    status: z.enum(["available", "no_match", "unavailable"]),
    kind: z.enum(["image", "video"]),
    costDreamcoins: z.literal(0),
    suggestedAction: z.enum(["custom_video_quote", "photo_instead"]).optional(),
  }).strict(),
]);

export const resendSessionMediaResultSchema = z.object({
  accepted: z.literal(true),
  duplicate: z.boolean(),
  status: z.literal("completed"),
  attachmentId: mediaId,
  kind: z.enum(["image", "video"]),
  mediaAssetId: mediaId,
  generationJobId: z.null(),
  costDreamcoins: z.literal(0),
  source: z.literal("previous_media"),
  description: z.string().max(4_000).nullable().optional(),
}).strict();

export type RequestCharacterMediaArgs = z.infer<typeof requestCharacterMediaArgsSchema>;
export type ResendSessionMediaArgs = z.infer<typeof resendSessionMediaArgsSchema>;
export type RequestCharacterMediaResult = z.infer<typeof requestCharacterMediaResultSchema>;
export type ResendSessionMediaResult = z.infer<typeof resendSessionMediaResultSchema>;

export const COMPANION_MEDIA_TOOL_DEFINITIONS: readonly ChatToolDefinition[] = [
  {
    name: REQUEST_CHARACTER_MEDIA_TOOL,
    description: "Request delivery or check availability. Include independentTextRequest.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["image", "video"] },
        direction: { type: "string", description: "Compact English visual phrases. Resolve references from the conversation. New images include scene, framing, lighting, pose, clothing and exclusions. Main adds the stable Character appearance." },
        subject: { type: "string", enum: ["companion", "scene"], description: "companion if the Character appears, else scene." },
        requestedNudity: { type: "string", enum: ["unspecified", "none", "partial", "full"], description: "Explicit only. Clothed=none, revealing/lingerie/swimwear=partial, nude=full." },
        mustHave: { type: "array", items: { type: "string" }, description: "Required visible details. Positive English labels." },
        mustExclude: { type: "array", items: { type: "string" }, description: "Explicit exclusions. 'without glasses' → ['glasses']." },
        mode: { type: "string", enum: ["auto", "force_new", "existing_only", "availability"] },
        statusLanguage: { type: "string", description: `Requested or user language for lookups (${MEDIA_STATUS_LANGUAGES.join("/")}).` },
        orientation: { type: "string", enum: ["portrait", "landscape", "square"], description: "Only explicit shape/aspect ratio. Selfie implies none." },
        minDurationSeconds: { type: "number", description: "Video minimum in seconds." },
        maxDurationSeconds: { type: "number", description: "Video maximum in seconds. Keep qualitative length in direction." },
        hasAudio: { type: "boolean", description: "Explicit video audio-track requirement. A track cannot prove a specific sound or speech." },
        independentTextRequest: { type: "boolean", description: "True for separate questions or writing. Otherwise false." },
        independentTextExcerpts: { type: "array", items: { type: "string" }, description: "Separate requests verbatim, in order." },
      },
      required: ["kind", "direction", "subject"],
      additionalProperties: false,
    },
  },
  {
    name: RESEND_SESSION_MEDIA_TOOL,
    description: "Resend a previous photo or video from this chat for free. Include independentTextRequest.",
    parameters: {
      type: "object",
      properties: {
        previousMediaAssetId: { type: "string", description: "Exact mediaAssetId from recentMedia in this session." },
        independentTextRequest: { type: "boolean", description: "False for resend alone. True for any separate question, story or writing task." },
        independentTextExcerpts: { type: "array", items: { type: "string" }, description: "Separate requests verbatim, in order." },
      },
      required: ["previousMediaAssetId"],
      additionalProperties: false,
    },
  },
  EDIT_LAST_IMAGE_TOOL_DEFINITION,
];

export const COMPANION_MEDIA_REQUEST_GUIDANCE = [
  "Character photo and video requests:",
  "- For a current request to receive one photo or video, call request_character_media once. Resolve confirmations against a specific offer. Keep every explicit visual and technical condition. Current details override older photos and Soul defaults.",
  "- Use auto for ordinary delivery, even detailed scenes. Use force_new if they explicitly ask for new creation. 'Send me your existing photo' and 'Send a clip if you have it' use existing_only. Use availability for a check without delivery. Include statusLanguage for both lookup modes.",
  "- Write one compact shot description. Preserve explicit framing, duration and audio. Omit unspecified filters. Never infer orientation from subject or composition.",
  "- Only user requirements go in mustHave (visible) or mustExclude (absent). Never put the same item in both. Keep creative details in direction alone.",
  "- Set independentTextRequest=false for media alone. For separate questions or writing, copy each request verbatim into independentTextExcerpts.",
  "- For awaiting_confirmation, the user must approve the shown price before any charge. accepted means preparation has started. completed means delivered. Continue only independently requested text. Never invent a delivery, a visual fact, or a payment.",
].join("\n");

export const COMPANION_MEDIA_RESEND_GUIDANCE = [
  "Previously delivered media:",
  "- For an explicit resend, call resend_session_media with the exact previously delivered asset ID as previousMediaAssetId. When the user adds conditions, verify them against the recorded facts first. Unknown facts cannot satisfy an explicit requirement. A completed receipt confirms free redelivery of the same asset.",
].join("\n");
