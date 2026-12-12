import { describe, expect, it, vi } from "vitest";
import { createSseResponse, streamEventMatchesAttempt, streamEventRefreshesExpiry } from "./stream.js";

const read = vi.hoisted(() => vi.fn());
vi.mock("ioredis", () => ({
  default: class {
    xread = read;
    async quit() {}
  },
}));

describe("stream attempt isolation", () => {
  it("skips old terminals but stops at the first matching terminal within a Redis batch", async () => {
    const row = (id: number, event: object) => [`${id}-0`, ["data", JSON.stringify(event)]];
    read.mockResolvedValueOnce([["reply", [
      row(1, { type: "error", code: "cancelled", attempt: 1 }),
      row(2, { type: "delta", attempt: 2, seq: 1, delta: "current" }),
      row(3, { type: "done", attempt: 2, usage: { promptTokens: 3, completionTokens: 1 } }),
      row(4, { type: "delta", attempt: 2, seq: 2, delta: "obsolete" }),
    ]]]);
    const body = await createSseResponse("reply", null, 2).text();
    expect(body.match(/^event: .+$/gm)).toEqual(["event: delta", "event: done"]);
    expect(body).toContain("current");
    expect(body).not.toContain("obsolete");
  });

  it("skips terminal events left by an older regenerated attempt", () => {
    expect(streamEventMatchesAttempt({
      type: "done",
      attempt: 1,
      usage: { promptTokens: 1, completionTokens: 1 },
    }, 2)).toBe(false);
    expect(streamEventMatchesAttempt({
      type: "delta",
      attempt: 2,
      seq: 1,
      delta: "new reply",
    }, 2)).toBe(true);
  });

  it("keeps the unfiltered behavior for ordinary first-attempt streams", () => {
    expect(streamEventMatchesAttempt({ type: "start", attempt: 1 }, undefined)).toBe(true);
  });

  it("refreshes retention only at stream boundaries", () => {
    expect(streamEventRefreshesExpiry({ type: "start", attempt: 1 })).toBe(true);
    expect(streamEventRefreshesExpiry({
      type: "delta",
      attempt: 1,
      seq: 1,
      delta: "hello",
    })).toBe(false);
    expect(streamEventRefreshesExpiry({
      type: "done",
      attempt: 1,
      usage: { promptTokens: 1, completionTokens: 1 },
    })).toBe(true);
  });
});
