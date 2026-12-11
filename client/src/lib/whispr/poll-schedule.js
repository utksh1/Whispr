/**
 * How long a polling page (serverless hosting, no socket) waits before checking for messages and call
 * signals again. Active pages check often; a visible page left alone slows down gradually, which cuts
 * requests by roughly two thirds over a long idle stretch. Even at the slowest visible pace an incoming
 * call (which rings for 45 s) is noticed in time, and any input, new message or call restores full speed.
 */
export const POLL_ACTIVE_MS = 4_000;
export const POLL_QUIET_MS = 12_000;
export const POLL_HIDDEN_MS = 20_000;
/** No input, new message or call for this long counts as quiet. */
export const QUIET_AFTER_MS = 60_000;
/** Then the delay ramps from the active to the quiet pace over this long. */
const RAMP_MS = 120_000;

/** @param {{ visible: boolean, idleMs: number, inCall: boolean }} state */
export function pollDelay({ visible, idleMs, inCall }) {
  if (inCall) return POLL_ACTIVE_MS;
  if (!visible) return POLL_HIDDEN_MS;
  if (idleMs <= QUIET_AFTER_MS) return POLL_ACTIVE_MS;
  const ramp = Math.min(1, (idleMs - QUIET_AFTER_MS) / RAMP_MS);
  return Math.round(POLL_ACTIVE_MS + ramp * (POLL_QUIET_MS - POLL_ACTIVE_MS));
}
