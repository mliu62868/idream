import { describe, expect, it } from "vitest";
import { REQUEST_CHARACTER_MEDIA_TOOL, requestCharacterMediaArgsSchema, type RequestCharacterMediaArgs } from "@idream/shared/chat/media-library";
import { stubMainTool, type TurnFixture } from "../../eval/companion/fixture.js";
import { companionToolResultSchema } from "./contracts.js";

function request(args: Partial<RequestCharacterMediaArgs>, media: TurnFixture["media"]) {
  const result = stubMainTool({
    attemptId: "attempt", callId: "call", name: REQUEST_CHARACTER_MEDIA_TOOL, effectScope: "turn_action",
    intent: { requestedNudity: "unspecified" },
    arguments: requestCharacterMediaArgsSchema.parse({ kind: "image", subject: "companion", direction: "By the sea", ...args }),
  }, { user: "By the sea", persona: "mara", media });
  return companionToolResultSchema.parse(result);
}

describe("companion evaluation media receipts", () => {
  it("checks availability without issuing a card and only for eligible stock", () => {
    const query = { mode: "availability", kind: "video" } as const;
    const stock = { libraryKinds: ["video"] } satisfies TurnFixture["media"];
    expect(request(query, stock)).toMatchObject({ outcome: "succeeded", output: { status: "available", costDreamcoins: 0 } });
    for (const result of [request(query, { libraryKinds: ["image"] }), request({ ...query, subject: "scene" }, stock)]) {
      expect(result).toMatchObject({ outcome: "succeeded", output: { status: "no_match", costDreamcoins: 0 } });
      expect(result).not.toHaveProperty("output.attachmentId");
    }
  });

  it("quotes existing images or accepts a paid reservation without creating a generation job", () => {
    const stock = { libraryKinds: ["image"] } satisfies TurnFixture["media"];
    const args = { mode: "existing_only" } as const;
    expect(request(args, stock)).toMatchObject({ outcome: "succeeded", output: {
      status: "awaiting_confirmation", confirmationKind: "paid_media_quote", attachmentId: expect.any(String), costDreamcoins: 5,
    } });
    expect(request(args, { ...stock, imageActionMode: "paid" })).toMatchObject({ outcome: "succeeded", output: {
      status: "accepted", generationJobId: null, attachmentId: expect.any(String), costDreamcoins: 5,
    } });
  });

  it("never substitutes generation for missing stock when the user requires an existing image", () => {
    const media = { imageActionMode: "paid", imageTool: true } as const;
    expect(request({ mode: "existing_only" }, media)).toMatchObject({
      outcome: "succeeded", output: { status: "no_match", costDreamcoins: 0 },
    });
    expect(request({ mode: "auto" }, media)).toMatchObject({ output: { status: "accepted", generationJobId: expect.any(String) } });
  });

  it("always quotes an existing video even with paid image authorization and never generates a missing video", () => {
    const media = { libraryKinds: ["video"], imageActionMode: "paid" } satisfies TurnFixture["media"];
    expect(request({ mode: "existing_only", kind: "video" }, media)).toMatchObject({ outcome: "succeeded", output: {
      status: "awaiting_confirmation", attachmentId: expect.any(String), costDreamcoins: 30,
    } });
    expect(request({ mode: "auto", kind: "video" }, { imageTool: true })).toMatchObject({
      outcome: "succeeded", output: { status: "no_match", costDreamcoins: 0 },
    });
  });
});
