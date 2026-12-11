/**
 * Full-screen splash while Whispr checks the session on first load. It fades in after a short delay,
 * so a fast load never flashes it.
 */
export function LoadingScreen({ label = "Loading Whispr" }) {
  return <main className="loading-screen" role="status" aria-live="polite" aria-busy="true">
    <div className="loading-screen-inner">
      <span className="brand-mark loading-mark" aria-hidden="true">w</span>
      <span className="loading-wordmark" aria-hidden="true">whispr<span className="brand-dot">.</span></span>
      <span className="typing-dots" aria-hidden="true"><span /><span /><span /></span>
      <span className="sr-only">{label}…</span>
    </div>
  </main>;
}
