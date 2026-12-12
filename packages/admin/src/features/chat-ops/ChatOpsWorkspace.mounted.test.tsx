// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  characterSessionReleaseMigrationCommandRequestSchema,
  MAIN_TO_CHAT_REPLAY_CONFIRMATION,
  MAIN_TO_CHAT_TARGET_MISSING_CONFIRMATION,
  mainToChatOutboxEventListResponseSchema,
  mainToChatOutboxReplayResultSchema,
  mainToChatOutboxTargetMissingDispositionResultSchema,
} from "@idream/shared/admin";

const { adminV2Operation, apiGet } = vi.hoisted(() => ({
  adminV2Operation: vi.fn(),
  apiGet: vi.fn(),
}));

vi.mock("@/components/admin/api", () => ({ apiGet }));
vi.mock("@/lib/admin-v2-operation", () => ({ adminV2Operation }));

import { ToastProvider } from "@/components/admin/ui/Toast";
import { ADMIN_WORKSPACE_REFRESH_EVENT } from "@/features/workspace-refresh";
import {
  ChatOpsWorkspace,
} from "./ChatOpsWorkspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const pageInfo = { endCursor: null, hasNextPage: false };
const legacySession = {
  id: "session-legacy", characterId: "character-1", status: "active",
  releasePin: { contentVersionId: "old-content", releaseId: "old-release", schemaVersion: 2, state: "legacy",
    recommendedTarget: { characterReleaseId: "new-release", characterContentVersionId: "new-content", schemaVersion: 3, entityVersion: 7 } },
};
const migration = {
  commandId: "migration-command", commandType: "chat.session_release.migrate",
  target: { type: "chat_session", id: legacySession.id }, needsReconciliation: false,
};
const event = mainToChatOutboxEventListResponseSchema.parse({
  items: [
    {
      id: "main-outbox-failed-1",
      eventType: "chat.image.failed",
      aggregateType: "generation_job",
      aggregateId: "generation-job-1",
      status: "failed",
      attempts: 8,
      lastErrorMessage: "chat durable ingest returned 503",
      envelopeHash: "a".repeat(64),
      storedEnvelopeHash: "b".repeat(64),
      receiverAuthority: {
        disposition: "target_present",
        target: { kind: "attachment", id: "attachment-1" },
        targetStatus: "failed",
        receiptId: null,
        receiptStatus: null,
        checkedAt: "2026-08-11T12:35:30.000Z",
      },
      nextRunAt: "2026-08-11T12:35:26.000Z",
      deliveredAt: null,
      createdAt: "2026-08-11T12:30:00.000Z",
      updatedAt: "2026-08-11T12:34:56.000Z",
    },
  ],
  pageInfo,
  asOf: "2026-08-11T12:36:00.000Z",
  freshness: "fresh",
}).items[0]!;
const invalidEvent = {
  ...event,
  id: "main-outbox-invalid-1",
  envelopeHash: null,
  storedEnvelopeHash: "c".repeat(64),
};
const targetMissingEvent = {
  ...event,
  id: "main-outbox-target-missing-1",
  receiverAuthority: {
    ...event.receiverAuthority,
    disposition: "expected_target_missing" as const,
    targetStatus: null,
  },
};
const receiverAlreadyDiscardedEvent = {
  ...targetMissingEvent,
  id: "main-outbox-receiver-already-discarded-1",
  receiverAuthority: {
    ...targetMissingEvent.receiverAuthority,
    disposition: "discarded_target_missing" as const,
    receiptId: "main:main-outbox-receiver-already-discarded-1",
    receiptStatus: "discarded_target_missing",
  },
};
const initialOutboxResponse = outboxResponse([event]);
const emptyOutboxResponse = outboxResponse([]);
const replayResponse = mainToChatOutboxReplayResultSchema.parse({
  results: [
    {
      id: event.id,
      outcome: "requeued",
      priorAttempts: event.attempts,
      envelopeHash: event.envelopeHash,
      storedEnvelopeHash: event.storedEnvelopeHash,
    },
  ],
  requeuedCount: 1,
  replayed: false,
});
const targetMissingResponse =
  mainToChatOutboxTargetMissingDispositionResultSchema.parse({
    results: [{
      id: targetMissingEvent.id,
      outcome: "discarded_target_missing",
      priorAttempts: targetMissingEvent.attempts,
      envelopeHash: targetMissingEvent.envelopeHash,
      storedEnvelopeHash: targetMissingEvent.storedEnvelopeHash,
      target: targetMissingEvent.receiverAuthority.target,
      receiverReceiptId: `main:${targetMissingEvent.id}`,
    }],
    discardedCount: 1,
    replayed: false,
  });
const idempotencyKey = "11111111-1111-4111-8111-111111111111";

const chatReadFixtures = new Map<string, unknown>([
  [
    "/api/v2/admin/chat/overview",
    {
      configured: true,
      overview: {
        activeSessions: 2,
        archivedSessions: 1,
        messages24h: 14,
        moderationEvents24h: 3,
        messagesUsedToday: 12,
        usersAtDailyLimit: 1,
        unlimitedEntitlements: 1,
        blockedModeration24h: 0,
      },
    },
  ],
  [
    "/api/v2/admin/chat/provider-health",
    {
      configured: true,
      items: [
        {
          provider: "chat_model",
          adapter: "openai-compatible",
          status: "healthy",
          ok: true,
          model: "chat-model",
          endpoint: "configured",
          latencyMs: 18,
          httpStatus: 200,
          modelListed: true,
          error: null,
        },
      ],
    },
  ],
  [
    "/api/v2/admin/chat/sessions?limit=50&status=active",
    {
      configured: true,
      items: [
        {
          id: "session-1",
          userId: "user-1",
          characterId: "character-1",
          title: "Session",
          status: "active",
          memoryEnabled: true,
          messageCount: 4,
          lastMessageRole: "assistant",
          lastMessageStatus: "completed",
          lastSafetyStatus: "passed",
          lastMessageAt: "2026-08-11T12:30:00.000Z",
        },
      ],
      pageInfo,
    },
  ],
  [
    "/api/v2/admin/chat/usage?limit=50",
    {
      configured: true,
      items: [
        {
          userId: "user-1",
          modelTier: "standard",
          unlimitedMessages: false,
          messagesUsed: 12,
          freeDailyLimit: 100,
          freeRemaining: 88,
          quotaStatus: "available",
          activeSessions: 1,
          messages24h: 14,
          periodStart: "2026-08-11T00:00:00.000Z",
        },
      ],
      pageInfo,
    },
  ],
  [
    "/api/v2/admin/chat/moderation-events?limit=50",
    {
      configured: true,
      items: [
        {
          id: "moderation-event-1",
          targetType: "message",
          targetId: "message-1",
          layer: "output",
          status: "passed",
          policyCode: "default",
          confidence: 1,
          createdAt: "2026-08-11T12:30:00.000Z",
        },
      ],
      pageInfo,
    },
  ],
]);

describe("ChatOpsWorkspace Main to Chat failed-delivery operations", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.history.replaceState(null, "", "/admin/ops/chat");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    apiGet.mockReset();
    adminV2Operation.mockReset();
    mockAllChatReads();
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(idempotencyKey);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("submits the real source pin and target version, and verifies acceptance before claiming migration", async () => {
    window.history.replaceState(null, "", "/admin/ops/chat?chatReleasePin=legacy");
    apiGet.mockImplementation(async (path: string) => path.includes("/chat/sessions?") ? {
      configured: true, pageInfo, items: [legacySession],
    } : chatReadFixtures.get(path));
    adminV2Operation.mockImplementation(async (operation: string, options: { body?: unknown }) => {
      if (operation.startsWith("POST")) {
        characterSessionReleaseMigrationCommandRequestSchema.parse(options.body);
        return { commandId: "migration-command", status: "accepted" };
      }
      return { ...migration, status: "failed", error: { message: "Source pin changed" } };
    });
    await act(async () => root.render(<ToastProvider><ChatOpsWorkspace canRead canMigrateSessionRelease /></ToastProvider>));
    await waitUntil(() => Boolean(findButton("Migrate 1 pins", container)));
    await click(findButton("Migrate 1 pins", container));
    const dialog = await waitForDialog();
    expect(dialog.textContent).toContain("session-legacy");
    expect(dialog.textContent).toContain("old-release");
    expect(dialog.textContent).toContain("new-release");
    await enter(dialog.querySelector<HTMLInputElement>('input[aria-label="Migration reason (≥3)"]'), "Repair withdrawn release");
    await click(findButton("Migrate pins", dialog));
    await waitUntil(() => adminV2Operation.mock.calls.length >= 1);
    const submitted = adminV2Operation.mock.calls.find(([op]) => String(op).startsWith("POST"))?.[1];
    expect(characterSessionReleaseMigrationCommandRequestSchema.safeParse(submitted?.body).success).toBe(true);
    expect(submitted?.body).toMatchObject({ entityVersion: 7, fromCharacterReleaseId: "old-release" });
    await waitUntil(() => adminV2Operation.mock.calls.length >= 2);
    expect(document.body.textContent).not.toContain("Migrated 1 session pins.");
    expect(document.body.textContent).toContain("migration-command");
    expect(container.textContent).toContain("session-legacy: failed");
  });

  it.each(["running", "lost read", "wrong session", "needs reconciliation"])("checks the same migration without a second write after %s", async situation => {
    apiGet.mockImplementation(async (path: string) => path.includes("/chat/sessions?")
      ? { configured: true, pageInfo, items: [legacySession] }
      : chatReadFixtures.get(path));
    adminV2Operation.mockResolvedValueOnce({ commandId: migration.commandId, status: "accepted" })
      .mockImplementationOnce(async () => {
        if (situation === "lost read") throw new Error("Network interrupted");
        if (situation === "wrong session") return { ...migration, status: "succeeded", target: { type: "chat_session", id: "other" } };
        if (situation === "needs reconciliation") return { ...migration, status: "succeeded", needsReconciliation: true };
        return { ...migration, status: "running" };
      })
      .mockResolvedValueOnce({ ...migration, status: "succeeded" });
    await act(async () => root.render(<ToastProvider><ChatOpsWorkspace canRead canMigrateSessionRelease /></ToastProvider>));
    await waitUntil(() => Boolean(findButton("Migrate 1 pins", container)));
    await click(findButton("Migrate 1 pins", container));
    const dialog = await waitForDialog();
    await enter(dialog.querySelector<HTMLInputElement>('input[aria-label="Migration reason (≥3)"]'), "Repair withdrawn release");
    await click(findButton("Migrate pins", dialog));
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    expect(findButton("Migrate 1 pins", container)?.disabled).toBe(true);
    expect(document.body.textContent).not.toContain("Migrated 1 session pins.");
    await click(findButton("Check migration status", container));
    expect(adminV2Operation.mock.calls.map(([op]) => op)).toEqual([
      "POST /api/v2/admin/chat/sessions/:sessionId/commands/migrate-release",
      "GET /api/v2/admin/commands/:commandId",
      "GET /api/v2/admin/commands/:commandId",
    ]);
    expect(adminV2Operation.mock.lastCall?.[1]).toEqual({ path: { commandId: migration.commandId } });
    expect(container.textContent).toContain("session-legacy: succeeded");
    expect(findButton("Check migration status", container)).toBeNull();
  });

  it("withdraws stale migration confirmations and distinguishes lost receipts from rejected writes", async () => {
    let fail = false;
    apiGet.mockImplementation(async (path: string) => {
      if (!path.includes("/chat/sessions?")) return chatReadFixtures.get(path);
      if (fail) throw new Error("Session refresh failed");
      return { configured: true, pageInfo, items: [legacySession] };
    });
    adminV2Operation.mockRejectedValueOnce(new TypeError("Connection lost"));
    await act(async () => root.render(<ToastProvider><ChatOpsWorkspace canRead canMigrateSessionRelease /></ToastProvider>));
    await waitUntil(() => Boolean(findButton("Migrate 1 pins", container)));
    await click(findButton("Migrate 1 pins", container));
    await waitForDialog();
    fail = true;
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(findButton("Migrate 1 pins", container)?.disabled).toBe(true);
    fail = false;
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await click(findButton("Migrate 1 pins", container));
    const dialog = await waitForDialog();
    await enter(dialog.querySelector<HTMLInputElement>('input[aria-label="Migration reason (≥3)"]'), "Repair withdrawn release");
    await click(findButton("Migrate pins", dialog));
    expect(container.textContent).toContain("session-legacy: unknown");
    expect(adminV2Operation).toHaveBeenCalledTimes(1);
    expect(findButton("Migrate 1 pins", container)?.disabled).toBe(true);
    const original = adminV2Operation.mock.calls[0];
    fail = true;
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    expect(findButton("Retry original migration", container)?.disabled).toBe(true);
    fail = false;
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    adminV2Operation.mockResolvedValueOnce({ commandId: migration.commandId, status: "accepted" })
      .mockResolvedValueOnce({ ...migration, status: "succeeded" });
    await click(findButton("Retry original migration", container));
    expect(adminV2Operation.mock.calls[1]).toEqual(original);
    expect(adminV2Operation.mock.calls[2]).toEqual([
      "GET /api/v2/admin/commands/:commandId", { path: { commandId: migration.commandId } },
    ]);
    expect(container.textContent).toContain("session-legacy: succeeded");
  });

  it("does not offer a lost migration for replay against a changed Release", async () => {
    let changed = false;
    const updated = { ...legacySession, releasePin: { ...legacySession.releasePin, recommendedTarget: {
      ...legacySession.releasePin.recommendedTarget, characterReleaseId: "later-release", entityVersion: 8,
    } } };
    apiGet.mockImplementation(async (path: string) => path.includes("/chat/sessions?")
      ? { configured: true, pageInfo, items: [changed ? updated : legacySession] }
      : chatReadFixtures.get(path));
    adminV2Operation.mockRejectedValueOnce(new TypeError("Connection lost"));
    await act(async () => root.render(<ToastProvider><ChatOpsWorkspace canRead canMigrateSessionRelease /></ToastProvider>));
    await waitUntil(() => Boolean(findButton("Migrate 1 pins", container)));
    await click(findButton("Migrate 1 pins", container));
    const dialog = await waitForDialog();
    await enter(dialog.querySelector<HTMLInputElement>('input[aria-label="Migration reason (≥3)"]'), "Repair withdrawn release");
    await click(findButton("Migrate pins", dialog));
    expect(findButton("Retry original migration", container)?.disabled).toBe(false);
    changed = true;
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    expect(findButton("Retry original migration", container)).toBeNull();
    await click(findButton("Migrate 1 pins", container));
    expect((await waitForDialog()).textContent).toContain("later-release");
    expect(adminV2Operation).toHaveBeenCalledTimes(1);
  });

  it("stops before dispatching the next migration if publishing permission is withdrawn", async () => {
    apiGet.mockImplementation(async (path: string) => path.includes("/chat/sessions?")
      ? { configured: true, pageInfo, items: [legacySession, { ...legacySession, id: "session-next" }] }
      : chatReadFixtures.get(path));
    let verify!: () => void;
    adminV2Operation.mockResolvedValueOnce({ commandId: "first", status: "accepted" })
      .mockImplementationOnce(() => new Promise((resolve) => {
        verify = () => resolve({ ...migration, commandId: "first", status: "succeeded" });
      }));
    const workspace = (allowed: boolean) => <ToastProvider><ChatOpsWorkspace canRead canMigrateSessionRelease={allowed} /></ToastProvider>;
    await act(async () => root.render(workspace(true)));
    await waitUntil(() => Boolean(findButton("Migrate 2 pins", container)));
    await click(findButton("Migrate 2 pins", container));
    const dialog = await waitForDialog();
    await enter(dialog.querySelector<HTMLInputElement>('input[aria-label="Migration reason (≥3)"]'), "Repair withdrawn release");
    await click(findButton("Migrate pins", dialog));
    await waitUntil(() => adminV2Operation.mock.calls.length === 2);
    await act(async () => root.render(workspace(false)));
    await act(async () => verify());
    expect(adminV2Operation).toHaveBeenCalledTimes(2);
    expect(findButton("Migrate 2 pins", container)?.disabled).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("removes previous-query session actions immediately and keeps them absent if the next query fails", async () => {
    let rejectNext: (reason: Error) => void = () => undefined;
    apiGet.mockImplementation(async (path: string) => {
      if (!path.includes("/chat/sessions?")) return chatReadFixtures.get(path) ?? { configured: true, items: [], pageInfo };
      if (new URL(path, "http://admin.test").searchParams.get("characterId") === "character-2") {
        return new Promise((_resolve, reject) => { rejectNext = reject; });
      }
      return { configured: true, pageInfo, items: [{ id: "session-old", characterId: "character-1", status: "active",
        releasePin: { contentVersionId: "old-content", releaseId: "old-release", schemaVersion: 2, state: "legacy",
          recommendedTarget: { characterReleaseId: "new-release", characterContentVersionId: "new-content", schemaVersion: 3, entityVersion: 7 } },
      }] };
    });
    await act(async () => root.render(<ToastProvider><ChatOpsWorkspace canRead canMigrateSessionRelease /></ToastProvider>));
    await waitUntil(() => Boolean(findButton("Migrate 1 pins", container)));
    await enter([...container.querySelectorAll("label")].find((label) => label.textContent === "Character ID")?.querySelector("input") ?? null, "character-2");
    await click(findButton("Filter Chat Ops", container));
    expect(findButton("Migrate 1 pins", container)).toBeNull();
    expect(container.textContent).not.toContain("session-old");
    await waitUntil(() => apiGet.mock.calls.some(([path]) => String(path).includes("characterId=character-2")));
    await act(async () => rejectNext(new Error("Second query unavailable")));
    expect(container.textContent).toContain("Second query unavailable");
    expect(findButton("Migrate 1 pins", container)).toBeNull();
    expect(adminV2Operation).not.toHaveBeenCalled();
  });

  it("pages just one list and preserves an unsubmitted filter across paging and refresh", async () => {
    const usage = "/api/v2/admin/chat/usage?limit=50";
    const next = usage + "&cursor=older";
    apiGet.mockImplementation(async (path: string) => {
      if (path === usage) return { configured: true, items: [{ userId: "first-user" }], pageInfo: { hasNextPage: true, endCursor: "older" } };
      if (path === next) return { configured: true, items: [{ userId: "second-user" }], pageInfo };
      if (path.includes("characterId=draft-character")) return { configured: true, items: [], pageInfo };
      return chatReadFixtures.get(path);
    });
    await act(async () => root.render(<ChatOpsWorkspace canRead />));
    await waitUntil(() => Boolean(container.textContent?.includes("Chat Service connected")));
    const input = [...container.querySelectorAll("label")].find(label => label.textContent === "Character ID")!.querySelector("input")!;
    await enter(input, "draft-character");
    apiGet.mockClear();
    await click(findButton("Next page", container));
    await waitUntil(() => Boolean(container.textContent?.includes("second-user")));
    expect(apiGet.mock.calls).toEqual([[next]]);
    expect(input.value).toBe("draft-character");
    expect(window.location.search).not.toContain("draft-character");
    apiGet.mockClear();
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    expect(input.value).toBe("draft-character");
    expect(apiGet.mock.calls).toHaveLength(5);
    expect(apiGet).toHaveBeenCalledWith(next);
    apiGet.mockClear();
    await click(findButton("Filter Chat Ops", container));
    await waitUntil(() => apiGet.mock.calls.some(([path]) => String(path).includes("characterId=draft-character")));
    expect(apiGet.mock.calls).toEqual([["/api/v2/admin/chat/sessions?limit=50&characterId=draft-character&status=active"]]);
    expect(container.textContent).toContain("second-user");
    expect(window.location.search).toContain("chatUsageCursor=older");
    await click(findButton("Previous page", container));
    await waitUntil(() => Boolean(container.textContent?.includes("first-user")));
    expect(apiGet.mock.lastCall).toEqual([usage]);
  });

  it("restarts both user-scoped lists on a user change and all lists on an explicit reset", async () => {
    window.history.replaceState(null, "", "/admin/ops/chat?chatSessionCursor=older&chatUsageCursor=used&chatEventCursor=prior");
    apiGet.mockImplementation(async (path: string) => chatReadFixtures.get(path) ?? { configured: true, items: [], pageInfo });
    await act(async () => root.render(<ChatOpsWorkspace canRead />));
    await waitUntil(() => Boolean(container.textContent?.includes("Chat Service connected")));
    apiGet.mockClear();
    const input = [...container.querySelectorAll("label")].find(label => label.textContent === "User ID")!.querySelector("input")!;
    await enter(input, "another-user");
    await click(findButton("Filter Chat Ops", container));
    await waitUntil(() => apiGet.mock.calls.length >= 2);
    expect(apiGet.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/v2/admin/chat/sessions?limit=50&userId=another-user&status=active",
      "/api/v2/admin/chat/usage?limit=50&userId=another-user",
    ]);
    expect(window.location.search).toContain("chatEventCursor=prior");
    apiGet.mockClear();
    await click(findButton("Reset", container));
    await waitUntil(() => apiGet.mock.calls.length >= 3);
    expect(input.value).toBe("");
    expect(window.location.search).toBe("");
    expect(apiGet.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/v2/admin/chat/moderation-events?limit=50",
      "/api/v2/admin/chat/sessions?limit=50&status=active",
      "/api/v2/admin/chat/usage?limit=50",
    ]);
  });

  it("keeps the pending migration and its status check when filtering a different paged list", async () => {
    window.history.replaceState(null, "", "/admin/ops/chat?chatSessionCursor=older&chatUsageCursor=used&chatEventCursor=prior");
    const sessions = "/api/v2/admin/chat/sessions?limit=50&status=active&cursor=older";
    const filteredEvents = "/api/v2/admin/chat/moderation-events?limit=50&policyCode=example";
    apiGet.mockImplementation(async (path: string) => path === sessions
      ? { configured: true, items: [legacySession], pageInfo }
      : chatReadFixtures.get(path) ?? { configured: true, items: [], pageInfo });
    adminV2Operation.mockResolvedValueOnce({ commandId: migration.commandId, status: "accepted" })
      .mockResolvedValueOnce({ ...migration, status: "running" })
      .mockResolvedValueOnce({ ...migration, status: "succeeded" });
    await act(async () => root.render(<ToastProvider><ChatOpsWorkspace canRead canMigrateSessionRelease /></ToastProvider>));
    await waitUntil(() => Boolean(findButton("Migrate 1 pins", container)));
    await click(findButton("Migrate 1 pins", container));
    const dialog = await waitForDialog();
    await enter(dialog.querySelector<HTMLInputElement>('input[aria-label="Migration reason (≥3)"]'), "Repair withdrawn release");
    await click(findButton("Migrate pins", dialog));
    expect(container.textContent).toContain("session-legacy: running");
    apiGet.mockClear();
    await enter([...container.querySelectorAll("label")].find(label => label.textContent === "Policy code")!.querySelector("input"), "example");
    await click(findButton("Filter Chat Ops", container));
    await waitUntil(() => apiGet.mock.calls.some(([path]) => path === filteredEvents));
    expect(container.textContent).toContain(migration.commandId);
    expect(apiGet.mock.calls).toEqual([[filteredEvents]]);
    expect(window.location.search).toContain("chatSessionCursor=older");
    expect(window.location.search).toContain("chatUsageCursor=used");
    expect(window.location.search).not.toContain("chatEventCursor");
    await click(findButton("Check migration status", container));
    expect(adminV2Operation.mock.lastCall).toEqual([
      "GET /api/v2/admin/commands/:commandId", { path: { commandId: migration.commandId } },
    ]);
    expect(adminV2Operation.mock.calls.filter(([op]) => op.startsWith("POST"))).toHaveLength(1);
    expect(container.textContent).toContain("session-legacy: succeeded");
    expect(apiGet.mock.lastCall).toEqual([sessions]);
  });

  it("keeps a receiver check on the failed page and enables writes only after fresh evidence", async () => {
    const unavailable = { ...event, id: "failed-later", receiverAuthority: { ...event.receiverAuthority, disposition: "unavailable" as const } };
    adminV2Operation
      .mockResolvedValueOnce({ ...initialOutboxResponse, pageInfo: { endCursor: "after-first", hasNextPage: true } })
      .mockResolvedValueOnce({ ...outboxResponse([unavailable]), freshness: "degraded" })
      .mockResolvedValueOnce(outboxResponse([{ ...event, id: unavailable.id }]));
    await act(async () => root.render(<ChatOpsWorkspace canRead canReadMainOutbox canReplayMainOutbox />));
    await waitUntil(() => Boolean(selectCheckbox(event.id)));
    const panel = container.querySelector<HTMLElement>('[aria-labelledby="main-to-chat-failed-title"]')!;
    await click(findButton("Next page", panel));
    await waitUntil(() => Boolean(panel.textContent?.includes("failed-later")));
    expect(selectCheckbox(unavailable.id)).toBeNull();
    expect(panel.textContent).toContain("Failed deliveries are read-only");
    await click(findButton("Check receiver again", panel));
    await waitUntil(() => Boolean(selectCheckbox(unavailable.id)));
    expect(adminV2Operation.mock.calls[2]).toEqual(adminV2Operation.mock.calls[1]);
    expect(adminV2Operation.mock.calls[2]?.[1].query.get("cursor")).toBe("after-first");
    expect(selectCheckbox(unavailable.id)?.checked).toBe(false);
    expect(panel.textContent).not.toContain("Failed deliveries are read-only");
  });

  it("uses the diagnostic check time and retries a missing model independently of Main data", async () => {
    const path = "/api/v2/admin/chat/provider-health";
    const checkedAt = "2026-08-11T12:30:00.000Z";
    let restored = false;
    apiGet.mockImplementation(async (key: string) => key === path && !restored
      ? { configured: false, items: [], checkedAt, diagnostics: { reason: "unreachable", serviceUrlConfigured: true } }
      : chatReadFixtures.get(key));
    await act(async () => root.render(<ChatOpsWorkspace canRead />));
    await waitUntil(() => Boolean(container.textContent?.includes("Chat Service degraded")));
    expect(container.querySelector(`time[datetime="${checkedAt}"]`)).not.toBeNull();
    apiGet.mockClear();
    restored = true;
    await click(findButton("Check Chat model again", container));
    await waitUntil(() => Boolean(container.textContent?.includes("Chat Service connected")));
    expect(apiGet.mock.calls).toEqual([[path]]);
    expect(findButton("Check Chat model again", container)).toBeNull();
  });

  it("does not claim connected while an authority has not answered", async () => {
    let finishProviderRead: (value: unknown) => void = () => undefined;
    apiGet.mockImplementation((path: string) => path.endsWith("/provider-health")
      ? new Promise((resolve) => { finishProviderRead = resolve; })
      : Promise.resolve(chatReadFixtures.get(path)));

    await act(async () => {
      root.render(<ChatOpsWorkspace canRead />);
    });
    await waitUntil(() => apiGet.mock.calls.length === chatReadFixtures.size);
    expect(container.textContent).not.toContain("Chat Service connected");
    expect(container.textContent).toContain("Chat Service state not established yet");

    await act(async () => finishProviderRead(
      chatReadFixtures.get("/api/v2/admin/chat/provider-health"),
    ));
    await waitUntil(() => container.textContent?.includes("Chat Service connected") === true);
  });

  it("names the customer scope when sessions and usage are empty only because of it", async () => {
    apiGet.mockImplementation(async (path: string) => {
      if (path.endsWith("/chat/overview")) {
        const base = chatReadFixtures.get(path) as { overview: Record<string, unknown> };
        return { ...base, overview: { ...base.overview, dataScope: { excluded: { activeSessions: 74, usageRowsToday: 5 } } } };
      }
      if (path.includes("/chat/sessions?") || path.includes("/chat/usage?")) return { configured: true, items: [], pageInfo };
      return chatReadFixtures.get(path);
    });

    await act(async () => {
      root.render(<ChatOpsWorkspace canRead />);
    });
    await waitUntil(() => container.textContent?.includes("No customer chat sessions") === true);
    expect(container.textContent).toContain("74 internal or test records are outside the customer scope and not listed.");
    expect(container.textContent).toContain("No customer chat usage for the current product day");
    expect(container.textContent).toContain("5 internal or test records are outside the customer scope and not listed.");
    expect(container.textContent).not.toContain("No chat usage exists for the current product day");
  });

  it("separates model readiness from a successful diagnostics request and the moderation mock", async () => {
    const provider = { provider: "chat_model", adapter: "openai-compatible", ok: false, status: "degraded", error: "agent_runtime_not_ready" };
    const moderation = { provider: "chat_moderation", adapter: "mock", ok: true, status: "mock", error: "" };
    let items = [provider, moderation];
    apiGet.mockImplementation(async (path: string) => path.endsWith("/provider-health")
      ? { configured: true, items }
      : chatReadFixtures.get(path));
    await act(async () => root.render(<ChatOpsWorkspace canRead />));
    await waitUntil(() => Boolean(container.textContent?.includes(provider.error)));
    expect(container.textContent).not.toContain("Chat Service connected");
    expect(container.textContent).toContain("Chat model is not ready");
    items = [moderation];
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    expect(container.textContent).toContain("Chat model status is unavailable");
    items = [{ ...provider, ok: true, status: "ok", error: "" }, moderation];
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    expect(container.textContent).toContain("Chat Service connected");
  });

  it("identifies incompatible runtime diagnostics separately from transport failures", async () => {
    apiGet.mockImplementation(async (path: string) => path.endsWith("/provider-health")
      ? { configured: false, items: [], diagnostics: { reason: "contract_mismatch", serviceUrlConfigured: true } }
      : chatReadFixtures.get(path));
    await act(async () => root.render(<ChatOpsWorkspace canRead />));
    await waitUntil(() => Boolean(container.textContent?.includes("Chat Service degraded")));
    expect(container.textContent).toContain("Chat Service returned incompatible diagnostics.");
    expect(container.textContent).not.toContain("unreachable");
    expect(container.textContent).not.toContain("No chat providers are configured");
  });

  it("formats timestamps and booleans per column instead of printing them raw", async () => {
    const lastMessageAt = "2026-08-11T12:00:00.000Z";
    apiGet.mockImplementation(async (path: string) => {
      if (path.includes("/chat/sessions?")) return { configured: true, pageInfo, items: [{ id: "session-format", userId: "user-1", characterId: "character-1", status: "active", memoryEnabled: true, lastMessageAt, messageCount: 2 }] };
      if (path.includes("/chat/usage?")) return { configured: true, pageInfo, items: [{ userId: "user-format", unlimitedMessages: false, periodStart: lastMessageAt, messagesUsed: 3 }] };
      return chatReadFixtures.get(path);
    });
    await act(async () => { root.render(<ChatOpsWorkspace canRead />); });
    await waitUntil(() => container.textContent?.includes("session-format") === true);
    const row = (id: string) => [...container.querySelectorAll("tr")].find((node) => node.textContent?.includes(id))!;
    expect(row("session-format").textContent).not.toContain(lastMessageAt);
    expect(row("session-format").textContent).not.toContain("true");
    expect(row("session-format").textContent).toContain("yes");
    expect(row("user-format").textContent).not.toContain(lastMessageAt);
    expect(row("user-format").textContent).not.toContain("false");
    expect(row("user-format").textContent).toContain("no");
  });

  it("counts an authority request failure as degraded", async () => {
    apiGet.mockImplementation(async (path: string) => {
      if (path.endsWith("/provider-health")) throw new Error("Provider diagnostics unavailable");
      return chatReadFixtures.get(path);
    });

    await act(async () => {
      root.render(<ChatOpsWorkspace canRead />);
    });
    await waitUntil(() => apiGet.mock.calls.length === chatReadFixtures.size);
    expect(container.textContent).not.toContain("Chat Service connected");
    expect(container.textContent).toContain("Chat Service degraded · 1 of 5 authorities unavailable");
  });

  it("requeues the exact selected revision through the typed operation and refreshes", async () => {
    let reads = 0;
    adminV2Operation.mockImplementation(async (operation: string) => {
      if (operation === "GET /api/v2/admin/chat/main-outbox-events") {
        reads += 1;
        return reads === 1 ? initialOutboxResponse : emptyOutboxResponse;
      }
      if (
        operation ===
        "POST /api/v2/admin/chat/main-outbox-events/commands/replay"
      ) {
        return replayResponse;
      }
      throw new Error(`Unexpected Admin v2 operation: ${operation}`);
    });

    await act(async () => {
      root.render(
        <ToastProvider>
          <ChatOpsWorkspace
            canRead
            canReadMainOutbox
            canReplayMainOutbox
          />
        </ToastProvider>,
      );
    });
    await waitUntil(
      () =>
        container.querySelector<HTMLInputElement>(
          `input[aria-label="Select failed event ${event.id}"]`,
        ) !== null,
    );

    await waitUntil(() => apiGet.mock.calls.length === chatReadFixtures.size);
    expect(apiGet.mock.calls.map(([path]) => path).sort()).toEqual(
      [...chatReadFixtures.keys()].sort(),
    );
    await click(
      container.querySelector<HTMLInputElement>(
        `input[aria-label="Select failed event ${event.id}"]`,
      ),
    );
    await click(findButton("Replay selected", container));

    const dialog = await waitForDialog();
    const submit = findButton("Queue replay", dialog);
    expect(submit?.disabled).toBe(true);
    await enter(
      dialog.querySelector<HTMLInputElement>(
        'input[aria-label="Replay reason (≥3)"]',
      ),
      "Chat receiver is ready",
    );
    await enter(
      dialog.querySelector<HTMLInputElement>(
        'input[aria-label="Replay confirmation"]',
      ),
      MAIN_TO_CHAT_REPLAY_CONFIRMATION,
    );
    expect(submit?.disabled).toBe(false);
    await click(submit);

    await waitUntil(() => reads === 2);
    expect(adminV2Operation).toHaveBeenNthCalledWith(
      2,
      "POST /api/v2/admin/chat/main-outbox-events/commands/replay",
      {
        body: {
          events: [
            {
              id: event.id,
              expectedAttempts: 8,
              expectedUpdatedAt: event.updatedAt,
            },
          ],
          reason: {
            code: "operator_replay",
            summary: "Chat receiver is ready",
          },
          confirmation: MAIN_TO_CHAT_REPLAY_CONFIRMATION,
        },
      },
    );
    expect(document.body.textContent).toContain("requeued: 1");
    expect(container.textContent).toContain(
      "No failed Main → Chat deliveries",
    );
  });

  it("keeps event-specific outcomes after replay removes successful rows from the list", async () => {
    const stale = { ...event, id: "stale-event" };
    adminV2Operation
      .mockResolvedValueOnce(outboxResponse([event, stale]))
      .mockResolvedValueOnce({
        ...replayResponse,
        results: [...replayResponse.results, { ...replayResponse.results[0], id: stale.id, outcome: "stale" }],
      })
      .mockResolvedValueOnce(emptyOutboxResponse);
    await act(async () => root.render(<ToastProvider><ChatOpsWorkspace canRead canReadMainOutbox canReplayMainOutbox /></ToastProvider>));
    await waitUntil(() => Boolean(selectCheckbox(stale.id)));
    await click(container.querySelector('input[aria-label="Select all failed Main to Chat events"]'));
    await click(findButton("Replay selected", container));
    const dialog = await waitForDialog();
    await enter(dialog.querySelector('input[aria-label="Replay reason (≥3)"]'), "Receiver is ready");
    await enter(dialog.querySelector('input[aria-label="Replay confirmation"]'), MAIN_TO_CHAT_REPLAY_CONFIRMATION);
    await click(findButton("Queue replay", dialog));
    expect(container.textContent).toContain("No failed Main → Chat deliveries");
    const outcomes = Array.from(container.querySelectorAll('details li'), row => row.textContent);
    expect(outcomes).toContain(`${event.id} · requeued`);
    expect(outcomes).toContain(`${stale.id} · stale`);
  });

  it("shows expected target missing and records an explicit non-delivery disposition", async () => {
    let reads = 0;
    adminV2Operation.mockImplementation(async (operation: string) => {
      if (operation === "GET /api/v2/admin/chat/main-outbox-events") {
        reads += 1;
        return reads === 1
          ? outboxResponse([targetMissingEvent])
          : emptyOutboxResponse;
      }
      if (
        operation ===
        "POST /api/v2/admin/chat/main-outbox-events/commands/discard-target-missing"
      ) {
        return targetMissingResponse;
      }
      throw new Error(`Unexpected Admin v2 operation: ${operation}`);
    });

    await act(async () => {
      root.render(
        <ToastProvider>
          <ChatOpsWorkspace
            canRead
            canReadMainOutbox
            canReplayMainOutbox
            canDiscardMissingMainOutbox
          />
        </ToastProvider>,
      );
    });
    await waitUntil(() =>
      container.textContent?.includes("Expected target missing") ?? false,
    );
    await click(container.querySelector<HTMLInputElement>(
      `input[aria-label="Select failed event ${targetMissingEvent.id}"]`,
    ));
    expect(findButton("Replay selected", container)?.disabled).toBe(true);
    await click(findButton("Record target missing", container));

    const dialog = await waitForDialog();
    expect(dialog.textContent).toContain("no user-visible Chat effect was applied");
    const submit = findButton("Record target missing", dialog);
    await enter(
      dialog.querySelector<HTMLInputElement>(
        'input[aria-label="Target-missing reason (≥3)"]',
      ),
      "Attachment was removed before the terminal callback",
    );
    await enter(
      dialog.querySelector<HTMLInputElement>(
        'input[aria-label="Target-missing confirmation"]',
      ),
      MAIN_TO_CHAT_TARGET_MISSING_CONFIRMATION,
    );
    expect(submit?.disabled).toBe(false);
    await click(submit);

    await waitUntil(() => reads === 2);
    expect(adminV2Operation).toHaveBeenNthCalledWith(
      2,
      "POST /api/v2/admin/chat/main-outbox-events/commands/discard-target-missing",
      {
        body: {
          events: [{
            id: targetMissingEvent.id,
            expectedAttempts: targetMissingEvent.attempts,
            expectedUpdatedAt: targetMissingEvent.updatedAt,
            expectedEnvelopeHash: targetMissingEvent.envelopeHash,
            expectedTarget: targetMissingEvent.receiverAuthority.target,
          }],
          reason: {
            code: "receiver_target_missing",
            summary: "Attachment was removed before the terminal callback",
          },
          confirmation: MAIN_TO_CHAT_TARGET_MISSING_CONFIRMATION,
        },
      },
    );
    expect(document.body.textContent).toContain("discarded_target_missing: 1");
    expect(container.textContent).toContain(`main:${targetMissingEvent.id}`);
  });

  it("retries only the terminal command after Chat committed before Main", async () => {
    adminV2Operation.mockImplementation(async (operation: string) => {
      if (operation === "GET /api/v2/admin/chat/main-outbox-events") {
        return outboxResponse([receiverAlreadyDiscardedEvent]);
      }
      throw new Error(`Unexpected Admin v2 operation: ${operation}`);
    });

    await act(async () => {
      root.render(
        <ChatOpsWorkspace
          canRead
          canReadMainOutbox
          canReplayMainOutbox
          canDiscardMissingMainOutbox
        />,
      );
    });
    await waitUntil(() =>
      container.textContent?.includes("Target missing already recorded") ?? false,
    );
    const checkbox = container.querySelector<HTMLInputElement>(
      `input[aria-label="Select failed event ${receiverAlreadyDiscardedEvent.id}"]`,
    );
    expect(checkbox?.disabled).toBe(false);
    await click(checkbox);
    expect(findButton("Replay selected", container)?.disabled).toBe(true);
    expect(findButton("Record target missing", container)?.disabled).toBe(false);

    await click(findButton("Record target missing", container));
    const dialog = await waitForDialog();
    expect(dialog.textContent).toContain("no user-visible Chat effect was applied");
  });

  // 表格迁到 DataTable 之后，「收件方状态不安全的行不可勾选」必须还在：全选只收走可动作的那些。
  it.each([
    ["Keep replayable events (1)", "Replay selected", event, targetMissingEvent],
    ["Keep missing targets (1)", "Record target missing", targetMissingEvent, event],
  ] as const)("narrows a mixed selection explicitly and confirms the exact rows with %s", async (scope, action, chosen, other) => {
    const omitted = { ...event, id: "not-checked", receiverAuthority: { ...event.receiverAuthority, disposition: "unavailable" as const } };
    adminV2Operation.mockResolvedValue(outboxResponse([event, targetMissingEvent, omitted]));
    await act(async () => root.render(<ChatOpsWorkspace canRead canReadMainOutbox canReplayMainOutbox canDiscardMissingMainOutbox />));
    await waitUntil(() => Boolean(selectCheckbox(event.id)));
    expect(container.textContent).toContain("Read-only events awaiting receiver verification (1)");
    expect(selectCheckbox(omitted.id)?.disabled).toBe(true);
    await click(container.querySelector('input[aria-label="Select all failed Main to Chat events"]'));
    expect(findButton("Replay selected", container)?.disabled).toBe(true);
    expect(findButton("Record target missing", container)?.disabled).toBe(true);
    await click(findButton(scope, container));
    expect(selectCheckbox(chosen.id)?.checked).toBe(true);
    expect(selectCheckbox(other.id)?.checked).toBe(false);
    expect(findButton(action, container)?.disabled).toBe(false);
    await click(findButton(action, container));
    const dialog = await waitForDialog();
    expect(dialog.textContent).toContain(chosen.id);
    expect(dialog.textContent).toContain(chosen.receiverAuthority.target!.id);
    expect(dialog.textContent).not.toContain(other.id);
    expect(adminV2Operation).toHaveBeenCalledTimes(1);
  });

  it("keeps select-all scoped to the rows a command can safely touch", async () => {
    adminV2Operation.mockResolvedValue(outboxResponse([event, invalidEvent]));

    await act(async () => {
      root.render(
        <ToastProvider>
          <ChatOpsWorkspace canRead canReadMainOutbox canReplayMainOutbox />
        </ToastProvider>,
      );
    });
    await waitUntil(() => container.textContent?.includes(invalidEvent.id) ?? false);

    await click(container.querySelector<HTMLInputElement>(
      'input[aria-label="Select all failed Main to Chat events"]',
    ));

    expect(selectCheckbox(event.id)?.checked).toBe(true);
    expect(selectCheckbox(invalidEvent.id)?.checked).toBe(false);
    expect(container.textContent).toContain("1 selected");
    expect(findButton("Replay selected", container)?.disabled).toBe(false);
  });

  function selectCheckbox(id: string) {
    return container.querySelector<HTMLInputElement>(
      `input[aria-label="Select failed event ${id}"]`,
    );
  }

  it("never lets a failed page change reuse previous delivery targets, and retries the failed cursor", async () => {
    const pageTwo = { ...event, id: "main-outbox-page-2" };
    adminV2Operation
      .mockResolvedValueOnce({ ...initialOutboxResponse, pageInfo: { endCursor: "after-first", hasNextPage: true } })
      .mockRejectedValueOnce(new Error("Second delivery page unavailable"))
      .mockResolvedValueOnce(outboxResponse([pageTwo]));
    await act(async () => root.render(<ChatOpsWorkspace canRead canReadMainOutbox canReplayMainOutbox />));
    await waitUntil(() => Boolean(selectCheckbox(event.id)));
    const panel = container.querySelector<HTMLElement>('[aria-labelledby="main-to-chat-failed-title"]')!;
    await click(selectCheckbox(event.id));
    await click(findButton("Next page", panel));
    await waitUntil(() => Boolean(panel.querySelector('[role="alert"]')));
    expect(panel.textContent).not.toContain(event.id);
    expect(findButton("Replay selected", panel)).toBeNull();
    await click(findButton("Retry", panel));
    await waitUntil(() => Boolean(selectCheckbox(pageTwo.id)));
    expect(adminV2Operation.mock.calls.at(-1)?.[1].query.get("cursor")).toBe("after-first");
    expect(selectCheckbox(pageTwo.id)?.checked).toBe(false);
    expect(findButton("Previous page", panel)?.disabled).toBe(false);
  });

  it("invalidates the open confirmation and selection when refreshing receiver evidence fails", async () => {
    adminV2Operation.mockResolvedValueOnce(initialOutboxResponse).mockRejectedValueOnce(new Error("Refresh failed"));
    await act(async () => root.render(<ChatOpsWorkspace canRead canReadMainOutbox canReplayMainOutbox />));
    await waitUntil(() => Boolean(selectCheckbox(event.id)));
    await click(selectCheckbox(event.id));
    await click(findButton("Replay selected", container));
    await waitForDialog();
    await act(async () => { window.dispatchEvent(new Event(ADMIN_WORKSPACE_REFRESH_EVENT)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain("Showing the last successful snapshot from");
    expect(selectCheckbox(event.id)).toBeNull();
    expect(findButton("Replay selected", container)).toBeNull();
  });

  it("renders failed delivery evidence without selection controls for a read-only operator", async () => {
    adminV2Operation.mockResolvedValue(initialOutboxResponse);

    await act(async () => {
      root.render(
        <ChatOpsWorkspace
          canRead
          canReadMainOutbox
          canReplayMainOutbox={false}
        />,
      );
    });
    await waitUntil(() => container.textContent?.includes(event.id) ?? false);

    expect(
      container.querySelector('input[aria-label="Select all failed Main to Chat events"]'),
    ).toBeNull();
    expect(
      container.querySelector(`input[aria-label="Select failed event ${event.id}"]`),
    ).toBeNull();
    expect(findButton("Replay selected", container)).toBeNull();
    expect(container.textContent).toContain(
      "Replay unavailable · ops.deadletter.write is not granted",
    );
  });

  it("explains why a malformed durable envelope cannot be selected", async () => {
    adminV2Operation.mockResolvedValue(outboxResponse([invalidEvent]));

    await act(async () => {
      root.render(
        <ChatOpsWorkspace
          canRead
          canReadMainOutbox
          canReplayMainOutbox
        />,
      );
    });
    await waitUntil(() => container.textContent?.includes(invalidEvent.id) ?? false);

    const checkbox = container.querySelector<HTMLInputElement>(
      `input[aria-label="Select failed event ${invalidEvent.id}"]`,
    );
    expect(checkbox?.disabled).toBe(true);
    const reasonId = checkbox?.getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    expect(document.getElementById(reasonId ?? "")?.textContent).toContain(
      "Replay unavailable · invalid durable envelope",
    );
  });

  it("does not read Main outbox authority without its independent permission", async () => {
    await act(async () => {
      root.render(<ChatOpsWorkspace canRead={false} />);
    });
    await waitUntil(
      () =>
        container.textContent?.includes("ops.queue.read is not granted") ?? false,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(apiGet).not.toHaveBeenCalled();
    expect(adminV2Operation).not.toHaveBeenCalled();
  });
});

function outboxResponse(items: readonly (typeof event)[]) {
  return mainToChatOutboxEventListResponseSchema.parse({
    items,
    pageInfo,
    asOf: "2026-08-11T12:36:00.000Z",
    freshness: "fresh",
  });
}

function mockAllChatReads() {
  apiGet.mockImplementation(async (path: string) => {
    if (!chatReadFixtures.has(path)) {
      throw new Error(`Unexpected Chat read: ${path}`);
    }
    return chatReadFixtures.get(path);
  });
}

function findButton(label: string, root: ParentNode = document) {
  return (
    [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) =>
        button.getAttribute("aria-label") === label ||
        button.textContent?.trim() === label,
    ) ?? null
  );
}

async function click(element: HTMLElement | null) {
  expect(element).not.toBeNull();
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function enter(input: HTMLInputElement | null, value: string) {
  expect(input).not.toBeNull();
  await act(async () => {
    if (!input) return;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function waitForDialog() {
  await waitUntil(() => document.querySelector('[role="dialog"]') !== null);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error("Main to Chat replay dialog did not mount");
  return dialog;
}

async function waitUntil(predicate: () => boolean) {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for ChatOpsWorkspace state");
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}
