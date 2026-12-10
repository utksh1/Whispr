import Link from "next/link";

export const metadata = { title: "Page not found · Whispr" };

export default function NotFound() {
  return <main className="auth-page"><div className="auth-shell status-shell">
    <Link href="/app" className="auth-brand"><span className="brand-mark" aria-hidden="true">w</span> whispr<span className="brand-dot">.</span></Link>
    <div className="status-card">
      <p className="workspace-kicker">404</p>
      <h1>This page doesn’t exist.</h1>
      <p>The link may be old or mistyped.</p>
      <Link className="auth-submit" href="/app">Go to messages <span aria-hidden="true">↗</span></Link>
    </div>
  </div></main>;
}
