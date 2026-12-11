import { Icon } from "./Icon";

/**
 * Page title block for reading-column pages. `accent` renders in the editorial serif after the title.
 * @param {{ eyebrow?: string, title: string, accent?: string, lede?: React.ReactNode, actions?: React.ReactNode }} props
 */
export function PageHeader({ eyebrow, title, accent, lede, actions }) {
  return <header className="page-header">
    <div>
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h1 className="page-title">{title}{accent && <> <span className="serif">{accent}</span></>}</h1>
      {lede && <p className="lede">{lede}</p>}
    </div>
    {actions && <div className="page-actions">{actions}</div>}
  </header>;
}

/** A titled section of a page. `id` names the heading for aria-labelledby. */
export function PageSection({ id, title, description, children }) {
  return <section className="page-section" aria-labelledby={id}>
    <div className="page-section-head">
      <h2 id={id}>{title}</h2>
      {description && <p>{description}</p>}
    </div>
    {children}
  </section>;
}

/**
 * A calm, centred state: empty lists, errors, sign-in prompts. Always says what happened and what to do next.
 * `level` 1 when the state is the whole page (404, errors, signed out), so the page still has its h1.
 * @param {{ icon?: string, title: string, children?: React.ReactNode, action?: React.ReactNode, tone?: "danger"|"success", role?: string, level?: 1|2 }} props
 */
export function EmptyState({ icon = "chat", title, children, action, tone, role, level = 2 }) {
  const Heading = level === 1 ? "h1" : "h2";
  return <div className={`empty-state${tone ? ` is-${tone}` : ""}`} role={role}>
    <span className="empty-state-icon" aria-hidden="true"><Icon name={icon} /></span>
    <Heading className="empty-state-title">{title}</Heading>
    {children && <div className="empty-state-body">{children}</div>}
    {action && <div className="empty-state-action">{action}</div>}
  </div>;
}
