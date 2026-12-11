import { describe, expect, it } from "vitest";
import { POLL_ACTIVE_MS, POLL_HIDDEN_MS, POLL_QUIET_MS, QUIET_AFTER_MS, pollDelay } from "../src/lib/whispr/poll-schedule.js";

describe("poll schedule", () => {
  it("polls at full speed while the page is in use", () => {
    expect(pollDelay({ visible: true, idleMs: 0, inCall: false })).toBe(POLL_ACTIVE_MS);
    expect(pollDelay({ visible: true, idleMs: QUIET_AFTER_MS, inCall: false })).toBe(POLL_ACTIVE_MS);
  });

  it("slows down gradually on a quiet visible page, never past the quiet pace", () => {
    const halfway = pollDelay({ visible: true, idleMs: QUIET_AFTER_MS + 60_000, inCall: false });
    expect(halfway).toBeGreaterThan(POLL_ACTIVE_MS);
    expect(halfway).toBeLessThan(POLL_QUIET_MS);
    expect(pollDelay({ visible: true, idleMs: 3_600_000, inCall: false })).toBe(POLL_QUIET_MS);
  });

  it("stays well inside the 45 s ring of an incoming call", () => {
    expect(Math.max(POLL_QUIET_MS, POLL_HIDDEN_MS)).toBeLessThan(45_000 / 2);
  });

  it("uses the background pace in a hidden tab, but full speed during a call", () => {
    expect(pollDelay({ visible: false, idleMs: 0, inCall: false })).toBe(POLL_HIDDEN_MS);
    expect(pollDelay({ visible: false, idleMs: 3_600_000, inCall: true })).toBe(POLL_ACTIVE_MS);
    expect(pollDelay({ visible: true, idleMs: 3_600_000, inCall: true })).toBe(POLL_ACTIVE_MS);
  });
});
