// @vitest-environment happy-dom

import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeChatMessage as ChatMessage, RuntimeChatSession as ChatSession } from "@/lib/public-api-contracts";
import { LOCAL_CHAT_MESSAGE_ID_PREFIX } from "./chat-message-actions";
import {
  chatStreamErrorDisposition,
  chatStreamLatestReplyFailed,
  chatStreamMessageIsInProgress,
  chatStreamMessageIsTerminal,
  chatStreamMessagesNeedReconciliation,
  chatStreamTerminalErrorMessage,
  chatStreamVisibleText,
  CHAT_STREAM_RECONNECT_NOTICE,
  CHAT_STREAM_RECONNECT_NOTICE_DELAY_MS,
  useChatReplyDelivery,
} from "./chat-reply-delivery";

describe("chat stream recovery", () => {
  it("reconnects only for transport loss without a Chat terminal error", () => {
    expect(chatStreamErrorDisposition({})).toBe("reconnect");
    expect(
      chatStreamErrorDisposition({ code: "provider_failed", retryable: true }),
    ).toBe("terminal");
  });

  it("closes for every explicit stream error", () => {
    expect(
      chatStreamErrorDisposition({ code: "blocked", retryable: false }),
    ).toBe("terminal");
    expect(
      chatStreamTerminalErrorMessage({ code: "provider_output_limit" }),
    ).toBe("Reply was cut short. Regenerate to try again.");
    expect(chatStreamErrorDisposition({ code: "agent_run_interrupted" })).toBe("terminal");
    expect(chatStreamTerminalErrorMessage({ code: "agent_run_interrupted" }))
      .toBe("Reply interrupted. Your message is saved. Regenerate to try again.");
  });

  it("closes a recovered stream once session authority is terminal", () => {
    expect(
      chatStreamMessageIsTerminal({
        role: "assistant",
        status: "sent",
        content: "Recovered reply",
      }),
    ).toBe(true);
    expect(
      chatStreamMessageIsTerminal({
        role: "assistant",
        status: "generating",
        content: "",
      }),
    ).toBe(false);
  });

  it("keeps a stream open when a generating reply already has partial text", () => {
    const partial = {
      role: "assistant",
      status: "generating",
      content: "So, are we just going to stare at the ocean, or",
    };
    expect(chatStreamMessageIsTerminal(partial)).toBe(false);
    expect(chatStreamMessageIsInProgress(partial)).toBe(true);
    expect(chatStreamMessagesNeedReconciliation([partial])).toBe(true);
  });

});

describe("chatStreamVisibleText", () => {
  it("keeps the longer shown text while a replay catches up", () => {
    expect(chatStreamVisibleText("The", "The rain")).toBe("The rain");
    expect(chatStreamVisibleText("The rain falls", "The rain")).toBe("The rain falls");
    // A divergent replay is a different text, not a catch-up.
    expect(chatStreamVisibleText("A new", "The rain")).toBe("A new");
    expect(chatStreamVisibleText("Any", "")).toBe("Any");
  });
});

describe("chatStreamLatestReplyFailed", () => {
  it("flags the current turn when its reply came back empty", () => {
    expect(
      chatStreamLatestReplyFailed([
        { role: "user", content: "hi" },
        { role: "assistant", content: "", status: "failed" },
      ]),
    ).toBe(true);
  });

  it("leaves an empty failed turn to its attachment card", () => {
    expect(
      chatStreamLatestReplyFailed([
        { role: "user", content: "photo" },
        { role: "assistant", content: "", status: "failed", attachments: [{ status: "failed" }] },
      ]),
    ).toBe(false);
  });

  it("does not keep flagging a healthy session because an older turn failed", () => {
    expect(
      chatStreamLatestReplyFailed([
        { role: "user", content: "hi" },
        { role: "assistant", content: "", status: "failed" },
        { role: "user", content: "again" },
        { role: "assistant", content: "Here I am.", status: "sent" },
      ]),
    ).toBe(false);
  });

  it("stays quiet while the reply is still generating", () => {
    expect(
      chatStreamLatestReplyFailed([
        { role: "user", content: "hi" },
        { role: "assistant", content: "", status: "generating" },
      ]),
    ).toBe(false);
  });

  it("does not report an intentionally cancelled reply as a failure", () => {
    expect(
      chatStreamLatestReplyFailed([
        { role: "user", content: "hi" },
        { role: "assistant", content: "", status: "cancelled" },
      ]),
    ).toBe(false);
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const opening: ChatMessage = { id: "assistant-0", role: "assistant", content: "Hey there.", status: "sent" };
const userTurn: ChatMessage = { id: "user-1", role: "user", content: "hello there" };
const streamingReply: ChatMessage = {
  id: "assistant-1", role: "assistant", content: "", status: "generating", attempt: 1, replyToMessageId: "user-1",
};
const session = (messages: ChatMessage[]): ChatSession => ({
  id: "session-1", ownerScope: "user:viewer-a", title: "Test chat", characterId: "character-1",
  messages, character: { name: "Avery" },
});

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = FakeEventSource.OPEN;
  closed = false;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(readonly url: string) { FakeEventSource.instances.push(this); }
  addEventListener(type: string, listener: (event: unknown) => void) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }
  close() { this.closed = true; this.readyState = FakeEventSource.CLOSED; }
  emit(type: string, data: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
  }
}

describe("reply delivery through its public hook boundary", () => {
  let root: Root;
  let container: HTMLDivElement;
  let messages: ChatMessage[];
  let replaceMessages: (rows: ChatMessage[]) => void;
  let delivery: ReturnType<typeof useChatReplyDelivery>;
  const readSession = vi.fn<(signal?: AbortSignal) => Promise<ChatSession>>();
  const request = vi.fn<typeof fetch>();
  const onSession = vi.fn<(snapshot: ChatSession) => void>();
  const onRepliesInvalidated = vi.fn<(ids: readonly string[]) => void>();
  const onStatus = vi.fn<(status: string | null) => void>();
  const onStatusClear = vi.fn<(status: string) => void>();
  const onReconcileNeeded = vi.fn<() => void>();

  function Harness() {
    const [rows, setMessages] = useState<ChatMessage[]>([opening]);
    messages = rows;
    replaceMessages = setMessages;
    delivery = useChatReplyDelivery({
      conversationId: "session-1", messages: rows, setMessages, readSession, request,
      onSession, onSessionReadError: () => undefined, onRepliesInvalidated, onStatus, onStatusClear, onReconcileNeeded,
    });
    return null;
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    // Stream text is coalesced per animation frame; paint every frame at once here.
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    readSession.mockReset().mockResolvedValue(session([opening, userTurn, streamingReply]));
    request.mockReset().mockResolvedValue(Response.json({ cancelled: true, attempt: 1 }));
    onSession.mockReset();
    onRepliesInvalidated.mockReset();
    onStatus.mockReset();
    onStatusClear.mockReset();
    onReconcileNeeded.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(Harness)); });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function startReply(assistant = streamingReply) {
    await act(async () => delivery.receiveTurn({
      userMessage: userTurn,
      assistant,
      streamUrl: `/api/v1/chat/messages/${assistant.id}/stream?attempt=${assistant.attempt}`,
    }));
    return FakeEventSource.instances.at(-1)!;
  }

  it("waits for Main to admit a pending Voice Call reply before subscribing", async () => {
    await startReply({ ...streamingReply, status: "pending" });
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(messages.at(-1)?.status).toBe("pending");
    await act(async () => { await delivery.refresh(); });
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]?.url).toContain("attempt=1");
  });

  it.each(["accepted", "completed", "failed"])("keeps a textless %s attachment reply after done and refresh", async attachmentStatus => {
    const stream = await startReply();
    const terminal = {
      ...streamingReply, status: "sent", content: "",
      attachments: [{ id: "image-1", kind: "generated_image", status: attachmentStatus, mediaUrl: attachmentStatus === "completed" ? "/media/image-1.webp" : null }],
    };
    readSession.mockResolvedValue(session([opening, userTurn, terminal]));
    await act(async () => stream.emit("done", { attempt: 1 }));

    expect(messages).toEqual([opening, userTurn, terminal]);
    expect(stream.closed).toBe(true);
    expect(onStatus).not.toHaveBeenCalledWith("Reply failed to load. Please try again.");
    await act(async () => { await delivery.refresh(); });
    expect(messages).toEqual([opening, userTurn, terminal]);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(request).not.toHaveBeenCalled();
  });

  it("still rejects a textless terminal reply with no attachment", async () => {
    const stream = await startReply();
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, status: "failed" }]));
    await act(async () => stream.emit("done", { attempt: 1 }));
    expect(messages.some(message => message.id === streamingReply.id)).toBe(false);
    expect(onStatus).toHaveBeenCalledWith("Reply failed to load. Please try again.");
    expect(stream.closed).toBe(true);
  });

  it("keeps streamed text when the authority poll still has an empty generating row", async () => {
    const stream = await startReply();
    await act(async () => stream.emit("delta", { delta: "Once upon" }));
    await act(async () => { await delivery.refresh(); });

    expect(messages.find(({ id }) => id === streamingReply.id)).toMatchObject({ content: "Once upon", status: "generating" });
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(stream.closed).toBe(false);
  });

  it("reads a burst of attachment receipts once in flight and once after the final change", async () => {
    const stream = await startReply();
    const first = Promise.withResolvers<ChatSession>();
    const quote = { id: "quote-1", kind: "generated_image", status: "awaiting_confirmation" };
    const accepted = { ...streamingReply, attachments: [{ ...quote, status: "accepted" }] };
    readSession.mockImplementationOnce(() => first.promise)
      .mockResolvedValue(session([opening, userTurn, accepted]));
    await act(async () => {
      stream.emit("attachments_changed", { attempt: 1 });
      stream.emit("attachments_changed", { attempt: 1 });
      stream.emit("attachments_changed", { attempt: 1 });
      stream.emit("delta", { attempt: 1, delta: "Still here." });
    });
    expect(readSession).toHaveBeenCalledTimes(1);
    expect(messages.at(-1)?.content).toBe("Still here.");
    await act(async () => first.resolve(session([opening, userTurn, { ...streamingReply, attachments: [quote] }])));
    expect(readSession).toHaveBeenCalledTimes(2);
    expect(messages.at(-1)).toEqual({ ...accepted, content: "Still here." });
    expect(stream.closed).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it("discards a queued attachment refresh after the reply was replaced", async () => {
    const stream = await startReply();
    const first = Promise.withResolvers<ChatSession>();
    readSession.mockImplementationOnce(() => first.promise);
    await act(async () => {
      stream.emit("attachments_changed", { attempt: 1 });
      stream.emit("attachments_changed", { attempt: 1 });
    });
    const next = await startReply({ ...streamingReply, attempt: 2 });
    await act(async () => first.resolve(session([opening, userTurn, streamingReply])));
    expect(readSession).toHaveBeenCalledTimes(1);
    expect(messages.at(-1)?.attempt).toBe(2);
    expect(next.closed).toBe(false);
  });

  it.each(["before", "after", "other page"])("only skips a queued attachment read when the poll covers its last receipt (poll %s)", async timing => {
    const stream = await startReply();
    const first = Promise.withResolvers<ChatSession>();
    const quote = { id: "quote-1", kind: "generated_image", status: "awaiting_confirmation" };
    const accepted = { ...streamingReply, attachments: [{ ...quote, status: "accepted" }] };
    const quoted = session([opening, userTurn, { ...streamingReply, attachments: [quote] }]);
    const updated = session([opening, userTurn, accepted]);
    const otherPage = { ...session([{ ...opening, id: "assistant-2" }]), page: { hasEarlier: true, earliestTurnId: "turn-2" } };
    const poll = Promise.withResolvers<ChatSession>();
    readSession.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => poll.promise).mockResolvedValue(updated);
    await act(async () => stream.emit("attachments_changed", { attempt: 1 }));
    await act(async () => {
      if (timing === "before") void delivery.refresh();
      stream.emit("attachments_changed", { attempt: 1 });
      if (timing !== "before") void delivery.refresh();
      poll.resolve(timing === "other page" ? otherPage : timing === "after" ? updated : quoted);
    });
    await act(async () => first.resolve(quoted));
    expect(messages.at(-1)).toEqual(accepted);
    expect(readSession).toHaveBeenCalledTimes(timing === "after" ? 2 : 3);
    expect(onReconcileNeeded).not.toHaveBeenCalled();
    expect(stream.closed).toBe(false);
  });

  it("does not wake an extra poll when a newer read already delivered a failed notification's card", async () => {
    const stream = await startReply();
    const first = Promise.withResolvers<ChatSession>();
    const accepted = { ...streamingReply, attachments: [{ id: "image-1", kind: "generated_image", status: "accepted" }] };
    readSession.mockImplementationOnce(() => first.promise).mockResolvedValueOnce(session([opening, userTurn, accepted]));
    await act(async () => stream.emit("attachments_changed", { attempt: 1 }));
    await act(async () => { await delivery.refresh(); });
    await act(async () => first.reject(new Error("temporary outage")));
    expect(messages.at(-1)).toEqual(accepted);
    expect(onReconcileNeeded).not.toHaveBeenCalled();
    expect(stream.closed).toBe(false);
  });

  it("keeps a cancelled quote when an older same-attempt attachment refresh arrives late", async () => {
    const stream = await startReply();
    const stale = Promise.withResolvers<ChatSession>();
    const quote = { id: "quote-1", kind: "generated_image", status: "awaiting_confirmation" };
    const cancelled = { ...streamingReply, attachments: [{ ...quote, status: "cancelled" }] };
    readSession.mockImplementationOnce(() => stale.promise)
      .mockResolvedValueOnce(session([opening, userTurn, cancelled]));

    await act(async () => stream.emit("attachments_changed", { attempt: 1 }));
    await act(async () => { await delivery.refresh(); });
    expect(messages.at(-1)).toEqual(cancelled);
    await act(async () => stale.resolve(session([opening, userTurn, { ...streamingReply, attachments: [quote] }])));

    expect(messages.at(-1)).toEqual(cancelled);
    expect(stream.closed).toBe(false);
  });

  it.each([
    { status: "sent", content: "Once upon a time." },
    { status: "blocked", content: "Blocked." },
  ])("yields the stream to the authoritative $status content", async ({ status, content }) => {
    const stream = await startReply();
    await act(async () => stream.emit("delta", { delta: "the raw streamed reply before final authority" }));
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, content, status }]));
    await act(async () => { await delivery.refresh(); });

    expect(messages.find(({ id }) => id === streamingReply.id)).toMatchObject({ content, status });
    expect(stream.closed).toBe(true);
  });

  it.each(["sent", "failed", "cancelled"])("keeps a %s authority row when an older same-attempt generating poll arrives after done recovery", async (status) => {
    const stream = await startReply();
    await act(async () => stream.emit("delta", { delta: "Provisional reply" }));
    const stale = Promise.withResolvers<ChatSession>();
    const terminal = { ...streamingReply, status, content: status === "failed" ? "" : "Canonical reply" };
    readSession.mockImplementationOnce(() => stale.promise)
      .mockResolvedValueOnce(session([opening, userTurn, terminal]));
    let polling!: ReturnType<typeof delivery.refresh>;
    await act(async () => { polling = delivery.refresh(); });
    await act(async () => stream.emit("done", { attempt: 1 }));
    expect(messages.at(-1)).toEqual(terminal);
    expect(stream.closed).toBe(true);
    await act(async () => {
      stale.resolve(session([opening, userTurn, streamingReply]));
      await polling;
    });

    expect(messages.at(-1)).toEqual(terminal);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(onSession).toHaveBeenCalledTimes(1);
    expect(await polling).toBeNull();
  });

  it("keeps terminal authority when the typed send acknowledgement still describes the same generating attempt", async () => {
    const terminal = { ...streamingReply, status: "sent", content: "Canonical reply" };
    readSession.mockResolvedValue(session([opening, userTurn, terminal]));
    await act(async () => { await delivery.refresh(); });
    const optimisticId = `${LOCAL_CHAT_MESSAGE_ID_PREFIX}terminal-send`;
    await act(async () => replaceMessages([...messages, { ...userTurn, id: optimisticId }]));
    await act(async () => delivery.receiveTurn({
      userMessage: userTurn, assistant: streamingReply,
      streamUrl: "/api/v1/chat/messages/assistant-1/stream?attempt=1",
    }, optimisticId));

    expect(messages).toEqual([opening, userTurn, terminal]);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it.each([
    { status: "sent", content: "Done." },
    { status: "failed", content: "" },
    { status: "cancelled", content: "" },
  ])("lets a terminal $status Voice Call receipt override provisional text and revoke its stream", async ({ status, content }) => {
    const stream = await startReply();
    await act(async () => stream.emit("delta", { delta: "Provisional reply" }));
    const terminal = { ...streamingReply, status, content };
    await act(async () => delivery.receiveTurn({ userMessage: userTurn, assistant: terminal, streamUrl: null }));
    expect(messages.at(-1)).toEqual(terminal);
    expect(stream.closed).toBe(true);
    await act(async () => stream.emit("delta", { delta: " superseded tail" }));
    expect(messages.at(-1)).toEqual(terminal);
  });

  it("keeps provisional text across repeated Voice Call receipts for the same generating attempt", async () => {
    const stream = await startReply();
    await act(async () => stream.emit("delta", { delta: "Partial spoken answer" }));
    await act(async () => delivery.receiveTurn({
      userMessage: userTurn, assistant: streamingReply,
      streamUrl: "/api/v1/chat/messages/assistant-1/stream?attempt=1",
    }));

    expect(messages.at(-1)).toMatchObject({ attempt: 1, content: "Partial spoken answer", status: "generating" });
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(stream.closed).toBe(false);
    await act(async () => stream.emit("delta", { delta: " keeps streaming" }));
    expect(messages.at(-1)?.content).toBe("Partial spoken answer keeps streaming");
  });

  it.each(["pending", "generating"])("keeps cards and the in-flight refresh across a repeated empty %s admission", async status => {
    const stream = await startReply();
    const quote = { id: "quote-1", kind: "generated_image", status: "awaiting_confirmation" };
    const quoted = { ...streamingReply, attachments: [quote] };
    const accepted = { ...streamingReply, attachments: [{ ...quote, status: "accepted" }] };
    const next = Promise.withResolvers<ChatSession>();
    readSession.mockResolvedValueOnce(session([opening, userTurn, quoted])).mockImplementationOnce(() => next.promise);
    await act(async () => stream.emit("attachments_changed", { attempt: 1 }));
    await act(async () => stream.emit("attachments_changed", { attempt: 1 }));
    await startReply({ ...streamingReply, status });
    expect(messages.at(-1)).toEqual(quoted);
    await act(async () => next.resolve(session([opening, userTurn, accepted])));
    expect(messages.at(-1)).toEqual(accepted);
    expect(readSession).toHaveBeenCalledTimes(2);
    expect(stream.closed).toBe(false);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("accepts new cards on a Voice Call receipt while the same attempt is live", async () => {
    const stream = await startReply();
    const accepted = { ...streamingReply, attachments: [{ id: "image-1", kind: "generated_image", status: "accepted" }] };
    await startReply(accepted);
    expect(messages.at(-1)).toEqual(accepted);
    expect(stream.closed).toBe(false);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("lets Main recover a dead stream even if an empty Voice Call ACK repeats before its read completes", async () => {
    const stream = await startReply();
    const quoted = { ...streamingReply, attachments: [{ id: "quote-1", kind: "generated_image", status: "awaiting_confirmation" }] };
    const terminal = { ...quoted, status: "sent", content: "The final reply." };
    const poll = Promise.withResolvers<ChatSession>();
    readSession.mockResolvedValueOnce(session([opening, userTurn, quoted])).mockImplementationOnce(() => poll.promise);
    await act(async () => stream.emit("attachments_changed", { attempt: 1 }));
    stream.readyState = FakeEventSource.CLOSED;
    await act(async () => stream.emit("error", {}));
    await act(async () => { void delivery.refresh(); });
    await startReply();
    expect(messages.at(-1)).toEqual(quoted);
    await act(async () => poll.resolve(session([opening, userTurn, terminal])));
    expect(messages.at(-1)).toEqual(terminal);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("does not carry provisional text into a newer attempt delivered by a Voice Call receipt", async () => {
    const previous = await startReply();
    await act(async () => previous.emit("delta", { delta: "Earlier provisional answer" }));
    await act(async () => delivery.receiveTurn({
      userMessage: userTurn, assistant: { ...streamingReply, attempt: 2 },
      streamUrl: "/api/v1/chat/messages/assistant-1/stream?attempt=2",
    }));

    expect(messages.at(-1)).toMatchObject({ attempt: 2, content: "", status: "generating" });
    expect(previous.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances[1]?.closed).toBe(false);
  });

  it.each(["conflict", "lost", "wrong reply", "wrong attempt", "server error"])(
    "reads Main once without replaying a regenerate after a %s response",
    async (outcome) => {
      const original = { ...streamingReply, attempt: 4, status: "sent", content: "Original" };
      readSession.mockResolvedValueOnce(session([opening, userTurn, original]));
      await act(async () => { await delivery.refresh(); });
      const current = { ...original, attempt: 5, content: "Current" };
      readSession.mockClear().mockResolvedValueOnce(session([opening, userTurn, current]));
      if (outcome === "lost") request.mockRejectedValueOnce(new TypeError("Connection lost"));
      else if (outcome === "conflict" || outcome === "server error") {
        request.mockResolvedValueOnce(Response.json({}, { status: outcome === "conflict" ? 409 : 503 }));
      } else {
        request.mockResolvedValueOnce(Response.json({
          assistantMessageId: outcome === "wrong reply" ? "other" : original.id,
          attempt: outcome === "wrong attempt" ? 6 : 5, status: "generating",
          streamUrl: "/api/v1/messages/assistant-1/stream?attempt=5",
        }));
      }
      await act(async () => { await delivery.regenerate(original.id, original.attempt); });
      expect(request).toHaveBeenCalledExactlyOnceWith("/api/v1/messages/assistant-1/regenerate", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attempt: 4 }),
      });
      expect(readSession).toHaveBeenCalledTimes(1);
      expect(messages.at(-1)).toEqual(current);
      expect(onStatus).toHaveBeenLastCalledWith("This reply changed. Showing the latest version.");
      expect(FakeEventSource.instances).toHaveLength(0);
    },
  );

  it.each(["conflict", "lost", "wrong reply", "wrong attempt", "wrong status", "server error", "superseded"])(
    "reads the current version without claiming a successful selection after a %s response",
    async outcome => {
      const selected = outcome === "lost" || outcome.startsWith("wrong");
      const current = {
        ...streamingReply, attempt: outcome === "superseded" ? 4 : 3, status: "sent", content: "Current",
        replyVersions: [{ ordinal: selected ? 1 : 2, current: true, content: "Current" }],
      };
      readSession.mockResolvedValueOnce(session([opening, userTurn, current]));
      if (outcome === "lost") request.mockRejectedValueOnce(new TypeError("Disconnected"));
      else if (outcome === "conflict" || outcome === "server error") {
        request.mockResolvedValueOnce(Response.json({}, { status: outcome === "conflict" ? 409 : 503 }));
      } else {
        request.mockResolvedValueOnce(Response.json({
          assistantMessageId: outcome === "wrong reply" ? "other" : current.id,
          attempt: outcome === "wrong attempt" ? 4 : 3, status: outcome === "wrong status" ? "pending" : "sent",
        }));
      }
      await act(async () => { expect(await delivery.selectVersion(current.id, 1, 2)).toBe(false); });
      expect(request).toHaveBeenCalledExactlyOnceWith("/api/v1/messages/assistant-1/versions/select", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ordinal: 1, attempt: 2 }),
      });
      expect(readSession).toHaveBeenCalledTimes(1);
      expect(messages.at(-1)).toEqual(current);
      expect(onStatus).toHaveBeenLastCalledWith(selected
        ? "That version is currently selected."
        : "This reply changed. Showing the latest version.");
      expect(FakeEventSource.instances).toHaveLength(0);
    },
  );

  it("leaves a lost version selection unconfirmed if the authority read also fails", async () => {
    request.mockRejectedValueOnce(new TypeError("Disconnected"));
    readSession.mockRejectedValueOnce(new TypeError("Offline"));
    await act(async () => { expect(await delivery.selectVersion(streamingReply.id, 1, 2)).toBe(false); });
    expect(request).toHaveBeenCalledTimes(1);
    expect(readSession).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenLastCalledWith("Couldn't confirm the selected version. Reload this chat to check.");
  });

  it.each(["sent", "blocked", "cancelled", "failed"])(
    "reads an already %s regenerate from Main without reopening a stream or reporting a conflict",
    async status => {
      const original = { ...streamingReply, attempt: 1, status: "sent", content: "Old answer" };
      readSession.mockResolvedValueOnce(session([opening, userTurn, original]));
      await act(async () => { await delivery.refresh(); });
      const current = { ...streamingReply, attempt: 2, status, content: status === "sent" ? "New answer" : "" };
      readSession.mockClear().mockResolvedValueOnce(session([opening, userTurn, current]));
      request.mockResolvedValueOnce(Response.json({
        assistantMessageId: current.id, attempt: current.attempt, status, streamUrl: null,
      }));
      await act(async () => { await delivery.regenerate(original.id, original.attempt); });
      expect(request).toHaveBeenCalledTimes(1);
      expect(readSession).toHaveBeenCalledTimes(1);
      expect(messages.at(-1)).toEqual(current);
      expect(FakeEventSource.instances).toHaveLength(0);
      expect(onStatus).not.toHaveBeenCalledWith("This reply changed. Showing the latest version.");
      if (status === "blocked") expect(onStatus).toHaveBeenCalledWith("That message was blocked by our safety policy.");
    },
  );

  it("keeps the completed new attempt when its earlier regenerate acknowledgement arrives late", async () => {
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, status: "sent", content: "Original reply" }]));
    await act(async () => { await delivery.refresh(); });
    const response = Promise.withResolvers<Response>();
    request.mockImplementationOnce(() => response.promise);
    let regenerating!: ReturnType<typeof delivery.regenerate>;
    await act(async () => { regenerating = delivery.regenerate(streamingReply.id, 1); });
    const terminal = { ...streamingReply, attempt: 2, status: "sent", content: "Regenerated reply" };
    readSession.mockResolvedValue(session([opening, userTurn, terminal]));
    await act(async () => { await delivery.refresh(); });
    await act(async () => {
      response.resolve(Response.json({
        assistantMessageId: streamingReply.id, attempt: 2, status: "generating",
        streamUrl: "/api/v1/chat/messages/assistant-1/stream?attempt=2",
      }));
      await regenerating;
    });

    expect(messages.at(-1)).toEqual(terminal);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it("does not replace a live reply with its delayed pending regenerate receipt", async () => {
    readSession.mockResolvedValueOnce(session([opening, userTurn, { ...streamingReply, status: "sent", content: "Original" }]));
    await act(async () => { await delivery.refresh(); });
    const response = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(response.promise);
    let regenerating!: Promise<void>;
    await act(async () => { regenerating = delivery.regenerate(streamingReply.id, 1); });
    readSession.mockResolvedValueOnce(session([opening, userTurn, { ...streamingReply, attempt: 2 }]));
    await act(async () => { await delivery.refresh(); });
    const current = FakeEventSource.instances[0]!;
    await act(async () => current.emit("delta", { attempt: 2, delta: "Still typing" }));
    await act(async () => {
      response.resolve(Response.json({
        assistantMessageId: streamingReply.id, attempt: 2, status: "pending",
        streamUrl: "/api/v1/messages/assistant-1/stream?attempt=2",
      }));
      await regenerating;
    });
    expect(messages.at(-1)).toMatchObject({ status: "generating", attempt: 2, content: "Still typing" });
    expect(current.closed).toBe(false);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("accepts fresh terminal content and attachment updates without reopening its attempt", async () => {
    const terminal = { ...streamingReply, status: "sent", content: "Original canonical reply" };
    readSession.mockResolvedValue(session([opening, userTurn, terminal]));
    await act(async () => { await delivery.refresh(); });
    const updated = { ...terminal, content: "Canonical correction", attachments: [{ id: "image-1", kind: "generated_image", status: "completed", mediaUrl: "/media/image-1.webp" }] };
    readSession.mockResolvedValue(session([opening, userTurn, updated]));
    await act(async () => { await delivery.refresh(); });

    expect(messages.at(-1)).toEqual(updated);
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(onSession).toHaveBeenCalledTimes(2);
  });

  it.each(["sent", "failed", "cancelled"])("allows a higher attempt and later removal after a %s reply", async (status) => {
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, status, content: "Earlier attempt" }]));
    await act(async () => { await delivery.refresh(); });
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, attempt: 2 }]));
    await act(async () => { await delivery.refresh(); });
    const current = FakeEventSource.instances.at(-1)!;
    expect(current.url).toContain("attempt=2");
    expect(current.closed).toBe(false);
    await act(async () => current.emit("delta", { delta: "Current reply" }));
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, attempt: 2, status: "sent", content: "Current final" }]));
    await act(async () => { await delivery.refresh(); });
    readSession.mockResolvedValue(session([opening]));
    await act(async () => { await delivery.refresh(); });

    expect(messages).toEqual([opening]);
    expect(current.closed).toBe(true);
  });

  it("retires a live stream when a complete snapshot no longer contains the reply", async () => {
    const stream = await startReply();
    await act(async () => stream.emit("error", {}));
    readSession.mockResolvedValue(session([opening]));
    await act(async () => { await delivery.refresh(); });
    await act(async () => {
      stream.emit("attachments_changed", { attempt: 1 });
      await vi.advanceTimersByTimeAsync(CHAT_STREAM_RECONNECT_NOTICE_DELAY_MS);
    });

    expect(messages).toEqual([opening]);
    expect(stream.closed).toBe(true);
    expect(readSession).toHaveBeenCalledTimes(1);
    expect(onStatus).not.toHaveBeenCalledWith(CHAT_STREAM_RECONNECT_NOTICE);
    expect(onReconcileNeeded).not.toHaveBeenCalled();
  });

  it("forgets terminal observations when the conversation lifecycle resets", async () => {
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, status: "sent", content: "Old lifecycle" }]));
    await act(async () => { await delivery.refresh(); });
    await act(async () => { delivery.reset(); replaceMessages([opening]); });
    readSession.mockResolvedValue(session([opening, userTurn, streamingReply]));
    await act(async () => { await delivery.refresh(); });

    expect(messages.at(-1)).toEqual(streamingReply);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]?.closed).toBe(false);
  });

  it("freezes an acknowledged Stop at the received text across a late generating poll", async () => {
    const stream = await startReply();
    await act(async () => stream.emit("delta", { delta: "Once upon" }));
    await act(async () => { await delivery.stop(); });
    await act(async () => { await delivery.refresh(); });

    expect(messages.find(({ id }) => id === streamingReply.id)).toMatchObject({ content: "Once upon", status: "cancelled" });
    expect(request).toHaveBeenCalledWith("/api/v1/messages/assistant-1/cancel", expect.objectContaining({
      method: "POST", body: JSON.stringify({ attempt: 1 }),
    }));
    expect(stream.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(delivery.stopping).toBe(false);
  });

  it("keeps a source closed while Stop awaits its ACK and resumes the same attempt when Stop fails", async () => {
    const previous = await startReply();
    await act(async () => previous.emit("delta", { delta: "Once upon" }));
    const cancellation = Promise.withResolvers<Response>();
    request.mockImplementationOnce(() => cancellation.promise);
    let stopping!: Promise<void>;
    await act(async () => { stopping = delivery.stop(); });
    await act(async () => { await delivery.refresh(); });

    expect(delivery.stopping).toBe(true);
    expect(previous.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(messages.at(-1)).toMatchObject({ attempt: 1, content: "Once upon", status: "generating" });

    await act(async () => {
      cancellation.resolve(Response.json({ error: "temporarily_unavailable" }, { status: 503 }));
      await stopping;
    });
    const resumed = FakeEventSource.instances.at(-1)!;
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(resumed.url).toContain("attempt=1");
    expect(resumed.closed).toBe(false);
    expect(delivery.stopping).toBe(false);
    await act(async () => resumed.emit("delta", { delta: "Recovered reply" }));
    expect(messages.at(-1)).toMatchObject({ attempt: 1, content: "Recovered reply", status: "generating" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("removes a typed send's optimistic row when its old ACK arrives after a newer authority attempt", async () => {
    const optimisticId = `${LOCAL_CHAT_MESSAGE_ID_PREFIX}late-send`;
    await act(async () => replaceMessages([opening, { ...userTurn, id: optimisticId }]));
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, attempt: 2 }]));
    await act(async () => { await delivery.refresh(); });
    const current = FakeEventSource.instances.at(-1)!;
    await act(async () => current.emit("delta", { delta: "Current reply" }));
    await act(async () => delivery.receiveTurn({
      userMessage: userTurn,
      assistant: streamingReply,
      streamUrl: "/api/v1/chat/messages/assistant-1/stream?attempt=1",
    }, optimisticId));

    expect(messages.map(({ id }) => id)).toEqual([opening.id, userTurn.id, streamingReply.id]);
    expect(messages.at(-1)).toMatchObject({ attempt: 2, content: "Current reply", status: "generating" });
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(current.closed).toBe(false);
    await act(async () => current.emit("delta", { delta: " keeps streaming" }));
    expect(messages.at(-1)?.content).toBe("Current reply keeps streaming");
  });

  it.each(["local", "remote"])("does not resurrect a Turn on a late receipt after %s deletion", async origin => {
    const stream = await startReply();
    if (origin === "local") {
      request.mockResolvedValueOnce(Response.json({ ok: true }));
      await act(async () => delivery.deleteTurn(userTurn.id, 1));
    } else {
      readSession.mockResolvedValueOnce(session([opening]));
      await act(async () => { await delivery.refresh(); });
    }
    expect(stream.closed).toBe(true);
    expect(messages).toEqual([opening]);
    await startReply();
    expect(messages).toEqual([opening]);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("leaves historical messages intact when a removed Turn is already absent from authority", async () => {
    const removed = await startReply();
    readSession.mockResolvedValue(session([opening, userTurn]));
    await act(async () => { await delivery.refresh(); });
    request.mockResolvedValueOnce(Response.json({ ok: true }));
    await act(async () => delivery.deleteTurn(streamingReply.id, 1));

    expect(messages).toEqual([opening, userTurn]);
    expect(messages[0]).toBe(opening);
    expect(messages[1]).toBe(userTurn);
    expect(removed.closed).toBe(true);
  });

  it.each(["edit", "selection", "regenerate"])("retries only the read after a committed %s loses its first session response", async operation => {
    const original = { ...streamingReply, attempt: 2, content: "Old reply", status: "sent" };
    readSession.mockResolvedValueOnce(session([opening, userTurn, original]));
    await act(async () => { await delivery.refresh(); });
    const revised = { ...original, attempt: 3, content: "New reply" };
    const edited = operation === "edit" ? { ...userTurn, content: "Edited" } : userTurn;
    request.mockResolvedValueOnce(Response.json({ assistantMessageId: original.id, attempt: 3, status: "sent" }));
    readSession.mockClear().mockRejectedValueOnce(new TypeError("Disconnected"))
      .mockResolvedValueOnce(session([opening, edited, revised]));
    await act(async () => {
      const revision = operation === "edit"
        ? delivery.edit({ messageId: userTurn.id, content: edited.content, attempt: 2, idempotencyKey: "edit-2", allowPaidImage: false })
        : operation === "selection" ? delivery.selectVersion(original.id, 1, 2) : delivery.regenerate(original.id, 2);
      await vi.advanceTimersByTimeAsync(500);
      const result = await revision;
      if (operation === "regenerate") expect(result).toBeUndefined();
      else expect(result).toBe(operation === "edit" ? "applied" : true);
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(readSession).toHaveBeenCalledTimes(2);
    expect(messages).toEqual([opening, edited, revised]);
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(onStatus).not.toHaveBeenCalled();
  });

  it("never applies a previous owner's version selection after a reset", async () => {
    const response = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(response.promise);
    let selection!: Promise<boolean>;
    await act(async () => { selection = delivery.selectVersion(streamingReply.id, 1, 2); });
    await act(async () => delivery.reset());
    await act(async () => {
      response.resolve(Response.json({ assistantMessageId: streamingReply.id, attempt: 3, status: "sent" }));
      expect(await selection).toBe(false);
    });
    expect(onRepliesInvalidated).not.toHaveBeenCalled();
    expect(readSession).not.toHaveBeenCalled();
  });

  it("rejects an edit receipt for a different assistant before invalidating that reply", async () => {
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, content: "Original reply", status: "sent" }]));
    await act(async () => { await delivery.refresh(); });
    request.mockResolvedValueOnce(Response.json({ assistantMessageId: opening.id, attempt: 2, status: "sent" }));
    await act(async () => {
      expect(await delivery.edit({
        messageId: userTurn.id, content: "Revised message", attempt: 1, idempotencyKey: "edit-1", allowPaidImage: false,
      })).toBe("failed");
    });
    expect(onRepliesInvalidated).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
    expect(messages.at(-1)?.content).toBe("Original reply");
  });

  it.each(["edit", "regenerate", "selection", "delete"] as const)("revokes a %s response body that arrives after delivery reset", async (operation) => {
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, content: "Original reply", status: "sent" }]));
    await act(async () => { await delivery.refresh(); });
    onSession.mockClear();
    readSession.mockClear();
    const body = Promise.withResolvers<Record<string, unknown>>();
    const response = Response.json({});
    response.json = vi.fn(() => body.promise);
    request.mockResolvedValueOnce(response);
    let mutation!: Promise<unknown>;
    await act(async () => {
      if (operation === "edit") {
        mutation = delivery.edit({ messageId: userTurn.id, content: "Revised message", attempt: 1, idempotencyKey: "edit-1", allowPaidImage: false });
      } else if (operation === "selection") mutation = delivery.selectVersion(streamingReply.id, 1, 1);
      else if (operation === "delete") mutation = delivery.deleteTurn(streamingReply.id, 1);
      else mutation = delivery.regenerate(streamingReply.id, 1);
    });
    expect(response.json).toHaveBeenCalledTimes(1);
    await act(async () => {
      delivery.reset();
      replaceMessages([opening]);
    });
    await act(async () => {
      body.resolve({
        assistantMessageId: streamingReply.id, attempt: 2, status: "generating",
        streamUrl: "/api/v1/chat/messages/assistant-1/stream?attempt=2",
      });
      await mutation;
    });

    expect(messages).toEqual([opening]);
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(onSession).not.toHaveBeenCalled();
    expect(readSession).not.toHaveBeenCalled();
    expect(onRepliesInvalidated).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalled();
  });

  it("keeps the latest reply streaming when an earlier edit receipt arrives late", async () => {
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, content: "Original reply", status: "sent" }]));
    await act(async () => { await delivery.refresh(); });
    const response = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(response.promise);
    let edit!: ReturnType<typeof delivery.edit>;
    await act(async () => {
      edit = delivery.edit({ messageId: userTurn.id, content: "Earlier edit", attempt: 1, idempotencyKey: "edit-1", allowPaidImage: false });
    });

    const currentUser = { ...userTurn, content: "Current edit" };
    readSession.mockResolvedValue(session([opening, currentUser, { ...streamingReply, attempt: 3 }]));
    await act(async () => { await delivery.refresh(); });
    const current = FakeEventSource.instances[0]!;
    expect(current.url).toContain("attempt=3");
    await act(async () => {
      response.resolve(Response.json({ assistantMessageId: streamingReply.id, attempt: 2, status: "generating", streamUrl: "/api/v1/messages/assistant-1/stream?attempt=2" }, { status: 202 }));
      await edit;
    });

    expect(current.closed).toBe(false);
    expect(FakeEventSource.instances).toEqual([current]);
    await act(async () => current.emit("delta", { attempt: 3, delta: "Current reply" }));
    expect(messages).toContainEqual(currentUser);
    expect(messages.at(-1)).toMatchObject({ attempt: 3, content: "Current reply" });
  });

  it("accepts a send receipt across focus read invalidation but rejects its captured capability after reset", async () => {
    const optimisticId = `${LOCAL_CHAT_MESSAGE_ID_PREFIX}current-send`;
    await act(async () => replaceMessages([opening, { ...userTurn, id: optimisticId }]));
    const sending = delivery.context();
    delivery.context({ invalidate: true });
    await act(async () => sending.receiveTurn({
      userMessage: userTurn,
      assistant: streamingReply,
      streamUrl: "/api/v1/chat/messages/assistant-1/stream?attempt=1",
    }, optimisticId));
    expect(messages.map(({ id }) => id)).toEqual([opening.id, userTurn.id, streamingReply.id]);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]?.closed).toBe(false);

    const revoked = delivery.context();
    await act(async () => {
      delivery.reset();
      replaceMessages([opening]);
    });
    await act(async () => revoked.receiveTurn({
      userMessage: userTurn,
      assistant: { ...streamingReply, attempt: 2 },
      streamUrl: "/api/v1/chat/messages/assistant-1/stream?attempt=2",
    }));
    expect(messages).toEqual([opening]);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]?.closed).toBe(true);
    expect(onSession).not.toHaveBeenCalled();
  });

  it("leaves unrelated canonical rows untouched while streaming and reconciling", async () => {
    const stream = await startReply();
    await act(async () => stream.emit("delta", { delta: "Once upon" }));
    expect(messages[0]).toBe(opening);
    expect(messages[1]).toBe(userTurn);
    await act(async () => { await delivery.refresh(); });
    expect(messages[0]).toBe(opening);
    expect(messages[1]).toBe(userTurn);
  });

  it.each(["done", "error"])("closes %s immediately while a slow Main read owns recovery", async type => {
    const stream = await startReply();
    const first = Promise.withResolvers<ChatSession>();
    readSession.mockImplementationOnce(() => first.promise);
    await act(async () => stream.emit(type, { attempt: 1, ...(type === "error" ? { code: "provider_error" } : {}) }));
    expect(stream.closed).toBe(true);
    expect(delivery.streamHealthy()).toBe(false);
    await act(async () => { await delivery.refresh(); });
    expect(FakeEventSource.instances).toHaveLength(1);
    await act(async () => first.resolve(session([opening, userTurn, streamingReply])));
    readSession.mockResolvedValue(session([opening, userTurn, {
      ...streamingReply, status: "sent", content: "Final response.",
    }]));
    await act(async () => { await delivery.refresh(); });
    expect(messages.at(-1)?.content).toBe("Final response.");
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(request).not.toHaveBeenCalled();
  });

  it("subscribes to a successor already generating when terminal recovery reads Main", async () => {
    const previous = await startReply();
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, attempt: 2 }]));
    await act(async () => previous.emit("error", { code: "provider_error", attempt: 1 }));
    expect(previous.closed).toBe(true);
    expect(messages.at(-1)?.attempt).toBe(2);
    expect(FakeEventSource.instances).toHaveLength(2);
    const current = FakeEventSource.instances[1]!;
    expect(current.url).toContain("attempt=2");
    await act(async () => current.emit("delta", { delta: "New answer", attempt: 2 }));
    expect(messages.at(-1)?.content).toBe("New answer");
    expect(onStatus).not.toHaveBeenCalledWith("Reply failed to load. Please try again.");
    expect(request).not.toHaveBeenCalled();
  });

  it("does not let a different attempt replace the draft or end the live reply", async () => {
    const stream = await startReply({ ...streamingReply, attempt: 2 });
    await act(async () => {
      stream.emit("delta", { attempt: 2, delta: "Current" });
      stream.emit("replace", { attempt: 1, content: "Superseded" });
      stream.emit("delta", { attempt: 1, delta: " old" });
      stream.emit("done", { attempt: 1 });
      stream.emit("error", { attempt: 1, code: "provider_error" });
      stream.emit("delta", { attempt: 2, delta: " reply" });
    });
    expect(messages.at(-1)?.content).toBe("Current reply");
    expect(readSession).not.toHaveBeenCalled();
    expect(stream.closed).toBe(false);
  });

  it("does not restore an earlier draft after a replace while Main is confirming a textless reply", async () => {
    const stream = await startReply({ ...streamingReply, content: "Provisional text" });
    const final = Promise.withResolvers<ChatSession>();
    readSession.mockImplementationOnce(() => final.promise);
    await act(async () => stream.emit("replace", { attempt: 1, content: "" }));
    await act(async () => stream.emit("done", { attempt: 1 }));
    expect(messages.at(-1)?.content).toBe("");
    await act(async () => final.resolve(session([opening, userTurn, {
      ...streamingReply, status: "sent", attachments: [{ id: "quote", kind: "generated_image", status: "awaiting_confirmation" }],
    }])));
    expect(messages.at(-1)?.attachments?.[0]?.id).toBe("quote");
  });

  it("recovers a committed terminal via Main only when all three reads fail", async () => {
    const stream = await startReply();
    readSession.mockRejectedValue(new Error("Temporary outage"));
    await act(async () => stream.emit("done", { attempt: 1 }));
    await act(async () => vi.advanceTimersByTimeAsync(1_500));
    expect(readSession).toHaveBeenCalledTimes(3);
    expect(onReconcileNeeded).toHaveBeenCalledTimes(1);
    readSession.mockResolvedValueOnce(session([opening, userTurn, streamingReply]))
      .mockResolvedValueOnce(session([opening, userTurn, { ...streamingReply, content: "Recovered.", status: "sent" }]));
    await act(async () => { await delivery.refresh(); });
    expect(FakeEventSource.instances).toHaveLength(1);
    await act(async () => { await delivery.refresh(); });
    expect(messages.at(-1)?.content).toBe("Recovered.");
  });

  it.each(["in flight", "waiting to retry"])("stops terminal recovery %s once a poll delivers the final card", async timing => {
    const stream = await startReply();
    const first = Promise.withResolvers<ChatSession>();
    const terminal = { ...streamingReply, status: "sent", attachments: [{ id: "image-1", kind: "generated_image", status: "accepted" }] };
    readSession.mockImplementationOnce(() => first.promise).mockResolvedValue(session([opening, userTurn, terminal]));
    await act(async () => stream.emit("done", { attempt: 1 }));
    if (timing === "waiting to retry") await act(async () => first.reject(new Error("temporary outage")));
    await act(async () => { await delivery.refresh(); });
    if (timing === "in flight") await act(async () => first.resolve(session([opening, userTurn, streamingReply])));
    await act(async () => vi.advanceTimersByTimeAsync(1_500));
    expect(messages.at(-1)).toEqual(terminal);
    expect(readSession).toHaveBeenCalledTimes(2);
    expect(onReconcileNeeded).not.toHaveBeenCalled();
    expect(stream.closed).toBe(true);
  });

  it("retries a failed done read and keeps reading partial authority until the terminal row arrives", async () => {
    const stream = await startReply();
    readSession
      .mockRejectedValueOnce(new Error("temporary read failure"))
      .mockResolvedValueOnce(session([opening, userTurn, { ...streamingReply, content: "Partial" }]))
      .mockResolvedValueOnce(session([opening, userTurn, { ...streamingReply, status: "sent", content: "Canonical reply" }]));
    await act(async () => stream.emit("done", { attempt: 1 }));
    expect(readSession).toHaveBeenCalledTimes(1);
    expect(onSession).not.toHaveBeenCalled();
    // Done ends the transport. Main recovery continues without resubscribing.
    expect(stream.closed).toBe(true);

    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(readSession).toHaveBeenCalledTimes(2);
    expect(messages.at(-1)).toMatchObject({ content: "Partial", status: "generating" });
    expect(stream.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);

    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(readSession).toHaveBeenCalledTimes(3);
    expect(onSession).toHaveBeenCalledTimes(2);
    expect(messages.at(-1)).toMatchObject({ content: "Canonical reply", status: "sent" });
    expect(stream.closed).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps a new attempt live after both old recovery and old Stop acknowledgement arrive", async () => {
    const previous = await startReply();
    const recovery = Promise.withResolvers<ChatSession>();
    const cancellation = Promise.withResolvers<Response>();
    readSession.mockImplementationOnce(() => recovery.promise);
    request.mockImplementationOnce(() => cancellation.promise);
    await act(async () => previous.emit("error", { code: "provider_error" }));
    let stopping!: Promise<void>;
    await act(async () => { stopping = delivery.stop(); });
    expect(delivery.stopping).toBe(true);
    const current = await startReply({ ...streamingReply, attempt: 2 });
    await act(async () => current.emit("delta", { delta: "Current reply" }));
    await act(async () => recovery.resolve(session([opening, userTurn, {
      ...streamingReply, status: "sent", content: "Superseded reply",
    }])));
    await act(async () => {
      cancellation.resolve(Response.json({ cancelled: true, attempt: 1 }));
      await stopping;
    });

    expect(previous.closed).toBe(true);
    expect(current.closed).toBe(false);
    expect(current.url).toContain("attempt=2");
    expect(messages.at(-1)).toMatchObject({ attempt: 2, content: "Current reply", status: "generating" });
    expect(delivery.stopping).toBe(false);
    expect(onSession).not.toHaveBeenCalled();
    await act(async () => current.emit("delta", { delta: " keeps streaming" }));
    expect(messages.at(-1)?.content).toBe("Current reply keeps streaming");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("announces a dropped stream only after the grace period and clears it on the next delta", async () => {
    const stream = await startReply();
    stream.readyState = FakeEventSource.CONNECTING;
    await act(async () => stream.emit("error", {}));
    expect(onStatus).not.toHaveBeenCalledWith(CHAT_STREAM_RECONNECT_NOTICE);
    expect(delivery.streamHealthy()).toBe(false);
    // The routine 60s SSE rollover reconnects inside the grace period.
    stream.readyState = FakeEventSource.OPEN;
    await act(async () => stream.emit("open", {}));
    await act(async () => { vi.advanceTimersByTime(CHAT_STREAM_RECONNECT_NOTICE_DELAY_MS + 100); });
    expect(onStatus).not.toHaveBeenCalledWith(CHAT_STREAM_RECONNECT_NOTICE);
    expect(delivery.streamHealthy()).toBe(true);

    stream.readyState = FakeEventSource.CONNECTING;
    await act(async () => stream.emit("error", {}));
    await act(async () => { vi.advanceTimersByTime(CHAT_STREAM_RECONNECT_NOTICE_DELAY_MS); });
    expect(onStatus).toHaveBeenCalledWith(CHAT_STREAM_RECONNECT_NOTICE);
    expect(onReconcileNeeded).toHaveBeenCalled();
    stream.readyState = FakeEventSource.OPEN;
    await act(async () => stream.emit("delta", { delta: "Back again" }));
    expect(onStatusClear).toHaveBeenCalledWith(CHAT_STREAM_RECONNECT_NOTICE);
    expect(messages.at(-1)?.content).toBe("Back again");
  });

  it("reopens a dead stream for a reply that already shows text without shrinking it", async () => {
    const stream = await startReply();
    await act(async () => stream.emit("delta", { delta: "The rain keeps falling" }));
    stream.readyState = FakeEventSource.CLOSED;
    await act(async () => stream.emit("error", {}));
    expect(onReconcileNeeded).toHaveBeenCalled();
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, content: "The rain" }]));
    await act(async () => { await delivery.refresh(); });

    expect(FakeEventSource.instances).toHaveLength(2);
    const resumed = FakeEventSource.instances.at(-1)!;
    expect(resumed.url).toContain("attempt=1");
    // The replay starts from the beginning; the bubble keeps what it showed.
    await act(async () => resumed.emit("delta", { delta: "The rain" }));
    expect(messages.at(-1)?.content).toBe("The rain keeps falling");
    await act(async () => resumed.emit("delta", { delta: " keeps falling on the roof" }));
    expect(messages.at(-1)?.content).toBe("The rain keeps falling on the roof");
  });

  it("paints buffered deltas at most once per animation frame", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    const stream = await startReply();
    const before = messages;
    await act(async () => {
      stream.emit("delta", { delta: "One" });
      stream.emit("delta", { delta: " two" });
      stream.emit("delta", { delta: " three" });
    });
    expect(messages).toBe(before);
    expect(frames).toHaveLength(1);
    await act(async () => frames.shift()!(0));
    expect(messages.at(-1)?.content).toBe("One two three");
  });

  it("lets a terminal snapshot win over text still buffered for the next frame", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    const stream = await startReply();
    await act(async () => stream.emit("delta", { delta: "Unmoderated draft" }));
    readSession.mockResolvedValue(session([opening, userTurn, { ...streamingReply, status: "sent", content: "Final" }]));
    await act(async () => { await delivery.refresh(); });
    await act(async () => frames.splice(0).forEach(frame => frame(0)));
    expect(messages.at(-1)).toMatchObject({ status: "sent", content: "Final" });
  });

  it("keeps earlier pages and drops an optimistic turn once its request key is in a snapshot", async () => {
    const earlier: ChatMessage = { id: "user-0", role: "user", content: "earlier", turnId: "turn-0" };
    const localUser: ChatMessage = { id: `${LOCAL_CHAT_MESSAGE_ID_PREFIX}send`, role: "user", content: "next", requestKey: "key-1" };
    const placeholder: ChatMessage = { id: `${LOCAL_CHAT_MESSAGE_ID_PREFIX}send:reply`, role: "assistant", content: "", status: "pending", replyToMessageId: localUser.id, requestKey: "key-1" };
    await act(async () => replaceMessages([earlier, opening, userTurn, localUser, placeholder]));
    readSession.mockResolvedValue({ ...session([opening, userTurn, { ...userTurn, id: "user-2", content: "next", requestKey: "key-1" }]),
      page: { hasEarlier: true, earliestTurnId: "turn-1" } });
    await act(async () => { await delivery.refresh(); });
    expect(messages.map(({ id }) => id)).toEqual(["user-0", "assistant-0", "user-1", "user-2"]);
  });
});
