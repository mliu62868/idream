"use client";

import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { RuntimeChatMessage as ChatMessage, RuntimeChatSession as ChatSession } from "@/lib/public-api-contracts";
import { chatFailureCode, chatFailureCopy } from "@/lib/chat-failure-copy";
import { isLocalChatMessageId } from "./chat-message-actions";
import { chatSessionPage, mergeChatSessionSnapshot } from "./chat/chat-session-page";

type ChatStreamMessage = {
  readonly content: string;
  readonly role: string;
  readonly status?: string | null;
};
type ChatStreamAuthorityOutcome = "in_progress" | "terminal_content" | "terminal_empty";
type LocalStreamState = { readonly attempt?: number; readonly content: string; readonly stopped: boolean };
const REVISION_STATUSES = new Set(["pending", "generating", "sent", "blocked", "failed", "cancelled"]);
const STOPPED_REPLY_STATUS = "cancelled";
export const CHAT_STREAM_RECONNECT_NOTICE = "Reply interrupted. Reconnecting…";
// SPEC: EventSource reconnects by itself (Chat closes each SSE response after
//       60s and asks for a 1s retry). Only a gap longer than this is news.
export const CHAT_STREAM_RECONNECT_NOTICE_DELAY_MS = 3_000;
// Done is downstream of Main's durable commit, so the first read is normally
// terminal; the retries only cover a read that raced an older one.
const TERMINAL_RECOVERY_DELAYS_MS = [0, 500, 1_000] as const;

export function chatStreamErrorDisposition(
  payload: unknown,
): "reconnect" | "terminal" {
  const record =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? payload as Record<string, unknown>
      : {};
  // INVARIANT: an explicit Chat error is downstream of Main's durable terminal
  // commit. Transport loss has no Chat payload and EventSource may reconnect;
  // a new model attempt is a separate, user-authorized regenerate action.
  if (typeof record.code !== "string") return "reconnect";
  return "terminal";
}

export function chatStreamTerminalErrorMessage(payload: unknown): string {
  const record =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? payload as Record<string, unknown>
      : {};
  if (record.code === "reply_cancelled") {
    return "Reply stopped. Regenerate for a new one.";
  }
  if (record.code === "agent_run_interrupted") {
    return "Reply interrupted. Your message is saved. Regenerate to try again.";
  }
  if (record.code === "igrep_memory_failed") {
    return "Memory is temporarily unavailable. Please try again.";
  }
  if (record.code === "admission_expired") {
    return "This reply didn't start in time. Your message is saved — regenerate to try again.";
  }
  return record.code === "provider_output_limit"
    ? "Reply was cut short. Regenerate to try again."
    : "Reply failed to load. Please try again.";
}

export function chatStreamMessageIsTerminal(message: ChatStreamMessage) {
  if (message.role !== "assistant") return false;
  if (chatStreamMessageIsInProgress(message)) return false;
  if (message.status) return true;
  // Legacy session rows may not carry status. Content is the only terminal
  // evidence in that shape, but it must never override an explicit generating
  // status on current rows.
  return Boolean(message.content.trim());
}

export function chatStreamMessageIsInProgress(message: ChatStreamMessage) {
  return message.role === "assistant" &&
    (message.status === "generating" || message.status === "pending");
}

// Main versions a Turn through its assistant row. Proactive Turns have no
// visible user bubble, and a visible user row never carries the attempt.
export function chatReplyForMessage(messages: readonly ChatMessage[], messageId: string) {
  return messages.find(row => row.role === "assistant" && (row.id === messageId || row.replyToMessageId === messageId));
}

export function chatStreamMessagesNeedReconciliation(
  messages: readonly (ChatStreamMessage & { readonly id?: string })[],
) {
  // A local typing placeholder is not a reply Main is generating.
  return messages.some((message) => chatStreamMessageIsInProgress(message)
    && !(message.id && isLocalChatMessageId(message.id)));
}

// SPEC: A stream reopened from its start replays text the reader has already
//       seen. Until the replay catches up, keep showing the longer text so the
//       bubble never visibly shrinks. A `replace` event is an explicit rewrite
//       and is applied as is by the caller.
export function chatStreamVisibleText(streamed: string, floor: string): string {
  if (!floor || streamed.length >= floor.length || !floor.startsWith(streamed)) return streamed;
  return floor;
}

/**
 * SPEC: 只有「当前这一轮」失败才提示重试。
 * INTENT: 判据必须锚在最后一条消息上 —— 历史上任何一次失败的空回复都会永久留在
 *         会话里，扫描整个 messages 会让一条正常会话被那条旧记录永远钉上错误提示。
 */
export function chatStreamLatestReplyFailed(
  messages: readonly (ChatStreamMessage & Pick<ChatMessage, "failureCode" | "replyInterrupted"> & { readonly attachments?: readonly unknown[] | null })[],
) {
  const latest = messages.at(-1);
  if (!latest) return false;
  if (latest.status === "cancelled") return false;
  // The bubble already explains these failures. A generic retry prompt would
  // contradict the instruction to send a new message after context loss.
  if (latest.replyInterrupted || latest.failureCode === "admission_expired" || latest.failureCode === "snapshot_invalid") return false;
  // An attachment card already states why this turn has no text.
  if (latest.attachments?.length) return false;
  return chatStreamMessageIsTerminal(latest) && !latest.content.trim();
}

function mergeCanonicalMessages(
  current: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  const replacements = new Map(incoming.map((message) => [message.id, message]));
  const merged = current.map((message) => replacements.get(message.id) ?? message);
  const existingIds = new Set(current.map((message) => message.id));
  return [
    ...merged,
    ...incoming.filter((message) => !existingIds.has(message.id)),
  ];
}

// SPEC: Main's in-progress snapshot can contain less text than this browser
//       has already streamed. Reapply that text until Main commits the terminal
//       reply, so polling and Call receipts cannot blank a visible bubble.
// INVARIANT: a row Main reports as terminal always wins — including a shorter
//            moderated rewrite of what streamed. Only the mid-stream hole is
//            filled locally.
function applyLocalStreamState(
  messages: ChatMessage[],
  localState: ReadonlyMap<string, LocalStreamState>,
): ChatMessage[] {
  if (localState.size === 0) return messages;
  return messages.map((message) => {
    const local = localState.get(message.id);
    if (!local || local.attempt !== message.attempt) return message;
    if (chatStreamMessageIsTerminal(message) && message.status !== STOPPED_REPLY_STATUS) {
      return message;
    }
    if (local.stopped) {
      return { ...message, content: local.content, status: STOPPED_REPLY_STATUS };
    }
    if (chatStreamMessageIsTerminal(message)) return message;
    return local.content.length > message.content.length
      ? { ...message, content: local.content }
      : message;
  });
}


type DeliveryOptions = {
  conversationId: string;
  messages: ChatMessage[];
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  readSession: (signal?: AbortSignal) => Promise<ChatSession>;
  request: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  onSession: (session: ChatSession) => void;
  onSessionReadError: (error: unknown) => void;
  onRepliesInvalidated: (messageIds: readonly string[]) => void;
  onStatus: (status: string | null) => void;
  /** Clears `status` only if it is still the visible status. */
  onStatusClear?: (status: string) => void;
  /** A lost stream or an incomplete receipt needs a fresh Main read. */
  onReconcileNeeded?: () => void;
};

// Main owns durable replies. This module owns only their browser delivery:
// attempt identity, provisional text, stream identity and read validity travel
// together so callers cannot accidentally reconnect or stop an obsolete attempt.
export function useChatReplyDelivery(options: DeliveryOptions) {
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const mountedRef = useRef(true);
  const lifecycleRef = useRef(0);
  const sessionMutationEpochRef = useRef(0);
  const sessionReads = useRef({ started: 0, applied: 0 });
  const localStreamStateRef = useRef(new Map<string, LocalStreamState>());
  // Missing means unseen. Null records a confirmed deletion until the session
  // is reset, so a delayed send or revision receipt cannot restore the Turn.
  const observedRepliesRef = useRef(new Map<string, { attempt: number; terminal: boolean; readOrder?: number } | null>());
  const streamSources = useRef(new Map<string, EventSource>());
  const stoppingRef = useRef(false);
  const stoppingAttemptsRef = useRef(new Map<string, number>());
  const [stopping, setStopping] = useState(false);
  // Stream health: a disconnect becomes visible only after a grace period.
  const disconnectTimersRef = useRef(new Map<string, number>());
  const reconnectNoticesRef = useRef(new Set<string>());
  // Deltas are coalesced so a fast stream renders at most once per frame.
  const pendingStreamTextRef = useRef(new Map<string, string>());
  const streamFlushRef = useRef<{ scheduled: boolean; cancel: (() => void) | null }>({ scheduled: false, cancel: null });

  useLayoutEffect(() => {
    mountedRef.current = true;
    const sources = streamSources.current;
    const local = localStreamStateRef.current;
    const replies = observedRepliesRef.current;
    const cancellations = stoppingAttemptsRef.current;
    const disconnects = disconnectTimersRef.current;
    const notices = reconnectNoticesRef.current;
    const pendingText = pendingStreamTextRef.current;
    const flush = streamFlushRef.current;
    return () => {
      mountedRef.current = false;
      lifecycleRef.current += 1;
      sessionMutationEpochRef.current += 1;
      for (const source of sources.values()) source.close();
      sources.clear();
      local.clear();
      replies.clear();
      cancellations.clear();
      for (const timer of disconnects.values()) window.clearTimeout(timer);
      disconnects.clear();
      notices.clear();
      pendingText.clear();
      flush.cancel?.();
      flush.scheduled = false;
      flush.cancel = null;
    };
  }, []);

  const setMessages: DeliveryOptions["setMessages"] = (value) => {
    if (mountedRef.current) latest.current.setMessages(value);
  };
  const setStatus = (value: string | null) => {
    if (mountedRef.current) latest.current.onStatus(value);
  };
  const fetchForSession: DeliveryOptions["request"] = (...args) => latest.current.request(...args);

  function clearReconnectNotice(assistantId: string) {
    const timer = disconnectTimersRef.current.get(assistantId);
    if (timer !== undefined) window.clearTimeout(timer);
    disconnectTimersRef.current.delete(assistantId);
    if (!reconnectNoticesRef.current.delete(assistantId) || reconnectNoticesRef.current.size > 0) return;
    if (mountedRef.current) latest.current.onStatusClear?.(CHAT_STREAM_RECONNECT_NOTICE);
  }

  function clearAllReconnectNotices() {
    for (const timer of disconnectTimersRef.current.values()) window.clearTimeout(timer);
    disconnectTimersRef.current.clear();
    reconnectNoticesRef.current.clear();
  }

  // SPEC: A dropped stream says so only after the grace period, and only while
  //       its reply is still generating; an `open` or the next delta clears it.
  function noteStreamDisconnected(assistantId: string, attempt: number, dead: boolean) {
    if (dead) latest.current.onReconcileNeeded?.();
    if (disconnectTimersRef.current.has(assistantId) || reconnectNoticesRef.current.has(assistantId)) return;
    const timer = window.setTimeout(() => {
      disconnectTimersRef.current.delete(assistantId);
      const observed = observedRepliesRef.current.get(assistantId);
      if (!mountedRef.current || observed?.attempt !== attempt || observed.terminal) return;
      reconnectNoticesRef.current.add(assistantId);
      setStatus(CHAT_STREAM_RECONNECT_NOTICE);
      latest.current.onReconcileNeeded?.();
    }, CHAT_STREAM_RECONNECT_NOTICE_DELAY_MS);
    disconnectTimersRef.current.set(assistantId, timer);
  }

  /** True while every generating reply has a live (or freshly opening) stream. */
  function streamHealthy(): boolean {
    const generating = latest.current.messages.filter((message) =>
      chatStreamMessageIsInProgress(message) && !isLocalChatMessageId(message.id));
    if (generating.length === 0) return false;
    return generating.every((message) => {
      const source = streamSources.current.get(message.id);
      return source !== undefined && source.readyState !== EventSource.CLOSED
        && !disconnectTimersRef.current.has(message.id) && !reconnectNoticesRef.current.has(message.id);
    });
  }

  function flushStreamText() {
    const flush = streamFlushRef.current;
    flush.cancel?.();
    flush.scheduled = false;
    flush.cancel = null;
    if (pendingStreamTextRef.current.size === 0) return;
    const pending = new Map(pendingStreamTextRef.current);
    pendingStreamTextRef.current.clear();
    // A terminal snapshot that landed in between always wins over buffered text.
    setMessages((current) => current.map((message) => {
      const text = pending.get(message.id);
      return text !== undefined && text !== message.content && chatStreamMessageIsInProgress(message)
        ? { ...message, content: text }
        : message;
    }));
  }

  function queueStreamText(assistantId: string, text: string) {
    pendingStreamTextRef.current.set(assistantId, text);
    const flush = streamFlushRef.current;
    if (flush.scheduled) return;
    flush.scheduled = true;
    const run = () => { if (streamFlushRef.current.scheduled) flushStreamText(); };
    // A hidden tab never paints, so animation frames pause; a timer keeps
    // the buffered text (and its memory) bounded.
    if (typeof window.requestAnimationFrame === "function" && !document.hidden) {
      const handle = window.requestAnimationFrame(run);
      if (flush.scheduled) flush.cancel = () => window.cancelAnimationFrame(handle);
    } else {
      const handle = window.setTimeout(run, 100);
      if (flush.scheduled) flush.cancel = () => window.clearTimeout(handle);
    }
  }

  function dropStreamText(assistantId: string) {
    pendingStreamTextRef.current.delete(assistantId);
  }

  // A successful write may outlive an ordinary focus read, but never access
  // revocation or unmount. Read ordering and owner lifetime are distinct.
  function currentLifecycle() {
    const lifecycle = lifecycleRef.current;
    return () => mountedRef.current && lifecycle === lifecycleRef.current;
  }

  // Media receipts, speaker changes and replies share the same conversation
  // validity. Callers get a capability, never the counter or stream registries.
  function context({ invalidate = false, isCurrent: callerIsCurrent = () => true }: {
    invalidate?: boolean;
    isCurrent?: () => boolean;
  } = {}) {
    if (invalidate) sessionMutationEpochRef.current += 1;
    const epoch = sessionMutationEpochRef.current;
    const isActive = currentLifecycle();
    const isCurrent = () => isActive() && epoch === sessionMutationEpochRef.current && callerIsCurrent();
    return {
      isCurrent,
      receiveTurn(...args: Parameters<typeof receiveTurn>) {
        if (isActive()) receiveTurn(...args);
      },
      async refresh(signal?: AbortSignal): Promise<ChatSession | null> {
        const session = await readAndApplySession(isCurrent, signal);
        if (session && isActive()) resumePendingStreams(session.messages);
        return session;
      },
    };
  }

  function refresh(signal?: AbortSignal) { return context().refresh(signal); }

  async function readAndApplySession(isCurrent: () => boolean, signal?: AbortSignal): Promise<ChatSession | null> {
    if (!isCurrent() || signal?.aborted) return null;
    const order = ++sessionReads.current.started;
    let session: ChatSession;
    try {
      session = await latest.current.readSession(signal);
    } catch (error) {
      if (!isCurrent() || signal?.aborted) return null;
      latest.current.onSessionReadError(error);
      throw error;
    }
    // A reply can keep the same attempt and status while its quote is cancelled
    // or a job is accepted. Older snapshots must not restore the prior card.
    if (!isCurrent() || signal?.aborted || order <= sessionReads.current.applied || !applySession(session, order)) return null;
    sessionReads.current.applied = order;
    return session;
  }

  function reset() {
    lifecycleRef.current += 1;
    sessionMutationEpochRef.current += 1;
    for (const source of streamSources.current.values()) source.close();
    streamSources.current.clear();
    clearAllReconnectNotices();
    pendingStreamTextRef.current.clear();
    localStreamStateRef.current.clear();
    observedRepliesRef.current.clear();
    stoppingAttemptsRef.current.clear();
    stoppingRef.current = false;
    setStopping(false);
  }

  function invalidateReplies(messageIds: readonly string[]) {
    for (const messageId of messageIds) {
      localStreamStateRef.current.delete(messageId);
      streamSources.current.get(messageId)?.close();
      streamSources.current.delete(messageId);
      dropStreamText(messageId);
      clearReconnectNotice(messageId);
    }
    latest.current.onRepliesInvalidated(messageIds);
  }

  function applySession(session: ChatSession, order: number): boolean {
    if (!mountedRef.current || session.id !== latest.current.conversationId) return false;
    if (session.messages.some(replyHasRegressed)) return false;
    const page = chatSessionPage(session);
    let recoveredStream = false;
    const invalidated: string[] = [];
    // Only a complete transcript proves that another tab removed a reply.
    // Retire its closed/reconnecting source and any pending reconnect notice.
    if (!page.hasEarlier) {
      const present = new Set(session.messages.map(message => message.id));
      for (const [id, observed] of observedRepliesRef.current) {
        if (!observed || present.has(id)) continue;
        observedRepliesRef.current.set(id, null);
        invalidated.push(id);
      }
    }
    for (const message of session.messages) {
      const observed = observedRepliesRef.current.get(message.id);
      const local = localStreamStateRef.current.get(message.id);
      if ((typeof message.attempt === "number" && observed && message.attempt > observed.attempt)
        || (local && local.attempt !== message.attempt)) invalidated.push(message.id);
      if (observeReply(message, order)) recoveredStream = true;
    }
    if (invalidated.length) {
      sessionMutationEpochRef.current += 1;
      invalidateReplies(invalidated);
    }
    if (recoveredStream) setStatus(null);
    const delivered = applyLocalStreamState(session.messages, localStreamStateRef.current);
    setMessages(current => mergeChatSessionSnapshot(current, delivered, page));
    latest.current.onSession(session);
    return true;
  }

  function replyHasRegressed(message: ChatMessage) {
    const observed = observedRepliesRef.current.get(message.id);
    if (observed === null) return true;
    if (typeof message.attempt !== "number") return false;
    // Main restarts failed/cancelled replies only by incrementing the attempt.
    // Keep terminal payloads refreshable (for example, delivered attachments),
    // but never let an older read or admission ACK make that attempt active again.
    return observed !== undefined && (observed.attempt > message.attempt
      || (observed.attempt === message.attempt && observed.terminal && !chatStreamMessageIsTerminal(message)));
  }

  // Both session snapshots and Voice Call receipts can deliver Main's terminal
  // row before SSE finishes. Revoke that source before any queued delta can run.
  function observeReply(message: ChatMessage, readOrder?: number) {
    const terminal = chatStreamMessageIsTerminal(message);
    if (typeof message.attempt === "number") observedRepliesRef.current.set(message.id, { attempt: message.attempt, terminal, readOrder });
    if (!terminal) return false;
    if (message.status !== STOPPED_REPLY_STATUS) localStreamStateRef.current.delete(message.id);
    dropStreamText(message.id);
    clearReconnectNotice(message.id);
    const source = streamSources.current.get(message.id);
    if (!source) return false;
    source.close();
    streamSources.current.delete(message.id);
    return true;
  }

  function receiveTurn(
    { userMessage, assistant, streamUrl }: { userMessage: ChatMessage; assistant: ChatMessage; streamUrl?: string | null },
    optimisticMessageId?: string,
  ) {
    if (!mountedRef.current) return;
    const observed = observedRepliesRef.current.get(assistant.id);
    // The optimistic turn is the local user bubble plus its typing placeholder.
    const isOptimistic = (message: ChatMessage) => optimisticMessageId !== undefined
      && (message.id === optimisticMessageId || message.replyToMessageId === optimisticMessageId);
    // Voice Call repeats admission while it waits. Once streaming starts,
    // even a disconnected source keeps its cards and outstanding Main read.
    const emptyAdmission = assistant.status === "generating" && !assistant.content && !assistant.attachments?.length;
    const repeatedAdmission = observed && observed.attempt === assistant.attempt
      && (assistant.status === "pending" || (emptyAdmission && localStreamStateRef.current.get(assistant.id)?.attempt === assistant.attempt));
    if (replyHasRegressed(assistant) || repeatedAdmission) {
      if (optimisticMessageId) setMessages(current => current.filter(message => !isOptimistic(message)));
      return;
    }
    context({ invalidate: true });
    if (observed && typeof assistant.attempt === "number" && observed.attempt < assistant.attempt) invalidateReplies([assistant.id]);
    if (observeReply(assistant)) setStatus(null);
    // Typed sends replace their optimistic bubble and start with an empty stream.
    // Voice Call receipts can already carry a partial reply; retain that text.
    // A pending receipt also has a URL. Main only permits streaming once it
    // confirms admission, for both typed messages and Voice Call turns.
    const liveUrl = assistant.status === "generating" ? streamUrl : null;
    const delivered = applyLocalStreamState(
      [userMessage, optimisticMessageId && liveUrl ? { ...assistant, content: "" } : assistant],
      localStreamStateRef.current,
    );
    setMessages(current => mergeCanonicalMessages(
      current.filter(message => !isOptimistic(message)),
      delivered,
    ));
    if (assistant.status === "blocked") {
      if (optimisticMessageId) setStatus("That message was blocked by our safety policy.");
    } else if (liveUrl) {
      streamAssistant(liveUrl, assistant.id, assistant.content);
    }
  }

  // Revision receipts do not contain the updated transcript.
  // Reject reads started during the write and retry only the GET if it fails.
  async function refreshCommittedRevision() {
    const revision = context({ invalidate: true });
    try {
      return await revision.refresh();
    } catch {
      if (!revision.isCurrent()) return null;
      await new Promise(resolve => window.setTimeout(resolve, 500));
      return revision.refresh().catch(() => {
        if (revision.isCurrent()) setStatus("Change saved. Reload this chat to see the latest reply.");
        return null;
      });
    }
  }

  async function readRevisedReply(reply: ChatMessage) {
    if (replyHasRegressed(reply)) return;
    const isActive = currentLifecycle();
    if (observedRepliesRef.current.get(reply.id)?.attempt !== reply.attempt) invalidateReplies([reply.id]);
    observeReply(reply);
    const session = await refreshCommittedRevision();
    if (isActive() && reply.status === "blocked" && session?.messages.some(message =>
      message.id === reply.id && message.attempt === reply.attempt && message.status === "blocked")) {
      setStatus("That message was blocked by our safety policy.");
    }
  }

  async function edit({ messageId, content, attempt, idempotencyKey, allowPaidImage }: {
    messageId: string;
    content: string;
    attempt: number;
    idempotencyKey: string;
    allowPaidImage: boolean;
  }): Promise<"applied" | "quota_exhausted" | "failed"> {
    const isActive = currentLifecycle();
    const expectedReply = chatReplyForMessage(latest.current.messages, messageId);
    context({ invalidate: true });
    let accepted = false;
    try {
      const response = await fetchForSession(`/api/v1/messages/${encodeURIComponent(messageId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
        body: JSON.stringify({ content, attempt, ...(allowPaidImage ? { allowPaidImage } : {}) }),
      });
      if (!isActive()) return "failed";
      if (response.status === 402) {
        setStatus("Daily free message limit reached.");
        return "quota_exhausted";
      }
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        if (!isActive()) return "failed";
        if (response.status === 409) await refresh().catch(() => undefined);
        if (isActive()) setStatus(chatFailureCopy(failure, "Couldn't edit the message. Please try again."));
        return "failed";
      }
      const payload = await response.json() as { assistantMessageId?: string; attempt?: number; status?: string };
      if (!isActive()) return "failed";
      const { assistantMessageId, attempt: revisedAttempt, status } = payload;
      if (!assistantMessageId || assistantMessageId !== expectedReply?.id || revisedAttempt !== attempt + 1
        || !status || !REVISION_STATUSES.has(status)) {
        throw new Error("Invalid chat edit receipt");
      }
      accepted = true;
      await readRevisedReply({ id: assistantMessageId, role: "assistant", attempt: revisedAttempt, content: "", status });
      return "applied";
    } catch {
      if (isActive()) setStatus("Couldn't edit the message. Please try again.");
      return accepted ? "applied" : "failed";
    }
  }

  // An advanced attempt may originate in another tab. After an uncertain
  // receipt, report only what Main shows now and never repeat the command.
  async function reconcileReply(messageId: string, attempt: number, fallback: string, ordinal?: number) {
    const isActive = currentLifecycle();
    const session = await context({ invalidate: true }).refresh().catch(() => null);
    if (!isActive()) return;
    const current = session?.messages.find(row => row.id === messageId);
    if (ordinal !== undefined && current?.replyVersions?.some(version => version.current && version.ordinal === ordinal)) {
      setStatus("That version is currently selected.");
    } else if (current?.attempt && current.attempt > attempt) {
      setStatus("This reply changed. Showing the latest version.");
    } else if (session && !current && !chatSessionPage(session).hasEarlier) {
      setStatus("This message is no longer in the chat.");
    } else {
      setStatus(fallback);
    }
  }

  async function regenerate(messageId: string, attempt: number) {
    const isActive = currentLifecycle();
    context({ invalidate: true });
    const unknown = "Couldn't confirm the new reply. Reload this chat to check.";
    try {
      const response = await fetchForSession(`/api/v1/messages/${encodeURIComponent(messageId)}/regenerate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attempt }),
      });
      if (!isActive()) return;
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        if (!isActive()) return;
        if (response.status === 409 || response.status === 404 || response.status >= 500) {
          return reconcileReply(messageId, attempt, chatFailureCopy(failure, unknown));
        }
        setStatus(chatFailureCopy(failure, "Couldn't regenerate. Please try again."));
        return;
      }
      const payload = await response.json() as { assistantMessageId?: string; attempt?: number; status?: string };
      if (!isActive()) return;
      if (payload.assistantMessageId !== messageId || payload.attempt !== attempt + 1
        || !payload.status || !REVISION_STATUSES.has(payload.status)) throw new Error("Invalid regeneration receipt");
      const reply = { id: messageId, role: "assistant", attempt: payload.attempt, content: "", status: payload.status };
      // A delayed admission may already be terminal. Fetch its body and cards
      // from Main without replaying the command or opening an obsolete stream.
      if (chatStreamMessageIsTerminal(reply)) return readRevisedReply(reply);
      // A session read may already have delivered this attempt, including
      // provisional text, attachments or the final reply.
      const observed = observedRepliesRef.current.get(messageId);
      if (observed === null || (observed && observed.attempt >= payload.attempt)) return;
      context({ invalidate: true });
      invalidateReplies([messageId]);
      observeReply(reply);
      setMessages(current => current.map(message => message.id === messageId
        ? { ...message, ...reply, attachments: undefined, replyVersions: undefined, failureCode: undefined,
          replyInterrupted: undefined, replyLimitReached: undefined }
        : message));
      resumePendingStreams([reply]);
    } catch {
      if (isActive()) await reconcileReply(messageId, attempt, unknown);
    }
  }

  // Selecting an earlier version is a Main revision with no model execution:
  // nothing streams, so the authoritative session read replaces the bubble.
  async function selectVersion(messageId: string, ordinal: number, attempt: number): Promise<boolean> {
    const isActive = currentLifecycle();
    context({ invalidate: true });
    const unknown = "Couldn't confirm the selected version. Reload this chat to check.";
    try {
      const response = await fetchForSession(`/api/v1/messages/${encodeURIComponent(messageId)}/versions/select`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ordinal, attempt }),
      });
      if (!isActive()) return false;
      const receipt = await response.json().catch(() => null);
      if (!isActive()) return false;
      if (!response.ok || receipt?.assistantMessageId !== messageId || receipt?.attempt !== attempt + 1 || receipt?.status !== "sent") {
        await reconcileReply(messageId, attempt, chatFailureCopy(receipt, unknown), ordinal);
        return false;
      }
      // applySession invalidates only the superseded attempt. A newer reply
      // may already be streaming by the time this acknowledgement arrives.
      const session = await refreshCommittedRevision();
      if (!isActive() || !session) return false;
      const current = session.messages.find(row => row.id === messageId);
      if (current?.attempt === receipt.attempt && current?.status === "sent"
        && (!current.replyVersions || current.replyVersions.some(version => version.current && version.ordinal === ordinal))) return true;
      setStatus(current?.attempt && current.attempt > attempt ? "This reply changed. Showing the latest version." : unknown);
      return false;
    } catch {
      if (isActive()) await reconcileReply(messageId, attempt, unknown, ordinal);
      return false;
    }
  }

  async function deleteTurn(messageId: string, attempt: number) {
    const isActive = currentLifecycle();
    context({ invalidate: true });
    const response = await fetchForSession(`/api/v1/messages/${encodeURIComponent(messageId)}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ attempt }),
    }).catch(() => null);
    if (!isActive()) return;
    const receipt = await response?.json().catch(() => null);
    if (!isActive()) return;
    if (response?.ok && receipt?.ok === true) {
      removeTurn(messageId);
      return;
    }
    if (response?.status === 404 && chatFailureCode(receipt) === "not_found") {
      removeTurn(messageId);
      setStatus("This message is no longer in the chat.");
      return;
    }
    if (response && !response.ok && response.status !== 409 && response.status < 500) {
      setStatus(chatFailureCopy(receipt, "Couldn't delete the message. Please try again."));
      return;
    }
    const session = await context({ invalidate: true }).refresh().catch(() => null);
    if (!isActive()) return;
    const current = session && chatReplyForMessage(session.messages, messageId);
    if (session && !current && !chatSessionPage(session).hasEarlier && !session.messages.some(row => row.id === messageId)) {
      removeTurn(messageId);
      setStatus("This message is no longer in the chat.");
    } else if (current?.attempt && current.attempt > attempt) {
      setStatus("This reply changed. Review it before deleting.");
    } else {
      setStatus(chatFailureCopy(receipt, "Couldn't confirm deletion. Reload this chat to check."));
    }
  }

  function removeTurn(messageId: string) {
    if (!mountedRef.current) return;
    context({ invalidate: true });
    const messages = latest.current.messages;
    const target = messages.find(message => message.id === messageId);
    const userMessageId = target?.role === "user" ? target.id : target?.replyToMessageId;
    // Main deletes one complete Turn from either message id.
    const belongsToTurn = (message: ChatMessage) => message.id === messageId
      || (userMessageId !== undefined && (message.id === userMessageId || message.replyToMessageId === userMessageId));
    const removed = [...new Set([messageId, ...messages.filter(belongsToTurn).map(message => message.id)])];
    for (const id of removed) observedRepliesRef.current.set(id, null);
    invalidateReplies(removed);
    setMessages(current => current.filter(message => !belongsToTurn(message)));
  }

  // SPEC: Every generating reply without a live stream gets one, whether or not
  //       it already shows text (a dead source, a reload mid-reply, a focus
  //       re-check). The replay starts from the beginning, so the text already
  //       on screen is its floor.
  function resumePendingStreams(loadedMessages: ChatMessage[]) {
    for (const message of loadedMessages) {
      if (
        message.role === "assistant" &&
        message.status === "generating" &&
        typeof message.attempt === "number" && Number.isSafeInteger(message.attempt) && message.attempt > 0 &&
        observedRepliesRef.current.get(message.id)?.attempt === message.attempt &&
        !streamSources.current.has(message.id)
      ) {
        const local = localStreamStateRef.current.get(message.id);
        const shown = local?.attempt === message.attempt && local.content.length > message.content.length
          ? local.content
          : message.content;
        streamAssistant(
          `/api/v1/chat/messages/${encodeURIComponent(message.id)}/stream?attempt=${message.attempt}`,
          message.id,
          shown,
        );
      }
    }
  }

  function streamAssistant(streamUrl: string, assistantId: string, fallback: string) {
    if (!mountedRef.current) return;
    const requestedAttempt = new URL(streamUrl, window.location.origin).searchParams.get("attempt");
    const attempt = Number(requestedAttempt);
    const local = localStreamStateRef.current.get(assistantId);
    // A lagging generating snapshot cannot undo an in-flight or acknowledged
    // exact-attempt Stop. Failed cancellation clears this fence before recovery.
    if (!Number.isSafeInteger(attempt) || attempt <= 0
      || replyHasRegressed({ id: assistantId, role: "assistant", attempt, content: "", status: "generating" })
      || stoppingAttemptsRef.current.get(assistantId) === attempt
      || (local?.attempt === attempt && local.stopped)
      || streamSources.current.has(assistantId)) return;
    observedRepliesRef.current.set(assistantId, { attempt, terminal: false });
    let streamed = "";
    // Text already shown before this source opened; a replay never undercuts it.
    let floor = fallback;
    let finished = false;
    const source = new EventSource(streamUrl);
    streamSources.current.set(assistantId, source);
    localStreamStateRef.current.set(assistantId, { attempt, content: fallback, stopped: false });
    const isCurrentSource = () => !finished && streamSources.current.get(assistantId) === source;
    const currentEvent = (event: Event) => {
      if (!isCurrentSource()) return null;
      const payload = parseStreamEvent(event);
      return payload.attempt === undefined || payload.attempt === attempt ? payload : null;
    };
    const showStreamText = (text: string) => {
      localStreamStateRef.current.set(assistantId, { attempt, content: text, stopped: false });
      queueStreamText(assistantId, text);
    };

    const finish = async (terminalError?: string) => {
      finished = true;
      // EOF otherwise reconnects the browser during a slow Main read. Keep the
      // closed source registered until Main confirms or supersedes this reply,
      // so a lagging generating snapshot cannot reopen the same attempt either.
      source.close();
      flushStreamText();
      clearReconnectNotice(assistantId);
      if (!terminalError) setStatus(null);
      const recovery = context();
      if (!streamed && floor) {
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantId ? { ...message, content: floor } : message,
          ),
        );
      }
      const outcome = await recoverAssistantFromSession(assistantId);
      if (!recovery.isCurrent()) return;
      if (outcome === "in_progress") {
        if (streamSources.current.get(assistantId) !== source) return;
        latest.current.onReconcileNeeded?.();
      }
      if (terminalError) {
        setStatus(terminalError);
      } else if (!streamed && !fallback && outcome === "terminal_empty") {
        setMessages((current) => current.filter((message) => message.id !== assistantId));
        setStatus("Reply failed to load. Please try again.");
      }
    };

    source.addEventListener("open", () => {
      if (isCurrentSource()) clearReconnectNotice(assistantId);
    });

    source.addEventListener("delta", (event) => {
      const data = currentEvent(event);
      if (!data) return;
      clearReconnectNotice(assistantId);
      const delta = typeof data.delta === "string" ? data.delta : "";
      streamed += delta;
      const visible = chatStreamVisibleText(streamed, floor);
      if (visible === streamed) floor = "";
      showStreamText(visible);
    });

    source.addEventListener("replace", (event) => {
      const data = currentEvent(event);
      if (!data) return;
      clearReconnectNotice(assistantId);
      streamed = typeof data.content === "string" ? data.content : "";
      floor = "";
      showStreamText(streamed);
    });

    // A concurrent poll covers a notification only when it started afterwards
    // and its applied page actually included this reply.
    let readingAttachments = false;
    let changedAfter: number | null = null;
    const covered = (order: number) => (observedRepliesRef.current.get(assistantId)?.readOrder ?? 0) > order;
    source.addEventListener("attachments_changed", async (event) => {
      if (currentEvent(event)?.attempt !== attempt) return;
      changedAfter = sessionReads.current.started;
      if (readingAttachments) return;
      readingAttachments = true;
      try {
        while (changedAfter !== null && isCurrentSource()) {
          const order = changedAfter;
          changedAfter = null;
          if (covered(order)) break;
          const read = context({ isCurrent: isCurrentSource });
          try {
            await read.refresh();
          } catch {
            // Access errors revoke the source. For transient failures ask the
            // serialized poller to retry rather than waiting for a heartbeat.
            if (changedAfter === null && read.isCurrent() && !covered(order)) latest.current.onReconcileNeeded?.();
          }
        }
      } finally {
        readingAttachments = false;
      }
    });

    source.addEventListener("done", event => {
      if (currentEvent(event)) void finish();
    });

    source.addEventListener("error", (event) => {
      const payload = currentEvent(event);
      if (!payload) return;
      if (chatStreamErrorDisposition(payload) === "reconnect") {
        // HTTP/auth/protocol failures can leave EventSource CLOSED, where it
        // will never reconnect itself. Let the authority poll reopen this same
        // attempt instead of retaining a dead source in the registry.
        // Its text stays as the floor for the replacement stream and for
        // lagging snapshots until Main reports the reply terminal.
        const dead = source.readyState === EventSource.CLOSED;
        if (dead) {
          finished = true;
          source.close();
          if (streamSources.current.get(assistantId) === source) streamSources.current.delete(assistantId);
        }
        noteStreamDisconnected(assistantId, attempt, dead);
        return;
      }
      void finish(chatStreamTerminalErrorMessage(payload));
    });
  }

  // SPEC: Main owns Stop's exact-attempt terminal transition. The browser closes
  // SSE immediately, then applies only the matching durable cancellation ACK.
  async function stop() {
    if (stoppingRef.current || !mountedRef.current) return;
    const isActive = currentLifecycle();
    const messages = latest.current.messages;
    const stoppedReplies = messages.flatMap((message) => {
      if (!chatStreamMessageIsInProgress(message) || typeof message.attempt !== "number"
        || !Number.isSafeInteger(message.attempt) || message.attempt <= 0) return [];
      const local = localStreamStateRef.current.get(message.id);
      return [{ messageId: message.id, attempt: message.attempt,
        content: local?.attempt === message.attempt ? local.content : message.content }];
    });
    if (stoppedReplies.length === 0) return;
    sessionMutationEpochRef.current += 1;
    for (const { messageId, attempt } of stoppedReplies) {
      stoppingAttemptsRef.current.set(messageId, attempt);
      if (observedRepliesRef.current.get(messageId)?.attempt !== attempt) continue;
      streamSources.current.get(messageId)?.close();
      streamSources.current.delete(messageId);
      clearReconnectNotice(messageId);
    }
    stoppingRef.current = true;
    setStopping(true);
    setStatus("Stopping reply…");
    let completionWonRace = false;
    const results = await Promise.all(
      stoppedReplies.map(async ({ messageId, attempt }) => {
        const response = await fetchForSession(
          `/api/v1/messages/${encodeURIComponent(messageId)}/cancel`,
          { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attempt }) },
        );
        if (response.ok) {
          const result = await response.json() as { cancelled?: boolean; attempt?: number };
          if (result.attempt !== attempt || typeof result.cancelled !== "boolean") return false;
          completionWonRace ||= result.cancelled === false;
        }
        return response.ok;
      }),
    ).catch(() => [false]);
    // A Stop belongs to the attempt visible when clicked, even if another
    // page has already advanced the same assistant id while its ACK travelled.
    if (!isActive()) return;
    for (const { messageId, attempt } of stoppedReplies) {
      if (stoppingAttemptsRef.current.get(messageId) === attempt) stoppingAttemptsRef.current.delete(messageId);
    }
    const currentReplies = stoppedReplies.filter(({ messageId, attempt }) =>
      observedRepliesRef.current.get(messageId)?.attempt === attempt);
    if (currentReplies.length === 0) {
      setStatus(null);
      stoppingRef.current = false;
      if (mountedRef.current) setStopping(false);
      return;
    }
    if (!results.every(Boolean) || completionWonRace) {
      for (const { messageId, attempt } of currentReplies) {
        if (localStreamStateRef.current.get(messageId)?.attempt === attempt) localStreamStateRef.current.delete(messageId);
      }
      setStatus(completionWonRace ? null : "Couldn't stop the reply. Reconnecting…");
      try {
        await refresh();
      } catch {
        // Keep the explicit reconnecting state; the normal poll loop remains
        // the recovery path when this immediate authority read also fails.
      } finally {
        if (isActive()) {
          stoppingRef.current = false;
          setStopping(false);
        }
      }
      return;
    }
    for (const { messageId, attempt, content } of currentReplies) {
      const local = localStreamStateRef.current.get(messageId);
      localStreamStateRef.current.set(messageId, {
        attempt,
        content: local?.attempt === attempt ? local.content : content,
        stopped: true,
      });
    }
    const stoppedState = new Map(localStreamStateRef.current);
    setMessages(current => applyLocalStreamState(current, stoppedState));
    setStatus("Reply stopped. Regenerate for a new one.");
    stoppingRef.current = false;
    setStopping(false);
  }

  async function recoverAssistantFromSession(assistantId: string): Promise<ChatStreamAuthorityOutcome> {
    const recovery = context();
    for (const delay of TERMINAL_RECOVERY_DELAYS_MS) {
      if (delay > 0) await new Promise(resolve => window.setTimeout(resolve, delay));
      // A concurrent read can confirm the terminal row during retry backoff.
      if (!recovery.isCurrent() || !streamSources.current.has(assistantId)) return "in_progress";
      try {
        // The closed source is still registered for this attempt. A newer
        // attempt discovered during recovery must start streaming immediately.
        const session = await recovery.refresh();
        if (!session || !recovery.isCurrent()) return "in_progress";
        const assistant = session.messages.find(message => message.id === assistantId);
        if (!assistant || !chatStreamMessageIsTerminal(assistant)) continue;
        return assistant.content.trim() || assistant.attachments?.length ? "terminal_content" : "terminal_empty";
      } catch {
        // Transient reads do not change the durable attempt; retry, then leave
        // the regular conversation poll in charge of recovery.
      }
    }
    return "in_progress";
  }

  return { stopping, refresh, context, receiveTurn, edit, regenerate, selectVersion, deleteTurn, reset, stop, streamHealthy };
}

function parseStreamEvent(event: Event): Record<string, unknown> {
  try {
    const data = (event as MessageEvent<string>).data;
    const parsed = JSON.parse(data) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
