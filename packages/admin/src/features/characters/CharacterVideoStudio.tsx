"use client";

import Link from "next/link";
import { useWorkspaceRefresh } from "@/features/workspace-refresh";

import {
  characterVideoProductionRecipe,
  characterVideoProductionRecipes,
  creativeRunCreateRequestSchema,
  type CharacterWorkspaceDetail,
  type CreativeRun,
  type CreativeRunDetail,
} from "@idream/shared/admin";
import {
  ImageIcon,
  Loader2,
  RefreshCcw,
  Sparkles,
  Video,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { adminDateLocale, useAdminI18n } from "@/components/admin/i18n";
import { GenerationRunFailure } from "@/components/admin/generation/GenerationRunFailure";
import { formatDreamcoins, formatDuration } from "@/components/admin/ui/format";
import {
  StatusBadge,
  WorkspaceButton,
  fieldClass,
  textAreaClass,
} from "@/features/operations/WorkspaceUi";
import { adminV2Operation } from "@/lib/admin-v2-operation";
import {
  clearDurableMutationIntent,
  withDurableMutationIntentLock,
  readActiveDurableMutationIntent,
  type DurableMutationIntent,
} from "@/lib/durable-mutation-intent";
import { useAuthorityResource } from "@/lib/authority-resource";
import { isProjectionRequestCancellation } from "@/lib/committed-projection";
import { createOrRecoverCharacterRun } from "./creative-run-creation";
import { characterVideoSourceOptions } from "./character-video-sources";

// Existing callers import the source derivation from the Studio.
export { characterVideoSourceOptions };
import { cn } from "@/lib/utils";

type CharacterVideoPermissions = {
  readonly read: boolean;
  readonly create: boolean;
};

export type RunCommittedMutation = <T>(input: {
  readonly action: string;
  readonly commit: () => Promise<T>;
  readonly afterRefresh?: () => void;
}) => Promise<{ readonly result: T; readonly refreshed: boolean }>;

type CharacterVideoCreateRequest = ReturnType<
  typeof creativeRunCreateRequestSchema.parse
>;

function videoExecutionLabel(item: CreativeRunDetail["items"][number] | null) {
  if (!item) return "Waiting for generation details";
  if (item.asset) return "Video ready";
  return {
    dispatching: "Preparing video generation",
    provider_queued: "Waiting for video capacity",
    generating: "Video request in progress",
    finalizing: "Saving generated video",
    ready: "Video ready",
    failed: "Video generation failed",
    unknown: "Generation outcome needs confirmation",
  }[item.executionState];
}

export function characterVideoProgress(input: {
  readonly createdAt: string;
  readonly estimatedDurationMs: number | null;
  readonly item: Pick<CreativeRunDetail["items"][number], "asset" | "executionState"> | null;
  readonly nowMs: number;
}) {
  const createdAtMs = new Date(input.createdAt).getTime();
  const elapsedMs = Number.isFinite(createdAtMs)
    ? Math.max(0, input.nowMs - createdAtMs)
    : 0;
  const estimatedDurationMs =
    input.estimatedDurationMs && input.estimatedDurationMs > 0
      ? input.estimatedDurationMs
      : null;
  return {
    stage: videoExecutionLabel(input.item as CreativeRunDetail["items"][number] | null),
    elapsedMs,
    estimatedDurationMs,
    longerThanExpected:
      estimatedDurationMs !== null && elapsedMs > estimatedDurationMs * 1.25,
  };
}

function videoResultConfirmed(run: CreativeRunDetail) {
  return run.items.length > 0 && run.items.every((item) =>
    item.executionState === "ready" || item.executionState === "failed",
  );
}

function createRequestSignature(
  characterId: string,
  body: CharacterVideoCreateRequest,
) {
  return JSON.stringify({ characterId, body });
}

function savedCreateRequest(
  intent: Pick<DurableMutationIntent, "requestSnapshot">,
  characterId: string,
) {
  const parsed = creativeRunCreateRequestSchema.safeParse(
    intent.requestSnapshot,
  );
  if (
    !parsed.success ||
    parsed.data.purpose !== "character_video" ||
    parsed.data.targetType !== "character" ||
    parsed.data.targetId !== characterId ||
    // A default change cannot invalidate the exact receipt of an earlier Run.
    // New admission still uses the current default; recovery preserves its pin.
    !characterVideoProductionRecipes.some((recipe) => recipe.profileKey === parsed.data.profileId)
  ) {
    return null;
  }
  return parsed.data;
}

function createdRunProjectionMatches(
  detail: CreativeRunDetail,
  body: CharacterVideoCreateRequest,
) {
  return detail.purpose === "character_video" &&
    detail.target.type === "character" &&
    detail.target.id === body.targetId &&
    detail.title === body.title &&
    detail.reviewContext.profile.key === body.profileId &&
    detail.reviewContext.brief === body.brief &&
    detail.reviewContext.orientation === body.orientation &&
    detail.reviewContext.referenceAssetCount === body.referenceAssetIds.length &&
    detail.items.length === body.count;
}

// SPEC: 播放器出问题必须说出问题，不能一直转圈。
// INTENT: 生成成功（状态标"已成功"）只代表产出了文件，不代表这台机器放得出来。原先
// <video> 没有任何失败处理：解码失败、下载中断、浏览器不支持该编码，表现全都是永远转圈，
// 运营既判断不出是"还在加载"还是"坏了"，也拿不到可以拿去复核的地址。
// 两种失败都要盖到：error 事件（有明确 MediaError）与静默停滞（连元数据都没拿到）。
const VIDEO_STALL_TIMEOUT_MS = 15_000;

// INTENT: 稳定引用，避免"列表还没到"时每次渲染都换一个空数组。
const EMPTY_VIDEO_RUNS: readonly CreativeRun[] = [];
const VIDEO_LIBRARY_REFRESH_ERROR =
  "Video is ready, but the Character library could not refresh. Use Refresh to try again.";
const CHARACTER_LIBRARY_REFRESH_ERROR =
  "The Character library could not refresh. Use Refresh to try again.";
const VIDEO_RUNS_REFRESH_ERROR =
  "Character video runs could not be refreshed. Use Refresh to try again.";

const videoErrorReasons: Record<number, string> = {
  1: "Playback was aborted before the video loaded.",
  2: "The video download failed. Check network access to the asset URL.",
  3: "The video downloaded but could not be decoded. The file may be corrupt.",
  4: "This browser cannot play the video's format, or the asset URL is unreachable.",
};

export function videoPlaybackIssueMessage(issue: "stalled" | number) {
  if (issue === "stalled") return "The video did not start playing in this browser.";
  return videoErrorReasons[issue] ?? "The video could not be played.";
}

function VideoPlayback({ src }: { src: string }) {
  const { t } = useAdminI18n();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [issue, setIssue] = useState<"stalled" | number | null>(null);

  // 换视频靠调用方的 key 重挂载来重置状态，effect 只挂看门狗。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      // readyState 0 = HAVE_NOTHING：连元数据都没解出来，且没有触发 error。
      if (videoRef.current?.readyState === 0) setIssue("stalled");
    }, VIDEO_STALL_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <>
      <video
        className="h-[360px] w-full rounded-lg bg-black object-contain sm:aspect-[4/3] sm:h-auto sm:max-h-[620px]"
        controls
        onError={(event) => setIssue(event.currentTarget.error?.code ?? 0)}
        onLoadedMetadata={() => setIssue(null)}
        playsInline
        preload="metadata"
        ref={videoRef}
        src={src}
      />
      {issue !== null ? (
        <div
          className="mt-2 rounded-md bg-[var(--ad-yellow-bg)] px-3 py-2 text-xs text-[var(--ad-yellow-text)]"
          role="alert"
        >
          <p className="font-semibold">
            {t(videoPlaybackIssueMessage(issue))}
          </p>
          <p className="mt-1">
            {t("The generation run still succeeded — this is a playback problem.")}{" "}
            <a className="underline" href={src} rel="noreferrer" target="_blank">
              {t("Open the file directly")}
            </a>
          </p>
        </div>
      ) : null}
    </>
  );
}

export function CharacterVideoStudio({
  actorId,
  data,
  initialSourceAssetId,
  onCreateImage,
  onProjectReload,
  permissions,
  runCommittedMutation,
}: {
  readonly actorId: string;
  readonly data: CharacterWorkspaceDetail;
  readonly initialSourceAssetId?: string;
  readonly onCreateImage: () => void;
  readonly onProjectReload?: () => Promise<void>;
  readonly permissions: CharacterVideoPermissions;
  readonly runCommittedMutation: RunCommittedMutation;
}) {
  const { locale, t, value } = useAdminI18n();
  const createIntentScope =
    `character-video:create:${actorId}:${data.character.id}`;
  const [createIntent, setCreateIntent] = useState<DurableMutationIntent | null>(
    () => readActiveDurableMutationIntent({ scope: createIntentScope }),
  );
  const createIntentRef = useRef(createIntent);
  const lockedCreateRequest = createIntent ? savedCreateRequest(createIntent, data.character.id) : null;
  const recipe = characterVideoProductionRecipes.find(({ profileKey }) =>
    profileKey === lockedCreateRequest?.profileId) ?? characterVideoProductionRecipe;
  const [needsRunRefresh, setNeedsRunRefresh] = useState(false);
  const sources = useMemo(() => characterVideoSourceOptions(data), [data]);
  const [preferredSourceAssetId, setPreferredSourceAssetId] = useState(
    () => initialSourceAssetId ?? lockedCreateRequest?.referenceAssetIds[0] ?? sources[0]?.assetId ?? "",
  );
  // 恢复期间只能用原请求的源图。解锁后重新核对从图库带来的选择，不以旧图或首图代替。
  const lockedSourceAssetId = lockedCreateRequest?.referenceAssetIds[0];
  const selectedSource = sources.find((source) => source.assetId === (lockedSourceAssetId ?? preferredSourceAssetId));
  const sourceAssetId = lockedSourceAssetId ?? selectedSource?.assetId ?? "";
  const [previewSource, setPreviewSource] = useState(Boolean(initialSourceAssetId));
  const chooseSource = (assetId: string) => {
    setPreferredSourceAssetId(assetId);
    setPreviewSource(true);
  };
  const [brief, setBrief] = useState(() =>
    lockedCreateRequest?.brief ?? t(
      "Subtle natural breathing, a gentle smile, and direct eye contact. Keep the camera steady and preserve the exact face and background.",
    )
  );
  const [negativePrompt, setNegativePrompt] = useState(lockedCreateRequest?.negativePrompt ?? "");
  // SPEC: 选中哪个 Run 是这一屏唯一的"取数身份"；null 表示跟随列表最新一条。
  // INTENT: 原来 loadRuns 与 loadRun 互写 runs/selectedRun 两份 state——列表取完顺手把
  //         第一条的详情也取了，详情取完又把自己塞回列表。两条路径都能改对方的状态，
  //         "现在到底在看哪个 Run"没有单一出处。改成 id 驱动后，列表与详情各是一份
  //         只读投影，谁也写不了对方。
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"create" | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [progressNowMs, setProgressNowMs] = useState(0);
  const refreshedTerminalRunIds = useRef(new Set<string>());
  const verifiedMessage = useRef<string | null>(null);
  const rememberCreateIntent = useCallback((intent: DurableMutationIntent | null) => {
    createIntentRef.current = intent;
    setCreateIntent(intent);
    const saved = intent ? savedCreateRequest(intent, data.character.id) : null;
    if (saved) {
      setBrief(saved.brief);
      setNegativePrompt(saved.negativePrompt ?? "");
    }
  }, [data.character.id]);
  const runList = useAuthorityResource({
    key: data.character.id,
    enabled: permissions.read,
    load: useCallback(async () => {
      const query = new URLSearchParams({
        limit: "20",
        purpose: "character_video",
        targetType: "character",
        targetId: data.character.id,
        sort: "updated_desc",
      });
      const response = await adminV2Operation("GET /api/v2/admin/creative/runs", {
        query,
      });
      // INVARIANT: 这一屏只认 character_video，串了别的 purpose 宁可整块报错也不渲染。
      if (response.items.some((run) => run.purpose !== "character_video")) {
        throw new Error("The Character video query returned a non-video Run.");
      }
      return [...response.items];
    }, [data.character.id]),
  }, {
    pollWhile: ({ data: listed }) => listed?.some((run) => ["pending", "running"].includes(run.executionOutcome)) ? 5_000 : null,
  });
  const listedRuns = runList.data ?? EMPTY_VIDEO_RUNS;
  const unconfirmedVideo = data.mediaOperations.operations.find((operation) =>
    operation.modality === "video" && operation.requestId && operation.status === "unknown",
  );
  // SPEC: 没有显式选择时看最新一条。
  const activeRunId = selectedRunId ?? listedRuns.find((run) =>
    ["pending", "running"].includes(run.executionOutcome)
  )?.id ?? listedRuns[0]?.id ?? null;

  // INVARIANT: 详情必须是这个 Character 的视频 Run；不是就报错，不渲染别人的画面。
  const fetchRunDetail = useCallback(async (runId: string) => {
    const detail = await adminV2Operation("GET /api/v2/admin/creative/runs/:id", {
      path: { id: runId },
    });
    if (
      detail.id !== runId ||
      detail.purpose !== "character_video" ||
      detail.target.type !== "character" ||
      detail.target.id !== data.character.id
    ) {
      throw new Error("The selected video Run does not belong to this Character.");
    }
    const intent = createIntentRef.current;
    if (intent?.status === "committed_projection_pending" && intent.committedTargetId === runId) {
      const request = savedCreateRequest(intent, data.character.id);
      if (!request || !createdRunProjectionMatches(detail, request)) {
        throw new Error("The exact created video Run is not present in the latest projection yet.");
      }
    }
    return detail;
  }, [data.character.id]);

  const runDetail = useAuthorityResource(
    {
      key: activeRunId ?? "",
      enabled: permissions.read && activeRunId !== null,
      load: useCallback(
        () => fetchRunDetail(activeRunId ?? ""),
        [activeRunId, fetchRunDetail],
      ),
    },
    {
      // SPEC: 生成中的视频 Run 每 5s 刷新一次；连续失败按 2 倍退避，封顶 40s。
      // INTENT: 这里最早是无退避的 setInterval——后端一旦不稳，它会以固定 5s 持续加压，
      //         而且 setInterval 不等上一轮返回，慢响应时请求会叠在一起。
      pollWhile: ({ data: detail, consecutiveFailures }) =>
        detail && ["pending", "running"].includes(detail.executionOutcome)
          ? 5_000 * 2 ** Math.min(consecutiveFailures, 3)
          : null,
    },
  );
  const selectedRun = runDetail.data;
  // A failed Run can still have an unknown provider attempt. Keep each observed
  // Run locked across history changes until its own detail confirms the outcome.
  const [unconfirmedRunIds, setUnconfirmedRunIds] = useState<readonly string[]>([]);
  const detailUnknown = selectedRun?.items.some((item) => item.executionState === "unknown");
  if (selectedRun && detailUnknown && !unconfirmedRunIds.includes(selectedRun.id)) {
    setUnconfirmedRunIds([...unconfirmedRunIds, selectedRun.id]);
  } else if (selectedRun && unconfirmedRunIds.includes(selectedRun.id) && videoResultConfirmed(selectedRun)) {
    setUnconfirmedRunIds(unconfirmedRunIds.filter((id) => id !== selectedRun.id));
  }
  const awaitingConfirmation = Boolean(unconfirmedVideo || unconfirmedRunIds.length);
  const confirmationHref = unconfirmedVideo?.operationsHref ?? (unconfirmedRunIds.length
    ? `/admin/creative/runs/${encodeURIComponent(unconfirmedRunIds[0])}`
    : null);
  const recheckHistory = async () => {
    const hidden = unconfirmedRunIds.filter((id) => id !== activeRunId);
    if (!hidden.length) return;
    const results = await Promise.all(hidden.map(fetchRunDetail));
    const confirmed = results.filter(videoResultConfirmed).map((run) => run.id);
    if (confirmed.length) {
      setUnconfirmedRunIds((current) => current.filter((id) => !confirmed.includes(id)));
    }
  };
  useWorkspaceRefresh(
    () => recheckHistory().catch(() => setError(VIDEO_RUNS_REFRESH_ERROR)),
    permissions.read && unconfirmedRunIds.length > 0,
  );
  useWorkspaceRefresh(runList.refresh, permissions.read);
  useWorkspaceRefresh(runDetail.refresh, permissions.read && activeRunId !== null);
  const progressRunId =
    selectedRun && ["pending", "running"].includes(selectedRun.executionOutcome)
      ? selectedRun.id
      : null;

  useEffect(() => {
    if (!progressRunId) return;
    const updateProgressClock = () => setProgressNowMs(Date.now());
    updateProgressClock();
    const timer = window.setInterval(updateProgressClock, 1_000);
    return () => window.clearInterval(timer);
  }, [progressRunId]);

  // SPEC: 刚创建、还没进过列表的 Run 也要出现在历史里。
  // INTENT: 这是从两份只读投影推出来的，不再是 loadRun 往 runs 里回写的副作用。
  const runs: readonly CreativeRun[] =
    selectedRun && !listedRuns.some((run) => run.id === selectedRun.id)
      ? [selectedRun, ...listedRuns]
      : listedRuns;
  const videoRequestInProgress = runs.some((run) => ["pending", "running"].includes(
    selectedRun?.id === run.id ? selectedRun.executionOutcome : run.executionOutcome,
  ));
  // SPEC: loading 只表示"这一屏还没有可看的内容"，前台刷新不清空已有画面。
  const loading =
    (runList.loading && runList.data === null) ||
    (activeRunId !== null && runDetail.loading && selectedRun === null);

  useEffect(() => {
    if (!selectedRun) return;
    const delivered = selectedRun.executionOutcome === "succeeded" && selectedRun.items.some((item) => item.asset);
    if (!detailUnknown && !delivered) return;
    // Re-read the operation link on an unknown attempt, then refresh the library
    // separately if the provider delivers a late result for the same Run.
    const key = `${selectedRun.id}:${detailUnknown ? "unknown" : "delivered"}`;
    if (refreshedTerminalRunIds.current.has(key)) return;
    refreshedTerminalRunIds.current.add(key);
    void onProjectReload?.().catch(() => {
      refreshedTerminalRunIds.current.delete(key);
      setError(delivered ? VIDEO_LIBRARY_REFRESH_ERROR : CHARACTER_LIBRARY_REFRESH_ERROR);
    });
  }, [onProjectReload, selectedRun, detailUnknown]);

  // The displayed authority must acknowledge the committed Run before its recovery
  // receipt is released; a separate successful GET cannot unlock an empty screen.
  useEffect(() => {
    if (!selectedRun || createIntent?.status !== "committed_projection_pending" ||
      createIntent.committedTargetId !== selectedRun.id) return;
    const request = savedCreateRequest(createIntent, data.character.id);
    if (!request || !createdRunProjectionMatches(selectedRun, request)) return;
    const timer = window.setTimeout(() => {
      void withDurableMutationIntentLock(createIntent.scope, () => {
        if (createIntentRef.current !== createIntent) return;
        clearDurableMutationIntent(createIntent);
        rememberCreateIntent(null);
        setError(null);
        if (verifiedMessage.current) setMessage(verifiedMessage.current);
        verifiedMessage.current = null;
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [createIntent, data.character.id, rememberCreateIntent, selectedRun]);

  const verifyCreatedRun = async (runId: string, successMessage: string) => {
    verifiedMessage.current = successMessage;
    setSelectedRunId(runId);
    // A new key loads through the resource effect. Retrying the same key needs
    // an explicit readback, using the same validation and display commit path.
    if (activeRunId === runId) await runDetail.readback();
  };

  const refreshCurrentRun = async () => {
    const current = await runList.readback();
    const target = current.find((run) => ["pending", "running"].includes(run.executionOutcome)) ?? current[0];
    setSelectedRunId(target?.id ?? null);
    if (target) await fetchRunDetail(target.id);
    setNeedsRunRefresh(false);
  };

  // 结果未知时只允许核验现有请求。切到已完成的旧视频不能解锁新请求。
  const createDisabled = loading || busy !== null || needsRunRefresh || !permissions.create ||
    (!createIntent && Boolean(runList.error || awaitingConfirmation || videoRequestInProgress || !sourceAssetId || !brief.trim()));

  const createVideo = async () => {
    if (createDisabled) return;
    setError(null);
    setMessage(null);
    let intent = createIntent;
    // Validate editable input before claiming a request or locking the form.
    const parsed = intent
      ? null
      : creativeRunCreateRequestSchema.safeParse({
          title: `${data.character.name} motion portrait`,
          purpose: "character_video",
          targetType: "character",
          targetId: data.character.id,
          profileId: characterVideoProductionRecipe.profileKey,
          referenceAssetIds: [sourceAssetId],
          orientation: characterVideoProductionRecipe.orientation,
          count: characterVideoProductionRecipe.outputCount,
          brief,
          ...(negativePrompt.trim()
            ? { negativePrompt: negativePrompt.trim() }
            : {}),
          consistencyMode: "balanced",
          priority: "normal",
          reason: "Create one Character video for the role library",
        });
    if (parsed && !parsed.success) {
      setError(parsed.error.issues.some((issue) =>
        issue.path[0] === "brief" || issue.path[0] === "negativePrompt",
      )
        ? t("Keep the motion brief and negative prompt within 2,000 characters each.")
        : parsed.error.message);
      return;
    }
    if (!createIntent) setPreviewSource(false);
    setBusy("create");
    try {
      const result = await createOrRecoverCharacterRun({
        scope: createIntentScope,
        characterId: data.character.id,
        expectedPurpose: "character_video",
        intent,
        request: parsed?.success ? parsed.data : null,
        parseRequest: (requestSnapshot) => savedCreateRequest({ requestSnapshot }, data.character.id),
        signature: (body) => createRequestSignature(data.character.id, body),
        onIntentChange: (next) => {
          intent = next;
          rememberCreateIntent(next);
        },
        commit: async (submit) => (await runCommittedMutation({
          action: "Create Character video",
          commit: submit,
        })).result,
      });
      if (result.state === "superseded") {
        setNeedsRunRefresh(true);
        await refreshCurrentRun();
        return;
      }
      if (result.state === "cancelled") {
        setMessage("The old video request had no committed effect. A new request is now safe.");
        return;
      }
      if (result.state === "blocked") {
        setError("Another tab already started a different video request. Resume its exact saved request first.");
        return;
      }
      if (result.state === "pending") {
        throw new Error(t("The saved video request is {state}. Keep its exact request locked until a committed receipt is available.", { state: value(result.receipt.state) }));
      }
      await verifyCreatedRun(result.runId,
        result.source === "reconciliation"
          ? "The committed video request was recovered and verified in its exact Run."
          : result.source === "projection"
            ? "The committed video Run is now visible. No duplicate request was submitted."
            : result.replayed
              ? "The existing video Run was recovered. This page will keep its progress current."
              : "Video generation started. This page will keep the progress current.",
      );
    } catch (cause) {
      if (intent?.status === "committed_projection_pending") {
        setError(
          cause instanceof Error
            ? t("The video Run was committed, but exact projection verification is pending: {detail}", { detail: t(cause.message) })
            : "The video Run was committed, but exact projection verification is pending.",
        );
      } else if (intent?.status === "outcome_unknown") {
        setError("Video creation outcome is unknown. Resume video creation to replay the exact request with the same key.");
      } else {
        setError(cause instanceof Error ? cause.message : "Video generation could not start");
      }
    } finally {
      setBusy(null);
    }
  };

  const refresh = async () => {
    setBusy("refresh");
    setError(null);
    try {
      try {
        // The list also owns whether another video is still active, even while
        // the operator is viewing a historical result.
        if (needsRunRefresh) await refreshCurrentRun();
        else await Promise.all([
          runList.readback(), recheckHistory(), ...(activeRunId ? [runDetail.readback()] : []),
        ]);
      } catch (cause) {
        // A poll that supersedes this read already delivers the newer projection.
        if (!isProjectionRequestCancellation(cause)) {
          setError(VIDEO_RUNS_REFRESH_ERROR);
          return;
        }
      }
      await onProjectReload?.();
    } catch (cause) {
      if (isProjectionRequestCancellation(cause)) return;
      setError(selectedRun?.items.some((item) => item.asset)
        ? VIDEO_LIBRARY_REFRESH_ERROR
        : CHARACTER_LIBRARY_REFRESH_ERROR);
    } finally {
      setBusy(null);
    }
  };

  const selectedItem = selectedRun?.items[0] ?? null;
  const selectedUnconfirmed = selectedItem?.executionState === "unknown" || Boolean(
    unconfirmedVideo && unconfirmedVideo.requestId === selectedItem?.lineage.requestId,
  );
  const settingsLocked = busy !== null || createIntent !== null;
  const canPreviewSource = permissions.create && Boolean(selectedSource && selectedItem?.asset && !createIntent);
  const showingSource = permissions.create && !loading && (!selectedItem || (canPreviewSource && previewSource));
  const estimate =
    data.visual.videoGenerationEstimate?.profileKey === recipe.profileKey
      ? data.visual.videoGenerationEstimate
      : null;
  const progress = selectedRun && progressNowMs > 0
    ? characterVideoProgress({
        createdAt: selectedRun.createdAt,
        estimatedDurationMs: selectedRun.reviewContext.profile.key === estimate?.profileKey
          ? estimate.averageDurationMs : null,
        item: selectedItem,
        nowMs: progressNowMs,
      })
    : null;
  const createActionLabel = createIntent
    ? createIntent.status === "committed_projection_pending"
      ? "Verify created video"
      : createIntent.status === "reconciliation_required"
        ? "Reconcile saved video request"
        : "Resume video creation"
    : awaitingConfirmation
      ? "Generation result awaiting confirmation"
      : videoRequestInProgress ? "Video request in progress" : "Create video";
  // SPEC: 写入失败优先，然后是详情取数失败（含轮询失败），最后才是列表失败。
  // INTENT: 三种失败原来共用一个 error，谁最后写谁显示。拆开之后要显式定一个次序：
  //         越靠近运营刚才那个动作的越先说。轮询失败当年就是红色报错，保持不变。
  const detailError = runDetail.error ?? runDetail.refreshError;
  const shownError = error ??
    (detailError && createIntent?.status === "committed_projection_pending"
      ? t("The video Run was committed, but exact projection verification is pending: {detail}", { detail: t(detailError) })
      : detailError) ?? runList.error;

  if (!permissions.read) {
    return (
      <section className="rounded-xl border border-[var(--ad-border)] bg-[var(--ad-surface)] p-5">
        <h3 className="font-semibold">{t("Character video")}</h3>
        <p className="mt-2 text-sm text-[var(--ad-text-muted)]">
          {t("Creative Run read access is required.")}
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="character-video-title" className="space-y-5">
      {shownError ? <p className="rounded-lg bg-[var(--ad-red-bg)] p-3 text-sm text-[var(--ad-red-text)]" role="alert">{t(shownError)}</p> : null}
      {awaitingConfirmation && !createIntent ? (
        <p className="rounded-lg bg-[var(--ad-yellow-bg)] p-3 text-sm text-[var(--ad-yellow-text)]" role="status">
          {t(permissions.create ? "Confirm the previous video result before starting another video." : "Generation result awaiting confirmation")}
          {confirmationHref ? (
            <Link className="ml-2 font-semibold underline" href={confirmationHref}>{t("Open generation task")}</Link>
          ) : null}
        </p>
      ) : null}
      {message && !awaitingConfirmation ? <p className="rounded-lg bg-[var(--ad-green-bg)] p-3 text-sm text-[var(--ad-green-text)]" role="status">{t(message)}</p> : null}
      <div className={cn("grid items-start gap-4", permissions.create && "lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px]")}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
            <div>
              <h3 className="font-semibold" id="character-video-title">{t(showingSource ? "Source image" : "Video")}</h3>
              {selectedRun && !showingSource ? <p className="mt-1 break-words text-sm text-[var(--ad-text-muted)]">{selectedRun.title}</p> : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedRun && !showingSource && !selectedUnconfirmed ? <StatusBadge value={selectedRun.executionOutcome} /> : null}
              {canPreviewSource ? (
                <WorkspaceButton onClick={() => setPreviewSource(!showingSource)}>
                  {t(showingSource ? "View previous video" : "Preview source image")}
                </WorkspaceButton>
              ) : null}
              <WorkspaceButton aria-label={t("Refresh")} disabled={loading || busy !== null} onClick={() => void refresh()}>
                <RefreshCcw className={cn("h-4 w-4", busy === "refresh" && "animate-spin")} />
                {t("Refresh")}
              </WorkspaceButton>
            </div>
          </div>

          {loading ? (
            <div className="grid min-h-52 place-items-center rounded-lg border border-[var(--ad-border)] text-[var(--ad-text-muted)]"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : selectedRun && selectedItem && !showingSource ? (
            <>
              {selectedItem.asset ? (
                <VideoPlayback key={selectedItem.asset.url} src={selectedItem.asset.url} />
              ) : (
                <div className="grid min-h-52 place-items-center rounded-lg border border-[var(--ad-border)] bg-black/[0.02] text-center text-[var(--ad-text-muted)]">
                  <div className="max-w-md px-5">
                    {selectedItem.executionState === "failed" || selectedUnconfirmed ? <Video className="mx-auto h-7 w-7" /> : <Loader2 className="mx-auto h-7 w-7 animate-spin" />}
                    <p className="mt-3 text-sm font-semibold">{t(selectedUnconfirmed ? "Generation result awaiting confirmation" : videoExecutionLabel(selectedItem))}</p>
                    {selectedItem.executionState !== "failed" && !selectedUnconfirmed && progressRunId && progress ? (
                      <div
                        aria-label={t("Video generation progress")}
                        className="mt-4 rounded-md bg-[var(--ad-surface)] px-3 py-2 text-left text-xs leading-5"
                        role="status"
                      >
                        <p>
                          <strong>{t("Current stage")}</strong>: {t(progress.stage)}
                        </p>
                        <p>
                          {t("Elapsed {duration}", {
                            duration: formatDuration(progress.elapsedMs),
                          })}
                          {progress.estimatedDurationMs !== null
                            ? ` · ${t("Recent average {duration}", {
                                duration: formatDuration(progress.estimatedDurationMs),
                              })}`
                            : ""}
                        </p>
                        <p>{t("Resource waits can extend the total time. This page updates automatically when the video is ready.")}</p>
                        {progress.longerThanExpected ? (
                          <p className="mt-1 text-[var(--ad-yellow-text)]">
                            {t(
                              "This run is taking longer than the recent average. Progress is still checked automatically every 5 seconds.",
                            )}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                    {/* SPEC: 失败与图片候选同一种说法：翻译后的原因在首屏，errorCode / 服务端原文折进技术详情。
                        INTENT: 重试是 CreativeRunWorkspace 那台带落盘幂等键的持久命令机，不在这里复制第二份；
                        所以这里明说为什么要跳过去，以及「换个输入」可以直接在右侧重新生成。 */}
                    {selectedItem.executionState === "failed" && !selectedUnconfirmed ? (
                      <GenerationRunFailure
                        detail={selectedItem.failure?.operatorGuidance}
                        errorCode={selectedItem.failure?.errorCode}
                        linkLabel={permissions.create ? "Open run to retry" : "Open run details"}
                        retryHint={permissions.create ? "Retry happens on the Run page, which keeps the retry command's idempotency record so a refresh or second click cannot start another paid generation. To change the source or brief, create a new video here instead." : undefined}
                        runHref={`/admin/creative/runs/${encodeURIComponent(selectedRun.id)}`}
                      />
                    ) : null}
                  </div>
                </div>
              )}
            </>
          ) : !permissions.create ? (
            !shownError && !runs.length ? <p className="text-sm text-[var(--ad-text-muted)]">{t("No video tasks yet")}</p> : null
          ) : selectedSource ? (
            // eslint-disable-next-line @next/next/no-img-element -- authorized source image from the Character workspace
            <img alt={t("Selected video source")} className="max-h-[min(460px,48vh)] w-full rounded-lg bg-black/[0.04] object-contain" src={selectedSource.url} />
          ) : (
            <p className="text-sm text-[var(--ad-text-muted)]">{t("Choose a source to preview it here.")}</p>
          )}
          {selectedRun ? (
            <details className="mt-3 text-xs">
              <summary className="cursor-pointer py-2 font-semibold text-[var(--ad-text-muted)]">{t("Video details")}</summary>
              <dl className="mt-1 grid gap-2 break-words leading-5 text-[var(--ad-text-muted)]">
                <div><dt>{t("Model")}</dt><dd>{selectedRun.reviewContext.profile.label}</dd></div>
                {selectedRun.reviewContext.brief ? (
                  <div>
                    <dt>{t("Motion brief")}</dt>
                    <dd className="text-[var(--ad-ink)]">{selectedRun.reviewContext.brief}</dd>
                    {permissions.create ? (
                      <dd>
                        <WorkspaceButton
                          className="mt-1 min-h-9 text-xs"
                          disabled={settingsLocked || brief === selectedRun.reviewContext.brief}
                          onClick={() => setBrief(selectedRun.reviewContext.brief ?? "")}
                        >
                          {t("Reuse motion brief")}
                        </WorkspaceButton>
                      </dd>
                    ) : null}
                  </div>
                ) : null}
                {selectedRun.reviewContext.negativePrompt ? <div><dt>{t("Applied exclusions")}</dt><dd>{selectedRun.reviewContext.negativePrompt}</dd></div> : null}
                {selectedItem ? (
                  <>
                    <div><dt>{t("Workflow")}</dt><dd className="break-all">{selectedItem.lineage.workflowKey ?? t("Pending")}</dd></div>
                    <div><dt>{t("Provider request")}</dt><dd className="break-all">{selectedItem.lineage.providerRequestId ?? t("Pending")}</dd></div>
                  </>
                ) : null}
              </dl>
            </details>
          ) : null}
          {runs.length ? (
            <details className="mt-3 border-t border-[var(--ad-border)] pt-3" open={!permissions.create}>
              <summary className="cursor-pointer text-xs font-semibold text-[var(--ad-text-muted)]">{t("Video Run history")} ({runs.length})</summary>
              <div className="mt-3 grid gap-2" aria-label={t("Video Run history")}>
                {runs.map((run, index) => (
                  <button
                    className={cn("rounded-md px-3 py-2 text-left text-xs", selectedRun?.id === run.id ? "bg-[var(--ad-surface-subtle)] font-semibold" : "hover:bg-[var(--ad-surface-subtle)]")}
                    key={run.id}
                    aria-pressed={selectedRun?.id === run.id}
                    disabled={permissions.create && settingsLocked}
                    onClick={() => {
                      setPreviewSource(false);
                      setSelectedRunId(run.id);
                    }}
                    type="button"
                  >
                    <span className="flex flex-wrap items-center justify-between gap-1">
                      <span>{t("Video")} {index + 1}</span>
                      <StatusBadge value={run.executionOutcome} />
                    </span>
                    <span className="mt-1 block truncate text-[var(--ad-text-muted)]">{new Date(run.updatedAt).toLocaleString(adminDateLocale(locale))}</span>
                  </button>
                ))}
              </div>
            </details>
          ) : null}
        </div>
        {permissions.create ? <aside className="min-w-0 rounded-lg border border-[var(--ad-border)] bg-[var(--ad-surface)] p-4 xl:sticky xl:top-24" aria-label={t("New Character video")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{t("New video")}</h3>
            <span className="text-xs tabular-nums text-[var(--ad-text-muted)]">
              {t("{seconds} seconds · {fps} fps", { seconds: recipe.durationSeconds, fps: recipe.fps })}
            </span>
          </div>
          <div className="mt-3">
            {!createIntent && sources.length === 0 ? (
              <div className="text-sm">
                <strong>{t("Create a Character image first")}</strong>
                <WorkspaceButton className="mt-3" onClick={onCreateImage} tone="primary"><ImageIcon className="h-4 w-4" />{t("Create a Character image")}</WorkspaceButton>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-[var(--ad-text-muted)]">
                  {t("Source image")}
                  <select
                    className={cn(fieldClass, "mt-1")}
                    disabled={settingsLocked}
                    onChange={(event) => chooseSource(event.target.value)}
                    value={sourceAssetId}
                  >
                    {!selectedSource ? <option value={sourceAssetId} disabled>{sourceAssetId || t("Choose a source image")}</option> : null}
                    {sources.map((source) => <option key={source.assetId} value={source.assetId}>{t(source.label, source.labelValues)}</option>)}
                  </select>
                </label>
                {!selectedSource && !createIntent ? (
                  <p className="mt-1 text-xs text-[var(--ad-yellow-text)]" role="alert">
                    {t(preferredSourceAssetId ? "This source image is no longer available. Choose another before generating." : "Choose a source image")}
                  </p>
                ) : null}
                <div className="mt-2 flex gap-1.5 overflow-x-auto p-0.5" role="group" aria-label={t("Choose a source image")}>
                  {sources.map((source) => (
                    <button
                      aria-label={t(source.label, source.labelValues)}
                      aria-pressed={source.assetId === sourceAssetId}
                      className="shrink-0 rounded-md border-2 border-transparent p-0.5 hover:border-[var(--ad-text-muted)] aria-pressed:border-[var(--ad-ink)]"
                      disabled={settingsLocked}
                      key={source.assetId}
                      onClick={() => chooseSource(source.assetId)}
                      type="button"
                      value={source.assetId}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- authorized media render URL */}
                      <img alt="" className="h-14 w-14 rounded object-cover" loading="lazy" src={source.thumbnailUrl ?? source.url} />
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div hidden={!createIntent && sources.length === 0}>
              <label className="mt-3 block text-xs font-semibold text-[var(--ad-text-muted)]">
                {t("Motion brief")}
                <textarea className={`${textAreaClass} mt-1 min-h-24`} disabled={settingsLocked} onChange={(event) => setBrief(event.target.value)} value={brief} />
              </label>
              {!brief.trim() && !createIntent ? (
                <p className="mt-1 text-xs text-[var(--ad-text-muted)]">{t("Enter a motion brief to create the video.")}</p>
              ) : null}
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer py-2 font-semibold text-[var(--ad-text-muted)]">
                  {t("Negative prompt")}{negativePrompt.trim() ? ` · ${negativePrompt.length}` : ""}
                </summary>
                <label className="block font-semibold text-[var(--ad-text-muted)]">
                  <span className="sr-only">{t("Negative prompt")}</span>
                  <textarea
                    aria-label={t("Negative prompt")}
                    className={`${textAreaClass} mt-1 min-h-20`}
                    disabled={settingsLocked}
                    onChange={(event) => setNegativePrompt(event.target.value)}
                    placeholder={t("Extra motion, camera, anatomy, or text artifacts to exclude")}
                    value={negativePrompt}
                  />
                </label>
              </details>
              {createIntent ? (
                <p className="mt-3 text-xs leading-5 text-[var(--ad-text-muted)]" role="status">
                  {t(
                    lockedCreateRequest
                      ? "The saved request keeps its original source image, motion brief, and exclusions until recovery completes."
                      : "The saved request must be reconciled before these controls can be edited.",
                  )}
                </p>
              ) : null}
              <div
                aria-label={t("Generation estimate")}
                className="mt-4 rounded-md bg-[var(--ad-surface-subtle)] px-3 py-2 text-xs leading-5 text-[var(--ad-text-muted)]"
              >
                <p>
                  {estimate?.estimatedCostDreamcoins !== null &&
                  estimate?.estimatedCostDreamcoins !== undefined
                    ? t("Estimated cost: {cost}", {
                        cost: formatDreamcoins(estimate.estimatedCostDreamcoins, locale),
                      })
                    : t("Estimated cost unavailable")}
                </p>
                <p>
                  {estimate &&
                  estimate.completedSampleCount > 0 &&
                  estimate.averageDurationMs !== null &&
                  estimate.averageDurationMs !== undefined
                    ? t("Estimated duration: {duration} · {days}-day average · {count} completed run", {
                        duration: formatDuration(estimate.averageDurationMs),
                        days: estimate.windowDays,
                        count: estimate.completedSampleCount,
                      })
                    : t("Estimated duration unavailable until this profile has completed health samples")}
                </p>
              </div>
            </div>
            <WorkspaceButton className="mt-4 w-full justify-center" disabled={createDisabled} onClick={() => void createVideo()} tone="primary">
              {busy === "create" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}{t(createActionLabel)}
            </WorkspaceButton>
          </div>
          <details className="mt-4 border-t border-[var(--ad-border)] pt-3 text-xs">
            <summary className="cursor-pointer font-semibold text-[var(--ad-text-muted)]">{t("Model")}</summary>
            <dl className="mt-3 grid gap-2 text-[var(--ad-text-muted)]">
              <div className="flex justify-between gap-3"><dt>{t("Model")}</dt><dd className="font-semibold text-[var(--ad-ink)]">{t(recipe.modelLabel)}</dd></div>
              <div className="flex justify-between gap-3"><dt>{t("Frame")}</dt><dd>{t("{width}×{height} · {orientation}", { width: recipe.width, height: recipe.height, orientation: recipe.orientation })}</dd></div>
            </dl>
          </details>
        </aside> : null}
      </div>
    </section>
  );
}
