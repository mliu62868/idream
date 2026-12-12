import type { CompanionEvent } from "../../src/agent-runtime/contracts.js";
import type { ModelRequestTiming } from "../../src/agent-runtime/openai-adapter.js";

export type RequestRow = Omit<ModelRequestTiming, "startedAt"> & { startMs: number };

export function latencyStats(values: readonly (number | null | undefined)[]) {
  const sorted = values.filter((value): value is number => value != null).sort((a, b) => a - b);
  const count = sorted.length;
  // R-7 interpolation at (n - 1) * p. Keep ranks in hundredths until the final division.
  const percentile = (percent: number) => {
    if (!count) return null;
    const rank = (count - 1) * percent;
    const lower = sorted[Math.floor(rank / 100)]!;
    const upper = sorted[Math.ceil(rank / 100)]!;
    return lower + (upper - lower) * (rank % 100) / 100;
  };
  return { count, p50: percentile(50), p90: percentile(90), max: sorted.at(-1) ?? null };
}

type RequestTimes = Pick<RequestRow, "purpose" | "headersMs" | "firstTokenMs" | "ms">;

export function requestsByPurpose(requests: readonly RequestTimes[]) {
  const groups = Map.groupBy(requests, request => request.purpose);
  return Object.fromEntries(Array.from(groups, ([purpose, group]) => [purpose, {
    count: group.length,
    headersMs: latencyStats(group.map(r => r.headersMs)),
    firstTokenMs: latencyStats(group.map(r => r.firstTokenMs)),
    headersToFirstTokenMs: latencyStats(group.map(r =>
      r.firstTokenMs == null || r.headersMs == null ? null : r.firstTokenMs - r.headersMs)),
    afterFirstTokenMs: latencyStats(group.map(r => r.firstTokenMs == null ? null : r.ms - r.firstTokenMs)),
    totalMs: latencyStats(group.map(r => r.ms)),
  }]));
}

/** Subtract the union of observed intervals. Rounding can overlap adjacent requests by 1 ms. */
export function outsideRequestsMs(totalMs: number, requests: readonly Pick<RequestRow, "startMs" | "ms">[]) {
  if (!requests.length) return null;
  let coveredUntil = 0;
  let outside = totalMs;
  for (const { startMs, ms } of requests.toSorted((a, b) => a.startMs - b.startMs)) {
    const end = Math.min(totalMs, startMs + ms);
    outside -= Math.max(0, end - Math.max(startMs, coveredUntil));
    coveredUntil = Math.max(coveredUntil, end);
  }
  return outside;
}

type Signal = { type: "text_delta"; delta: string } | { type: "text_reset" }
  | Pick<Extract<CompanionEvent, { type: "tool_finished" }>, "type" | "outcome" | "attachmentId">;

/** Match the runner's attachment notification. A reset withdraws only provisional text. */
export class ReplyTiming {
  private firstTextMs: number | null = null;
  private firstAttachmentMs: number | null = null;

  observe(event: Signal, elapsedMs: number): void {
    if (event.type === "text_delta" && event.delta.trim()) this.firstTextMs ??= elapsedMs;
    if (event.type === "text_reset") this.firstTextMs = null;
    if (event.type === "tool_finished" && event.outcome !== "unknown" && event.attachmentId) {
      this.firstAttachmentMs ??= elapsedMs;
    }
  }

  result() {
    const { firstTextMs, firstAttachmentMs } = this;
    const firstResponseMs = firstTextMs === null ? firstAttachmentMs
      : firstAttachmentMs === null ? firstTextMs : Math.min(firstTextMs, firstAttachmentMs);
    return { firstTextMs, firstAttachmentMs, firstResponseMs };
  }
}
