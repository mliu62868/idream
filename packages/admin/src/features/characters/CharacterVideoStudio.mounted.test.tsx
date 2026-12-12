// @vitest-environment happy-dom

import { act } from "react";
import { adminMutationRecoveryRequestSchema, characterVideoProductionRecipe } from "@idream/shared/admin";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_WORKSPACE_REFRESH_EVENT } from "@/features/workspace-refresh";
import { AdminI18nProvider } from "@/components/admin/i18n";

const { adminV2Request, runCommittedMutationSpy } = vi.hoisted(() => ({
  adminV2Request: vi.fn(),
  runCommittedMutationSpy: vi.fn(),
}));

async function runCommittedMutation<T>(input: {
  commit: () => Promise<T>;
  afterRefresh?: () => void;
}) {
  runCommittedMutationSpy(input);
  const result = await input.commit();
  input.afterRefresh?.();
  return { result, refreshed: true };
}

vi.mock("@/lib/admin-v2-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin-v2-api")>();
  return { ...actual, adminV2Request };
});
import { characterWorkspaceDetail } from "./character-workspace-fixture";
import { CharacterVideoLibrary } from "./CharacterVideoLibrary";
import {
  CharacterVideoStudio,
  characterVideoProgress,
  characterVideoSourceOptions,
  videoPlaybackIssueMessage,
} from "./CharacterVideoStudio";
import { beginDurableMutationIntent, readActiveDurableMutationIntent, updateDurableMutationIntent } from "@/lib/durable-mutation-intent";
import { AdminV2RequestError } from "@/lib/admin-v2-api";

async function waitUntil(predicate: () => boolean) {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for Character Video Studio");
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key) {
      return values.get(key) ?? null;
    },
    key(index) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(key) {
      values.delete(key);
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
}

const data = characterWorkspaceDetail({
  character: {
    id: "character-video-1",
    name: "Mira",
  },
  project: {
    draftAssetPack: {
      character_cover: "source-cover",
      character_hero: "source-hero",
    },
  },
  visual: {
    videoGenerationEstimate: {
      profileKey: characterVideoProductionRecipe.profileKey,
      estimatedCostDreamcoins: 100,
      averageDurationMs: 893_807,
      completedSampleCount: 1,
      windowDays: 7,
    },
    videoSources: [
      {
        mediaAssetId: "source-recent",
        available: true,
        url: "/recent.webp",
        thumbnailUrl: "/recent-thumb.webp",
      },
    ],
    anchors: [
      {
        mediaAssetId: "source-hero",
        role: "identity_anchor",
        available: true,
        url: "/hero.webp",
        qualityScore: null,
        identityScore: null,
        thumbnailUrl: "/hero-thumb.webp",
      },
      {
        mediaAssetId: "source-cover",
        role: "identity_anchor",
        available: true,
        url: "/cover.webp",
        qualityScore: null,
        identityScore: null,
        thumbnailUrl: null,
      },
    ],
    references: [
      {
        mediaAssetId: "source-cover",
        role: "identity_reference",
        available: true,
        url: "/cover.webp",
        qualityScore: null,
        identityScore: null,
        thumbnailUrl: null,
      },
    ],
  },
});

const pendingRun = {
  id: "video-run-1",
  purpose: "character_video",
  target: { type: "character", id: "character-video-1" },
  ownerId: "actor-1",
  dueAt: null,
  priority: "normal",
  lifecycleState: "active",
  workflowStage: "generation",
  executionOutcome: "running",
  reviewState: "not_ready",
  deploymentState: "unplaced",
  verificationState: "pending",
  settlementView: "not_required",
  retryEligibility: { eligibleItemIds: [], eligibleCount: 0 },
  legacyState: "queued",
  counts: {
    generated: 0,
    failed: 0,
    reviewed: 0,
    approved: 0,
    placed: 0,
    total: 1,
  },
  version: 1,
  createdAt: "2026-07-30T12:00:00.000Z",
  updatedAt: "2026-07-30T12:00:00.000Z",
  title: "Mira motion portrait",
  reviewContext: {
    brief: "A subtle smile.",
    orientation: characterVideoProductionRecipe.orientation,
    profile: {
      key: characterVideoProductionRecipe.profileKey,
      version: characterVideoProductionRecipe.recipeVersion,
      label: characterVideoProductionRecipe.modelLabel,
    },
    recipe: {
      key: "template_video_character_default",
      version: 1,
      label: "Video character beta",
    },
    referenceAssetCount: 1,
    experiment: null,
  },
  items: [{
    id: "video-item-1",
    ordinal: 0,
    status: "queued",
    executionState: "generating" as const,
    identityReviewMode: "preserves_identity",
    version: 1,
    retryability: "unknown",
    direction: null,
    lineage: {
      briefId: "video-run-1",
      directionId: null,
      directionHash: null,
      generationProfileKey: characterVideoProductionRecipe.profileKey,
      generationProfileVersion: String(characterVideoProductionRecipe.recipeVersion),
      workflowKey: characterVideoProductionRecipe.workflowKey,
      workflowVersion: String(characterVideoProductionRecipe.workflowVersion),
      requestId: "video-job-1",
      attemptId: "video-attempt-1",
      providerRequestId: null,
      seed: "video-seed",
      assetId: null,
      reviewDecisionId: null,
      placementVersionId: null,
    },
    asset: null,
    review: null,
    placement: null,
  }],
};

const readyRun = {
  ...pendingRun,
  lifecycleState: "closed",
  workflowStage: "review",
  executionOutcome: "succeeded",
  reviewState: "pending",
  counts: {
    generated: 1,
    failed: 0,
    reviewed: 0,
    approved: 0,
    placed: 0,
    total: 1,
  },
  version: 2,
  items: [{
    ...pendingRun.items[0],
    status: "generated",
    executionState: "ready" as const,
    version: 2,
    lineage: {
      ...pendingRun.items[0].lineage,
      assetId: "video-asset-1",
    },
    asset: {
      id: "video-asset-1",
      url: "/video-1.mp4",
      thumbnailUrl: null,
      width: characterVideoProductionRecipe.width,
      height: characterVideoProductionRecipe.height,
    },
  }],
};

describe("Character Video Studio", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    adminV2Request.mockReset();
    runCommittedMutationSpy.mockClear();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: createMemoryStorage(),
    });
    let createdBody: Record<string, unknown> | undefined;
    adminV2Request.mockImplementation(async (path: string, options?: {
      method?: string;
      body?: Record<string, unknown>;
    }) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        createdBody = options.body;
        return { batch: { id: "video-run-1" }, replayed: false };
      }
      if (path === "/api/v2/admin/creative/runs/video-run-1") {
        return createdBody ? { ...pendingRun, title: createdBody.title,
          reviewContext: { ...pendingRun.reviewContext, brief: createdBody.brief, orientation: createdBody.orientation } } : pendingRun;
      }
      return {
        items: [],
        pageInfo: { endCursor: null, hasNextPage: false },
      };
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("uses the verified Run as display authority without a second GET that can lose the active lock", async () => {
    let body: Record<string, unknown> = {};
    let detailReads = 0;
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        body = options.body;
        return { batch: { id: "video-run-1" }, replayed: false };
      }
      if (path.endsWith("/video-run-1")) {
        detailReads += 1;
        if (detailReads > 1) throw new Error("display projection unavailable");
        return { ...pendingRun, title: body.title,
          reviewContext: { ...pendingRun.reviewContext, brief: body.brief, orientation: body.orientation } };
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });
    await act(async () => root.render(<CharacterVideoStudio actorId="actor-1" data={data} onCreateImage={vi.fn()}
      permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />));
    const button = (label: string) => [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
    await waitUntil(() => button("Create video")?.disabled === false);
    await act(async () => button("Create video")?.click());
    await waitUntil(() => readActiveDurableMutationIntent({ scope: "character-video:create:actor-1:character-video-1" }) === null);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(detailReads).toBe(1);
    expect(button("Video request in progress")?.disabled).toBe(true);
    expect(button("Create video")).toBeUndefined();
    expect(adminV2Request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  });

  it.each(["id", "brief"])("keeps the receipt locked until the displayed Run matches the committed %s", async (mismatch) => {
    let body: Record<string, unknown> = {};
    let wrongProjection = true;
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        body = options.body;
        return { batch: { id: "video-run-1" }, replayed: false };
      }
      if (path.endsWith("/video-run-1")) return { ...pendingRun,
        id: wrongProjection && mismatch === "id" ? "another-run" : pendingRun.id,
        title: body.title, reviewContext: { ...pendingRun.reviewContext,
          brief: wrongProjection && mismatch === "brief" ? "Another request" : body.brief,
          orientation: body.orientation } };
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });
    await act(async () => root.render(<CharacterVideoStudio actorId="actor-1" data={data} onCreateImage={vi.fn()}
      permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />));
    const button = (label: string) => [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
    await waitUntil(() => button("Create video")?.disabled === false);
    await act(async () => button("Create video")?.click());
    await waitUntil(() => container.querySelector('[role="alert"]') !== null);
    expect(readActiveDurableMutationIntent({ scope: "character-video:create:actor-1:character-video-1" })?.status).toBe("committed_projection_pending");
    expect(button("Create video")).toBeUndefined();
    expect(container.textContent).not.toContain("Video generation started.");
    wrongProjection = false;
    await act(async () => button("Verify created video")?.click());
    await waitUntil(() => button("Video request in progress")?.disabled === true);
    expect(readActiveDurableMutationIntent({ scope: "character-video:create:actor-1:character-video-1" })).toBeNull();
    expect(adminV2Request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  });

  it("lets a publisher inspect this Character's video history without write or global library access", async () => {
    const older = { ...readyRun, id: "older-run", title: "Older video" };
    adminV2Request.mockImplementation(async (path: string) => {
      if (path.includes("/creative/runs?")) return { items: [readyRun, older], pageInfo: { endCursor: null, hasNextPage: false } };
      if (path.endsWith("/older-run")) return older;
      if (path.endsWith("/video-run-1")) return readyRun;
      throw new Error(`Unexpected request ${path}`);
    });
    await act(async () => root.render(<CharacterVideoLibrary actorId="publisher" data={data}
      canRead={false} canReadProduction canCreate={false} canImport={false} canArchive={false}
      onCreateImage={vi.fn()} onProjectReload={vi.fn(async () => undefined)} runCommittedMutation={runCommittedMutation} />));
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label);
    expect(container.textContent).toContain("No video library permission");
    expect(button("View video tasks")).toBeDefined();
    await act(async () => button("View video tasks")!.click());
    await waitUntil(() => Boolean(container.querySelector("video")));
    expect(container.querySelector("aside, input, select, textarea")).toBeNull();
    expect(button("Create video")).toBeUndefined();
    expect(button("Import video")).toBeUndefined();
    expect(button("Reuse motion brief")).toBeUndefined();
    expect(button("Preview source image")).toBeUndefined();
    const history = container.querySelector('[aria-label="Video Run history"]')!;
    expect(history.closest("details")?.open).toBe(true);
    await act(async () => history.querySelectorAll("button")[1].click());
    await waitUntil(() => container.textContent?.includes(older.title) === true);
    expect(adminV2Request.mock.calls.every(([path, options]) => path.startsWith("/api/v2/admin/creative/runs") && options.method === "GET")).toBe(true);
    expect(runCommittedMutationSpy).not.toHaveBeenCalled();
    await act(async () => button("Close video tasks")!.click());
    expect(container.querySelector("video")).toBeNull();
  });

  it("reloads the Character video list and selected Run once through shell refresh without replacing playback", async () => {
    adminV2Request.mockImplementation(async (path: string) => path.endsWith("/video-run-1")
      ? readyRun : { items: [readyRun], pageInfo: { endCursor: null, hasNextPage: false } });
    await act(async () => root.render(<CharacterVideoStudio actorId="actor-1" data={data} onCreateImage={vi.fn()}
      permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />));
    await waitUntil(() => container.querySelector("video") !== null);
    const playback = container.querySelector("video");
    const before = adminV2Request.mock.calls.length;
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    const refreshed = adminV2Request.mock.calls.slice(before).map(([path]) => path);
    expect(refreshed.filter(path => path.includes("/creative/runs?"))).toHaveLength(1);
    expect(refreshed.filter(path => path.endsWith("/video-run-1"))).toHaveLength(1);
    expect(container.querySelector("video")).toBe(playback);
    expect(adminV2Request.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
  });

  it("explains committed video recovery in Chinese and verifies by GET without creating a duplicate", async () => {
    let body: Record<string, unknown> = {};
    let projectionAvailable = false;
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        body = options.body;
        return { batch: { id: "video-run-1" }, replayed: false };
      }
      if (path.endsWith("/video-run-1")) {
        if (!projectionAvailable) throw new Error("projection replica unavailable");
        return { ...pendingRun, title: body.title,
          reviewContext: { ...pendingRun.reviewContext, brief: body.brief, orientation: body.orientation } };
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });
    await act(async () => root.render(
      <AdminI18nProvider locale="zh">
        <CharacterVideoStudio actorId="actor-zh" data={data} onCreateImage={vi.fn()}
          permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />
      </AdminI18nProvider>,
    ));
    const button = (label: string) => [...container.querySelectorAll("button")]
      .find((item) => item.textContent?.includes(label));
    await waitUntil(() => button("生成视频")?.disabled === false);
    await act(async () => button("生成视频")?.click());
    await waitUntil(() => readActiveDurableMutationIntent({
      scope: "character-video:create:actor-zh:character-video-1",
    })?.status === "committed_projection_pending");
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toContain("视频任务已提交，正在等待核验完整结果：projection replica unavailable");
    expect(button("核验已创建的视频")).toBeDefined();
    projectionAvailable = true;
    await act(async () => button("核验已创建的视频")?.click());
    await waitUntil(() => readActiveDurableMutationIntent({
      scope: "character-video:create:actor-zh:character-video-1",
    }) === null);
    expect(container.textContent).toContain("已创建的视频任务现已可见，未重复提交生成请求。");
    expect(adminV2Request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  });

  it("puts adopted image slots first and de-duplicates the same source", () => {
    expect(characterVideoSourceOptions(data)).toEqual([
      expect.objectContaining({
        assetId: "source-cover",
        label: "Primary portrait",
      }),
      expect.objectContaining({
        assetId: "source-hero",
        label: "Character hero",
      }),
      expect.objectContaining({
        assetId: "source-recent",
        label: "Character image {id}",
      }),
    ]);
  });

  it("previews the chosen image and never silently substitutes a missing video source", async () => {
    const render = async (workspace: typeof data) => {
      await act(async () => root.render(<CharacterVideoStudio
        actorId="actor-1" data={workspace} initialSourceAssetId="source-hero"
        onCreateImage={vi.fn()} permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation}
      />));
    };
    const create = () => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Create video"));
    await render(data);
    await waitUntil(() => create()?.disabled === false);
    expect(container.querySelector("select")?.value).toBe("source-hero");
    expect(container.querySelector('img[alt="Selected video source"]')?.getAttribute("src")).toBe("/hero.webp");
    await render(characterWorkspaceDetail({ ...data, visual: { ...data.visual, anchors: [] } }));
    expect(container.querySelector("select")?.value).toBe("");
    expect(create()?.disabled).toBe(true);
    expect(container.textContent).toContain("no longer available");
    expect(container.querySelector('img[alt="Selected video source"]')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('button[value="source-recent"]')!.click());
    expect(container.querySelector("select")?.value).toBe("source-recent");
    expect(container.querySelector('img[alt="Selected video source"]')?.getAttribute("src")).toBe("/recent.webp");
    expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    await act(async () => create()!.click());
    await waitUntil(() => adminV2Request.mock.calls.some(([, options]) => options?.method === "POST"));
    expect(adminV2Request.mock.calls.find(([, options]) => options?.method === "POST")?.[1]).toMatchObject({
      body: { referenceAssetIds: ["source-recent"] },
    });
  });

  it.each([true, false])("restores the library handoff after automatic verification of a different source (still available: %s)", async (available) => {
    const scope = "character-video:create:actor-1:character-video-1";
    const request = {
      title: readyRun.title, purpose: "character_video", targetType: "character", targetId: data.character.id,
      profileId: characterVideoProductionRecipe.profileKey,
      referenceAssetIds: ["source-cover"], presetIds: [], bootstrapIdentity: false,
      orientation: readyRun.reviewContext.orientation, count: 1, brief: readyRun.reviewContext.brief,
      consistencyMode: "balanced", priority: "normal", reason: "Create one Character video for the role library",
    };
    const intent = beginDurableMutationIntent({
      scope, signature: JSON.stringify({ characterId: data.character.id, body: request }),
      requestSnapshot: request, createIdempotencyKey: () => "verify-before-handoff",
    });
    updateDurableMutationIntent(intent, { status: "committed_projection_pending", committedTargetId: readyRun.id });
    let returnDetail!: () => void;
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/runs?")) return { items: [readyRun], pageInfo: { hasNextPage: false, endCursor: null } };
      if (path.endsWith(`/runs/${readyRun.id}`)) return new Promise((resolve) => { returnDetail = () => resolve(readyRun); });
      throw new Error(`Unexpected request: ${path}`);
    });
    const serviceData = available ? data : characterWorkspaceDetail({ ...data, visual: { ...data.visual, anchors: [] } });
    await act(async () => root.render(<CharacterVideoStudio
      actorId="actor-1" data={serviceData} initialSourceAssetId="source-hero"
      onCreateImage={vi.fn()} permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation}
    />));
    await waitUntil(() => Boolean(returnDetail));
    expect(container.querySelector("select")?.value).toBe("source-cover");
    expect(container.querySelector("select")?.disabled).toBe(true);
    await act(async () => returnDetail());
    await waitUntil(() => readActiveDurableMutationIntent({ scope }) === null);
    expect(container.querySelector("select")?.value).toBe(available ? "source-hero" : "");
    expect(container.querySelector("select")?.disabled).toBe(false);
    expect([...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Create video"))?.disabled).toBe(!available);
    if (available) expect(container.querySelector('img[alt="Selected video source"]')?.getAttribute("src")).toBe("/hero.webp");
    else expect(container.textContent).toContain("no longer available");
    expect(adminV2Request.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
  });

  it("copies only the motion brief from a prior video without starting a new run", async () => {
    adminV2Request.mockImplementation(async (path) => path.includes("/runs?")
      ? { items: [readyRun], pageInfo: { hasNextPage: false, endCursor: null } }
      : readyRun);
    await act(async () => root.render(<CharacterVideoStudio
      actorId="actor-1" data={data} initialSourceAssetId="source-hero"
      onCreateImage={vi.fn()} permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation}
    />));
    const reuse = () => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Reuse motion brief"));
    const toggle = (text: string) => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(text));
    await waitUntil(() => Boolean(toggle("View previous video")));
    expect(container.querySelector('img[alt="Selected video source"]')?.getAttribute("src")).toBe("/hero.webp");
    await act(async () => toggle("View previous video")!.click());
    expect(container.querySelector("video")?.getAttribute("src")).toBe("/video-1.mp4");
    await waitUntil(() => reuse()?.disabled === false);
    expect(container.querySelector("textarea")?.value).not.toBe(readyRun.reviewContext.brief);
    await act(async () => reuse()!.click());
    expect(container.querySelector("textarea")?.value).toBe(readyRun.reviewContext.brief);
    expect(container.querySelector("select")?.value).toBe("source-hero");
    expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });

  it("sends operators to confirm an unknown video outcome even when an older success is on screen", async () => {
    const unresolved = characterWorkspaceDetail({
      ...data,
      mediaOperations: {
        ...data.mediaOperations,
        operations: [
          data.mediaOperations.operations[0],
          { ...data.mediaOperations.operations[1], requestId: "video-unconfirmed", status: "unknown", operationsHref: "/admin/ops/jobs?job=video-unconfirmed" },
          data.mediaOperations.operations[2],
        ],
      },
    });
    adminV2Request.mockImplementation(async (path) => path.includes("/runs?")
      ? { items: [readyRun], pageInfo: { hasNextPage: false, endCursor: null } }
      : readyRun);
    const render = (workspace: typeof data) => act(async () => root.render(<CharacterVideoStudio
      actorId="actor-1" data={workspace}
      onCreateImage={vi.fn()} permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation}
    />));
    await render(unresolved);
    await waitUntil(() => Boolean(container.querySelector("video")));
    const action = (label: string) => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(label));
    expect(action("Generation result awaiting confirmation")?.disabled).toBe(true);
    expect(container.querySelector('a[href="/admin/ops/jobs?job=video-unconfirmed"]')).not.toBeNull();
    expect(action("Create video")).toBeUndefined();
    await render(data);
    await waitUntil(() => action("Create video")?.disabled === false);
    expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });

  it.each(["failed", "ready"])("keeps an unknown attempt locked across history until its own Run confirms %s", async (resolution) => {
    // A provider timeout can mark the job failed before the attempt is reconciled.
    // The workspace still has the previous status, and the list never carries item states.
    const unknown = {
      ...pendingRun, executionOutcome: "failed", counts: { ...pendingRun.counts, failed: 1 },
      items: [{ ...pendingRun.items[0], executionState: "unknown", status: "failed" }],
    };
    const resolved = resolution === "ready" ? readyRun : {
      ...unknown, items: [{ ...unknown.items[0], executionState: "failed" }],
    };
    const historical = { ...readyRun, id: "video-history", title: "An older video" };
    let phase: "unknown" | "offline" | "confirmed" = "unknown";
    const reload = vi.fn(async () => undefined);
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/creative/runs?")) return {
        items: [phase === "confirmed" ? resolved : unknown, historical],
        pageInfo: { endCursor: null, hasNextPage: false },
      };
      if (path.endsWith("/video-history")) return historical;
      if (path.endsWith("/video-run-1")) {
        if (phase === "offline") throw new Error("Missing run details");
        return phase === "confirmed" ? resolved : unknown;
      }
      throw new Error(`Unexpected request ${path}`);
    });
    await act(async () => root.render(<CharacterVideoStudio actorId="actor-1" data={data}
      onCreateImage={vi.fn()} onProjectReload={reload} permissions={{ create: true, read: true }}
      runCommittedMutation={runCommittedMutation} />));
    const action = (label: string) => [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === label);
    const refresh = () => act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')?.click());
    const locked = () => action("Generation result awaiting confirmation")?.disabled;
    await waitUntil(() => container.textContent?.includes("Generation result awaiting confirmation") === true);
    expect(locked()).toBe(true);
    expect(action("Create video")).toBeUndefined();
    expect(reload).toHaveBeenCalledOnce();
    await act(async () => container.querySelectorAll<HTMLButtonElement>('[aria-label="Video Run history"] button')[1].click());
    await waitUntil(() => Boolean(container.querySelector("video")));
    expect(locked()).toBe(true);
    phase = "offline";
    await refresh();
    expect(locked()).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Character video runs could not be refreshed");
    phase = "confirmed";
    await refresh();
    await waitUntil(() => action("Create video")?.disabled === false);
    expect(container.textContent).toContain("An older video");
    expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });

  it("blocks a new video while a Run is active even when completed history is selected, then allows creation after completion", async () => {
    let finished = false;
    const historical = { ...readyRun, id: "video-history" };
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") return { batch: { id: "video-run-2" }, replayed: false };
      if (path.includes("/creative/runs?")) return { items: [historical, finished ? readyRun : pendingRun], pageInfo: { endCursor: null, hasNextPage: false } };
      if (path.endsWith("/video-history")) return historical;
      if (path.endsWith("/video-run-1")) return finished ? readyRun : pendingRun;
      if (path.endsWith("/video-run-2")) return { ...pendingRun, id: "video-run-2" };
      throw new Error(`Unexpected request ${path}`);
    });
    await act(async () => root.render(<CharacterVideoStudio actorId="actor-1" data={data}
      onCreateImage={vi.fn()} permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />));
    const pending = () => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Video request in progress"));
    await waitUntil(() => pending()?.disabled === true);
    await act(async () => pending()?.click());
    const history = container.querySelector<HTMLButtonElement>('[aria-label="Video Run history"] button');
    await act(async () => history?.click());
    await waitUntil(() => adminV2Request.mock.calls.some(([path]) => path.endsWith("/video-history")));
    expect(pending()?.disabled).toBe(true);
    await act(async () => pending()?.click());
    expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    finished = true;
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')?.click());
    const create = () => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Create video"));
    await waitUntil(() => create()?.disabled === false);
    await act(async () => create()?.click());
    await waitUntil(() => adminV2Request.mock.calls.some(([, options]) => options?.method === "POST"));
    expect(adminV2Request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  });

  it("creates one pinned five-second Character video Run from the selected image", async () => {
    await act(async () => root.render(
      <CharacterVideoStudio
        actorId="actor-1"
        data={data}
        onCreateImage={vi.fn()}
        permissions={{ create: true, read: true }}
        runCommittedMutation={runCommittedMutation}
      />,
    ));
    await waitUntil(() => container.textContent?.includes("Create video") === true);

    expect(container.textContent).toContain(characterVideoProductionRecipe.modelLabel);
    expect(container.textContent).toContain("5 seconds");
    // 梦币金额走 ui/format 的 formatDreamcoins：千分位 + 统一单位（中文界面显示"梦币"）。
    expect(container.textContent).toContain("Estimated cost: 100 DC");
    expect(container.textContent).toContain("14m 54s");
    expect(container.textContent).toContain("7-day average");
    await waitUntil(() => adminV2Request.mock.calls.some(
      ([path, options]) => path.includes("/api/v2/admin/creative/runs?") && options?.method === "GET",
    ));
    const listCall = adminV2Request.mock.calls.find(
      ([path, options]) => path.includes("/api/v2/admin/creative/runs?") && options?.method === "GET",
    );
    expect(new URL(String(listCall?.[0]), "http://localhost").searchParams.get("purpose"))
      .toBe("character_video");
    expect(container.textContent).toContain("New video");
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    const secondaryDetails = [...container.querySelectorAll("details")];
    expect(secondaryDetails.length).toBeGreaterThan(0);
    expect(secondaryDetails.every((details) => details.open === false)).toBe(true);
    const create = [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Create video"));
    await waitUntil(() => create?.disabled === false);
    expect(create?.disabled).toBe(false);

    const negativePrompt = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Negative prompt"]',
    );
    expect(negativePrompt).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(negativePrompt, "hand distortion, camera shake, visible text");
      negativePrompt?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      create?.click();
    });
    await waitUntil(() => adminV2Request.mock.calls.some(
      ([path, options]) =>
        path === "/api/v2/admin/creative/runs" &&
        (options as { method?: string } | undefined)?.method === "POST",
    ));

    const createCall = adminV2Request.mock.calls.find(
      ([path, options]) =>
        path === "/api/v2/admin/creative/runs" &&
        (options as { method?: string } | undefined)?.method === "POST",
    );
    expect(createCall?.[1]).toMatchObject({
      method: "POST",
      body: {
        purpose: "character_video",
        targetType: "character",
        targetId: "character-video-1",
        profileId: characterVideoProductionRecipe.profileKey,
        referenceAssetIds: ["source-cover"],
        orientation: characterVideoProductionRecipe.orientation,
        count: 1,
        negativePrompt: "hand distortion, camera shake, visible text",
      },
    });
    await waitUntil(() => container.textContent?.includes("Video request in progress") === true);
    expect(container.textContent).toContain("Resource waits can extend the total time");
    expect(container.textContent).not.toContain("Estimated remaining");
  });

  it.each(["Motion brief", "Negative prompt"])("keeps an oversized %s editable without starting a video", async (label) => {
    await act(async () => root.render(
      <CharacterVideoStudio
        actorId="actor-1"
        data={data}
        onCreateImage={vi.fn()}
        permissions={{ create: true, read: true }}
        runCommittedMutation={runCommittedMutation}
      />,
    ));
    const create = () => [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Create video"));
    await waitUntil(() => create()?.disabled === false);
    const input = [...container.querySelectorAll("label")]
      .find((element) => element.textContent?.trim().startsWith(label))
      ?.querySelector("textarea");
    expect(input).toBeInstanceOf(HTMLTextAreaElement);
    const oversized = "x".repeat(2_001);
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, oversized);
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => create()!.click());

    expect(container.querySelector('[role="alert"]')?.textContent)
      .toContain("Keep the motion brief and negative prompt within 2,000 characters each.");
    expect(input!.value).toBe(oversized);
    expect(input!.disabled).toBe(false);
    expect(create()!.disabled).toBe(false);
    expect(runCommittedMutationSpy).not.toHaveBeenCalled();
    expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    expect(readActiveDurableMutationIntent({ scope: "character-video:create:actor-1:character-video-1" })).toBeNull();

    await act(async () => {
      setter.call(input, "A subtle smile.");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => create()!.click());
    await waitUntil(() => runCommittedMutationSpy.mock.calls.length === 1);
  });

  it("does not present a zero duration as evidence when there are no completed samples", async () => {
    const noSamples = characterWorkspaceDetail({
      ...data,
      visual: {
        ...data.visual,
        videoGenerationEstimate: {
          ...data.visual.videoGenerationEstimate!,
          averageDurationMs: 0,
          completedSampleCount: 0,
        },
      },
    });
    await act(async () => root.render(
      <CharacterVideoStudio
        actorId="actor-1"
        data={noSamples}
        onCreateImage={vi.fn()}
        permissions={{ create: true, read: true }}
        runCommittedMutation={runCommittedMutation}
      />,
    ));
    await waitUntil(() => container.textContent?.includes("Create video") === true);

    expect(container.textContent).toContain(
      "Estimated duration unavailable until this profile has completed health samples",
    );
    expect(container.textContent).not.toContain("0s");
  });

  it("shows the executable prerequisite when no Character image is available", async () => {
    const noSourceData = characterWorkspaceDetail({
      project: { draftAssetPack: {} },
      visual: { anchors: [], references: [], videoSources: [] },
    });
    const onCreateImage = vi.fn();
    await act(async () => root.render(
      <CharacterVideoStudio
        actorId="actor-1"
        data={noSourceData}
        onCreateImage={onCreateImage}
        permissions={{ create: true, read: true }}
        runCommittedMutation={runCommittedMutation}
      />,
    ));
    await waitUntil(() =>
      container.textContent?.includes("Create a Character image first") === true
    );
    const create = [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Create video"));
    expect(create?.disabled).toBe(true);
    const createImage = [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Create a Character image"));
    await act(async () => {
      createImage?.click();
    });
    expect(onCreateImage).toHaveBeenCalledOnce();
  });

  // SPEC: 失败必须说原因，并给出一条真能重跑的去处。
  // INTENT: 之前只有一句「Video generation failed」——契约的 failure.operatorGuidance /
  // errorCode 全仓只有视觉实验台读，characters/ 下一个重试入口都没有。
  it("names the failure cause and offers a route that can retry it", async () => {
    const failedRun = {
      ...pendingRun,
      executionOutcome: "failed",
      counts: { ...pendingRun.counts, failed: 1 },
      items: [{
        ...pendingRun.items[0],
        status: "failed",
        executionState: "failed",
        failure: {
          errorCode: "provider_capacity_exhausted",
          operatorGuidance:
            "The video provider ran out of capacity for this workflow. Retry the run once capacity recovers.",
        },
      }],
    };
    adminV2Request.mockImplementation(async (path: string) => {
      if (path === "/api/v2/admin/creative/runs/video-run-1") return failedRun;
      if (path.startsWith("/api/v2/admin/creative/runs")) {
        return {
          items: [failedRun],
          pageInfo: { endCursor: null, hasNextPage: false },
        };
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });

    await act(async () => root.render(
      <CharacterVideoStudio
        actorId="actor-1"
        data={data}
        onCreateImage={vi.fn()}
        permissions={{ create: true, read: true }}
        runCommittedMutation={runCommittedMutation}
      />,
    ));
    await waitUntil(() =>
      container.textContent?.includes("provider_capacity_exhausted") === true
    );

    expect(container.textContent).toContain(
      "The video provider ran out of capacity",
    );
    // SPEC: 与图片候选失败同一个组件：首屏是翻译后的原因，机器码与服务端原文折进技术详情。
    const failure = container.querySelector('[data-testid="generation-run-failure"]')!;
    expect(failure).not.toBeNull();
    expect(failure.querySelector("details")?.textContent).toContain("provider_capacity_exhausted");
    expect(failure.querySelector("details")?.textContent).toContain("The video provider ran out of capacity");
    expect(failure.querySelector("details")?.open).toBe(false);
    expect(failure.textContent).toContain("Retry happens on the Run page");
    const retry = [...container.querySelectorAll("a")].find((link) =>
      link.textContent?.includes("Open run to retry")
    );
    expect(retry?.getAttribute("href")).toBe(
      "/admin/creative/runs/video-run-1",
    );
  });

  it.each([false, true])("restores another instance's frozen video form and refreshes after a late failure (readback fails: %s)", async (readbackFails) => {
    const brief = "Turn gently toward the museum window.";
    const negative = "No camera movement or extra people";
    const current = { ...pendingRun, reviewContext: { ...pendingRun.reviewContext, brief } };
    const historical = { ...readyRun, id: "old-video-run", title: "Historical video" };
    const creates: Array<{ key: unknown; body: unknown }> = [];
    let failFirst!: () => void;
    let failReadback = false;
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        creates.push({ key: options.idempotencyKey, body: options.body });
        if (creates.length === 1) return new Promise((_resolve, reject) => { failFirst = () => reject(new TypeError("First response lost")); });
        return { batch: { id: current.id }, replayed: true };
      }
      if (path.includes("/creative/runs?")) {
        if (failReadback) throw new Error("Current video list unavailable");
        return { items: creates.length ? [current, historical] : [historical], pageInfo: { endCursor: null, hasNextPage: false } };
      }
      if (path.endsWith(`/${current.id}`)) return current;
      if (path.endsWith(`/${historical.id}`)) return historical;
      throw new Error(`Unexpected request: ${path}`);
    });
    const other = document.createElement("div");
    document.body.append(other);
    const otherRoot = createRoot(other);
    const button = (host: HTMLElement, label: string) => [...host.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
    const render = (target: Root) => target.render(<CharacterVideoStudio actorId="shared-video" data={data}
      onCreateImage={vi.fn()} permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />);
    try {
      await act(async () => render(root));
      await waitUntil(() => button(container, "Create video")?.disabled === false);
      await act(async () => {
        const source = container.querySelector("select")!;
        source.value = "source-hero";
        source.dispatchEvent(new Event("change", { bubbles: true }));
        for (const [input, value] of [[container.querySelector("textarea")!, brief], [container.querySelector('textarea[aria-label="Negative prompt"]')!, negative]] as const) {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      await act(async () => button(container, "Create video")!.click());
      await waitUntil(() => creates.length === 1);
      await act(async () => render(otherRoot));
      await waitUntil(() => button(other, "Resume video creation")?.disabled === false);
      expect.soft(other.querySelector("textarea")?.value).toBe(brief);
      expect.soft(other.querySelector<HTMLTextAreaElement>('textarea[aria-label="Negative prompt"]')?.value).toBe(negative);
      expect.soft(other.querySelector("select")?.value).toBe("source-hero");
      expect.soft(other.querySelector("textarea")?.disabled).toBe(true);
      await act(async () => button(other, "Resume video creation")!.click());
      const scope = "character-video:create:shared-video:character-video-1";
      await waitUntil(() => readActiveDurableMutationIntent({ scope }) === null);
      expect(creates[1]).toEqual(creates[0]);
      failReadback = readbackFails;
      await act(async () => failFirst());
      await waitUntil(() => button(container, "Refresh")?.disabled === false);
      if (readbackFails) {
        expect.soft(button(container, "Create video")?.disabled).toBe(true);
        expect.soft(container.textContent).toContain("Current video list unavailable");
        failReadback = false;
        await act(async () => button(container, "Refresh")!.click());
      }
      await waitUntil(() => button(container, "Refresh")?.disabled === false);
      expect.soft(button(container, "Video request in progress")?.disabled).toBe(true);
      expect.soft(container.textContent).toContain(current.title);
      expect(readActiveDurableMutationIntent({ scope })).toBeNull();
      expect(creates).toHaveLength(2);
    } finally {
      await act(async () => otherRoot.unmount());
      other.remove();
    }
  });

  it.each(["outcome_unknown", "committed_projection_pending", "reconciliation_required"] as const)("recovers a historical H3 receipt after RedGraft becomes default (%s)", async (status) => {
    expect(characterVideoProductionRecipe.profileKey).toBe("profile_video_redgraft_ltx25_v1");
    const scope = "character-video:create:actor-1:character-video-1";
    const key = "historical-h3-request";
    const request = {
      title: "Mira historical motion portrait", purpose: "character_video", targetType: "character",
      targetId: "character-video-1", profileId: "profile_video_h3_v1",
      referenceAssetIds: ["source-cover"], presetIds: [], bootstrapIdentity: false,
      orientation: "1:1", count: 1, brief: "Keep the original H3 motion and source.",
      negativePrompt: "No camera shake", consistencyMode: "balanced", priority: "normal",
      reason: "Create one Character video for the role library",
    };
    const intent = beginDurableMutationIntent({
      scope, signature: JSON.stringify({ characterId: request.targetId, body: request }),
      requestSnapshot: request, createIdempotencyKey: () => key,
    });
    updateDurableMutationIntent(intent, {
      status, ...(status === "committed_projection_pending" ? { committedTargetId: pendingRun.id } : {}),
    });
    const historicalRun = {
      ...pendingRun, title: request.title,
      reviewContext: { ...pendingRun.reviewContext, brief: request.brief, orientation: request.orientation,
        profile: { key: request.profileId, version: 6, label: "MiniMax H3 Mystic V5" } },
      items: [{ ...pendingRun.items[0], lineage: { ...pendingRun.items[0].lineage,
        generationProfileKey: request.profileId, generationProfileVersion: "6",
        workflowKey: "minimax-h3-mystic-i2v", workflowVersion: "5" } }],
    };
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        expect(options.idempotencyKey).toBe(key);
        expect(options.body).toEqual(request);
        return { batch: { id: historicalRun.id }, replayed: true };
      }
      if (path.endsWith("/mutation-receipts/reconcile")) {
        expect(adminMutationRecoveryRequestSchema.parse(options?.body)).toMatchObject({
          expectedPurpose: "character_video", expectedCharacterId: request.targetId,
        });
        return { state: "committed", commandType: "creative.run.create", commandId: "historical-command",
          status: "succeeded", committedTargetId: historicalRun.id,
          verification: { kind: "creative_run", runId: historicalRun.id, requestSnapshot: request } };
      }
      if (path === `/api/v2/admin/creative/runs/${historicalRun.id}`) return historicalRun;
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });
    await act(async () => root.render(
      <CharacterVideoStudio actorId="actor-1" data={data} initialSourceAssetId="source-hero" onCreateImage={vi.fn()}
        permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />,
    ));
    const label = status === "outcome_unknown" ? "Resume video creation"
      : status === "committed_projection_pending" ? "Verify created video" : "Reconcile saved video request";
    const resume = () => [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === label);
    await waitUntil(() => resume()?.disabled === false);
    expect(container.querySelector("select")?.value).toBe("source-cover");
    expect(container.querySelector<HTMLButtonElement>('button[value="source-hero"]')?.disabled).toBe(true);
    expect(container.textContent).not.toContain("Estimated cost: 100 DC");
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe(request.brief);
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.disabled).toBe(true);
    await act(async () => resume()!.click());
    await waitUntil(() => readActiveDurableMutationIntent({ scope }) === null);
    expect(container.querySelector("select")?.value).toBe("source-hero");
    expect(container.textContent).toContain(request.title);
    expect(container.textContent).toContain("Video request in progress");
    const creates = adminV2Request.mock.calls.filter(([path, options]) => path === "/api/v2/admin/creative/runs" && options?.method === "POST");
    expect(creates).toHaveLength(status === "outcome_unknown" ? 1 : 0);
    const reconciliations = adminV2Request.mock.calls.filter(([path]) => path.endsWith("/mutation-receipts/reconcile"));
    expect(reconciliations).toHaveLength(status === "reconciliation_required" ? 1 : 0);
    expect(adminV2Request.mock.calls.filter(([path]) => path === `/api/v2/admin/creative/runs/${historicalRun.id}`)).toHaveLength(1);
  });

  it.each([false, true])("recovers a lost create response after remount (server reconciliation: %s)", async (reconcile) => {
    let createAttempts = 0;
    let submittedBody: unknown;
    adminV2Request.mockImplementation(async (path: string, options?: {
      method?: string;
      idempotencyKey?: string;
      body?: unknown;
    }) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        createAttempts += 1;
        submittedBody = options.body;
        if (createAttempts === 1) throw new Error("connection closed after submit");
        return { batch: { id: "video-run-1" }, replayed: true };
      }
      if (path.endsWith("/mutation-receipts/reconcile")) {
        expect(adminMutationRecoveryRequestSchema.parse(options?.body)).toMatchObject({ expectedPurpose: "character_video", expectedCharacterId: "character-video-1" });
        return { state: "committed", commandType: "creative.run.create", commandId: "recovered-command", status: "succeeded", committedTargetId: "video-run-1",
          verification: { kind: "creative_run", runId: "video-run-1", requestSnapshot: submittedBody } };
      }
      if (path === "/api/v2/admin/creative/runs/video-run-1") {
        return {
          ...pendingRun,
          reviewContext: {
            ...pendingRun.reviewContext,
            brief: "Locked motion brief for response recovery",
          },
        };
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });

    const renderStudio = async () => {
      await act(async () => root.render(
        <CharacterVideoStudio
          actorId="actor-1"
          data={data}
          onCreateImage={vi.fn()}
          permissions={{ create: true, read: true }}
          runCommittedMutation={runCommittedMutation}
        />,
      ));
      await waitUntil(() => container.textContent?.includes("New video") === true);
    };
    await renderStudio();
    const motionBrief = container.querySelector<HTMLTextAreaElement>("textarea");
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(motionBrief, "Locked motion brief for response recovery");
      motionBrief?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const createButton = () => [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("Create video"));
    // "New video" renders while the first list read is still loading, and Create stays
    // disabled until it settles; clicking earlier is silently ignored.
    await waitUntil(() => createButton()?.disabled === false);
    await act(async () => createButton()?.click());
    await waitUntil(() => container.textContent?.includes("outcome is unknown") === true);

    const firstCall = adminV2Request.mock.calls.find(
      ([path, options]) => path === "/api/v2/admin/creative/runs" && options?.method === "POST",
    );
    const firstKey = firstCall?.[1]?.idempotencyKey;
    expect(readActiveDurableMutationIntent({
      scope: "character-video:create:actor-1:character-video-1",
    })?.status).toBe("outcome_unknown");

    if (reconcile) {
      const saved = readActiveDurableMutationIntent({ scope: "character-video:create:actor-1:character-video-1" })!;
      updateDurableMutationIntent(saved, { status: "reconciliation_required" });
    }
    await act(async () => root.unmount());
    root = createRoot(container);
    await renderStudio();
    const resumeLabel = reconcile ? "Reconcile saved video request" : "Resume video creation";
    await waitUntil(() => container.textContent?.includes(resumeLabel) === true);
    const resume = [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes(resumeLabel));
    await waitUntil(() => resume?.disabled === false);
    await act(async () => resume?.click());
    await waitUntil(() => readActiveDurableMutationIntent({ scope: "character-video:create:actor-1:character-video-1" }) === null);
    expect(container.textContent).toContain("Video request in progress");

    const createCalls = adminV2Request.mock.calls.filter(
      ([path, options]) => path === "/api/v2/admin/creative/runs" && options?.method === "POST",
    );
    expect(createCalls).toHaveLength(reconcile ? 1 : 2);
    expect(createCalls[reconcile ? 0 : 1]?.[1]).toMatchObject({
      idempotencyKey: firstKey,
      body: expect.objectContaining({
        brief: "Locked motion brief for response recovery",
      }),
    });
    expect(readActiveDurableMutationIntent({
      scope: "character-video:create:actor-1:character-video-1",
    })).toBeNull();
    expect(runCommittedMutationSpy).toHaveBeenCalledTimes(reconcile ? 1 : 2);
  });

  it("keeps an unknown video intent after an unauthorized replay and recovers it through its server receipt", async () => {
    const scope = "character-video:create:actor-1:character-video-1";
    const creates: Array<{ key: string; body: Record<string, unknown> }> = [];
    const reconciles: string[] = [];
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        creates.push({ key: options.idempotencyKey, body: options.body });
        if (creates.length === 1) throw new TypeError("Response ended after server commit");
        throw new AdminV2RequestError("Session expired before replay", 401, "unauthorized");
      }
      if (path.endsWith("/mutation-receipts/reconcile")) {
        reconciles.push(options.idempotencyKey);
        return { state: "committed", commandType: "creative.run.create", commandId: "recovered-command", status: "succeeded", committedTargetId: pendingRun.id,
          verification: { kind: "creative_run", runId: pendingRun.id, requestSnapshot: creates[0].body } };
      }
      if (path === `/api/v2/admin/creative/runs/${pendingRun.id}`) {
        const request = creates[0].body;
        return { ...pendingRun, title: request.title,
          reviewContext: { ...pendingRun.reviewContext, brief: request.brief, orientation: request.orientation } };
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });
    const render = async () => {
      await act(async () => root.render(
        <CharacterVideoStudio actorId="actor-1" data={data} onCreateImage={vi.fn()}
          permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />,
      ));
      await waitUntil(() => container.textContent?.includes("New video") === true);
    };
    const button = (label: string) => [...container.querySelectorAll("button")]
      .find((candidate) => candidate.textContent?.includes(label));
    await render();
    await waitUntil(() => button("Create video")?.disabled === false);
    await act(async () => button("Create video")!.click());
    expect(readActiveDurableMutationIntent({ scope })).toMatchObject({ status: "outcome_unknown", idempotencyKey: creates[0].key });

    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    await waitUntil(() => button("Resume video creation")?.disabled === false);
    await act(async () => button("Resume video creation")!.click());
    expect(creates).toHaveLength(2);
    expect(creates[1]).toEqual(creates[0]);
    expect(readActiveDurableMutationIntent({ scope })?.idempotencyKey).toBe(creates[0].key);
    expect(button("Reconcile saved video request")).toBeDefined();
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.disabled).toBe(true);

    await act(async () => button("Reconcile saved video request")!.click());
    await waitUntil(() => readActiveDurableMutationIntent({ scope }) === null);
    expect(creates).toHaveLength(2);
    expect(reconciles).toEqual([creates[0].key]);
    expect(container.textContent).toContain("Video request in progress");
  });

  it("releases a definitively rejected first video submission so a new intent can succeed", async () => {
    const scope = "character-video:create:actor-1:character-video-1";
    const creates: Array<{ key: string; body: Record<string, unknown> }> = [];
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        creates.push({ key: options.idempotencyKey, body: options.body });
        if (creates.length === 1) throw new AdminV2RequestError("Request rejected before acceptance", 403, "forbidden");
        return { batch: { id: pendingRun.id }, replayed: false };
      }
      if (path === `/api/v2/admin/creative/runs/${pendingRun.id}`) {
        const request = creates[1].body;
        return { ...pendingRun, title: request.title,
          reviewContext: { ...pendingRun.reviewContext, brief: request.brief, orientation: request.orientation } };
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });
    await act(async () => root.render(
      <CharacterVideoStudio actorId="actor-1" data={data} onCreateImage={vi.fn()}
        permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />,
    ));
    const create = () => [...container.querySelectorAll("button")]
      .find((candidate) => candidate.textContent?.includes("Create video"));
    await waitUntil(() => create()?.disabled === false);
    await act(async () => create()!.click());
    expect(creates).toHaveLength(1);
    expect(readActiveDurableMutationIntent({ scope })).toBeNull();
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.disabled).toBe(false);

    await act(async () => create()!.click());
    await waitUntil(() => container.textContent?.includes("Video request in progress") === true);
    expect(creates).toHaveLength(2);
    expect(creates[0].key).toBeTruthy();
    expect(creates[1].key).toBeTruthy();
    expect(creates[1].key).not.toBe(creates[0].key);
    expect(creates[1].body).toEqual(creates[0].body);
    // The projection render precedes the effect that releases its durable receipt.
    await waitUntil(() => readActiveDurableMutationIntent({ scope }) === null);
    expect(readActiveDurableMutationIntent({ scope })).toBeNull();
  });

  it("delivers playable video without a manual review step", async () => {
    adminV2Request.mockImplementation(async (path: string) => path.endsWith("/video-run-1")
      ? readyRun : { items: [readyRun], pageInfo: { endCursor: null, hasNextPage: false } });
    await act(async () => root.render(
      <CharacterVideoStudio actorId="actor-1" data={data} onCreateImage={vi.fn()}
        permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />,
    ));
    await waitUntil(() => container.querySelector("video") !== null);
    expect(container.textContent).not.toContain("Approve video");
    expect(container.textContent).not.toContain("Video review");
    expect(adminV2Request.mock.calls.every(([path]) => !path.includes("/decisions"))).toBe(true);
  });

  // SPEC: 播放失败一定要有一句能读懂的原因，任何 MediaError 码都不能落空。
  // INTENT: 生成"已成功"只代表出了文件；播不出来时若什么都不显示，运营分不清是还在加载
  // 还是坏了。静默停滞（连元数据都没拿到、也没有 error 事件）同样要有话说。
  it("gives every playback failure a readable reason", () => {
    const messages = [1, 2, 3, 4].map((code) => videoPlaybackIssueMessage(code));
    expect(messages.every((text) => text.trim().length > 0)).toBe(true);
    expect(new Set(messages).size).toBe(4);
    expect(videoPlaybackIssueMessage(3)).toContain("could not be decoded");
    expect(videoPlaybackIssueMessage(4)).toContain("cannot play");
    // 未知码与静默停滞都必须回落到一句话，不能是空串。
    expect(videoPlaybackIssueMessage(0).trim().length).toBeGreaterThan(0);
    expect(videoPlaybackIssueMessage(99).trim().length).toBeGreaterThan(0);
    expect(videoPlaybackIssueMessage("stalled")).toContain("did not start playing");
  });

  it("shows elapsed time and historical duration without claiming a queue-aware countdown", () => {
    expect(
      characterVideoProgress({
        createdAt: "2026-07-30T12:00:00.000Z",
        estimatedDurationMs: 15 * 60_000,
        item: pendingRun.items[0],
        nowMs: new Date("2026-07-30T12:10:00.000Z").getTime(),
      }),
    ).toEqual({
      stage: "Video request in progress",
      elapsedMs: 10 * 60_000,
      estimatedDurationMs: 15 * 60_000,
      longerThanExpected: false,
    });
    expect(
      characterVideoProgress({
        createdAt: "2026-07-30T12:00:00.000Z",
        estimatedDurationMs: 15 * 60_000,
        item: pendingRun.items[0],
        nowMs: new Date("2026-07-30T12:23:00.000Z").getTime(),
      }).longerThanExpected,
    ).toBe(true);
  });

  it("refreshes Character and library projections when video generation becomes terminal", async () => {
    const onProjectReload = vi.fn(async () => undefined);
    adminV2Request.mockImplementation(async (path: string) => {
      if (path === "/api/v2/admin/creative/runs/video-run-1") return readyRun;
      return {
        items: [readyRun],
        pageInfo: { endCursor: null, hasNextPage: false },
      };
    });

    await act(async () => root.render(
      <CharacterVideoStudio
        actorId="actor-1"
        data={data}
        onCreateImage={vi.fn()}
        onProjectReload={onProjectReload}
        permissions={{ create: true, read: true }}
        runCommittedMutation={runCommittedMutation}
      />,
    ));
    await waitUntil(() => container.querySelector("video") !== null);
    await waitUntil(() => onProjectReload.mock.calls.length === 1);
    expect(onProjectReload).toHaveBeenCalledOnce();
  });

  describe("Refresh failures", () => {
    const LIBRARY_ERROR = "Video is ready, but the Character library could not refresh";
    const readyRun = {
      ...pendingRun, executionOutcome: "succeeded",
      items: [{ ...pendingRun.items[0], executionState: "ready", asset: { id: "video-asset", url: "/video.mp4", thumbnailUrl: null } }],
    };
    const mount = async (input: {
      readonly run: typeof pendingRun | typeof readyRun | null;
      readonly list: () => Promise<unknown>;
      readonly onProjectReload: () => Promise<void>;
    }) => {
      adminV2Request.mockImplementation(async (path) => {
        if (input.run && path.endsWith(`/${input.run.id}`)) return input.run;
        return input.list();
      });
      await act(async () => root.render(<CharacterVideoStudio actorId="actor-1" data={data} onCreateImage={vi.fn()}
        onProjectReload={input.onProjectReload} permissions={{ create: true, read: true }} runCommittedMutation={runCommittedMutation} />));
      await waitUntil(() => [...container.querySelectorAll("button")].some((item) => item.textContent?.trim() === "Refresh" && !item.disabled));
      await waitUntil(() => container.querySelector(".animate-spin") === null || input.run !== null);
    };
    const clickRefresh = async () => {
      const refresh = [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Refresh");
      await act(async () => refresh?.click());
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };
    const page = (items: readonly unknown[] = []) => ({ items, pageInfo: { endCursor: null, hasNextPage: false } });
    const alert = () => container.querySelector('[role="alert"]')?.textContent ?? "";

    it("reports a failed Run read as a read failure and leaves the Character reload alone", async () => {
      let fail = false;
      const onProjectReload = vi.fn(async () => undefined);
      await mount({
        run: null, onProjectReload,
        list: async () => {
          if (fail) throw new AdminV2RequestError("pg: connection refused", 503, "unavailable");
          return page();
        },
      });
      fail = true;
      await clickRefresh();
      expect(alert()).toContain("Character video runs could not be refreshed");
      expect(alert()).not.toContain(LIBRARY_ERROR);
      expect(onProjectReload).not.toHaveBeenCalled();
    });

    it("ignores a Run read a newer poll superseded and still reloads the Character", async () => {
      let abort = false;
      const onProjectReload = vi.fn(async () => undefined);
      await mount({
        run: null, onProjectReload,
        list: async () => {
          if (abort) throw new DOMException("A newer authority request replaced this read.", "AbortError");
          return page();
        },
      });
      abort = true;
      await clickRefresh();
      expect(alert()).toBe("");
      expect(onProjectReload).toHaveBeenCalledOnce();
    });

    it("keeps the library copy for a failed Character reload after a ready video", async () => {
      let fail = false;
      await mount({
        run: readyRun, list: async () => page([readyRun]),
        onProjectReload: async () => {
          if (fail) throw new Error("project unavailable");
        },
      });
      await waitUntil(() => container.querySelector("video") !== null);
      fail = true;
      await clickRefresh();
      expect(alert()).toContain(LIBRARY_ERROR);
    });

    it("does not claim a video is ready when the Character reload fails without one", async () => {
      await mount({
        run: null, list: async () => page(),
        onProjectReload: async () => { throw new Error("project unavailable"); },
      });
      await clickRefresh();
      expect(alert()).toContain("The Character library could not refresh");
      expect(alert()).not.toContain(LIBRARY_ERROR);
    });
  });
});
