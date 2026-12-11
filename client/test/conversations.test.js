import { describe, expect, test } from "vitest";
import {
  dayLabel, filterConversations, groupByDay, latestIncomingAt, listTime, markRuns, summarizeConversations, unreadCount, utf8Length,
} from "../src/lib/whispr/conversations.js";

const local = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime() / 1000;
const NOW = local(2026, 12, 10, 15);
const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

const msg = (id, peer, direction, sentAt, extra = {}) => ({ id, peer, direction, sentAt, body: id, ...extra });

describe("unreadCount", () => {
  test("counts only incoming messages newer than the read marker", () => {
    const thread = [msg("a", ALICE, "in", 10), msg("b", ALICE, "out", 20), msg("c", ALICE, "in", 30)];
    expect(unreadCount(thread, 0)).toBe(2);
    expect(unreadCount(thread, 10)).toBe(1);
    expect(unreadCount(thread, 30)).toBe(0);
  });
});

describe("local arrival time", () => {
  test("a far-future sender clock neither pins a conversation to the top nor hides later unread mail", () => {
    const hostile = msg("h", BOB, "in", 9_000_000_000, { receivedAt: 100 });
    const later = msg("a", ALICE, "in", 150, { receivedAt: 200 });
    expect(summarizeConversations([hostile, later]).map(item => item.accountId)).toEqual([ALICE, BOB]);
    expect(latestIncomingAt([hostile])).toBe(100);
    const next = msg("h2", BOB, "in", 5, { receivedAt: 300 });
    expect(unreadCount([hostile, next], latestIncomingAt([hostile]))).toBe(1);
  });

  test("falls back to sentAt for records written by this device", () => {
    expect(latestIncomingAt([msg("x", ALICE, "in", 42)])).toBe(42);
    expect(latestIncomingAt([msg("y", ALICE, "out", 99)])).toBe(0);
  });
});

describe("summarizeConversations", () => {
  test("returns one entry per peer, newest first, with contact details and unread counts", () => {
    const messages = [
      msg("a1", ALICE, "in", 100), msg("b1", BOB, "in", 300), msg("a2", ALICE, "out", 200, { status: "failed" }),
    ];
    const contacts = [{ accountId: ALICE, displayName: "Alice", handle: "alice", verified: true }];
    const result = summarizeConversations(messages, contacts, [{ peer: BOB, at: 300 }]);

    expect(result.map(item => item.accountId)).toEqual([BOB, ALICE]);
    expect(result[1]).toMatchObject({ displayName: "Alice", handle: "alice", verified: true, unread: 1, failed: true });
    expect(result[1].last.id).toBe("a2");
    expect(result[0]).toMatchObject({ displayName: "Contact", unread: 0, failed: false });
  });

  test("ignores records without a peer and does not mutate its input", () => {
    const messages = [msg("a", ALICE, "in", 1), { id: "orphan", sentAt: 2 }];
    const copy = structuredClone(messages);
    expect(summarizeConversations(messages)).toHaveLength(1);
    expect(messages).toEqual(copy);
  });
});

describe("groupByDay", () => {
  test("groups consecutive messages by calendar day with relative labels", () => {
    const thread = [
      msg("old", ALICE, "in", local(2026, 12, 1, 9)),
      msg("y1", ALICE, "in", local(2026, 12, 9, 8)), msg("y2", ALICE, "out", local(2026, 12, 9, 22)),
      msg("t1", ALICE, "in", local(2026, 12, 10, 1)),
    ];
    const groups = groupByDay(thread, NOW);
    expect(groups.map(group => group.messages.map(item => item.id))).toEqual([["old"], ["y1", "y2"], ["t1"]]);
    expect(groups[1].label).toBe("Yesterday");
    expect(groups[2].label).toBe("Today");
    expect(groups[0].label).not.toMatch(/Today|Yesterday/);
  });

  test("includes the year for days in another year", () => {
    expect(dayLabel(local(2025, 3, 4, 0, 0), NOW)).toMatch(/2025/);
  });
});

describe("listTime", () => {
  test("uses a clock time today, a weekday this week and a date otherwise", () => {
    expect(listTime(local(2026, 12, 10, 9, 5), NOW)).toMatch(/\d/);
    expect(listTime(local(2026, 12, 7), NOW))
      .toBe(new Date(local(2026, 12, 7) * 1000).toLocaleDateString(undefined, { weekday: "short" }));
    expect(listTime(local(2026, 11, 2), NOW))
      .toBe(new Date(local(2026, 11, 2) * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  });
});

describe("filterConversations", () => {
  const items = [{ displayName: "Alice Liddell", handle: "alice" }, { displayName: "Bob", handle: "builder" }];
  test("matches display name or handle case-insensitively", () => {
    expect(filterConversations(items, "LIDD")).toHaveLength(1);
    expect(filterConversations(items, "build")[0].displayName).toBe("Bob");
    expect(filterConversations(items, "  ")).toBe(items);
  });
});

test("utf8Length counts encoded bytes, not characters", () => {
  expect(utf8Length("abc")).toBe(3);
  expect(utf8Length("é")).toBe(2);
  expect(utf8Length("🙂")).toBe(4);
});

describe("markRuns", () => {
  const at = minutes => NOW + minutes * 60;
  const shape = runs => runs.map(({ message, first, last }) => `${message.id}:${first ? "F" : "-"}${last ? "L" : "-"}`);

  test("joins consecutive messages from one side within five minutes", () => {
    const thread = [msg("a", BOB, "in", at(0)), msg("b", BOB, "in", at(2)), msg("c", BOB, "in", at(6))];
    expect(shape(markRuns(thread))).toEqual(["a:F-", "b:--", "c:-L"]);
  });

  test("starts a new run when the side changes or the gap is longer than five minutes", () => {
    const thread = [msg("a", BOB, "in", at(0)), msg("b", BOB, "out", at(1)), msg("c", BOB, "out", at(9))];
    expect(shape(markRuns(thread))).toEqual(["a:FL", "b:FL", "c:FL"]);
  });

  test("handles an empty thread", () => {
    expect(markRuns([])).toEqual([]);
  });
});
