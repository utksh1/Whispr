import Link from "next/link";
import { Icon } from "@/components/ui/Icon";
import { EmptyState } from "@/components/ui/Page";
import { MinimalFrame } from "@/components/ui/WorkspaceFrame";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return <MinimalFrame>
    <EmptyState level={1} icon="search" title="This page doesn’t exist."
      action={<>
        <Link className="btn btn-primary" href="/app">Go to messages<Icon name="arrow_right" className="btn-arrow" /></Link>
        <Link className="btn btn-ghost" href="/">Home</Link>
      </>}>
      <p>The link may be old or mistyped.</p>
    </EmptyState>
  </MinimalFrame>;
}
