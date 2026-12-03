import { describe, expect, it } from "vitest";
import { mergeMessagesById } from "../src/lib/chat";

describe("active conversation message merging", () => {
  it("merges realtime/poll responses without duplicating ids and keeps timestamp order", () => {
    const initial = [
      { id: "message-1", plaintext: "first", createdAt: "2026-12-03T10:00:00.000Z" },
    ];
    const updates = [
      { id: "message-1", plaintext: "first", createdAt: "2026-12-03T10:00:00.000Z" },
      { id: "message-2", plaintext: "second", createdAt: "2026-12-03T10:01:00.000Z" },
    ];

    expect(mergeMessagesById(initial, updates)).toEqual([
      initial[0],
      updates[1],
    ]);
  });

  it("replaces an existing row by id with refreshed plaintext", () => {
    expect(
      mergeMessagesById(
        [{ id: "message-1", plaintext: "old" }],
        [{ id: "message-1", plaintext: "refreshed" }]
      )
    ).toEqual([{ id: "message-1", plaintext: "refreshed" }]);
  });
});
