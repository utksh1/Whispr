import { describe, expect, it } from "vitest";
import {
  changeConversationDraft,
  conversationDraftScope,
  createConversationWriteGate,
  isCurrentConversation,
  isCurrentConversationRequest,
  mergeConversationMessage,
} from "../src/lib/chat";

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

describe("conversation request concurrency", () => {
  it("rejects a send completion after the user switches conversations", () => {
    const sendStarted = {
      requestId: 4,
      currentRequestId: 4,
      conversationGeneration: 2,
      currentConversationGeneration: 2,
      mutationVersion: 0,
      currentMutationVersion: 0,
    };
    const afterSwitch = {
      ...sendStarted,
      currentConversationGeneration: 3,
    };

    expect(isCurrentConversation({
      conversationGeneration: sendStarted.conversationGeneration,
      currentConversationGeneration: sendStarted.currentConversationGeneration,
      peerIdentity: "peer-a",
      currentPeerIdentity: "peer-a",
    })).toBe(true);
    expect(isCurrentConversation({
      conversationGeneration: afterSwitch.conversationGeneration,
      currentConversationGeneration: afterSwitch.currentConversationGeneration,
      peerIdentity: "peer-a",
      currentPeerIdentity: "peer-b",
    })).toBe(false);
  });

  it("rejects a poll that started before a local send committed", () => {
    const pollStarted = {
      requestId: 8,
      currentRequestId: 8,
      conversationGeneration: 5,
      currentConversationGeneration: 5,
      mutationVersion: 10,
      currentMutationVersion: 10,
    };
    const afterSend = {
      ...pollStarted,
      currentRequestId: 9,
      currentMutationVersion: 11,
    };

    expect(isCurrentConversationRequest(pollStarted)).toBe(true);
    expect(isCurrentConversationRequest(afterSend)).toBe(false);
  });

  it("rejects an older refresh when a newer refresh has started", () => {
    expect(isCurrentConversationRequest({
      requestId: 12,
      currentRequestId: 13,
      conversationGeneration: 1,
      currentConversationGeneration: 1,
      mutationVersion: 0,
      currentMutationVersion: 0,
    })).toBe(false);
  });
});

describe("conversation write gate", () => {
  it("serializes overlapping sends and deletes and ignores stale releases", () => {
    const gate = createConversationWriteGate();
    const releaseSend = gate.acquire();
    expect(gate.acquire()).toBeNull();
    releaseSend();
    const releaseDelete = gate.acquire();
    expect(releaseDelete).toBeTypeOf("function");
    releaseSend();
    expect(gate.acquire()).toBeNull();
    releaseDelete();
    expect(gate.acquire()).toBeTypeOf("function");
  });
});

describe("conversation draft ownership", () => {
  const peerA = conversationDraftScope("self", "A");
  const peerB = conversationDraftScope("self", "B");

  it("keeps the draft in its conversation when a send fails after switching peers", () => {
    const draftA = changeConversationDraft(new Map(), peerA, "retry this");
    const draftB = changeConversationDraft(draftA, peerB, "separate draft");
    // No clear on failed persistence; returning to A sees only its submitted text.
    expect(draftB.get(peerA)?.value).toBe("retry this");
    expect(draftB.get(peerB)?.value).toBe("separate draft");
    expect(draftB.get(conversationDraftScope("other-account", "A"))).toBeUndefined();
  });

  it("clears only the submitted draft without discarding a newer edit or the other peer's draft", () => {
    const a = changeConversationDraft(new Map(), peerA, "submitted");
    const submitted = a.get(peerA);
    const ab = changeConversationDraft(a, peerB, "next chat");
    expect(changeConversationDraft(ab, peerA, "", submitted).get(peerB)?.value).toBe("next chat");
    const edited = changeConversationDraft(ab, peerA, "submitted");
    expect(changeConversationDraft(edited, peerA, "", submitted)).toBe(edited);
  });
});
