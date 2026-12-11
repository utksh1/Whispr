/** Pure helpers that shape locally stored messages for the inbox. Times are Unix seconds. */

const DAY_SECONDS = 86400;
const WEEK_DAYS = 7;

const startOfDay = seconds => {
  const date = new Date(seconds * 1000);
  date.setHours(0, 0, 0, 0);
  return date.getTime() / 1000;
};

/**
 * When this device learned about a message. Received messages carry `receivedAt` (local clock); messages
 * written here use `sentAt`, which this device set. Never trust a remote sender's clock for ordering or unread.
 */
export const localTime = message => message.receivedAt ?? message.sentAt;

/** Number of incoming messages that arrived after the conversation's read marker. */
export function unreadCount(messages, readAt = 0) {
  return messages.filter(message => message.direction === "in" && localTime(message) > readAt).length;
}

/** Latest local arrival time of an incoming message, or 0. Used as the read marker when a thread is open. */
export function latestIncomingAt(messages) {
  return messages.reduce((max, message) => (message.direction === "in" ? Math.max(max, localTime(message)) : max), 0);
}

/**
 * One entry per peer with a saved message, most recent activity first.
 * `contacts` are pinned contact records; `reads` are { peer, at } read markers.
 */
export function summarizeConversations(messages, contacts = [], reads = []) {
  const byPeer = new Map();
  for (const message of messages) {
    if (!message?.peer) continue;
    const list = byPeer.get(message.peer);
    if (list) list.push(message);
    else byPeer.set(message.peer, [message]);
  }
  const contactOf = new Map(contacts.map(contact => [contact.accountId, contact]));
  const readOf = new Map(reads.map(read => [read.peer, read.at]));
  return [...byPeer.entries()].map(([peer, list]) => {
    const last = list.reduce((latest, message) => (localTime(message) >= localTime(latest) ? message : latest));
    const contact = contactOf.get(peer);
    return {
      accountId: peer,
      displayName: contact?.displayName || "Contact",
      handle: contact?.handle || "",
      verified: !!contact?.verified,
      last,
      unread: unreadCount(list, readOf.get(peer) ?? 0),
      failed: list.some(message => message.status === "failed"),
    };
  }).sort((a, b) => localTime(b.last) - localTime(a.last));
}

export function dayLabel(day, now = Date.now() / 1000) {
  const today = startOfDay(now);
  if (day === today) return "Today";
  if (day === startOfDay(today - DAY_SECONDS / 2)) return "Yesterday";
  const sameYear = new Date(day * 1000).getFullYear() === new Date(now * 1000).getFullYear();
  return new Date(day * 1000).toLocaleDateString(undefined,
    { weekday: "long", month: "long", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

/** Splits a chronologically sorted thread into calendar-day groups. */
export function groupByDay(messages, now = Date.now() / 1000) {
  const groups = [];
  for (const message of messages) {
    const day = startOfDay(message.sentAt);
    const current = groups[groups.length - 1];
    if (current?.day === day) current.messages.push(message);
    else groups.push({ day, label: dayLabel(day, now), messages: [message] });
  }
  return groups;
}

/** Messages from one side this close together read as one run of bubbles. */
export const RUN_GAP_SECONDS = 5 * 60;

/**
 * Marks where each message's run starts and ends, so a run of bubbles can share one tail and one timestamp.
 * @returns {Array<{ message: object, first: boolean, last: boolean }>}
 */
export function markRuns(messages, gapSeconds = RUN_GAP_SECONDS) {
  const joins = (a, b) => !!a && !!b && a.direction === b.direction && Math.abs(b.sentAt - a.sentAt) <= gapSeconds;
  return messages.map((message, index) => ({
    message,
    first: !joins(messages[index - 1], message),
    last: !joins(message, messages[index + 1]),
  }));
}

/** Compact timestamp for the conversation list: time today, weekday this week, otherwise a date. */
export function listTime(sentAt, now = Date.now() / 1000) {
  const date = new Date(sentAt * 1000);
  const today = startOfDay(now);
  if (sentAt >= today) return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (sentAt >= today - (WEEK_DAYS - 1) * DAY_SECONDS) return date.toLocaleDateString(undefined, { weekday: "short" });
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export const clockTime = sentAt =>
  new Date(sentAt * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

export const utf8Length = text => new TextEncoder().encode(text).length;

/** Case-insensitive filter over display name and handle. */
export function filterConversations(conversations, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return conversations;
  return conversations.filter(item =>
    item.displayName.toLowerCase().includes(needle) || item.handle.toLowerCase().includes(needle));
}
