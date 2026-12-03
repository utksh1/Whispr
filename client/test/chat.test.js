import { describe, expect, it } from "vitest";
import { mergeConversationMessage } from "../src/lib/chat";

describe("mergeConversationMessage", () => {
  it("adds a newly sent message and keeps messages ordered", () => {
    const existing = [
      { id: "msg-2", createdAt: "2026-04-18T00:00:02.000Z" },
    ];
    const incoming = {
      id: "msg-1",
      createdAt: "2026-04-18T00:00:01.000Z",
    };

    expect(mergeConversationMessage(existing, incoming)).toEqual([
      incoming,
      existing[0],
    ]);
  });

  it("does not add a duplicate when realtime delivery already added the message", () => {
    const existing = [
      { id: "msg-1", createdAt: "2026-04-18T00:00:01.000Z", plaintext: "hello" },
    ];
    const incoming = {
      id: "msg-1",
      createdAt: "2026-04-18T00:00:01.000Z",
      plaintext: "hello",
    };

    expect(mergeConversationMessage(existing, incoming)).toEqual(existing);
    expect(mergeConversationMessage(existing, incoming)).toHaveLength(1);
  });

  it("preserves existing messages when an incoming message has no id", () => {
    const existing = [{ id: "msg-1", createdAt: "2026-04-18T00:00:01.000Z" }];

    expect(mergeConversationMessage(existing, { createdAt: "2026-04-18T00:00:02.000Z" })).toEqual(existing);
  });
});
