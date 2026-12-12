import { afterAll, describe, expect, it } from "vitest";
import {
  api,
  createCharacter,
  createUser,
  expectOk,
  grantCoins,
  purgeTestData,
} from "@/server/test/helpers";

// The four-step fast preview is cheaper than the default. Automatic selection
// orders by cost, so it must stay explicit-only and never become the default.
const P = "zt-fast-preview-";

afterAll(() => purgeTestData(P));

describe("Omni fast preview image profile", () => {
  it("is listed after the default and priced at half only when explicitly chosen", async () => {
    const userId = `${P}user`;
    const characterId = `${P}char`;
    await createUser({ id: userId });
    await createCharacter({ id: characterId, creatorId: userId, visibility: "public", status: "approved" });
    await grantCoins(userId, 1000, "seed");

    const config = await api("GET", "generation/config", { userId, ageGate: true });
    expectOk(config);
    const modelIds = config.data.image.models.map((model: { id: string }) => model.id);
    expect(modelIds[0]).toBe("profile_image_default_v1");
    expect(modelIds).toContain("profile_image_fast_v1");
    expect(config.data.image.models.find((model: { id: string }) => model.id === "profile_image_fast_v1"))
      .toMatchObject({ costMultiplier: 0.5, label: "Fast preview · Qwen 2.1 Omni" });
    // Image Edit and identity routes must not offer the text-only preview.
    expect(config.data.image.editModels.map((model: { id: string }) => model.id)).not.toContain("profile_image_fast_v1");

    const body = { mode: "image", characterId, prompt: "A ceramic cup in daylight", outputCount: 2 };
    const automatic = await api("POST", "generation/quote", { userId, ageGate: true, body });
    expectOk(automatic);
    expect(automatic.data.quote.profileId).toBe("profile_image_default_v1");

    const fast = await api("POST", "generation/quote", {
      userId, ageGate: true, body: { ...body, model: "profile_image_fast_v1" },
    });
    expectOk(fast);
    expect(fast.data.quote.profileId).toBe("profile_image_fast_v1");
    const cost = (quote: { costs: { outputCount: number; costDreamcoins: number }[] }) =>
      quote.costs.find((entry) => entry.outputCount === 2)!.costDreamcoins;
    expect(cost(fast.data.quote)).toBe(Math.ceil(cost(automatic.data.quote) / 2));
  });
});
