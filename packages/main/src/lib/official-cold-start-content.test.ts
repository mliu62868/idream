import { describe, expect, it } from "vitest";
import {
  officialCharacterSeeds,
  resolveOfficialColdStartPersonaWrite,
} from "./official-cold-start-content";

describe("official character persona seeds", () => {
  it("defines a complete, chat-ready persona for every official character", () => {
    expect(officialCharacterSeeds).toHaveLength(16);

    for (const character of officialCharacterSeeds) {
      expect(character.firstMessage.trim(), character.id).not.toBe("");
      // ADR-18 §8: voice examples sit under the heading the runtime annotates
      // as tone illustrations, and each Soul gives several, not one or two.
      const examples = character.detailsMarkdown.split("## Dialogue examples\n")[1] ?? "";
      expect(examples.match(/^- \S/gm)?.length ?? 0, character.id).toBeGreaterThanOrEqual(4);
      expect(["realistic", "anime"], character.id).toContain(character.style);
      expect(character.identityAnchor.trim(), character.id).not.toBe("");
      expect(character.stableTraits.length, character.id).toBeGreaterThan(0);
      expect(
        character.stableTraits.every((trait) => trait.trim().length > 0),
        character.id,
      ).toBe(true);
    }

    expect(
      officialCharacterSeeds
        .filter((character) => character.style === "anime")
        .map((character) => character.id),
    ).toEqual(["sophie", "diana-weird-girl", "lola-moonstruck"]);
  });

  it("keeps product behaviour out of official Souls", () => {
    // ADR-18 §8: rules that hold for every Character (act on direct requests,
    // send photos, do not stall) belong to the Product Agent Contract. Raya's
    // Soul once carried them, which flattened her and fixed only one Character.
    for (const character of officialCharacterSeeds) {
      expect(character.detailsMarkdown, character.id).not.toMatch(/\b(?:the user|users?|photos?|selfies?|AI|assistant|chatbot)\b/i);
    }
  });

  it("refreshes legacy official personas but preserves modern operator releases", () => {
    const input = {
      seedAdvancedDetails: {
        detailsMarkdown: "new Raya persona",
        firstMessage: "new opening",
      },
      existingAdvancedDetails: {
        detailsMarkdown: "old Raya persona",
        firstMessage: "old opening",
        operatorNote: "keep this",
      },
      compiledSystemPrompt: "new compiled Soul",
      existingSystemPrompt: "old compiled Soul",
      existingPersonaComplete: true,
    };

    expect(resolveOfficialColdStartPersonaWrite({
      ...input,
      currentReleaseLegacy: true,
    })).toEqual({
      advancedDetails: {
        detailsMarkdown: "new Raya persona",
        firstMessage: "new opening",
        operatorNote: "keep this",
      },
      systemPrompt: "new compiled Soul",
    });

    expect(resolveOfficialColdStartPersonaWrite({
      ...input,
      currentReleaseLegacy: false,
    })).toEqual({
      advancedDetails: input.existingAdvancedDetails,
      systemPrompt: "old compiled Soul",
    });
  });
});
