// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminI18nProvider } from "@/components/admin/i18n";
import { CharacterImageLibrary } from "./CharacterImageLibrary";
import { CharacterVideoLibrary } from "./CharacterVideoLibrary";
import { characterWorkspaceDetail } from "./character-workspace-fixture";
import { CharacterWorkspace } from "./CharacterWorkspace";
import type { AdminPermissionKey } from "@idream/shared/admin";

const { request, get } = vi.hoisted(() => ({ request: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/admin-v2-api", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/admin-v2-api")>(), adminV2Request: (...args: unknown[]) => request(...args) }));
vi.mock("@/components/admin/api", () => ({ apiGet: (...args: unknown[]) => get(...args) }));
vi.mock("next/image", () => ({ default: ({ src }: { src: string }) => <span data-image-src={src} /> }));
vi.mock("./CharacterAssetStudio", () => ({ CharacterAssetStudio: () => <span /> }));
vi.mock("./CharacterVideoStudio", () => ({ CharacterVideoStudio: () => <span /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const source = { id: "chat-setup-source", url: "/user-content/chat-setup-source/content.png", thumbnailUrl: null, filename: "source.png", contentType: "image/png", sizeBytes: 2048, width: 32, height: 48, createdAt: "2026-10-29T12:00:00.000Z", qualification: null };
const result = { items: [], nextCursor: null, capabilities: { describe: true, search: true }, visualIdentity: { visualProfileId: "visual-fixture", visualProfileVersion: 1 },
  serving: null, coverage: { production: { published: 0, hasEligibleMedia: false }, serving: null } };
async function waitUntil(predicate: () => boolean) {
  const deadline = Date.now() + 2_000;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error("Chat source click did not open its editor"); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); }
}

describe.each(["image", "video"] as const)("real %s library to chat editor interaction", mediaType => {
  let container: HTMLDivElement; let root: Root;
  beforeEach(() => {
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    request.mockReset(); get.mockReset(); window.localStorage.clear();
    request.mockImplementation(async (path: string) => {
      if (path.includes("/media-library")) return result;
      if (path.includes("/image-sources")) return { items: [source], nextCursor: null };
      throw new Error(`Unexpected request ${path}`);
    });
    get.mockResolvedValue({ items: [{ ...source, type: "video", platformStatus: "generated", sourceJob: null, tags: [] }], nextCursor: null });
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
  it("hands the clicked source to the Chat media library tab", async () => {
    const data = characterWorkspaceDetail({ visual: { identityBootstrap: { allowed: false } } });
    const onSetUpChatContent = vi.fn();
    await act(async () => root.render(<StrictMode><AdminI18nProvider locale="en">{mediaType === "image"
      ? <CharacterImageLibrary actorId="operator" data={data} canRead canReadProduction canCreate canArchive={false} onContinue={() => undefined} onSetUpChatContent={onSetUpChatContent} onProjectReload={async () => undefined} commitProjectMutation={async ({ commit }) => ({ result: await commit(), refreshed: true })} />
      : <CharacterVideoLibrary actorId="operator" data={data} canRead canReadProduction canCreate canImport canArchive={false} onCreateImage={() => undefined} onSetUpChatContent={onSetUpChatContent} onProjectReload={async () => undefined} runCommittedMutation={async ({ commit }) => ({ result: await commit(), refreshed: true })} />
    }</AdminI18nProvider></StrictMode>));
    await waitUntil(() => [...container.querySelectorAll("button")].some(button => button.textContent === "Set up chat content"));
    const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Set up chat content")!;
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(onSetUpChatContent).toHaveBeenCalledWith({ id: source.id, url: source.url, thumbnailUrl: null });
    // The libraries no longer embed the chat editor; it lives in its own tab.
    expect(container.querySelector('[aria-label="Chat media library"]')).toBeNull();
  });

  async function mountWorkspace(openFromLibrary = true) {
    const data = characterWorkspaceDetail({ visual: { identityBootstrap: { allowed: false } } });
    const tab = mediaType === "image" ? "assets" : "video";
    if (openFromLibrary) window.history.replaceState(null, "", `/admin/characters/${data.character.id}?tab=${tab}`);
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (path: string, ...args: unknown[]) => {
      if (path === `/api/v2/admin/characters/${data.character.id}`) return data;
      if (path.includes("/media-library") && !path.includes("sourceAssetId=")) return {
        ...result, items: [{
          ...result.visualIdentity, mediaType, sourceAssetId: "another", id: "entry-b", url: "/other.webp",
          status: "draft", revision: 1, facts: [], absentFacts: [], nudity: "none", description: "By the river",
        }],
      };
      if (path.includes("/collaboration/")) return { items: [], actors: [], watcherIds: [], pageInfo: { endCursor: null, hasNextPage: false } };
      if (path.includes("/creative/runs?")) return { items: [], pageInfo: { endCursor: null, hasNextPage: false } };
      return original(path, ...args);
    });
    const permissions = new Set<AdminPermissionKey>(["character.project.read", "character.release.read", "character.performance.read", "character.project.write", "character.release.publish", "creative.run.read", "creative.run.write", "creative.run.review", "creative.asset.read", "content.asset.read"]);
    await act(async () => root.render(<StrictMode><AdminI18nProvider locale="en"><CharacterWorkspace actorId="operator" permissions={permissions} view={{ kind: "detail", id: data.character.id }} /></AdminI18nProvider></StrictMode>));
    if (!openFromLibrary) return;
    await waitUntil(() => [...container.querySelectorAll("button")].some(button => button.textContent === "Set up chat content"));
    const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Set up chat content")!;
    await act(async () => button.click());
    await waitUntil(() => request.mock.calls.some(([path]) => new URL(path, "http://admin.test").searchParams.get("sourceAssetId") === source.id));
    await waitUntil(() => !!container.querySelector('[aria-label="Chat description editor"]'));
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("chat");
    expect(container.querySelector('#character-tab-chat')?.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector('[aria-label="Chat media type"] [aria-pressed="true"]')?.textContent).toBe(mediaType === "image" ? "Images" : "Videos");
  }

  const description = () => container.querySelector<HTMLTextAreaElement>('[aria-label="Chat description editor"] textarea');

  it("keeps edits when clicking the active media type again", async () => {
    await mountWorkspace();
    const field = description()!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Unsubmitted changes");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Chat media type"] [aria-pressed="true"]')!.click());
    expect(description()?.value).toBe("Unsubmitted changes");
    expect(window.location.hash).toContain(source.id);
  });

  it("opens a different entry on the first click after arriving from the gallery", async () => {
    await mountWorkspace();
    const other = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("By the river"))!;
    await act(async () => other.click());
    expect(description()?.value).toBe("By the river");
    expect(window.location.hash).not.toContain(source.id);
  });

  it("stops showing a pending description when history leaves its source", async () => {
    const previous = request.getMockImplementation()!;
    const pending = Promise.withResolvers<typeof result>();
    request.mockImplementation((path: string, ...args: unknown[]) =>
      path.includes("sourceAssetId=") ? pending.promise : previous(path, ...args));
    window.history.replaceState(null, "", `?tab=chat#chatSource=${source.id}&mediaType=${mediaType}`);
    await mountWorkspace(false);
    await waitUntil(() => Boolean(container.textContent?.includes("Loading chat description"))
      && request.mock.calls.some(([path]) => path.includes("sourceAssetId=")));
    await act(async () => {
      window.history.replaceState(null, "", "?tab=chat");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await act(async () => pending.resolve(result));
    expect(container.textContent).not.toContain("Loading chat description");
    expect(description()).toBeNull();
  });

  it("resolves a reloaded gallery link against this character and clears a stale selection on history changes", async () => {
    const id = characterWorkspaceDetail().character.id;
    window.history.replaceState(null, "", `/admin/characters/${id}?tab=chat#chatSource=${source.id}&mediaType=${mediaType}`);
    await mountWorkspace(false);
    await waitUntil(() => Boolean(description()));
    expect(request.mock.calls.some(([path]) => path.includes("sourceAssetId=" + source.id))).toBe(true);
    await act(async () => {
      window.history.replaceState(null, "", `?tab=chat#chatSource=removed&mediaType=${mediaType}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(description()).toBeNull();
    await waitUntil(() => Boolean(container.textContent?.includes("This source is no longer in this character's library.")));
    expect(request.mock.calls.some(([path]) => path.includes("sourceAssetId=removed"))).toBe(false);
  });
});
