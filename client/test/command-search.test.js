import { describe, expect, it } from "vitest";
import { scoreCommand, searchCommands } from "../src/lib/ui/command-search.js";

const COMMANDS = [
  { id: "go:messages", label: "Messages", group: "Go to" },
  { id: "go:security", label: "Security", group: "Go to", keywords: "devices recovery" },
  { id: "conv:1", label: "Zoë Adams", hint: "@zoe", group: "Conversations" },
  { id: "conv:2", label: "Sam Lee", hint: "@samlee", group: "Conversations" },
  { id: "act:theme", label: "Use dark theme", group: "Actions" },
];

describe("scoreCommand", () => {
  it("ranks exact, prefix, word-start, substring and loose matches in that order", () => {
    expect(scoreCommand({ label: "Sam" }, "sam")).toBe(5);
    expect(scoreCommand({ label: "Sam Lee" }, "sam")).toBe(4);
    expect(scoreCommand({ label: "Sam Lee" }, "lee")).toBe(3);
    expect(scoreCommand({ label: "Messages" }, "sag")).toBe(2);
    expect(scoreCommand({ label: "Messages" }, "msgs")).toBe(1);
    expect(scoreCommand({ label: "Messages" }, "xyz")).toBe(0);
  });

  it("ignores accents and case", () => {
    expect(scoreCommand({ label: "Zoë Adams" }, "zoe")).toBe(4);
  });

  it("matches hints and keywords as substrings", () => {
    expect(scoreCommand({ label: "Security", keywords: "devices recovery" }, "recovery")).toBe(2);
  });
});

describe("searchCommands", () => {
  it("returns everything in the given order for an empty query", () => {
    expect(searchCommands(COMMANDS, "  ").map(c => c.id)).toEqual(COMMANDS.map(c => c.id));
  });

  it("drops non-matches, ranks within a group and keeps group order", () => {
    // "Sam Lee" matches loosely (s…e), so it stays, in its own group's position.
    expect(searchCommands(COMMANDS, "se").map(c => c.id)).toEqual(["go:security", "go:messages", "conv:2", "act:theme"]);
    expect(searchCommands(COMMANDS, "zz")).toEqual([]);
  });

  it("finds a conversation by handle", () => {
    expect(searchCommands(COMMANDS, "samlee").map(c => c.id)).toEqual(["conv:2"]);
  });

  it("limits results per group", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, label: `Contact ${i}`, group: "Conversations" }));
    expect(searchCommands(many, "", { perGroup: 5 })).toHaveLength(5);
  });
});
