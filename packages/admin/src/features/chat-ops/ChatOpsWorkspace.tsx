"use client";

import {
  MAIN_TO_CHAT_REPLAY_CONFIRMATION,
  MAIN_TO_CHAT_TARGET_MISSING_CONFIRMATION,
  type AdminCommandStatus,
  type ChatOpsDiagnostics,
  type ChatOpsSession,
  type MainToChatOutboxEvent,
  type MainToChatOutboxReplayResult,
  type MainToChatOutboxTargetMissingDispositionResult,
} from "@idream/shared/admin";
import { useAdminI18n } from "@/components/admin/i18n";
import { Loader2, RefreshCcw, RotateCcw, Search } from "lucide-react";
import type { FormEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet } from "@/components/admin/api";
import { AuthorityRequestError } from "@/components/admin/ui/AuthorityRequestError";
import {
  ConfirmDialog,
  type ConfirmSpec,
} from "@/components/admin/ui/ConfirmDialog";
import { RequestErrorDetails } from "@/components/admin/ui/RequestErrorDetails";
import { operatorErrorCopy } from "@/components/admin/ui/request-error-copy";
import { DataTable, type DataTableHeader, type DataTableRow } from "@/components/admin/ui/DataTable";
import { EmptyState } from "@/components/admin/ui/EmptyState";
import { useAdminFormat } from "@/components/admin/ui/format";
import { PageHeader } from "@/components/admin/ui/PageHeader";
import { Pagination } from "@/components/admin/ui/Pagination";
import { useToast } from "@/components/admin/ui/Toast";
import { useWorkspaceRefresh } from "@/features/workspace-refresh";
import { type AuthorityResource, useAuthorityResource } from "@/lib/authority-resource";
import { AdminV2RequestError } from "@/lib/admin-v2-api";
import { createLatestRequestGate, type LatestRequestToken } from "@/lib/latest-request";
import { adminV2Operation, type AdminV2OperationOptions } from "@/lib/admin-v2-operation";
import { canonicalListEmptyTitle } from "@/features/compatibility-lists/empty-state";
import {
  chatOpsPath,
  chatOpsQueryFromSearch,
  chatOpsWorkspaceUrl,
  defaultChatOpsQuery,
  type ChatOpsAuthority,
  type ChatOpsQuery,
} from "./query";

import { ChatEngagementPanel } from "./ChatEngagementPanel";

type Row = Record<string, unknown>;
type PageInfo = { endCursor: string | null; hasNextPage: boolean };
type ChatResponse = {
  configured: boolean;
  diagnostics?: ChatOpsDiagnostics;
  checkedAt?: string | null;
  overview?: Row | null;
  items?: Row[];
  pageInfo?: PageInfo;
};
type AuthorityState = AuthorityResource<ChatResponse>;

export function mainToChatReplayPayload(
  events: readonly MainToChatOutboxEvent[],
  reason: string,
) {
  return {
    events: events.map((event) => ({
      id: event.id,
      expectedAttempts: event.attempts,
      expectedUpdatedAt: event.updatedAt,
    })),
    reason: {
      code: "operator_replay",
      summary: reason.trim(),
    },
    confirmation: MAIN_TO_CHAT_REPLAY_CONFIRMATION,
  };
}

export function summarizeMainToChatReplay(
  results: ReadonlyArray<{ readonly outcome: string }>,
) {
  const counts = new Map<string, number>();
  for (const { outcome } of results) {
    counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([outcome, count]) => `${outcome}: ${count}`)
    .join(" · ");
}

export function mainToChatTargetMissingPayload(
  events: readonly MainToChatOutboxEvent[],
  reason: string,
) {
  return {
    events: events.map((event) => ({
      id: event.id,
      expectedAttempts: event.attempts,
      expectedUpdatedAt: event.updatedAt,
      expectedEnvelopeHash: event.envelopeHash!,
      expectedTarget: event.receiverAuthority.target!,
    })),
    reason: {
      code: "receiver_target_missing",
      summary: reason.trim(),
    },
    confirmation: MAIN_TO_CHAT_TARGET_MISSING_CONFIRMATION,
  };
}

function replayAllowed(event: MainToChatOutboxEvent) {
  return event.envelopeHash !== null && [
    "exact_receipt",
    "target_present",
    "no_target_required",
  ].includes(event.receiverAuthority.disposition);
}

function targetMissingDiscardAllowed(event: MainToChatOutboxEvent) {
  return event.envelopeHash !== null &&
    [
      "expected_target_missing",
      // Chat may have committed its idempotent receipt before Main rolled back.
      // Re-running this command finalizes Main; replay must remain disabled.
      "discarded_target_missing",
    ].includes(event.receiverAuthority.disposition) &&
    event.receiverAuthority.target !== null;
}

function rowActionable(
  event: MainToChatOutboxEvent,
  canReplay: boolean,
  canDiscardMissing: boolean,
) {
  return (canReplay && replayAllowed(event)) ||
    (canDiscardMissing && targetMissingDiscardAllowed(event));
}

function receiverAuthorityLabel(
  disposition: MainToChatOutboxEvent["receiverAuthority"]["disposition"],
) {
  switch (disposition) {
    case "expected_target_missing":
      return "Expected target missing";
    case "target_present":
      return "Target present · replay eligible";
    case "exact_receipt":
      return "Exact receiver receipt · replay eligible";
    case "no_target_required":
      return "No receiver target required · replay eligible";
    case "discarded_target_missing":
      return "Target missing already recorded";
    case "receiver_hash_conflict":
      return "Receiver envelope hash conflict";
    case "receiver_quarantined":
      return "Receiver receipt quarantined";
    case "invalid_event_payload":
      return "Invalid event payload";
    case "invalid_envelope":
      return "Invalid durable envelope";
    case "unavailable":
      return "Receiver authority unavailable";
  }
}

const authorities: ChatOpsAuthority[] = [
  "overview",
  "providers",
  "sessions",
  "usage",
  "events",
];
const emptyPageInfo: PageInfo = { endCursor: null, hasNextPage: false };
const FAILED_DELIVERY_PAGE_SIZE = 50;
const cursorKeys = { sessions: "sessionCursor", usage: "usageCursor", events: "eventCursor" } as const;
type PagedAuthority = keyof typeof cursorKeys;
const emptyPageTrails = (): Record<PagedAuthority, string[]> => ({ sessions: [], usage: [], events: [] });

// A list cursor changes only that list. A provider probe must never be
// restarted or superseded by navigating a different authority.
function useChatOpsResource(query: ChatOpsQuery | null, authority: ChatOpsAuthority) {
  const key = query ? chatOpsPath(query, authority) : "";
  const load = useCallback(() => apiGet<ChatResponse>(key), [key]);
  const state = useAuthorityResource({ key, enabled: query !== null, load });
  useWorkspaceRefresh(state.refresh, query !== null);
  return state;
}

export function ChatOpsWorkspace({
  canRead,
  canMigrateSessionRelease = false,
  canReadMainOutbox = false,
  canReplayMainOutbox = false,
  canDiscardMissingMainOutbox = false,
}: {
  canRead: boolean;
  canMigrateSessionRelease?: boolean;
  canReadMainOutbox?: boolean;
  canReplayMainOutbox?: boolean;
  canDiscardMissingMainOutbox?: boolean;
}) {
  const { t } = useAdminI18n();
  const [applied, setQuery] = useState<ChatOpsQuery | null>(null);
  const query = applied ?? defaultChatOpsQuery;
  const [draft, setDraft] = useState<ChatOpsQuery>(defaultChatOpsQuery);
  // SPEC: 三块列表各有自己的游标轨迹 —— 共用一个 URL，但各自独立翻页。
  const [trails, setTrails] = useState<Record<PagedAuthority, string[]>>(emptyPageTrails);
  // Wait for URL restoration so a scoped link never reads unfiltered rows.
  const scope = canRead ? applied : null;
  const states = {
    overview: useChatOpsResource(scope, "overview"),
    providers: useChatOpsResource(scope, "providers"),
    sessions: useChatOpsResource(scope, "sessions"),
    usage: useChatOpsResource(scope, "usage"),
    events: useChatOpsResource(scope, "events"),
  };

  useEffect(() => {
    const restore = () => {
      const next = currentQuery();
      setQuery(next);
      setDraft(next);
      setTrails(emptyPageTrails());
    };
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  function navigate(next: ChatOpsQuery, nextTrails: typeof trails) {
    const url = chatOpsWorkspaceUrl(window.location.pathname, window.location.search, next);
    window.history.pushState(null, "", url);
    setQuery(next);
    setTrails(nextTrails);
  }

  function pageList(authority: PagedAuthority) {
    return (next: ChatOpsQuery, trail: string[]) => navigate(next, { ...trails, [authority]: trail });
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = { ...draft };
    const nextTrails = { ...trails };
    // 草稿可能早于翻页。用同一个游标比较实际请求，避免无关筛选卸载待核对的迁移命令。
    for (const authority of Object.keys(cursorKeys) as PagedAuthority[]) {
      const key = cursorKeys[authority];
      next[key] = query[key];
      if (chatOpsPath(query, authority) !== chatOpsPath(next, authority)) {
        next[key] = "";
        nextTrails[authority] = [];
      }
    }
    navigate(next, nextTrails);
  }

  function reset() {
    setDraft(defaultChatOpsQuery);
    navigate(defaultChatOpsQuery, emptyPageTrails());
  }

  // SPEC: Connected requires a current successful answer from every authority.
  // INTENT: A failed refresh must not let previously loaded data hide an outage.
  const pending = authorities.some((authority) => states[authority].loading ||
    (states[authority].data === null && !states[authority].error));
  const degraded = authorities.filter((authority) => states[authority].error ||
    (states[authority].data && !states[authority].data.configured));
  // Main 可以读到 Chat 诊断，并不意味着 Agent 已能接纳新请求。审核行独立于模型就绪状态。
  const model = states.providers.data?.items?.find((row) => row.provider === "chat_model");
  const overview = states.overview.data?.overview ?? null;
  // SPEC: Sessions / Usage lists are customer-scoped; when they come back empty on an
  //       unfiltered view, say how many internal/test rows the scope left out (the overview
  //       already counts them) instead of claiming nothing exists.
  const scopeExcluded = (overview?.dataScope as { excluded?: Record<string, unknown> } | undefined)?.excluded ?? {};
  const excludedSum = (...keys: string[]) => keys.reduce((sum, key) => {
    const count = scopeExcluded[key];
    return sum + (typeof count === "number" ? count : 0);
  }, 0);
  const sessionsExcluded = query.userId || query.characterId || query.releasePin !== "all"
    ? 0
    : query.sessionStatus === "all"
      ? excludedSum("activeSessions", "archivedSessions")
      : excludedSum(`${query.sessionStatus}Sessions`);
  const usageExcluded = query.userId ? 0 : excludedSum("usageRowsToday");
  return (
    <section className="space-y-5">
      <PageHeader
        purpose={t("Inspect Chat Service health, session metadata, quota usage, and moderation events without exposing message plaintext.")}
        title={t("Chat Operations")}
      />
      <div
        className="flex flex-wrap justify-between gap-3 text-xs text-[var(--ad-text-muted)]"
        role="status"
      >
        <div className="flex flex-wrap gap-3">
          <Freshness authority="Overview" state={states.overview} />
          <Freshness authority="Provider health" state={states.providers} />
          <Freshness authority="Sessions" state={states.sessions} />
          <Freshness authority="Usage" state={states.usage} />
          <Freshness authority="Events" state={states.events} />
        </div>
        {!canRead ? (
          <strong>{t("No access · chat.ops.read is not granted")}</strong>
        ) : degraded.length === 0 && pending ? (
          <strong>{t("Chat Service state not established yet")}</strong>
        ) : degraded.length === 0 && model?.ok !== true ? (
          <strong className="text-[var(--ad-yellow-text)]">
            {model?.ok === false ? t("Chat model is not ready") : t("Chat model status is unavailable")}
          </strong>
        ) : degraded.length === 0 ? (
          <strong>{t("Chat Service connected")}</strong>
        ) : (
          <strong className="text-[var(--ad-yellow-text)]">
            {t("Chat Service degraded · {degraded} of {total} authorities unavailable", {
              degraded: degraded.length,
              total: authorities.length,
            })}
          </strong>
        )}
      </div>
      <form
        className="grid gap-3 rounded-lg border border-[var(--ad-border)] bg-[var(--ad-surface)] p-4 md:grid-cols-2 xl:grid-cols-4"
        onSubmit={apply}
      >
        <Field
          label="User ID"
          onChange={(userId) => setDraft((value) => ({ ...value, userId }))}
          value={draft.userId}
        />
        <Field
          label="Character ID"
          onChange={(characterId) =>
            setDraft((value) => ({ ...value, characterId }))
          }
          value={draft.characterId}
        />
        <Select
          label="Session status"
          onChange={(sessionStatus) =>
            setDraft((value) => ({ ...value, sessionStatus }))
          }
          options={["active", "archived", "deleted", "all"]}
          value={draft.sessionStatus}
        />
        <Select
          label="Release pin"
          onChange={(releasePin) => setDraft((value) => ({ ...value, releasePin }))}
          options={["all", "legacy", "unpinned"]}
          value={draft.releasePin}
        />
        <Select
          label="Rows"
          onChange={(limit) => setDraft((value) => ({ ...value, limit }))}
          numeric
          options={["25", "50", "100"]}
          value={draft.limit}
        />
        <Select
          label="Event status"
          onChange={(eventStatus) =>
            setDraft((value) => ({ ...value, eventStatus }))
          }
          options={["all", "blocked", "flagged", "passed"]}
          value={draft.eventStatus}
        />
        <Select
          label="Event layer"
          onChange={(eventLayer) =>
            setDraft((value) => ({ ...value, eventLayer }))
          }
          options={["all", "input", "output"]}
          value={draft.eventLayer}
        />
        <Field
          label="Policy code"
          onChange={(policyCode) =>
            setDraft((value) => ({ ...value, policyCode }))
          }
          value={draft.policyCode}
        />
        <Field
          label="Target ID"
          onChange={(targetId) => setDraft((value) => ({ ...value, targetId }))}
          value={draft.targetId}
        />
        <div className="flex gap-2 md:col-span-2 xl:col-span-4">
          <button
            className="inline-flex min-h-11 items-center gap-2 rounded-md bg-[var(--ad-ink)] px-4 text-sm font-semibold text-white"
            disabled={!canRead}
            type="submit"
          >
            <Search className="h-4 w-4" />

            {t("Filter Chat Ops")}
          </button>
          <button
            className="inline-flex min-h-11 items-center gap-2 rounded-md border px-4 text-sm"
            onClick={reset}
            type="button"
          >
            <RotateCcw className="h-4 w-4" />

            {t("Reset")}
          </button>
        </div>
      </form>
      <MainToChatFailedOutboxPanel
        key={`${canReadMainOutbox}:${canReplayMainOutbox}:${canDiscardMissingMainOutbox}`}
        canRead={canReadMainOutbox}
        canReplay={canReplayMainOutbox}
        canDiscardMissing={canDiscardMissingMainOutbox}
      />
      {canRead ? (
        <>
          <AuthorityError state={states.overview} />
          <DiagnosticsNotice data={states.overview.data} />
          {states.overview.data ? (
            <ChatOpsOverviewCards overview={overview} />
          ) : (
            <Loading authority={AUTHORITY_LABELS.overview} state={states.overview} />
          )}

          <AuthorityError state={states.providers} />
          <DiagnosticsNotice data={states.providers.data} />
          {states.providers.data && !states.providers.error && (!states.providers.data.configured || model?.ok !== true) ? (
            <button
              className="inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm font-semibold disabled:opacity-50"
              disabled={states.providers.loading}
              onClick={() => void states.providers.refresh()}
              type="button"
            >
              <RefreshCcw className="h-4 w-4" />
              {t("Check Chat model again")}
            </button>
          ) : null}
          <AuthorityTable
            authority="providers"
            empty="No chat providers are configured"
            rows={states.providers.data?.items ?? []}
            state={states.providers}
          />

          <AuthorityError state={states.usage} />
          <DiagnosticsNotice data={states.usage.data} />
          <AuthorityTable
            authority="usage"
            empty={
              query.userId
                ? "No chat usage matches this user"
                : usageExcluded > 0
                  ? "No customer chat usage for the current product day"
                  : "No chat usage exists for the current product day"
            }
            excluded={usageExcluded}
            rows={states.usage.data?.items ?? []}
            state={states.usage}
          />
          <Pager
            authority="usage"
            loading={states.usage.loading}
            navigate={pageList("usage")}
            pageInfo={states.usage.data?.pageInfo ?? emptyPageInfo}
            query={query}
            rowCount={states.usage.data?.items?.length ?? 0}
            trail={trails.usage}
          />

          <AuthorityError state={states.sessions} />
          <DiagnosticsNotice data={states.sessions.data} />
          <SessionPinMigration
            key={`${chatOpsPath(query, "sessions")}:${canMigrateSessionRelease}`}
            canMigrate={canMigrateSessionRelease}
            onDone={states.sessions.refresh}
            state={states.sessions}
          />
          <AuthorityTable
            authority="sessions"
            empty={sessionsExcluded > 0
              ? "No customer chat sessions"
              : canonicalListEmptyTitle("chat_sessions", sessionFiltered(query))}
            excluded={sessionsExcluded}
            rows={states.sessions.data?.items ?? []}
            state={states.sessions}
          />
          <Pager
            authority="sessions"
            loading={states.sessions.loading}
            navigate={pageList("sessions")}
            pageInfo={states.sessions.data?.pageInfo ?? emptyPageInfo}
            query={query}
            rowCount={states.sessions.data?.items?.length ?? 0}
            trail={trails.sessions}
          />

          <ChatEngagementPanel key={`${query.userId}:${query.characterId}`} userId={query.userId} characterId={query.characterId} />

          <AuthorityError state={states.events} />
          <DiagnosticsNotice data={states.events.data} />
          <AuthorityTable
            authority="events"
            empty={
              eventFiltered(query)
                ? "No chat events match these filters"
                : "No chat events exist yet"
            }
            rows={states.events.data?.items ?? []}
            state={states.events}
          />
          <Pager
            authority="events"
            loading={states.events.loading}
            navigate={pageList("events")}
            pageInfo={states.events.data?.pageInfo ?? emptyPageInfo}
            query={query}
            rowCount={states.events.data?.items?.length ?? 0}
            trail={trails.events}
          />
        </>
      ) : null}
    </section>
  );
}

function MainToChatFailedOutboxPanel({
  canRead,
  canReplay,
  canDiscardMissing,
}: {
  canRead: boolean;
  canReplay: boolean;
  canDiscardMissing: boolean;
}) {
  const { t, value } = useAdminI18n();
  const format = useAdminFormat();
  const { toast } = useToast();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmation, setConfirmation] = useState<ConfirmSpec | null>(null);
  const [receipt, setReceipt] = useState<MainToChatOutboxReplayResult | MainToChatOutboxTargetMissingDispositionResult | null>(null);
  const [cursorTrail, setCursorTrail] = useState<string[]>([]);
  const cursor = cursorTrail.at(-1);
  const load = useCallback(() => {
    const params = new URLSearchParams({ status: "failed", limit: String(FAILED_DELIVERY_PAGE_SIZE) });
    if (cursor) params.set("cursor", cursor);
    return adminV2Operation("GET /api/v2/admin/chat/main-outbox-events", { query: params });
  }, [cursor]);
  const { data, loading, error, cause, refresh } = useAuthorityResource({
    key: cursor ?? "",
    enabled: canRead,
    load,
  });

  // 选择与确认只属于一次读取。翻页切换资源，刷新回首页，失败重试留在原页。
  function showPage(trail: string[] = []) {
    setSelected(new Set());
    setConfirmation(null);
    setCursorTrail(trail);
    if (cursor === trail.at(-1)) return refresh();
  }
  useWorkspaceRefresh(showPage, canRead);

  const rows = data?.items ?? [];
  const selectableRows: MainToChatOutboxEvent[] = [];
  const selectedRows: MainToChatOutboxEvent[] = [];
  let unavailable = 0;
  for (const row of rows) {
    if (row.receiverAuthority.disposition === "unavailable") unavailable++;
    if (!rowActionable(row, canReplay, canDiscardMissing)) continue;
    selectableRows.push(row);
    if (selected.has(row.id)) selectedRows.push(row);
  }
  const replayRows = selectedRows.filter(replayAllowed);
  const targetMissingRows = selectedRows.filter(targetMissingDiscardAllowed);
  const allSelected =
    selectableRows.length > 0 && selectedRows.length === selectableRows.length;
  const selectable = !loading && error === null && data?.freshness === "fresh" && (canReplay || canDiscardMissing);

  function deliverySummary(events: readonly MainToChatOutboxEvent[]) {
    return (
      <ul className="max-h-48 space-y-2 overflow-y-auto break-all">
        {events.map(({ id, eventType, receiverAuthority: receiver }) => (
          <li key={id}>
            <code>{id}</code> · {eventType} · {t(receiverAuthorityLabel(receiver.disposition))}
            {receiver.target ? <code> · {receiver.target.kind}:{receiver.target.id}</code> : null}
          </li>
        ))}
      </ul>
    );
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function requestReplay() {
    if (
      !canReplay ||
      selectedRows.length === 0 ||
      replayRows.length !== selectedRows.length
    ) return;
    const replayRevision = [...replayRows];
    setConfirmation({
      title: t("Replay Main → Chat failed events ({count})", {
        count: replayRevision.length,
      }),
      summary: deliverySummary(replayRevision),
      consequence: {
        effect: t(
          "The worker will retry the unchanged durable envelopes; no event is sent from this browser request. Retrying inside this dialog reuses the same idempotency key and cannot requeue twice.",
        ),
        reversible: false,
      },
      destructive: {
        expectedName: MAIN_TO_CHAT_REPLAY_CONFIRMATION,
        inputLabel: t("Replay confirmation"),
      },
      requireReason: true,
      reasonLabel: t("Replay reason (≥3)"),
      submitLabel: t("Queue replay"),
      onSubmit: async (reason) => {
        const result = await adminV2Operation(
          "POST /api/v2/admin/chat/main-outbox-events/commands/replay",
          {
            body: mainToChatReplayPayload(replayRevision, reason),
          },
        );
        setReceipt(result);
        toast({
          // 不是每条都回到队列时用 error 语气 —— 只有 error toast 不会自己消失，
          // 而「哪几条没进队列」正是运营必须读完的那句。
          tone: result.requeuedCount === result.results.length ? "success" : "error",
          title: t("Main → Chat replay result · {summary}.", {
            summary: summarizeMainToChatReplay(result.results),
          }),
        });
        await showPage();
      },
    });
  }

  function requestTargetMissingDisposition() {
    if (
      !canDiscardMissing ||
      selectedRows.length === 0 ||
      targetMissingRows.length !== selectedRows.length
    ) return;
    const missingRows = [...targetMissingRows];
    setConfirmation({
      title: t("Record expected target missing ({count})", {
        count: missingRows.length,
      }),
      summary: deliverySummary(missingRows),
      consequence: {
        effect: t(
          "This records that no user-visible Chat effect was applied and is terminal for Main. Main becomes terminal only after Chat stores the original envelope hash as a target-missing receipt. Retrying inside this dialog reuses the same idempotency key and cannot apply twice.",
        ),
        reversible: false,
      },
      destructive: {
        expectedName: MAIN_TO_CHAT_TARGET_MISSING_CONFIRMATION,
        inputLabel: t("Target-missing confirmation"),
      },
      requireReason: true,
      reasonLabel: t("Target-missing reason (≥3)"),
      submitLabel: t("Record target missing"),
      onSubmit: async (reason) => {
        const result = await adminV2Operation(
          "POST /api/v2/admin/chat/main-outbox-events/commands/discard-target-missing",
          {
            body: mainToChatTargetMissingPayload(missingRows, reason),
          },
        );
        setReceipt(result);
        toast({
          tone: result.discardedCount === result.results.length ? "success" : "error",
          title: t("Main → Chat target-missing result · {summary}.", {
            summary: summarizeMainToChatReplay(result.results),
          }),
        });
        await showPage();
      },
    });
  }

  // SPEC: 勾选框留在单元格里，不用 DataTable 自带的多选列。
  // INTENT: 收件方状态不安全的行必须是 disabled 的勾选框 + aria-describedby 说明原因；
  // DataTable 的 selection 目前表达不了「这一行不可选、原因是什么」，静默不选中对读屏用户
  // 等于没有反馈。能表达之后再把这一列交回去。
  // INTENT: 列顺序按单元格重排过 —— 原先手写表头把 Aggregate 排在 Receiver authority 前面，
  // 而单元格是反的，整张表有两列的表头对不上内容。
  const headers: DataTableHeader[] = [
    ...(selectable ? [{ label: "Select", width: "4rem" }] : []),
    { label: "Event", width: "14rem" },
    { label: "Receiver authority", width: "18rem" },
    { label: "Aggregate", width: "12rem" },
    { label: "Attempts / retry", width: "10rem" },
    { label: "Last error", width: "18rem" },
    { label: "Envelope hash", width: "16rem" },
    { label: "Updated", width: "10rem" },
  ];
  const tableRows: DataTableRow[] = rows.map((row, index) => {
    const disabledReasonId = `main-to-chat-replay-disabled-${index}`;
    const actionable = rowActionable(row, canReplay, canDiscardMissing);
    return {
      id: row.id,
      cells: [
        ...(selectable ? [
          <input
            aria-describedby={actionable ? undefined : disabledReasonId}
            aria-label={t("Select failed event {id}", { id: row.id })}
            checked={selected.has(row.id)}
            disabled={!actionable}
            key="select"
            onChange={() => toggle(row.id)}
            type="checkbox"
          />,
        ] : []),
        <span key="event">
          <span className="block font-medium">{row.eventType}</span>
          <span className="mt-1 block font-mono text-xs text-[var(--ad-text-muted)]">{row.id}</span>
        </span>,
        <span className="block text-xs" key="receiver">
          <span className="block font-semibold">
            {t(receiverAuthorityLabel(row.receiverAuthority.disposition))}
          </span>
          {row.receiverAuthority.target ? (
            <span className="mt-1 block break-all font-mono text-[11px] text-[var(--ad-text-muted)]">
              {row.receiverAuthority.target.kind}:{row.receiverAuthority.target.id}
              {row.receiverAuthority.targetStatus
                ? ` · ${row.receiverAuthority.targetStatus}`
                : ""}
            </span>
          ) : null}
          {row.receiverAuthority.receiptId ? (
            <code className="mt-1 block break-all text-[11px]">
              {row.receiverAuthority.receiptId}
              {row.receiverAuthority.receiptStatus ? ` · ${value(row.receiverAuthority.receiptStatus)}` : ""}
            </code>
          ) : null}
          {row.envelopeHash !== null && !actionable ? (
            <span className="sr-only" id={disabledReasonId}>
              {t("No safe action is available for this receiver authority state")}
            </span>
          ) : null}
        </span>,
        <span key="aggregate">
          <span className="block">{row.aggregateType}</span>
          <span className="mt-1 block font-mono text-xs text-[var(--ad-text-muted)]">{row.aggregateId}</span>
        </span>,
        <span key="attempts">
          <span className="block">{row.attempts}</span>
          <span className="mt-1 block text-xs text-[var(--ad-text-muted)]">{format.dateTime(row.nextRunAt)}</span>
        </span>,
        <span className="block text-xs" key="error">{row.lastErrorMessage ?? "—"}</span>,
        <span className="block break-all font-mono text-[11px]" key="envelope">
          {row.envelopeHash ?? (
            <span id={disabledReasonId}>
              {t("Replay unavailable · invalid durable envelope")}
              {` · ${row.storedEnvelopeHash}`}
            </span>
          )}
        </span>,
        <span className="text-xs" key="updated">{format.dateTime(row.updatedAt)}</span>,
      ],
    };
  });

  return (
    <section
      aria-labelledby="main-to-chat-failed-title"
      className="space-y-3 rounded-lg border border-[var(--ad-border)] bg-[var(--ad-surface)] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold" id="main-to-chat-failed-title">
            {t("Main → Chat failed delivery")}
          </h2>
          <p className="mt-1 text-xs leading-5 text-[var(--ad-text-muted)]">
            {t(
              "Inspect failed durable events and explicitly return selected envelopes to the worker queue.",
            )}
          </p>
        </div>
        <div className="text-right text-xs font-semibold text-[var(--ad-text-muted)]">
          {!canRead ? (
            <p>{t("Unavailable · ops.queue.read is not granted")}</p>
          ) : !canReplay ? (
            <p>
              {t("Replay unavailable · ops.deadletter.write is not granted")}
            </p>
          ) : null}
        </div>
      </div>
      {receipt ? (
        <details className="rounded-md border border-[var(--ad-border)] p-3 text-xs">
          <summary className="cursor-pointer font-semibold">
            {"requeuedCount" in receipt
              ? t("Last replay · {count} events", { count: receipt.results.length })
              : t("Last target-missing decision · {count} events", { count: receipt.results.length })}
          </summary>
          {receipt.replayed ? <p className="mt-2">{t("Replay kept the earlier outcome")}</p> : null}
          <ul className="mt-2 max-h-48 space-y-1 overflow-auto break-all">
            {receipt.results.map(row => (
              <li key={row.id}>
                <code>{row.id}</code> · {value(row.outcome)}
                {"receiverReceiptId" in row && row.receiverReceiptId ? <code> · {row.receiverReceiptId}</code> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {error && data ? (
        <AuthorityRequestError requestKind="read"
          cause={cause}
          message={error}
          snapshotAt={data.asOf}
          onRetry={() => void refresh()}
        />
      ) : null}
      {canRead && data && !error && (data.freshness !== "fresh" || unavailable > 0) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--ad-yellow-bg)] px-3 text-sm text-[var(--ad-yellow-text)]">
          <p role="status">
            {data.freshness !== "fresh"
              ? t("Failed deliveries are read-only until Chat confirms the receiver state.")
              : t("Read-only events awaiting receiver verification ({count})", { count: unavailable })}
          </p>
          <button
            className="min-h-11 font-semibold underline disabled:opacity-50"
            disabled={loading}
            onClick={() => void showPage(cursorTrail)}
            type="button"
          >
            {t("Check receiver again")}
          </button>
        </div>
      ) : null}
      {!canRead ? null : (
        <>
          {selectable && rows.length > 0 ? (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-[var(--ad-text-muted)]">
                <input
                  aria-label={t("Select all failed Main to Chat events")}
                  checked={allSelected}
                  onChange={() =>
                    setSelected(
                      allSelected
                        ? new Set()
                        : new Set(selectableRows.map((row) => row.id)),
                    )
                  }
                  type="checkbox"
                />
                {t("Select all")}
              </label>
              <span className="text-xs text-[var(--ad-text-muted)]">
                {t("{count} selected", { count: selectedRows.length })}
              </span>
              {replayRows.length > 0 && targetMissingRows.length > 0 ? (
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span>{t("Choose one action before continuing.")}</span>
                  <button type="button" className="min-h-9 font-semibold underline"
                    onClick={() => setSelected(new Set(replayRows.map(row => row.id)))}>
                    {t("Keep replayable events ({count})", { count: replayRows.length })}
                  </button>
                  <button type="button" className="min-h-9 font-semibold underline"
                    onClick={() => setSelected(new Set(targetMissingRows.map(row => row.id)))}>
                    {t("Keep missing targets ({count})", { count: targetMissingRows.length })}
                  </button>
                </div>
              ) : null}
              {canReplay ? (
                <button
                  className="ml-auto inline-flex min-h-9 items-center gap-2 rounded-md border border-[var(--ad-border)] px-3 text-sm font-semibold disabled:opacity-40"
                  disabled={
                    selectedRows.length === 0 ||
                    replayRows.length !== selectedRows.length
                  }
                  onClick={requestReplay}
                  type="button"
                >
                  <RefreshCcw className="h-4 w-4" />
                  {t("Replay selected")}
                </button>
              ) : null}
              {canDiscardMissing ? (
                <button
                  className={`${canReplay ? "" : "ml-auto "}inline-flex min-h-9 items-center gap-2 rounded-md border border-[var(--ad-border)] px-3 text-sm font-semibold disabled:opacity-40`}
                  disabled={
                    selectedRows.length === 0 ||
                    targetMissingRows.length !== selectedRows.length
                  }
                  onClick={requestTargetMissingDisposition}
                  type="button"
                >
                  <RotateCcw className="h-4 w-4" />
                  {t("Record target missing")}
                </button>
              ) : null}
            </div>
          ) : null}
          <DataTable
            caption="Failed Main to Chat durable deliveries"
            empty={
              <EmptyState
                hint={t(
                  "Every Main → Chat durable event is pending, delivered, or explicitly terminalized.",
                )}
                title={t("No failed Main → Chat deliveries")}
              />
            }
            error={data ? null : error}
            errorCause={cause}
            headers={headers}
            loading={loading}
            minimumWidthClassName="min-w-[1080px]"
            onRetry={() => void refresh()}
            rows={tableRows}
            skeletonRows={5}
          />
          {data || cursor ? (
            <Pagination
              hasNext={Boolean(data?.pageInfo.hasNextPage && data.pageInfo.endCursor)}
              hasPrevious={Boolean(cursor)}
              loading={loading}
              onNext={() => { if (data?.pageInfo.endCursor) void showPage([...cursorTrail, data.pageInfo.endCursor]); }}
              onPrevious={() => void showPage(cursorTrail.slice(0, -1))}
              page={cursorTrail.length + 1}
              pageSize={FAILED_DELIVERY_PAGE_SIZE}
              rowCount={rows.length}
            />
          ) : null}
        </>
      )}
      {confirmation ? (
        <ConfirmDialog
          onClose={() => setConfirmation(null)}
          spec={confirmation}
        />
      ) : null}
    </section>
  );
}

// SPEC: 每张卡显示自己的口径排除数——后端在 dataScope.excluded 里逐项算好了。
// INTENT: 这八张卡此前只显示数值。运营看到 "Active sessions 14"，无从知道同一时刻
//   还有 38 条会话因为数据类不属 customer 而被排除在外。后端算了并送了，前端不读，
//   于是口径成了隐形的 —— 这正是"客户指标被测试账号污染"在界面上无法被察觉的原因。
//   全后台此前只有 JobsView 渲染过 dataScope。
export function ChatOpsOverviewCards({ overview }: { overview: Row | null }) {
  const { t } = useAdminI18n();
  const format = useAdminFormat();
  const excluded = (overview?.dataScope as { excluded?: Record<string, unknown> } | undefined)
    ?.excluded;
  const excludedCount = (key: string) => {
    const value = excluded?.[key];
    return typeof value === "number" && value > 0 ? value : null;
  };
  const cards: readonly (readonly [string, unknown, string | null])[] = [
    ["Active sessions", overview?.activeSessions, "activeSessions"],
    ["Archived", overview?.archivedSessions, "archivedSessions"],
    ["Messages 24h", overview?.messages24h, "messages24h"],
    ["Moderation 24h", overview?.moderationEvents24h, "moderationEvents24h"],
    ["Messages used today", overview?.messagesUsedToday, "messagesUsedToday"],
    ["Users at daily limit", overview?.usersAtDailyLimit, null],
    ["Unlimited users", overview?.unlimitedEntitlements, null],
    ["Blocked moderation 24h", overview?.blockedModeration24h, null],
  ];
  return (
    <div className="grid gap-px overflow-hidden rounded-lg border bg-black/[0.05] md:grid-cols-4">
      {cards.map(([label, value, excludedKey]) => {
        const hidden = excludedKey ? excludedCount(excludedKey) : null;
        return (
          <div className="bg-[var(--ad-surface)] p-4" key={label}>
            <p className="text-xs text-[var(--ad-text-muted)]">{t(label)}</p>
            <p className="mt-2 text-2xl font-semibold">
              {typeof value === "number" ? format.count(value) : "—"}
            </p>
            {hidden === null ? null : (
              <p className="mt-1 text-xs text-[var(--ad-text-muted)]">
                {t("{count} excluded by data class", { count: format.count(hidden) })}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

// SPEC: [响应字段, 表头文案]。表头进 t()，字段名只用来取值。
// INTENT: 之前表头直接印响应的 camelCase 字段名（latencyP50Ms / unlimitedMessages），
//         中文环境下整张表的表头都是英文变量名——DataTable 会 t(header)，但 t("latencyMs") 没有译文。
type ColumnSpec = readonly (readonly [field: string, header: string])[];
const tableColumns: Record<Exclude<ChatOpsAuthority, "overview">, ColumnSpec> = {
  providers: [
    ["provider", "Provider"],
    ["adapter", "Adapter"],
    ["status", "Status"],
    ["ok", "Reachable"],
    ["model", "Model"],
    ["endpoint", "Endpoint"],
    ["latencyMs", "Latency (ms)"],
    ["httpStatus", "HTTP status"],
    ["modelListed", "Model listed"],
    ["error", "Error"],
  ],
  usage: [
    ["userId", "User"],
    ["modelTier", "Model tier"],
    ["unlimitedMessages", "Unlimited"],
    ["messagesUsed", "Messages used"],
    ["freeDailyLimit", "Free daily limit"],
    ["freeRemaining", "Free remaining"],
    ["quotaStatus", "Quota status"],
    ["activeSessions", "Active sessions"],
    ["messages24h", "Messages 24h"],
    ["periodStart", "Period start"],
  ],
  sessions: [
    ["id", "Session"],
    ["userId", "User"],
    ["characterId", "Character"],
    ["title", "Title"],
    ["status", "Status"],
    ["memoryEnabled", "Memory"],
    ["messageCount", "Messages"],
    ["lastMessageRole", "Last role"],
    ["lastMessageStatus", "Last message status"],
    ["lastSafetyStatus", "Last safety status"],
    ["releasePin", "Release pin"],
    ["lastMessageAt", "Last message"],
  ],
  events: [
    ["id", "Event"],
    ["targetType", "Target type"],
    ["targetId", "Target"],
    ["layer", "Layer"],
    ["status", "Status"],
    ["policyCode", "Policy code"],
    ["confidence", "Confidence"],
    ["createdAt", "Created"],
  ],
};

// 这些列装的是枚举，走 value()/zhValues 通道；其余列是自由文本或数字，原样呈现。
const ENUM_COLUMNS: ReadonlySet<string> = new Set([
  "status",
  "quotaStatus",
  "layer",
  "lastMessageRole",
  "lastMessageStatus",
  "lastSafetyStatus",
  "targetType",
]);

type SessionReleasePin = ChatOpsSession["releasePin"];

function sessionReleasePin(row: Row): SessionReleasePin | null {
  const pin = row.releasePin;
  if (!pin || typeof pin !== "object") return null;
  return pin as SessionReleasePin;
}

const MIGRATE_SESSION = "POST /api/v2/admin/chat/sessions/:sessionId/commands/migrate-release";
type MigrationRequest = AdminV2OperationOptions<typeof MIGRATE_SESSION>;
type MigrationResult = {
  sessionId: string;
  commandId?: string;
  status: AdminCommandStatus["status"] | "needs_reconciliation" | "unknown";
  retry?: MigrationRequest;
  error?: unknown;
};

async function submitMigration(options: MigrationRequest, request: LatestRequestToken): Promise<MigrationResult | undefined> {
  const { sessionId } = options.path;
  try {
    const accepted = await adminV2Operation(MIGRATE_SESSION, options);
    if (!request.isCurrent()) return;
    return readMigrationResult(sessionId, accepted.commandId);
  } catch (error) {
    if (error instanceof AdminV2RequestError && error.outcome === "answered") {
      return { sessionId, status: "failed", error };
    }
    // 没拿到 commandId 时保留原始意图，重填原因会让幂等账本换键。
    return { sessionId, status: "unknown", error, retry: options };
  }
}

async function readMigrationResult(sessionId: string, commandId: string): Promise<MigrationResult> {
  try {
    const command = await adminV2Operation("GET /api/v2/admin/commands/:commandId", { path: { commandId } });
    if (command.commandId !== commandId || command.commandType !== "chat.session_release.migrate" ||
        command.target.type !== "chat_session" || command.target.id !== sessionId) {
      throw new Error("Command evidence does not match this session migration");
    }
    return { sessionId, commandId, status: command.needsReconciliation ? "needs_reconciliation" : command.status, error: command.error };
  } catch (error) {
    return { sessionId, commandId, status: "unknown", error };
  }
}

// INVARIANT: 默认目标来自 Main 当前 Serving；提交携带真实来源 pin 与目标版本。
// 202 accepted 只是命令回执，只有命令权威 succeeded 才能计为已迁移。
function SessionPinMigration({ canMigrate, onDone, state }: {
  canMigrate: boolean;
  onDone: () => void;
  state: AuthorityState;
}) {
  const { t, value } = useAdminI18n();
  const { toast } = useToast();
  const [confirmation, setConfirmation] = useState<(ConfirmSpec & { source: ChatResponse | null }) | null>(null);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<MigrationResult[]>([]);
  const visit = useRef(createLatestRequestGate());
  useEffect(() => {
    const gate = visit.current;
    return () => gate.invalidate();
  }, []);
  const migratable: Array<{
    sessionId: string;
    characterId: string;
    pin: SessionReleasePin;
    target: NonNullable<SessionReleasePin["recommendedTarget"]>;
  }> = [];
  let candidates = 0;
  for (const row of state.data?.items ?? []) {
    const pin = sessionReleasePin(row);
    if (!pin || row.status === "deleted") continue;
    const target = pin.recommendedTarget;
    if (target && pin.releaseId === target.characterReleaseId && pin.contentVersionId === target.characterContentVersionId) continue;
    candidates += 1;
    if (target && typeof row.id === "string" && row.id && typeof row.characterId === "string" && row.characterId) {
      migratable.push({ sessionId: row.id, characterId: row.characterId, pin, target });
    }
  }
  if (!candidates && results.length === 0) return null;
  const blockedCount = candidates - migratable.length;
  // 批次在第一条未成功的命令处停止。有命令号只读核对，丢失回执才可原样重试。
  const last = results.at(-1);
  const pendingId = last && !["succeeded", "failed", "cancelled"].includes(last.status) ? last.commandId : undefined;
  const retry = last?.retry;
  const canRetryOriginal = retry && migratable.some(({ sessionId, characterId, pin, target }) =>
    sessionId === retry.path.sessionId && characterId === retry.body.characterId &&
    pin.releaseId === retry.body.fromCharacterReleaseId && pin.contentVersionId === retry.body.fromCharacterContentVersionId &&
    target.characterReleaseId === retry.body.toCharacterReleaseId && target.characterContentVersionId === retry.body.toCharacterContentVersionId &&
    target.entityVersion === retry.ifMatch);
  const fresh = canMigrate && !state.loading && state.error === null && state.data?.configured;
  const ready = fresh && !pendingId && !canRetryOriginal && migratable.length > 0;

  async function resolveLastMigration() {
    if (running || !last) return;
    const request = visit.current.begin();
    const operation = pendingId
      ? readMigrationResult(last.sessionId, pendingId)
      : retry && fresh && canRetryOriginal && submitMigration(retry, request);
    if (!operation) return;
    setRunning(true);
    const checked = await operation;
    if (!checked || !request.isCurrent()) return;
    setResults([...results.slice(0, -1), checked]);
    setRunning(false);
    onDone();
  }

  function requestMigration() {
    if (!ready || running) return;
    const targets = migratable;
    setConfirmation({
      source: state.data,
      title: t("Migrate session pins ({count})", { count: targets.length }),
      summary: (
        <ul className="max-h-48 space-y-2 overflow-y-auto break-all">
          {targets.map(({ sessionId, characterId, pin, target }) => (
            <li key={sessionId}>
              <strong>{sessionId}</strong> · {characterId}
              <div>{pin.releaseId ?? t("unpinned")} → {target.characterReleaseId}</div>
            </li>
          ))}
        </ul>
      ),
      consequence: {
        effect: t(
          "Each session is re-pinned to the Release its Character is serving today. Sessions are migrated one command at a time, so a failure part-way leaves the rest untouched. Re-running skips what already moved.",
        ),
        reversible: false,
      },
      requireReason: true,
      reasonLabel: t("Migration reason (≥3)"),
      submitLabel: t("Migrate pins"),
      onSubmit: async (reason) => {
        const request = visit.current.begin();
        setRunning(true);
        const outcomes: typeof results = [];
        for (const { sessionId, characterId, pin, target } of targets) {
          if (!request.isCurrent()) return;
          const outcome = await submitMigration({
            path: { sessionId },
            ifMatch: target.entityVersion,
            body: {
              entityVersion: target.entityVersion,
              characterId,
              fromCharacterContentVersionId: pin.contentVersionId,
              fromCharacterReleaseId: pin.releaseId,
              toCharacterContentVersionId: target.characterContentVersionId,
              toCharacterReleaseId: target.characterReleaseId,
              compatibilityCheck: {
                status: "passed",
                // 依据仅为当前 Serving 的 Release，不是独立兼容性 QA。
                policyVersion: "operator-session-pin-migration-v1",
                evidence: { source: "character_serving.currentReleaseId" },
              },
              reason: { code: "session_pin_migration", summary: reason.trim() },
              confirmation: `${sessionId}:${target.characterReleaseId}:migrate`,
            },
          }, request);
          if (!outcome || !request.isCurrent()) return;
          outcomes.push(outcome);
          setResults([...outcomes]);
          if (outcome.status !== "succeeded") break;
        }
        const migrated = outcomes.filter(outcome => outcome.status === "succeeded").length;
        const failed = outcomes.some(outcome => outcome.status === "failed" || outcome.status === "cancelled");
        toast({
          tone: migrated === targets.length ? "success" : failed ? "error" : "info",
          title: migrated === targets.length
            ? t("Migrated {count} session pins.", { count: migrated })
            : t("Verified {count} migrations. Review the command results before continuing.", {
                count: migrated,
              }),
        });
        if (request.isCurrent()) {
          setRunning(false);
          onDone();
        }
      },
    });
  }

  return (
    <div
      className="rounded-md border border-[var(--ad-border)] bg-[var(--ad-yellow-bg)] p-3"
      data-testid="chat-session-pin-migration"
    >
      <p className="text-sm font-semibold text-[var(--ad-yellow-text)]">
        {t("{count} sessions on this page can be reviewed for Release migration", {
          count: candidates,
        })}
      </p>
      <p className="mt-1 text-xs text-[var(--ad-text-muted)]">
        {t("Migration changes future turns to the Character’s current published Release. Existing messages are preserved.")}
      </p>
      {blockedCount > 0 ? (
        <p className="mt-1 text-xs text-[var(--ad-text-muted)]">
          {t("{count} have no eligible current Release. Publish a Character Release using the current Soul schema first.", {
            count: blockedCount,
          })}
        </p>
      ) : null}
      <button
        className="mt-3 min-h-11 rounded-md border border-[var(--ad-border)] bg-[var(--ad-surface)] px-3 text-sm font-semibold disabled:opacity-50"
        disabled={!ready || running}
        onClick={requestMigration}
        type="button"
      >
        {t("Migrate {count} pins", { count: migratable.length })}
      </button>
      {!canMigrate ? (
        <p className="mt-2 text-xs text-[var(--ad-text-muted)]">
          {t("Read only · character.release.publish is not granted")}
        </p>
      ) : null}
      {results.map((result) => <div className="mt-2 text-sm" key={result.sessionId}>
        <span>{result.sessionId}: {value(result.status)}</span>
        {result.commandId ? <a className="ml-2 underline" href={`/admin/system/audit?commandId=${encodeURIComponent(result.commandId)}`}>{result.commandId}</a> : null}
        {result.error ? <RequestErrorDetails technical={operatorErrorCopy(result.error instanceof Error ? result.error : JSON.stringify(result.error)).technical} /> : null}
      </div>)}
      {pendingId || canRetryOriginal ? (
        <button className="mt-2 min-h-11 text-sm font-semibold underline disabled:opacity-50"
          type="button" disabled={running || (!pendingId && !fresh)} onClick={() => void resolveLastMigration()}>
          {pendingId ? t("Check migration status") : t("Retry original migration")}
        </button>
      ) : null}
      {confirmation?.source === state.data && ready ? (
        <ConfirmDialog onClose={() => setConfirmation(null)} spec={confirmation} />
      ) : null}
    </div>
  );
}

function AuthorityTable({
  authority,
  empty,
  excluded = 0,
  rows,
  state,
}: {
  authority: Exclude<ChatOpsAuthority, "overview">;
  empty: string;
  excluded?: number;
  rows: Row[];
  state: AuthorityState;
}) {
  const { t, value: enumLabel } = useAdminI18n();
  const format = useAdminFormat();
  if (!state.data && state.loading)
    return <Loading authority={AUTHORITY_LABELS[authority]} state={state} />;
  if (!state.data || (!state.data.configured && !rows.length)) return null;
  if (!rows.length)
    return (
      <EmptyState
        hint={excluded > 0
          ? t("{count} internal or test records are outside the customer scope and not listed.", { count: excluded })
          : t("The Chat Service authority returned no records.")}
        title={t(empty)}
      />
    );
  const columns = tableColumns[authority];
  return (
    <DataTable
      caption={
        authority === "providers"
          ? "Chat provider health"
          : authority === "usage"
            ? "Chat usage and quota"
            : authority === "sessions"
              ? "Recent chat sessions (no plaintext)"
              : "Chat moderation events"
      }
      headers={columns.map(([, header]) => header)}
      rows={tableRows(rows, columns, authority, enumLabel, format)}
    />
  );
}

// pin 是嵌套对象，通用 display() 只会渲染成 [object Object]。
// 旧 schema 的版本号要显示出来 —— 运营据此知道差多远，也能和门禁的数字对上。
function releasePinCell(raw: unknown, enumLabel: (key: string) => string) {
  if (!raw || typeof raw !== "object") return display(raw);
  const pin = raw as { state?: unknown; schemaVersion?: unknown };
  const state = typeof pin.state === "string" ? pin.state : "";
  if (!state) return display(undefined);
  if (state === "current") return enumLabel(state);
  const version = typeof pin.schemaVersion === "number" ? ` · v${pin.schemaVersion}` : "";
  return `${enumLabel(state)}${version}`;
}

// 这些列装的是 ISO 时间戳，运营要读的是本地化时间，不是机器串。
const DATE_COLUMNS: ReadonlySet<string> = new Set(["periodStart", "lastMessageAt", "createdAt"]);

function tableRows(
  rows: Row[],
  columns: ColumnSpec,
  prefix: string,
  enumLabel: (key: string) => string,
  format: ReturnType<typeof useAdminFormat>,
): DataTableRow[] {
  return rows.map((row, index) => ({
    id: text(row.id) || `${prefix}-${index}`,
    cells: columns.map(([field]) => {
      const raw = row[field];
      if (field === "releasePin") return releasePinCell(raw, enumLabel);
      if (DATE_COLUMNS.has(field) && typeof raw === "string" && raw) return format.dateTime(raw);
      return ENUM_COLUMNS.has(field) && typeof raw === "string" && raw
        ? enumLabel(raw)
        : format.display(raw);
    }),
  }));
}

function Pager({
  authority,
  loading,
  navigate,
  pageInfo,
  query,
  rowCount,
  trail,
}: {
  authority: PagedAuthority;
  loading: boolean;
  navigate: (query: ChatOpsQuery, trail: string[]) => void;
  pageInfo: PageInfo;
  query: ChatOpsQuery;
  rowCount: number;
  trail: string[];
}) {
  const { t } = useAdminI18n();
  const cursorKey = cursorKeys[authority];
  const cursor = query[cursorKey];
  if (rowCount === 0 && !cursor) return null;
  return (
    <Pagination
      hasNext={Boolean(pageInfo.hasNextPage && pageInfo.endCursor)}
      hasPrevious={Boolean(cursor)}
      loading={loading}
      onNext={() => { if (pageInfo.endCursor) navigate({ ...query, [cursorKey]: pageInfo.endCursor }, [...trail, cursor]); }}
      onPrevious={() => navigate({ ...query, [cursorKey]: trail.at(-1) ?? "" }, trail.slice(0, -1))}
      previousLabel={cursor && trail.length === 0 ? t("Back to first page") : undefined}
      page={!cursor ? 1 : trail[0] === "" ? trail.length + 1 : null}
      pageSize={Number(query.limit)}
      rowCount={rowCount}
    />
  );
}

// authority 是内部代号；界面上要显示它的人话名字，也才能进 t() 词表。
const AUTHORITY_LABELS: Record<ChatOpsAuthority, string> = {
  overview: "Overview",
  providers: "Provider health",
  sessions: "Sessions",
  usage: "Usage",
  events: "Events",
};

// INTENT: 横幅不再重复 authority 的名字 —— 顶栏那行 Freshness 已经逐个报了
// 「Usage: unavailable」，而它就贴在对应的那张表上方。文案与技术详情全部走
// ui/request-error-copy.ts，认不出的错误如实说「原因未能识别」。
function AuthorityError({ state }: { state: AuthorityState }) {
  if (state.error === null) return null;
  return (
    <AuthorityRequestError requestKind="read"
      cause={state.cause}
      message={state.error}
      onRetry={() => void state.refresh()}
      snapshotAt={state.data ? state.refreshedAt : null}
    />
  );
}

function DiagnosticsNotice({ data }: { data: ChatResponse | null }) {
  const { t } = useAdminI18n();
  if (!data || data.configured) return null;
  const diagnostics = data.diagnostics;
  return (
    <p
      className="rounded-md bg-[var(--ad-yellow-bg)] p-3 text-sm text-[var(--ad-yellow-text)]"
      role="status"
    >
      {diagnostics?.reason === "upstream_error"
        ? t("Chat Service returned an upstream error ({status}).", { status: diagnostics.status ?? t("unknown") })
        : t(diagnosticKey(diagnostics))}
    </p>
  );
}

function diagnosticKey(diagnostics: ChatOpsDiagnostics | undefined) {
  if (!diagnostics) return "Chat Service is not connected.";
  if (diagnostics.reason === "missing_url")
    return "Chat Service is not connected: CHAT_SERVICE_URL is missing.";
  if (diagnostics.reason === "unauthorized")
    return "Chat Service rejected the internal admin token.";
  if (diagnostics.reason === "bad_json")
    return "Chat Service returned invalid JSON.";
  if (diagnostics.reason === "contract_mismatch")
    return "Chat Service returned incompatible diagnostics.";
  return "Chat Service is configured but unreachable.";
}

function Freshness({
  authority,
  state,
}: {
  authority: string;
  state: AuthorityState;
}) {
  const { t } = useAdminI18n();
  const format = useAdminFormat();
  const label = t(authority);
  const checkedAt = state.data?.checkedAt;
  const time = checkedAt
    ? <time dateTime={checkedAt}>{format.dateTime(checkedAt)}</time>
    : state.refreshedAt ? format.time(state.refreshedAt) : t("unknown");
  if (state.loading && state.data)
    return (
      <span>
        {label}
        {t(": refreshing · as of")} {time}
      </span>
    );
  if (state.error && state.data)
    return (
      <span>
        {label}
        {t(": stale · last good")} {time}
      </span>
    );
  if (state.error)
    return (
      <span>
        {label}
        {t(": unavailable")}
      </span>
    );
  if (state.data)
    return (
      <span>
        {label}
        {t(": as of")} {time}
      </span>
    );
  return (
    <span>
      {label}
      {t(": loading…")}
    </span>
  );
}

function Loading({
  authority,
  state,
}: {
  authority: string;
  state: AuthorityState;
}) {
  const { t } = useAdminI18n();
  return !state.data && state.loading ? (
    <div className="rounded-lg border p-4" role="status">
      <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
      {t("Loading {authority} authority", { authority: t(authority) })}
    </div>
  ) : null;
}

function Field({
  label,
  onChange,
  value,
}: {
  label: string;
  onChange: (value: string) => void;
  value: string;
}) {
  const { t } = useAdminI18n();
  return (
    <label className="grid gap-1 text-xs font-semibold text-[var(--ad-text-muted)]">
      {t(label)}
      <input
        className="min-h-11 rounded-md border px-3 text-sm"
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
    </label>
  );
}

function Select({
  label,
  numeric = false,
  onChange,
  options,
  value,
}: {
  label: string;
  /** 行数这类纯数字选项不进枚举词表。 */
  numeric?: boolean;
  onChange: (value: string) => void;
  options: string[];
  value: string;
}) {
  const { t, value: enumLabel } = useAdminI18n();
  return (
    <label className="grid gap-1 text-xs font-semibold text-[var(--ad-text-muted)]">
      {t(label)}
      <select
        className="min-h-11 rounded-md border px-3 text-sm"
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {numeric ? option : enumLabel(option)}
          </option>
        ))}
      </select>
    </label>
  );
}

function sessionFiltered(query: ChatOpsQuery) {
  return Boolean(
    query.userId || query.characterId || query.sessionStatus !== "all",
  );
}

function eventFiltered(query: ChatOpsQuery) {
  return Boolean(
    query.eventStatus !== "all" ||
    query.eventLayer !== "all" ||
    query.policyCode ||
    query.targetId,
  );
}

function currentQuery() {
  return typeof window === "undefined"
    ? defaultChatOpsQuery
    : chatOpsQueryFromSearch(window.location.search);
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function display(value: unknown) {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return String(value);
  return value === null || value === undefined ? "—" : JSON.stringify(value);
}
