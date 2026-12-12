// @vitest-environment happy-dom

import { act } from "react";
import { expandAdminGrantBundles, type AdminPermissionKey } from "@idream/shared/admin";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { adminV2Request, chatLibraryRequest } = vi.hoisted(() => ({
  adminV2Request: vi.fn(),
  chatLibraryRequest: vi.fn(),
}));

vi.mock("@/lib/admin-v2-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin-v2-api")>();
  return {
    ...actual,
    adminV2Request: (path: string, ...args: unknown[]) =>
      new URL(path, "http://admin.test").pathname === "/api/v2/admin/characters/character-detail/media-library"
        ? chatLibraryRequest(path, ...args)
        : adminV2Request(path, ...args),
  };
});

import { AdminI18nProvider } from "@/components/admin/i18n";
import { AdminV2RequestError } from "@/lib/admin-v2-api";
import { characterWorkspaceDetail, withCharacterWorkspaceDetail } from "./character-workspace-fixture";
import { emptyCharacterMediaLibrary } from "./character-media-library-fixture";
import { CharacterWorkspace } from "./CharacterWorkspace";
import { ADMIN_WORKSPACE_REFRESH_EVENT } from "@/features/workspace-refresh";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// INTENT: 一次 0ms flush 在机器忙的时候接不住「加载 -> 投影 -> 重渲染」这条链，
//         等到条件成立为止才是稳的。
async function waitUntil(predicate: () => boolean, label: string) {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

// The clone preview script is editable exactly when a Character voice write is allowed.
const voicePreviewScript = () =>
  document.querySelector<HTMLTextAreaElement>("#character-voice-preview-script");

const permissions = new Set<AdminPermissionKey>([
  "character.project.read",
  "character.release.read",
  "character.performance.read",
  "character.project.write",
  "character.release.publish",
  "content.official.write",
  "content.production.write",
  "creative.run.read",
  "creative.run.write",
  "creative.run.review",
  "generation.config.write",
]);

describe("Character workspace details", () => {
  const workspace = characterWorkspaceDetail({
    character: {
      id: "character-detail",
      name: "Mira",
      imageUrl: "/images/mira.webp",
    },
  });
  let container: HTMLElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    window.history.replaceState(null, "", "/admin/characters/character-detail");
    adminV2Request.mockReset();
    chatLibraryRequest.mockReset().mockImplementation(async () => emptyCharacterMediaLibrary());
    // INTENT: 这份 mock 此前对所有路径一律返回 workspace，于是协作活动流拿到的 response.items
    //         是 undefined，只是因为它的 promise 落在断言窗口之后才没炸。详情页每多一个自取数
    //         面板都会改变 flush 顺序、把它掀出来。按路径给形状，别再让顺序决定成败。
    adminV2Request.mockImplementation(async (path: string) => {
      if (path.includes("/characters/character-detail/image-sources")) return { items: [], nextCursor: null };
      if (path.includes("/creative/runs?")) return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
      if (path.includes("/collaboration/")) {
        return { items: [], actors: [], watcherIds: [], pageInfo: { endCursor: null, hasNextPage: false } };
      }
      if (path.includes("/admin/content/tags")) return { items: [] };
      if (/\/admin\/content\/characters\/[^/]+$/.test(path)) return { character: { tags: [] } };
      return workspace;
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("refreshes Character facts from the shell refresh action", async () => {
    let current = workspace;
    const original = adminV2Request.getMockImplementation()!;
    adminV2Request.mockImplementation(async (path: string, ...args: unknown[]) =>
      path === "/api/v2/admin/characters/character-detail"
        ? current
        : original(path, ...args),
    );
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace actorId="operator-a" permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }} />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(() => container.textContent?.includes("Mira") === true, "initial Character");
    current = {
      ...workspace,
      preview: {
        ...workspace.preview,
        draft: { ...workspace.preview.draft, name: "Mira refreshed" },
      },
      character: { ...workspace.character, name: "Mira refreshed" },
    };
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    await waitUntil(() => container.textContent?.includes("Mira refreshed") === true, "refreshed Character");
  });

  it("loads the above-fold primary portrait and recent asset eagerly", async () => {
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const images = [...container.querySelectorAll("img")];
    expect(images).toHaveLength(2);
    expect(images.map((image) => image.getAttribute("loading"))).toEqual([
      "eager",
      "eager",
    ]);
  });

  // SPEC: 交接按钮只给能写项目但没有发布权的 creator；有发布权的人只在发布页看到交接事实。
  it.each([
    { label: "publisher", granted: permissions, offered: false },
    {
      label: "creator",
      granted: new Set([...permissions].filter((key) => key !== "character.release.publish")),
      offered: true,
    },
  ])("offers the creation handoff button only to a $label who cannot publish", async ({ granted, offered }) => {
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace actorId="operator-a" permissions={granted}
            view={{ kind: "detail", id: "character-detail" }} />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(() => container.querySelector("#character-panel-project") !== null, "Character overview");
    expect(container.querySelector('[data-testid="character-handoff-action"]') !== null).toBe(offered);
  });

  // SPEC: 概览不再列状态格；创作者存了新修订这一事实改由头部「草稿」行说出。
  it("states a saved but unpublished revision in the header draft line", async () => {
    const revised = withCharacterWorkspaceDetail(workspace, {
      journey: { release: { pendingRevision: { revision: 3, createdAt: "2026-09-20T08:00:00.000Z" } } },
    });
    const original = adminV2Request.getMockImplementation()!;
    adminV2Request.mockImplementation(async (path: string, ...args: unknown[]) =>
      path === "/api/v2/admin/characters/character-detail" ? revised : original(path, ...args),
    );
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace actorId="operator-a" permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }} />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(() => container.querySelector('[data-testid="character-draft-status"]') !== null, "header");
    expect(container.querySelector('[data-testid="character-draft-status"]')?.textContent)
      .toContain("Revision #3 not published");
    expect(container.querySelector("#character-panel-project")?.textContent).not.toContain("Current status");
  });

  // SPEC: 导航按 概览 ｜ 设定 ｜ 素材 ｜ 上线 分组，组名可见；方向键跨组线性移动。
  it("renders grouped tabs with visible group names and keeps arrow-key navigation across groups", async () => {
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace actorId="operator-a" permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }} />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(() => container.querySelector("#character-tab-project") !== null, "tab bar");
    const groups = [...container.querySelectorAll<HTMLElement>('[data-testid^="character-tab-group-"]')];
    expect(groups.map((group) => [...group.querySelectorAll('[role="tab"]')].map((tab) => tab.id.replace("character-tab-", ""))))
      .toEqual([["project"], ["soul", "visual", "voice"], ["assets", "video", "chat"], ["release", "monitor"]]);
    expect(groups.slice(1).map((group) => group.querySelector("span")?.textContent)).toEqual(["Setup", "Assets", "Go live"]);
    expect(container.querySelector("#character-tab-visual")?.getAttribute("aria-describedby")).toBe("character-tab-group-settings");
    const optgroups = [...container.querySelectorAll("select optgroup")].map((group) => group.getAttribute("label"));
    expect(optgroups).toEqual(["Overview", "Setup", "Assets", "Go live"]);

    const voice = container.querySelector<HTMLButtonElement>("#character-tab-voice")!;
    await act(async () => voice.click());
    await act(async () => {
      voice.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }));
    });
    expect(window.location.search).toBe("?tab=assets");
    expect(document.activeElement?.id).toBe("character-tab-assets");
  });

  // SPEC: 标签与聊天工具在「设定 › 人设」的独立小节里。
  it("does not request content-only settings without their read permission", async () => {
    window.history.replaceState(null, "", "/admin/characters/character-detail?tab=soul");
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(
      () => container.querySelector("#character-content-settings") !== null,
      "tags and chat tools in Persona",
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(adminV2Request.mock.calls.some(([path]) =>
      typeof path === "string" && path.includes("/api/v2/admin/content/"),
    )).toBe(false);
    expect(container.textContent).toContain("content.read");
  });

  it.each([
    { grant: "character.project.write", tags: false, chatTools: false },
    { grant: "content.tag.write", tags: true, chatTools: false },
    { grant: "content.production.write", tags: false, chatTools: true },
  ] as const)("uses the actual settings grants with $grant", async ({ grant, tags, chatTools }) => {
    const settingsPermissions = new Set<AdminPermissionKey>([
      "character.project.read",
      "character.release.read",
      "character.performance.read",
      "content.read",
      grant,
    ]);
    window.history.replaceState(null, "", "/admin/characters/character-detail?tab=soul");
    adminV2Request.mockImplementation(async (path: string) => {
      if (path.includes("/admin/content/tags")) {
        return { items: [{ id: "tag-friendly", label: "Friendly", category: null, isSensitive: false }] };
      }
      if (path.includes("/admin/content/featured")) {
        return { items: [], characterIds: [], configuredCharacterIds: [], effectiveCharacterIds: [], settingVersion: 0, settingDiagnostics: [] };
      }
      if (/\/admin\/content\/characters\/[^/]+$/.test(path)) {
        return { character: { tags: [] }, chatImageToolEnabled: true };
      }
      return workspace;
    });

    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={settingsPermissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    const tagButton = () => [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Friendly",
    );
    await waitUntil(() => Boolean(tagButton()), "the tag vocabulary");

    expect(tagButton()?.disabled).toBe(!tags);
    expect([...container.querySelectorAll("button")].some(
      (button) => button.textContent === "Disable image tool",
    )).toBe(chatTools);
    if (tags) {
      await act(async () => {
        tagButton()?.click();
      });
      expect([...container.querySelectorAll("button")].some(
        (button) => button.textContent === "Save tags",
      )).toBe(true);
    }
  });

  it("opens an older library image for a scoped creator without reading platform assets or generating", async () => {
    window.history.replaceState(null, "", "/admin/characters/character-detail?tab=assets&roster=search%3DMira");
    const source = {
      id: "older-source", url: "/older.webp", thumbnailUrl: null, filename: "older.webp",
      contentType: "image/webp", sizeBytes: 2048, width: 1024, height: 720,
      createdAt: "2026-09-02T12:00:00.000Z",
      qualification: {
        source: "operator_upload", state: "selectable", selectablePurposes: ["character_hero"],
        selectedPurposes: [], releaseQualifiedPurposes: [], blockers: [],
        authority: { runId: null, itemId: null, reviewDecisionId: null, generationJobId: null },
        review: null,
      },
    };
    const detail = withCharacterWorkspaceDetail(workspace, {
      visual: { videoSources: [{ mediaAssetId: "other", available: true, url: "/other.webp", thumbnailUrl: null }] },
    });
    const original = adminV2Request.getMockImplementation()!;
    adminV2Request.mockImplementation(async (path: string, ...args: unknown[]) => {
      if (path === "/api/v2/admin/characters/character-detail") return detail;
      if (path.includes("/image-sources")) return {
        items: [
          { ...source, id: "older-source-removed", qualification: { ...source.qualification, blockers: ["asset_unavailable"] } },
          source,
        ], nextCursor: null,
      };
      return original(path, ...args);
    });
    await act(async () => root.render(
      <AdminI18nProvider locale="en">
        <CharacterWorkspace actorId="operator-a" permissions={expandAdminGrantBundles(["character_creator"])}
          view={{ kind: "detail", id: "character-detail" }} />
      </AdminI18nProvider>,
    ));
    const actions = () => [...container.querySelectorAll("article button")].filter((b) => b.textContent === "Use for video");
    await waitUntil(() => actions().length === 1, "one usable image");
    await act(async () => (actions()[0] as HTMLButtonElement).click());
    const selected = () => container.querySelector<HTMLSelectElement>("#character-panel-video select")?.value;
    await waitUntil(() => selected() === source.id, "the exact old image confirmed by this Character's library");
    const videoTab = container.querySelector<HTMLButtonElement>("#character-tab-video")!;
    await act(async () => videoTab.click());
    expect(selected()).toBe(source.id);
    expect(window.location.hash).toBe("#videoSource=older-source");
    expect(new URLSearchParams(window.location.search).get("roster")).toBe("search=Mira");
    expect(container.querySelector('[aria-label="Search videos"]')).toBeNull();
    expect(container.querySelector('[data-testid="character-next-step"]')).toBeNull();
    expect(adminV2Request.mock.calls.some(([path]) => path.startsWith("/api/v2/admin/assets"))).toBe(false);
    expect(adminV2Request.mock.calls.some(([, opts]) => opts?.method === "POST")).toBe(false);

    await act(async () => {
      window.history.replaceState(null, "", "?tab=video#videoSource=other");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitUntil(() => selected() === "other", "same-tab history restores the other source");
  });

  it("links each draft placement to its own editor and identifies the remaining work", async () => {
    await act(async () => root.render(
      <AdminI18nProvider locale="en">
        <CharacterWorkspace actorId="operator-a" permissions={permissions} view={{ kind: "detail", id: "character-detail" }} />
      </AdminI18nProvider>,
    ));
    await waitUntil(() => container.querySelector("#character-panel-project") !== null, "overview");
    const link = container.querySelector<HTMLAnchorElement>('a[href$="#character-image-placement-character_hero"]')!;
    expect(link.textContent).toContain("Missing");
    await act(async () => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    expect(window.location.search).toBe("?tab=assets");
    expect(window.location.hash).toBe("#character-image-placement-character_hero");
    expect(container.querySelector(window.location.hash)).not.toBeNull();
  });

  it.each([false, true])("requires project write for video import while keeping generation available: %s", async (canWriteProject) => {
    window.history.replaceState(null, "", "/admin/characters/character-detail?tab=video");
    const videoPermissions = new Set<AdminPermissionKey>([
      "character.project.read",
      "character.release.read",
      "character.performance.read",
      "creative.asset.read",
      "creative.run.read",
      "creative.run.write",
      ...(canWriteProject ? ["character.project.write" as const] : []),
    ]);
    adminV2Request.mockImplementation(async (path: string) =>
      path.startsWith("/api/v2/admin/assets") ? { items: [] } : workspace,
    );
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={videoPermissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    const button = (label: string) => [...container.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    await waitUntil(() => Boolean(button("Import video")), "the video library");

    expect(button("Import video")?.disabled).toBe(!canWriteProject);
    expect(button("Create video")?.disabled).toBe(false);
  });

  it.each([
    { tab: "assets", grant: "creative.asset.read", canRead: false },
    { tab: "assets", grant: "creative.run.read", canRead: true },
    { tab: "video", grant: "creative.asset.read", canRead: true },
    { tab: "video", grant: "creative.run.read", canRead: false },
  ] as const)("uses the $tab library's actual read permission with $grant", async ({ tab, grant, canRead }) => {
    window.history.replaceState(null, "", `/admin/characters/character-detail?tab=${tab}`);
    const libraryPermissions = new Set<AdminPermissionKey>([
      "character.project.read",
      "character.release.read",
      "character.performance.read",
      grant,
    ]);
    const isLibraryRequest = (path: unknown) => typeof path === "string" && (
      tab === "assets"
        ? path.includes("/characters/character-detail/image-sources")
        : path.startsWith("/api/v2/admin/assets")
    );
    adminV2Request.mockImplementation(async (path: string) =>
      isLibraryRequest(path) ? { items: [], nextCursor: null } : workspace,
    );
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={libraryPermissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    const deniedMessage = tab === "assets" ? "No image library permission" : "No video library permission";
    await waitUntil(() => canRead
      ? adminV2Request.mock.calls.some(([path]) => isLibraryRequest(path))
      : container.textContent?.includes(deniedMessage) === true,
    "the library's permission decision");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(adminV2Request.mock.calls.some(([path]) => isLibraryRequest(path))).toBe(canRead);
    expect(container.textContent?.includes(deniedMessage)).toBe(!canRead);
  });

  it.each([false, true])("does not add manual review controls to imported images, regardless of project write: %s", async (canWriteProject) => {
    window.history.replaceState(null, "", "/admin/characters/character-detail?tab=assets");
    const reviewPermissions = new Set<AdminPermissionKey>([
      "character.project.read",
      "character.release.read",
      "character.performance.read",
      "creative.run.read",
      "creative.run.review",
      ...(canWriteProject ? ["character.project.write" as const] : []),
    ]);
    adminV2Request.mockImplementation(async (path: string) =>
      path.includes("/characters/character-detail/image-sources")
        ? { items: [{
            id: "uploaded-candidate",
            url: "/uploads/candidate.webp",
            thumbnailUrl: null,
            filename: "candidate.webp",
            contentType: "image/webp",
            sizeBytes: 1024,
            width: 512,
            height: 768,
            createdAt: "2026-09-02T12:00:00.000Z",
            qualification: {
              source: "operator_upload",
              state: "candidate",
              selectablePurposes: [],
              selectedPurposes: [],
              releaseQualifiedPurposes: [],
              blockers: ["review_pending"],
              authority: { runId: null, itemId: null, reviewDecisionId: null, generationJobId: null },
              review: null,
            },
          }], nextCursor: null }
        : workspace,
    );
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={reviewPermissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(() => container.textContent?.includes("candidate.webp") === true, "the imported candidate");

    expect([...container.querySelectorAll("button")].some(
      (button) => button.textContent === "Review image candidate",
    )).toBe(false);
  });

  // The four system-default previews moved to the platform configuration page with the editor.
  it.each([false, true])("gates the live voice preview on generation config read: %s", async (canPreview) => {
    window.history.replaceState(null, "", "/admin/characters/character-detail?tab=voice");
    const voicePermissions = new Set<AdminPermissionKey>([
      "character.project.read",
      "character.release.read",
      "character.performance.read",
      ...(canPreview ? ["generation.config.read" as const] : []),
    ]);
    adminV2Request.mockImplementation(async (path: string) =>
      path === "/api/v2/admin/voice-defaults/preview"
        ? { voiceId: "fish-female-default", contentType: "audio/wav", audioBase64: "dGVzdA==", durationMs: 100 }
        : workspace,
    );
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={voicePermissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    const previewButtons = () => [...container.querySelectorAll("button")].filter(
      (button) => button.textContent === "Preview",
    );
    await waitUntil(() => previewButtons().length === 1, "the live voice preview");

    expect(previewButtons().map((button) => button.disabled)).toEqual([!canPreview]);
    if (!canPreview) {
      await act(async () => {
        previewButtons().forEach((button) => button.click());
      });
      expect(adminV2Request.mock.calls.some(([path]) =>
        path === "/api/v2/admin/voice-defaults/preview",
      )).toBe(false);
    } else {
      for (const button of previewButtons()) {
        await act(async () => {
          button.click();
        });
      }
      expect(adminV2Request.mock.calls.filter(([path]) =>
        path === "/api/v2/admin/voice-defaults/preview",
      )).toHaveLength(1);
      expect(container.querySelector('audio[aria-label="System voice preview"]')?.getAttribute("src"))
        .toBe("data:audio/wav;base64,dGVzdA==");
    }
  });

  it("repairs a structured approved-customer Project gap and opens Images", async () => {
    let prepared = false;
    const submittedIdempotencyKeys: string[] = [];
    adminV2Request.mockImplementation(async (
      path: string,
      options?: { method?: string; idempotencyKey?: string },
    ) => {
      if (path === "/api/v2/admin/characters/character-detail/project" && options?.method === "POST") {
        submittedIdempotencyKeys.push(options.idempotencyKey ?? "");
        if (submittedIdempotencyKeys.length === 1) {
          throw new AdminV2RequestError("Temporary publication-prep failure", 503, "unavailable");
        }
        prepared = true;
        return {
          state: "publication_prep",
          characterId: "character-detail",
          submissionId: "submission-detail",
          projectId: "project-detail",
          revisionId: "revision-detail",
          projectVersion: 1,
          servingState: "inactive",
          deepLink: "/admin/characters/character-detail?tab=assets",
          created: true,
          replayed: false,
        };
      }
      if (!prepared) {
        throw new AdminV2RequestError(
          "Character Project not found",
          404,
          "not_found",
          {
            reason: "customer_publication_prep_missing",
            characterId: "character-detail",
            submissionId: "submission-detail",
            recoveryOperation: "POST /api/v2/admin/characters/:id/project",
          },
        );
      }
      if (path.includes("/image-sources")) return { items: [], nextCursor: null };
      return workspace;
    });

    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(
      () => container.textContent?.includes("Awaiting publication preparation") === true,
      "publication preparation recovery",
    );
    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.includes("Prepare publication workspace"),
    );
    expect(button).toBeDefined();

    await act(async () => {
      button?.click();
    });
    expect(prepared).toBe(false);
    expect(document.body.textContent).toContain(
      "It does not create or publish a Release and does not make the Character visible in Explore or Community.",
    );
    // SPEC: preparing a private workspace publishes nothing, so the dialog asks for no
    // reason and no typed confirmation.
    expect(document.body.querySelector('[role="dialog"] input')).toBeNull();
    const submit = [...document.body.querySelectorAll("button")].find(
      (candidate) =>
        candidate !== button &&
        candidate.textContent?.includes("Prepare publication workspace"),
    );
    expect(submit?.disabled).toBe(false);
    await act(async () => {
      submit?.click();
    });
    await waitUntil(
      () => document.body.textContent?.includes("Temporary publication-prep failure") === true,
      "inline publication preparation failure",
    );
    await act(async () => {
      submit?.click();
    });
    await waitUntil(
      () => prepared && window.location.search === "?tab=assets",
      "prepared Images workspace",
    );

    expect(adminV2Request).toHaveBeenCalledWith(
      "/api/v2/admin/characters/character-detail/project",
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({
          submissionId: "submission-detail",
          confirmation: "PREPARE PUBLICATION character-detail",
        }),
        idempotencyKey: expect.any(String),
      }),
    );
    expect(submittedIdempotencyKeys).toHaveLength(2);
    expect(new Set(submittedIdempotencyKeys).size).toBe(1);
    const body = (adminV2Request.mock.calls.find(([path, options]) =>
      path === "/api/v2/admin/characters/character-detail/project" && options?.method === "POST",
    )?.[1] as { body?: Record<string, unknown> } | undefined)?.body;
    expect(body).not.toHaveProperty("reason");
  });

  it("reads a teammate's new handoff when entering release from an already open workspace", async () => {
    await act(async () => root.render(
      <AdminI18nProvider locale="en">
        <CharacterWorkspace actorId="operator-a" permissions={permissions}
          view={{ kind: "detail", id: "character-detail" }} />
      </AdminI18nProvider>,
    ));
    await waitUntil(() => Boolean(container.querySelector("#character-tab-release")), "workspace tabs");
    const previous = adminV2Request.getMockImplementation()!;
    adminV2Request.mockImplementation(async (path: string) =>
      path === "/api/v2/admin/characters/character-detail"
        ? { ...workspace, handoff: {
          id: "handoff-1", characterId: workspace.character.id, projectId: "project-1", contentVersionId: "content-1",
          visualProfileId: null, visualProfileVersion: null, referenceSetRevisionId: null, selectableImageCount: 3,
          note: null, createdAt: workspace.journey.asOf, createdById: "creator-1", createdByName: "Rin", drift: [],
        } }
        : previous(path));
    await act(async () => container.querySelector<HTMLButtonElement>("#character-tab-release")!.click());
    await waitUntil(() => Boolean(container.querySelector('[data-testid="character-handoff-notice"]')), "new handoff");
    expect(container.textContent).toContain("Rin recorded a creation handoff");
  });

  // SPEC: choosing where an image appears lives with the images; launch preview only previews.
  it("keeps image placements with the image library, not in launch preview", async () => {
    window.history.replaceState(null, "", "/admin/characters/character-detail?tab=assets");
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace actorId="operator-a" permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }} />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(
      () => container.querySelector("#character-placement-title") !== null,
      "display images in Images",
    );
    expect(container.textContent).toContain("All images for Mira");
    const releaseTab = container.querySelector<HTMLButtonElement>("#character-tab-release");
    await act(async () => releaseTab?.click());
    await waitUntil(() => window.location.search === "?tab=release", "release and preview tab");
    expect(container.querySelector("#character-placement-title")).toBeNull();
  });

  /**
   * SPEC: An authoritative running command locks the Character voice writes before
   * the journal adopts it and redirects the workspace to Release. The platform-wide
   * voice defaults are no longer editable from a Character at all.
   * INTENT: Control these ticks so the Voice assertion cannot miss that frame.
   */
  it("locks the Character voice writes while an authoritative command is running", async () => {
    vi.useFakeTimers();
    window.history.replaceState(
      null,
      "",
      "/admin/characters/character-detail?tab=voice",
    );
    const lockedWorkspace = characterWorkspaceDetail({
        character: { id: "character-detail", name: "Mira" },
        activeCommand: {
          commandId: "command-1",
          requestId: "request-1",
          commandType: "character.serving.pause",
          target: { type: "character", id: "character-detail" },
          status: "running",
          needsReconciliation: false,
          createdAt: "2026-08-02T04:00:00.000Z",
          updatedAt: "2026-08-02T04:00:01.000Z",
        },
    });
    const original = adminV2Request.getMockImplementation()!;
    adminV2Request.mockImplementation(async (path: string, ...args: unknown[]) => {
      if (path === "/api/v2/admin/characters/character-detail") return lockedWorkspace;
      if (path === "/api/v2/admin/commands/command-1") return lockedWorkspace.activeCommand;
      return original(path, ...args);
    });

    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    // Observe the locked Voice panel before the next tick adopts the command
    // and redirects to Release; wall-clock polling can miss this state.
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(voicePreviewScript()?.disabled).toBe(true);
    const defaults = container.querySelector('[data-testid="system-voice-defaults"]')!;
    expect(defaults).not.toBeNull();
    expect(defaults.querySelector("select")).toBeNull();
    expect(container.textContent).not.toContain("Save system defaults");
    expect(adminV2Request.mock.calls.some(([, options]) => options?.method === "POST" || options?.method === "PUT")).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(window.location.search).toBe("?tab=release");
    expect(container.querySelector('[id="character-tab-release"]')?.getAttribute("aria-selected")).toBe("true");
  });

  it("keeps the Character voice writes available when no command is running", async () => {
    window.history.replaceState(
      null,
      "",
      "/admin/characters/character-detail?tab=voice",
    );

    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(
      () => container.querySelector('[data-testid="system-voice-defaults"]') !== null,
      "the system voice defaults pointer",
    );

    expect(voicePreviewScript()?.disabled).toBe(false);
    expect(container.querySelector('[data-testid="system-voice-defaults"] a')?.getAttribute("href"))
      .toBe("/admin/ops/profiles?tab=voice");
  });

  it("opens the Video Studio from Recent media operations without leaving the Visual identity panel selected", async () => {
    window.history.replaceState(null, "", "/admin/characters/character-detail?tab=visual");
    const mediaWorkspace = withCharacterWorkspaceDetail(workspace, {
      mediaOperations: {
        ...workspace.mediaOperations,
        operations: [
          workspace.mediaOperations.operations[0],
          {
            ...workspace.mediaOperations.operations[1],
            studioHref: "/admin/characters/character-detail?tab=video",
          },
          workspace.mediaOperations.operations[2],
        ],
      },
    });
    const original = adminV2Request.getMockImplementation()!;
    adminV2Request.mockImplementation(async (path: string, ...args: unknown[]) =>
      path === "/api/v2/admin/characters/character-detail" ? mediaWorkspace : original(path, ...args),
    );
    const render = () => root.render(
      <AdminI18nProvider locale="en">
        <CharacterWorkspace actorId="operator-a" permissions={permissions}
          view={{ kind: "detail", id: "character-detail" }} />
      </AdminI18nProvider>,
    );
    await act(async () => render());
    await waitUntil(() => container.querySelector("#character-panel-visual") !== null, "Visual identity panel");
    const mediaCard = container.querySelector("#character-media-operations-title")!.closest("details")!;
    const videoLink = mediaCard.querySelector<HTMLAnchorElement>('a[href$="?tab=video"]')!;
    expect(videoLink.textContent).toBe("Open Studio");
    await act(async () => {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      videoLink.dispatchEvent(event);
      // Next Link updates the URL and preserves the same Character component on a query-only navigation.
      if (!event.defaultPrevented) window.history.pushState(null, "", videoLink.href);
      render();
    });

    expect(window.location.search).toBe("?tab=video");
    expect(container.querySelector("#character-panel-video")).not.toBeNull();
    expect(container.querySelector("#character-panel-visual")).toBeNull();
    expect(container.querySelector('#character-tab-video[aria-selected="true"]')).not.toBeNull();
  });

  it("keeps the visible panel synchronized with same-Character tab links", async () => {
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace
            actorId="operator-a"
            permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }}
          />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(
      () => container.textContent?.includes("Character profile") === true,
      "Character overview",
    );
    const viewAll = [...container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent?.includes("View all"),
    );
    expect(viewAll?.getAttribute("href")).toContain("?tab=assets");

    await act(async () => {
      viewAll?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    await waitUntil(
      () => container.querySelector("#character-panel-assets") !== null,
      "Images panel after in-workspace link",
    );
    expect(window.location.search).toBe("?tab=assets");
    await waitUntil(
      () => container.querySelector('section[aria-label="Character image library"]')?.textContent?.includes("No images yet") === true,
      "the image library read after the tab link",
    );
    expect(adminV2Request.mock.calls.some(([path]) =>
      path.includes("/characters/character-detail/image-sources") &&
      new URL(path, "http://localhost").searchParams.get("purpose") === "character_library",
    )).toBe(true);
  });
  it("shows the list card's lifecycle label and next step in the header, and follows it in place", async () => {
    // An inactive draft whose server-projected next step is the first identity portrait.
    const draft = withCharacterWorkspaceDetail(workspace, {
      journey: { primaryAction: { deepLink: "/admin/characters/character-detail?tab=assets" } },
    });
    const original = adminV2Request.getMockImplementation()!;
    adminV2Request.mockImplementation(async (path: string, ...args: unknown[]) =>
      path === "/api/v2/admin/characters/character-detail" ? draft : original(path, ...args),
    );
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace actorId="operator-a" permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }} />
        </AdminI18nProvider>,
      );
    });
    await waitUntil(
      () => container.querySelector('[data-testid="character-next-step"]') !== null,
      "next step strip",
    );
    expect(container.querySelector('[data-testid="character-customer-status"]')?.textContent).toBe("Not live");
    expect(container.querySelector('[data-testid="character-draft-status"]')?.textContent).toBe("0/3 display images ready");
    const strip = container.querySelector('[data-testid="character-next-step"]')!;
    expect(strip.textContent).toContain("Create first identity portrait");
    const link = strip.querySelector("a")!;
    await act(async () => {
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await waitUntil(() => container.querySelector("#character-panel-assets") !== null, "assets after next step");
    expect(window.location.search).toBe("?tab=assets");
  });

  it("shows the projected next step as text when the operator cannot read the target", async () => {
    const restricted = withCharacterWorkspaceDetail(workspace, {
      journey: { primaryAction: { deepLink: "/admin/characters/character-detail?tab=assets", canReadTarget: false } },
    });
    const original = adminV2Request.getMockImplementation()!;
    adminV2Request.mockImplementation(async (path: string, ...args: unknown[]) =>
      path === "/api/v2/admin/characters/character-detail" ? restricted : original(path, ...args),
    );
    await act(async () => {
      root.render(
        <AdminI18nProvider locale="en">
          <CharacterWorkspace actorId="operator-a" permissions={permissions}
            view={{ kind: "detail", id: "character-detail" }} />
        </AdminI18nProvider>,
      );
    });
    const selector = '[data-testid="character-next-step"]';
    await waitUntil(
      () => container.querySelector(selector) !== null,
      "read-only next step",
    );
    const strip = container.querySelector(selector);
    expect(strip?.textContent).toContain("Create first identity portrait");
    expect(strip?.querySelector("a")).toBeNull();
  });
});
