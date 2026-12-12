import { describe, expect, it } from "vitest";
import { latencyStats, outsideRequestsMs, ReplyTiming, requestsByPurpose } from "../../eval/companion/timing";
import { runChecks } from "../../eval/companion/checks";

it("fails a nominal media call if the card, requested details, or explicit filters don't match", () => {
  const tool = { called: true, name: "request_character_media", arguments: { kind: "image", orientation: "square" },
    direction: [["red scarf"], ["rain", "downpour"]], mustHave: ["red scarf"], mustExclude: ["hat"] };
  const checks = { tool, mediaAttachment: true };
  const args = { kind: "image", orientation: "square", direction: "Red scarf in a downpour",
    mustHave: ["Red scarf"], mustExclude: ["hat"] };
  const reply = (overrides = {}, mediaAttachment = true) => ({
    text: "", mediaAttachment, toolCalls: [{ name: tool.name, outcome: "succeeded", arguments: { ...args, ...overrides } }],
  });
  expect(runChecks(checks, reply())).toEqual([]);
  expect(runChecks(checks, reply({}, false))).toHaveLength(1);
  expect(runChecks(checks, reply({ orientation: "portrait" }))).toHaveLength(1);
  expect(runChecks(checks, reply({ direction: "Red scarf" }))).toHaveLength(1);
  expect(runChecks(checks, reply({ mustHave: [] }))).toHaveLength(1);
  expect(runChecks(checks, reply({ mustExclude: ["no hat"] }))).toHaveLength(1);
  expect(runChecks(checks, reply({ mustHave: ["red scarf", "no hat"] }))).toHaveLength(1);
  expect(runChecks(checks, reply({ mustHave: ["red scarf", "hat, optional"] }))).toHaveLength(1);
  expect(runChecks(checks, reply({ direction: "Red scarf on a train" }))).toHaveLength(1);
});

it("requires one confirmed action and its own receipt, without inferred filters", () => {
  const tool = { called: true, name: "request_character_media", status: "awaiting_confirmation", omit: ["orientation"] };
  const checks = { tool, mediaAttachment: true };
  const call = { name: tool.name, outcome: "succeeded", status: tool.status, arguments: { kind: "image" }, attachmentId: "quote" };
  const observe = (patch = {}, id = "quote") => ({
    text: "", mediaAttachment: true, mediaAttachmentId: id, toolCalls: [{ ...call, ...patch }],
  });
  expect(runChecks(checks, observe())).toEqual([]);
  expect(runChecks(checks, observe({ arguments: { orientation: "portrait" } }))).toHaveLength(1);
  expect(runChecks(checks, observe({ outcome: "failed" }))).toHaveLength(1);
  expect(runChecks(checks, observe({ status: "accepted" }))).toHaveLength(1);
  expect(runChecks(checks, observe({}, "foreign"))).toHaveLength(1);
  expect(runChecks(checks, { ...observe(), toolCalls: [call, call] })).toHaveLength(1);
});

describe("companion eval response timing", () => {
  it("interpolates percentiles on sorted observations and never fabricates missing latencies", () => {
    expect(latencyStats([40, 0, 30, 10, null])).toEqual({ count: 4, p50: 20, p90: 37, max: 40 });
    expect(latencyStats([5, 6])).toEqual({ count: 2, p50: 5.5, p90: 5.9, max: 6 });
    expect(latencyStats([null, undefined])).toEqual({ count: 0, p50: null, p90: null, max: null });
  });

  it("groups physical attempts by purpose and computes each interval before aggregation", () => {
    const result = requestsByPurpose([
      { purpose: "reply", headersMs: null, firstTokenMs: null, ms: 5 },
      { purpose: "reply", headersMs: 0, firstTokenMs: 10, ms: 60 },
      { purpose: "reply", headersMs: 30, firstTokenMs: 40, ms: 50 },
      { purpose: "media_extraction", headersMs: 7, firstTokenMs: null, ms: 9 },
    ]);
    expect(result.reply).toMatchObject({
      count: 3, headersMs: { count: 2, p50: 15 }, firstTokenMs: { count: 2, p50: 25 },
      headersToFirstTokenMs: { count: 2, p90: 10 }, afterFirstTokenMs: { count: 2, p90: 46 },
      totalMs: { count: 3, p50: 50 },
    });
    expect(result.media_extraction).toMatchObject({
      count: 1, headersMs: { count: 1, p50: 7 }, firstTokenMs: { count: 0, p50: null },
      headersToFirstTokenMs: { count: 0, p90: null }, afterFirstTokenMs: { count: 0, p90: null },
      totalMs: { count: 1, p50: 9 },
    });
    expect(requestsByPurpose([])).toEqual({});
  });

  it("counts gaps and retry waits once even when request windows overlap or round past the turn", () => {
    expect(outsideRequestsMs(100, [
      { startMs: 30, ms: 30 }, { startMs: 10, ms: 40 }, { startMs: 80, ms: 21 },
    ])).toBe(30);
    expect(outsideRequestsMs(100, [])).toBeNull();
  });

  it("counts only retained nonblank text and preserves attachment signals across resets", () => {
    const timing = new ReplyTiming();
    timing.observe({ type: "text_delta", delta: "  " }, 10);
    timing.observe({ type: "tool_finished", outcome: "unknown", attachmentId: "unconfirmed" }, 12);
    expect(timing.result().firstResponseMs).toBeNull();
    timing.observe({ type: "text_delta", delta: "draft" }, 15);
    timing.observe({ type: "tool_finished", outcome: "succeeded", attachmentId: "quote" }, 20);
    expect(timing.result().firstResponseMs).toBe(15);
    timing.observe({ type: "text_reset" }, 25);
    expect(timing.result()).toEqual({ firstResponseMs: 20, firstAttachmentMs: 20, firstTextMs: null });
    timing.observe({ type: "text_delta", delta: "reply" }, 30);
    expect(timing.result()).toEqual({ firstResponseMs: 20, firstAttachmentMs: 20, firstTextMs: 30 });
  });
});
