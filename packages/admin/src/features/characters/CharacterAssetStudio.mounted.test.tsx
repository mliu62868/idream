// @vitest-environment happy-dom

import type { CharacterWorkspaceDetail } from "@idream/shared/admin";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminI18nProvider } from "@/components/admin/i18n";

const { adminV2Request } = vi.hoisted(() => ({
  adminV2Request: vi.fn<
    (
      path: string,
      options?: {
        readonly method?: string;
        readonly idempotencyKey?: string;
        readonly body?: unknown;
      },
    ) => Promise<unknown>
  >(),
}));

vi.mock("@/lib/admin-v2-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin-v2-api")>();
  return { ...actual, adminV2Request };
});
import {
  characterWorkspaceDetail,
  withCharacterWorkspaceDetail,
} from "./character-workspace-fixture";
import { CharacterAssetStudio } from "./CharacterAssetStudio";
import { characterAssetDraftSelectionRequestKey, purposeConfig } from "./character-asset-studio-authority";
import { AdminV2RequestError } from "@/lib/admin-v2-api";
import {
  beginDurableMutationIntent,
  readActiveDurableMutationIntent,
  updateDurableMutationIntent,
} from "@/lib/durable-mutation-intent";

async function waitUntil(predicate: () => boolean) {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline)
      throw new Error("Timed out waiting for Character Asset Studio");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function setTextAreaValue(input: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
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

const productionPurposes = [
  "character_cover",
  "character_hero",
  "character_chat",
] as const;

// 服务端 journey 投影：图池完成度、下一张该做什么都读它。
// 这里按「已经在当前路线下可用的用途」构造，和服务端 projectCurrentDraftAssetPack 的口径一致
// —— 被软删/路线过期的选择不算 available。
function journeyFor(
  available: readonly (typeof productionPurposes)[number][] = [],
) {
  const progress = (
    availablePurposes: readonly (typeof productionPurposes)[number][],
  ) => ({
    availablePurposes: [...availablePurposes],
    missingPurposes: productionPurposes.filter(
      (purpose) => !availablePurposes.includes(purpose),
    ),
    completed: availablePurposes.length,
    total: 3 as const,
  });
  return {
    assetPack: { draft: progress(available), live: progress([]), generateMissingPurposes: progress(available).missingPurposes },
    release: {
      servingState: "inactive" as const,
      currentReleaseId: null,
      candidateReleaseId: null,
      pendingRevision: null,
    },
  };
}

type RouteQualification =
  CharacterWorkspaceDetail["visual"]["routeQualifications"][number];

// SPEC: 一条完整的路线资格；各用例只覆盖自己关心的字段。
// INTENT: routeQualifications 是数组，覆盖时整条替换——契约给它加字段，这里必须补上，
//         不能像以前那样靠 `as unknown as` 把整块类型检查关掉。
function routeQualification(
  overrides: Partial<RouteQualification> = {},
): RouteQualification {
  return {
    id: "qualification-1",
    routeFingerprint: "route-fingerprint",
    generationProfileKey: "profile-reference-v1",
    generationProfileVersion: 1,
    workflowKey: "qwen-image-edit-img2img",
    workflowVersion: 1,
    style: "realistic",
    matrixKey: "mounted-matrix",
    sampleCount: 40,
    passCount: 40,
    identityMatch: 0.97,
    result: "qualified",
    evidence: {},
    policyVersion: "character-release-policy-v2",
    evaluatedAt: "2026-07-16T12:00:00.000Z",
    expiresAt: null,
    stale: false,
    identityContract: {
      maxReferences: 1,
      acceptedRoles: ["identity_anchor"],
      supportsLookReference: false,
      supportsSourceImageWithIdentity: false,
    },
    profileCapabilities: {
      referenceImages: true,
      initImage: false,
    },
    sourceVariationAuthority: {
      routeFingerprint: "route-fingerprint",
      ready: true,
      blocker: null,
    },
    ...overrides,
  };
}

const data = characterWorkspaceDetail({
  character: {
    id: "character-no-bootstrap-route",
    name: "Mira",
    description: "A precise evening companion.",
    imageUrl: null,
  },
  journey: journeyFor(),
  project: {
    version: 1,
    draftImageAssetId: null,
    draftAssetPack: {},
    draftAssetSelections: {},
  },
  preview: {
    draft: {
      name: "Mira",
      description: "A precise evening companion.",
      imageUrl: null,
      opening: { firstMessage: null },
    },
  },
  visual: {
    activeIdentity: null,
    anchors: [],
    references: [],
    activeReferenceSet: null,
    routeQualifications: [],
    identityBootstrap: {
      state: "new",
      allowed: true,
      nextIdentityVersion: 1,
      blockers: [],
      profile: null,
    },
    readiness: {
      ready: false,
      qualificationPolicyVersion: "character-release-policy-v2",
      blockers: [],
      productionDeepLink:
        "/admin/characters/character-no-bootstrap-route?tab=assets",
    },
  },
});

describe("Character Asset Studio bootstrap route projection", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    adminV2Request.mockReset();
    adminV2Request.mockResolvedValue({
      items: [],
      pageInfo: { endCursor: null, hasNextPage: false },
    });
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: createMemoryStorage(),
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    container.remove();
    vi.restoreAllMocks();
  });

  it("explains a pending first portrait and retries its committed projection in Chinese without recreating it", async () => {
    const create = deferred<{ batch: { id: string }; replayed: boolean }>();
    const bootstrapData = withCharacterWorkspaceDetail(data, {
      visual: {
        identityBootstrap: {
          profile: {
            profileKey: "bootstrap-profile-v1",
            profileVersion: 1,
            label: "First portrait profile",
            workflowKey: "bootstrap-workflow",
            workflowVersion: 1,
            orientation: "4:5",
          },
        },
      },
    });
    let detailReads = 0;
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        return create.promise;
      }
      if (path === "/api/v2/admin/creative/runs/chinese-first-portrait") {
        detailReads += 1;
        throw new Error("projection replica unavailable");
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });
    await act(async () => root.render(
      <AdminI18nProvider locale="zh">
        <CharacterAssetStudio actorId="operator-zh" data={bootstrapData}
          commitProjectMutation={async ({ commit }) => ({ result: await commit(), refreshed: true })}
          onContinue={() => undefined} onProjectReload={async () => undefined}
          permissions={{ read: true, create: true, selectDraft: true }} />
      </AdminI18nProvider>,
    ));
    const button = (label: string) => [...container.querySelectorAll("button")]
      .find((item) => item.textContent?.includes(label));
    await waitUntil(() => button("生成 1 张肖像")?.disabled === false);
    await act(async () => button("生成 1 张肖像")?.click());
    expect(container.textContent).toContain("请等待当前图片制作操作完成。");
    await act(async () => create.resolve({ batch: { id: "chinese-first-portrait" }, replayed: false }));
    await waitUntil(() => detailReads === 1);
    expect(container.textContent).toContain("首张肖像生成已提交，结果会自动显示在这里。");
    expect(container.textContent).toContain("已创建的生成任务结果仍不可用：projection replica unavailable");
    expect(button("核验已创建的图片任务")).toBeDefined();
    expect(container.textContent).not.toContain("Choose Verify created Run");
    await act(async () => button("核验已创建的图片任务")?.click());
    await waitUntil(() => detailReads === 2);
    expect(container.textContent).toContain("可以再次核验，无需重新创建生成任务。");
    expect(adminV2Request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  });

  it.each([
    ["succeeded", "ready"],
    ["partially_succeeded", "ready"],
    ["failed", "failed"],
    ["cancelled", "failed"],
    ["failed", "unknown"],
  ] as const)("updates the submitted Hero receipt after polling returns %s / %s", async (outcome, executionState) => {
    vi.useFakeTimers();
    const readyData = withCharacterWorkspaceDetail(data, {
      journey: journeyFor(["character_cover"]),
      project: {
        draftImageAssetId: "portrait-asset",
        draftAssetPack: { character_cover: "portrait-asset" },
      },
      visual: {
        activeIdentity: { id: "receipt-identity", version: 1, immutableHash: "identity-hash" },
        activeReferenceSet: {
          id: "receipt-references",
          references: [{ mediaAssetId: "portrait-asset", role: "primary_face", available: true, url: "/portrait.png", thumbnailUrl: null, qualityScore: null, identityScore: null }],
        },
        routeQualifications: [routeQualification()],
        identityBootstrap: { allowed: false, state: "blocked_existing_authority" },
        readiness: { ready: true, blockers: [] },
      },
    });
    let submitted = false;
    let terminal = false;
    const hasAsset = () => terminal && executionState === "ready";
    const run = () => ({
      id: "receipt-hero-run", purpose: "character_hero", lifecycleState: "active",
      target: { type: "character", id: data.character.id }, version: 1,
      executionOutcome: terminal ? outcome : "running", reviewState: hasAsset() ? "pending" : "not_ready",
      counts: { total: 1, generated: hasAsset() ? 1 : 0, reviewed: 0, approved: 0, placed: 0, failed: terminal && !hasAsset() ? 1 : 0 },
      updatedAt: "2026-10-02T14:05:24.370Z",
      items: [{ id: "receipt-hero-item", ordinal: 0, version: 1,
        status: terminal ? hasAsset() ? "generated" : "failed" : "running", executionState: terminal ? executionState : "generating",
        asset: hasAsset() ? { id: "receipt-hero-asset", url: "/hero.png", thumbnailUrl: "/hero.png" } : null,
        review: null, lineage: { requestId: "receipt-hero-job" },
      }],
    });
    const history = () => ({ ...run(), id: "receipt-history", executionOutcome: "failed", reviewState: "not_ready",
      counts: { total: 1, generated: 0, reviewed: 0, approved: 0, placed: 0, failed: 1 }, items: [{
      id: "history-item", ordinal: 0, status: "failed", executionState: "failed", version: 1, asset: null, review: null,
      lineage: { requestId: "history-job" },
    }] });
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        expect(options.body).toMatchObject({ purpose: "character_hero", count: 1 });
        submitted = true;
        return { batch: { id: "receipt-hero-run" }, replayed: false };
      }
      if (path.includes("/api/v2/admin/creative/runs?")) return {
        items: submitted ? [run(), history()] : [], pageInfo: { endCursor: null, hasNextPage: false },
      };
      if (path === "/api/v2/admin/creative/runs/receipt-hero-run") return run();
      if (path === "/api/v2/admin/creative/runs/receipt-history") return history();
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    const findButton = (text: string) => [...container.querySelectorAll("button")].find(button => button.textContent?.includes(text));
    await act(async () => {
      root.render(<CharacterAssetStudio
        actorId="operator-receipt"
        data={readyData}
        permissions={{ read: true, create: true, selectDraft: true }}
        onContinue={() => undefined}
        onProjectReload={async () => undefined}
        commitProjectMutation={async ({ commit }) => ({ result: await commit(), refreshed: true })}
      />);
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(findButton("Generate 1 hero image")?.disabled).toBe(false);
    await act(async () => { findButton("Generate 1 hero image")?.click(); await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(container.textContent).toContain("The image request is in progress.");
    expect(findButton("Image request in progress")?.disabled).toBe(true);
    expect(readActiveDurableMutationIntent({ scope: `character-asset:create:operator-receipt:${data.character.id}` })).toBeNull();

    terminal = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(container.textContent).toContain(hasAsset() ? "Ready to decide" : executionState === "unknown" ? "Generation outcome needs confirmation" : "Generation failed");
    if (hasAsset()) {
      // Delivered images land on the adoptable state without another click.
      expect(findButton("Select hero · next asset")?.disabled).toBe(false);
      expect(findButton("Generate 1 hero image")).toBeUndefined();
      expect(container.textContent).toContain("Generation is complete. Choose an image to use.");
      await act(async () => { findButton("New image")?.click(); await vi.advanceTimersByTimeAsync(0); });
      expect(findButton("Generate 1 hero image")?.disabled).toBe(false);
      // The adoption action stays visible while composing the next image.
      expect(findButton("Select hero · next asset")?.disabled).toBe(false);
    } else {
      expect(container.textContent).not.toContain("Generation is complete. Choose an image to use.");
    }
    expect(container.textContent).not.toContain("The image request is in progress.");
    // A receipt for this request cannot describe a different run in history.
    expect(findButton("receipt-history")).toBeDefined();
    await act(async () => { findButton("receipt-history")?.click(); await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(container.textContent).not.toContain("Generation is complete. Choose an image to use.");
    expect(container.textContent).not.toContain("The image request is in progress.");
    expect(adminV2Request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
    expect(adminV2Request.mock.calls.some(([path]) => path.endsWith("/decisions"))).toBe(false);
  });

  describe("generating the missing images in one click", () => {
    const missingData = () => withCharacterWorkspaceDetail(data, {
      journey: journeyFor(["character_cover"]),
      project: { draftImageAssetId: "portrait-asset", draftAssetPack: { character_cover: "portrait-asset" } },
      visual: {
        activeIdentity: { id: "missing-identity", version: 1, immutableHash: "identity-hash" },
        activeReferenceSet: {
          id: "missing-references",
          references: [{ mediaAssetId: "portrait-asset", role: "primary_face", available: true, url: "/portrait.png", thumbnailUrl: null, qualityScore: null, identityScore: null }],
        },
        routeQualifications: [routeQualification()],
        identityBootstrap: { allowed: false, state: "blocked_existing_authority" },
        readiness: { ready: true, blockers: [] },
      },
    });
    const runDetail = (id: string, purpose: string) => ({
      id, purpose, lifecycleState: "active", target: { type: "character", id: data.character.id }, version: 1,
      executionOutcome: "running", reviewState: "not_ready",
      counts: { total: 1, generated: 0, reviewed: 0, approved: 0, placed: 0, failed: 0 },
      updatedAt: "2026-10-02T14:05:24.370Z", createdAt: "2026-10-02T14:05:24.370Z",
      items: [{ id: `${id}-item`, ordinal: 0, version: 1, status: "running", executionState: "generating", asset: null, review: null, lineage: { requestId: `${id}-job` } }],
    });
    const renderStudio = async (actorId: string) => {
      await act(async () => {
        root.render(<CharacterAssetStudio
          actorId={actorId}
          data={missingData()}
          permissions={{ read: true, create: true, selectDraft: true }}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          commitProjectMutation={async ({ commit }) => ({ result: await commit(), refreshed: true })}
        />);
      });
      await waitUntil(() => Boolean(container.querySelector('[data-testid="generate-missing-images"]')) ||
        container.textContent?.includes("Resume generation") === true);
    };
    const clickGenerate = async () => {
      await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="generate-missing-images"] button')?.click());
    };

    it("keeps a separate brief for each composition and does not charge for switching", async () => {
      await renderStudio("operator-compose");
      const choose = async (purpose: string) => {
        const button = container.querySelector<HTMLButtonElement>(`[aria-label="Choose a composition"] button[value="${purpose}"]`);
        expect(button?.disabled).toBe(false);
        await act(async () => button!.click());
        await waitUntil(() => container.querySelector(`button[value="${purpose}"][aria-pressed=true]`) !== null &&
          [...container.querySelectorAll("button")].some((item) => item.textContent?.includes("Generate 1 ") && !item.disabled));
      };
      const brief = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label*="creative brief"]')!;
      await act(async () => setTextAreaValue(brief(), "A wider view of the greenhouse."));
      await choose("character_chat");
      expect(brief().value).not.toContain("greenhouse");
      await act(async () => setTextAreaValue(brief(), "At the café counter."));
      await choose("character_cover");
      await choose("character_hero");
      expect(brief().value).toBe("A wider view of the greenhouse.");
      await choose("character_chat");
      expect(brief().value).toBe("At the café counter.");
      expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    });

    it("continues from a chat image to a missing hero and only hands available images to video", async () => {
      const onCreateVideo = vi.fn();
      const onContinue = vi.fn();
      const run = {
        ...runDetail("chat-run", "character_chat"),
        executionOutcome: "succeeded",
        items: [{ id: "chat-item", ordinal: 0, executionState: "ready", status: "generated",
          asset: { id: "chat-image", url: "/chat.webp" }, review: null, lineage: { requestId: "chat-job" } }],
      };
      adminV2Request.mockImplementation(async (path, options) => {
        if (path.includes("/runs?")) return { items: [run], pageInfo: { hasNextPage: false, endCursor: null } };
        if (path.endsWith("/runs/chat-run")) return run;
        if (path.endsWith("/draft-image") && options?.method === "PATCH") return { selectedAssetId: "chat-image" };
        throw new Error(`Unexpected request: ${path}`);
      });
      const render = async (available: boolean) => {
        await act(async () => root.render(<CharacterAssetStudio
          data={withCharacterWorkspaceDetail(missingData(), {
            visual: { videoSources: [{ mediaAssetId: "chat-image", available, url: "/chat.webp", thumbnailUrl: null }] },
          })}
          permissions={{ read: true, create: true, selectDraft: true }}
          onContinue={onContinue}
          onCreateVideo={onCreateVideo}
          onProjectReload={async () => undefined}
          commitProjectMutation={async ({ commit, afterRefresh }) => {
            const result = await commit();
            afterRefresh?.();
            return { result, refreshed: true };
          }}
        />));
      };
      const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
      await render(false);
      await waitUntil(() => Boolean(container.querySelector('button[value="character_chat"]')));
      await act(async () => container.querySelector<HTMLButtonElement>('button[value="character_chat"]')!.click());
      await waitUntil(() => Boolean(button("Select chat asset · next asset")));
      expect(button("Use for video")).toBeUndefined();
      await render(true);
      await waitUntil(() => button("Use for video")?.disabled === false);
      await act(async () => button("Use for video")!.click());
      expect(onCreateVideo).toHaveBeenCalledWith("chat-image");
      expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
      await act(async () => button("Select chat asset · next asset")!.click());
      await waitUntil(() => Boolean(container.querySelector('button[value="character_hero"][aria-pressed=true]')));
      expect(onContinue).not.toHaveBeenCalled();
    });

    it("recovers a lost grouped submission with its original key and lists each single-image Run", async () => {
      const runIds = ["grouped-first", "grouped-second"];
      const purpose = "character_hero";
      const requests: { key?: string; body: unknown }[] = [];
      adminV2Request.mockImplementation(async (path, options) => {
        if (path.includes("/image-sources?")) return { items: [], nextCursor: null };
        if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
          requests.push({ key: options.idempotencyKey, body: options.body });
          if (requests.length === 1) throw new TypeError("Response lost after commit");
          return { batch: { id: runIds[0] }, runIds, replayed: true };
        }
        if (path.includes("/api/v2/admin/creative/runs?")) {
          const items = requests.length > 1 ? runIds.map((id) => runDetail(id, purpose)) : [];
          return { items, pageInfo: { endCursor: null, hasNextPage: false } };
        }
        const id = runIds.find((id) => path.endsWith(`/runs/${id}`));
        if (id) return runDetail(id, purpose);
        throw new Error(`Unexpected Admin request: ${path}`);
      });
      const button = (label: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
      await renderStudio("operator-group");
      await act(async () => button("2")!.click());
      await act(async () => button("Generate 2 images")!.click());
      await waitUntil(() => Boolean(button("Resume generation")));
      const scope = `character-asset:create:operator-group:${data.character.id}`;
      expect(readActiveDurableMutationIntent({ scope })).toMatchObject({ status: "outcome_unknown" });
      await act(async () => root.render(null));
      await renderStudio("operator-group");
      await act(async () => button("Resume generation")!.click());
      await waitUntil(() => container.textContent?.includes("Started 2 image runs") === true);
      expect(requests).toHaveLength(2);
      expect(requests[0]).toMatchObject({ key: expect.any(String), body: { purpose, count: 1, runCount: 2 } });
      expect(requests[1]).toEqual(requests[0]);
      await waitUntil(() => readActiveDurableMutationIntent({ scope }) === null);
      for (const id of runIds) expect(container.querySelector<HTMLButtonElement>(`button[value="${id}"]`)?.disabled).toBe(false);
      await act(async () => container.querySelector<HTMLButtonElement>(`button[value="${runIds[1]}"]`)!.click());
      await waitUntil(() => adminV2Request.mock.calls.some(([path]) => path.endsWith(`/runs/${runIds[1]}`)));
      expect(requests).toHaveLength(2);
    });

    it("creates one count=1 Run per missing purpose without waiting for the other", async () => {
      const posted: Record<string, unknown>[] = [];
      let releaseFirst: (() => void) | undefined;
      adminV2Request.mockImplementation(async (path, options) => {
        if (path.includes("/image-sources?")) return { items: [], nextCursor: null };
        if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
          const body = options.body as Record<string, unknown>;
          posted.push(body);
          // The first POST stays open until the second has been sent: they run side by side.
          if (posted.length === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
          return { batch: { id: `run-${String(body.purpose)}` }, replayed: false };
        }
        if (path.includes("/api/v2/admin/creative/runs?")) return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
        const match = /creative\/runs\/run-(.+)$/.exec(path);
        if (match) return runDetail(`run-${match[1]}`, match[1]);
        throw new Error(`Unexpected Admin request: ${path}`);
      });
      await renderStudio("operator-missing-all");
      await act(async () => [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === "4")!.click());
      await clickGenerate();
      await waitUntil(() => posted.length === 2);
      await act(async () => releaseFirst?.());
      await waitUntil(() => container.textContent?.includes("Generating 2 images") === true);
      expect(posted.map((body) => body.purpose).sort()).toEqual(["character_chat", "character_hero"]);
      expect(posted.every((body) => body.count === 1 && !body.runCount && body.fillMissing === true && String(body.brief).length > 0)).toBe(true);
    });

    it("shows Main's per-image price before submit and follows the image count", async () => {
      adminV2Request.mockImplementation(async (path) => {
        if (path.includes("/image-sources?")) return { items: [], nextCursor: null };
        if (path.includes("/api/v2/admin/creative/runs?")) return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
        throw new Error(`Unexpected Admin request: ${path}`);
      });
      const pricedData = (imageGenerationEstimates: CharacterWorkspaceDetail["visual"]["imageGenerationEstimates"]) =>
        withCharacterWorkspaceDetail(missingData(), { visual: { imageGenerationEstimates } });
      const renderPriced = async (
        imageGenerationEstimates: CharacterWorkspaceDetail["visual"]["imageGenerationEstimates"],
        locale?: "zh",
      ) => {
        const studio = <CharacterAssetStudio
          actorId="operator-priced"
          data={pricedData(imageGenerationEstimates)}
          permissions={{ read: true, create: true, selectDraft: true }}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          commitProjectMutation={async ({ commit }) => ({ result: await commit(), refreshed: true })}
        />;
        await act(async () => root.render(locale ? <AdminI18nProvider locale={locale}>{studio}</AdminI18nProvider> : studio));
        await waitUntil(() => Boolean(container.querySelector('[data-testid="generate-missing-images"]')));
      };
      const button = (label: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
      const manual = () => container.querySelector('[data-testid="character-image-cost-estimate-manual"]')?.textContent ?? null;
      const missing = () => container.querySelector('[data-testid="character-image-cost-estimate-missing"]')?.textContent ?? null;
      const estimates = [{ profileKey: routeQualification().generationProfileKey, perItemCostDreamcoins: 14 }];

      await renderPriced(estimates);
      expect(manual()).toBe("Estimated cost: 14 DC");
      await act(async () => button("2")!.click());
      expect(manual()).toBe("Estimated cost: 14 DC × 2 images = 28 DC");
      expect(button("Generate 2 images")).toBeDefined();
      await act(async () => button("4")!.click());
      expect(manual()).toBe("Estimated cost: 14 DC × 4 images = 56 DC");
      // Two placements are still missing; each is a count=1 Run on the same route.
      expect(missing()).toBe("Estimated cost: up to 28 DC (14 DC × 2 images). Placements that are skipped are not charged.");

      await act(async () => root.render(null));
      await renderPriced(estimates, "zh");
      await act(async () => button("2")!.click());
      expect(manual()).toBe("预计消耗：14 梦币 × 2 张 = 28 梦币");
      expect(missing()).toBe("预计消耗：最多 28 梦币（14 梦币 × 2 张）。被跳过的展示位不计费。");

      // Without a price from Main nothing is shown, rather than a guessed number.
      await act(async () => root.render(null));
      for (const unavailable of [undefined, [], [{ profileKey: "another-profile", perItemCostDreamcoins: 3 }]]) {
        await renderPriced(unavailable);
        expect(manual()).toBeNull();
        expect(missing()).toBeNull();
        await act(async () => root.render(null));
      }
      expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    });

    it("handles Main's pending Run receipt without polling the skipped slot", async () => {
      const posted: Record<string, unknown>[] = [];
      adminV2Request.mockImplementation(async (path, options) => {
        if (path.includes("/image-sources?")) return { items: [], nextCursor: null };
        if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
          const body = options.body as Record<string, unknown>;
          posted.push(body);
          if (body.purpose === "character_chat") return { skip: { reason: "run_pending", runId: "run-chat-existing" }, replayed: false };
          return { batch: { id: `run-${String(body.purpose)}` }, replayed: false };
        }
        if (path.includes("/api/v2/admin/creative/runs?")) {
          const query = new URLSearchParams(path.split("?")[1]);
          const running = query.get("purpose") === "character_chat" && query.get("executionOutcome") === "running";
          return { items: running ? [runDetail("run-chat-existing", "character_chat")] : [], pageInfo: { endCursor: null, hasNextPage: false } };
        }
        const match = /creative\/runs\/run-(.+)$/.exec(path);
        if (match) return runDetail(`run-${match[1]}`, match[1]);
        throw new Error(`Unexpected Admin request: ${path}`);
      });
      await renderStudio("operator-missing-skip");
      await clickGenerate();
      await waitUntil(() => container.textContent?.includes("Generating 1 images") === true);
      expect(posted.map((body) => body.purpose).sort()).toEqual(["character_chat", "character_hero"]);
      expect(adminV2Request.mock.calls.some(([path]) => path.endsWith("/run-chat-existing"))).toBe(false);
    });

    it("keeps a candidate found by Main when another placement is retried", async () => {
      const assetId = "older-library-hero";
      const posted: string[] = [];
      adminV2Request.mockImplementation(async (path, options) => {
        if (path.includes("/image-sources?")) {
          if (new URLSearchParams(path.split("?")[1]).get("search") !== assetId) return { items: [], nextCursor: null };
          return { nextCursor: null, items: [{
            id: assetId,
            url: "/older-library-hero.webp",
            thumbnailUrl: null,
            filename: "older-library-hero.webp",
            contentType: "image/webp", sizeBytes: 20, width: 20, height: 20,
            createdAt: "2026-10-02T14:05:24.370Z",
            qualification: {
              source: "operator_upload", state: "selectable",
              selectablePurposes: ["character_cover", "character_hero", "character_chat"],
              selectedPurposes: [], releaseQualifiedPurposes: [], blockers: [], review: null,
              authority: { runId: null, itemId: null, reviewDecisionId: null, generationJobId: null },
            },
          }] };
        }
        if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
          const purpose = String((options.body as Record<string, unknown>).purpose);
          posted.push(purpose);
          if (purpose === "character_hero") return { skip: { reason: "candidate_available", assetId }, replayed: false };
          if (posted.filter((value) => value === "character_chat").length === 1) {
            throw new AdminV2RequestError("Rejected", 422, "invalid_request");
          }
          return { batch: { id: "run-character_chat" }, replayed: false };
        }
        if (path.includes("/api/v2/admin/creative/runs?")) return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
        if (path.endsWith("/run-character_chat")) return runDetail("run-character_chat", "character_chat");
        throw new Error(`Unexpected Admin request: ${path}`);
      });
      await renderStudio("operator-missing-retry-candidate");
      await clickGenerate();
      const fillBar = () => container.querySelector('[data-testid="generate-missing-images"]')?.textContent;
      await waitUntil(() => container.textContent?.includes("Use candidate for Character hero") === true &&
        fillBar()?.includes("Character hero") === false);
      expect(fillBar()).toContain("Chat moments");
      await clickGenerate();
      await waitUntil(() => adminV2Request.mock.calls.some(([path]) => path.endsWith("/run-character_chat")) &&
        container.querySelector<HTMLButtonElement>('[data-testid="generate-missing-images"] button')?.disabled === false);
      expect(posted.filter((purpose) => purpose === "character_hero")).toHaveLength(1);
      expect(posted.filter((purpose) => purpose === "character_chat")).toHaveLength(2);
      expect(container.textContent).toContain("Use candidate for Character hero");
      expect(fillBar()).not.toContain("Character hero");
    });

    it("keeps the started Run and reports the one that failed", async () => {
      adminV2Request.mockImplementation(async (path, options) => {
        if (path.includes("/image-sources?")) return { items: [], nextCursor: null };
        if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
          const body = options.body as Record<string, unknown>;
          if (body.purpose === "character_chat") throw new AdminV2RequestError("Rejected", 422, "invalid_request");
          return { batch: { id: "run-character_hero" }, replayed: false };
        }
        if (path.includes("/api/v2/admin/creative/runs?")) return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
        const match = /creative\/runs\/run-(.+)$/.exec(path);
        if (match) return runDetail(`run-${match[1]}`, match[1]);
        throw new Error(`Unexpected Admin request: ${path}`);
      });
      await renderStudio("operator-missing-partial");
      await clickGenerate();
      await waitUntil(() => container.querySelector('[role="alert"]')?.textContent?.includes("1 of 2 images could not be started") === true);
      expect(container.textContent).toContain("Generating 1 images");
    });
  });

  it("unlocks the chat composer after directly selecting a hero without a historical review", async () => {
    const actorId = "operator-direct-selection";
    const runId = "direct-hero-run";
    const itemId = "direct-hero-item";
    const assetId = "direct-hero-asset";
    const readyData = withCharacterWorkspaceDetail(data, {
      journey: journeyFor(["character_cover"]),
      project: {
        draftImageAssetId: "portrait-asset",
        draftAssetPack: { character_cover: "portrait-asset" },
      },
      visual: {
        activeIdentity: { id: "direct-identity", version: 1, immutableHash: "identity-hash" },
        activeReferenceSet: {
          id: "direct-references",
          references: [{ mediaAssetId: "portrait-asset", role: "primary_face", available: true, url: "/portrait.png", thumbnailUrl: null, qualityScore: null, identityScore: null }],
        },
        routeQualifications: [routeQualification()],
        identityBootstrap: { allowed: false, state: "blocked_existing_authority" },
        readiness: { ready: true, blockers: [] },
      },
    });
    const selectedData = withCharacterWorkspaceDetail(readyData, {
      journey: journeyFor(["character_cover", "character_hero"]),
      project: {
        version: readyData.project.version + 1,
        draftAssetPack: { character_cover: "portrait-asset", character_hero: assetId },
        draftAssetSelections: {
          character_hero: {
            assetId,
            runId,
            itemId,
            // Main's read contract exposes absent historical review as null;
            // the selection request correctly leaves the optional field out.
            reviewDecisionId: null,
            generationJobId: "direct-hero-job",
            bootstrapIdentity: false,
            generationRouteFingerprint: "route-fingerprint",
            routeCurrent: true,
          },
        },
      },
    });
    const run = {
      id: runId,
      purpose: "character_hero",
      executionOutcome: "succeeded",
      reviewState: "complete",
      counts: { total: 1, generated: 1, reviewed: 0, approved: 0, placed: 0, failed: 0 },
      updatedAt: "2026-09-10T01:00:00.000Z",
    };
    adminV2Request.mockImplementation(async (path, options) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return { items: [run], pageInfo: { endCursor: null, hasNextPage: false } };
      }
      if (path === `/api/v2/admin/creative/runs/${runId}`) {
        return { ...run, version: 1, items: [{
          id: itemId, ordinal: 0, status: "generated", executionState: "ready", version: 1,
          asset: { id: assetId, url: "/hero.png", thumbnailUrl: "/hero.png" },
          review: null,
          lineage: { requestId: "direct-hero-job" },
        }] };
      }
      if (path.endsWith("/draft-image") && options?.method === "PATCH") {
        expect(options.body).toMatchObject({ purpose: "character_hero", assetId, runId, itemId });
        expect(options.body).not.toHaveProperty("reviewDecisionId");
        return { selectedAssetId: assetId };
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    function SelectionJourney() {
      const [current, setCurrent] = useState(readyData);
      return <CharacterAssetStudio
        actorId={actorId}
        data={current}
        permissions={{ read: true, create: true, selectDraft: true }}
        onContinue={() => undefined}
        onProjectReload={async () => undefined}
        commitProjectMutation={async ({ commit, afterRefresh }) => {
          const result = await commit();
          setCurrent(selectedData);
          afterRefresh?.();
          return { result, refreshed: true };
        }}
      />;
    }
    await act(async () => root.render(<SelectionJourney />));
    await waitUntil(() => container.querySelector('[aria-label="View candidate 1"]') !== null);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="View candidate 1"]')?.click());
    const selectHero = [...container.querySelectorAll("button")].find((button) => button.textContent === "Select hero · next asset");
    expect(selectHero?.disabled).toBe(false);
    await act(async () => selectHero?.click());
    await waitUntil(() => container.textContent?.includes("Image saved to the draft") === true);
    expect(readActiveDurableMutationIntent({ scope: `character-asset:selection:${actorId}:${data.character.id}` })).toBeNull();
    const generateChat = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Generate 1 chat image"));
    expect(generateChat).toBeDefined();
    expect(generateChat?.disabled).toBe(false);
    expect(adminV2Request.mock.calls.filter(([, options]) => options?.method === "PATCH")).toHaveLength(1);
    expect(adminV2Request.mock.calls.some(([path]) => path.endsWith("/decisions"))).toBe(false);
  });

  it("opens the hero composer immediately after committing the first identity portrait", async () => {
    const runId = "bootstrap-to-hero-run";
    const assetId = "bootstrap-to-hero-asset";
    const referenceSetId = "bootstrap-to-hero-references";
    const bootstrapCommit = deferred<{ referenceSetRevisionId: string }>();
    const run = {
      id: runId,
      purpose: "character_cover",
      executionOutcome: "succeeded",
      reviewState: "approved",
      counts: { total: 1, generated: 1, reviewed: 1, approved: 1, placed: 0, failed: 0 },
      updatedAt: "2026-09-02T12:00:00.000Z",
    };
    const readyData = withCharacterWorkspaceDetail(data, {
      journey: journeyFor(["character_cover"]),
      project: {
        version: 2,
        draftImageAssetId: assetId,
        draftAssetPack: { character_cover: assetId },
      },
      visual: {
        activeIdentity: { id: "bootstrap-to-hero-identity", version: 1, immutableHash: "identity-hash" },
        activeReferenceSet: {
          id: referenceSetId,
          references: [{ mediaAssetId: assetId, role: "primary_face", available: true, url: "/portrait.png", thumbnailUrl: null, qualityScore: 95, identityScore: null }],
        },
        routeQualifications: [routeQualification()],
        identityBootstrap: { allowed: false, state: "blocked_existing_authority" },
        readiness: { ready: true, blockers: [] },
      },
    });
    adminV2Request.mockImplementation(async (path, options) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return { items: [run], pageInfo: { endCursor: null, hasNextPage: false } };
      }
      if (path === `/api/v2/admin/creative/runs/${runId}`) {
        return {
          ...run,
          version: 1,
          items: [{
            id: "bootstrap-to-hero-item",
            ordinal: 0,
            status: "approved",
            version: 1,
            identityReviewMode: "defines_identity",
            asset: { id: assetId, url: "/portrait.png", thumbnailUrl: "/portrait.png" },
            review: null,
            lineage: { requestId: "bootstrap-to-hero-request" },
          }],
        };
      }
      if (path.endsWith("/identity-bootstrap") && options?.method === "POST") {
        return bootstrapCommit.promise;
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    function BootstrapJourney() {
      const [current, setCurrent] = useState(data);
      const [writesLocked, setWritesLocked] = useState(false);
      return <CharacterAssetStudio
        actorId="operator-bootstrap"
        data={current}
        permissions={{ read: true, create: !writesLocked, selectDraft: !writesLocked }}
        onContinue={() => undefined}
        onProjectReload={async () => undefined}
        commitProjectMutation={async ({ commit, afterRefresh }) => {
          setWritesLocked(true);
          const result = await commit();
          setCurrent(readyData);
          setWritesLocked(false);
          afterRefresh?.();
          return { result, refreshed: true };
        }}
      />;
    }
    await act(async () => root.render(<BootstrapJourney />));
    await waitUntil(() => [...container.querySelectorAll("button")].some((button) => button.textContent?.includes("Set as identity")));
    const select = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Set as identity"));
    expect(select?.disabled).toBe(false);
    await act(async () => select?.click());
    expect(container.textContent).not.toContain("Character editing permission is required to select an image.");
    await act(async () => bootstrapCommit.resolve({ referenceSetRevisionId: referenceSetId }));
    await waitUntil(() => container.textContent?.includes("Identity set. New images will use this portrait") === true);
    const generateHero = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Generate 1 hero image"));
    expect(generateHero, "The next image must be creatable without remounting the studio").toBeDefined();
    expect(generateHero?.disabled).toBe(false);
  });

  it("stays in first-portrait mode and disables generation when authority is allowed but no profile exists", async () => {
    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={data}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () => container.textContent?.includes("First identity portrait") === true,
    );

    expect(container.textContent).toContain(
      "No active text-to-image bootstrap profile is available",
    );
    const generate = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Generate 1 portrait"),
    );
    expect(generate).toBeDefined();
    expect(generate?.disabled).toBe(true);
    expect(container.textContent).not.toContain("Complete visual setup");
    expect(container.textContent).not.toContain("New image");
  });

  it("describes the first portrait as defining identity instead of preserving a lock that does not exist", async () => {
    const bootstrapData = withCharacterWorkspaceDetail(data, {
      visual: {
        ...data.visual,
        imageGenerationEstimates: [{ profileKey: "bootstrap-profile-v1", perItemCostDreamcoins: 17 }],
        identityBootstrap: {
          ...data.visual.identityBootstrap,
          profile: {
            profileKey: "bootstrap-profile-v1",
            profileVersion: 1,
            label: "First portrait profile",
            workflowKey: "bootstrap-workflow",
            workflowVersion: 1,
            orientation: "4:5",
          },
        },
      },
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={bootstrapData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () => container.textContent?.includes("First identity portrait") === true,
    );

    const brief =
      container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label*="creative brief"]',
      )?.value ?? "";
    expect(container.querySelector("#asset-pack-title")?.closest("section")?.textContent).toContain("Estimated cost: 17 DC");
    expect(brief).toContain("define the identity");
    expect(brief).not.toContain("preserving the locked identity");
    const generate = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Generate 1 portrait"),
    );
    expect(generate?.disabled).toBe(false);
    expect(generate?.getAttribute("aria-describedby")).toBeNull();
    expect(
      container.querySelector(`#character-generation-action-${data.character.id}`),
    ).toBeNull();
    expect(
      container.textContent?.match(
        /The generation runtime is checked before any Run is created\./g,
      ),
    ).toHaveLength(1);
  });

  it("does not lock a failed first-portrait intent when runtime preflight created no Run", async () => {
    const actorId = "operator-runtime-preflight";
    const bootstrapData = withCharacterWorkspaceDetail(data, {
      visual: {
        ...data.visual,
        identityBootstrap: {
          ...data.visual.identityBootstrap,
          profile: {
            profileKey: "bootstrap-profile-v1",
            profileVersion: 1,
            label: "First portrait profile",
            workflowKey: "bootstrap-workflow",
            workflowVersion: 1,
            orientation: "4:5",
          },
        },
      },
    });
    adminV2Request.mockImplementation(async (path, options) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
      }
      if (
        path === "/api/v2/admin/creative/runs" &&
        options?.method === "POST"
      ) {
        throw new AdminV2RequestError(
          "The comfyui image-generation runtime is not ready. Restore backend health, refresh the Character workspace, then generate again. No Run was created.",
          503,
          "unavailable",
        );
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          actorId={actorId}
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={bootstrapData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () => container.textContent?.includes("First identity portrait") === true,
    );
    const generate = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Generate 1 portrait"),
    );
    await act(async () => {
      generate?.click();
      await Promise.resolve();
    });
    await waitUntil(
      () => container.textContent?.includes("No Run was created") === true,
    );

    expect(container.textContent).not.toContain(
      "Generation outcome is unknown",
    );
    expect(
      readActiveDurableMutationIntent({
        scope: `character-asset:create:${actorId}:${bootstrapData.character.id}`,
      }),
    ).toBeNull();
  });

  it("opens ready characters in the recurring image library with a new-batch composer", async () => {
    const readyData = withCharacterWorkspaceDetail(data, {
      character: {
        ...data.character,
        id: "character-ready-library",
        name: "Alexa Reeves",
        imageUrl: "/alexa.webp",
      },
      project: {
        ...data.project,
        draftAssetRouteAuthority: {
          status: "current",
          missingPurposes: [],
          stalePurposes: [],
          releaseBlockers: [],
        },
      },
      preview: {
        ...data.preview,
        draft: {
          ...data.preview.draft,
          name: "Alexa Reeves",
          imageUrl: "/alexa.webp",
        },
      },
      visual: {
        ...data.visual,
        activeIdentity: {
          id: "identity-alexa-v1",
          version: 1,
          immutableHash: "identity-alexa-v1-hash",
        },
        identityBootstrap: {
          state: "blocked_existing_authority",
          allowed: false,
          nextIdentityVersion: 2,
          blockers: ["grounded_or_unknown_identity_history_exists"],
          profile: null,
        },
        readiness: { ...data.visual.readiness, ready: true, blockers: [] },
        routeQualifications: [
          routeQualification({
            id: "qualification-alexa",
            generationProfileKey: "profile-alexa",
            sourceVariationAuthority: {
              routeFingerprint: "route-alexa",
              ready: false,
              blocker: "workflow_source_identity_combination_unsupported",
            },
          }),
        ],
      },
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={readyData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () => container.textContent?.includes("New image") === true,
    );

    expect(container.textContent).toContain("Inspect");
    expect(container.textContent).toContain("Settings");
    expect(container.textContent).toContain("Visual identity");
    expect(container.textContent).not.toContain("Image purpose");
    expect(container.textContent).not.toContain("Image purpose filters");
    expect(container.textContent).not.toContain("One image per generation");
    expect(
      container.querySelector('textarea[aria-label="Negative prompt"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('img[alt="Alexa Reeves image 1"]'),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("Adjust the creative brief");
    expect(container.textContent).not.toContain("Review generation route");
    const generate = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Generate 1 portrait"),
    );
    expect(generate?.disabled).toBe(false);
  });

  it.each([
    { purpose: "character_hero", allowed: ["1:1"], version: 1, expected: "1:1" },
    { purpose: "character_chat", allowed: ["1:1"], version: 1, expected: "1:1" },
    { purpose: "character_hero", allowed: ["1:1", "16:9"], version: 1, expected: "16:9" },
    { purpose: "character_chat", allowed: ["1:1", "4:5"], version: 1, expected: "4:5" },
    { purpose: "character_hero", allowed: ["16:9"], version: 2, expected: undefined },
  ] as const)("uses the qualified profile's supported ratio for $purpose ($allowed, profile v$version)", async ({ purpose, allowed, version, expected }) => {
    const pendingCreate = deferred<never>();
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        return pendingCreate.promise;
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });
    const readyData = withCharacterWorkspaceDetail(data, {
      journey: journeyFor(purpose === "character_hero"
        ? ["character_cover"]
        : ["character_cover", "character_hero"]),
      visual: {
        ...data.visual,
        identityBootstrap: {
          ...data.visual.identityBootstrap,
          state: "blocked_existing_authority",
          allowed: false,
        },
        readiness: { ...data.visual.readiness, ready: true, blockers: [] },
        routeQualifications: [routeQualification()],
        identityCalibration: {
          profiles: [{
            profileKey: "profile-reference-v1",
            profileVersion: version,
            label: "Qualified image profile",
            modelId: "redcraft",
            workflowKey: "qwen-image-edit-img2img",
            workflowVersion: 1,
            orientation: allowed[0],
            allowedOrientations: allowed,
            modes: ["image_to_image"],
            recommended: true,
          }],
          blocker: null,
        },
      },
    });
    await act(async () => root.render(
      <CharacterAssetStudio
        commitProjectMutation={async ({ commit }) => ({ result: await commit(), refreshed: true })}
        data={readyData}
        onContinue={() => undefined}
        onProjectReload={async () => undefined}
        permissions={{ read: true, create: true, selectDraft: true }}
      />,
    ));
    const label = purpose === "character_hero" ? "Generate 1 hero image" : "Generate 1 chat image";
    await waitUntil(() => container.textContent?.includes(label) === true);
    const generate = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(label));
    expect(generate?.disabled).toBe(false);
    await act(async () => generate?.click());
    await waitUntil(() => adminV2Request.mock.calls.some(([path, options]) => path === "/api/v2/admin/creative/runs" && options?.method === "POST"));
    const request = adminV2Request.mock.calls.find(([path, options]) => path === "/api/v2/admin/creative/runs" && options?.method === "POST")?.[1]?.body;
    expect(request).toMatchObject({ purpose, profileId: "profile-reference-v1" });
    if (expected === undefined) expect(request).not.toHaveProperty("orientation");
    else expect(request).toHaveProperty("orientation", expected);
    // A vague brief made the identity-edit route return copies of the reference.
    expect((request as { brief: string }).brief).toMatch(/Show exactly one person/);
    expect(container.textContent).toContain(`Aspect ratio: ${expected ?? "Default"}`);
  });

  it("does not claim the generation route is locked when only identity evidence is ready", async () => {
    const routeBlockedData = withCharacterWorkspaceDetail(data, {
      character: {
        ...data.character,
        id: "character-route-blocked",
        imageUrl: "/mira.webp",
      },
      visual: {
        ...data.visual,
        activeIdentity: {
          id: "identity-mira-v1",
          version: 1,
          immutableHash: "identity-mira-v1-hash",
        },
        activeReferenceSet: {
          id: "reference-set-mira-v1",
          revision: 1,
          status: "active",
          references: [
            {
              mediaAssetId: "mira-anchor",
              role: "identity_anchor",
              available: true,
              url: "/mira.webp",
              thumbnailUrl: null,
              qualityScore: null,
              identityScore: null,
            },
          ],
        },
        routeQualifications: [],
        identityBootstrap: {
          state: "blocked_existing_authority",
          allowed: false,
          nextIdentityVersion: 2,
          blockers: ["grounded_or_unknown_identity_history_exists"],
          profile: null,
        },
        readiness: {
          ...data.visual.readiness,
          ready: false,
          blockers: [
            {
              code: "generation_route_unqualified",
              message: "No qualified generation route exists.",
              deepLink:
                "/admin/characters/character-no-bootstrap-route?tab=identity",
            },
          ],
        },
      },
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={routeBlockedData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () => container.textContent?.includes("Image production setup") === true,
    );

    expect(container.textContent).toContain("Visual identity v1");
    expect(container.textContent).toContain("References 1");
    expect(container.textContent).not.toContain(
      "Identity, references, and route are protected",
    );
    expect(container.textContent).toContain("Unavailable");
  });

  it("explains live-portrait enablement and keeps a failed repair beside the action", async () => {
    const repairableData = withCharacterWorkspaceDetail(data, {
      character: {
        ...data.character,
        id: "character-repairable-live-portrait",
        name: "Alexa Reeves",
        imageUrl: "/alexa.webp",
      },
      visual: {
        ...data.visual,
        identityBootstrap: {
          state: "blocked_existing_authority",
          allowed: false,
          nextIdentityVersion: 1,
          blockers: ["live_portrait_available"],
          profile: null,
        },
        readiness: {
          ...data.visual.readiness,
          ready: false,
          blockers: [
            {
              code: "identity_missing",
              message: "No immutable Visual Identity version is pinned.",
              deepLink:
                "/admin/characters/character-no-bootstrap-route?tab=identity",
            },
          ],
        },
        imageReadiness: {
          state: "repairable",
          fingerprint: "repairable-live-portrait-fingerprint",
          repair: {
            kind: "adopt_live_portrait",
            sourceAssetId: "alexa-live-portrait",
          },
        },
      },
    });
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/image-readiness/repair")) {
        throw new Error("Admin authority request failed (500)");
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={repairableData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () => container.textContent?.includes("Use existing portrait") === true,
    );

    const enable = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Use existing portrait"),
    );
    expect(enable).toBeDefined();
    await act(async () => enable?.click());
    await waitUntil(
      () =>
        container.textContent?.includes(
          "Image production preparation could not be confirmed. Refresh the page to check whether it was applied before trying again.",
        ) === true,
    );

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(container.firstElementChild?.firstElementChild).toBe(alert);
    expect(container.textContent).not.toContain(
      "Admin authority request failed (500)",
    );

    // 409 是服务端明确拒绝：说清楚是版本冲突、要刷新，而不是笼统的「请重试」。
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/image-readiness/repair")) {
        throw new AdminV2RequestError("Project version mismatch", 409, "conflict");
      }
      return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
    });
    await act(async () => enable?.click());
    await waitUntil(
      () =>
        container.textContent?.includes(
          "Image production was not enabled because this Character changed elsewhere. Refresh the page and try again.",
        ) === true,
    );
  });

  it("direct-loads and releases an exact committed Run after it falls outside the recent 20", async () => {
    const characterId = "character-committed-run-projection";
    const actorId = "operator-committed-run-projection";
    const runId = "committed-first-portrait-run";
    const scope = `character-asset:create:${actorId}:${characterId}`;
    const intent = beginDurableMutationIntent({
      scope,
      signature: "committed-first-portrait-signature",
      createIdempotencyKey: () => "committed-first-portrait-idempotency-key",
      requestSnapshot: {
        title: "Mira · Primary portrait",
        purpose: "character_cover",
        targetType: "character",
        targetId: characterId,
        profileId: "bootstrap-profile-v1",
        presetIds: [],
        referenceAssetIds: [],
        bootstrapIdentity: true,
        orientation: "4:5",
        count: 4,
        brief: "Define the first reviewed portrait for Mira.",
        consistencyMode: "strict",
        priority: "normal",
        reason: "Create the reviewed first identity anchor",
      },
    });
    updateDurableMutationIntent(intent, {
      status: "committed_projection_pending",
      committedTargetId: runId,
    });
    const run = {
      id: runId,
      purpose: "character_cover",
      target: { type: "character", id: characterId },
      executionOutcome: "succeeded",
      reviewState: "pending",
      counts: {
        total: 2,
        generated: 2,
        reviewed: 0,
        approved: 0,
        placed: 0,
        failed: 0,
      },
      updatedAt: "2026-07-17T12:00:00.000Z",
    };
    const detail = {
      ...run,
      lifecycleState: "active",
      version: 1,
      items: [
        {
          id: "committed-first-portrait-item",
          ordinal: 0,
          status: "generated",
          executionState: "ready",
          version: 1,
          asset: {
            id: "committed-first-portrait-asset",
            url: "/committed-first-portrait.webp",
            thumbnailUrl: "/committed-first-portrait-thumb.webp",
          },
          lineage: {
            generationProfileKey: "bootstrap-profile-v1",
            workflowKey: "bootstrap-workflow",
            requestId: "committed-first-portrait-request",
            providerRequestId: "committed-first-portrait-provider",
          },
        },
        {
          id: "comparison-first-portrait-item",
          ordinal: 1,
          status: "generated",
          executionState: "ready",
          version: 1,
          asset: {
            id: "comparison-first-portrait-asset",
            url: "/comparison-first-portrait.webp",
            thumbnailUrl: "/comparison-first-portrait-thumb.webp",
          },
          lineage: {
            generationProfileKey: "bootstrap-profile-v1",
            workflowKey: "bootstrap-workflow",
            requestId: "comparison-first-portrait-request",
            providerRequestId: "comparison-first-portrait-provider",
          },
        },
      ],
    };
    const recentRuns = Array.from({ length: 20 }, (_, index) => ({
      ...run,
      id: `newer-first-portrait-run-${index}`,
      updatedAt: `2026-07-${String(17 - Math.floor(index / 2)).padStart(2, "0")}T13:00:00.000Z`,
    }));
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return {
          items: recentRuns,
          pageInfo: { endCursor: "next-page", hasNextPage: true },
        };
      }
      if (path === `/api/v2/admin/creative/runs/${runId}`) {
        return detail;
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    const committedData = withCharacterWorkspaceDetail(data, {
      character: { ...data.character, id: characterId },
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          actorId={actorId}
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={committedData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () => container.textContent?.includes("Candidate 1") === true,
    );

    expect(readActiveDurableMutationIntent({ scope })).toBeNull();
    expect(container.textContent).not.toContain("Created Run receipt");
    expect(adminV2Request).toHaveBeenCalledWith(
      `/api/v2/admin/creative/runs/${runId}`,
      expect.objectContaining({ schema: expect.anything() }),
    );
    const selectCandidate = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (button) => button.getAttribute("aria-label") === "View candidate 1",
    );
    expect(selectCandidate?.disabled).toBe(false);

    const compareCandidate = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (button) =>
        button.getAttribute("aria-label") ===
        "Compare candidate 2 with current candidate",
    );
    expect(compareCandidate?.disabled).toBe(false);
    await act(async () => compareCandidate?.click());
    expect(container.textContent).toContain("Two-candidate comparison");
    expect(container.textContent).toContain(
      "Compare the current decision without changing authority",
    );
    expect(container.textContent).toContain("Make current");
  });

  // SPEC: 「已提交的 Run 还读不到」和「随便哪条 Run 读失败」是两件事，必须走两个出口。
  // INTENT: 前者只是投影还没跟上，运营台该看到「重试校验即可」的旁注；把它渲染成红色错误
  //         会让人以为生成失败，转头去点第二次生成——那正是幂等键要防的重复 Run。
  it("keeps a failed committed-Run projection in the retry notice instead of the error exit", async () => {
    const characterId = "character-committed-run-unavailable";
    const actorId = "operator-committed-run-unavailable";
    const runId = "committed-run-awaiting-projection";
    const scope = `character-asset:create:${actorId}:${characterId}`;
    const intent = beginDurableMutationIntent({
      scope,
      signature: "committed-run-awaiting-signature",
      createIdempotencyKey: () => "committed-run-awaiting-key",
      requestSnapshot: {
        title: "Mira · Primary portrait",
        purpose: "character_cover",
        targetType: "character",
        targetId: characterId,
        profileId: "bootstrap-profile-v1",
        presetIds: [],
        referenceAssetIds: [],
        bootstrapIdentity: true,
        orientation: "4:5",
        count: 4,
        brief: "Define the first reviewed portrait for Mira.",
        consistencyMode: "strict",
        priority: "normal",
        reason: "Create the reviewed first identity anchor",
      },
    });
    updateDurableMutationIntent(intent, {
      status: "committed_projection_pending",
      committedTargetId: runId,
    });
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
      }
      if (path === `/api/v2/admin/creative/runs/${runId}`) {
        throw new Error("projection replica unavailable");
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          actorId={actorId}
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={withCharacterWorkspaceDetail(data, {
            character: { ...data.character, id: characterId },
          })}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () =>
        container.textContent?.includes(
          "The committed Run projection is still unavailable",
        ) === true,
    );

    expect(container.textContent).toContain("projection replica unavailable");
    expect(container.textContent).toContain(
      "Verification can be retried without another create request",
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("routes a Run projection failure with nothing committed to the error exit", async () => {
    const pinnedRunId = "draft-pinned-run-unavailable";
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
      }
      if (path === `/api/v2/admin/creative/runs/${pinnedRunId}`) {
        throw new Error("Creative Run projection is temporarily unreadable");
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={withCharacterWorkspaceDetail(data, {
            project: {
              ...data.project,
              draftAssetSelections: {
                character_cover: {
                  assetId: "pinned-asset",
                  runId: pinnedRunId,
                  itemId: "pinned-item",
                  reviewDecisionId: "pinned-review",
                  generationJobId: "pinned-job",
                },
              },
            },
          })}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(() => container.querySelector('[role="alert"]') !== null);

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Creative Run projection is temporarily unreadable",
    );
    expect(container.textContent).not.toContain(
      "The committed Run projection is still unavailable",
    );
  });

  it("keeps a committed Run receipt locked when the detail belongs to another Character", async () => {
    const characterId = "character-locked-run-projection";
    const actorId = "operator-locked-run-projection";
    const runId = "wrong-character-first-portrait-run";
    const scope = `character-asset:create:${actorId}:${characterId}`;
    const intent = beginDurableMutationIntent({
      scope,
      signature: "wrong-character-first-portrait-signature",
      createIdempotencyKey: () => "wrong-character-first-portrait-key",
      requestSnapshot: {
        title: "Mira · Primary portrait",
        purpose: "character_cover",
        targetType: "character",
        targetId: characterId,
        profileId: "bootstrap-profile-v1",
        presetIds: [],
        referenceAssetIds: [],
        bootstrapIdentity: true,
        orientation: "4:5",
        count: 4,
        brief: "Define the first reviewed portrait for Mira.",
        consistencyMode: "strict",
        priority: "normal",
        reason: "Create the reviewed first identity anchor",
      },
    });
    updateDurableMutationIntent(intent, {
      status: "committed_projection_pending",
      committedTargetId: runId,
    });
    const run = {
      id: runId,
      purpose: "character_cover",
      target: { type: "character", id: "another-character" },
      executionOutcome: "succeeded",
      reviewState: "pending",
      counts: {
        total: 0,
        generated: 0,
        reviewed: 0,
        approved: 0,
        placed: 0,
        failed: 0,
      },
      updatedAt: "2026-07-17T12:00:00.000Z",
    };
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return {
          items: [run],
          pageInfo: { endCursor: null, hasNextPage: false },
        };
      }
      if (path === `/api/v2/admin/creative/runs/${runId}`) {
        return {
          ...run,
          lifecycleState: "active",
          version: 1,
          items: [],
        };
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    const committedData = withCharacterWorkspaceDetail(data, {
      character: { ...data.character, id: characterId },
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          actorId={actorId}
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={committedData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () =>
        container.textContent?.includes(
          "does not match this Character and image purpose",
        ) === true,
    );

    expect(readActiveDurableMutationIntent({ scope })).toMatchObject({
      status: "committed_projection_pending",
      committedTargetId: runId,
    });
    expect(container.textContent).toContain("Created Run receipt");
    expect(
      container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label*="creative brief"]',
      )?.disabled,
    ).toBe(true);
  });

  it("disables More like from projected profile authority and enables it only for the complete positive route", async () => {
    const runId = "source-variation-run";
    const runSummary = {
      id: runId,
      purpose: "character_cover",
      executionOutcome: "succeeded",
      reviewState: "approved",
      counts: {
        total: 1,
        generated: 1,
        reviewed: 1,
        approved: 1,
        placed: 0,
        failed: 0,
      },
      updatedAt: "2026-07-16T12:00:00.000Z",
    };
    const runDetail = {
      ...runSummary,
      version: 2,
      items: [
        {
          id: "source-variation-item",
          ordinal: 0,
          status: "approved",
          version: 1,
          asset: {
            id: "source-variation-asset",
            url: "/source-variation.webp",
            thumbnailUrl: "/source-variation-thumb.webp",
          },
          review: {
            id: "source-variation-review",
            supersedesDecisionId: null,
            decision: "approved",
            identityConsistency: "passed",
            score: 96,
            quality: {
              artifactFree: true,
              singleSubject: true,
              intentMatch: true,
              noVisibleText: true,
            },
            reason: "Visible evidence passed",
          },
          lineage: {
            generationProfileKey: "profile-source-v1",
            workflowKey: "source-identity-workflow",
            requestId: "request-source-v1",
            providerRequestId: "provider-source-v1",
          },
        },
      ],
    };
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return {
          items: [runSummary],
          pageInfo: { endCursor: null, hasNextPage: false },
        };
      }
      if (path === `/api/v2/admin/creative/runs/${runId}`) {
        return runDetail;
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    // INTENT: 只写这一屏用得上的那几块；videoSources / routeEvaluation 由 base 补齐，
    //         所以标成 Partial 再交给 withCharacterWorkspaceDetail 深合并。
    const readyVisual: Partial<CharacterWorkspaceDetail["visual"]> = {
      activeIdentity: {
        id: "identity-source-v1",
        version: 1,
        status: "active",
        style: "realistic",
        identityPrompt: "Stable Mira identity",
        negativeIdentityPrompt: null,
        traits: { face: {}, hair: {}, body: {}, signature: {}, style: {} },
        immutableHash: "identity-source-hash",
        evidenceState: "reviewed_bootstrap",
        defaultSeed: null,
        anchorAssetIds: [],
        createdFrom: "mounted-test",
        createdAt: "2026-07-16T12:00:00.000Z",
      },
      anchors: [],
      references: [],
      activeReferenceSet: {
        id: "reference-set-source-v1",
        revision: 1,
        status: "active",
        selectorVersion: "mounted-source-v1",
        snapshotHash: "reference-source-hash",
        createdFrom: "mounted-test",
        createdAt: "2026-07-16T12:00:00.000Z",
        references: [
          {
            mediaAssetId: "anchor-source-v1",
            role: "identity_anchor",
            available: true,
            url: "/anchor-source.webp",
            thumbnailUrl: null,
            qualityScore: 96,
            identityScore: 0.98,
          },
        ],
      },
      routeQualifications: [
        {
          id: "qualification-source-v1",
          routeFingerprint: "route-source-v1",
          generationProfileKey: "profile-source-v1",
          generationProfileVersion: 1,
          workflowKey: "source-identity-workflow",
          workflowVersion: 1,
          style: "realistic",
          matrixKey: "matrix-source-v1",
          sampleCount: 40,
          passCount: 40,
          identityMatch: 0.98,
          result: "qualified",
          evidence: {},
          policyVersion: "character-release-policy-v2",
          evaluatedAt: "2026-07-16T12:00:00.000Z",
          expiresAt: null,
          stale: false,
          identityContract: {
            maxReferences: 2,
            acceptedRoles: ["identity_anchor", "source_image"],
            supportsLookReference: false,
            supportsSourceImageWithIdentity: true,
          },
          profileCapabilities: {
            referenceImages: true,
            initImage: false,
          },
          sourceVariationAuthority: {
            routeFingerprint: "route-source-v1",
            ready: false,
            blocker: "profile_init_image_unsupported",
          },
        },
      ],
      identityBootstrap: {
        state: "blocked_existing_authority",
        allowed: false,
        nextIdentityVersion: 2,
        blockers: ["grounded_or_unknown_identity_history_exists"],
        profile: null,
      },
      readiness: {
        ready: true,
        qualificationPolicyVersion: "character-release-policy-v2",
        blockers: [],
        productionDeepLink: "/admin/characters/character-source-v1?tab=assets",
      },
    };
    const blockedData = withCharacterWorkspaceDetail(data, {
      character: { ...data.character, id: "character-source-v1" },
      visual: readyVisual,
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={blockedData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(
      () => container.querySelector('[aria-label="View candidate 1"]') !== null,
    );
    const openCandidate = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (button) => button.getAttribute("aria-label") === "View candidate 1",
    );
    await act(async () => openCandidate?.click());
    await waitUntil(
      () => container.textContent?.includes("More like this") === true,
    );

    const blockedButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("More like this"),
    );
    expect(blockedButton?.disabled).toBe(true);
    expect(container.textContent).toContain(
      "active model profile cannot use the selected image as an init image",
    );
    expect(container.textContent).toContain("Review generation route");

    const supportedData = withCharacterWorkspaceDetail(blockedData, {
      visual: {
        ...readyVisual,
        routeQualifications: (readyVisual.routeQualifications ?? []).map(
          (route) => ({
            ...route,
            profileCapabilities: {
              referenceImages: true,
              initImage: true,
            },
            sourceVariationAuthority: {
              routeFingerprint: route.routeFingerprint,
              ready: true,
              blocker: null,
            },
          }),
        ),
      },
    });
    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={supportedData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(() => {
      const button = [...container.querySelectorAll("button")].find(
        (candidate) => candidate.textContent?.includes("More like this"),
      );
      return button?.disabled === false;
    });
    const supportedButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("More like this"),
    );
    expect(supportedButton?.disabled).toBe(false);
  });

  it("offers one bounded regeneration path for a preserved pack pinned to the previous route", async () => {
    const stalePackData = withCharacterWorkspaceDetail(data, {
      character: { ...data.character, id: "character-stale-pack" },
      project: {
        ...data.project,
        draftImageAssetId: "cover-q1",
        draftAssetPack: {
          character_cover: "cover-q1",
          character_hero: "hero-q1",
          character_chat: "chat-q1",
        },
        draftAssetSelections: {
          character_cover: {
            assetId: "cover-q1",
            runId: "run-cover-q1",
            itemId: "item-cover-q1",
            reviewDecisionId: "review-cover-q1",
            generationJobId: "job-cover-q1",
            bootstrapIdentity: false,
            generationRouteFingerprint: "route-q1",
            routeCurrent: false,
          },
          character_hero: {
            assetId: "hero-q1",
            runId: "run-hero-q1",
            itemId: "item-hero-q1",
            reviewDecisionId: "review-hero-q1",
            generationJobId: "job-hero-q1",
            bootstrapIdentity: false,
            generationRouteFingerprint: "route-q1",
            routeCurrent: false,
          },
          character_chat: {
            assetId: "chat-q1",
            runId: "run-chat-q1",
            itemId: "item-chat-q1",
            reviewDecisionId: "review-chat-q1",
            generationJobId: "job-chat-q1",
            bootstrapIdentity: false,
            generationRouteFingerprint: "route-q1",
            routeCurrent: false,
          },
        },
        draftAssetRouteAuthority: {
          status: "stale",
          currentRouteFingerprint: "route-q2",
          stalePurposes: [
            "character_cover",
            "character_hero",
            "character_chat",
          ],
          recoveryPurpose: "character_cover",
        },
      },
      visual: {
        ...data.visual,
        activeIdentity: {
          id: "identity-1",
          version: 1,
          status: "active",
          style: "realistic",
          identityPrompt: "Mira with a stable recognizable identity",
          negativeIdentityPrompt: "identity drift",
          traits: {
            face: { identity: "Mira" },
            hair: {},
            body: {},
            signature: {},
            style: {},
          },
          immutableHash: "identity-hash",
          evidenceState: "reviewed_bootstrap",
          defaultSeed: "mira-seed",
          createdFrom: "mounted-test",
          createdAt: "2026-07-16T12:00:00.000Z",
        },
        anchors: [
          {
            mediaAssetId: "anchor-1",
            role: "identity_anchor",
            available: true,
            url: "/anchor.webp",
            thumbnailUrl: "/anchor-thumb.webp",
            qualityScore: 95,
            identityScore: 0.98,
          },
        ],
        references: [],
        activeReferenceSet: {
          id: "reference-set-1",
          revision: 1,
          status: "active",
          selectorVersion: "mounted-test-v1",
          snapshotHash: "reference-hash",
          createdFrom: "mounted-test",
          createdAt: "2026-07-16T12:00:00.000Z",
          references: [
            {
              mediaAssetId: "anchor-1",
              role: "identity_anchor",
              available: true,
              url: "/anchor.webp",
              thumbnailUrl: "/anchor-thumb.webp",
              qualityScore: 95,
              identityScore: 0.98,
            },
          ],
        },
        routeQualifications: [
          {
            id: "qualification-q2",
            routeFingerprint: "route-q2",
            generationProfileKey: "profile-q2",
            generationProfileVersion: 2,
            workflowKey: "qwen-image-edit-img2img",
            workflowVersion: 1,
            style: "realistic",
            matrixKey: "mounted-matrix-q2",
            sampleCount: 40,
            passCount: 40,
            identityMatch: 0.99,
            result: "qualified",
            evidence: {},
            policyVersion: "character-release-policy-v2",
            evaluatedAt: "2026-07-16T13:00:00.000Z",
            expiresAt: null,
            stale: false,
            identityContract: {
              maxReferences: 1,
              acceptedRoles: ["identity_anchor"],
              supportsLookReference: false,
              supportsSourceImageWithIdentity: false,
            },
          },
        ],
        identityBootstrap: {
          state: "blocked_existing_authority",
          allowed: false,
          nextIdentityVersion: 2,
          blockers: ["grounded_or_unknown_identity_history_exists"],
          profile: null,
        },
        readiness: { ...data.visual.readiness, ready: true, blockers: [] },
      },
    });
    adminV2Request.mockImplementation(async (path, options) => {
      if (
        path === "/api/v2/admin/creative/runs" &&
        options?.method === "POST"
      ) {
        return { batch: { id: "run-cover-q2" }, replayed: false };
      }
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
      }
      if (path === "/api/v2/admin/creative/runs/run-cover-q2") {
        return {
          id: "run-cover-q2",
          purpose: "character_cover",
          executionOutcome: "running",
          reviewState: "pending",
          counts: { total: 6, generated: 0, approved: 0 },
          updatedAt: "2026-07-16T13:00:00.000Z",
          version: 1,
          items: [],
        };
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={stalePackData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    // 按钮必须点名它要重跑哪一张：它只发一条 Run（recoveryPurpose），但旁边写着
    // 「N selected assets…」，泛化的 "Regenerate under current route" 会被读成整包重跑。
    await waitUntil(
      () =>
        container.textContent?.includes("Regenerate Primary portrait") === true,
    );
    expect(container.textContent).toContain(
      "remain in history but cannot be published",
    );
    expect(container.textContent).toContain("New image");
    expect(container.textContent).not.toContain(
      "Regenerate under current route",
    );

    const negativePrompt = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Negative prompt"]',
    );
    expect(negativePrompt).not.toBeNull();
    await act(async () => {
      setTextAreaValue(
        negativePrompt!,
        "cropped hands, duplicated jewelry, visible text",
      );
    });

    const regenerate = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Regenerate Primary portrait"),
    );
    await act(async () => {
      regenerate?.click();
      await Promise.resolve();
    });
    await waitUntil(() =>
      adminV2Request.mock.calls.some(
        ([path, options]) =>
          path === "/api/v2/admin/creative/runs" && options?.method === "POST",
      ),
    );
    const createCall = adminV2Request.mock.calls.find(
      ([path, options]) =>
        path === "/api/v2/admin/creative/runs" && options?.method === "POST",
    );
    expect(createCall?.[1]).toMatchObject({
      body: {
        count: 1,
        purpose: "character_cover",
        profileId: "profile-q2",
        targetId: "character-stale-pack",
        negativePrompt: "cropped hands, duplicated jewelry, visible text",
      },
    });
    expect(stalePackData.project.draftAssetPack).toEqual({
      character_cover: "cover-q1",
      character_hero: "hero-q1",
      character_chat: "chat-q1",
    });
  });

  it("finds active work outside the first history page, paginates history, and blocks duplicate creation", async () => {
    vi.useFakeTimers();
    const runningRun = {
      id: "running-run",
      purpose: "character_cover",
      executionOutcome: "running",
      reviewState: "pending",
      counts: { total: 1, generated: 0, approved: 0 },
      updatedAt: "2026-07-16T12:00:00.000Z",
    };
    const runningDetail = { ...runningRun, version: 1, items: [] };
    const historical = { ...runningDetail, id: "historical-run", executionOutcome: "succeeded" };
    let finished = false;
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") return { batch: { id: "new-run" }, replayed: false };
      if (path.includes("/api/v2/admin/creative/runs?")) {
        const query = new URL(path, "http://admin.test").searchParams;
        expect(query.get("purpose")).toBe("character_cover");
        if (query.has("executionOutcome")) return {
          items: query.get("executionOutcome") === "running" && !finished ? [runningRun] : [],
          pageInfo: { endCursor: null, hasNextPage: false },
        };
        return query.has("cursor") ? {
          items: [{ ...historical, id: "older-history-page" }],
          pageInfo: { endCursor: null, hasNextPage: false },
        } : {
          items: Array.from({ length: 20 }, (_, index) => ({ ...historical, id: index === 0 ? historical.id : `history-${index}` })),
          pageInfo: { endCursor: "history-next", hasNextPage: true },
        };
      }
      if (path.endsWith("/historical-run")) return historical;
      if (path.endsWith("/running-run")) return finished ? { ...runningDetail, executionOutcome: "succeeded" } : runningDetail;
      if (path.endsWith("/new-run")) return { ...runningDetail, id: "new-run", target: { type: "character", id: "character-ready" } };
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    const normalData = withCharacterWorkspaceDetail(data, {
      character: { ...data.character, id: "character-ready" },
      visual: {
        ...data.visual,
        activeIdentity: {
          id: "identity-1",
          version: 1,
          status: "active",
          style: "realistic",
          identityPrompt: "Mira with a stable recognizable identity",
          negativeIdentityPrompt: "identity drift",
          traits: {
            face: { identity: "Mira" },
            hair: {},
            body: {},
            signature: {},
            style: {},
          },
          immutableHash: "identity-hash",
          evidenceState: "reviewed_bootstrap",
          defaultSeed: "mira-seed",
          createdFrom: "mounted-test",
          createdAt: "2026-07-16T12:00:00.000Z",
        },
        anchors: [
          {
            mediaAssetId: "anchor-1",
            role: "identity_anchor",
            available: true,
            url: "/anchor.webp",
            thumbnailUrl: "/anchor-thumb.webp",
            qualityScore: 95,
            identityScore: 0.98,
          },
        ],
        references: [],
        activeReferenceSet: {
          id: "reference-set-1",
          revision: 1,
          status: "active",
          selectorVersion: "mounted-test-v1",
          snapshotHash: "reference-hash",
          createdFrom: "mounted-test",
          createdAt: "2026-07-16T12:00:00.000Z",
          references: [
            {
              mediaAssetId: "anchor-1",
              role: "identity_anchor",
              available: true,
              url: "/anchor.webp",
              thumbnailUrl: "/anchor-thumb.webp",
              qualityScore: 95,
              identityScore: 0.98,
            },
          ],
        },
        routeQualifications: [
          {
            id: "qualification-1",
            routeFingerprint: "route-fingerprint",
            generationProfileKey: "profile-reference-v1",
            generationProfileVersion: 1,
            workflowKey: "qwen-image-edit-img2img",
            workflowVersion: 1,
            style: "realistic",
            matrixKey: "mounted-matrix",
            sampleCount: 40,
            passCount: 40,
            identityMatch: 0.97,
            result: "qualified",
            evidence: {},
            policyVersion: "character-release-policy-v2",
            evaluatedAt: "2026-07-16T12:00:00.000Z",
            expiresAt: null,
            stale: false,
            identityContract: {
              maxReferences: 1,
              acceptedRoles: ["identity_anchor"],
              supportsLookReference: false,
              supportsSourceImageWithIdentity: false,
            },
          },
        ],
        identityBootstrap: {
          state: "blocked_existing_authority",
          allowed: false,
          nextIdentityVersion: 2,
          blockers: ["grounded_or_unknown_identity_history_exists"],
          profile: null,
        },
        readiness: { ...data.visual.readiness, ready: true, blockers: [] },
      },
    });

    await act(async () => {
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={normalData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const pending = () => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Image request in progress"));
    expect(pending()?.disabled).toBe(true);
    await act(async () => pending()?.click());
    const history = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("historical-run"));
    await act(async () => { history?.click(); await vi.advanceTimersByTimeAsync(0); });
    expect(pending()?.disabled).toBe(true);
    await act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent === "Load more")?.click());
    expect(container.textContent).toContain("older-history-page");
    expect(adminV2Request.mock.calls.some(([path]) => path.includes("cursor=history-next"))).toBe(true);
    await act(async () => pending()?.click());
    expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    finished = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(container.textContent).toContain("older-history-page");
    const generate = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Generate 1 portrait"));
    expect(generate?.disabled).toBe(false);
    await act(async () => { generate?.click(); await vi.advanceTimersByTimeAsync(0); });
    expect(adminV2Request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
  });

  it("direct-loads the exact draft-pinned Run after it falls outside the recent 20", async () => {
    const pinnedRunId = "draft-pinned-run-older-than-page";
    const recentRuns = Array.from({ length: 20 }, (_, index) => ({
      id: `recent-run-${index}`,
      purpose: "character_cover",
      executionOutcome: "succeeded",
      reviewState: "approved",
      counts: {
        total: 1,
        generated: 1,
        reviewed: 1,
        approved: 1,
        placed: 0,
        failed: 0,
      },
      updatedAt: `2026-07-${String(16 - Math.floor(index / 2)).padStart(2, "0")}T12:00:00.000Z`,
    }));
    const pinnedDetail = {
      id: pinnedRunId,
      purpose: "character_cover",
      executionOutcome: "succeeded",
      reviewState: "approved",
      counts: {
        total: 1,
        generated: 1,
        reviewed: 1,
        approved: 1,
        placed: 0,
        failed: 0,
      },
      updatedAt: "2026-06-01T12:00:00.000Z",
      items: [],
    };
    adminV2Request.mockImplementation(async (path) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return {
          items: recentRuns,
          pageInfo: { endCursor: "next-page", hasNextPage: true },
        };
      }
      if (path === `/api/v2/admin/creative/runs/${pinnedRunId}`)
        return pinnedDetail;
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    const pinnedData = withCharacterWorkspaceDetail(data, {
      project: {
        ...data.project,
        draftImageAssetId: "pinned-asset",
        draftAssetPack: { character_cover: "pinned-asset" },
        draftAssetSelections: {
          character_cover: {
            assetId: "pinned-asset",
            runId: pinnedRunId,
            itemId: "pinned-item",
            reviewDecisionId: "pinned-review",
            generationJobId: "pinned-job",
          },
        },
      },
    });

    await act(async () =>
      root.render(
        <CharacterAssetStudio
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={pinnedData}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      ),
    );
    await waitUntil(() =>
      adminV2Request.mock.calls.some(
        ([path]) => path === `/api/v2/admin/creative/runs/${pinnedRunId}`,
      ),
    );
    await waitUntil(
      () => container.textContent?.includes("Selected in draft") === true,
    );

    expect(adminV2Request).toHaveBeenCalledWith(
      `/api/v2/admin/creative/runs/${pinnedRunId}`,
      expect.objectContaining({ schema: expect.anything() }),
    );
    expect(container.textContent).toContain(pinnedRunId);
  });

  it.each([false, true])("restores the frozen Hero form in another instance and refreshes the original instance after its late failure (readback fails: %s)", async (readbackFails) => {
    const readyData = withCharacterWorkspaceDetail(data, {
      journey: journeyFor(["character_cover"]),
      project: { draftImageAssetId: "portrait-asset", draftAssetPack: { character_cover: "portrait-asset" } },
      visual: {
        activeIdentity: { id: "shared-identity", version: 1, immutableHash: "identity-hash" },
        identityCalibration: { blocker: null, profiles: [{
          profileKey: "profile-reference-v1", profileVersion: 1, label: "Identity route",
          modelId: "qwen-image-edit", workflowKey: "qwen-image-edit-img2img", workflowVersion: 1,
          orientation: "4:5", allowedOrientations: ["4:5", "16:9"], modes: ["image_to_image"], recommended: true,
        }] },
        activeReferenceSet: {
          id: "shared-references",
          references: [{ mediaAssetId: "portrait-asset", role: "primary_face", available: true, url: "/portrait.png", thumbnailUrl: null, qualityScore: null, identityScore: null }],
        },
        routeQualifications: [routeQualification()],
        identityBootstrap: { allowed: false, state: "blocked_existing_authority" },
        readiness: { ready: true, blockers: [] },
      },
    });
    const brief = "Full-body portrait alone in a quiet museum, soft skylight and marble walls.";
    const negativePrompt = "No apartment, no extra people, no text";
    const running = {
      id: "shared-hero-run", purpose: "character_hero", lifecycleState: "active",
      target: { type: "character", id: data.character.id }, version: 1,
      executionOutcome: "running", reviewState: "not_ready",
      counts: { total: 1, generated: 0, reviewed: 0, approved: 0, placed: 0, failed: 0 },
      updatedAt: "2026-10-25T14:05:24.370Z",
      items: [{ id: "shared-hero-item", ordinal: 0, version: 1, status: "running", executionState: "generating", asset: null, review: null, lineage: { requestId: "shared-hero-job" } }],
    };
    const historical = { ...running, id: "old-hero-run", executionOutcome: "failed", items: [] };
    const creates: Array<{ key: string | undefined; body: unknown }> = [];
    let failFirst!: () => void;
    let failReadback = false;
    adminV2Request.mockImplementation(async (path, options) => {
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        creates.push({ key: options.idempotencyKey, body: options.body });
        if (creates.length === 1) return new Promise((_resolve, reject) => {
          failFirst = () => reject(new TypeError("First response lost after the other instance verified its Run"));
        });
        return { batch: { id: running.id }, replayed: true };
      }
      if (path.includes("/api/v2/admin/creative/runs?")) {
        if (failReadback) throw new Error("Current image list unavailable");
        const outcome = new URL(path, "https://admin.test").searchParams.get("executionOutcome");
        return {
          items: outcome ? outcome === "running" && creates.length ? [running] : [] : creates.length ? [running, historical] : [historical],
          pageInfo: { endCursor: null, hasNextPage: false },
        };
      }
      if (path.endsWith(`/${running.id}`)) return running;
      if (path.endsWith(`/${historical.id}`)) return historical;
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    const otherContainer = document.createElement("div");
    document.body.append(otherContainer);
    const otherRoot = createRoot(otherContainer);
    const button = (host: HTMLElement, label: string) => [...host.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
    const render = (target: Root) => target.render(<CharacterAssetStudio
      actorId="operator-shared-hero" data={readyData}
      permissions={{ read: true, create: true, selectDraft: true }}
      onContinue={() => undefined} onProjectReload={async () => undefined}
      commitProjectMutation={async ({ commit }) => ({ result: await commit(), refreshed: true })}
    />);
    try {
      await act(async () => render(root));
      await waitUntil(() => button(container, "Generate 1 hero image")?.disabled === false);
      await act(async () => {
        setTextAreaValue(container.querySelector<HTMLTextAreaElement>('textarea[aria-label*="creative brief"]')!, brief);
        setTextAreaValue(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Negative prompt"]')!, negativePrompt);
      });
      await act(async () => button(container, "Generate 1 hero image")!.click());
      await waitUntil(() => creates.length === 1);
      await act(async () => render(otherRoot));
      await waitUntil(() => button(otherContainer, "Resume generation")?.disabled === false);
      const restoredBrief = otherContainer.querySelector<HTMLTextAreaElement>('textarea[aria-label*="creative brief"]')!;
      expect.soft(restoredBrief.value).toBe(brief);
      expect.soft(restoredBrief.disabled).toBe(true);
      expect.soft(otherContainer.querySelector<HTMLTextAreaElement>('textarea[aria-label="Negative prompt"]')?.value).toBe(negativePrompt);
      await act(async () => button(otherContainer, "Resume generation")!.click());
      const scope = `character-asset:create:operator-shared-hero:${data.character.id}`;
      await waitUntil(() => readActiveDurableMutationIntent({ scope }) === null);
      expect(creates).toHaveLength(2);
      expect(creates[1]).toEqual(creates[0]);
      expect(button(otherContainer, "Image request in progress")?.disabled).toBe(true);
      failReadback = readbackFails;
      await act(async () => failFirst());
      if (readbackFails) {
        await waitUntil(() => button(container, "Refresh")?.disabled === false);
        expect.soft(button(container, "Generate 1 hero image")?.disabled).toBe(true);
        expect.soft(container.textContent).toContain("Current image list unavailable");
        failReadback = false;
        await act(async () => button(container, "Refresh")!.click());
      }
      await waitUntil(() => button(container, "Image request in progress") !== undefined);
      expect.soft(button(container, "Image request in progress")?.disabled).toBe(true);
      expect.soft(button(container, "Generate 1 hero image")).toBeUndefined();
      expect.soft(container.textContent).toContain(running.id);
      expect(readActiveDurableMutationIntent({ scope })).toBeNull();
      expect(creates).toHaveLength(2);
    } finally {
      await act(async () => otherRoot.unmount());
      otherContainer.remove();
    }
  });

  it("recovers lost first-portrait creation with the exact actor-scoped request and verifies by GET only", async () => {
    const bootstrapData = withCharacterWorkspaceDetail(data, {
      character: {
        ...data.character,
        id: "character-create-recovery",
      },
      visual: {
        ...data.visual,
        identityBootstrap: {
          ...data.visual.identityBootstrap,
          profile: {
            profileKey: "bootstrap-profile-v1",
            profileVersion: 1,
            label: "First portrait profile",
            workflowKey: "bootstrap-workflow",
            workflowVersion: 1,
            orientation: "4:5",
          },
        },
      },
    });
    const createKeys: string[] = [];
    const createBodies: unknown[] = [];
    let createPosts = 0;
    let projectionReads = 0;
    adminV2Request.mockImplementation(async (path, options) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return {
          items: [],
          pageInfo: { endCursor: null, hasNextPage: false },
        };
      }
      if (
        path === "/api/v2/admin/creative/runs" &&
        options?.method === "POST"
      ) {
        createPosts += 1;
        createKeys.push(options.idempotencyKey ?? "");
        createBodies.push(options.body);
        if (createPosts === 1) {
          throw new TypeError("Response ended after server commit");
        }
        return {
          batch: { id: "recovered-first-portrait-run" },
          replayed: true,
        };
      }
      if (path === "/api/v2/admin/creative/runs/recovered-first-portrait-run") {
        projectionReads += 1;
        throw new Error("projection replica unavailable");
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    const renderForActor = async (actorId: string) => {
      await act(async () => {
        root.render(
          <CharacterAssetStudio
            actorId={actorId}
            commitProjectMutation={async ({ commit }) => ({
              result: await commit(),
              refreshed: true,
            })}
            data={bootstrapData}
            onContinue={() => undefined}
            onProjectReload={async () => undefined}
            permissions={{
              read: true,
              create: true,
              selectDraft: true,
            }}
          />,
        );
      });
      await waitUntil(
        () =>
          container.textContent?.includes("Loading character assets") === false,
      );
    };
    const findButton = (label: string) =>
      [...container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes(label),
      );

    await renderForActor("operator-a");
    expect(findButton("Generate 1 portrait")?.disabled).toBe(false);
    await act(async () => {
      findButton("Generate 1 portrait")?.click();
      await Promise.resolve();
    });
    expect(createPosts).toBe(1);
    expect(createKeys[0]).toBeTruthy();
    expect(container.textContent).toContain("Generation outcome is unknown");
    expect(findButton("Resume generation")).toBeDefined();

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderForActor("operator-a");
    expect(findButton("Resume generation")).toBeDefined();
    expect(
      container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label*="creative brief"]',
      )?.disabled,
    ).toBe(true);

    await act(async () => {
      findButton("Resume generation")?.click();
      await Promise.resolve();
    });
    await waitUntil(
      () => container.textContent?.includes("Created Run receipt") === true,
    );
    expect(createPosts).toBe(2);
    expect(createKeys[1]).toBe(createKeys[0]);
    expect(createBodies[1]).toEqual(createBodies[0]);
    // The durable receipt may render before the effect starts its exact Run read.
    await waitUntil(() => projectionReads === 1);
    expect(projectionReads).toBe(1);
    expect(findButton("Verify created Run")).toBeDefined();

    await act(async () => {
      findButton("Verify created Run")?.click();
      await Promise.resolve();
    });
    await waitUntil(() => projectionReads === 2);
    expect(createPosts).toBe(2);
    expect(container.textContent).toContain(
      "Verification can be retried without another create request",
    );

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderForActor("operator-b");
    expect(findButton("Resume generation")).toBeUndefined();
    expect(findButton("Verify created Run")).toBeUndefined();
    expect(findButton("Generate 1 portrait")).toBeDefined();
    expect(createPosts).toBe(2);
  });

  it("keeps an unknown first-portrait intent after a forbidden replay and recovers it through its server receipt", async () => {
    const bootstrapData = withCharacterWorkspaceDetail(data, {
      visual: {
        identityBootstrap: {
          ...data.visual.identityBootstrap,
          profile: {
            profileKey: "bootstrap-profile-v1",
            profileVersion: 1,
            label: "First portrait profile",
            workflowKey: "bootstrap-workflow",
            workflowVersion: 1,
            orientation: "4:5",
          },
        },
      },
    });
    const scope = `character-asset:create:operator-replay:${bootstrapData.character.id}`;
    const creates: Array<{ key: string; body: unknown }> = [];
    const reconciles: string[] = [];
    let detailReads = 0;
    adminV2Request.mockImplementation(async (path, options) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
      }
      if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") {
        creates.push({ key: options.idempotencyKey ?? "", body: options.body });
        if (creates.length === 1) throw new TypeError("Response ended after server commit");
        throw new AdminV2RequestError("Permission expired before replay", 403, "forbidden");
      }
      if (path === "/api/v2/admin/mutation-receipts/reconcile" && options?.method === "POST") {
        reconciles.push(options.idempotencyKey ?? "");
        return {
          state: "committed", commandType: "creative.run.create", commandId: "replayed-command",
          status: "succeeded", committedTargetId: "replayed-portrait-run",
          verification: { kind: "creative_run", runId: "replayed-portrait-run", requestSnapshot: creates[0].body },
        };
      }
      if (path === "/api/v2/admin/creative/runs/replayed-portrait-run") {
        detailReads += 1;
        return {
          id: "replayed-portrait-run", purpose: "character_cover", lifecycleState: "active",
          target: { type: "character", id: bootstrapData.character.id }, version: 1,
          executionOutcome: "running", reviewState: "not_ready",
          counts: { total: 1, generated: 0, reviewed: 0, approved: 0, placed: 0, failed: 0 },
          updatedAt: "2026-10-25T12:00:00.000Z",
          items: [{ id: "replayed-portrait-item", ordinal: 0, version: 1,
            status: "running", executionState: "generating", asset: null, review: null,
            lineage: { requestId: "replayed-portrait-job" },
          }],
        };
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    const render = async () => {
      await act(async () => root.render(
        <CharacterAssetStudio actorId="operator-replay" data={bootstrapData}
          commitProjectMutation={async ({ commit }) => ({ result: await commit(), refreshed: true })}
          onContinue={() => undefined} onProjectReload={async () => undefined}
          permissions={{ read: true, create: true, selectDraft: true }} />,
      ));
      await waitUntil(() => container.textContent?.includes("Loading character assets") === false);
    };
    const button = (label: string) => [...container.querySelectorAll("button")]
      .find((candidate) => candidate.textContent?.includes(label));
    await render();
    await act(async () => button("Generate 1 portrait")!.click());
    expect(readActiveDurableMutationIntent({ scope })).toMatchObject({ status: "outcome_unknown", idempotencyKey: creates[0].key });

    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    await act(async () => button("Resume generation")!.click());
    // A refusal of this replay cannot prove that the earlier request did not commit.
    expect(creates).toHaveLength(2);
    expect(creates[1]).toEqual(creates[0]);
    expect(readActiveDurableMutationIntent({ scope })?.idempotencyKey).toBe(creates[0].key);
    expect(button("Reconcile saved request")).toBeDefined();
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label*="creative brief"]')?.disabled).toBe(true);

    await act(async () => button("Reconcile saved request")!.click());
    await waitUntil(() => readActiveDurableMutationIntent({ scope }) === null);
    expect(creates).toHaveLength(2);
    expect(reconciles).toEqual([creates[0].key]);
    expect(detailReads).toBeGreaterThan(0);
    expect(container.textContent).toContain("The committed generation receipt was recovered from the server.");
  });

  it("keeps a recovered selection locked until the exact Character projection arrives", async () => {
    const characterId = data.character.id;
    const selectionScope = `character-asset:selection:operator-a:${characterId}`;
    const selectedAssetId = "recovered-selection-asset";
    const trustedVerification = {
      kind: "character_draft_image_selection" as const,
      characterId,
      selectedPurpose: "character_hero" as const,
      selectedAssetId,
    };
    beginDurableMutationIntent({
      scope: selectionScope,
      signature: "legacy-selection-without-kind",
      createIdempotencyKey: () => "recovered-selection-idempotency-key",
      requestSnapshot: { legacy: true },
    });
    adminV2Request.mockImplementation(async (path, options) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return {
          items: [],
          pageInfo: { endCursor: null, hasNextPage: false },
        };
      }
      if (
        path === "/api/v2/admin/mutation-receipts/reconcile" &&
        options?.method === "POST"
      ) {
        if (
          (
            options.body as
              | {
                  readonly commandType?: string;
                }
              | undefined
          )?.commandType === "character.identity.bootstrap"
        ) {
          throw new AdminV2RequestError(
            "Idempotency key belongs to another mutation type",
            409,
            "conflict",
            {
              expectedCommandType: "character.identity.bootstrap",
              existingCommandType: "character.project.draft_image.select",
            },
          );
        }
        return {
          state: "committed",
          commandType: "character.project.draft_image.select",
          commandId: "recovered-selection-command",
          status: "succeeded",
          committedTargetId: "recovered-selection-asset",
          verification: {
            ...trustedVerification,
          },
        };
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });

    const render = async (nextData: CharacterWorkspaceDetail) => {
      await act(async () => {
        root.render(
          <CharacterAssetStudio
            actorId="operator-a"
            commitProjectMutation={async ({ commit }) => ({
              result: await commit(),
              refreshed: true,
            })}
            data={nextData}
            onContinue={() => undefined}
            onProjectReload={async () => undefined}
            permissions={{
              read: true,
              create: true,
              selectDraft: true,
            }}
          />,
        );
      });
    };

    await render(data);
    await waitUntil(() =>
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("Reconcile selection"),
      ),
    );
    const reconcile = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Reconcile selection"),
    );
    await act(async () => {
      reconcile?.click();
      await Promise.resolve();
    });
    await waitUntil(
      () =>
        readActiveDurableMutationIntent({
          scope: selectionScope,
        })?.status === "committed_projection_pending",
    );

    expect(
      readActiveDurableMutationIntent({
        scope: selectionScope,
      }),
    ).toMatchObject({
      idempotencyKey: "recovered-selection-idempotency-key",
      status: "committed_projection_pending",
      committedTargetId: "recovered-selection-asset",
      requestSnapshot: trustedVerification,
    });
    expect(container.textContent).toContain(
      "remains locked until the exact Character authority is visible",
    );
    expect(
      adminV2Request.mock.calls.some(
        ([path, options]) =>
          path.includes("/draft-image") && options?.method === "PATCH",
      ),
    ).toBe(false);
    expect(
      adminV2Request.mock.calls
        .filter(
          ([path]) => path === "/api/v2/admin/mutation-receipts/reconcile",
        )
        .map(([, options]) => options?.body),
    ).toEqual([
      {
        commandType: "character.identity.bootstrap",
        expectedCharacterId: characterId,
      },
      {
        commandType: "character.project.draft_image.select",
        expectedCharacterId: characterId,
      },
    ]);

    const wrongSlotProjection = withCharacterWorkspaceDetail(data, {
      project: {
        ...data.project,
        draftImageAssetId: selectedAssetId,
        draftAssetPack: {
          character_cover: selectedAssetId,
        },
        draftAssetSelections: {
          character_cover: {
            assetId: selectedAssetId,
            runId: null,
            itemId: null,
            reviewDecisionId: null,
            generationJobId: null,
            bootstrapIdentity: false,
            generationRouteFingerprint: null,
            routeCurrent: true,
          },
        },
      },
    });
    await render(wrongSlotProjection);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      readActiveDurableMutationIntent({
        scope: selectionScope,
      }),
    ).toMatchObject({
      status: "committed_projection_pending",
      committedTargetId: selectedAssetId,
    });
    expect(container.textContent).toContain("Verify selection");

    const exactProjection = withCharacterWorkspaceDetail(wrongSlotProjection, {
      project: {
        ...wrongSlotProjection.project,
        draftAssetPack: {
          ...wrongSlotProjection.project.draftAssetPack,
          character_hero: selectedAssetId,
        },
        draftAssetSelections: {
          ...wrongSlotProjection.project.draftAssetSelections,
          character_hero: {
            assetId: selectedAssetId,
            runId: null,
            itemId: null,
            reviewDecisionId: null,
            generationJobId: null,
            bootstrapIdentity: false,
            generationRouteFingerprint: null,
            routeCurrent: true,
          },
        },
      },
    });
    await render(exactProjection);
    await waitUntil(
      () =>
        readActiveDurableMutationIntent({
          scope: selectionScope,
        }) === null,
    );
    expect(container.textContent).toContain(
      "Image saved to the draft",
    );
  });

  it("unlocks a legacy unbound selection after typed fallback proves it was cancelled", async () => {
    const characterId = data.character.id;
    const selectionScope = `character-asset:selection:operator-a:${characterId}`;
    beginDurableMutationIntent({
      scope: selectionScope,
      signature: "legacy-unbound-selection-receipt",
      createIdempotencyKey: () => "cancelled-selection-idempotency-key",
      requestSnapshot: { legacySelectionAsset: "removed-field" },
    });
    adminV2Request.mockImplementation(async (path, options) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return {
          items: [],
          pageInfo: { endCursor: null, hasNextPage: false },
        };
      }
      if (
        path === "/api/v2/admin/mutation-receipts/reconcile" &&
        options?.method === "POST"
      ) {
        const commandType = (
          options.body as
            | {
                readonly commandType?: string;
              }
            | undefined
        )?.commandType;
        if (commandType === "character.identity.bootstrap") {
          throw new AdminV2RequestError(
            "Idempotency key belongs to another mutation type",
            409,
            "conflict",
            {
              expectedCommandType: "character.identity.bootstrap",
              existingCommandType: "character.project.draft_image.select",
            },
          );
        }
        return {
          state: "cancelled",
          commandType: "character.project.draft_image.select",
          commandId: "cancelled-selection-command",
          status: "cancelled",
          committedTargetId: null,
          verification: null,
        };
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });

    await act(async () => {
      root.render(
        <CharacterAssetStudio
          actorId="operator-a"
          commitProjectMutation={async ({ commit }) => ({
            result: await commit(),
            refreshed: true,
          })}
          data={data}
          onContinue={() => undefined}
          onProjectReload={async () => undefined}
          permissions={{
            read: true,
            create: true,
            selectDraft: true,
          }}
        />,
      );
    });
    await waitUntil(() =>
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("Reconcile selection"),
      ),
    );
    const reconcile = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Reconcile selection"),
    );
    await act(async () => {
      reconcile?.click();
      await Promise.resolve();
    });
    await waitUntil(
      () =>
        readActiveDurableMutationIntent({
          scope: selectionScope,
        }) === null,
    );

    expect(
      adminV2Request.mock.calls
        .filter(
          ([path]) => path === "/api/v2/admin/mutation-receipts/reconcile",
        )
        .map(([, options]) => options?.body),
    ).toEqual([
      {
        commandType: "character.identity.bootstrap",
        expectedCharacterId: characterId,
      },
      {
        commandType: "character.project.draft_image.select",
        expectedCharacterId: characterId,
      },
    ]);
    expect(container.textContent).toContain(
      "old selection request had no committed effect",
    );
    expect(
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("Reconcile selection"),
      ),
    ).toBe(false);
    expect(
      adminV2Request.mock.calls.some(
        ([path, options]) =>
          path.includes("/draft-image") && options?.method === "PATCH",
      ),
    ).toBe(false);
  });

  it("clears an old bootstrap receipt only after its trusted identity authority is visible", async () => {
    const characterId = data.character.id;
    const selectionScope = `character-asset:selection:operator-a:${characterId}`;
    const trustedVerification = {
      kind: "character_identity_bootstrap" as const,
      characterId,
      referenceSetRevisionId: "recovered-reference-revision",
      anchorAssetId: "recovered-identity-anchor",
      draftImageAssetId: "recovered-draft-cover",
    };
    beginDurableMutationIntent({
      scope: selectionScope,
      signature: "legacy-bootstrap-signature",
      createIdempotencyKey: () => "recovered-bootstrap-idempotency-key",
      requestSnapshot: {
        kind: "bootstrap",
        body: { legacyAssetIdentifier: "recovered-identity-anchor" },
      },
    });
    adminV2Request.mockImplementation(async (path, options) => {
      if (path.includes("/api/v2/admin/creative/runs?")) {
        return {
          items: [],
          pageInfo: { endCursor: null, hasNextPage: false },
        };
      }
      if (
        path === "/api/v2/admin/mutation-receipts/reconcile" &&
        options?.method === "POST"
      ) {
        return {
          state: "committed",
          commandType: "character.identity.bootstrap",
          commandId: "recovered-bootstrap-command",
          status: "succeeded",
          committedTargetId: trustedVerification.referenceSetRevisionId,
          verification: trustedVerification,
        };
      }
      throw new Error(`Unexpected Admin request: ${path}`);
    });
    const render = async (nextData: CharacterWorkspaceDetail) => {
      await act(async () => {
        root.render(
          <CharacterAssetStudio
            actorId="operator-a"
            commitProjectMutation={async ({ commit }) => ({
              result: await commit(),
              refreshed: true,
            })}
            data={nextData}
            onContinue={() => undefined}
            onProjectReload={async () => undefined}
            permissions={{
              read: true,
              create: true,
              selectDraft: true,
            }}
          />,
        );
      });
    };

    await render(data);
    await waitUntil(() =>
      [...container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("Reconcile selection"),
      ),
    );
    const reconcile = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Reconcile selection"),
    );
    await act(async () => {
      reconcile?.click();
      await Promise.resolve();
    });
    await waitUntil(
      () =>
        readActiveDurableMutationIntent({
          scope: selectionScope,
        })?.status === "committed_projection_pending",
    );

    expect(
      adminV2Request.mock.calls.find(
        ([path]) => path === "/api/v2/admin/mutation-receipts/reconcile",
      )?.[1]?.body,
    ).toEqual({
      commandType: "character.identity.bootstrap",
      expectedCharacterId: characterId,
    });
    expect(
      readActiveDurableMutationIntent({
        scope: selectionScope,
      }),
    ).toMatchObject({
      committedTargetId: trustedVerification.referenceSetRevisionId,
      requestSnapshot: trustedVerification,
    });

    const exactProjection = withCharacterWorkspaceDetail(data, {
      project: {
        ...data.project,
        draftImageAssetId: trustedVerification.draftImageAssetId,
        draftAssetPack: {
          character_cover: trustedVerification.draftImageAssetId,
        },
      },
      visual: {
        ...data.visual,
        activeIdentity: {
          id: "recovered-identity",
          version: 1,
          status: "active",
          style: "realistic",
          identityPrompt: "Recovered stable identity",
          negativeIdentityPrompt: null,
          traits: {
            face: {},
            hair: {},
            body: {},
            signature: {},
            style: {},
          },
          immutableHash: "recovered-identity-hash",
          evidenceState: "reviewed_bootstrap",
          defaultSeed: null,
          createdFrom: "receipt-recovery",
          createdAt: "2026-07-17T12:00:00.000Z",
        },
        activeReferenceSet: {
          id: trustedVerification.referenceSetRevisionId,
          revision: 1,
          status: "active",
          selectorVersion: "receipt-recovery-v1",
          snapshotHash: "receipt-recovery-reference-hash",
          createdFrom: "receipt-recovery",
          createdAt: "2026-07-17T12:00:00.000Z",
          references: [
            {
              mediaAssetId: trustedVerification.anchorAssetId,
              role: "identity_anchor",
              available: true,
              url: "/recovered-anchor.webp",
              thumbnailUrl: null,
              qualityScore: 96,
              identityScore: 0.98,
            },
          ],
        },
        identityBootstrap: {
          state: "blocked_existing_authority",
          allowed: false,
          nextIdentityVersion: 2,
          blockers: ["grounded_or_unknown_identity_history_exists"],
          profile: null,
        },
      },
    });
    await render(exactProjection);
    await waitUntil(
      () =>
        readActiveDurableMutationIntent({
          scope: selectionScope,
        }) === null,
    );
    expect(container.textContent).toContain(
      "Identity set. New images will use this portrait",
    );
    expect(
      adminV2Request.mock.calls.some(
        ([path, options]) =>
          path.includes("/identity-bootstrap") && options?.method === "POST",
      ),
    ).toBe(false);
  });
});

describe("Character Asset Studio list races and saved-intent recovery", () => {
  let container: HTMLDivElement;
  let root: Root;
  const permissions = { read: true, create: true, selectDraft: true };
  const commitProjectMutation: Parameters<typeof CharacterAssetStudio>[0]["commitProjectMutation"] =
    async ({ commit }) => ({ result: await commit(), refreshed: true });
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes(label));
  const emptyPage = { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
  const settle = async () => {
    for (let index = 0; index < 8; index += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };
  const readyData = (
    project: NonNullable<Parameters<typeof withCharacterWorkspaceDetail>[1]>["project"] = {},
    journey = journeyFor(),
  ) => withCharacterWorkspaceDetail(data, {
    journey,
    project,
    visual: {
      activeIdentity: { id: "race-identity", version: 1, immutableHash: "identity-hash" },
      activeReferenceSet: {
        id: "race-references",
        references: [{ mediaAssetId: "anchor-1", role: "primary_face", available: true, url: "/anchor.png", thumbnailUrl: null, qualityScore: null, identityScore: null }],
      },
      routeQualifications: [routeQualification()],
      identityBootstrap: { allowed: false, state: "blocked_existing_authority" },
      readiness: { ready: true, blockers: [] },
    },
  });
  const runSummary = (id: string, executionOutcome: string, purpose = "character_cover") => ({
    id, purpose, executionOutcome, reviewState: "not_ready", lifecycleState: "active",
    counts: { total: 1, generated: 0, reviewed: 0, approved: 0, placed: 0, failed: 0 },
    updatedAt: "2026-10-25T12:00:00.000Z", version: 1, items: [],
  });
  const seedIntent = (scope: string, requestSnapshot: unknown) => updateDurableMutationIntent(
    beginDurableMutationIntent({
      scope, signature: `${scope}:signature`, requestSnapshot,
      createIdempotencyKey: () => "saved-idempotency-key",
    }),
    { status: "outcome_unknown" },
  );

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    adminV2Request.mockReset();
    adminV2Request.mockResolvedValue(emptyPage);
    Object.defineProperty(window, "localStorage", { configurable: true, value: createMemoryStorage() });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    container.remove();
    vi.restoreAllMocks();
  });

  describe("polling", () => {
    const running = runSummary("running-run", "running");
    let holdActive: ReturnType<typeof deferred<void>> | null;
    let holdCursor: ReturnType<typeof deferred<void>> | null;
    let failDetailOnce: boolean;
    const detailReads = () => adminV2Request.mock.calls.filter(([path]) => path.endsWith("/running-run")).length;
    const mountPolling = async () => {
      vi.useFakeTimers();
      holdActive = null;
      holdCursor = null;
      failDetailOnce = false;
      adminV2Request.mockImplementation(async (path) => {
        if (path.includes("/api/v2/admin/creative/runs?")) {
          const query = new URL(path, "http://admin.test").searchParams;
          if (query.has("executionOutcome")) {
            if (holdActive) await holdActive.promise;
            return { items: query.get("executionOutcome") === "running" ? [running] : [], pageInfo: { endCursor: null, hasNextPage: false } };
          }
          if (!query.has("cursor")) return { items: [], pageInfo: { endCursor: "next", hasNextPage: true } };
          if (holdCursor) await holdCursor.promise;
          return { items: [runSummary("older-history-page", "succeeded")], pageInfo: { endCursor: null, hasNextPage: false } };
        }
        if (path.endsWith("/running-run")) {
          if (failDetailOnce) {
            failDetailOnce = false;
            throw new Error("Temporary read failure");
          }
          return running;
        }
        throw new Error(`Unexpected Admin request: ${path}`);
      });
      await act(async () => {
        root.render(<CharacterAssetStudio commitProjectMutation={commitProjectMutation} data={readyData()}
          onContinue={() => undefined} onProjectReload={async () => undefined} permissions={permissions} />);
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const baseline = detailReads();
      await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
      expect(detailReads()).toBeGreaterThan(baseline);
    };

    it("keeps polling when Load more lands during a poll round", async () => {
      await mountPolling();
      const round = deferred<void>();
      holdActive = round;
      await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
      holdActive = null;
      await act(async () => {
        button("Load more")?.click();
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        round.resolve();
        await vi.advanceTimersByTimeAsync(0);
      });
      const afterRace = detailReads();
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(detailReads()).toBeGreaterThan(afterRace);
    });

    it("keeps an in-flight Load more page when a poll tick lands before it returns", async () => {
      await mountPolling();
      const page = deferred<void>();
      holdCursor = page;
      await act(async () => {
        button("Load more")?.click();
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
      await act(async () => {
        page.resolve();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(container.textContent).toContain("older-history-page");
      expect(button("Image request in progress")?.disabled).toBe(true);
    });

    it("keeps polling when a Refresh supersedes an in-flight poll round", async () => {
      await mountPolling();
      failDetailOnce = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
      expect(container.textContent).toContain("Automatic refresh was delayed");
      const round = deferred<void>();
      holdActive = round;
      await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
      holdActive = null;
      await act(async () => {
        button("Refresh")?.click();
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        round.resolve();
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const afterRace = detailReads();
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(detailReads()).toBeGreaterThan(afterRace);
      expect(container.textContent).not.toContain("Automatic refresh was delayed");
    });
  });

  describe("Refresh clearing a project-reload warning", () => {
    const done = { ...runSummary("done-run", "succeeded"), reviewState: "complete" };
    const mountWarned = async (holdList: () => ReturnType<typeof deferred<void>> | null) => {
      let reloadFails = true;
      adminV2Request.mockImplementation(async (path) => {
        if (path.includes("/api/v2/admin/creative/runs?")) {
          const hold = holdList();
          if (hold) await hold.promise;
          const query = new URL(path, "http://admin.test").searchParams;
          return { items: query.has("executionOutcome") ? [] : [done], pageInfo: { endCursor: null, hasNextPage: false } };
        }
        if (path.endsWith("/done-run")) return done;
        throw new Error(`Unexpected Admin request: ${path}`);
      });
      function Host() {
        const [current, setCurrent] = useState(() => readyData());
        return <CharacterAssetStudio commitProjectMutation={commitProjectMutation} data={current} onContinue={() => undefined}
          onProjectReload={async () => {
            if (reloadFails) throw new Error("reload failed");
            // Every project reload returns new selection identity, which re-arms the list effect.
            setCurrent((value) => ({ ...value, project: { ...value.project, draftAssetSelections: { ...value.project.draftAssetSelections } } }));
          }} permissions={permissions} />;
      }
      await act(async () => root.render(<Host />));
      await settle();
      expect(container.textContent).toContain("reload failed");
      return { recover: () => { reloadFails = false; } };
    };
    const lastRefresh = () => [...container.querySelectorAll("button")].filter((candidate) => candidate.textContent?.includes("Refresh")).at(-1);

    it("clears the warning when the reload's replacement read finishes before the superseded read", async () => {
      const manual = deferred<void>();
      let heldReads = 0;
      let holding = false;
      const { recover } = await mountWarned(() => {
        if (!holding || heldReads >= 3) return null;
        heldReads += 1;
        return manual;
      });
      recover();
      holding = true;
      await act(async () => lastRefresh()?.click());
      await settle();
      await act(async () => manual.resolve());
      await settle();
      expect(container.textContent).not.toContain("reload failed");
      expect(button("Generate 1 portrait")?.disabled).toBe(false);
    });

    it("clears the warning when the superseded read finishes before the reload's replacement read", async () => {
      const manual = deferred<void>();
      const replacement = deferred<void>();
      let heldReads = 0;
      let holding = false;
      const { recover } = await mountWarned(() => {
        if (!holding) return null;
        heldReads += 1;
        return heldReads <= 3 ? manual : replacement;
      });
      recover();
      holding = true;
      await act(async () => lastRefresh()?.click());
      await settle();
      await act(async () => manual.resolve());
      await settle();
      await act(async () => replacement.resolve());
      await settle();
      expect(container.textContent).not.toContain("reload failed");
      expect(button("Generate 1 portrait")?.disabled).toBe(false);
    });

    it("keeps the warning when the project still cannot reload", async () => {
      await mountWarned(() => null);
      await act(async () => lastRefresh()?.click());
      await settle();
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("reload failed");
      expect(button("Generate 1 portrait")?.disabled).toBe(true);
    });
  });

  describe("regenerating a purpose that is not open", () => {
    const pack = (stale: boolean) => readyData({
      draftAssetPack: { character_cover: "cover-old-route" },
      draftImageAssetId: "cover-old-route",
      draftAssetSelections: {
        character_cover: {
          assetId: "cover-old-route", runId: "cover-old-run", itemId: "cover-old-item", reviewDecisionId: null,
          generationJobId: "cover-old-job", bootstrapIdentity: false, generationRouteFingerprint: "old-route", routeCurrent: !stale,
        },
      },
      ...(stale ? { draftAssetRouteAuthority: { status: "stale", currentRouteFingerprint: "route-fingerprint", stalePurposes: ["character_cover"], recoveryPurpose: "character_cover" } } : {}),
    } as never, journeyFor(["character_cover"]));
    const posts = () => adminV2Request.mock.calls.filter(([, options]) => options?.method === "POST");
    const mount = async () => {
      const render = (current: CharacterWorkspaceDetail) => <CharacterAssetStudio commitProjectMutation={commitProjectMutation} data={current}
        onContinue={() => undefined} onProjectReload={async () => undefined} permissions={permissions} />;
      // Opens on the next incomplete purpose (hero); the route then goes stale for the cover.
      await act(async () => root.render(render(pack(false))));
      await settle();
      await act(async () => root.render(render(pack(true))));
      await settle();
    };

    it("creates exactly one Run from one click once the purpose's list has loaded", async () => {
      adminV2Request.mockImplementation(async (path, options) => {
        if (path === "/api/v2/admin/creative/runs" && options?.method === "POST") return { batch: { id: "regenerated-run" }, replayed: false };
        if (path.includes("/api/v2/admin/creative/runs?")) return emptyPage;
        if (path.endsWith("/regenerated-run")) return runSummary("regenerated-run", "running");
        throw new Error(`Unexpected Admin request: ${path}`);
      });
      await mount();
      await act(async () => button("Regenerate Primary portrait")?.click());
      await settle();
      expect(posts()).toHaveLength(1);
      expect(posts()[0][1]?.body).toMatchObject({ purpose: "character_cover" });
    });

    it("does not generate later when that purpose's list could not be loaded", async () => {
      let failCover = true;
      adminV2Request.mockImplementation(async (path, options) => {
        if (options?.method === "POST") return { batch: { id: "regenerated-run" }, replayed: false };
        if (path.includes("purpose=character_cover") && failCover) throw new Error("List unavailable");
        return emptyPage;
      });
      await mount();
      await act(async () => button("Regenerate Primary portrait")?.click());
      await settle();
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("List unavailable");
      failCover = false;
      // The next successful read of this purpose must not spend money on a stale click.
      await act(async () => root.render(<CharacterAssetStudio commitProjectMutation={commitProjectMutation} data={withCharacterWorkspaceDetail(pack(true), { project: { draftAssetSelections: { ...pack(true).project.draftAssetSelections } } })}
        onContinue={() => undefined} onProjectReload={async () => undefined} permissions={permissions} />));
      await settle();
      expect(posts()).toHaveLength(0);
    });
  });

  describe("rejected replays keep the recovery receipt", () => {
    const actorId = "operator-replay-keeps";
    const cancelledReceipt = (commandType: string) => ({ state: "cancelled", commandType, commandId: null, status: null, committedTargetId: null });
    const mount = async (current: CharacterWorkspaceDetail) => {
      await act(async () => root.render(<CharacterAssetStudio actorId={actorId} commitProjectMutation={commitProjectMutation} data={current}
        onContinue={() => undefined} onProjectReload={async () => undefined} permissions={permissions} />));
      await waitUntil(() => container.textContent?.includes("Loading character assets") === false);
    };

    it.each([[401, "unauthorized"], [403, "forbidden"], [409, "conflict"]] as const)("moves a rejected selection replay to reconciliation (%s)", async (status, code) => {
      const scope = `character-asset:selection:${actorId}:${data.character.id}`;
      const saved = seedIntent(scope, {
        kind: "draft_selection",
        body: {
          entityVersion: 1, purpose: "character_hero", runId: "selection-run", itemId: "selection-item",
          assetId: "selection-asset", reason: "Operator selected the saved hero",
        },
      });
      adminV2Request.mockImplementation(async (path, options) => {
        if (path.endsWith("/draft-image")) throw new AdminV2RequestError("Replay rejected", status, code);
        if (path === "/api/v2/admin/mutation-receipts/reconcile") {
          expect(options?.idempotencyKey).toBe(saved.idempotencyKey);
          return cancelledReceipt("character.project.draft_image.select");
        }
        return emptyPage;
      });
      await mount(readyData());
      await act(async () => button("Resume selection")?.click());
      await waitUntil(() => button("Reconcile selection") !== undefined);
      expect(readActiveDurableMutationIntent({ scope })).toMatchObject({ idempotencyKey: saved.idempotencyKey, status: "reconciliation_required" });

      await act(async () => button("Reconcile selection")?.click());
      await waitUntil(() => readActiveDurableMutationIntent({ scope }) === null);
      expect(adminV2Request.mock.calls.filter(([path]) => path.endsWith("/draft-image"))).toHaveLength(1);
    });

    describe("first selection click", () => {
      const scope = `character-asset:selection:${actorId}:${data.character.id}`;
      const hero = { ...runSummary("hero-run", "succeeded", "character_hero"), counts: { total: 1, generated: 1, reviewed: 0, approved: 0, placed: 0, failed: 0 } };
      const mockSelection = (rejection: AdminV2RequestError) => {
        adminV2Request.mockImplementation(async (path) => {
          if (path.includes("/api/v2/admin/creative/runs?")) return { items: [hero], pageInfo: { endCursor: null, hasNextPage: false } };
          if (path.endsWith("/hero-run")) {
            return { ...hero, items: [{
              id: "hero-item", ordinal: 0, status: "generated", executionState: "ready", version: 1,
              asset: { id: "hero-asset", url: "/hero.png", thumbnailUrl: "/hero.png" }, review: null,
              lineage: { requestId: "hero-job" },
            }] };
          }
          if (path.endsWith("/draft-image")) throw rejection;
          throw new Error(`Unexpected Admin request: ${path}`);
        });
      };
      const openCandidate = async (selectable: CharacterWorkspaceDetail) => {
        await mount(selectable);
        await waitUntil(() => container.querySelector('[aria-label="View candidate 1"]') !== null);
        await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="View candidate 1"]')?.click());
      };

      it("releases a newly claimed intent on a definite rejection", async () => {
        mockSelection(new AdminV2RequestError("Selection rejected", 409, "conflict"));
        await openCandidate(readyData({}, journeyFor(["character_cover"])));
        await act(async () => button("Select hero")?.click());
        await waitUntil(() => container.querySelector('[role="alert"]')?.textContent?.includes("Selection rejected") === true);
        expect(readActiveDurableMutationIntent({ scope })).toBeNull();
      });

      it("keeps another tab's identical unresolved intent when its replay is rejected", async () => {
        const selectable = readyData({}, journeyFor(["character_cover"]));
        mockSelection(new AdminV2RequestError("Selection rejected", 409, "conflict"));
        await openCandidate(selectable);
        // Another tab claimed the same request after this page rendered, so this click is a replay.
        const otherTab = updateDurableMutationIntent(beginDurableMutationIntent({
          scope,
          signature: characterAssetDraftSelectionRequestKey({
            characterId: selectable.character.id,
            body: {
              entityVersion: selectable.project.version, purpose: "character_hero", runId: "hero-run", itemId: "hero-item", assetId: "hero-asset",
              reason: `Operator selected ${purposeConfig.character_hero.label.toLowerCase()} for the next Character Release`,
            },
          }),
          createIdempotencyKey: () => "other-tab-idempotency-key",
        }), { status: "outcome_unknown" });
        await act(async () => button("Select hero")?.click());
        await waitUntil(() => container.querySelector('[role="alert"]')?.textContent?.includes("Selection rejected") === true);
        expect(readActiveDurableMutationIntent({ scope })).toMatchObject({ idempotencyKey: otherTab.idempotencyKey, status: "reconciliation_required" });
        expect(button("Reconcile selection")).toBeDefined();
      });
    });
  });
});
