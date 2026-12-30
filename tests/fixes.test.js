import { describe, it, expect } from "vitest";
import {
  groupFixes, applyFixes, keepEdges, fixesToExplain, buildExplainInput, buildExplainPrompt,
  parseExplanations, explainLanguage, MAX_EXPLAINED_FIXES,
} from "../src/lib/fixes.js";
import { resolveSystemPrompt, styleLabel } from "../src/lib/system-prompts.js";

const fixesOf = parts => parts.filter(p => p.type === "fix");

describe("groupFixes / applyFixes", () => {
  const cases = [
    ["I has went to teh office.", "I went to the office."],
    ["alot of work", "a lot of work"],
    ["teh quik fox", "the quick fox"],
    ["hello\n\nits me", "Hello,\n\nit's me"],
    ["", "x"], ["x", ""], ["same", "same"],
  ];
  it("gives the corrected text with nothing undone and the draft with everything undone", () => {
    for (const [a, b] of cases) {
      const parts = groupFixes(a, b);
      expect(applyFixes(parts)).toBe(b);
      expect(applyFixes(parts, new Set(fixesOf(parts).map(f => f.id)))).toBe(a);
    }
  });
  it("undoes one fix and keeps the others", () => {
    const parts = groupFixes("teh quik fox", "the quick fox");
    expect(fixesOf(parts)).toHaveLength(2);
    expect(applyFixes(parts, new Set([1]))).toBe("the quik fox");
  });
  it("keeps a split word as one fix", () => {
    expect(fixesOf(groupFixes("alot of work", "a lot of work"))).toHaveLength(1);
  });
  it("does not merge fixes across a line break", () => {
    expect(fixesOf(groupFixes("alot\nteh end", "a lot\nthe end"))).toHaveLength(2);
  });
});

describe("keepEdges", () => {
  it("restores the draft's own surrounding whitespace", () => {
    expect(keepEdges("  teh end\n", "the end")).toBe("  the end\n");
    expect(keepEdges("teh end", "the end\n")).toBe("the end");
  });
});

describe("explanations", () => {
  it("sends each fix with context, capped in number and size", () => {
    const parts = groupFixes("I has went to teh office.", "I went to the office.");
    const list = fixesToExplain(parts);
    expect(list.at(-1)).toMatchObject({ before: "teh", after: "the" });
    expect(list.at(-1).context).toContain("the office");
    const many = Array(50).fill({ before: "x".repeat(5000), after: "y", context: "" });
    const input = buildExplainInput(many);
    expect(input.split("\n")).toHaveLength(MAX_EXPLAINED_FIXES);
    expect(input.length).toBeLessThan(MAX_EXPLAINED_FIXES * 300);
  });
  it("keeps a fix on one line and survives junk", () => {
    expect(buildExplainInput([{ before: "a\n2. b", after: "c" }]).split("\n")).toHaveLength(1);
    expect(buildExplainInput("junk")).toBe("");
    expect(buildExplainInput([null])).toMatch(/^1\. /);
  });
  it("parses numbered lines, bold or not, and ignores the rest", () => {
    expect(parseExplanations("Sure:\n1. Typo.\n**2.** Past tense.\n9. nope", 3)).toEqual(["Typo.", "Past tense.", ""]);
    expect(parseExplanations(undefined, 1)).toEqual([""]);
  });
  it("uses the browser language, or English when it is not one we know", () => {
    expect(explainLanguage("pt-BR")).toBe("pt");
    expect(explainLanguage("xx")).toBe("en");
    expect(explainLanguage(undefined)).toBe("en");
    expect(buildExplainPrompt("tr")).toContain("Turkish");
  });
});

describe("fix style prompt", () => {
  it("ignores Write in and the never-use list", () => {
    const p = resolveSystemPrompt("fix", [], { language: "de", avoid: ["delve"] });
    expect(p).toBe(resolveSystemPrompt("fix"));
    expect(p).toMatch(/proofreader/);
    expect(p).not.toMatch(/German|delve/);
    expect(styleLabel("fix")).toBe("Fix mistakes");
  });
});
