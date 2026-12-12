import { createHash, randomUUID } from "node:crypto";
import { compileCharacterSoul } from "@idream/shared";
import { FREE_DAILY_MESSAGES } from "@idream/shared/chat/limits";
import { BFF_HEADER, BFF_USER_HEADER, verifyBffContext, type BffContext } from "@idream/shared/bff";
import { CHAT_SEND_PROTOCOL_VERSION, chatSceneStateSchema, MAIN_TO_CHAT_EVENTS } from "@idream/shared/contracts";
import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/lib/db";
import { env } from "@/server/lib/env";
import { providers } from "@/server/providers";
import { attemptChatAgentRunAdmission, dispatchPendingChatAgentRuns } from "@/server/modules/chat/agent-run-admission";
import { dispatchPendingChatEvents } from "@/processes/chat-outbox";
import {
  beginChatTurn,
  cancelChatTurn,
  getChatSession,
  chatVoiceAuthority,
  commitChatTerminal,
  createChatSession,
  deleteChatMessage,
  deleteChatSession,
  editChatTurn,
  regenerateChatTurn,
} from "@/server/modules/chat/turn-ledger";
import { applyChatToolEffect } from "@/server/modules/chat/tool-effect";
import { characterReleaseSnapshotHash } from "@/server/modules/admin-v2/characters/release-snapshot";

function admissionResponse(init?: RequestInit) {
  const snapshot = JSON.parse(String(init?.body)) as { turnId: string; attempt: number };
  return Response.json({
    ok: true, turnId: snapshot.turnId, attempt: snapshot.attempt,
    duplicate: false, terminal: false, deadlineAt: new Date(Date.now() + 300_000).toISOString(),
  }, { status: 202 });
}

const USER_ID = "seed-dev-user";
const SECRET = "test-bff-secret-0123456789abcdef";
const CHARACTER_ID = `chat-ledger-character-${randomUUID()}`;
const CONTENT_ID = `chat-ledger-content-${randomUUID()}`;
const CONTENT_V2_ID = `chat-ledger-content-v2-${randomUUID()}`;
const TEST_TERMINAL_EVIDENCE = {
  authority: "test",
  prompt: {
    productPromptVersion: "companion-product-1",
    preparedTurnVersion: 4,
    systemPromptDigest: "a".repeat(64),
    soulFingerprint: "b".repeat(64),
  },
} as const;

describe("Main-owned Chat façade", () => {
  const fetchMock = vi.fn();

  it.each([true, false])("rejects a pre-cutover deleted send without a retained tombstone (paid=%s)", async allowPaidImage => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const content = "Generate one photo of the quiet garden.";
    const key = randomUUID();
    const original = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
      userId: USER_ID, sessionId, content, idempotencyKey: key, allowPaidImage });
    // Reproduce deletion before tombstones existed, rather than invoking the
    // fixed DELETE route which would retain this key.
    await prisma.chatTurn.delete({ where: { id: original.snapshot!.turnId } });
    expect(await prisma.deletedChatTurnSend.count({ where: { userId: USER_ID, conversationKey: `session:${sessionId}` } })).toBe(0);
    const jobs = await prisma.generationJob.count({ where: { userId: USER_ID } });
    const ledger = await prisma.dreamcoinLedger.findMany({ where: { userId: USER_ID }, orderBy: { id: "asc" } });
    const usage = await prisma.chatTurnUsageFact.count({ where: { userId: USER_ID } });
    fetchMock.mockClear();
    for (const body of [
      { content, ...(allowPaidImage ? { allowPaidImage: true } : {}) },
      { content, allowPaidImage, sendProtocolVersion: "chat-send-1", origin: "proactive", voiceCall: { id: "untrusted" } },
    ]) {
      const response = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
        method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify(body),
      }, false), ["chat", "sessions", sessionId, "messages"]);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ details: { reason: "chat_send_protocol_required" } });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.chatTurn.count({ where: { sessionId } })).toBe(0);
    expect(await prisma.chatTurnUsageFact.count({ where: { userId: USER_ID } })).toBe(usage);
    expect(await prisma.generationJob.count({ where: { userId: USER_ID } })).toBe(jobs);
    expect(await prisma.dreamcoinLedger.findMany({ where: { userId: USER_ID }, orderBy: { id: "asc" } })).toEqual(ledger);
  });

  it("reads a known old send receipt without admission and refuses to add a new protocol to its key", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const content = "Generate one photo of the quiet garden.";
    const key = randomUUID();
    const original = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
      userId: USER_ID, sessionId, content, idempotencyKey: key, allowPaidImage: true });
    const historical = await prisma.chatTurn.update({ where: { id: original.snapshot!.turnId }, data: {
      requestHash: createHash("sha256").update(JSON.stringify({ sessionId, content, allowPaidImage: true })).digest("hex"),
    } });
    fetchMock.mockClear();
    const replay = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify({ content, allowPaidImage: true }),
    }, false), ["chat", "sessions", sessionId, "messages"]);
    expect(replay.status).toBe(202);
    expect(await replay.json()).toMatchObject({ data: { assistantMessageId: historical.assistantMessageId, assistant: { status: "pending" } } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.chatTurn.findUniqueOrThrow({ where: { id: historical.id } })).toEqual(historical);
    const previousServiceUrl = env.CHAT_SERVICE_URL;
    env.CHAT_SERVICE_URL = undefined;
    try {
      const offlineReplay = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
        method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify({ content, allowPaidImage: true }),
      }, false), ["chat", "sessions", sessionId, "messages"]);
      expect(offlineReplay.status).toBe(202);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { env.CHAT_SERVICE_URL = previousServiceUrl; }
    const changedProtocol = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify({ content, allowPaidImage: true }),
    }), ["chat", "sessions", sessionId, "messages"]);
    expect(changedProtocol.status).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("retries one current-protocol send after a lost admission ACK without creating another Turn", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = randomUUID();
    const body = { content: "Generate one new photo of the quiet garden.", allowPaidImage: true, sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION };
    const post = () => proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify(body),
    }), ["chat", "sessions", sessionId, "messages"]);
    fetchMock.mockImplementationOnce(async () => { throw new Error("Admission ACK lost"); });
    expect((await post()).status).toBe(202);
    const original = await prisma.chatTurn.findUniqueOrThrow({ where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } } });
    expect(original).toMatchObject({ assistantStatus: "pending", imageActionMode: "paid" });
    const replay = await post();
    expect(replay.status).toBe(202);
    expect(await replay.json()).toMatchObject({ data: { assistantMessageId: original.assistantMessageId } });
    expect(await prisma.chatTurn.count({ where: { sessionId } })).toBe(1);
    expect(await prisma.chatTurnUsageFact.count({ where: { turnId: original.id } })).toBe(1);
  });

  it("allows voice for the session's immutable opening without trusting another session id", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const messageId = `opening:${sessionId}`;
    await prisma.character.update({
      where: { id: CHARACTER_ID },
      data: { currentContentVersionId: CONTENT_V2_ID },
    });

    try {
      await expect(chatVoiceAuthority(USER_ID, sessionId, messageId)).resolves.toMatchObject({
        schemaVersion: 1,
        sessionId,
        messageId,
        characterId: CHARACTER_ID,
        text: "You made it.",
        attempt: 1,
        sceneVersion: 0,
        scene: null,
        characterContentVersionId: CONTENT_ID,
      });
      await expect(chatVoiceAuthority("another-user", sessionId, messageId))
        .rejects.toThrow("Message not found");
      await expect(chatVoiceAuthority(USER_ID, sessionId, "opening:another-session"))
        .rejects.toThrow("Message not found");
    } finally {
      await prisma.character.update({
        where: { id: CHARACTER_ID },
        data: { currentContentVersionId: CONTENT_ID },
      });
    }
  });

  beforeAll(async () => {
    process.env.APP_ENV = "test";
    process.env.CHAT_SERVICE_URL = "http://chat.internal";
    process.env.CHAT_BFF_SIGNING_SECRET = SECRET;
    process.env.MAIN_WEB_URL = "http://localhost:3000";
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    const compiled = compileCharacterSoul({
      name: "Ledger Companion",
      age: 28,
      gender: "female",
      characterPromise: "A precise and warm companion.",
      detailsMarkdown: "Direct, observant, and emotionally grounded.",
    });
    if (!compiled.ok) throw new Error("fixture Soul did not compile");
    await prisma.character.create({
      data: {
        id: CHARACTER_ID,
        creatorId: USER_ID,
        name: "Ledger Companion",
        age: 28,
        description: "A precise and warm companion.",
        visibility: "private",
        status: "approved",
        appearance: {},
        advancedDetails: { imageToolEnabled: true },
        stats: { create: { chatsCount: 0 } },
      },
    });
    await prisma.characterContentVersion.create({
      data: {
        id: CONTENT_ID,
        characterId: CHARACTER_ID,
        version: 1,
        contentHash: compiled.snapshot.compiled.fingerprint,
        personaSnapshot: JSON.parse(JSON.stringify(compiled.snapshot)) as Prisma.InputJsonValue,
        openingSnapshot: { firstMessage: "You made it." },
        appearanceSnapshot: {},
        sourceType: "test",
      },
    });
    await prisma.characterContentVersion.create({
      data: {
        id: CONTENT_V2_ID,
        characterId: CHARACTER_ID,
        version: 2,
        contentHash: `${compiled.snapshot.compiled.fingerprint}-v2`,
        personaSnapshot: JSON.parse(JSON.stringify(compiled.snapshot)) as Prisma.InputJsonValue,
        openingSnapshot: { firstMessage: "Version two." },
        appearanceSnapshot: {},
        sourceType: "test",
      },
    });
    await prisma.character.update({
      where: { id: CHARACTER_ID },
      data: { currentContentVersionId: CONTENT_ID },
    });
  });

  beforeEach(async () => {
    const existingTurnIds = await prisma.chatTurn.findMany({
      where: { session: { characterId: CHARACTER_ID } },
      select: { id: true },
    });
    await prisma.mainOutboxEvent.deleteMany({
      where: {
        OR: [
          {
            eventType: MAIN_TO_CHAT_EVENTS.agentRunCancelRequestedV1,
            aggregateId: { in: existingTurnIds.map((turn) => turn.id) },
          },
          {
            eventType: { in: [
              MAIN_TO_CHAT_EVENTS.companionMemoryRebuildRequestedV1,
              MAIN_TO_CHAT_EVENTS.companionMemoryProjectRequestedV1,
              MAIN_TO_CHAT_EVENTS.companionMemoryPurgeRequestedV1,
            ] },
            aggregateId: `${USER_ID}:${CHARACTER_ID}`,
          },
        ],
      },
    });
    await prisma.chatTurnUsageFact.deleteMany({ where: { userId: USER_ID } });
    await prisma.chatTurn.deleteMany({ where: { session: { characterId: CHARACTER_ID } } });
    await prisma.recentChat.deleteMany({ where: { characterId: CHARACTER_ID } });
    await prisma.characterStats.update({
      where: { characterId: CHARACTER_ID },
      data: { chatsCount: 0 },
    });
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_url, init) => admissionResponse(init));
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.moderationEvent.deleteMany({ where: { targetType: "chat_turn" } });
    const existingTurnIds = await prisma.chatTurn.findMany({
      where: { session: { characterId: CHARACTER_ID } },
      select: { id: true },
    });
    await prisma.mainOutboxEvent.deleteMany({
      where: {
        OR: [
          { aggregateId: `${USER_ID}:${CHARACTER_ID}` },
          {
            eventType: MAIN_TO_CHAT_EVENTS.agentRunCancelRequestedV1,
            aggregateId: { in: existingTurnIds.map((turn) => turn.id) },
          },
        ],
      },
    });
    await prisma.recentChat.deleteMany({ where: { characterId: CHARACTER_ID } });
    await prisma.character.update({
      where: { id: CHARACTER_ID },
      data: { currentContentVersionId: null },
    });
    await prisma.characterContentVersion.deleteMany({
      where: { id: { in: [CONTENT_ID, CONTENT_V2_ID] } },
    });
    await prisma.character.delete({ where: { id: CHARACTER_ID } });
  });

  // SPEC: 客户端错误的 details 与 Main 信封同口径透出（如会话为何只读、去哪继续）；5xx 不透出。
  it("passes client-error details through the façade envelope", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const response = await proxyChatRequest(authRequest("/api/v1/chat/groups", {
      method: "POST",
      headers: { "x-idream-viewer-scope": `user:${USER_ID}` },
      body: JSON.stringify({}),
    }), ["chat", "groups"]);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "bad_request", details: { issues: expect.any(Array) } });
  });

  it("refuses to open a chat for a different account than the caller states", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const response = await proxyChatRequest(authRequest("/api/v1/chat/sessions", {
      method: "POST",
      headers: { "x-idream-viewer-scope": "user:someone-else" },
      body: JSON.stringify({ characterId: CHARACTER_ID }),
    }), ["chat", "sessions"]);
    expect(response.status).toBe(409);
  });

  it("keeps session reads in Main even when Chat execution is unavailable", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const created = await proxyChatRequest(authRequest("/api/v1/chat/sessions", {
      method: "POST",
      body: JSON.stringify({ characterId: CHARACTER_ID }),
    }), ["chat", "sessions"]);
    expect(created.status).toBe(201);
    expect(fetchMock).not.toHaveBeenCalled();

    const list = await proxyChatRequest(authRequest("/api/v1/chat/sessions"), ["chat", "sessions"]);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ characterId: CHARACTER_ID, memoryEnabled: true }),
    ]));
  });

  it("projects the Turn's frozen memory mode after a later session toggle and reload", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const toggle = (memoryEnabled: boolean) => proxyChatRequest(authRequest(
      `/api/v1/chat/sessions/${sessionId}/memory`,
      { method: "POST", body: JSON.stringify({ memoryEnabled }) },
    ), ["chat", "sessions", sessionId, "memory"]);
    expect((await toggle(false)).status).toBe(200);
    const begun = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION, userId: USER_ID, sessionId, content: "A temporary detail.", idempotencyKey: randomUUID() });
    expect(begun.userMessage).toMatchObject({ memoryEnabled: false });
    expect(begun.assistant).toMatchObject({ memoryEnabled: false });
    expect(begun.snapshot?.memoryEnabled).toBe(false);
    await commitChatTerminal({
      version: 1, turnId: begun.snapshot!.turnId, sessionId,
      assistantMessageId: begun.assistant.id, attempt: begun.snapshot!.attempt,
      status: "sent", content: "Temporary detail logged.", model: "test-model", promptTokens: 1, completionTokens: 1,
      ...nextSceneFixture(begun.snapshot!), terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });
    expect((await toggle(true)).status).toBe(200);
    const normal = await sendAndCommit(proxyChatRequest, sessionId, "An ordinary detail.", "All right.");
    for (let reload = 0; reload < 2; reload += 1) {
      const response = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}`), ["chat", "sessions", sessionId]);
      expect(response.status).toBe(200);
      const { data } = await response.json() as { data: { session: { memoryEnabled: boolean; messages: Array<{ id: string; memoryEnabled?: boolean }> } } };
      expect(data.session.memoryEnabled).toBe(true);
      expect(data.session.messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: begun.userMessage.id, memoryEnabled: false }),
        expect.objectContaining({ id: begun.assistant.id, memoryEnabled: false }),
        expect.objectContaining({ id: normal.userMessageId, memoryEnabled: true }),
        expect.objectContaining({ id: normal.assistantMessageId, memoryEnabled: true }),
      ]));
      expect(data.session.messages.find(message => message.id === `opening:${sessionId}`)).not.toHaveProperty("memoryEnabled");
    }
  });

  it("rejects a new Product Turn before mutation when AgentRun execution is unconfigured", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const previous = env.CHAT_SERVICE_URL;
    env.CHAT_SERVICE_URL = undefined;
    try {
      const response = await proxyChatRequest(authRequest(
        `/api/v1/chat/sessions/${sessionId}/messages`,
        {
          method: "POST",
          headers: { "idempotency-key": `runtime-preflight-${randomUUID()}` },
          body: JSON.stringify({ content: "This must not create a Turn." }),
        },
      ), ["chat", "sessions", sessionId, "messages"]);
      expect(response.status).toBe(503);
      await expect(prisma.chatTurn.count({ where: { sessionId } })).resolves.toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      env.CHAT_SERVICE_URL = previous;
    }
  });

  it("refuses SSE after Chat accepts but Main loses the admission ACK", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const begun = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION, userId: USER_ID, sessionId, content: "Admission ACK lost.", idempotencyKey: randomUUID() });
    fetchMock.mockImplementationOnce(async () => { throw new Error("Chat accepted; its ACK was lost"); });
    await expect(attemptChatAgentRunAdmission(begun.snapshot!)).resolves.toMatchObject({ admitted: false });
    expect(await prisma.chatTurn.findUniqueOrThrow({ where: { id: begun.snapshot!.turnId } }))
      .toMatchObject({ assistantStatus: "pending", admittedAt: null });
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => new Response("data: partial reply\n\n", { headers: { "content-type": "text/event-stream" } }));

    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${begun.assistant.id}/stream?attempt=1`), ["chat", "messages", begun.assistant.id, "stream"]);
    const delivered = await response.text();
    await cancelChatTurn(USER_ID, begun.assistant.id, 1);
    expect(await prisma.chatTurnUsageFact.findUniqueOrThrow({ where: { turnId: begun.snapshot!.turnId } }))
      .toMatchObject({ consumedAt: null, voidedAt: expect.any(Date) });
    expect(response.status).toBe(409);
    expect(delivered).not.toContain("partial reply");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses SSE for a deleted Main Turn even while Chat still has its stream", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const done = await sendAndCommit(proxyChatRequest, sessionId, "Private words", "Private reply");
    await deleteChatMessage(USER_ID, done.assistantMessageId);
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => new Response("data: Private reply\n\n"));
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${done.assistantMessageId}/stream?attempt=1`), ["chat", "messages", done.assistantMessageId, "stream"]);
    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["regenerate", "delete"])("rejects stale and unversioned %s even after the replacement has finished", async (operation) => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const turn = await sendAndCommit(proxyChatRequest, sessionId, "Tell me more.", "Original.");
    const id = turn.assistantMessageId;
    const regenerate = (attempt: unknown) => proxyChatRequest(authRequest(`/api/v1/messages/${id}/regenerate`, {
      method: "POST", body: JSON.stringify({ attempt }),
    }), ["messages", id, "regenerate"]);
    fetchMock.mockClear();
    const accepted = await regenerate(turn.attempt);
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toMatchObject({ assistantMessageId: id, attempt: 2 });
    await commitChatTerminal({
      version: 1, turnId: turn.id, sessionId, assistantMessageId: id, attempt: 2, status: "sent",
      content: "Replacement.", model: "test-model", promptTokens: 1, completionTokens: 2,
      ...nextSceneFixture(turn), terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });
    const remove = (attempt: unknown) => proxyChatRequest(authRequest(`/api/v1/messages/${turn.userMessageId}`, {
      method: "DELETE", body: attempt === undefined ? undefined : JSON.stringify({ attempt }),
    }), ["messages", turn.userMessageId]);
    const change = operation === "delete" ? remove : regenerate;
    for (const attempt of [turn.attempt, undefined]) {
      const stale = await change(attempt);
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ details: { reason: "version_mismatch", attempt: 2 } });
    }
    for (const invalid of [null, "2", 0, 2.5]) expect((await change(invalid)).status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await prisma.chatTurn.findUniqueOrThrow({ where: { id: turn.id } }))
      .toMatchObject({ assistantContent: "Replacement.", assistantStatus: "sent", attempt: 2 });
    expect(await prisma.chatTurnUsageFact.count({ where: { turnId: turn.id } })).toBe(1);
    if (operation === "delete") {
      expect((await remove(2)).status).toBe(200);
      expect((await remove(2)).status).toBe(404);
      expect(await prisma.chatTurnUsageFact.count({ where: { turnId: turn.id } })).toBe(1);
    }
  });

  it("revokes SSE during a racing Stop and refuses to reconnect to the cancelled attempt", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const begun = await beginChatTurn({
      sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION, userId: USER_ID, sessionId,
      content: "Stop before the reply appears.", idempotencyKey: randomUUID(),
    });
    await expect(attemptChatAgentRunAdmission(begun.snapshot!, fetch, { mode: "inline" })).resolves.toMatchObject({ admitted: true });
    const id = begun.assistant.id;
    const cancelBody = vi.fn();
    fetchMock.mockClear().mockImplementationOnce(async () => {
      await cancelChatTurn(USER_ID, id, 1);
      return new Response(new ReadableStream({ cancel: cancelBody }));
    });
    const stream = () => proxyChatRequest(authRequest(`/api/v1/chat/messages/${id}/stream?attempt=1`), ["chat", "messages", id, "stream"]);
    expect((await stream()).status).toBe(409);
    expect(cancelBody).toHaveBeenCalledTimes(1);
    expect((await stream()).status).toBe(409);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses SSE from a superseded attempt before contacting Chat", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const done = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    await regenerateChatTurn(USER_ID, done.assistantMessageId);
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => new Response("data: stale reply\n\n"));
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${done.assistantMessageId}/stream?attempt=1`), ["chat", "messages", done.assistantMessageId, "stream"]);
    expect(response.status).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rechecks Main SSE authority after an upstream handshake races regeneration", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const done = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    const cancelBody = vi.fn();
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => {
      await regenerateChatTurn(USER_ID, done.assistantMessageId);
      return new Response(new ReadableStream({ cancel: cancelBody }));
    });
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${done.assistantMessageId}/stream?attempt=1`), ["chat", "messages", done.assistantMessageId, "stream"]);
    expect(response.status).toBe(409);
    expect(cancelBody).toHaveBeenCalledTimes(1);
  });

  it("forwards only allowlisted stream headers and passes SSE retry fields through", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const done = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    fetchMock.mockImplementation(async () => new Response("retry: 1000\ndata: committed reply\n\n", { headers: {
      "content-type": "text/event-stream", "x-accel-buffering": "no", "set-cookie": "chat=internal", server: "chat-runtime", "x-chat-debug": "1",
    } }));
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${done.assistantMessageId}/stream?attempt=1`), ["chat", "messages", done.assistantMessageId, "stream"]);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("retry: 1000\ndata: committed reply\n\n");
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    for (const name of ["set-cookie", "server", "x-chat-debug"]) expect(response.headers.get(name)).toBeNull();
  });

  it.each([
    { upstream: 409, expected: 409 },
    { upstream: 404, expected: 404 },
    { upstream: 500, expected: 503 },
    { upstream: 401, expected: 503 },
  ])("maps an upstream stream refusal $upstream to a uniform $expected", async ({ upstream, expected }) => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const done = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    fetchMock.mockImplementation(async () => new Response("internal stack trace", { status: upstream, headers: { "x-chat-debug": "1" } }));
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${done.assistantMessageId}/stream?attempt=1`), ["chat", "messages", done.assistantMessageId, "stream"]);
    expect(response.status).toBe(expected);
    expect(response.headers.get("x-chat-debug")).toBeNull();
    const body = await response.json() as { error: string; message: string };
    expect(body.message).toBe("The reply stream is not available");
    expect(JSON.stringify(body)).not.toContain("stack");
  });

  it("pins a legacy SSE caller to the Main attempt and preserves reconnect transport", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const done = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => new Response("data: committed reply\n\n", { headers: { "content-type": "text/event-stream", "content-encoding": "gzip" } }));
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${done.assistantMessageId}/stream?lastEventId=12-3`, { headers: { "last-event-id": "12-3" } }), ["chat", "messages", done.assistantMessageId, "stream"]);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("committed reply");
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("cache-control")).toContain("no-store");
    const [target, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(target).searchParams.get("attempt")).toBe("1");
    expect(new URL(target).searchParams.get("lastEventId")).toBe("12-3");
    expect(new Headers(init.headers).get("last-event-id")).toBe("12-3");
    expect(verifyBffContext({ secret: env.CHAT_BFF_SIGNING_SECRET ?? SECRET, method: "GET", path: `/api/v1/messages/${done.assistantMessageId}/stream`, body: "", signature: new Headers(init.headers).get(BFF_HEADER)!, context: JSON.parse(new Headers(init.headers).get(BFF_USER_HEADER)!) as BffContext, now: Date.now() })).toEqual({ ok: true });
  });

  it.each(["admitted", "sent_before_admission_ack"])("allows SSE when Main confirms delivery through %s", async (confirmation) => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const begun = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION, userId: USER_ID, sessionId, content: "Deliver the confirmed reply.", idempotencyKey: randomUUID() });
    const snapshot = begun.snapshot!;
    if (confirmation === "admitted") {
      await expect(attemptChatAgentRunAdmission(snapshot, fetch, { mode: "inline" })).resolves.toMatchObject({ admitted: true });
    } else {
      await commitChatTerminal({
        version: 1, turnId: snapshot.turnId, sessionId, assistantMessageId: snapshot.assistantMessageId,
        attempt: snapshot.attempt, status: "sent", content: "Confirmed reply", model: "test-model",
        promptTokens: 1, completionTokens: 1, ...nextSceneFixture(snapshot), terminalEvidence: TEST_TERMINAL_EVIDENCE,
      });
      expect(await prisma.chatTurn.findUniqueOrThrow({ where: { id: snapshot.turnId } })).toMatchObject({ admittedAt: null });
    }
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => new Response("data: Confirmed reply\n\n"));
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${begun.assistant.id}/stream?attempt=1`), ["chat", "messages", begun.assistant.id, "stream"]);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Confirmed reply");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(["0", "1.5", "NaN", "9007199254740992"])("refuses an invalid SSE attempt: %s", async (attempt) => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const done = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => new Response("data: reply\n\n"));
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${done.assistantMessageId}/stream?attempt=${attempt}`), ["chat", "messages", done.assistantMessageId, "stream"]);
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires public sessions and revisions to retain live Serving authority for their published Release", async () => {
    const rolledBack = new Error("completed public Chat Release fixture");
    await expect(prisma.$transaction(async (tx) => {
      function inFixture<T>(run: (client: Prisma.TransactionClient) => Promise<T>): Promise<T> { return run(tx); }
      // Keep append-only qualification evidence in a rollback fixture. These
      // bindings execute the production reads/writes against real PostgreSQL.
      const bindings = [
        vi.spyOn(prisma.character, "findFirst").mockImplementation(tx.character.findFirst),
        vi.spyOn(prisma.characterContentVersion, "findUnique").mockImplementation(tx.characterContentVersion.findUnique),
        vi.spyOn(prisma.recentChat, "findFirst").mockImplementation(tx.recentChat.findFirst),
        vi.spyOn(prisma.recentChat, "findUnique").mockImplementation(tx.recentChat.findUnique),
        vi.spyOn(prisma.recentChat, "create").mockImplementation(tx.recentChat.create),
        vi.spyOn(prisma.recentChat, "updateMany").mockImplementation(tx.recentChat.updateMany),
        vi.spyOn(prisma.chatTurn, "findFirst").mockImplementation(tx.chatTurn.findFirst),
        vi.spyOn(prisma.moderationEvent, "create").mockImplementation(tx.moderationEvent.create),
        vi.spyOn(prisma, "$transaction").mockImplementation(inFixture),
      ];
      try {
        const suffix = randomUUID();
        const userId = `public-chat-user-${suffix}`;
        const creatorId = `public-chat-creator-${suffix}`;
        const characterId = `public-chat-character-${suffix}`;
        const contentId = `public-chat-content-${suffix}`;
        const contentV2Id = `public-chat-content-v2-${suffix}`;
        const releaseId = `public-chat-release-${suffix}`;
        const releaseV2Id = `public-chat-release-v2-${suffix}`;
        const visualId = `public-chat-visual-${suffix}`;
        const projectId = `project-${suffix}`;
        const placements = ["avatar", "hero", "chat"].map(slot => ({
          slotKey: `character_${slot}`,
          assetId: `public-chat-${slot}-${suffix}`,
          slotVersion: 1,
        }));
        const assetIds = placements.map(placement => placement.assetId);
        await tx.user.createMany({
          data: [
            // Public Release reads require customer provenance; reserved .test
            // domains are fixtures even when their stored class says customer.
            { id: userId, email: `${suffix}@chat.invalid`, emailVerified: true, dataClass: "customer" },
            { id: creatorId, email: `creator-${suffix}@chat.invalid`, emailVerified: true, dataClass: "customer" },
          ],
        });
        await tx.character.create({
          data: {
            id: characterId,
            creatorId,
            source: "user",
            name: "Released Companion",
            age: 26,
            description: "Release-only public fixture.",
            visibility: "public",
            status: "approved",
            appearance: {},
            advancedDetails: {},
          },
        });
        function fixtureSoul(version: number) {
          const soul = compileCharacterSoul({
            name: "Released Companion", age: 26, gender: "female",
            characterPromise: "A warm and observant companion.",
            detailsMarkdown: `The immutable character voice for release ${version}.`,
          });
          if (!soul.ok) throw new Error("Invalid public fixture Soul");
          return soul.snapshot;
        }
        const firstSoul = fixtureSoul(1);
        await tx.characterContentVersion.create({
          data: {
            id: contentId,
            characterId,
            version: 1,
            contentHash: firstSoul.compiled.fingerprint,
            personaSnapshot: JSON.parse(JSON.stringify(firstSoul)),
            openingSnapshot: { firstMessage: "Hello." },
            appearanceSnapshot: {},
            sourceType: "test",
          },
        });
        // An unqualified public Character is outside the direct-link audience.
        await expect(createChatSession(userId, { characterId })).rejects.toMatchObject({ status: 404 });
        await tx.mediaAsset.createMany({
          data: assetIds.map(id => ({
            id, ownerId: creatorId, characterId, type: "image",
            url: `/user-content/${id}/content.webp`, storageKey: `tests/${id}.webp`,
            contentType: "image/webp", visibility: "public_pack", safetyStatus: "passed",
            metadata: { synthetic: false, provider: "pipeline" },
          })),
        });
        await tx.character.update({
          where: { id: characterId },
          data: { imageAssetId: assetIds[0], currentContentVersionId: contentId },
        });
        await tx.characterProject.create({ data: { id: projectId, characterId } });

        async function publishFixtureRelease(id: string, contentVersionId: string, revision: number) {
          const revisionId = `${id}-revision`;
          await tx.characterRevision.create({
            data: { id: revisionId, projectId, revision, characterContentVersionId: contentVersionId, projectSnapshot: {} },
          });
          const releasePlacements = placements.map(placement => ({
            ...placement,
            runId: `${id}:${placement.slotKey}:run`,
            itemId: `${id}:${placement.slotKey}:item`,
            reviewDecisionId: `${id}:${placement.slotKey}:decision`,
            generationJobId: `${id}:${placement.slotKey}:job`,
          }));
          const snapshot = {
            projectId, revisionId, characterContentVersionId: contentVersionId,
            visualProfileId: visualId, visualProfileVersion: 3, referenceSetRevisionId: null,
            generationProvenance: {
              schemaVersion: "character-release-generation-provenance-v2",
              policyVersion: "character-release-policy-v2",
              requiredReleaseRoute: {
                routeFingerprint: `${id}:route`, matrixKey: "chat-session-release-fixture",
                generationProfileKey: "chat-session-image-profile", generationProfileVersion: 1,
                workflowKey: "qwen-image-edit-img2img", workflowVersion: 2,
              },
              placements: releasePlacements.map(placement => ({ ...placement, provider: "pipeline" })),
            },
            releasePlacementManifest: { schemaVersion: 2, placements: releasePlacements },
          };
          const release = await tx.characterRelease.create({
            data: { id, ...snapshot, snapshotHash: characterReleaseSnapshotHash(snapshot),
              readiness: "ready", status: "published", publishedAt: new Date() },
          });
          const validation = await tx.releaseValidationRun.create({
            data: { releaseId: id, snapshotHash: release.snapshotHash,
              policyVersion: "character-release-policy-v2", result: "passed", finishedAt: new Date() },
          });
          await tx.publicCatalogQualification.create({
            data: { releaseId: id, releaseSnapshotHash: release.snapshotHash,
              kind: "generated_release", validationRunId: validation.id,
              evidence: { schemaVersion: "public-catalog-qualification-v1", policyVersion: "character-release-policy-v2" } },
          });
        }
        await tx.characterVisualProfile.create({
          data: {
            id: visualId,
            characterId,
            version: 3,
            status: "active",
            identityPrompt: "exact released identity",
            faceTraits: {},
            hairTraits: {},
            bodyTraits: {},
            signatureTraits: {},
            styleTraits: {},
            anchorAssetIds: [],
            adapterRefs: [],
            createdFrom: "test",
          },
        });
        await publishFixtureRelease(releaseId, contentId, 1);
        await tx.characterServing.create({
          data: { characterId, currentReleaseId: releaseId, state: "live" },
        });

        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        const session = await createChatSession(userId, { characterId });
        await expect(tx.recentChat.findUniqueOrThrow({ where: { sessionId: session.id } }))
          .resolves.toMatchObject({
            characterContentVersionId: contentId,
            characterReleaseId: releaseId,
            characterVisualProfileId: visualId,
            characterVisualProfileVersion: 3,
          });

        const saved = await tx.chatTurn.create({ data: {
          id: `public-chat-turn-${suffix}`, sessionId: session.id,
          idempotencyKey: `public-chat-saved-${suffix}`, requestHash: "saved-public-turn",
          userMessageId: `public-chat-user-message-${suffix}`, assistantMessageId: `public-chat-assistant-message-${suffix}`,
          userContent: "A saved user message.", assistantContent: "A saved public companion reply.", assistantStatus: "sent",
          memoryEnabled: true, terminalAt: new Date(), statsCountedAt: new Date(),
          characterContentVersionId: contentId, characterReleaseId: releaseId,
          characterVisualProfileId: visualId, characterVisualProfileVersion: 3,
        } });
        const now = new Date();
        const usage = await tx.chatTurnUsageFact.create({ data: {
          turnId: saved.id, userId, productDay: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())),
        } });
        async function expectRevisionsDenied() {
          // Serving can be revoked while its old session remains active. Both
          // revision entry points must fail before erasing the saved reply.
          await expect(regenerateChatTurn(userId, saved.assistantMessageId)).rejects.toMatchObject({ status: 410 });
          await expect(editChatTurn(userId, saved.userMessageId, "This replacement must not run.", { expectedAttempt: saved.attempt })).rejects.toMatchObject({ status: 410 });
          expect(await tx.recentChat.findUniqueOrThrow({ where: { sessionId: session.id } })).toMatchObject({ status: "active" });
          expect(await tx.chatTurn.findUniqueOrThrow({ where: { id: saved.id } })).toEqual(saved);
          expect(await tx.chatTurnUsageFact.findUniqueOrThrow({ where: { turnId: saved.id } })).toEqual(usage);
          expect(await tx.mainOutboxEvent.count({ where: { aggregateId: `${userId}:${characterId}` } })).toBe(0);
        }
        await tx.characterServing.update({ where: { characterId }, data: { state: "paused" } });
        await expectRevisionsDenied();
        await tx.characterServing.update({ where: { characterId }, data: { state: "live" } });

        const secondSoul = fixtureSoul(2);
        await tx.characterContentVersion.create({
          data: {
            id: contentV2Id,
            characterId,
            version: 2,
            contentHash: secondSoul.compiled.fingerprint,
            personaSnapshot: JSON.parse(JSON.stringify(secondSoul)),
            openingSnapshot: { firstMessage: "Hello from release two." },
            appearanceSnapshot: {},
            sourceType: "test",
          },
        });
        await publishFixtureRelease(releaseV2Id, contentV2Id, 2);
        await tx.character.update({ where: { id: characterId }, data: { currentContentVersionId: contentV2Id } });
        await tx.characterServing.update({
          where: { characterId },
          data: { currentReleaseId: releaseV2Id },
        });
        await expectRevisionsDenied();

        const replacement = await createChatSession(userId, { characterId });
        expect(replacement.id).not.toBe(session.id);
        await expect(tx.recentChat.findUniqueOrThrow({ where: { sessionId: session.id } }))
          .resolves.toMatchObject({ status: "archived", activeKey: null });
        await expect(tx.recentChat.findUniqueOrThrow({ where: { sessionId: replacement.id } }))
          .resolves.toMatchObject({
            status: "active",
            activeKey: `${userId}:${characterId}`,
            characterContentVersionId: contentV2Id,
            characterReleaseId: releaseV2Id,
          });

        await tx.characterServing.update({
          where: { characterId },
          data: { state: "paused" },
        });
        await expect(beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
          userId,
          sessionId: replacement.id,
          content: "This must not run after Serving is paused.",
          idempotencyKey: `paused-serving-${suffix}`,
        })).rejects.toThrow("active Serving Release");
        await expect(tx.chatTurn.count({ where: { sessionId: replacement.id } })).resolves.toBe(0);

        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        throw rolledBack;
      } finally {
        bindings.reverse().forEach(binding => binding.mockRestore());
      }
    }, { timeout: 10_000 })).rejects.toBe(rolledBack);
  });

  it("commits one Main Turn before admitting one signed local AgentRun", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `send-${randomUUID()}`;
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Tell me something honest." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    expect(response.status).toBe(202);
    const payload = await response.json() as {
      data: { userMessage: { id: string }; assistant: { id: string }; streamUrl: string };
    };
    expect(payload.data.streamUrl).toContain(payload.data.assistant.id);
    const turn = await prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    });
    expect(turn).toMatchObject({
      userMessageId: payload.data.userMessage.id,
      assistantMessageId: payload.data.assistant.id,
      assistantStatus: "generating",
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { headers: Headers; body: string }];
    expect(url).toMatch(/\/internal\/agent-runs$/u);
    const context = JSON.parse(init.headers.get("x-idream-bff-user")!) as BffContext;
    expect(context.authority?.character?.contentVersion?.contentVersionId).toBe(CONTENT_ID);
    expect(verifyBffContext({
      secret: env.CHAT_BFF_SIGNING_SECRET ?? SECRET,
      signature: init.headers.get("x-idream-bff")!,
      context,
      method: "POST",
      path: "/internal/agent-runs",
      body: String(init.body),
      now: Date.now(),
    })).toEqual({ ok: true });
  });

  it.each(["late", "lost"])("returns the committed reply when the admission ACK is %s", async fault => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    fetchMock.mockClear().mockImplementationOnce(async (_url, init) => {
      const snapshot = JSON.parse(String(init?.body));
      await commitChatTerminal({
        version: 1, turnId: snapshot.turnId, sessionId, assistantMessageId: snapshot.assistantMessageId,
        attempt: snapshot.attempt, status: "sent", content: "Already here.", model: "test-model",
        promptTokens: 1, completionTokens: 1, ...nextSceneFixture(snapshot), terminalEvidence: TEST_TERMINAL_EVIDENCE,
      });
      if (fault === "lost") throw new Error("Controlled lost admission ACK after commit");
      return Response.json({ ok: true, turnId: snapshot.turnId, attempt: snapshot.attempt,
        duplicate: false, terminal: false, deadlineAt: new Date(Date.now() + 300_000).toISOString() }, { status: 202 });
    });
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST", headers: { "idempotency-key": randomUUID() }, body: JSON.stringify({ content: "Are you there?" }),
    }), ["chat", "sessions", sessionId, "messages"]);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ data: {
      assistant: { status: "sent", content: "Already here.", attempt: 1 }, streamUrl: null,
    } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["edit", "late"],
    ["regenerate", "lost"],
    ["edit", "superseded"],
    ["regenerate", "deleted"],
  ])("reconciles the exact %s revision after a %s admission ACK", async (operation, fault) => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const turn = await sendAndCommit(proxyChatRequest, sessionId, "First", "Original reply");
    const { userMessageId, assistantMessageId } = turn;
    fetchMock.mockClear().mockImplementationOnce(async (_url, init) => {
      const snapshot = JSON.parse(String(init?.body));
      await commitChatTerminal({
        version: 1, turnId: turn.id, sessionId, assistantMessageId, attempt: snapshot.attempt,
        status: "sent", content: "Revised reply", model: "test-model", promptTokens: 1, completionTokens: 1,
        ...nextSceneFixture(snapshot), terminalEvidence: TEST_TERMINAL_EVIDENCE,
      });
      if (fault === "superseded") await regenerateChatTurn(USER_ID, assistantMessageId, snapshot.attempt);
      if (fault === "deleted") await deleteChatMessage(USER_ID, assistantMessageId, snapshot.attempt);
      if (fault === "late") return admissionResponse(init);
      throw new Error("Controlled lost revision admission ACK");
    });
    const response = operation === "edit"
      ? await proxyChatRequest(authRequest(`/api/v1/messages/${userMessageId}`, {
          method: "PATCH", headers: { "idempotency-key": randomUUID() },
          body: JSON.stringify({ content: "Edited message", attempt: turn.attempt }),
        }), ["messages", userMessageId])
      : await proxyChatRequest(authRequest(`/api/v1/messages/${assistantMessageId}/regenerate`, {
          method: "POST", body: JSON.stringify({ attempt: turn.attempt }),
        }), ["messages", assistantMessageId, "regenerate"]);
    const current = await prisma.chatTurn.findUnique({ where: { id: turn.id } });
    expect(fetchMock).toHaveBeenCalledOnce();
    if (fault === "superseded" || fault === "deleted") {
      if (fault === "deleted") expect(current).toBeNull();
      else expect(current).toMatchObject({ attempt: 3, assistantStatus: "pending" });
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ details: { reason: "version_mismatch" } });
    } else {
      expect(current).toMatchObject({ attempt: 2, assistantStatus: "sent" });
      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toEqual({ assistantMessageId, attempt: 2, status: "sent", streamUrl: null });
    }
  });

  it("persists the exact configured deadline from the matching admission ACK", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const deadlineAt = new Date(Date.now() + 600_000).toISOString();
    fetchMock.mockImplementation(async (_url, init) => {
      const snapshot = JSON.parse(String(init?.body)) as { turnId: string; attempt: number };
      return Response.json({ ok: true, turnId: snapshot.turnId, attempt: snapshot.attempt, duplicate: false, terminal: false, deadlineAt }, { status: 202 });
    });
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST", headers: { "idempotency-key": randomUUID() }, body: JSON.stringify({ content: "Take the configured time." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    expect(response.status).toBe(202);
    expect(await prisma.chatTurn.findFirstOrThrow({ where: { sessionId } }))
      .toMatchObject({ assistantStatus: "generating", executionDeadlineAt: new Date(deadlineAt) });
  });

  it.each(["missing_deadline", "invalid_deadline", "wrong_turn", "wrong_attempt", "terminal"] as const)("keeps admission pending for an unusable ACK: %s", async (fault) => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    fetchMock.mockImplementation(async (_url, init) => {
      const snapshot = JSON.parse(String(init?.body)) as { turnId: string; attempt: number };
      return Response.json({
        ok: true, turnId: fault === "wrong_turn" ? "another-turn" : snapshot.turnId,
        attempt: fault === "wrong_attempt" ? snapshot.attempt + 1 : snapshot.attempt,
        duplicate: false, terminal: fault === "terminal",
        ...(fault === "missing_deadline" ? {} : { deadlineAt: fault === "invalid_deadline" ? "not-a-date" : new Date(Date.now() + 300_000).toISOString() }),
      }, { status: 202 });
    });
    await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST", headers: { "idempotency-key": randomUUID() }, body: JSON.stringify({ content: "Validate the execution commitment." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    expect(await prisma.chatTurn.findFirstOrThrow({ where: { sessionId } }))
      .toMatchObject({ assistantStatus: "pending", executionDeadlineAt: null, admittedAt: null, admissionLeaseToken: null });
  });

  it("keeps a committed Turn pending when Chat is unavailable and admits it on retry", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `retry-${randomUUID()}`;
    fetchMock.mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }));

    const response = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Wait for the runtime." }),
    }), ["chat", "sessions", sessionId, "messages"]);

    expect(response.status).toBe(202);
    await expect(prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    })).resolves.toMatchObject({ assistantStatus: "pending" });

    fetchMock.mockImplementation(async (_url, init) => admissionResponse(init));
    await prisma.chatTurn.updateMany({
      where: { sessionId, idempotencyKey: key },
      data: { admissionNextRunAt: new Date(0) },
    });
    await expect(dispatchPendingChatAgentRuns()).resolves.toEqual({ admitted: 1, pending: 0, expired: 0 });
    await expect(prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    })).resolves.toMatchObject({ assistantStatus: "generating" });
  });

  it("continues a pending admission batch after one frozen snapshot is corrupt", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `valid-after-corrupt-${randomUUID()}`;
    fetchMock.mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }));
    await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Do not let an earlier bad snapshot starve this Turn." }),
    }), ["chat", "sessions", sessionId, "messages"]);

    const corruptSessionId = `corrupt-session-${randomUUID()}`;
    const corruptTurnId = `corrupt-turn-${randomUUID()}`;
    await prisma.recentChat.create({
      data: {
        sessionId: corruptSessionId,
        userId: USER_ID,
        characterId: CHARACTER_ID,
        status: "active",
        activeKey: null,
        memoryEnabled: true,
        characterContentVersionId: CONTENT_ID,
      },
    });
    await prisma.chatTurn.create({
      data: {
        id: corruptTurnId,
        sessionId: corruptSessionId,
        idempotencyKey: `corrupt-${randomUUID()}`,
        requestHash: "corrupt-snapshot-fixture",
        userMessageId: `corrupt-user-${randomUUID()}`,
        assistantMessageId: `corrupt-assistant-${randomUUID()}`,
        userContent: "corrupt fixture",
        userStatus: "sent",
        assistantContent: "",
        assistantStatus: "pending",
        characterContentVersionId: CONTENT_ID,
        memoryEnabled: true,
        executionSnapshot: { invalid: true },
        admissionNextRunAt: new Date(0),
      },
    });
    await prisma.chatTurn.updateMany({
      where: { sessionId, idempotencyKey: key },
      data: { admissionNextRunAt: new Date(1) },
    });
    fetchMock.mockClear();
    fetchMock.mockImplementation(async (_url, init) => admissionResponse(init));

    await expect(dispatchPendingChatAgentRuns()).resolves.toEqual({ admitted: 1, pending: 1, expired: 0 });
    expect(fetchMock).toHaveBeenCalledOnce();
    await expect(prisma.chatTurn.findUniqueOrThrow({ where: { id: corruptTurnId } }))
      .resolves.toMatchObject({
        assistantStatus: "pending",
        admissionAttempts: 1,
        admissionLastError: expect.objectContaining({
          message: expect.stringContaining("invalid frozen execution snapshot"),
        }),
      });
    await expect(prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    })).resolves.toMatchObject({ assistantStatus: "generating" });
  });

  it("sends a durable cancel fence when Main changes during AgentRun admission", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `late-admission-${randomUUID()}`;
    fetchMock.mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/internal/agent-runs")) {
        const snapshot = JSON.parse(String(init?.body)) as { turnId: string };
        await prisma.chatTurn.update({
          where: { id: snapshot.turnId },
          data: { assistantStatus: "cancelled", terminalAt: new Date() },
        });
        return admissionResponse(init);
      }
      return Response.json({ ok: true });
    });

    await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Cancel the late admission." }),
    }), ["chat", "sessions", sessionId, "messages"]);

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(expect.arrayContaining([
      expect.stringMatching(/\/internal\/agent-runs$/u),
      expect.stringMatching(/\/internal\/agent-runs\/[^/]+\/1\/cancel$/u),
    ]));
    await expect(prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    })).resolves.toMatchObject({ assistantStatus: "cancelled" });
  });

  it("does not let an expired admission owner cancel the same run after a newer owner converges", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `stale-admission-${randomUUID()}`;
    fetchMock.mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/internal/agent-runs")) {
        const snapshot = JSON.parse(String(init?.body)) as { turnId: string };
        await prisma.chatTurn.update({
          where: { id: snapshot.turnId },
          data: {
            assistantStatus: "generating",
            admissionLeaseToken: null,
            admissionLeaseUntil: null,
          },
        });
        return admissionResponse(init);
      }
      return Response.json({ ok: true });
    });

    const response = await proxyChatRequest(authRequest(
      `/api/v1/chat/sessions/${sessionId}/messages`,
      {
        method: "POST",
        headers: { "idempotency-key": key },
        body: JSON.stringify({ content: "Converge the exact admitted run." }),
      },
    ), ["chat", "sessions", sessionId, "messages"]);

    expect(response.status).toBe(202);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      expect.stringMatching(/\/internal\/agent-runs$/u),
    ]);
    await expect(prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    })).resolves.toMatchObject({ assistantStatus: "generating" });
  });

  it("retries with the Turn's immutable Character pin after the Session advances", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `pin-${randomUUID()}`;
    fetchMock.mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }));
    await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Keep the admitted persona exact." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    await prisma.recentChat.update({
      where: { sessionId },
      data: {
        characterContentVersionId: CONTENT_V2_ID,
        contextRevision: { increment: 1 },
      },
    });
    fetchMock.mockClear();
    fetchMock.mockImplementation(async (_url, init) => admissionResponse(init));
    await prisma.chatTurn.updateMany({
      where: { sessionId, idempotencyKey: key },
      data: { admissionNextRunAt: new Date(0) },
    });

    await dispatchPendingChatAgentRuns();

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit & { headers: Headers; body: string }];
    const context = JSON.parse(init.headers.get("x-idream-bff-user")!) as BffContext;
    expect(context.authority?.character?.contentVersion?.contentVersionId).toBe(CONTENT_ID);
    expect(JSON.parse(String(init.body))).toMatchObject({
      characterContentVersionId: CONTENT_ID,
      characterReleaseId: null,
      characterVisualProfileId: null,
      characterVisualProfileVersion: null,
      contextRevision: 0,
    });
  });

  it("commits without a lock inversion against a concurrent user-first Chat mutation", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const begun = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
      userId: USER_ID, sessionId, content: "Stay with me.", idempotencyKey: `lock-order-${randomUUID()}`,
    });
    const userLocked = Promise.withResolvers<number>();
    const continueMutation = Promise.withResolvers<void>();
    const mutation = prisma.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${USER_ID} FOR UPDATE`;
      userLocked.resolve(pid);
      await continueMutation.promise;
      await tx.$queryRaw`SELECT "sessionId" FROM "recent_chats" WHERE "sessionId" = ${sessionId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "chat_turns" WHERE id = ${begun.snapshot!.turnId} FOR UPDATE`;
    }, { timeout: 10_000 });
    const pid = await userLocked.promise;
    const terminal = commitChatTerminal({
      version: 1, turnId: begun.snapshot!.turnId, sessionId,
      assistantMessageId: begun.assistant.id, attempt: 1, status: "sent",
      content: "I’m here.", model: "test-model", promptTokens: 10, completionTokens: 3,
      ...nextSceneFixture(begun.snapshot!), terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });
    // Attach rejection handlers before deliberately creating contention.
    const settled = Promise.allSettled([mutation, terminal]);
    try {
      await vi.waitFor(async () => {
        const rows = await prisma.$queryRaw<Array<{ blocked: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND ${pid} = ANY(pg_blocking_pids(pid))
          ) AS blocked`;
        expect(rows[0]?.blocked).toBe(true);
      }, { timeout: 2_000, interval: 10 });
    } finally {
      continueMutation.resolve();
    }
    const results = await settled;
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
    expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(results[1]).toMatchObject({ value: { accepted: true } });
  });

  it("stores only the selected final reply after Main acknowledges the terminal CAS", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `terminal-${randomUUID()}`;
    const sent = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Stay with me." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    const body = await sent.json() as { data: { assistant: { id: string } } };
    const turn = await prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    });
    const committed = await commitChatTerminal({
      version: 1,
      turnId: turn.id,
      sessionId,
      assistantMessageId: turn.assistantMessageId,
      attempt: 1,
      status: "sent",
      content: "I’m here.",
      model: "test-model",
      promptTokens: 10,
      completionTokens: 3,
      sceneVersion: 1,
      scene: {
        schemaVersion: 1,
        version: 1,
        location: null,
        time: null,
        participants: [],
        emotionalBeat: "calm",
        unresolvedThreads: [],
      },
      terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });
    expect(committed.accepted).toBe(true);

    const detail = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}`), ["chat", "sessions", sessionId]);
    const detailBody = await detail.json() as { data: { session: { messages: Array<{ id: string; content: string }> } } };
    expect(detailBody.data.session.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: body.data.assistant.id, content: "I’m here." }),
    ]));
    expect(await prisma.chatTurn.count({ where: { id: turn.id } })).toBe(1);
    await expect(prisma.characterStats.findUniqueOrThrow({
      where: { characterId: CHARACTER_ID },
    })).resolves.toMatchObject({ chatsCount: 1 });

    await expect(commitChatTerminal({
      version: 1,
      turnId: turn.id,
      sessionId,
      assistantMessageId: turn.assistantMessageId,
      attempt: 1,
      status: "sent",
      content: "I’m here.",
      model: "test-model",
      promptTokens: 10,
      completionTokens: 3,
      sceneVersion: 1,
      scene: {
        schemaVersion: 1,
        version: 1,
        location: null,
        time: null,
        participants: [],
        emotionalBeat: "calm",
        unresolvedThreads: [],
      },
      terminalEvidence: TEST_TERMINAL_EVIDENCE,
    })).resolves.toMatchObject({ duplicate: true });
    await expect(prisma.mainOutboxEvent.findFirst({
      where: {
        eventType: MAIN_TO_CHAT_EVENTS.companionMemoryProjectRequestedV1,
        aggregateId: `${USER_ID}:${CHARACTER_ID}`,
        status: "pending",
      },
    })).resolves.toBeTruthy();
    await expect(commitChatTerminal({
      version: 1,
      turnId: turn.id,
      sessionId,
      assistantMessageId: turn.assistantMessageId,
      attempt: 1,
      status: "sent",
      content: "I’m here.",
      model: "test-model",
      promptTokens: 999,
      completionTokens: 3,
      sceneVersion: 1,
      scene: {
        schemaVersion: 1,
        version: 1,
        location: null,
        time: null,
        participants: [],
        emotionalBeat: "calm",
        unresolvedThreads: [],
      },
      terminalEvidence: TEST_TERMINAL_EVIDENCE,
    })).rejects.toThrow("lost the active attempt CAS");

    fetchMock.mockClear();
    const replay = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Stay with me." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    expect(replay.status).toBe(202);
    await expect(replay.json()).resolves.toMatchObject({ data: { streamUrl: null } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("echoes the cancelled attempt so the browser can bind its Stop receipt", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const begun = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION, userId: USER_ID, sessionId, content: "Stop the observed run.", idempotencyKey: randomUUID() });
    fetchMock.mockImplementation(async () => Response.json({ ok: true, active: false }));
    const response = await proxyChatRequest(authRequest(`/api/v1/messages/${begun.assistant.id}/cancel`, {
      method: "POST", body: JSON.stringify({ attempt: begun.snapshot!.attempt }),
    }), ["messages", begun.assistant.id, "cancel"]);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, attempt: 1, cancelled: true });
  });

  it("rejects a delayed Stop for a superseded attempt without cancelling its replacement", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const done = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    const revised = await regenerateChatTurn(USER_ID, done.assistantMessageId);
    fetchMock.mockClear();
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${done.assistantMessageId}/cancel`, {
      method: "POST", body: JSON.stringify({ attempt: 1 }),
    }), ["chat", "messages", done.assistantMessageId, "cancel"]);
    expect(response.status).toBe(409);
    expect(await prisma.chatTurn.findUniqueOrThrow({ where: { id: revised.snapshot.turnId } }))
      .toMatchObject({ attempt: 2, assistantStatus: "pending", terminalAt: null });
    expect(await prisma.mainOutboxEvent.count({ where: { aggregateId: revised.snapshot.turnId, eventType: MAIN_TO_CHAT_EVENTS.agentRunCancelRequestedV1 } })).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("applies concurrent copies of a keyed edit once and replays its terminal receipt", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const turn = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    const key = randomUUID();
    const request = (body: object, idempotencyKey?: string) => proxyChatRequest(authRequest(`/api/v1/messages/${turn.userMessageId}`, {
      method: "PATCH", headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : {}, body: JSON.stringify(body),
    }), ["messages", turn.userMessageId]);
    const body = { content: "Generate a picture of the coast.", attempt: 1, allowPaidImage: true };
    fetchMock.mockClear();
    const responses = await Promise.all([request(body, key), request(body, key)]);
    for (const response of responses) {
      expect(response.status).toBe(202);
      await expect(response.json()).resolves.toMatchObject({ attempt: 2, assistantMessageId: turn.assistantMessageId });
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const revised = await prisma.chatTurn.findUniqueOrThrow({ where: { id: turn.id } });
    expect(revised).toMatchObject({ attempt: 2, userContent: body.content, imageActionMode: "paid" });
    await commitChatTerminal({
      version: 1, turnId: turn.id, sessionId, assistantMessageId: turn.assistantMessageId, attempt: 2,
      status: "sent", content: "Second reply", model: "test-model", promptTokens: 1, completionTokens: 1,
      ...nextSceneFixture(revised), terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });
    fetchMock.mockClear();
    const replay = await request(body, key);
    expect(replay.status).toBe(202);
    await expect(replay.json()).resolves.toMatchObject({ attempt: 2, status: "sent", streamUrl: null });
    const differentAuthorization = await request({ ...body, allowPaidImage: false }, key);
    expect(differentAuthorization.status).toBe(409);
    await expect(differentAuthorization.json()).resolves.toMatchObject({ details: { reason: "edit_key_conflict" } });
    const staleObservedAttempt = await request({ content: body.content, attempt: 1 });
    expect(staleObservedAttempt.status).toBe(409);
    await expect(staleObservedAttempt.json()).resolves.toMatchObject({ details: { reason: "version_mismatch", cause: "edit_attempt_changed", attempt: 2 } });
    expect((await request({ ...body, attempt: "2" })).status).toBe(400);
    expect((await request({ ...body, allowPaidImage: "true" })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    await settleMemoryRebuildAndTurn(turn.id);
    const regenerateKey = randomUUID();
    const sameText = { content: body.content, attempt: 2 };
    expect((await request(sameText, regenerateKey)).status).toBe(202);
    const repeatedRegenerate = await request(sameText, regenerateKey);
    expect(repeatedRegenerate.status).toBe(202);
    await expect(repeatedRegenerate.json()).resolves.toMatchObject({ attempt: 3 });
    await expect(prisma.chatTurn.findUniqueOrThrow({ where: { id: turn.id } })).resolves.toMatchObject({
      attempt: 3, imageActionMode: "paid", executionSnapshot: { userMessageRevision: 2 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses an attempt-less edit even with a recorded legacy key, without admission", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const original = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    const content = "A corrected message.";
    const edit = await editChatTurn(USER_ID, original.userMessageId, content, { expectedAttempt: original.attempt });
    const key = randomUUID();
    await prisma.chatTurnEditReceipt.create({
      data: {
        turnId: original.id, idempotencyKey: key, attempt: edit.attempt,
        requestHash: createHash("sha256").update(JSON.stringify({ content, expectedAttempt: null, allowPaidImage: false })).digest("hex"),
      },
    });
    fetchMock.mockClear();
    const replay = await proxyChatRequest(authRequest(`/api/v1/messages/${original.userMessageId}`, {
      method: "PATCH", headers: { "idempotency-key": key }, body: JSON.stringify({ content }),
    }), ["messages", original.userMessageId]);
    expect(replay.status).toBe(409);
    await expect(replay.json()).resolves.toMatchObject({ details: { reason: "version_mismatch", cause: "edit_attempt_required", attempt: edit.attempt } });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(prisma.chatTurn.findUniqueOrThrow({ where: { id: original.id } })).resolves.toMatchObject({
      attempt: edit.attempt, assistantStatus: "pending", admissionAttempts: 0,
    });
  });

  it.each([{}, { attempt: "1" }, { attempt: 0 }, { attempt: -1 }, { attempt: 1.5 }])("rejects a Stop without a valid observed attempt: %j", async (body) => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const begun = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION, userId: USER_ID, sessionId, content: "Still replying.", idempotencyKey: randomUUID() });
    fetchMock.mockClear();
    const response = await proxyChatRequest(authRequest(`/api/v1/chat/messages/${begun.assistant.id}/cancel`, {
      method: "POST", body: JSON.stringify(body),
    }), ["chat", "messages", begun.assistant.id, "cancel"]);
    expect(response.status).toBe(400);
    expect(await prisma.chatTurn.findUniqueOrThrow({ where: { id: begun.snapshot!.turnId } }))
      .toMatchObject({ attempt: 1, assistantStatus: "pending", terminalAt: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("durably delivers user cancellation for the exact AgentRun attempt", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const begun = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
      userId: USER_ID,
      sessionId,
      content: "Stop this reply.",
      idempotencyKey: `cancel-${randomUUID()}`,
    });

    await expect(cancelChatTurn(USER_ID, begun.assistant.id, begun.snapshot!.attempt)).resolves.toMatchObject({
      turnId: begun.snapshot!.turnId,
      attempt: 1,
      cancelled: true,
    });
    const pending = await prisma.mainOutboxEvent.findFirstOrThrow({
      where: {
        eventType: MAIN_TO_CHAT_EVENTS.agentRunCancelRequestedV1,
        aggregateId: begun.snapshot!.turnId,
      },
    });
    expect(pending).toMatchObject({ status: "pending" });
    expect(pending.payload).toMatchObject({
      payload: { version: 1, userId: USER_ID, turnId: begun.snapshot!.turnId, attempt: 1 },
    });

    fetchMock.mockClear();
    // A Response body can be read once, so each mocked delivery gets a fresh one: the lane
    // also delivers other pending rows in the shared test DB before this Turn's row.
    fetchMock.mockImplementation(async () => Response.json({ ok: true, active: false }));
    for (let round = 0; round < 20; round += 1) {
      await dispatchPendingChatEvents({ lane: "lifecycle" });
      const row = await prisma.mainOutboxEvent.findUniqueOrThrow({ where: { id: pending.id } });
      if (row.status !== "pending") break;
    }
    await expect(prisma.mainOutboxEvent.findUniqueOrThrow({ where: { id: pending.id } }))
      .resolves.toMatchObject({ status: "delivered" });
    expect(fetchMock).toHaveBeenCalledWith(
      `${env.CHAT_SERVICE_URL}/internal/agent-runs/${begun.snapshot!.turnId}/1/cancel`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("allows corrections only on the latest Turn and does not truncate descendants", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const first = await sendAndCommit(proxyChatRequest, sessionId, "First", "First reply");
    await sendAndCommit(proxyChatRequest, sessionId, "Second", "Second reply");

    await expect(regenerateChatTurn(USER_ID, first.assistantMessageId))
      .rejects.toThrow("Only the latest chat turn can be changed");
    await expect(editChatTurn(USER_ID, first.userMessageId, "Rewrite first", { expectedAttempt: first.attempt }))
      .rejects.toThrow("Only the latest chat turn can be changed");
    await expect(deleteChatMessage(USER_ID, first.userMessageId))
      .rejects.toThrow("Only the latest chat turn can be changed");
    await expect(prisma.chatTurn.count({ where: { sessionId } })).resolves.toBe(2);
  });

  it("charges quota only for a new product Turn, never edit or regenerate", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    const alreadyUsed = await prisma.chatTurnUsageFact.count({
      where: { userId: USER_ID, productDay: start },
    });
    const count = Math.max(1, FREE_DAILY_MESSAGES - alreadyUsed);
    for (let index = 0; index < count; index += 1) {
      const suffix = `${index}-${randomUUID()}`;
      await prisma.chatTurn.create({
        data: {
          id: `quota-${suffix}`,
          sessionId,
          idempotencyKey: `quota-${suffix}`,
          requestHash: `quota-${suffix}`,
          userMessageId: `quota-user-${suffix}`,
          assistantMessageId: `quota-assistant-${suffix}`,
          userContent: `quota message ${index}`,
          userStatus: "sent",
          assistantContent: `quota reply ${index}`,
          assistantStatus: "sent",
          terminalAt: new Date(),
          characterContentVersionId: CONTENT_ID,
          memoryEnabled: true,
        },
      });
      await prisma.chatTurnUsageFact.create({
        data: { turnId: `quota-${suffix}`, userId: USER_ID, productDay: start },
      });
    }
    const latest = await prisma.chatTurn.findFirstOrThrow({
      where: { sessionId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });

    await expect(editChatTurn(USER_ID, latest.userMessageId, "edited at the quota boundary", { expectedAttempt: latest.attempt }))
      .resolves.toMatchObject({ attempt: 2 });
    await settleMemoryRebuildAndTurn(latest.id);
    await expect(regenerateChatTurn(USER_ID, latest.assistantMessageId))
      .resolves.toMatchObject({ attempt: 3 });
    await settleMemoryRebuildAndTurn(latest.id);

    const response = await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": `over-quota-${randomUUID()}` },
      body: JSON.stringify({ content: "This is a new product Turn." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    expect(response.status).toBe(402);
  });

  it("does not refund a daily message when its mutable Turn is deleted", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const turn = await sendAndCommit(proxyChatRequest, sessionId, "Count me once", "Counted.");
    await deleteChatMessage(USER_ID, turn.userMessageId);

    await expect(prisma.chatTurn.findUnique({ where: { id: turn.id } })).resolves.toBeNull();
    await expect(prisma.chatTurnUsageFact.findUnique({ where: { turnId: turn.id } }))
      .resolves.toMatchObject({ userId: USER_ID });
  });

  it("rebuilds companion memory from the remaining committed Main Turns after deletion", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const retained = await sendAndCommit(proxyChatRequest, sessionId, "Retain me", "Retained reply");
    const removed = await sendAndCommit(proxyChatRequest, sessionId, "Remove me", "Removed reply");
    await deleteChatMessage(USER_ID, removed.userMessageId);

    let uploaded = "";
    fetchMock.mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/internal/companion-memory/rebuild/prepare")) {
        uploaded = await new Response(init?.body).text();
        return Response.json({
          ok: true,
          rebuilt: {
            rebuildId: "11111111-1111-4111-8111-111111111111",
            sessions: 1,
            messages: 2,
          },
        });
      }
      if (target.endsWith("/internal/companion-memory/rebuild/promote")) {
        return Response.json({ ok: true, rebuilt: { sessions: 1, messages: 2 } });
      }
      return Response.json({ ok: true }, { status: 202 });
    });

    await expect(dispatchPendingChatEvents({ lane: "memory" })).resolves.toEqual({ delivered: 1, failed: 0 });
    expect(uploaded).toContain(retained.userMessageId);
    expect(uploaded).toContain("Retain me");
    expect(uploaded).toContain('"mode":"rebuild"');
    expect(uploaded).not.toContain(removed.userMessageId);
    expect(uploaded).not.toContain("Remove me");
  });

  it("physically clears relationship memory and retires its old projection source", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `clear-memory-${randomUUID()}`;
    await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
      userId: USER_ID,
      sessionId,
      content: "Forget this after memory is cleared.",
      idempotencyKey: key,
    });
    const turn = await prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    });
    const terminal = {
      version: 1 as const,
      turnId: turn.id,
      sessionId,
      assistantMessageId: turn.assistantMessageId,
      attempt: turn.attempt,
      status: "sent" as const,
      content: "This was remembered before the clear.",
      model: "test-model",
      promptTokens: 3,
      completionTokens: 4,
      ...nextSceneFixture(turn),
      terminalEvidence: TEST_TERMINAL_EVIDENCE,
    };
    await commitChatTerminal(terminal);
    fetchMock.mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/internal/companion-memory/purge")) {
        expect(await new Response(init?.body).json()).toEqual({
          scope: "relationship",
          userId: USER_ID,
          characterId: CHARACTER_ID,
        });
        return Response.json({ ok: true, purged: 1 });
      }
      return Response.json({ ok: true }, { status: 202 });
    });

    const response = await proxyChatRequest(
      authRequest(`/api/v1/chat/memory/${CHARACTER_ID}`, { method: "DELETE" }),
      ["chat", "memory", CHARACTER_ID],
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      archived: true,
      purgeQueued: true,
    });
    // Earlier cases in this file may leave AgentRun purge intents on the same lane.
    await expect(dispatchPendingChatEvents({ lane: "lifecycle" })).resolves.toMatchObject({ failed: 0 });
    await expect(prisma.mainOutboxEvent.findFirst({
      where: { aggregateId: `${USER_ID}:${CHARACTER_ID}`, eventType: MAIN_TO_CHAT_EVENTS.companionMemoryPurgeRequestedV1 },
      orderBy: { createdAt: "desc" },
    })).resolves.toMatchObject({ status: "delivered" });
    await expect(prisma.recentChat.findUniqueOrThrow({ where: { sessionId } }))
      .resolves.toMatchObject({ status: "archived", activeKey: null, memoryEnabled: false });
    await expect(prisma.chatTurn.findUniqueOrThrow({ where: { id: turn.id } }))
      .resolves.toMatchObject({ memoryEnabled: false });
    await expect(commitChatTerminal(terminal)).resolves.toMatchObject({ duplicate: true });
    await expect(prisma.mainOutboxEvent.count({
      where: {
        aggregateId: `${USER_ID}:${CHARACTER_ID}`,
        eventType: MAIN_TO_CHAT_EVENTS.companionMemoryRebuildRequestedV1,
      },
    })).resolves.toBe(0);
  });

  it("keeps Chat available without long-term memory while a destructive rebuild is pending", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const original = await sendAndCommit(
      proxyChatRequest,
      sessionId,
      "Remember the blue observatory.",
      "I will remember it.",
    );

    const edited = await editChatTurn(USER_ID, original.userMessageId, "Use the red observatory instead.", { expectedAttempt: original.attempt });
    expect(edited.snapshot?.memoryEnabled).toBe(false);
    await commitChatTerminal({
      version: 1,
      turnId: original.id,
      sessionId,
      assistantMessageId: original.assistantMessageId,
      attempt: original.attempt + 1,
      status: "failed",
      content: "The reply could not be completed.",
      model: "test-model",
      promptTokens: 1,
      completionTokens: 1,
      sceneVersion: edited.snapshot!.sceneVersion,
      scene: edited.snapshot!.scene,
      terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });
    await expect(prisma.mainOutboxEvent.findFirst({
      where: {
        eventType: MAIN_TO_CHAT_EVENTS.companionMemoryRebuildRequestedV1,
        aggregateId: `${USER_ID}:${CHARACTER_ID}`,
        status: "pending",
      },
    })).resolves.toBeTruthy();

    const next = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
      userId: USER_ID,
      sessionId,
      content: "Can we keep talking now?",
      idempotencyKey: `memory-isolation-${randomUUID()}`,
    });
    expect(next.snapshot?.memoryEnabled).toBe(false);
    expect(next.assistant.status).toBe("pending");
  });

  it("edits against the Scene before the discarded reply", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `scene-edit-${randomUUID()}`;
    const begun = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
      userId: USER_ID,
      sessionId,
      content: "We are in Paris.",
      idempotencyKey: key,
    });
    await commitChatTerminal({
      version: 1,
      turnId: begun.snapshot!.turnId,
      sessionId,
      assistantMessageId: begun.assistant.id,
      attempt: 1,
      status: "sent",
      content: "Paris is beautiful tonight.",
      model: "test-model",
      promptTokens: 1,
      completionTokens: 1,
      sceneVersion: 1,
      scene: {
        schemaVersion: 1,
        version: 1,
        location: "Paris",
        time: null,
        participants: [],
        emotionalBeat: null,
        unresolvedThreads: [],
      },
      terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });

    const edited = await editChatTurn(USER_ID, begun.userMessage.id, "We are in Tokyo.", { expectedAttempt: begun.assistant.attempt });
    expect(edited.snapshot).toMatchObject({
      attempt: 2,
      userContent: "We are in Tokyo.",
      sceneVersion: 0,
      scene: null,
    });
  });

  it("shows attachments only for the selected attempt and never exposes effect metadata", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `attachment-attempt-${randomUUID()}`;
    await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Send a portrait." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    const turn = await prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    });
    await commitChatTerminal({
      version: 1,
      turnId: turn.id,
      sessionId,
      assistantMessageId: turn.assistantMessageId,
      attempt: 1,
      status: "sent",
      content: "Here it is.",
      model: "test-model",
      promptTokens: 2,
      completionTokens: 3,
      ...nextSceneFixture(turn),
      terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });
    await prisma.chatTurnAttachment.create({
      data: {
        id: `attachment-${randomUUID()}`,
        turnId: turn.id,
        kind: "generated_image",
        status: "completed",
        promptHint: "private prompt hint",
        metadata: {
          attempt: 1,
          effect: { attempt: 1, requestDigest: "private-digest" },
        },
      },
    });

    const first = await proxyChatRequest(
      authRequest(`/api/v1/chat/sessions/${sessionId}`),
      ["chat", "sessions", sessionId],
    );
    const firstText = await first.text();
    expect(firstText).toContain("generated_image");
    expect(firstText).not.toContain("private-digest");

    await regenerateChatTurn(USER_ID, turn.assistantMessageId);
    const regenerated = await proxyChatRequest(
      authRequest(`/api/v1/chat/sessions/${sessionId}`),
      ["chat", "sessions", sessionId],
    );
    const body = await regenerated.json() as {
      data: { session: { messages: Array<{ id: string; attachments: unknown[] }> } };
    };
    expect(body.data.session.messages.find((message) => message.id === turn.assistantMessageId)?.attachments)
      .toEqual([]);
  });

  it("freezes recent delivered-image context for shorthand edit intent", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const first = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
      userId: USER_ID,
      sessionId,
      content: "Send a portrait.",
      idempotencyKey: `image-context-first-${randomUUID()}`,
    });
    if (!first.snapshot) throw new Error("first Chat snapshot was not created");
    await commitChatTerminal({
      version: 1,
      turnId: first.snapshot.turnId,
      sessionId,
      assistantMessageId: first.assistant.id,
      attempt: 1,
      status: "sent",
      content: "For you.",
      model: null,
      promptTokens: null,
      completionTokens: null,
      ...nextSceneFixture(first.snapshot),
      terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });
    const mediaAssetId = `media-${randomUUID()}`;
    const sourceKey = `tests/chat-context/${mediaAssetId}.png`;
    const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH4cAAAAASUVORK5CYII=", "base64");
    expect((await providers.blob.putPrivate({ key: sourceKey, body: bytes, contentType: "image/png" })).ok).toBe(true);
    try {
      await prisma.mediaAsset.create({ data: {
        id: mediaAssetId, ownerId: USER_ID, characterId: CHARACTER_ID, type: "image",
        url: `/user-content/${mediaAssetId}/content.png`, storageKey: sourceKey,
        contentType: "image/png", width: 1, height: 1, safetyStatus: "passed", metadata: { synthetic: false },
      } });
      await prisma.chatTurnAttachment.create({
        data: {
          id: `attachment-${randomUUID()}`,
          turnId: first.snapshot.turnId,
          kind: "generated_image",
          status: "completed",
          mediaAssetId,
          metadata: { attempt: 1 },
        },
      });
      const second = await beginChatTurn({ sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION,
        userId: USER_ID,
        sessionId,
        content: "换个姿势",
        idempotencyKey: `image-context-second-${randomUUID()}`,
      });
      expect(second.snapshot).toMatchObject({ hasRecentImageContext: true, imageEditSourceAssetId: mediaAssetId });
      expect(second.snapshot?.recentMedia).toEqual([expect.objectContaining({ mediaAssetId, kind: "image" })]);
    } finally {
      await prisma.mediaAsset.deleteMany({ where: { id: mediaAssetId } });
      await providers.blob.delete({ key: sourceKey });
    }
  });

  it("reuses a requested image quote after the BFF Turn is terminal and after regenerate", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `effect-${randomUUID()}`;
    const send = () => proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Send a portrait from the garden." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    expect((await send()).status).toBe(202);
    const turn = await prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    });
    const effect = { version: 2, turnId: turn.id, attempt: 1, callId: "model-call",
      name: "request_character_media", effectScope: "turn_action", intent: { requestedNudity: "unspecified" },
      arguments: { direction: "A portrait in a quiet garden", kind: "image", subject: "companion", mode: "force_new" } };
    const quote = await applyChatToolEffect(effect);
    expect(quote).toMatchObject({ status: "awaiting_confirmation", confirmationKind: "paid_media_quote" });
    await commitChatTerminal({
      version: 1, turnId: turn.id, sessionId, assistantMessageId: turn.assistantMessageId,
      attempt: 1, status: "sent", content: "", model: "test-model", promptTokens: 4, completionTokens: 8,
      ...nextSceneFixture(turn), terminalEvidence: { ...TEST_TERMINAL_EVIDENCE, mediaResponse: { version: 1, attachmentId: quote.attachmentId } },
    });
    await expect(applyChatToolEffect(effect)).resolves.toMatchObject({ ...quote, duplicate: true });
    fetchMock.mockClear();
    const replay = await (await send()).json();
    expect(replay.data.assistant).toMatchObject({ id: turn.assistantMessageId, status: "sent", content: "",
      attachments: [{ id: quote.attachmentId, status: "awaiting_confirmation", confirmationKind: "paid_media_quote" }],
    });
    const history = await getChatSession(USER_ID, sessionId);
    expect(replay.data.assistant).toEqual(history.messages.find(message => message.id === turn.assistantMessageId));
    expect(replay.data.streamUrl).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.chatTurnUsageFact.count({ where: { turnId: turn.id } })).toBe(1);
    const regenerated = await regenerateChatTurn(USER_ID, turn.assistantMessageId);
    expect(regenerated.snapshot.recoveredMediaAction).toMatchObject({ name: "request_character_media", attachmentId: quote.attachmentId,
      status: "awaiting_confirmation", confirmationKind: "paid_media_quote", costDreamcoins: quote.accepted && quote.costDreamcoins });
    expect(await prisma.chatTurnAttachment.count({ where: { turnId: turn.id } })).toBe(1);
  });

  it("rechecks image capability at the Main ToolEffect authority", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `disabled-effect-${randomUUID()}`;
    await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Send a portrait.", allowPaidImage: true }),
    }), ["chat", "sessions", sessionId, "messages"]);
    const turn = await prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    });
    await prisma.character.update({
      where: { id: CHARACTER_ID },
      data: { advancedDetails: { imageToolEnabled: false } },
    });
    try {
      await expect(applyChatToolEffect({
        version: 2,
        turnId: turn.id,
        attempt: 1,
        callId: "model-tool-call-1",
        name: "request_character_media",
        effectScope: "turn_action",
        intent: { requestedNudity: "unspecified" },
        arguments: {
          subject: "companion",
          kind: "image", direction: "A detailed portrait beside a sunlit window", mode: "force_new",
        },
      })).rejects.toThrow("Image generation is unavailable for this Chat");
      await expect(prisma.chatTurnAttachment.count({ where: { turnId: turn.id } }))
        .resolves.toBe(0);
    } finally {
      await prisma.character.update({
        where: { id: CHARACTER_ID },
        data: { advancedDetails: { imageToolEnabled: true } },
      });
    }
  });

  it("redacts generated-image source text in the same Main mutation that edits or deletes Chat", async () => {
    const { proxyChatRequest } = await import("./chat-proxy");
    const sessionId = await ensureSession(proxyChatRequest);
    const key = `privacy-${randomUUID()}`;
    await proxyChatRequest(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "idempotency-key": key },
      body: JSON.stringify({ content: "Keep this private description." }),
    }), ["chat", "sessions", sessionId, "messages"]);
    const turn = await prisma.chatTurn.findUniqueOrThrow({
      where: { sessionId_idempotencyKey: { sessionId, idempotencyKey: key } },
    });
    await commitChatTerminal({
      version: 1,
      turnId: turn.id,
      sessionId,
      assistantMessageId: turn.assistantMessageId,
      attempt: 1,
      status: "sent",
      content: "Understood.",
      model: "test-model",
      promptTokens: 2,
      completionTokens: 2,
      ...nextSceneFixture(turn),
      terminalEvidence: TEST_TERMINAL_EVIDENCE,
    });

    const editedJobId = `chat-privacy-edit-${randomUUID()}`;
    await prisma.generationJob.create({
      data: {
        id: editedJobId,
        userId: USER_ID,
        mode: "image",
        controls: {},
        presetIds: [],
        sourceType: "chat_image",
        sourceId: `chat-privacy-source-${randomUUID()}`,
        momentSpec: { scene: "private scene before edit" },
        sourceMeta: {
          sessionId,
          exchangeId: turn.id,
          messageId: turn.assistantMessageId,
          promptHint: "private prompt",
          conversationContext: "private conversation",
        },
      },
    });
    await editChatTurn(USER_ID, turn.userMessageId, "Use the revised description.", { expectedAttempt: turn.attempt });
    expect(await prisma.generationJob.findUniqueOrThrow({ where: { id: editedJobId } }))
      .toMatchObject({
        momentSpec: null,
        sourceMeta: {
          promptHint: null,
          conversationContext: null,
          privacyRedaction: {
            authority: "main_turn_ledger",
            reason: "logical_turn_edited",
          },
        },
      });

    await prisma.mainOutboxEvent.updateMany({
      where: {
        eventType: MAIN_TO_CHAT_EVENTS.companionMemoryRebuildRequestedV1,
        aggregateId: `${USER_ID}:${CHARACTER_ID}`,
        status: "pending",
      },
      data: { status: "delivered", deliveredAt: new Date() },
    });
    await prisma.chatTurn.update({
      where: { id: turn.id },
      data: { assistantStatus: "failed", terminalAt: new Date() },
    });

    const deletedJobId = `chat-privacy-delete-${randomUUID()}`;
    await prisma.generationJob.create({
      data: {
        id: deletedJobId,
        userId: USER_ID,
        mode: "image",
        controls: {},
        presetIds: [],
        sourceType: "chat_image",
        sourceId: `chat-privacy-source-${randomUUID()}`,
        momentSpec: { scene: "private scene before session deletion" },
        sourceMeta: {
          sessionId,
          promptHint: "session prompt",
          conversationContext: "session conversation",
        },
      },
    });
    await deleteChatSession(USER_ID, sessionId);
    expect(await prisma.generationJob.findUniqueOrThrow({ where: { id: deletedJobId } }))
      .toMatchObject({
        momentSpec: null,
        sourceMeta: {
          promptHint: null,
          conversationContext: null,
          privacyRedaction: {
            authority: "main_turn_ledger",
            reason: "session_deleted",
          },
        },
      });
    await prisma.generationJob.deleteMany({ where: { id: { in: [editedJobId, deletedJobId] } } });
  });
});

function authRequest(path: string, init: RequestInit = {}, currentSendProtocol = true) {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  headers.set("x-idream-user-id", USER_ID);
  let body = init.body;
  if (currentSendProtocol && init.method === "POST" && /^\/api\/v1\/chat\/(sessions|groups)\/[^/]+\/messages$/.test(path) && typeof body === "string") {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (!("sendProtocolVersion" in parsed)) body = JSON.stringify({ ...parsed, sendProtocolVersion: CHAT_SEND_PROTOCOL_VERSION });
  }
  return new Request(`http://localhost${path}`, { ...init, body, headers });
}

async function ensureSession(proxy: typeof import("./chat-proxy").proxyChatRequest): Promise<string> {
  const response = await proxy(authRequest("/api/v1/chat/sessions", {
    method: "POST",
    body: JSON.stringify({ characterId: CHARACTER_ID }),
  }), ["chat", "sessions"]);
  const body = await response.json() as { data: { session: { id: string } } };
  return body.data.session.id;
}

async function sendAndCommit(
  proxy: typeof import("./chat-proxy").proxyChatRequest,
  sessionId: string,
  userContent: string,
  assistantContent: string,
) {
  const idempotencyKey = `fixture-${randomUUID()}`;
  const response = await proxy(authRequest(`/api/v1/chat/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: { "idempotency-key": idempotencyKey },
    body: JSON.stringify({ content: userContent }),
  }), ["chat", "sessions", sessionId, "messages"]);
  if (response.status !== 202) throw new Error(`fixture Turn returned ${response.status}`);
  const turn = await prisma.chatTurn.findUniqueOrThrow({
    where: { sessionId_idempotencyKey: { sessionId, idempotencyKey } },
  });
  await commitChatTerminal({
    version: 1,
    turnId: turn.id,
    sessionId,
    assistantMessageId: turn.assistantMessageId,
    attempt: turn.attempt,
    status: "sent",
    content: assistantContent,
    model: "test-model",
    promptTokens: 1,
    completionTokens: 1,
    ...nextSceneFixture(turn),
    terminalEvidence: TEST_TERMINAL_EVIDENCE,
  });
  return turn;
}

function nextSceneFixture(anchor: { sceneVersion: number; scene: unknown }) {
  const previous = chatSceneStateSchema.nullable().parse(anchor.scene);
  return {
    sceneVersion: anchor.sceneVersion + 1,
    scene: {
      schemaVersion: 1 as const, location: null, time: null, participants: [], emotionalBeat: null, unresolvedThreads: [],
      ...previous, version: anchor.sceneVersion + 1,
    },
  };
}

async function settleMemoryRebuildAndTurn(turnId: string): Promise<void> {
  await prisma.mainOutboxEvent.updateMany({
    where: {
      eventType: MAIN_TO_CHAT_EVENTS.companionMemoryRebuildRequestedV1,
      aggregateId: `${USER_ID}:${CHARACTER_ID}`,
      status: "pending",
    },
    data: { status: "delivered", deliveredAt: new Date() },
  });
  await prisma.chatTurn.update({
    where: { id: turnId },
    data: { assistantStatus: "failed", terminalAt: new Date() },
  });
}
