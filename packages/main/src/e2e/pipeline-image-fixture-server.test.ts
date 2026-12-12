import { once } from "node:events";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { generationBackendHealth } from "@/server/modules/admin-v2/generation/diagnostics";
import { mediaExtractionMessages, parseMediaTextRequests } from "../../../chat/src/agent-runtime/media-response";
import { server } from "./pipeline-image-fixture-server";

let base: string;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });

async function completion(body: Record<string, unknown>) {
  return fetch(`${base}/v1/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

it("serves Main's ComfyUI bootstrap readiness probe through the owned fixture", async () => {
  vi.stubEnv("COMFYUI_IMAGE_API_URL", base);
  try {
    expect(await generationBackendHealth("comfyui", "image")).toMatchObject({ ok: true });
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([
  { text: "Send a portrait.", status: "accepted", reply: "Your image request is on its way. We can keep chatting while it finishes." },
  { text: "please make an image from this chat 1720000000000", status: "completed", reply: "Your image is ready." },
])("serves an auto native image call and replies from its $status receipt", async ({ text, status, reply }) => {
  const tools = [{ type: "function", function: { name: "request_character_media" } }];
  const messages = [{ role: "user", content: text }];
  const first = await completion({ model: "playwright-chat", stream: true, tools,
    tool_choice: "auto", messages,
  });
  expect(first.headers.get("content-type")).toBe("text/event-stream");
  const stream = await first.text();
  expect(stream).toContain("data: [DONE]");
  const event = JSON.parse(stream.split("\n")[0]!.slice(6));
  expect(event.choices[0]).toMatchObject({ finish_reason: "tool_calls", delta: {
    tool_calls: [{ index: 0, type: "function", function: { name: "request_character_media" } }],
  } });
  expect(JSON.parse(event.choices[0].delta.tool_calls[0].function.arguments)).toMatchObject({ kind: "image", mode: "force_new", orientation: "portrait" });
  const call = event.choices[0].delta.tool_calls[0];
  const followup = await completion({ stream: true, tools, tool_choice: "auto", messages: [
    ...messages, { role: "assistant", content: null, tool_calls: [call] },
    { role: "tool", tool_call_id: call.id, content: JSON.stringify({ outcome: "succeeded", output: { accepted: true, status, generationJobId: "fixture-image" } }) },
  ] });
  const finished = await followup.text();
  expect(finished).toContain('"finish_reason":"stop"');
  expect(finished).not.toContain('"tool_calls"');
  expect(JSON.parse(finished.split("\n")[0]!.slice(6)).choices[0].delta.content).toBe(reply);
});

it("does not invent image actions from an offered tool or an unoffered forced name", async () => {
  for (const body of [
    { tools: [{ function: { name: "request_character_media" } }], tool_choice: "auto" },
    { tools: [], tool_choice: { function: { name: "request_character_media" } } },
  ]) {
    const response = await completion({ ...body, messages: [{ role: "user", content: "What would you photograph?" }] });
    expect((await response.json()).choices[0]).toMatchObject({ finish_reason: "stop" });
  }
});

it.each([false, true].flatMap(recovered => [false, true].map(stream => ({ recovered, stream }))))(
  "handles the runtime's pure-media extraction (recovered=$recovered, stream=$stream)", async ({ recovered, stream }) => {
    const text = "please make an image from this chat 1720000000000";
    const identity = { attemptId: "fixture-attempt", callId: "fixture-call", name: "request_character_media" as const };
    const messages = mediaExtractionMessages(text, recovered ? { recoveredMediaAction: {
      name: "request_character_media", attachmentId: "fixture-attachment", status: "completed",
      generationJobId: "fixture-image", mediaAssetId: "fixture-asset", costDreamcoins: 8,
    } } : {
      call: { ...identity, effectScope: "turn_action", intent: { requestedNudity: "unspecified" },
        arguments: { kind: "image", subject: "companion", direction: "An adult companion beside a rainy cafe window.",
          mode: "force_new", requestedNudity: "unspecified", mustHave: [], mustExclude: [], orientation: "portrait" } },
      result: { ...identity, outcome: "succeeded", output: { accepted: true, status: "accepted", attachmentId: "fixture-attachment", generationJobId: "fixture-image" } },
    });
    const response = await completion({ stream, messages });
    expect(response.status).toBe(200);
    const event = stream ? JSON.parse((await response.text()).split("\n")[0]!.slice(6)) : await response.json();
    const message = stream ? event.choices[0].delta : event.choices[0].message;
    expect(parseMediaTextRequests(message.content, text)).toEqual({ content: "", excerptCount: 0 });
    expect(event.choices[0].finish_reason).toBe("stop");
    expect(message.tool_calls).toBeUndefined();
    expect(event.usage).toEqual({ prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 });
  },
);

it("does not silently discard independent text from an unscripted media request", async () => {
  const messages = mediaExtractionMessages("Send a portrait. Also tell me a story.", { recoveredMediaAction: {
    name: "request_character_media", attachmentId: "fixture-attachment", status: "completed",
    generationJobId: "fixture-image", mediaAssetId: "fixture-asset", costDreamcoins: 8,
  } });
  const response = await completion({ messages });
  expect(response.status).toBe(400);
  expect((await response.json()).error.message).toBe("Unsupported media extraction fixture input");
});

it("speaks the official igrep non-stream profile-maintenance protocol", async () => {
  for (const [system, content] of [
    ["Extract core user-profile observations from target user messages only.", "NONE"],
    ["Extract changes in the user's standing state from target user messages.", "NONE"],
    ["You are Dream, the only writer of the current user profile.", ""],
  ]) {
    const response = await completion({ stream: false, messages: [{ role: "system", content: system }] });
    expect((await response.json()).choices[0]).toMatchObject({ message: { role: "assistant", content }, finish_reason: "stop" });
  }
});

it.each([false, true])("returns explicit empty Scene facts without claiming semantic extraction (stream=%s)", async stream => {
  const response = await completion({ stream, response_format: { type: "json_schema", json_schema: { name: "scene_changes" } },
    messages: [{ role: "user", content: JSON.stringify({ text: "We are in a greenhouse. We need to water the basil." }) }],
  });
  expect(response.status).toBe(200);
  const event = stream ? JSON.parse((await response.text()).split("\n")[0]!.slice(6)) : await response.json();
  const message = stream ? event.choices[0].delta : event.choices[0].message;
  expect(JSON.parse(message.content)).toEqual({ location: [], time: [], participant_present: [], participant_absent: [], emotionalBeat: [], thread_unfinished: [], thread_completed: [] });
  expect(event.choices[0].finish_reason).toBe("stop");
  expect(message.tool_calls).toBeUndefined();
});

it.each([
  { known: ["water the basil"], candidates: [], expected: { known: ["pending"], candidates: [], bindings: [] } },
  { known: ["water the basil"], candidates: ["water basil"], expected: { known: ["pending"], candidates: ["uncertain"], bindings: [null] } },
  { known: ["water the basil"], candidates: ["water the basil"], expected: { known: ["uncertain"], candidates: ["uncertain"], bindings: [0] } },
  { known: Array.from({ length: 17 }, (_, index) => `task ${index}`), candidates: [], expected: { known: Array(17).fill("pending"), candidates: [], bindings: [] } },
  { known: Array.from({ length: 17 }, (_, index) => `task ${index}`), candidates: ["task 16"], expected: { known: [...Array(16).fill("pending"), "uncertain"], candidates: ["uncertain"], bindings: [16] } },
])("keeps fixture task decisions conservative for $candidates", async ({ known, candidates, expected }) => {
  const response = await completion({ response_format: { type: "json_schema", json_schema: { name: "scene_task_decisions" } },
    messages: [{ role: "user", content: JSON.stringify({ text: "I finished watering basil.", known, candidates }) }],
  });
  expect(response.status).toBe(200);
  const event = await response.json();
  expect(JSON.parse(event.choices[0].message.content)).toEqual(expected);
  expect(event.choices[0].finish_reason).toBe("stop");
});

it.each([
  { text: "source", known: "water the basil", candidates: [] },
  { text: "source", known: [], candidates: [7] },
  { text: "source", known: [], candidates: Array.from({ length: 17 }, (_, index) => `task ${index}`) },
])("rejects malformed Scene decision input instead of falling back to chat", async payload => {
  const response = await completion({ response_format: { type: "json_schema", json_schema: { name: "scene_task_decisions" } }, messages: [{ role: "user", content: JSON.stringify(payload) }] });
  expect(response.status).toBe(400);
  expect((await response.json()).error.message).toBe("Invalid Scene decision fixture input");
});
