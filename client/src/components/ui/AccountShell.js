"use client";

import { useAccountContext } from "@/lib/whispr/account-context";
import { EmptyState } from "./Page";
import { PageSkeleton } from "./Skeleton";

/**
 * Renders `children(data, refresh)` once the shared account (AccountProvider in app/app/layout.js) is ready.
 * `fallback` is shown while it loads: a skeleton shaped like the page (a generic page by default).
 */
export function AccountShell({ children, fallback = <PageSkeleton /> }) {
  const { status, data, refresh } = useAccountContext();
  if (status === "loading") return fallback;
  if (status === "error") return <EmptyState level={1} icon="alert" title="Could not reach Whispr" role="alert"
    action={<button type="button" className="btn btn-secondary" onClick={() => refresh()}>Try again</button>}>
    <p>Check that the API is running and configured for this website.</p>
  </EmptyState>;
  if (status === "signed-out") return <EmptyState level={1} icon="lock" title="Sign in to continue"
    action={<a className="btn btn-primary" href="/app">Go to sign in</a>}>
    <p>Your account is not signed in on this browser.</p>
  </EmptyState>;
  return children(data, refresh);
}
