/**
 * Placeholders shaped like the content they stand in for, so the page keeps its layout while data loads.
 * The shapes are decorative; each skeleton region announces the wait once through its hidden label.
 */

const ROW_WIDTHS = [["46%", "78%"], ["58%", "64%"], ["38%", "84%"], ["52%", "56%"], ["44%", "72%"]];
const BUBBLES = [["in", "44%"], ["in", "28%"], ["out", "52%"], ["in", "36%"], ["out", "30%"], ["out", "46%"]];

function Bone({ className = "", width }) {
  return <span aria-hidden="true" className={`skeleton ${className}`} style={width ? { width } : undefined} />;
}

function Region({ label, className = "", children }) {
  return <div role="status" aria-live="polite" aria-busy="true" className={`skeleton-region ${className}`}>
    <span className="sr-only">{label}</span>
    {children}
  </div>;
}

function Rows({ count }) {
  return ROW_WIDTHS.slice(0, count).map(([title, line], index) => <div key={index} className="skeleton-row">
    <Bone className="skeleton-circle" />
    <span className="skeleton-stack"><Bone className="skeleton-line is-strong" width={title} /><Bone className="skeleton-line" width={line} /></span>
  </div>);
}

function Bubbles({ count = BUBBLES.length }) {
  return <div className="skeleton-thread">
    {BUBBLES.slice(0, count).map(([side, width], index) =>
      <Bone key={index} className={`skeleton-bubble${side === "out" ? " from-me" : ""}`} width={width} />)}
  </div>;
}

/** Conversation rows, inside the conversation list while this browser's history loads. */
export function ConversationListSkeleton() {
  return <Region label="Loading conversations" className="skeleton-list is-flush"><Rows count={5} /></Region>;
}

/** A thread header and alternating message bubbles. */
export function ThreadSkeleton() {
  return <Region label="Loading messages" className="skeleton-conversation">
    <div className="skeleton-thread-header">
      <Bone className="skeleton-circle is-lg" />
      <span className="skeleton-stack"><Bone className="skeleton-line is-strong" width="34%" /><Bone className="skeleton-line" width="22%" /></span>
    </div>
    <Bubbles />
  </Region>;
}

/** The whole inbox (title, conversation list and thread), for the waits before the messenger can render. */
export function MessengerSkeleton({ label = "Loading your messages" }) {
  return <Region label={label} className="messenger">
    <div className="whispr-inbox-header" aria-hidden="true">
      <Bone className="skeleton-title" />
      <Bone className="skeleton-line" width="120px" />
    </div>
    <div className="whispr-inbox" aria-hidden="true">
      <div className="whispr-conversations">
        <div className="conversations-head"><Bone className="skeleton-line" width="40%" /></div>
        <div className="skeleton-list is-flush"><Rows count={5} /></div>
      </div>
      <div className="whispr-conversation skeleton-conversation-pane"><Bubbles count={4} /></div>
    </div>
  </Region>;
}

/** Rows with an avatar and two lines: contacts, devices, activity. */
export function ListSkeleton({ label, count = 3 }) {
  return <Region label={label} className="skeleton-list"><Rows count={count} /></Region>;
}

/** A page heading, introduction and one card, for account pages before their data arrives. */
export function PageSkeleton({ label = "Loading your account" }) {
  return <Region label={label} className="skeleton-page">
    <Bone className="skeleton-title" />
    <span className="skeleton-stack is-lede"><Bone className="skeleton-line" width="72%" /><Bone className="skeleton-line" width="48%" /></span>
    <div className="skeleton-card">
      <Bone className="skeleton-line is-strong" width="30%" />
      <Bone className="skeleton-line" width="86%" />
      <Bone className="skeleton-line" width="64%" />
      <Bone className="skeleton-block" />
    </div>
  </Region>;
}
