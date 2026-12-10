"use client";

import Link from "next/link";

/** Route error boundary for the signed-in app. Local keys and history are not touched by a render error. */
export default function AppError({ unstable_retry }) {
  return <main className="auth-page"><div className="auth-shell status-shell">
    <div className="status-card" role="alert">
      <p className="workspace-kicker">SOMETHING WENT WRONG</p>
      <h1>Whispr hit an unexpected error.</h1>
      <p>Your keys and saved messages stay on this browser. Try again, or reload the page.</p>
      <div className="status-actions">
        <button type="button" className="auth-submit" onClick={() => unstable_retry()}>Try again <span aria-hidden="true">↻</span></button>
        <Link className="workspace-link" href="/app/help">Help</Link>
      </div>
    </div>
  </div></main>;
}
