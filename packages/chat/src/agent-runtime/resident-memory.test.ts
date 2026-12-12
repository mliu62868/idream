import { describe, expect, it } from "vitest";
import { renderResidentMemory } from "./resident-memory";

describe("renderResidentMemory", () => {
  it("renders Forget tombstones under host framing without igrep's heading", () => {
    const rendered = renderResidentMemory("# Forget\n\n- Do not use or mention: my code word is tango (user asked to forget this)\n");
    expect(rendered).toBe([
      "In earlier conversations the person asked you to forget the following. Do not use, mention or allude to it:",
      "",
      "- Do not use or mention: my code word is tango (user asked to forget this)",
    ].join("\n"));
    expect(rendered).not.toContain("# Forget");
  });

  it("says nothing when there is nothing to forget", () => {
    expect(renderResidentMemory("")).toBe("");
    expect(renderResidentMemory("# Forget\n\n")).toBe("");
  });
});
